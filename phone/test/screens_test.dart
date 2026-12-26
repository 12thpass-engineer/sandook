// The three tabs with made-up content, and pictures of them in light and dark.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sandook/api/account.dart';
import 'package:sandook/api/connection.dart';
import 'package:sandook/backup/runner.dart';
import 'package:sandook/ui/app.dart';
import 'package:sandook/ui/connect.dart';
import 'package:sandook/ui/services.dart';
import 'package:sandook/ui/theme.dart';

class FakeBackup implements BackupControl {
  BackupStatus now = BackupStatus(isOn: true, albums: const {'camera'}, last: '12 items backed up.', lastAt: DateTime(2026, 12, 26, 9, 30));

  @override
  Future<BackupStatus> status() async => now;
  @override
  Future<List<Album>?> albums() async => const [Album('camera', 'Camera', 240), Album('shots', 'Screenshots', 31)];
  @override
  Future<void> save({required bool isOn, required Set<String> albums, required bool chargingOnly}) async =>
      now = BackupStatus(isOn: isOn, albums: albums, chargingOnly: chargingOnly);
  @override
  Future<void> runNow() async {}
  @override
  Future<void> stop() async {}
}

/// A small landscape, different for every number.
Uint8List picture(int number) {
  const size = 48;
  final bytes = ByteData(54 + size * size * 4);
  bytes
    ..setUint16(0, 0x4d42, Endian.little)
    ..setUint32(2, bytes.lengthInBytes, Endian.little)
    ..setUint32(10, 54, Endian.little)
    ..setUint32(14, 40, Endian.little)
    ..setInt32(18, size, Endian.little)
    ..setInt32(22, size, Endian.little)
    ..setUint16(26, 1, Endian.little)
    ..setUint16(28, 32, Endian.little);
  final sky = HSVColor.fromAHSV(1, (number * 47) % 360, 0.45, 0.9).toColor().toARGB32();
  final hill = HSVColor.fromAHSV(1, (number * 47 + 130) % 360, 0.55, 0.5).toColor().toARGB32();
  for (var y = 0; y < size; y++) {
    for (var x = 0; x < size; x++) {
      final ground = 18 + (x - (number * 11) % size).abs() ~/ 3;
      final sun = (x - 36) * (x - 36) + (y - 36) * (y - 36) < 30;
      bytes.setUint32(54 + (y * size + x) * 4, sun ? 0xfffff1c2 : (y < 30 - ground ~/ 2 ? hill : sky), Endian.little);
    }
  }
  return bytes.buffer.asUint8List();
}

http.Client fakeClient() => MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/session')) return http.Response('[]', 200, headers: {'set-cookie': 'immich_access_token=t; path=/'});
      if (path == '/photos-api/timeline/buckets') {
        return http.Response(jsonEncode([{'timeBucket': '2026-12-01', 'count': 11}, {'timeBucket': '2026-11-01', 'count': 30}]), 200);
      }
      if (path == '/photos-api/timeline/bucket') {
        final isDecember = request.url.queryParameters['timeBucket']!.startsWith('2026-12');
        final count = isDecember ? 11 : 30;
        return http.Response(
            jsonEncode({
              'id': [for (var i = 0; i < count; i++) '${isDecember ? 'd' : 'n'}$i'],
              'isImage': [for (var i = 0; i < count; i++) i != 2],
              'isFavorite': [for (var i = 0; i < count; i++) i == 4],
              'fileCreatedAt': [for (var i = 0; i < count; i++) '2026-${isDecember ? 12 : 11}-${i < 7 ? 24 : 19}T10:00:00.000Z'],
              'localOffsetHours': List.filled(count, 0),
            }),
            200);
      }
      if (path.endsWith('/thumbnail')) {
        final id = request.url.pathSegments[2];
        return http.Response.bytes(picture(int.parse(id.substring(1)) + (id.startsWith('n') ? 20 : 0)), 200);
      }
      if (request.method == 'PROPFIND') {
        String entry(String name, {int? size}) => '<d:response><d:href>/remote.php/dav/files/asha/$name</d:href><d:propstat><d:prop>'
            '<d:resourcetype>${size == null ? '<d:collection/>' : ''}</d:resourcetype><d:getcontentlength>${size ?? ''}</d:getcontentlength>'
            '<d:getlastmodified>Sat, 26 Dec 2026 10:00:00 GMT</d:getlastmodified><oc:permissions>RGDNVW</oc:permissions></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
        return http.Response(
            '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${entry('')}${entry('Documents/')}${entry('Photos/')}'
            '${entry('Trip%20plan.pdf', size: 248000)}${entry('Shopping.txt', size: 812)}${entry('Birthday.mp4', size: 48000000)}</d:multistatus>',
            207);
      }
      return http.Response('', 404);
    });

/// Tests draw boxes for letters unless the real fonts are loaded.
Future<void> loadFonts() async {
  final fonts = '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';
  Future<void> load(String family, List<String> files) {
    final loader = FontLoader(family);
    for (final file in files) {
      loader.addFont(File('$fonts/$file').readAsBytes().then((bytes) => ByteData.sublistView(bytes)));
    }
    return loader.load();
  }

  await load('Roboto', ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf']);
  await load('MaterialIcons', ['MaterialIcons-Regular.otf']);
}

Services makeServices() => Services(
      account: const Account(server: 'http://192.168.1.20:8282', login: 'asha', userId: 'asha', password: 'x'),
      connection: Connection(Uri.parse('http://192.168.1.20:8282'), user: 'asha', password: 'x', client: fakeClient()),
      backup: FakeBackup(),
      cache: null,
    );

/// Lets requests answer and pictures decode.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
    await tester.pump(const Duration(milliseconds: 300));
  }
}

Future<void> show(WidgetTester tester, Widget screen, Brightness brightness) async {
  tester.view.physicalSize = const Size(1080, 2280);
  tester.view.devicePixelRatio = 2.75;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(debugShowCheckedModeBanner: false, theme: sandookTheme(brightness, fontFamily: 'Roboto'), home: screen));
  await settle(tester);
}

/// Takes the screen down, so no timer is left when the test ends.
Future<void> close(WidgetTester tester) => tester.pumpWidget(const SizedBox());

void main() {
  setUpAll(loadFonts);

  HomeScreen home(int tab) => HomeScreen(services: makeServices(), onSignOut: () async {}, initialTab: tab);

  testWidgets('Photos shows months, days and pictures', (tester) async {
    await show(tester, home(0), Brightness.light);
    expect(find.text('December 2026'), findsOneWidget);
    expect(find.text('Thu, 24 Dec 2026'), findsOneWidget);
    expect(find.text('Search your photos'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp('^Video from')), findsWidgets);
    await close(tester);
  });

  testWidgets('Files lists folders first, with what can be done', (tester) async {
    await show(tester, home(1), Brightness.light);
    expect(find.text('Documents'), findsOneWidget);
    expect(find.text('Trip plan.pdf'), findsOneWidget);
    await tester.tap(find.byTooltip('More for Trip plan.pdf'));
    await settle(tester);
    for (final action in ['Download', 'Share with a person', 'Share a link', 'Rename', 'Delete']) {
      expect(find.text(action), findsOneWidget);
    }
    await close(tester);
  });

  testWidgets('Settings has only backup, sign out and the version', (tester) async {
    await show(tester, home(2), Brightness.light);
    expect(find.text('Back up photos and videos'), findsOneWidget);
    expect(find.text('Camera'), findsOneWidget);
    expect(find.text('Only while charging'), findsOneWidget);
    expect(find.text('Sign out'), findsOneWidget);
    expect(find.text('Sandook 0.1.0'), findsOneWidget);
    await close(tester);
  });

  testWidgets('a wrong address is explained', (tester) async {
    await show(tester, ConnectScreen(onSignedIn: (_) async {}), Brightness.light);
    await tester.tap(find.text('Connect'));
    await tester.pump();
    expect(find.textContaining('Type the address'), findsOneWidget);
    await close(tester);
  });

  for (final brightness in Brightness.values) {
    final screens = <String, Widget Function()>{
      'connect': () => ConnectScreen(onSignedIn: (_) async {}),
      'photos': () => home(0),
      'files': () => home(1),
      'settings': () => home(2),
    };
    for (final screen in screens.entries) {
      testWidgets('picture of ${screen.key}, ${brightness.name}', tags: 'picture', (tester) async {
        debugDisableShadows = false;
        await show(tester, screen.value(), brightness);
        await expectLater(find.byType(MaterialApp), matchesGoldenFile('pictures/${screen.key}-${brightness.name}.png'));
        debugDisableShadows = true;
        await close(tester);
      });
    }
  }
}
