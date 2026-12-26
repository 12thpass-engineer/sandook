import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:workmanager/workmanager.dart';

import 'backup/runner.dart';
import 'store.dart';
import 'ui/app.dart';

/// What Android starts in the background, without any screen.
@pragma('vm:entry-point')
void backgroundWork() {
  Workmanager().executeTask((task, data) async {
    WidgetsFlutterBinding.ensureInitialized();
    await backUp();
    return true;
  });
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Workmanager().initialize(backgroundWork);
  final store = Store();
  // A phone restored or with a damaged keystore starts at the beginning instead of not at all.
  final account = await store.account().catchError((Object _) => null);
  runApp(SandookApp(store: store, account: account, backup: PhoneBackup(), cache: await getTemporaryDirectory()));
}
