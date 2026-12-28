import 'dart:convert';
import 'dart:typed_data';
import 'package:crypto/crypto.dart';
import 'package:pointycastle/export.dart';

typedef Json = Map<String, dynamic>;

const appIds = {'mewjong', 'ora', 'swisher'};
const presentations = {
  'modal',
  'banner',
  'toast',
  'fullscreen',
  'inbox',
  'character',
};
const frequencies = {
  'installation',
  'session',
  'daily',
  'weekly',
  'always',
  'untilDismissed',
};
const actions = {'navigate', 'store', 'link'};
const conditions = {'minLaunchCount', 'minInstallDays', 'features'};
const wireLimit = 262144;
const assetLimit = 2097152;
const offlineLimit = Duration(days: 7);
final _token = RegExp(r'^[a-z][a-z0-9_-]{0,63}$');
final _version = RegExp(r'^(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){0,3}$');
final _date = RegExp(r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$');
final _asset = RegExp(r'^assets/(?:[a-z0-9_-]+/)*[a-z0-9_-]+\.png$');
final _hash = RegExp(r'^[0-9a-f]{64}$');
final _b64 = RegExp(r'^[a-zA-Z0-9_-]+$');

bool _matches(RegExp rule, Object? value) =>
    value is String && rule.firstMatch(value)?.end == value.length;
bool token(Object? value) => _matches(_token, value);
bool version(Object? value) => _matches(_version, value);
bool trigger(Object? value) =>
    const {
      'startup',
      'firstLaunch',
      'resume',
      'afterUpdate',
      'idle',
      'sessionEnd',
    }.contains(value) ||
    (value is String &&
        value.startsWith('event:') &&
        token(value.substring(6)));
bool _plain(Object? value, int max) =>
    value is String && value.isNotEmpty && value.length <= max;
bool _integer(Object? value, int min, int max) =>
    value is int && value >= min && value <= max;
bool _scalar(Object? value) =>
    value is bool ||
    value is num && value.isFinite ||
    value is String && value.length <= 1024;
bool _optional(Json object, String key, bool Function(dynamic) accepts) =>
    !object.containsKey(key) || accepts(object[key]);
bool _map(Object? value, bool Function(Object?) accepts) =>
    value is Json &&
    value.entries.every((e) => token(e.key) && accepts(e.value));
bool _https(Object? value) {
  if (!_plain(value, 2048)) return false;
  final s = value as String;
  final uri = Uri.tryParse(s);
  return s.startsWith('https://') &&
      !RegExp(r'[\\\s]').hasMatch(s) &&
      uri != null &&
      uri.host.isNotEmpty &&
      uri.userInfo.isEmpty;
}

DateTime? instant(Object? value) {
  if (!_matches(_date, value) || (value as String).startsWith('0000'))
    return null;
  final date = DateTime.tryParse(value);
  return date?.toIso8601String() == value ? date : null;
}

int compareVersions(String left, String right) {
  final a = left.split('.').map(int.parse).toList();
  final b = right.split('.').map(int.parse).toList();
  for (var i = 0; i < 4; i++) {
    final compare = (i < a.length ? a[i] : 0).compareTo(
      i < b.length ? b[i] : 0,
    );
    if (compare != 0) return compare;
  }
  return 0;
}

void require(bool ok, String message) {
  if (!ok) throw FormatException(message);
}

void validate(Json m, String app) {
  final issued = instant(m['issuedAt']);
  final expires = instant(m['expiresAt']);
  require(
    appIds.contains(app) && m['appId'] == app && _integer(m['protocol'], 1, 1),
    'Invalid protocol or app',
  );
  require(
    token(m['keyId']) && _integer(m['sequence'], 1, 2147483647),
    'Invalid release identity',
  );
  require(
    issued != null &&
        expires != null &&
        issued.isBefore(expires) &&
        expires.difference(issued) <= const Duration(days: 30),
    'Invalid lifetime',
  );
  final list = m['announcements'];
  require(
    list is List && list.length <= 100,
    'Expected up to 100 announcements',
  );
  final ids = <String>{};
  for (final item in list as List) {
    require(
      item is Json && token(item['id']) && ids.add(item['id'] as String),
      'Invalid or duplicate announcement ID',
    );
    final a = item as Json;
    require(
      _integer(a['revision'], 1, 2147483647) &&
          _plain(a['title'], 120) &&
          _plain(a['body'], 4000) &&
          _optional(a, 'enabled', (x) => x is bool) &&
          _optional(a, 'trigger', trigger) &&
          _optional(a, 'priority', (x) => _integer(x, -1000, 1000)) &&
          ['presentation', 'dismissal'].every((k) => _optional(a, k, token)) &&
          _optional(a, 'frequency', (x) => frequencies.contains(x) || token(x)),
      'Invalid announcement fields',
    );
    require(
      _optional(a, 'startAt', (x) => instant(x) != null) &&
          _optional(a, 'endAt', (x) => instant(x) != null) &&
          (a['startAt'] == null ||
              a['endAt'] == null ||
              instant(a['startAt'])!.isBefore(instant(a['endAt'])!)),
      'Invalid schedule',
    );
    require(
      _optional(
            a,
            'platforms',
            (x) =>
                x is List &&
                x.isNotEmpty &&
                x.length <= 16 &&
                x.every(token) &&
                x.toSet().length == x.length,
          ) &&
          _optional(a, 'minVersion', version) &&
          _optional(a, 'maxVersion', version) &&
          (a['minVersion'] == null ||
              a['maxVersion'] == null ||
              compareVersions(
                    a['minVersion'] as String,
                    a['maxVersion'] as String,
                  ) <=
                  0),
      'Invalid targeting',
    );
    require(
      _optional(
        a,
        'image',
        (x) =>
            x is Json &&
            _plain(x['path'], 200) &&
            _matches(_asset, x['path']) &&
            _matches(_hash, x['sha256']) &&
            _integer(x['bytes'], 45, assetLimit),
      ),
      'Invalid image',
    );
    require(
      _optional(
        a,
        'action',
        (x) =>
            x is Json &&
            token(x['type']) &&
            _plain(x['target'], 2048) &&
            (x['type'] == 'link'
                ? _https(x['target'])
                : !actions.contains(x['type']) || token(x['target'])),
      ),
      'Invalid action',
    );
    require(
      _optional(
        a,
        'conditions',
        (x) =>
            x is Json &&
            _optional(x, 'minLaunchCount', (v) => _integer(v, 0, 2147483647)) &&
            _optional(x, 'minInstallDays', (v) => _integer(v, 0, 36500)) &&
            _optional(x, 'features', (v) => _map(v, _scalar)),
      ),
      'Invalid conditions',
    );
  }
  require(
    _optional(m, 'flags', (x) => _map(x, _scalar)) &&
        _optional(m, 'links', (x) => _map(x, _https)) &&
        _optional(m, 'latestVersion', version) &&
        _optional(m, 'recommendedVersion', version) &&
        _optional(
          m,
          'availability',
          (x) => const {'available', 'limited', 'unavailable'}.contains(x),
        ),
    'Invalid hints',
  );
}

Uint8List decode64(Object? input) {
  require(_matches(_b64, input), 'Invalid base64url');
  final value = input as String;
  final bytes = base64Url.decode(base64Url.normalize(value));
  require(
    base64Url.encode(bytes).replaceAll('=', '') == value,
    'Noncanonical base64url',
  );
  return bytes;
}

String digest(List<int> bytes) => sha256.convert(bytes).toString();
Json decodeObject(List<int> bytes) {
  final v = jsonDecode(utf8.decode(bytes));
  if (v is! Json) throw const FormatException('Expected JSON object');
  return v;
}

bool inWindow(Json manifest, DateTime now) =>
    !now.isBefore(instant(manifest['issuedAt'])!) &&
    now.isBefore(instant(manifest['expiresAt'])!);

class BroadcastPublicKey {
  BroadcastPublicKey(String modulus, String exponent) {
    final n = decode64(modulus);
    final e = decode64(exponent);
    require(
      n.length == 384 &&
          n[0] >= 128 &&
          e.length == 3 &&
          e[0] == 1 &&
          e[1] == 0 &&
          e[2] == 1,
      'Expected RSA-3072 public exponent 65537',
    );
    final hex = n.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
    key = RSAPublicKey(BigInt.parse(hex, radix: 16), BigInt.from(65537));
  }

  late final RSAPublicKey key;
}

({Json manifest, String hash}) openRelease(
  List<int> wire,
  String app,
  Map<String, BroadcastPublicKey> keys,
  DateTime now, {
  bool checkWindow = true,
}) {
  require(wire.length <= wireLimit, 'Manifest exceeds wire limit');
  final envelope = decodeObject(wire);
  final payload = decode64(envelope['payload']);
  final signature = decode64(envelope['signature']);
  final manifest = decodeObject(payload);
  final id = manifest['keyId'];
  require(token(id) && keys.containsKey(id), 'Untrusted signing key');
  final verifier = RSASigner(SHA256Digest(), '0609608648016503040201')
    ..init(false, PublicKeyParameter<RSAPublicKey>(keys[id]!.key));
  require(
    signature.length == 384 &&
        verifier.verifySignature(payload, RSASignature(signature)),
    'Bad signature',
  );
  validate(manifest, app);
  require(
    !checkWindow || inWindow(manifest, now),
    'Release outside validity window',
  );
  return (manifest: manifest, hash: digest(payload));
}

Uint8List checkPng(Uint8List bytes, Json image) {
  require(
    bytes.length == image['bytes'] &&
        bytes.length >= 45 &&
        bytes.length <= assetLimit &&
        digest(bytes) == image['sha256'],
    'Image integrity check failed',
  );
  const prefix = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
  for (var i = 0; i < prefix.length; i++) {
    require(bytes[i] == prefix[i], 'Expected PNG header');
  }
  final view = ByteData.sublistView(bytes);
  final width = view.getUint32(16);
  final height = view.getUint32(20);
  require(
    width > 0 &&
        height > 0 &&
        width <= 2048 &&
        height <= 2048 &&
        width * height <= 2097152,
    'Unsafe PNG dimensions',
  );
  return bytes;
}
