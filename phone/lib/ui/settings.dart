// Backup, which albums, charging only, sign out and the version. Nothing more.
import 'dart:async';

import 'package:flutter/material.dart';

import '../backup/runner.dart';
import 'common.dart';
import 'services.dart';

const appVersion = '0.1.0';

class SettingsTab extends StatefulWidget {
  const SettingsTab({super.key, required this.services, required this.onSignOut});
  final Services services;
  final Future<void> Function() onSignOut;

  @override
  State<SettingsTab> createState() => _SettingsTabState();
}

class _SettingsTabState extends State<SettingsTab> {
  BackupStatus _status = const BackupStatus();
  List<Album>? _albums;
  Timer? _timer;

  BackupControl get _backup => widget.services.backup;

  @override
  void initState() {
    super.initState();
    _read().then((_) {
      if (_status.isOn) _readAlbums();
    });
    _timer = Timer.periodic(const Duration(seconds: 2), (_) => _read());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _read() async {
    final status = await _backup.status();
    if (mounted) setState(() => _status = status);
  }

  Future<List<Album>?> _readAlbums() async {
    final albums = await _backup.albums();
    if (mounted) setState(() => _albums = albums);
    return albums;
  }

  Future<void> _save({bool? isOn, Set<String>? albums, bool? chargingOnly}) async {
    await attempt(context, () async {
      await _backup.save(isOn: isOn ?? _status.isOn, albums: albums ?? _status.albums, chargingOnly: chargingOnly ?? _status.chargingOnly);
      await _read();
      if (_status.isOn) unawaited(_backup.runNow().catchError((Object error) => debugPrint('backup: $error')));
    }, 'The setting could not be saved.');
  }

  Future<void> _turn(bool isOn) async {
    if (!isOn) return _save(isOn: false);
    final albums = await _readAlbums();
    if (!mounted) return;
    if (albums == null) {
      say(context, 'Allow access to photos for Sandook in the phone’s settings.');
      return;
    }
    // The camera's album is what most people mean.
    final chosen = _status.albums.isNotEmpty ? _status.albums : {for (final album in albums.where((album) => album.name == 'Camera')) album.id};
    await _save(isOn: true, albums: chosen);
    if (chosen.isEmpty && mounted) await _choose();
  }

  Future<void> _choose() async {
    final albums = _albums ?? await _readAlbums();
    if (albums == null || !mounted) return;
    final chosen = {..._status.albums};
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) => StatefulBuilder(
        builder: (context, redraw) => SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.7),
            child: ListView(shrinkWrap: true, children: [
              for (final album in albums)
                CheckboxListTile(
                  title: Text(album.name),
                  subtitle: Text('${album.count}'),
                  value: chosen.contains(album.id),
                  onChanged: (isChosen) => redraw(() => isChosen == true ? chosen.add(album.id) : chosen.remove(album.id)),
                ),
              Padding(padding: const EdgeInsets.all(16), child: FilledButton(onPressed: () => Navigator.pop(context), child: const Text('Done'))),
            ]),
          ),
        ),
      ),
    );
    if (mounted) await _save(albums: chosen);
  }

  Future<void> _signOut() async {
    if (!await confirm(context, 'Sign out?', 'Backup stops. Photos on this phone and on your server stay where they are.', 'Sign out')) return;
    await widget.onSignOut();
  }

  String get _albumNames {
    final names = _albums?.where((album) => _status.albums.contains(album.id)).map((album) => album.name).join(', ');
    if (_status.albums.isEmpty) return 'None chosen';
    return names == null || names.isEmpty ? '${_status.albums.length} chosen' : names;
  }

  String get _state {
    if (!_status.isOn) return 'Off';
    if (_status.progress != null) return _status.progress!;
    final at = _status.lastAt;
    final when = at == null ? '' : '\n${formatDay(at)}, ${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';
    return '${_status.last ?? 'Starts on Wi-Fi'}$when';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    Widget title(String text) => Padding(
        padding: const EdgeInsets.fromLTRB(24, 16, 24, 8), child: Text(text, style: theme.textTheme.titleSmall?.copyWith(color: theme.colorScheme.primary)));
    return ListView(padding: const EdgeInsets.only(bottom: 16), children: [
      Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 0), child: Text('Settings', style: theme.textTheme.headlineSmall)),
      title('Photo backup'),
      Card(
        child: Column(children: [
          SwitchListTile(title: const Text('Back up photos and videos'), subtitle: Text(_state), value: _status.isOn, onChanged: _turn),
          if (_status.progress != null) const LinearProgressIndicator(),
          ListTile(
              enabled: _status.isOn, title: const Text('Albums'), subtitle: Text(_albumNames), trailing: const Icon(Icons.chevron_right), onTap: _choose),
          SwitchListTile(
              title: const Text('Only while charging'),
              value: _status.chargingOnly,
              onChanged: _status.isOn ? (value) => _save(chargingOnly: value) : null),
        ]),
      ),
      title('Account'),
      Card(
        child: ListTile(
          title: const Text('Sign out'),
          subtitle: Text('${widget.services.account.login} on ${Uri.parse(widget.services.account.server).host}'),
          leading: const Icon(Icons.logout),
          onTap: _signOut,
        ),
      ),
      const Padding(padding: EdgeInsets.all(24), child: Text('Sandook $appVersion', textAlign: TextAlign.center)),
    ]);
  }
}
