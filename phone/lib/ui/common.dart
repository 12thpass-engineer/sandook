import 'package:flutter/material.dart';

void say(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text), behavior: SnackBarBehavior.floating));
}

/// Runs something, and says in plain words when it didn't work.
Future<bool> attempt(BuildContext context, Future<void> Function() action, String problem) async {
  try {
    await action();
    return true;
  } catch (error) {
    debugPrint('$problem $error');
    if (context.mounted) say(context, problem);
    return false;
  }
}

Future<bool> confirm(BuildContext context, String title, String text, String yes) async =>
    await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: Text(text),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(yes)),
        ],
      ),
    ) ??
    false;

Future<String?> askText(BuildContext context, String title, {String label = 'Name', String value = ''}) async {
  var text = value;
  final answer = await showDialog<String>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: TextFormField(
        initialValue: value,
        autofocus: true,
        decoration: InputDecoration(labelText: label),
        onChanged: (changed) => text = changed,
        onFieldSubmitted: (done) => Navigator.pop(context, done),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(context, text), child: const Text('OK')),
      ],
    ),
  );
  final clean = answer?.trim();
  return clean == null || clean.isEmpty ? null : clean;
}

/// Something in the middle of an empty screen.
class Note extends StatelessWidget {
  const Note(this.icon, this.text, {super.key, this.retry});
  final IconData icon;
  final String text;
  final VoidCallback? retry;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(icon, size: 48, color: Theme.of(context).colorScheme.onSurfaceVariant),
            const SizedBox(height: 16),
            Text(text, textAlign: TextAlign.center),
            if (retry != null) Padding(padding: const EdgeInsets.only(top: 16), child: FilledButton(onPressed: retry, child: const Text('Try again'))),
          ]),
        ),
      );
}

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

String formatDay(DateTime day) => '${_days[day.weekday - 1]}, ${day.day} ${monthNames[day.month - 1].substring(0, 3)} ${day.year}';
String formatMonth(DateTime month) => '${monthNames[month.month - 1]} ${month.year}';

String formatSize(int bytes) {
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).round()} KB';
  if (bytes < 1024 * 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)} GB';
}
