import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api/account.dart';
import '../backup/runner.dart';
import '../store.dart';
import 'connect.dart';
import 'files.dart';
import 'photos.dart';
import 'services.dart';
import 'settings.dart';
import 'theme.dart';

class SandookApp extends StatefulWidget {
  const SandookApp({super.key, required this.store, required this.account, required this.backup, this.cache});
  final Store store;
  final Account? account;
  final BackupControl backup;
  final Directory? cache;

  @override
  State<SandookApp> createState() => _SandookAppState();
}

class _SandookAppState extends State<SandookApp> {
  Services? _services;

  Services _make(Account account) => Services(account: account, connection: account.connect(), backup: widget.backup, cache: widget.cache);

  @override
  void initState() {
    super.initState();
    final account = widget.account;
    if (account != null) _services = _make(account);
  }

  Future<void> _signedIn(Account account) async {
    await widget.store.save(account);
    setState(() => _services = _make(account));
  }

  Future<void> _signOut() async {
    final services = _services!;
    await widget.backup.save(isOn: false, albums: {}, chargingOnly: false);
    // The server may be out of reach; signing out on the phone still happens.
    await revoke(services.connection).catchError((Object _) {});
    await services.forget().catchError((Object _) {});
    await widget.store.clear();
    setState(() => _services = null);
  }

  @override
  Widget build(BuildContext context) {
    final services = _services;
    return MaterialApp(
      // A new sign-in starts with nothing left open from the one before.
      key: ValueKey(services?.account.password),
      title: 'Sandook',
      debugShowCheckedModeBanner: false,
      theme: sandookTheme(Brightness.light),
      darkTheme: sandookTheme(Brightness.dark),
      // The bars at the top and bottom of the phone take the page's colour, with icons that can be read on it.
      builder: (context, child) {
        final theme = Theme.of(context);
        final icons = theme.brightness == Brightness.dark ? Brightness.light : Brightness.dark;
        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: SystemUiOverlayStyle(
            statusBarColor: Colors.transparent,
            statusBarIconBrightness: icons,
            statusBarBrightness: theme.brightness,
            systemNavigationBarColor: theme.scaffoldBackgroundColor,
            systemNavigationBarIconBrightness: icons,
          ),
          child: child!,
        );
      },
      home: services == null ? ConnectScreen(onSignedIn: _signedIn) : HomeScreen(services: services, onSignOut: _signOut),
    );
  }
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.services, required this.onSignOut, this.initialTab = 0});
  final Services services;
  final Future<void> Function() onSignOut;
  final int initialTab;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  late int _tab = widget.initialTab;
  late final _seen = {widget.initialTab};
  final _files = GlobalKey<FilesTabState>();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _backUp();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _backUp();
  }

  /// Opening the app is a good moment to copy what is new.
  void _backUp() => widget.services.backup.runNow().catchError((Object error) => debugPrint('backup: $error'));

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    // The back button goes up a folder, then to Photos, then leaves.
    return PopScope(
      canPop: _tab == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        if (_tab == 1 && (_files.currentState?.up() ?? false)) return;
        setState(() => _tab = 0);
      },
      child: Scaffold(
        body: SafeArea(
          bottom: false,
          child: IndexedStack(index: _tab, children: [
            _seen.contains(0) ? PhotosTab(services: widget.services) : const SizedBox(),
            _seen.contains(1) ? FilesTab(key: _files, services: widget.services) : const SizedBox(),
            _seen.contains(2) ? SettingsTab(services: widget.services, onSignOut: widget.onSignOut) : const SizedBox(),
          ]),
        ),
        bottomNavigationBar: SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: Material(
              color: colors.surfaceContainerHigh,
              elevation: 3,
              borderRadius: BorderRadius.circular(40),
              clipBehavior: Clip.antiAlias,
              child: MediaQuery.removePadding(
                context: context,
                removeBottom: true,
                child: NavigationBar(
                  selectedIndex: _tab,
                  onDestinationSelected: (tab) => setState(() {
                    _tab = tab;
                    _seen.add(tab);
                  }),
                  destinations: const [
                    NavigationDestination(icon: Icon(Icons.photo_outlined), selectedIcon: Icon(Icons.photo), label: 'Photos'),
                    NavigationDestination(icon: Icon(Icons.folder_outlined), selectedIcon: Icon(Icons.folder), label: 'Files'),
                    NavigationDestination(icon: Icon(Icons.settings_outlined), selectedIcon: Icon(Icons.settings), label: 'Settings'),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
