// The photo timeline. It has its own cookie, which being signed in is enough to get.
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'connection.dart';
import 'files.dart';

const cookieName = 'immich_access_token';

class Photo {
  Photo({required this.id, required this.takenAt, this.isVideo = false, this.isFavorite = false});
  final String id;

  /// The time on the clock where it was taken.
  final DateTime takenAt;
  final bool isVideo;
  bool isFavorite;
}

class Bucket {
  Bucket(this.name, this.count);

  /// The first day of the month, as the server writes it.
  final String name;
  int count;
}

List<Bucket> parseBuckets(List<dynamic> json) =>
    [for (final item in json) Bucket(item['timeBucket'] as String, (item['count'] as num).toInt())];

/// The server sends one list for each property of the photos in a month.
List<Photo> parseMonth(Map<String, dynamic> month) {
  final ids = (month['id'] as List).cast<String>();
  return [
    for (var i = 0; i < ids.length; i++)
      Photo(
        id: ids[i],
        takenAt: _readTime(month['fileCreatedAt'][i] as String)
            .add(Duration(minutes: (((month['localOffsetHours']?[i] ?? 0) as num) * 60).round())),
        isVideo: month['isImage'][i] != true,
        isFavorite: month['isFavorite'][i] == true,
      ),
  ];
}

DateTime _readTime(String text) {
  final plain = text.replaceFirst(' ', 'T').replaceFirst(RegExp(r'(Z|\+00(:00)?)$'), '');
  return DateTime.parse('${plain}Z');
}

/// A photo from a search.
Photo parseAsset(Map<String, dynamic> asset) => Photo(
      id: asset['id'] as String,
      takenAt: _readTime((asset['localDateTime'] ?? asset['fileCreatedAt']) as String),
      isVideo: asset['type'] == 'VIDEO',
      isFavorite: asset['isFavorite'] == true,
    );

class Photos {
  Photos(this.connection, this.files);
  final Connection connection;
  final Files files;
  Future<String>? _session;

  Future<String> _openSession() async {
    final response = await connection.send('POST', '/index.php/apps/sandook/session');
    final cookie = RegExp('$cookieName=([^;,]+)').firstMatch(response.headers['set-cookie'] ?? '')?[1];
    if (cookie == null || cookie == 'deleted') throw ServerRefused(503, 'no photo sign-in');
    return '$cookieName=$cookie';
  }

  Future<String> cookie() async {
    try {
      return await (_session ??= _openSession());
    } catch (_) {
      _session = null;
      rethrow;
    }
  }

  Future<http.Response> _send(String method, String route, [Object? body]) async {
    for (var attempt = 0;; attempt++) {
      final response = await connection.send(method, '/photos-api$route',
          headers: {'cookie': await cookie(), if (body != null) 'content-type': 'application/json'},
          body: body == null ? null : jsonEncode(body),
          signIn: false,
          also: {401});
      if (response.statusCode != 401) return response;
      _session = null;
      if (attempt > 0) throw ServerRefused(401, route);
    }
  }

  Future<dynamic> _json(String method, String route, [Object? body]) async =>
      jsonDecode(utf8.decode((await _send(method, route, body)).bodyBytes));

  Future<List<Bucket>> buckets() async => parseBuckets(await _json('GET', '/timeline/buckets?withPartners=true&visibility=timeline') as List);

  Future<List<Photo>> month(String bucket) async => parseMonth((await _json(
          'GET', '/timeline/bucket?withPartners=true&visibility=timeline&timeBucket=${Uri.encodeQueryComponent(bucket)}') as Map)
      .cast<String, dynamic>());

  /// By file name, and by what is in the picture when the server can tell.
  Future<List<Photo>> search(String text) async {
    Future<List<Photo>> ask(String route, Map<String, Object> question) async {
      final answer = await _json('POST', route, question) as Map;
      return [for (final asset in answer['assets']['items'] as List) parseAsset((asset as Map).cast<String, dynamic>())];
    }

    final byName = await ask('/search/metadata', {'originalFileName': text, 'size': 250});
    final alike = await ask('/search/smart', {'query': text, 'size': 50}).catchError((Object _) => <Photo>[]);
    final known = <String>{};
    return [...byName, ...alike].where((photo) => known.add(photo.id)).toList()..sort((a, b) => b.takenAt.compareTo(a.takenAt));
  }

  Future<void> setFavorite(String id, bool isFavorite) => _send('PUT', '/assets/$id', {'isFavorite': isFavorite});

  static String thumbnail(String id, {bool isLarge = false}) => '/photos-api/assets/$id/thumbnail${isLarge ? '?size=preview' : ''}';
  static String video(String id) => '/photos-api/assets/$id/video/playback';
  static String original(String id) => '/photos-api/assets/$id/original';

  Future<String> fileName(String id) async => ((await _json('GET', '/assets/$id')) as Map)['originalFileName'] as String;

  /// Where a photo is among the person's own files, as deleting is done there.
  Future<({String path, bool canDelete})?> findFile(String id) async {
    final response = await connection.send('POST', '/index.php/apps/sandook/files',
        headers: {'content-type': 'application/json'}, body: jsonEncode({'assetIds': [id]}));
    final found = (jsonDecode(utf8.decode(response.bodyBytes)) as Map)['files'];
    final file = found is Map ? found[id] : null;
    return file == null ? null : (path: file['path'] as String, canDelete: file['canDelete'] == true);
  }

  /// Returns false when it isn't the person's to delete.
  Future<bool> delete(String id) async {
    final file = await findFile(id);
    if (file == null || !file.canDelete) return false;
    await files.delete(file.path);
    return true;
  }
}
