// What the phone keeps: the sign-in (in the Android keystore), and a few things only the phone can tell.
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'api/account.dart';

class Store {
  static const _secure = FlutterSecureStorage();

  Future<Account?> account() async {
    final saved = await _secure.read(key: 'account');
    return saved == null ? null : Account.fromJson(jsonDecode(saved) as Map<String, dynamic>);
  }

  Future<void> save(Account account) => _secure.write(key: 'account', value: jsonEncode(account.toJson()));
  Future<void> clear() => _secure.delete(key: 'account');
}

/// Small things Android is asked for directly. Elsewhere the safe answer is given.
class Device {
  static const _channel = MethodChannel('sandook/device');

  static Future<T> _ask<T>(String method, T otherwise, [Object? values]) async {
    try {
      return await _channel.invokeMethod<T>(method, values) ?? otherwise;
    } on MissingPluginException {
      return otherwise;
    }
  }

  static Future<String> name() => _ask('name', 'Phone');
  static Future<bool> isUnmetered() => _ask('isUnmetered', false);
  static Future<bool> isCharging() => _ask('isCharging', false);
  static Future<bool> saveToDownloads(String path, String name) => _ask('saveToDownloads', false, {'path': path, 'name': name});
}
