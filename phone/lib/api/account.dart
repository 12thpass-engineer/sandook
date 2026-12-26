// Signing in: the server's own page in the browser gives this phone a password of its own, which can be taken back.
import 'dart:convert';

import 'connection.dart';

class Account {
  const Account({required this.server, required this.login, required this.userId, required this.password, this.pin});

  final String server;
  final String login;
  final String userId;

  /// An app password, never the person's own.
  final String password;
  final String? pin;

  Map<String, dynamic> toJson() => {'server': server, 'login': login, 'userId': userId, 'password': password, 'pin': pin};

  factory Account.fromJson(Map<String, dynamic> json) => Account(
        server: json['server'] as String,
        login: json['login'] as String,
        userId: json['userId'] as String,
        password: json['password'] as String,
        pin: json['pin'] as String?,
      );

  Connection connect() => Connection(Uri.parse(server), user: login, password: password, pin: pin);
}

/// Whether there is a set-up Sandook server at this address.
Future<bool> checkServer(Connection connection) async {
  final response = await connection.send('GET', '/status.php', signIn: false);
  try {
    final status = jsonDecode(response.body);
    return status is Map && status['installed'] == true && status['maintenance'] != true;
  } on FormatException {
    return false;
  }
}

class PendingSignIn {
  PendingSignIn(this.page, this._token, this._pollPath);
  final Uri page;
  final String _token;
  final String _pollPath;

  /// Null while the person hasn't finished in the browser.
  Future<({String login, String password})?> poll(Connection connection) async {
    final response = await connection.send('POST', _pollPath, body: {'token': _token}, signIn: false, also: {404});
    if (response.statusCode == 404) return null;
    final answer = jsonDecode(response.body) as Map<String, dynamic>;
    return (login: answer['loginName'] as String, password: answer['appPassword'] as String);
  }
}

/// The server answers with addresses as it sees itself. Only their path is used, with the address that was typed.
String _pathBelow(Uri base, String address) {
  final uri = Uri.parse(address);
  var path = uri.path;
  if (base.path.isNotEmpty && path.startsWith(base.path)) path = path.substring(base.path.length);
  return uri.hasQuery ? '$path?${uri.query}' : path;
}

Future<PendingSignIn> startSignIn(Connection connection, {String device = 'phone'}) async {
  final response = await connection.send('POST', '/index.php/login/v2', headers: {'user-agent': 'Sandook on $device'}, signIn: false);
  final answer = jsonDecode(response.body) as Map<String, dynamic>;
  final poll = answer['poll'] as Map<String, dynamic>;
  return PendingSignIn(
    connection.address(_pathBelow(connection.base, answer['login'] as String)),
    poll['token'] as String,
    _pathBelow(connection.base, poll['endpoint'] as String),
  );
}

/// The name the server files things under, which can differ from the name typed at sign-in.
Future<String> getUserId(Connection connection) async {
  final response = await connection.send('GET', '/ocs/v2.php/cloud/user?format=json');
  return ((jsonDecode(response.body) as Map)['ocs']['data'] as Map)['id'] as String;
}

/// Takes this phone's password back, so it can't be used any more.
Future<void> revoke(Connection connection) => connection.send('DELETE', '/ocs/v2.php/core/apppassword');
