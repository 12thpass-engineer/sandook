// Sends one file. Large ones go in pieces, so an interrupted upload carries on where it stopped.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart';

import '../api/connection.dart';
import '../api/files.dart';

/// The time for this run is up. What was sent stays on the server.
class Interrupted implements Exception {}

class Uploader {
  Uploader(this.files, {this.chunkSize = 10 * 1024 * 1024});
  final Files files;
  final int chunkSize;

  Connection get _connection => files.connection;

  Future<void> _put(String address, File file, int start, int end, Map<String, String> headers) async {
    final response = await _connection.open('PUT', address, headers: headers, stream: file.openRead(start, end), length: end - start);
    await response.stream.drain<void>();
    if (response.statusCode < 200 || response.statusCode >= 300) throw ServerRefused(response.statusCode, 'PUT');
  }

  Future<void> upload(File file, String target, {DateTime? modified, bool Function()? shouldStop}) async {
    final size = await file.length();
    final destination = _connection.address(files.address(target)).toString();
    final time = {if (modified != null) 'x-oc-mtime': '${modified.millisecondsSinceEpoch ~/ 1000}'};
    if (size <= chunkSize) {
      await _put(files.address(target), file, 0, size, time);
      return;
    }
    // The same file to the same place always gets the same folder, which is what makes carrying on possible.
    final id = sha1.convert(utf8.encode('$target\n$size\n${modified?.millisecondsSinceEpoch}')).toString();
    final folder = '/remote.php/dav/uploads/${Uri.encodeComponent(files.userId)}/sandook-$id';
    final headers = {'destination': destination, 'oc-total-length': '$size'};
    await _connection.send('MKCOL', folder, headers: headers, also: {405});

    final listing = await _connection.send('PROPFIND', folder, headers: {'depth': '1'});
    final sent = {
      for (final entry in parseListing(utf8.decode(listing.bodyBytes), '/remote.php/dav/uploads/${files.userId}/sandook-$id'))
        entry.name: entry.size,
    };
    // At most 10000 pieces are allowed.
    final piece = max(chunkSize, (size / 10000).ceil());
    for (var start = 0, number = 1; start < size; start += piece, number++) {
      final name = '$number'.padLeft(5, '0');
      final end = min(start + piece, size);
      if (sent[name] == end - start) continue;
      if (shouldStop?.call() ?? false) throw Interrupted();
      await _put('$folder/$name', file, start, end, headers);
    }
    await _connection.send('MOVE', '$folder/.file', headers: {...headers, ...time});
  }
}
