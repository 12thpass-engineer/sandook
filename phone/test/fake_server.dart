// A small stand-in for the server: files, uploads in pieces and the photo side.
import 'dart:convert';
import 'dart:io';

class FakeServer {
  late final HttpServer _server;
  final files = <String, ({List<int> bytes, int time})>{};
  final folders = <String>{'/'};
  final pieces = <String, Map<String, List<int>>>{};
  final requests = <String>[];
  int sessions = 0;

  Uri get base => Uri.parse('http://127.0.0.1:${_server.port}');

  Future<void> start() async {
    _server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    _server.listen(_answer);
  }

  Future<void> stop() => _server.close(force: true);

  static const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  String _date(int seconds) {
    final time = DateTime.fromMillisecondsSinceEpoch(seconds * 1000, isUtc: true);
    String two(int value) => '$value'.padLeft(2, '0');
    return 'Mon, ${two(time.day)} ${_months[time.month - 1]} ${time.year} ${two(time.hour)}:${two(time.minute)}:${two(time.second)} GMT';
  }

  String _entry(String href, {int? size, int time = 0}) => '<d:response><d:href>$href</d:href><d:propstat><d:prop>'
      '<d:resourcetype>${size == null ? '<d:collection/>' : ''}</d:resourcetype>'
      '${size == null ? '' : '<d:getcontentlength>$size</d:getcontentlength>'}'
      '<d:getlastmodified>${_date(time)}</d:getlastmodified><oc:permissions>RGDNVW</oc:permissions>'
      '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';

  String _listing(Iterable<String> entries) => '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${entries.join()}</d:multistatus>';

  Future<void> _answer(HttpRequest request) async {
    final body = await request.fold<List<int>>([], (all, part) => all..addAll(part));
    final path = Uri.decodeComponent(request.uri.path);
    final method = request.method;
    requests.add('$method $path');
    final response = request.response;
    Future<void> end(int status, [String text = '']) {
      response.statusCode = status;
      response.add(utf8.encode(text));
      return response.close();
    }

    if (path == '/index.php/apps/sandook/session') {
      response.headers.add('set-cookie', 'immich_access_token=token${++sessions}; path=/; HttpOnly; SameSite=Strict');
      return end(200, '[]');
    }
    if (path.startsWith('/photos-api/')) {
      // The first sign-in is treated as worn out, to show that it is renewed.
      if (request.headers.value('cookie') != 'immich_access_token=token2') return end(401);
      return end(200, jsonEncode([{'timeBucket': '2026-12-01', 'count': 2}]));
    }
    const dav = '/remote.php/dav/files/asha';
    const uploads = '/remote.php/dav/uploads/asha/';
    if (path.startsWith(uploads)) {
      final parts = path.substring(uploads.length).split('/');
      final id = parts.first;
      if (method == 'MKCOL') {
        if (pieces.containsKey(id)) return end(405);
        pieces[id] = {};
        return end(201);
      }
      if (method == 'PUT') {
        pieces[id]![parts[1]] = body;
        return end(201);
      }
      if (method == 'PROPFIND') {
        return end(207, _listing([_entry('$uploads$id/'), for (final piece in pieces[id]!.entries) _entry('$uploads$id/${piece.key}', size: piece.value.length)]));
      }
      if (method == 'MOVE') {
        final target = Uri.decodeComponent(Uri.parse(request.headers.value('destination')!).path).substring(dav.length);
        final whole = [for (final name in pieces[id]!.keys.toList()..sort()) ...pieces[id]![name]!];
        if ('${whole.length}' != request.headers.value('oc-total-length')) return end(400);
        files[target] = (bytes: whole, time: int.parse(request.headers.value('x-oc-mtime') ?? '0'));
        pieces.remove(id);
        return end(201);
      }
    }
    if (path == dav || path.startsWith('$dav/')) {
      var inside = path.substring(dav.length);
      if (inside.isEmpty) inside = '/';
      if (method == 'MKCOL') return end(folders.add(inside) ? 201 : 405);
      if (method == 'PUT') {
        files[inside] = (bytes: body, time: int.parse(request.headers.value('x-oc-mtime') ?? '0'));
        return end(201);
      }
      if (method == 'PROPFIND') {
        final file = files[inside];
        if (file != null) return end(207, _listing([_entry(request.uri.path, size: file.bytes.length, time: file.time)]));
        if (!folders.contains(inside)) return end(404);
        return end(207, _listing([_entry(request.uri.path)]));
      }
    }
    return end(404);
  }
}
