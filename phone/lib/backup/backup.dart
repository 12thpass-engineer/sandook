// Copies new photos and videos to the server. It only ever reads from the phone.
import 'dart:convert';
import 'dart:io';

import '../api/connection.dart';
import '../api/files.dart';
import 'uploader.dart';

class BackupItem {
  BackupItem({required this.id, required this.name, required this.taken, required this.modified, required this.open});
  final String id;
  final String name;
  final DateTime taken;
  final DateTime modified;

  /// The original file, or null when it has gone since it was listed.
  final Future<File?> Function() open;
}

/// What has been sent, so nothing is sent twice. Kept in one small file.
class Ledger {
  Ledger._(this._file, this._done);
  final File _file;
  final Map<String, int> _done;

  static Future<Ledger> load(File file) async {
    var done = <String, int>{};
    try {
      done = (jsonDecode(await file.readAsString()) as Map).cast<String, int>();
    } on Exception {
      // No record yet, or a damaged one. The server is asked before anything is sent, so nothing doubles.
    }
    return Ledger._(file, done);
  }

  bool has(BackupItem item) => _done[item.id] == item.modified.millisecondsSinceEpoch;

  Future<void> add(BackupItem item) async {
    _done[item.id] = item.modified.millisecondsSinceEpoch;
    final next = File('${_file.path}.next');
    await next.writeAsString(jsonEncode(_done), flush: true);
    await next.rename(_file.path);
  }
}

class BackupResult {
  int sent = 0;
  int failed = 0;
  int left = 0;

  /// Why the run ended early, in plain words.
  String? problem;

  String get summary {
    final parts = [
      sent == 1 ? '1 item backed up' : '$sent items backed up',
      if (failed > 0) '$failed could not be sent',
      if (left > 0) '$left still waiting',
    ];
    return [if (problem != null) '$problem.', '${parts.join(', ')}.'].join(' ');
  }
}

String safeName(String name) {
  final clean = name.replaceAll(RegExp(r'[\\/:*?"<>|\x00-\x1f]'), '_').trim();
  return clean.isEmpty || clean == '.' || clean == '..' ? 'Phone' : clean;
}

String folderFor(String phone, DateTime taken) =>
    '/Photos/${safeName(phone)}/${taken.year}/${taken.month.toString().padLeft(2, '0')}';

String numbered(String name, int number) {
  if (number == 1) return name;
  final dot = name.lastIndexOf('.');
  return dot > 0 ? '${name.substring(0, dot)} ($number)${name.substring(dot)}' : '$name ($number)';
}

/// The first name that is free, or null when this very file is already there.
Future<String?> findPlace(Files files, String folder, String name, int size, DateTime modified) async {
  for (var number = 1;; number++) {
    final target = '$folder/${numbered(name, number)}';
    final found = await files.find(target);
    if (found == null) return target;
    final time = found.modified;
    if (found.size == size && time != null && time.difference(modified).inSeconds.abs() <= 2) return null;
  }
}

Future<BackupResult> runBackup({
  required List<BackupItem> items,
  required Uploader uploader,
  required Ledger ledger,
  required String phone,
  bool Function()? shouldStop,
  void Function(int done, int total)? onProgress,
}) async {
  final result = BackupResult();
  final waiting = items.where((item) => !ledger.has(item)).toList();
  final folders = <String>{};
  for (var i = 0; i < waiting.length; i++) {
    final item = waiting[i];
    onProgress?.call(i, waiting.length);
    if (shouldStop?.call() ?? false) {
      result.left = waiting.length - i;
      break;
    }
    File? file;
    try {
      file = await item.open();
    } on Exception {
      // One file the phone can't hand over must not hold back all the others.
      result.failed++;
      continue;
    }
    try {
      if (file == null) continue;
      final folder = folderFor(phone, item.taken);
      if (!folders.contains(folder)) {
        await uploader.files.ensureFolder(folder);
        folders.add(folder);
      }
      final target = await findPlace(uploader.files, folder, safeName(item.name), await file.length(), item.modified);
      if (target != null) {
        await uploader.upload(file, target, modified: item.modified, shouldStop: shouldStop);
        result.sent++;
      }
      await ledger.add(item);
    } on Interrupted {
      result.left = waiting.length - i;
      break;
    } on ServerRefused catch (error) {
      // These will go wrong for every file, so there is no point in carrying on.
      final problem = switch (error.status) {
        401 => 'Please sign in again',
        507 => 'The server is full',
        503 => 'The server is busy',
        _ => null,
      };
      if (problem != null) {
        result.problem = problem;
        result.left = waiting.length - i;
        break;
      }
      result.failed++;
    } on FileSystemException {
      result.failed++;
    } on Exception {
      result.problem = 'The server could not be reached';
      result.left = waiting.length - i;
      break;
    }
  }
  return result;
}
