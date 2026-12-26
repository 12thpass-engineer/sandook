// What the screens work with once someone is signed in.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../api/account.dart';
import '../api/connection.dart';
import '../api/files.dart';
import '../api/photos.dart';
import '../backup/runner.dart';

class Services {
  Services({required this.account, required this.connection, required this.backup, required this.cache})
      : files = Files(connection, account.userId) {
    photos = Photos(connection, files);
  }

  final Account account;
  final Connection connection;
  final Files files;
  late final Photos photos;
  final BackupControl backup;

  /// Where pictures are kept so they are fetched once. Null keeps nothing.
  final Directory? cache;

  Directory? get pictures => cache == null ? null : Directory('${cache!.path}/pictures');

  Future<void> forget() async {
    if (cache == null) return;
    for (final name in ['pictures', 'videos', 'files', 'shared']) {
      final kept = Directory('${cache!.path}/$name');
      if (await kept.exists()) await kept.delete(recursive: true);
    }
  }
}

/// A photo's thumbnail or large view, from the phone when it was seen before.
class ServerImage extends ImageProvider<ServerImage> {
  const ServerImage(this.services, this.id, {this.isLarge = false});
  final Services services;
  final String id;
  final bool isLarge;

  @override
  Future<ServerImage> obtainKey(ImageConfiguration configuration) => SynchronousFuture(this);

  @override
  ImageStreamCompleter loadImage(ServerImage key, ImageDecoderCallback decode) => MultiFrameImageStreamCompleter(codec: _load(decode), scale: 1);

  Future<ui.Codec> _load(ImageDecoderCallback decode) async {
    try {
      final folder = services.pictures;
      final kept = folder == null ? null : File('${folder.path}/${isLarge ? 'large' : 'small'}-${Uri.encodeComponent(id)}');
      var bytes = kept != null && await kept.exists() ? await kept.readAsBytes() : null;
      if (bytes == null) {
        final response = await services.connection.send('GET', Photos.thumbnail(id, isLarge: isLarge),
            headers: {'cookie': await services.photos.cookie()}, signIn: false);
        bytes = response.bodyBytes;
        if (kept != null) {
          await folder!.create(recursive: true);
          await kept.writeAsBytes(bytes);
        }
      }
      return await decode(await ui.ImmutableBuffer.fromUint8List(bytes));
    } catch (_) {
      // So it is asked for again later, for example when the server was still preparing it.
      PaintingBinding.instance.imageCache.evict(this);
      rethrow;
    }
  }

  @override
  bool operator ==(Object other) => other is ServerImage && other.id == id && other.isLarge == isLarge && other.services == services;

  @override
  int get hashCode => Object.hash(services, id, isLarge);
}
