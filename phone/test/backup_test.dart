import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:sandook/api/connection.dart';
import 'package:sandook/api/files.dart';
import 'package:sandook/backup/backup.dart';
import 'package:sandook/backup/uploader.dart';

import 'fake_server.dart';

void main() {
  late FakeServer server;
  late Connection connection;
  late Directory folder;
  late Uploader uploader;

  setUp(() async {
    server = FakeServer();
    await server.start();
    connection = Connection(server.base, user: 'asha', password: 'app-password');
    uploader = Uploader(Files(connection, 'asha'), chunkSize: 10);
    folder = await Directory.systemTemp.createTemp('sandook');
  });

  tearDown(() async {
    connection.close();
    await server.stop();
    await folder.delete(recursive: true);
  });

  final when = DateTime.utc(2026, 12, 26, 12);

  Future<BackupItem> item(String id, String name, String content, {DateTime? modified}) async {
    final file = await File('${folder.path}/$id').writeAsString(content);
    return BackupItem(id: id, name: name, taken: when, modified: modified ?? when, open: () async => file);
  }

  Future<BackupResult> run(List<BackupItem> items, {String record = 'done.json', bool Function()? shouldStop}) async => runBackup(
      items: items, uploader: uploader, ledger: await Ledger.load(File('${folder.path}/$record')), phone: 'Pixel 9', shouldStop: shouldStop);

  int uploads() => server.requests.where((request) => request.startsWith('PUT')).length;
  const month = '/Photos/Pixel 9/2026/12';

  test('files go into the folder of their month, and never twice', () async {
    final photo = await item('1', 'a.jpg', 'small');
    expect((await run([photo])).sent, 1);
    expect(server.files['$month/a.jpg']!.bytes.length, 5);
    expect(server.folders, contains(month));
    expect((await run([photo])).sent, 0);
    // Also when the record on the phone is lost.
    expect((await run([photo], record: 'other.json')).sent, 0);
    expect(uploads(), 1);
    expect(await File('${folder.path}/1').exists(), isTrue, reason: 'the phone keeps its file');
  });

  test('a different file with the same name gets a number', () async {
    await run([await item('1', 'a.jpg', 'one')]);
    await run([await item('2', 'a.jpg', 'another')]);
    expect(server.files.keys, containsAll(['$month/a.jpg', '$month/a (2).jpg']));
  });

  test('a large file goes in pieces and carries on where it stopped', () async {
    final video = await item('3', 'v.mp4', 'abcdefghij' * 3 + 'klm');
    var checks = 0;
    // Once before the file, then before each piece: stop after two pieces.
    final first = await run([video], shouldStop: () => ++checks > 3);
    expect([first.sent, first.left], [0, 1]);
    expect(server.pieces.values.single.keys, ['00001', '00002']);
    expect(server.files, isEmpty);
    final second = await run([video]);
    expect(second.sent, 1);
    expect(uploads(), 4, reason: 'the first two pieces are not sent again');
    expect(String.fromCharCodes(server.files['$month/v.mp4']!.bytes), 'abcdefghij' * 3 + 'klm');
    expect(server.files['$month/v.mp4']!.time, when.millisecondsSinceEpoch ~/ 1000);
  });

  test('a file the phone can’t open does not hold back the others', () async {
    final broken = BackupItem(id: 'x', name: 'x.jpg', taken: when, modified: when, open: () async => throw const FormatException('broken'));
    final result = await run([broken, await item('1', 'a.jpg', 'x')]);
    expect([result.sent, result.failed, result.problem], [1, 1, null]);
  });

  test('an unreachable server ends the run and records nothing', () async {
    final photo = await item('1', 'a.jpg', 'x');
    await server.stop();
    final result = await run([photo]);
    expect(result.problem, isNotNull);
    expect(result.left, 1);
    expect(File('${folder.path}/done.json').existsSync(), isFalse);
  });

  test('names that are not allowed in a folder are made safe', () {
    expect(folderFor('My/Phone', DateTime(2025, 3, 1)), '/Photos/My_Phone/2025/03');
    expect(safeName('..'), 'Phone');
    expect(numbered('a.b.jpg', 3), 'a.b (3).jpg');
  });
}
