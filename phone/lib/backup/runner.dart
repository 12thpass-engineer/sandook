// Ties the backup to this phone: its albums, when it may run, and what the Settings tab shows.
import 'dart:io';

import 'package:path_provider/path_provider.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:workmanager/workmanager.dart';

import '../api/account.dart';
import '../api/files.dart';
import '../store.dart';
import 'backup.dart';
import 'uploader.dart';

const _task = 'sandook-backup';
const _continue = 'sandook-backup-continue';

class Album {
  const Album(this.id, this.name, this.count);
  final String id;
  final String name;
  final int count;
}

class BackupStatus {
  const BackupStatus({this.isOn = false, this.albums = const {}, this.chargingOnly = false, this.progress, this.last, this.lastAt});
  final bool isOn;
  final Set<String> albums;
  final bool chargingOnly;
  final String? progress;
  final String? last;
  final DateTime? lastAt;
}

/// What the Settings tab needs. Tests put their own in its place.
abstract class BackupControl {
  Future<BackupStatus> status();

  /// Null when the phone doesn't let the app see its photos.
  Future<List<Album>?> albums();
  Future<void> save({required bool isOn, required Set<String> albums, required bool chargingOnly});
  Future<void> runNow();
  Future<void> stop();
}

class PhoneBackup implements BackupControl {
  @override
  Future<BackupStatus> status() async {
    final values = SharedPreferencesAsync();
    final running = await values.getInt('backup.running') ?? 0;
    final at = await values.getInt('backup.lastAt');
    return BackupStatus(
      isOn: await values.getBool('backup.on') ?? false,
      albums: {...?await values.getStringList('backup.albums')},
      chargingOnly: await values.getBool('backup.charging') ?? false,
      progress: DateTime.now().millisecondsSinceEpoch - running < 120000 ? await values.getString('backup.progress') : null,
      last: await values.getString('backup.last'),
      lastAt: at == null ? null : DateTime.fromMillisecondsSinceEpoch(at),
    );
  }

  @override
  Future<List<Album>?> albums() async {
    // Without the media location, Android hands over photos with the place taken out.
    final permission = await PhotoManager.requestPermissionExtend(
        requestOption: const PermissionRequestOption(androidPermission: AndroidPermission(type: RequestType.common, mediaLocation: true)));
    if (!permission.hasAccess) return null;
    final paths = await PhotoManager.getAssetPathList(type: RequestType.common, hasAll: false);
    return [for (final path in paths) Album(path.id, path.name, await path.assetCountAsync)];
  }

  @override
  Future<void> save({required bool isOn, required Set<String> albums, required bool chargingOnly}) async {
    final values = SharedPreferencesAsync();
    await values.setBool('backup.on', isOn);
    await values.setStringList('backup.albums', albums.toList());
    await values.setBool('backup.charging', chargingOnly);
    if (await values.getString('backup.phone') == null) await values.setString('backup.phone', await Device.name());
    if (!isOn) return stop();
    await Workmanager().registerPeriodicTask(
      _task,
      _task,
      frequency: const Duration(minutes: 15),
      constraints: _constraints(chargingOnly),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.update,
    );
  }

  @override
  Future<void> stop() async {
    await Workmanager().cancelByUniqueName(_task);
    await Workmanager().cancelByUniqueName(_continue);
  }

  @override
  Future<void> runNow() async {
    // Started by hand, the same rules apply as for the automatic runs.
    final values = SharedPreferencesAsync();
    if (!await Device.isUnmetered()) {
      await values.setString('backup.last', 'Waiting for Wi-Fi.');
      return;
    }
    if ((await values.getBool('backup.charging') ?? false) && !await Device.isCharging()) {
      await values.setString('backup.last', 'Waiting until the phone is charging.');
      return;
    }
    await backUp();
  }
}

Constraints _constraints(bool chargingOnly) => Constraints(networkType: NetworkType.unmetered, requiresCharging: chargingOnly);

Future<List<BackupItem>> _listItems(Set<String> albums) async {
  final found = <String, BackupItem>{};
  final paths = await PhotoManager.getAssetPathList(type: RequestType.common, hasAll: false);
  for (final path in paths.where((path) => albums.contains(path.id))) {
    final count = await path.assetCountAsync;
    for (var page = 0; page * 500 < count; page++) {
      for (final asset in await path.getAssetListPaged(page: page, size: 500)) {
        final title = asset.title;
        found[asset.id] = BackupItem(
          id: asset.id,
          name: title == null || title.isEmpty ? await asset.titleAsync : title,
          taken: asset.createDateTime,
          modified: asset.modifiedDateTime,
          open: () => asset.originFile,
        );
      }
    }
  }
  // The newest first, as those are the ones people look for.
  return found.values.toList()..sort((a, b) => b.taken.compareTo(a.taken));
}

/// Only one run at a time, also between the open app and the one in the background.
Future<File?> _lock(Directory folder) async {
  final lock = File('${folder.path}/backup.lock');
  if (await lock.exists() && DateTime.now().difference(await lock.lastModified()).inSeconds > 120) await lock.delete();
  try {
    return await lock.create(exclusive: true);
  } on FileSystemException {
    return null;
  }
}

/// One run. Android stops background work after ten minutes, so it ends by itself before that and carries on later.
Future<void> backUp({Duration budget = const Duration(minutes: 8)}) async {
  final values = SharedPreferencesAsync();
  if (!(await values.getBool('backup.on') ?? false)) return;
  final Account? account = await Store().account();
  if (account == null) return;
  final folder = await getApplicationSupportDirectory();
  final lock = await _lock(folder);
  if (lock == null) return;
  final started = DateTime.now();
  final connection = account.connect();
  Future<void> beat(String progress) async {
    await lock.setLastModified(DateTime.now());
    await values.setInt('backup.running', DateTime.now().millisecondsSinceEpoch);
    await values.setString('backup.progress', progress);
  }

  var progress = 'Looking for new photos';
  var isDone = false;
  // A large file takes a while, and this keeps the run marked as alive.
  Future<void> keepAlive() async {
    while (!isDone) {
      await beat(progress);
      await Future<void>.delayed(const Duration(seconds: 2));
    }
  }

  final alive = keepAlive();
  String summary;
  var left = 0;
  try {
    if (!await checkServer(connection)) throw const FileSystemException('not ready');
    // In the background nothing can be asked; the permission was given when backup was turned on.
    PhotoManager.setIgnorePermissionCheck(true);
    final items = await _listItems({...?await values.getStringList('backup.albums')});
    final result = await runBackup(
      items: items,
      uploader: Uploader(Files(connection, account.userId)),
      ledger: await Ledger.load(File('${folder.path}/backed-up-${account.userId.hashCode}-${Uri.parse(account.server).host}.json')),
      phone: await values.getString('backup.phone') ?? 'Phone',
      shouldStop: () => DateTime.now().difference(started) > budget,
      onProgress: (done, total) => progress = 'Backing up ${done + 1} of $total',
    );
    summary = result.summary;
    if (result.problem == null) left = result.left;
    // Only the app's own copies, which some Android versions make to hand a file over.
    await PhotoManager.clearFileCache();
  } on Exception {
    summary = 'The server could not be reached. Backup will try again at home.';
  } finally {
    isDone = true;
    connection.close();
  }
  await alive;
  await values.setInt('backup.running', 0);
  await values.setString('backup.last', summary);
  await values.setInt('backup.lastAt', DateTime.now().millisecondsSinceEpoch);
  await lock.delete();
  if (left > 0) {
    await Workmanager().registerOneOffTask(
      _continue,
      _task,
      initialDelay: const Duration(seconds: 10),
      constraints: _constraints(await values.getBool('backup.charging') ?? false),
      existingWorkPolicy: ExistingWorkPolicy.append,
    );
  }
}
