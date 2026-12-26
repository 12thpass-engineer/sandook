// Browse, open, download, upload, rename, delete and share.
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:open_filex/open_filex.dart';
import 'package:share_plus/share_plus.dart';

import '../api/files.dart';
import '../backup/backup.dart';
import '../backup/uploader.dart';
import '../store.dart';
import 'common.dart';
import 'services.dart';

class FilesTab extends StatefulWidget {
  const FilesTab({super.key, required this.services});
  final Services services;

  @override
  State<FilesTab> createState() => FilesTabState();
}

class FilesTabState extends State<FilesTab> {
  String _folder = '/';
  List<Entry>? _entries;
  bool _hasFailed = false;
  String? _busy;
  int _turn = 0;

  Files get _files => widget.services.files;

  @override
  void initState() {
    super.initState();
    _show('/');
  }

  /// Goes one folder up; false at the top.
  bool up() {
    if (_folder == '/') return false;
    final parent = _folder.substring(0, _folder.lastIndexOf('/'));
    _show(parent.isEmpty ? '/' : parent);
    return true;
  }

  Future<void> _show(String folder) async {
    final turn = ++_turn;
    setState(() {
      if (folder != _folder) _entries = null;
      _folder = folder;
      _hasFailed = false;
    });
    try {
      final entries = await _files.list(folder);
      if (mounted && turn == _turn) setState(() => _entries = entries);
    } catch (error) {
      debugPrint('files: $error');
      if (mounted && turn == _turn) setState(() => _hasFailed = true);
    }
  }

  /// Does something that changes files, shows that it is busy, and reads the folder again.
  Future<void> _change(String busy, Future<void> Function() action, String problem) async {
    setState(() => _busy = busy);
    await attempt(context, action, problem);
    if (!mounted) return;
    setState(() => _busy = null);
    await _show(_folder);
  }

  Future<File> _fetch(Entry entry) async {
    final folder = await Directory('${widget.services.cache!.path}/files').create(recursive: true);
    final file = File('${folder.path}/${safeName(entry.name)}');
    await widget.services.connection.download(_files.address(entry.path), file);
    return file;
  }

  Future<void> _open(Entry entry) async {
    if (entry.isFolder) return _show(entry.path);
    setState(() => _busy = 'Opening ${entry.name}');
    await attempt(context, () async {
      final result = await OpenFilex.open((await _fetch(entry)).path);
      if (result.type != ResultType.done && mounted) say(context, 'No app on this phone can open it.');
    }, 'It could not be opened.');
    if (mounted) setState(() => _busy = null);
  }

  Future<void> _download(Entry entry) async {
    setState(() => _busy = 'Downloading ${entry.name}');
    await attempt(context, () async {
      final file = await _fetch(entry);
      if (await Device.saveToDownloads(file.path, entry.name)) {
        if (mounted) say(context, 'Saved in Downloads.');
      } else {
        await SharePlus.instance.share(ShareParams(files: [XFile(file.path)]));
      }
    }, 'It could not be downloaded.');
    if (mounted) setState(() => _busy = null);
  }

  Future<void> _upload() async {
    final picked = await FilePicker.pickFiles(allowMultiple: true);
    if (picked == null || !mounted) return;
    final folder = _folder;
    var refused = 0;
    await _change('Uploading', () async {
      final uploader = Uploader(_files);
      for (final chosen in picked.files) {
        final path = chosen.path;
        if (path == null) continue;
        if (mounted) setState(() => _busy = 'Uploading ${chosen.name}');
        var name = safeName(chosen.name);
        // Nothing that is already there is written over.
        for (var number = 2; await _files.find(joinPath(folder, name)) != null; number++) {
          name = numbered(safeName(chosen.name), number);
        }
        try {
          await uploader.upload(File(path), joinPath(folder, name), modified: await File(path).lastModified());
        } on Exception {
          refused++;
        }
      }
    }, 'The upload did not finish.');
    if (mounted && refused > 0) say(context, '$refused could not be uploaded. The server takes photos, videos, documents and music.');
  }

  Future<void> _newFolder() async {
    final name = await askText(context, 'New folder');
    if (name == null || !mounted) return;
    await _change('Making the folder', () => _files.makeFolder(joinPath(_folder, safeName(name))), 'The folder could not be made. Is the name already used?');
  }

  Future<void> _rename(Entry entry) async {
    final name = await askText(context, 'Rename', value: entry.name);
    if (name == null || name == entry.name || !mounted) return;
    await _change('Renaming', () => _files.rename(entry.path, joinPath(_folder, safeName(name))), 'It could not be renamed. Is the name already used?');
  }

  Future<void> _delete(Entry entry) async {
    if (!await confirm(context, 'Delete ${entry.name}?', 'It moves to Deleted files on your server, and can be brought back from there.', 'Delete')) return;
    if (!mounted) return;
    await _change('Deleting', () => _files.delete(entry.path), 'It could not be deleted.');
  }

  Future<void> _shareWithPerson(Entry entry) async {
    final name = await askText(context, 'Share with a person', label: 'Their sign-in name');
    if (name == null || !mounted) return;
    if (await attempt(context, () => _files.shareWithPerson(entry.path, name), 'It could not be shared. Check the name.') && mounted) {
      say(context, 'Shared with $name.');
    }
  }

  Future<void> _shareByLink(Entry entry) async {
    await attempt(context, () async {
      final link = await _files.shareByLink(entry.path);
      if (!mounted) return;
      final send = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Link'),
          content: SelectableText('$link\n\nIt works on your home network.'),
          actions: [
            TextButton(
              onPressed: () {
                Clipboard.setData(ClipboardData(text: link));
                Navigator.pop(context, false);
              },
              child: const Text('Copy'),
            ),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Send')),
          ],
        ),
      );
      if (send == true) await SharePlus.instance.share(ShareParams(text: link));
    }, 'A link could not be made.');
  }

  void _menu(Entry entry) {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) {
        Widget item(IconData icon, String label, VoidCallback action) => ListTile(
              leading: Icon(icon),
              title: Text(label),
              onTap: () {
                Navigator.pop(sheet);
                action();
              },
            );
        return SafeArea(
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              ListTile(title: Text(entry.name, style: Theme.of(context).textTheme.titleMedium)),
              if (!entry.isFolder) item(Icons.download_outlined, 'Download', () => _download(entry)),
              if (entry.canShare) item(Icons.person_add_outlined, 'Share with a person', () => _shareWithPerson(entry)),
              if (entry.canShare) item(Icons.link, 'Share a link', () => _shareByLink(entry)),
              if (entry.canRename) item(Icons.edit_outlined, 'Rename', () => _rename(entry)),
              if (entry.canDelete) item(Icons.delete_outline, 'Delete', () => _delete(entry)),
            ]),
          ),
        );
      },
    );
  }

  void _add() {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
              leading: const Icon(Icons.upload_file_outlined),
              title: const Text('Upload files'),
              onTap: () {
                Navigator.pop(sheet);
                _upload();
              }),
          ListTile(
              leading: const Icon(Icons.create_new_folder_outlined),
              title: const Text('New folder'),
              onTap: () {
                Navigator.pop(sheet);
                _newFolder();
              }),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final entries = _entries;
    return Scaffold(
      appBar: AppBar(
        primary: false,
        leading: _folder == '/' ? null : IconButton(tooltip: 'Back', icon: const Icon(Icons.arrow_back), onPressed: up),
        title: Text(_folder == '/' ? 'Files' : _folder.split('/').last),
      ),
      floatingActionButton: _busy == null ? FloatingActionButton(tooltip: 'Add', onPressed: _add, child: const Icon(Icons.add)) : null,
      body: Column(children: [
        if (_busy != null) ...[
          const LinearProgressIndicator(),
          Padding(padding: const EdgeInsets.all(8), child: Text(_busy!, maxLines: 1, overflow: TextOverflow.ellipsis)),
        ],
        Expanded(
          child: _hasFailed
              ? Note(Icons.cloud_off_outlined, 'Your files could not be loaded. Are you on your home Wi-Fi?', retry: () => _show(_folder))
              : entries == null
                  ? const Center(child: CircularProgressIndicator())
                  : RefreshIndicator(
                      onRefresh: () => _show(_folder),
                      child: entries.isEmpty
                          ? ListView(children: const [Note(Icons.folder_open, 'This folder is empty.')])
                          : ListView.builder(
                              padding: const EdgeInsets.only(bottom: 96),
                              itemCount: entries.length,
                              itemBuilder: (context, index) => _row(entries[index]),
                            ),
                    ),
        ),
      ]),
    );
  }

  Widget _row(Entry entry) {
    final colors = Theme.of(context).colorScheme;
    final modified = entry.modified?.toLocal();
    return Card(
      child: ListTile(
        minTileHeight: 64,
        leading: Icon(entry.isFolder ? Icons.folder : _iconFor(entry.name), color: entry.isFolder ? colors.secondary : colors.primary, size: 32),
        title: Text(entry.name, maxLines: 1, overflow: TextOverflow.ellipsis),
        subtitle: Text([if (!entry.isFolder) formatSize(entry.size), if (modified != null) '${modified.day} ${monthNames[modified.month - 1].substring(0, 3)} ${modified.year}'].join(' · ')),
        trailing: IconButton(tooltip: 'More for ${entry.name}', icon: const Icon(Icons.more_vert), onPressed: () => _menu(entry)),
        onTap: _busy == null ? () => _open(entry) : null,
        onLongPress: () => _menu(entry),
      ),
    );
  }

  IconData _iconFor(String name) => switch (name.split('.').last.toLowerCase()) {
        'jpg' || 'jpeg' || 'png' || 'heic' || 'gif' || 'webp' => Icons.image_outlined,
        'mp4' || 'mov' || 'mkv' || 'avi' || '3gp' => Icons.movie_outlined,
        'mp3' || 'm4a' || 'wav' || 'flac' => Icons.music_note_outlined,
        'pdf' => Icons.picture_as_pdf_outlined,
        _ => Icons.description_outlined,
      };
}
