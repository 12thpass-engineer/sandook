import 'package:flutter_test/flutter_test.dart';
import 'package:sandook/api/connection.dart';
import 'package:sandook/api/files.dart';
import 'package:sandook/api/photos.dart';

import 'fake_server.dart';

void main() {
  test('addresses as people type them', () {
    expect(parseAddress(' 192.168.1.20 ').toString(), 'http://192.168.1.20:8282');
    expect(parseAddress('home-pc:9000/').toString(), 'http://home-pc:9000');
    expect(parseAddress('https://home.lan/cloud/index.php/login').toString(), 'https://home.lan/cloud');
    expect(() => parseAddress('  '), throwsFormatException);
    expect(() => parseAddress('ftp://x'), throwsFormatException);
  });

  test('a WebDAV listing with odd names, a folder and missing properties', () {
    const body = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">'
        '<d:response><d:href>/sub/remote.php/dav/files/a%20b/Trips/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><oc:size>9</oc:size></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>'
        '<d:propstat><d:prop><d:getcontentlength/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>'
        '<d:response><d:href>/sub/remote.php/dav/files/a%20b/Trips/Goa%20%231%20%26.jpg</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>42</d:getcontentlength>'
        '<d:getlastmodified>Sat, 26 Dec 2026 15:04:05 GMT</d:getlastmodified><oc:permissions>RGDNVW</oc:permissions></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';
    final entries = parseListing(body, '/remote.php/dav/files/a b');
    expect(entries.map((entry) => entry.path), ['/Trips', '/Trips/Goa #1 &.jpg']);
    expect(entries.first.isFolder, isTrue);
    expect(entries.first.size, 9);
    expect(entries.last.size, 42);
    expect(entries.last.modified, DateTime.utc(2026, 12, 26, 15, 4, 5));
    expect([entries.last.canDelete, entries.last.canRename, entries.last.canShare], [true, true, true]);
    expect(encodePath('/Trips/Goa #1.jpg'), '/Trips/Goa%20%231.jpg');
  });

  test('a timeline month, with its own clock time', () {
    final photos = parseMonth({
      'id': ['a', 'b'],
      'isImage': [true, false],
      'isFavorite': [false, true],
      'fileCreatedAt': ['2026-12-25 20:00:00.000+00', '2026-12-01T10:00:00.000Z'],
      'localOffsetHours': [5.5, 0],
    });
    expect(photos.first.takenAt, DateTime.utc(2026, 12, 26, 1, 30));
    expect([photos.last.isVideo, photos.last.isFavorite], [true, true]);
    expect(parseBuckets([{'timeBucket': '2026-12-01', 'count': 2}]).single.count, 2);
  });

  test('the photo sign-in is renewed once when it has worn out', () async {
    final server = FakeServer();
    await server.start();
    final connection = Connection(server.base, user: 'asha', password: 'app-password');
    final photos = Photos(connection, Files(connection, 'asha'));
    expect((await photos.buckets()).single.count, 2);
    expect(server.sessions, 2);
    connection.close();
    await server.stop();
  });
}
