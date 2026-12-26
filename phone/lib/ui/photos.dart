// Photos by month and day. Only what is near the screen is loaded, so thousands stay smooth.
import 'package:flutter/material.dart';

import '../api/photos.dart';
import 'common.dart';
import 'services.dart';
import 'viewer.dart';

/// The photos of the whole timeline, or of a search, loaded one month at a time.
class Timeline extends ChangeNotifier {
  Timeline(this.buckets, this._load);
  final List<Bucket> buckets;
  final Future<List<Photo>> Function(String bucket) _load;
  final _months = <String, List<Photo>>{};
  final _loading = <String, Future<List<Photo>>>{};
  final failed = <String>{};

  factory Timeline.of(List<Photo> found) {
    final months = <String, List<Photo>>{};
    for (final photo in found) {
      months.putIfAbsent('${photo.takenAt.year}-${photo.takenAt.month.toString().padLeft(2, '0')}-01', () => []).add(photo);
    }
    final timeline = Timeline([for (final month in months.entries) Bucket(month.key, month.value.length)], (name) async => months[name]!);
    timeline._months.addAll(months);
    return timeline;
  }

  int get length => buckets.fold(0, (sum, bucket) => sum + bucket.count);
  List<Photo>? loaded(String name) => _months[name];

  Future<List<Photo>> load(String name) => _months.containsKey(name)
      ? Future.value(_months[name])
      : _loading[name] ??= _load(name).then((photos) {
          _months[name] = photos;
          buckets.firstWhere((bucket) => bucket.name == name).count = photos.length;
          _loading.remove(name);
          notifyListeners();
          return photos;
        }, onError: (Object error) {
          _loading.remove(name);
          failed.add(name);
          notifyListeners();
          throw error;
        });

  /// Asks for a month while it is being drawn.
  void want(String name) {
    if (_months.containsKey(name) || _loading.containsKey(name) || failed.contains(name)) return;
    Future.microtask(() => load(name).then((_) {}, onError: (Object _) {}));
  }

  /// The photo at a place in the whole timeline, for swiping.
  Future<Photo> at(int index) async {
    var rest = index;
    for (final bucket in buckets) {
      if (rest < bucket.count) return (await load(bucket.name))[rest];
      rest -= bucket.count;
    }
    throw RangeError.index(index, this);
  }

  int indexOf(Photo photo) {
    var before = 0;
    for (final bucket in buckets) {
      final found = _months[bucket.name]?.indexOf(photo) ?? -1;
      if (found >= 0) return before + found;
      before += bucket.count;
    }
    return 0;
  }

  void remove(Photo photo) {
    for (final bucket in buckets) {
      if (_months[bucket.name]?.remove(photo) ?? false) bucket.count--;
    }
    buckets.removeWhere((bucket) => bucket.count == 0);
    notifyListeners();
  }

  void changed() => notifyListeners();
}

class PhotosTab extends StatefulWidget {
  const PhotosTab({super.key, required this.services});
  final Services services;

  @override
  State<PhotosTab> createState() => _PhotosTabState();
}

class _PhotosTabState extends State<PhotosTab> {
  final _search = TextEditingController();
  Timeline? _timeline;
  bool _hasFailed = false;
  bool _isSearch = false;
  int _turn = 0;

  @override
  void initState() {
    super.initState();
    _show();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _show() async {
    final turn = ++_turn;
    final text = _search.text.trim();
    setState(() {
      _hasFailed = false;
      _isSearch = text.isNotEmpty;
      if (_isSearch) _timeline = null;
    });
    try {
      final photos = widget.services.photos;
      final timeline = text.isEmpty ? Timeline(await photos.buckets(), photos.month) : Timeline.of(await photos.search(text));
      if (mounted && turn == _turn) setState(() => _timeline = timeline);
    } catch (error) {
      debugPrint('photos: $error');
      if (mounted && turn == _turn) setState(() => _hasFailed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final timeline = _timeline;
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
        child: TextField(
          controller: _search,
          textInputAction: TextInputAction.search,
          onSubmitted: (_) => _show(),
          decoration: InputDecoration(
            hintText: 'Search your photos',
            prefixIcon: const Icon(Icons.search),
            suffixIcon: _isSearch
                ? IconButton(
                    tooltip: 'Clear search',
                    icon: const Icon(Icons.close),
                    onPressed: () {
                      _search.clear();
                      _show();
                    })
                : null,
          ),
        ),
      ),
      Expanded(
        child: _hasFailed
            ? Note(Icons.cloud_off_outlined, 'Your photos could not be loaded. Are you on your home Wi-Fi?', retry: _show)
            : timeline == null
                ? const Center(child: CircularProgressIndicator())
                : RefreshIndicator(onRefresh: _show, child: ListenableBuilder(listenable: timeline, builder: (context, _) => _grid(timeline))),
      ),
    ]);
  }

  Widget _grid(Timeline timeline) {
    if (timeline.buckets.isEmpty) {
      return ListView(children: [Note(Icons.photo_library_outlined, _isSearch ? 'Nothing found.' : 'No photos yet. Turn on backup in Settings.')]);
    }
    return LayoutBuilder(builder: (context, size) {
      final layout = SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: (size.maxWidth / 120).floor().clamp(3, 8), mainAxisSpacing: 2, crossAxisSpacing: 2);
      return CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [for (final bucket in timeline.buckets) ..._month(timeline, bucket, layout)],
      );
    });
  }

  List<Widget> _month(Timeline timeline, Bucket bucket, SliverGridDelegate layout) {
    final month = DateTime.parse(bucket.name.substring(0, 10));
    final photos = timeline.loaded(bucket.name);
    Widget title(String text, {bool isLarge = false}) => SliverToBoxAdapter(
          child: Padding(
            padding: EdgeInsets.fromLTRB(12, isLarge ? 20 : 12, 12, 8),
            child: Text(text, style: isLarge ? Theme.of(context).textTheme.titleLarge : Theme.of(context).textTheme.titleSmall),
          ),
        );
    if (photos == null) {
      final hasFailed = timeline.failed.contains(bucket.name);
      return [
        title(formatMonth(month), isLarge: true),
        SliverGrid(
          gridDelegate: layout,
          delegate: SliverChildBuilderDelegate((context, index) {
            timeline.want(bucket.name);
            final box = ColoredBox(color: Theme.of(context).colorScheme.surfaceContainerHighest);
            return !hasFailed || index > 0
                ? box
                : IconButton(
                    tooltip: 'Try again',
                    icon: const Icon(Icons.refresh),
                    onPressed: () {
                      timeline.failed.remove(bucket.name);
                      timeline.changed();
                    });
          }, childCount: bucket.count),
        ),
      ];
    }
    final days = <int, List<Photo>>{};
    for (final photo in photos) {
      days.putIfAbsent(photo.takenAt.day, () => []).add(photo);
    }
    return [
      title(formatMonth(month), isLarge: true),
      for (final day in days.values) ...[
        title(formatDay(day.first.takenAt)),
        SliverGrid(
          gridDelegate: layout,
          delegate: SliverChildBuilderDelegate((context, index) => _tile(timeline, day[index]), childCount: day.length),
        ),
      ],
    ];
  }

  Widget _tile(Timeline timeline, Photo photo) => Semantics(
        button: true,
        label: '${photo.isVideo ? 'Video' : 'Photo'} from ${formatDay(photo.takenAt)}',
        child: GestureDetector(
          onTap: () => Navigator.push(
              context, MaterialPageRoute<void>(builder: (_) => Viewer(services: widget.services, timeline: timeline, index: timeline.indexOf(photo)))),
          child: Stack(fit: StackFit.expand, children: [
            Image(
              image: ResizeImage(ServerImage(widget.services, photo.id), width: 300),
              fit: BoxFit.cover,
              excludeFromSemantics: true,
              errorBuilder: (context, _, _) => ColoredBox(color: Theme.of(context).colorScheme.surfaceContainerHighest, child: const Icon(Icons.hourglass_empty)),
              frameBuilder: (context, child, frame, wasLoaded) =>
                  frame != null || wasLoaded ? child : ColoredBox(color: Theme.of(context).colorScheme.surfaceContainerHighest),
            ),
            if (photo.isVideo) const Positioned(top: 4, right: 4, child: Icon(Icons.play_circle_fill, color: Colors.white, size: 22)),
            if (photo.isFavorite) const Positioned(bottom: 4, left: 4, child: Icon(Icons.favorite, color: Colors.white, size: 18)),
          ]),
        ),
      );
}
