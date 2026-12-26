// Every request to the home server goes through here, so signing in and certificates are decided in one place.
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

/// The server answered, but said no.
class ServerRefused implements Exception {
  ServerRefused(this.status, [this.what = '']);
  final int status;
  final String what;
  @override
  String toString() => 'ServerRefused($status $what)';
}

/// The server uses a certificate the phone doesn't know. Its fingerprint is shown before anything is sent.
class UnknownCertificate implements Exception {
  UnknownCertificate(this.fingerprint);
  final String fingerprint;
  @override
  String toString() => 'UnknownCertificate($fingerprint)';
}

String fingerprintOf(List<int> der) =>
    sha256.convert(der).bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0').toUpperCase()).join(':');

/// Turns what someone typed into an address. A home server without a port listens on 8282.
Uri parseAddress(String typed) {
  var text = typed.trim();
  if (text.isEmpty) throw const FormatException('empty');
  final hasScheme = text.contains('://');
  if (!hasScheme) text = 'http://$text';
  var uri = Uri.parse(text);
  if (uri.host.isEmpty || (uri.scheme != 'http' && uri.scheme != 'https')) throw const FormatException('not an address');
  if (!hasScheme && !uri.hasPort) uri = uri.replace(port: 8282);
  var path = uri.path.replaceAll(RegExp(r'/index\.php.*$'), '');
  while (path.endsWith('/')) {
    path = path.substring(0, path.length - 1);
  }
  return Uri(scheme: uri.scheme, host: uri.host, port: uri.hasPort ? uri.port : null, path: path);
}

class Connection {
  Connection(this.base, {this.user, this.password, this.pin, http.Client? client}) {
    _client = client ?? IOClient(_makeHttpClient());
  }

  final Uri base;
  final String? user;
  final String? password;

  /// The fingerprint of the one unknown certificate that was accepted.
  final String? pin;
  late final http.Client _client;
  String? _unknown;

  HttpClient _makeHttpClient() => HttpClient()
    ..connectionTimeout = const Duration(seconds: 10)
    ..badCertificateCallback = (certificate, host, port) {
      final fingerprint = fingerprintOf(certificate.der);
      if (fingerprint == pin) return true;
      _unknown = fingerprint;
      return false;
    };

  String get authorization => 'Basic ${base64Encode(utf8.encode('$user:$password'))}';

  /// [path] is already encoded and starts with a slash.
  Uri address(String path) => Uri.parse('$base$path');

  Future<http.StreamedResponse> open(String method, String path,
      {Map<String, String> headers = const {}, Object? body, Stream<List<int>>? stream, int? length, bool signIn = true}) async {
    final uri = address(path);
    final http.BaseRequest request;
    if (stream != null) {
      final streamed = http.StreamedRequest(method, uri)..contentLength = length;
      stream.listen(streamed.sink.add, onError: streamed.sink.addError, onDone: streamed.sink.close);
      request = streamed;
    } else {
      final plain = http.Request(method, uri);
      if (body is Map<String, String>) {
        plain.bodyFields = body;
      } else if (body is String) {
        plain.body = body;
      } else if (body is List<int>) {
        plain.bodyBytes = body;
      }
      request = plain;
    }
    // A redirect could carry the sign-in somewhere else.
    request.followRedirects = false;
    request.headers.addAll({
      'user-agent': 'Sandook',
      'OCS-APIRequest': 'true',
      if (signIn && user != null) 'authorization': authorization,
      ...headers,
    });
    _unknown = null;
    try {
      return await _client.send(request);
    } catch (_) {
      final unknown = _unknown;
      if (unknown != null) throw UnknownCertificate(unknown);
      rethrow;
    }
  }

  Future<http.Response> send(String method, String path,
      {Map<String, String> headers = const {}, Object? body, bool signIn = true, Set<int> also = const {}}) async {
    final response = await http.Response.fromStream(await open(method, path, headers: headers, body: body, signIn: signIn));
    if ((response.statusCode < 200 || response.statusCode >= 300) && !also.contains(response.statusCode)) {
      throw ServerRefused(response.statusCode, '$method $path');
    }
    return response;
  }

  Future<void> download(String path, File target, {Map<String, String> headers = const {}, bool signIn = true}) async {
    final response = await open('GET', path, headers: headers, signIn: signIn);
    if (response.statusCode != 200) {
      await response.stream.drain<void>();
      throw ServerRefused(response.statusCode, 'GET $path');
    }
    final partial = File('${target.path}.part');
    await response.stream.pipe(partial.openWrite());
    await partial.rename(target.path);
  }

  void close() => _client.close();
}
