// Files over WebDAV, and sharing.
import 'dart:convert';

import 'package:xml/xml.dart';

import 'connection.dart';

/// Encodes every part of a path such as /Trips/Goa #1, and keeps the slashes.
String encodePath(String path) => path.split('/').map(Uri.encodeComponent).join('/');

String joinPath(String folder, String name) => folder == '/' ? '/$name' : '$folder/$name';

class Entry {
  const Entry({required this.path, required this.isFolder, this.size = 0, this.modified, this.permissions = ''});

  /// From the person's own top folder, such as /Photos/a.jpg.
  final String path;
  final bool isFolder;
  final int size;
  final DateTime? modified;
  final String permissions;

  String get name => path.split('/').last;
  bool get canDelete => permissions.contains('D');
  bool get canRename => permissions.contains('N');
  bool get canShare => permissions.contains('R');
}

const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// Dates such as "Sat, 26 Dec 2026 15:04:05 GMT".
DateTime? parseHttpDate(String text) {
  final match = RegExp(r'(\d{1,2}) (\w{3}) (\d{4}) (\d\d):(\d\d):(\d\d)').firstMatch(text);
  if (match == null) return null;
  final month = _months.indexOf(match[2]!) + 1;
  if (month == 0) return null;
  return DateTime.utc(int.parse(match[3]!), month, int.parse(match[1]!), int.parse(match[4]!), int.parse(match[5]!), int.parse(match[6]!));
}

Iterable<XmlElement> _find(XmlNode node, String local) =>
    node.descendants.whereType<XmlElement>().where((element) => element.name.local == local);

/// Reads the answer to PROPFIND. [root] is the decoded path of the person's top folder on the server.
List<Entry> parseListing(String body, String root) {
  final entries = <Entry>[];
  for (final response in _find(XmlDocument.parse(body), 'response')) {
    final href = Uri.decodeComponent(_find(response, 'href').first.innerText);
    final start = href.indexOf(root);
    if (start < 0) continue;
    var path = href.substring(start + root.length);
    while (path.endsWith('/')) {
      path = path.substring(0, path.length - 1);
    }
    // Only what was found counts; the server lists what a thing doesn't have separately.
    String value(String name) {
      for (final part in _find(response, 'propstat')) {
        if (!_find(part, 'status').first.innerText.contains(' 200 ')) continue;
        for (final element in _find(part, name)) {
          return element.innerText;
        }
      }
      return '';
    }

    final isFolder = _find(response, 'collection').isNotEmpty;
    entries.add(Entry(
      path: path.isEmpty ? '/' : path,
      isFolder: isFolder,
      size: int.tryParse(value(isFolder ? 'size' : 'getcontentlength')) ?? 0,
      modified: parseHttpDate(value('getlastmodified')),
      permissions: value('permissions'),
    ));
  }
  return entries;
}

class Files {
  Files(this.connection, this.userId);
  final Connection connection;
  final String userId;

  static const _properties = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop>'
      '<d:resourcetype/><d:getcontentlength/><d:getlastmodified/><oc:size/><oc:permissions/></d:prop></d:propfind>';

  String get _root => '/remote.php/dav/files/$userId';
  String address(String path) => '/remote.php/dav/files/${Uri.encodeComponent(userId)}${path == '/' ? '' : encodePath(path)}';

  Future<List<Entry>> _propfind(String path, String depth) async {
    final response = await connection.send('PROPFIND', address(path), headers: {'depth': depth, 'content-type': 'application/xml'}, body: _properties);
    return parseListing(utf8.decode(response.bodyBytes), _root);
  }

  /// Folders first, then files, by name.
  Future<List<Entry>> list(String folder) async {
    final entries = (await _propfind(folder, '1')).where((entry) => entry.path != folder).toList();
    entries.sort((a, b) => a.isFolder == b.isFolder ? a.name.toLowerCase().compareTo(b.name.toLowerCase()) : (a.isFolder ? -1 : 1));
    return entries;
  }

  Future<Entry?> find(String path) async {
    try {
      return (await _propfind(path, '0')).firstOrNull;
    } on ServerRefused catch (error) {
      if (error.status == 404) return null;
      rethrow;
    }
  }

  /// Fine when the folder is already there.
  Future<void> ensureFolder(String path) async {
    var so = '';
    for (final part in path.split('/').where((part) => part.isNotEmpty)) {
      so = '$so/$part';
      await connection.send('MKCOL', address(so), also: {405});
    }
  }

  Future<void> makeFolder(String path) => connection.send('MKCOL', address(path));

  Future<void> rename(String from, String to) => connection.send('MOVE', address(from),
      headers: {'destination': connection.address(address(to)).toString(), 'overwrite': 'F'});

  /// The server keeps deleted files, so they can come back.
  Future<void> delete(String path) => connection.send('DELETE', address(path));

  Future<Map<String, dynamic>> _share(Map<String, String> values) async {
    final response = await connection.send('POST', '/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json', body: values);
    return ((jsonDecode(utf8.decode(response.bodyBytes)) as Map)['ocs']['data'] as Map).cast<String, dynamic>();
  }

  Future<void> shareWithPerson(String path, String name) => _share({'path': path, 'shareType': '0', 'shareWith': name, 'permissions': '1'});

  /// A link anyone on the home network can open to see it.
  Future<String> shareByLink(String path) async => (await _share({'path': path, 'shareType': '3'}))['url'] as String;
}
