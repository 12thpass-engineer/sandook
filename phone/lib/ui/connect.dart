// Type the address, check it, sign in on the server's page.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/account.dart';
import '../api/connection.dart';
import '../store.dart';
import 'common.dart';

class ConnectScreen extends StatefulWidget {
  const ConnectScreen({super.key, required this.onSignedIn});
  final Future<void> Function(Account account) onSignedIn;

  @override
  State<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends State<ConnectScreen> {
  final _address = TextEditingController();
  String? _problem;
  bool _isBusy = false;
  bool _isWaiting = false;
  int _turn = 0;

  @override
  void dispose() {
    _turn++;
    _address.dispose();
    super.dispose();
  }

  void _cancel() => setState(() {
        _turn++;
        _isBusy = false;
        _isWaiting = false;
      });

  Future<void> _connect({String? pin}) async {
    final turn = ++_turn;
    final Uri base;
    try {
      base = parseAddress(_address.text);
    } on FormatException {
      setState(() => _problem = 'Type the address of your server, such as 192.168.1.20');
      return;
    }
    setState(() {
      _problem = null;
      _isBusy = true;
    });
    final connection = Connection(base, pin: pin);
    try {
      if (!await checkServer(connection)) throw ServerRefused(404);
      final pending = await startSignIn(connection, device: await Device.name());
      if (!await launchUrl(pending.page, mode: LaunchMode.externalApplication)) throw const FormatException('no browser');
      if (turn != _turn) return;
      setState(() => _isWaiting = true);
      final until = DateTime.now().add(const Duration(minutes: 20));
      while (turn == _turn && DateTime.now().isBefore(until)) {
        await Future<void>.delayed(const Duration(seconds: 2));
        // The phone may cut the network while the browser is in front, so a failed try is not the end.
        final done = await pending.poll(connection).catchError((Object _) => null);
        if (done == null || turn != _turn) continue;
        final signedIn = Connection(base, user: done.login, password: done.password, pin: pin);
        final userId = await getUserId(signedIn);
        await widget.onSignedIn(Account(server: base.toString(), login: done.login, userId: userId, password: done.password, pin: pin));
        return;
      }
      if (turn == _turn) setState(() => _problem = 'Signing in took too long. Try again.');
    } on UnknownCertificate catch (error) {
      if (!mounted || turn != _turn) return;
      final accepted = await confirm(
          context,
          'Is this your server?',
          'It uses its own certificate, which this phone does not know. Only continue if this is the same as the fingerprint on your server:\n\n${error.fingerprint}',
          'It is mine');
      if (accepted && mounted) return _connect(pin: error.fingerprint);
    } on ServerRefused {
      if (turn == _turn) _problem = 'There is no Sandook server ready at this address.';
    } catch (error) {
      debugPrint('connect: $error');
      if (turn == _turn) _problem = 'Could not reach it. Check the address, and that the phone is on your home Wi-Fi.';
    } finally {
      connection.close();
      if (mounted && turn == _turn) {
        setState(() {
          _isBusy = false;
          _isWaiting = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Center(child: Logo()),
                const SizedBox(height: 16),
                Text('Sandook', textAlign: TextAlign.center, style: theme.textTheme.headlineMedium),
                const SizedBox(height: 8),
                Text('Your photos and files, on your own computer.', textAlign: TextAlign.center, style: theme.textTheme.bodyLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                const SizedBox(height: 32),
                TextField(
                  controller: _address,
                  enabled: !_isBusy,
                  keyboardType: TextInputType.url,
                  autocorrect: false,
                  onSubmitted: (_) => _connect(),
                  decoration: InputDecoration(labelText: 'Server address', hintText: '192.168.1.20', errorText: _problem, errorMaxLines: 3, prefixIcon: const Icon(Icons.dns_outlined)),
                ),
                const SizedBox(height: 16),
                if (_isWaiting) ...[
                  const Text('Sign in on the page in your browser, then come back here.', textAlign: TextAlign.center),
                  const SizedBox(height: 16),
                  const LinearProgressIndicator(),
                  TextButton(onPressed: _cancel, child: const Text('Cancel')),
                ] else
                  FilledButton(
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                    onPressed: _isBusy ? null : _connect,
                    child: Text(_isBusy ? 'Checking…' : 'Connect'),
                  ),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

/// The chest from the Windows app's icon.
class Logo extends StatelessWidget {
  const Logo({super.key});

  @override
  Widget build(BuildContext context) => const SizedBox(width: 96, height: 96, child: CustomPaint(painter: _LogoPainter()));
}

class _LogoPainter extends CustomPainter {
  const _LogoPainter();

  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 256);
    final green = Paint()..color = const Color(0xff12473f);
    final yellow = Paint()..color = const Color(0xfff5b02e);
    canvas.drawRRect(RRect.fromRectAndRadius(const Rect.fromLTWH(0, 0, 256, 256), const Radius.circular(56)), green);
    canvas.drawPath(
        Path()
          ..moveTo(46, 112)
          ..quadraticBezierTo(46, 58, 100, 58)
          ..lineTo(156, 58)
          ..quadraticBezierTo(210, 58, 210, 112)
          ..lineTo(210, 120)
          ..lineTo(46, 120)
          ..close(),
        yellow);
    canvas.drawRect(const Rect.fromLTWH(46, 132, 164, 66), yellow);
    canvas.drawRect(const Rect.fromLTWH(110, 108, 36, 48), green);
    canvas.drawRect(const Rect.fromLTWH(121, 120, 14, 24), yellow);
  }

  @override
  bool shouldRepaint(_LogoPainter old) => false;
}
