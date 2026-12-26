// The app's own code against a real server with our app on it. Run by the workflow, which sets the server up.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:sandook/api/account.dart';
import 'package:sandook/api/connection.dart';
import 'package:sandook/api/files.dart';
import 'package:sandook/api/photos.dart';
import 'package:sandook/backup/backup.dart';
import 'package:sandook/backup/uploader.dart';

void main() {
  final base = parseAddress(Platform.environment['SERVER']!);
  final user = Platform.environment['SERVER_USER']!;
  final connection = Connection(base, user: user, password: Platform.environment['SERVER_APP_PASSWORD']);
  final files = Files(connection, user);

  test('the server is found and signing in can start', () async {
    expect(await checkServer(Connection(base)), isTrue);
    final pending = await startSignIn(Connection(base));
    expect(pending.page.toString(), startsWith('$base/'));
    expect(await pending.poll(Connection(base)), isNull);
    expect(await getUserId(connection), user);
  });

  test('an app password opens a photo sign-in', () async {
    expect(await Photos(connection, files).cookie(), startsWith('$cookieName=check'));
  });

  test('folders, listing, renaming, sharing and deleting', () async {
    await files.makeFolder('/Check #1 & more');
    await files.rename('/Check #1 & more', '/Checked ünï');
    final entry = (await files.list('/')).firstWhere((entry) => entry.name == 'Checked ünï');
    expect([entry.isFolder, entry.canDelete, entry.canRename, entry.canShare], [true, true, true, true]);
    await files.shareWithPerson(entry.path, 'ben');
    expect(await files.shareByLink(entry.path), contains('/s/'));
    await files.delete(entry.path);
    expect(await files.find(entry.path), isNull);
  });

  test('backup: a small file, a large one in pieces after a stop, and nothing twice', () async {
    final folder = await Directory.systemTemp.createTemp('sandook');
    final when = DateTime.utc(2025, 3, 4, 5, 6, 7);
    Future<BackupItem> item(String name, int size) async {
      final file = await File('${folder.path}/$name').writeAsBytes(List.generate(size, (i) => i % 251));
      return BackupItem(id: name, name: name, taken: when, modified: when, open: () async => file);
    }

    const piece = 5 * 1024 * 1024;
    final items = [await item('small.jpg', 1000), await item('large.mp4', piece * 2 + 100)];
    final uploader = Uploader(files, chunkSize: piece);
    var checks = 0;
    Future<BackupResult> run(String record, {bool Function()? shouldStop}) async => runBackup(
        items: items, uploader: uploader, ledger: await Ledger.load(File('${folder.path}/$record')), phone: 'Check phone', shouldStop: shouldStop);

    final first = await run('a.json', shouldStop: () => ++checks > 3);
    expect([first.sent, first.left, first.failed], [1, 1, 0]);
    final second = await run('a.json');
    expect([second.sent, second.left, second.failed, second.problem], [1, 0, 0, null]);
    final third = await run('b.json');
    expect([third.sent, third.failed], [0, 0]);
    final stored = await files.list('/Photos/Check phone/2025/03');
    expect({for (final entry in stored) entry.name: entry.size}, {'small.jpg': 1000, 'large.mp4': piece * 2 + 100});
    expect(stored.first.modified, when);
    final back = File('${folder.path}/back');
    await connection.download(files.address(stored.first.path), back);
    expect(await back.readAsBytes(), await File('${folder.path}/large.mp4').readAsBytes());
    await folder.delete(recursive: true);
  });

  test('a signed-out password stops working', () async {
    await revoke(connection);
    await expectLater(getUserId(connection), throwsA(isA<ServerRefused>()));
  });
}
