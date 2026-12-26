// One photo or video on the whole screen.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';
import 'package:video_player/video_player.dart';

import '../api/files.dart';
import '../api/photos.dart';
import '../backup/backup.dart';
import 'common.dart';
import 'photos.dart';
import 'services.dart';
import 'theme.dart';

class Viewer extends StatefulWidget {
  const Viewer({super.key, required this.services, required this.timeline, required this.index});
  final Services services;
  final Timeline timeline;
  final int index;

  @override
  State<Viewer> createState() => _ViewerState();
}

class _ViewerState extends State<Viewer> {
  late final _pages = PageController(initialPage: widget.index);
  late int _index = widget.index;
  Photo? _photo;
  bool _isZoomed = false;
  bool _isSharing = false;

  @override
  void initState() {
    super.initState();
    _find();
  }

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  Future<void> _find() async {
    final index = _index;
    final photo = await widget.timeline.at(index).then<Photo?>((photo) => photo, onError: (Object _) => null);
    if (mounted && index == _index) setState(() => _photo = photo);
  }

  Future<void> _like(Photo photo) async {
    if (await attempt(context, () => widget.services.photos.setFavorite(photo.id, !photo.isFavorite), 'Only your own photos can be favourites.')) {
      setState(() => photo.isFavorite = !photo.isFavorite);
      widget.timeline.changed();
    }
  }

  Future<void> _share(Photo photo) async {
    setState(() => _isSharing = true);
    await attempt(context, () async {
      final services = widget.services;
      final name = safeName(await services.photos.fileName(photo.id));
      final folder = await Directory('${services.cache!.path}/shared').create(recursive: true);
      final file = File('${folder.path}/$name');
      await services.connection.download(Photos.original(photo.id), file, headers: {'cookie': await services.photos.cookie()}, signIn: false);
      await SharePlus.instance.share(ShareParams(files: [XFile(file.path)]));
    }, 'This could not be shared.');
    if (mounted) setState(() => _isSharing = false);
  }

  Future<void> _delete(Photo photo) async {
    if (!await confirm(context, 'Delete this ${photo.isVideo ? 'video' : 'photo'}?',
        'It moves to Deleted files on your server, and can be brought back from there.', 'Delete')) {
      return;
    }
    if (!mounted) return;
    var isDeleted = false;
    final worked = await attempt(context, () async => isDeleted = await widget.services.photos.delete(photo.id), 'It could not be deleted.');
    if (!mounted || !worked) return;
    if (!isDeleted) {
      say(context, 'You can’t delete this. It is read-only or belongs to someone else.');
      return;
    }
    widget.timeline.remove(photo);
    if (widget.timeline.length == 0) {
      Navigator.pop(context);
      return;
    }
    setState(() {
      _index = _index.clamp(0, widget.timeline.length - 1);
      _photo = null;
      _isZoomed = false;
    });
    await _find();
  }

  @override
  Widget build(BuildContext context) {
    final photo = _photo;
    return Theme(
      data: sandookTheme(Brightness.dark),
      child: Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(
          backgroundColor: Colors.black,
          foregroundColor: Colors.white,
          title: Text(photo == null ? '' : formatDay(photo.takenAt), style: const TextStyle(fontSize: 16)),
        ),
        body: PageView.builder(
          controller: _pages,
          // While zoomed in, a swipe moves around the picture.
          physics: _isZoomed ? const NeverScrollableScrollPhysics() : null,
          itemCount: widget.timeline.length,
          onPageChanged: (index) {
            setState(() {
              _index = index;
              _photo = null;
              _isZoomed = false;
            });
            _find();
          },
          itemBuilder: (context, index) => _Page(
            key: ValueKey('$index of ${widget.timeline.length}'),
            services: widget.services,
            timeline: widget.timeline,
            index: index,
            isCurrent: index == _index,
            onZoom: (isZoomed) {
              if (isZoomed != _isZoomed) setState(() => _isZoomed = isZoomed);
            },
          ),
        ),
        bottomNavigationBar: photo == null
            ? null
            : SafeArea(
                child: Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
                  _action(photo.isFavorite ? Icons.favorite : Icons.favorite_border, 'Favourite', () => _like(photo)),
                  _action(Icons.share_outlined, _isSharing ? 'Preparing…' : 'Share', _isSharing ? null : () => _share(photo)),
                  _action(Icons.delete_outline, 'Delete', () => _delete(photo)),
                ]),
              ),
      ),
    );
  }

  Widget _action(IconData icon, String label, VoidCallback? onPressed) => TextButton(
        style: TextButton.styleFrom(foregroundColor: Colors.white, minimumSize: const Size(96, 64)),
        onPressed: onPressed,
        child: Column(mainAxisSize: MainAxisSize.min, children: [Icon(icon), const SizedBox(height: 4), Text(label)]),
      );
}

class _Page extends StatefulWidget {
  const _Page({super.key, required this.services, required this.timeline, required this.index, required this.isCurrent, required this.onZoom});
  final Services services;
  final Timeline timeline;
  final int index;
  final bool isCurrent;
  final void Function(bool isZoomed) onZoom;

  @override
  State<_Page> createState() => _PageState();
}

class _PageState extends State<_Page> {
  late final Future<Photo> _photo = widget.timeline.at(widget.index);
  final _zoom = TransformationController();

  @override
  void dispose() {
    _zoom.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FutureBuilder(
        future: _photo,
        builder: (context, snapshot) {
          final photo = snapshot.data;
          if (snapshot.hasError) return const Note(Icons.cloud_off_outlined, 'This could not be loaded.');
          if (photo == null) return const Center(child: CircularProgressIndicator());
          final picture = Image(
            image: ServerImage(widget.services, photo.id, isLarge: true),
            fit: BoxFit.contain,
            width: double.infinity,
            height: double.infinity,
            gaplessPlayback: true,
            errorBuilder: (context, _, _) => const Note(Icons.hourglass_empty, 'This picture is not ready yet.'),
          );
          if (photo.isVideo) return widget.isCurrent ? _Video(services: widget.services, id: photo.id, still: picture) : picture;
          return InteractiveViewer(
            transformationController: _zoom,
            maxScale: 6,
            onInteractionEnd: (_) => widget.onZoom(_zoom.value.getMaxScaleOnAxis() > 1.05),
            child: picture,
          );
        },
      );
}

class _Video extends StatefulWidget {
  const _Video({required this.services, required this.id, required this.still});
  final Services services;
  final String id;
  final Widget still;

  @override
  State<_Video> createState() => _VideoState();
}

class _VideoState extends State<_Video> {
  VideoPlayerController? _player;
  bool _hasFailed = false;

  @override
  void initState() {
    super.initState();
    _open();
  }

  Future<void> _open() async {
    VideoPlayerController? player;
    try {
      final services = widget.services;
      final cookie = await services.photos.cookie();
      if (services.connection.pin != null) {
        // Android's player doesn't know the server's own certificate, so the video is fetched first.
        final folder = await Directory('${services.cache!.path}/videos').create(recursive: true);
        final file = File('${folder.path}/${encodePath(widget.id).replaceAll('/', '_')}');
        if (!await file.exists()) await services.connection.download(Photos.video(widget.id), file, headers: {'cookie': cookie}, signIn: false);
        player = VideoPlayerController.file(file);
      } else {
        player = VideoPlayerController.networkUrl(services.connection.address(Photos.video(widget.id)), httpHeaders: {'cookie': cookie});
      }
      await player.initialize();
      if (!mounted) return await player.dispose();
      setState(() => _player = player);
      await player.play();
    } catch (error) {
      debugPrint('video: $error');
      await player?.dispose();
      if (mounted) setState(() => _hasFailed = true);
    }
  }

  @override
  void dispose() {
    _player?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final player = _player;
    if (_hasFailed) return const Note(Icons.hourglass_empty, 'This video isn’t ready to play yet. Try again in a few minutes.');
    if (player == null) return Stack(alignment: Alignment.center, children: [widget.still, const CircularProgressIndicator()]);
    return ValueListenableBuilder(
      valueListenable: player,
      builder: (context, value, _) => Semantics(
        button: true,
        label: value.isPlaying ? 'Pause' : 'Play',
        child: GestureDetector(
          onTap: () => value.isPlaying ? player.pause() : player.play(),
          child: Stack(alignment: Alignment.center, children: [
            Center(child: AspectRatio(aspectRatio: value.aspectRatio, child: VideoPlayer(player))),
            if (!value.isPlaying) const Icon(Icons.play_circle_fill, color: Colors.white, size: 72),
            Positioned(left: 16, right: 16, bottom: 8, child: VideoProgressIndicator(player, allowScrubbing: true, padding: const EdgeInsets.symmetric(vertical: 20))),
          ]),
        ),
      ),
    );
  }
}
