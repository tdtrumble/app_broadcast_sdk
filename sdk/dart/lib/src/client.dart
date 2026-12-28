import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';
import 'evaluator.dart';
import 'protocol.dart';

typedef Clock = DateTime Function();
const _stateLimit = 1048576;

enum RefreshResult { updated, unchanged, throttled, rejected, unavailable }

class Cancellation {
  final _signal = Completer<void>();
  bool get cancelled => _signal.isCompleted;
  void cancel() {
    if (!cancelled) _signal.complete();
  }
}

abstract interface class Storage {
  Uint8List? read(String key);
  void writeAtomic(String key, Uint8List bytes);
}

abstract interface class Transport {
  Future<Reply> get(
    Uri uri,
    String? etag,
    int limit,
    Duration timeout,
    Cancellation? cancellation,
  );
}

class Reply {
  const Reply(this.status, {this.etag, this.body});
  final int status;
  final String? etag;
  final Uint8List? body;
}

class HttpTransport implements Transport {
  @override
  Future<Reply> get(
    Uri uri,
    String? etag,
    int limit,
    Duration timeout,
    Cancellation? cancellation,
  ) async {
    if (cancellation?.cancelled == true) throw const _Cancelled();
    final client = HttpClient()..autoUncompress = false;
    try {
      final request = _get(client, uri, etag, limit);
      final cancelled = cancellation?._signal.future.then<Reply>(
        (_) => throw const _Cancelled(),
      );
      return await (cancelled == null
              ? request
              : Future.any([request, cancelled]))
          .timeout(timeout);
    } finally {
      client.close(force: true);
    }
  }

  Future<Reply> _get(
    HttpClient client,
    Uri uri,
    String? etag,
    int limit,
  ) async {
    final request = await client.getUrl(uri);
    request.followRedirects = false;
    request.headers.set(HttpHeaders.acceptEncodingHeader, 'identity');
    if (etag != null && RegExp(r'^(W/)?"[^"\r\n]*"$').hasMatch(etag)) {
      request.headers.set(HttpHeaders.ifNoneMatchHeader, etag);
    }
    final reply = await request.close();
    final tag = reply.headers.value(HttpHeaders.etagHeader);
    if (reply.statusCode != 200) return Reply(reply.statusCode, etag: tag);
    if (reply.contentLength > limit)
      throw const FormatException('HTTP response too large');
    final data = BytesBuilder(copy: false);
    await for (final chunk in reply) {
      if (data.length + chunk.length > limit)
        throw const FormatException('HTTP response too large');
      data.add(chunk);
    }
    return Reply(200, etag: tag, body: data.takeBytes());
  }
}

class FileStorage implements Storage {
  FileStorage(this.root);
  final Directory root;
  final _random = Random.secure();

  File _file(String key) {
    if (!RegExp(r'^[a-z0-9_-]{1,100}$').hasMatch(key))
      throw ArgumentError.value(key);
    return File('${root.path}${Platform.pathSeparator}$key');
  }

  @override
  Uint8List? read(String key) {
    final file = _file(key);
    if (!file.existsSync()) return null;
    final handle = file.openSync();
    try {
      final size = handle.lengthSync();
      if (size > assetLimit)
        throw const FormatException('Cache file too large');
      return handle.readSync(size);
    } finally {
      handle.closeSync();
    }
  }

  @override
  void writeAtomic(String key, Uint8List bytes) {
    root.createSync(recursive: true);
    final file = _file(key);
    final temp = File('${file.path}.${_random.nextInt(1 << 32)}.tmp');
    temp.createSync(exclusive: true);
    try {
      temp.writeAsBytesSync(bytes, flush: true);
      temp.renameSync(file.path);
    } finally {
      if (temp.existsSync()) temp.deleteSync();
    }
  }
}

class Claim {
  Claim._(this._owner, this._announcement, this._session, this._startupPopup);
  final BroadcastClient _owner;
  final Json _announcement;
  final String _session;
  final bool _startupPopup;
  bool _confirmed = false;
  Json get announcement => jsonDecode(jsonEncode(_announcement)) as Json;
  String get _key => noticeKey(_announcement);
}

class _Cancelled implements Exception {
  const _Cancelled();
}

class BroadcastClient {
  BroadcastClient({
    required this.appId,
    required this.origin,
    required Map<String, BroadcastPublicKey> keys,
    required this.storage,
    required this.transport,
    Clock? clock,
    bool allowLoopbackHttp = false,
  }) : _keys = Map.unmodifiable(keys),
       _clock = clock ?? DateTime.now {
    if (!appIds.contains(appId)) throw ArgumentError.value(appId);
    if (!origin.hasAuthority ||
        origin.host.isEmpty ||
        origin.userInfo.isNotEmpty ||
        origin.hasQuery ||
        origin.hasFragment ||
        !(origin.path.isEmpty || origin.path == '/') ||
        !(origin.scheme == 'https' ||
            allowLoopbackHttp &&
                origin.scheme == 'http' &&
                const {
                  '127.0.0.1',
                  '::1',
                  'localhost',
                }.contains(origin.host))) {
      throw ArgumentError('Expected an HTTPS origin');
    }
  }

  final String appId;
  final Uri origin;
  final Storage storage;
  final Transport transport;
  final Map<String, BroadcastPublicKey> _keys;
  final Clock _clock;
  final Map<String, Claim> _claims = {};
  Json _state = {};
  Json? _manifest;
  bool _loaded = false;
  DateTime? _nextRefresh;
  Future<void> _refreshQueue = Future.value();

  void initialize() {
    if (_loaded) return;
    _loaded = true;
    try {
      final bytes = storage.read('$appId-state');
      if (bytes == null || bytes.length > _stateLimit) return;
      final state = decodeObject(bytes);
      if (state['wire'] is! String) return;
      final release = openRelease(
        base64.decode(state['wire'] as String),
        appId,
        _keys,
        _clock(),
        checkWindow: false,
      );
      if (state['hash'] != release.hash ||
          instant(state['receivedAt']) == null ||
          state['history'] is! Json)
        return;
      _manifest = release.manifest;
      _state = state;
    } on Exception {
      // An unreadable installation cache leaves the client on local defaults.
    } on TypeError {
      // Ignore structurally corrupt persisted state.
    }
  }

  Future<RefreshResult> refresh({
    Cancellation? cancellation,
    bool force = false,
  }) {
    initialize();
    final work = _refreshQueue.then((_) => _refresh(cancellation, force));
    _refreshQueue = work.then<void>(
      (_) {},
      onError: (Object _, StackTrace _) {},
    );
    return work;
  }

  Future<RefreshResult> _refresh(Cancellation? cancel, bool force) async {
    if (cancel?.cancelled == true) return RefreshResult.unavailable;
    final now = _clock();
    if (!force && _nextRefresh != null && now.isBefore(_nextRefresh!))
      return RefreshResult.throttled;
    _nextRefresh = now.add(const Duration(hours: 6));
    final etag = _usable(now) && _state['etag'] is String
        ? _state['etag'] as String
        : null;
    Reply reply;
    try {
      reply = await transport.get(
        origin.resolve('/v1/$appId.json'),
        etag,
        wireLimit,
        const Duration(seconds: 3),
        cancel,
      );
    } on Exception {
      return RefreshResult.unavailable;
    }
    if (cancel?.cancelled == true) return RefreshResult.unavailable;
    if (reply.status == 304)
      return etag == null ? RefreshResult.rejected : RefreshResult.unchanged;
    final bytes = reply.body;
    if (reply.status != 200 || bytes == null) return RefreshResult.unavailable;
    try {
      final received = _clock().toUtc();
      final incoming = openRelease(bytes, appId, _keys, received);
      final previous = _manifest?['sequence'] as int? ?? 0;
      final sequence = incoming.manifest['sequence'] as int;
      if (sequence < previous ||
          sequence == previous && incoming.hash != _state['hash'])
        return RefreshResult.rejected;
      if (sequence == previous) return RefreshResult.unchanged;
      final updated = _copyState();
      updated.addAll({
        'wire': base64.encode(bytes),
        'hash': incoming.hash,
        'receivedAt': DateTime.fromMillisecondsSinceEpoch(
          received.millisecondsSinceEpoch,
          isUtc: true,
        ).toIso8601String(),
        'etag': (reply.etag?.length ?? 0) <= 256 ? reply.etag : null,
        'history': updated['history'] ?? <String, dynamic>{},
      });
      _save(updated);
      _manifest = incoming.manifest;
      return RefreshResult.updated;
    } on Exception {
      return RefreshResult.rejected;
    } on TypeError {
      return RefreshResult.rejected;
    }
  }

  Json localHints() {
    initialize();
    if (!_usable(_clock())) return {};
    final m = _manifest!;
    return jsonDecode(
          jsonEncode({
            for (final key in const [
              'flags',
              'links',
              'latestVersion',
              'recommendedVersion',
              'availability',
            ])
              if (m.containsKey(key)) key: m[key],
          }),
        )
        as Json;
  }

  T flag<T>(String name, T fallback) {
    initialize();
    final flags = _usable(_clock()) ? (_manifest?['flags'] as Json?) : null;
    final value = flags?[name];
    if (T == double && value is num) return value.toDouble() as T;
    return value is T && (T == bool || T == String) ? value : fallback;
  }

  List<Decision> evaluate(BroadcastEvent event) {
    initialize();
    final now = _clock();
    if (!_usable(now) || (event.event == 'startup' && !event.startupOpen))
      return [];
    final busy = _claims.keys.toSet();
    for (final claim in _claims.values) {
      if (claim._startupPopup && claim._session == event.session)
        busy.add(r'$startup');
      busy.add('id:${claim._announcement['id']}');
    }
    return evaluateManifest(
      _manifest!,
      event,
      now,
      _state['history'] as Json,
      busy,
    );
  }

  Claim? tryClaim(BroadcastEvent event, {String? id}) {
    for (final decision in evaluate(event)) {
      final a = decision.announcement;
      if (decision.reason == null && (id == null || a['id'] == id)) {
        final claim = Claim._(
          this,
          a,
          event.session,
          event.event == 'startup' && isPopup(a),
        );
        _claims[claim._key] = claim;
        return claim;
      }
    }
    return null;
  }

  void release(Claim claim) {
    if (identical(_claims[claim._key], claim)) _claims.remove(claim._key);
  }

  bool confirm(Claim claim) {
    if (!identical(_claims[claim._key], claim)) return false;
    final updated = _copyState();
    final history = updated['history'] as Json;
    final entry = history[claim._key] as Json? ?? <String, dynamic>{};
    entry['at'] = _clock().millisecondsSinceEpoch;
    entry['session'] = claim._session;
    history[claim._key] = entry;
    if (claim._startupPopup) {
      history['\$startup:${claim._session}'] = true;
    }
    _save(updated);
    _claims.remove(claim._key);
    claim._confirmed = true;
    return true;
  }

  bool dismiss(Claim claim) {
    if (!identical(claim._owner, this) ||
        !claim._confirmed ||
        claim._announcement['dismissal'] == 'none')
      return false;
    final updated = _copyState();
    final history = updated['history'] as Json;
    final entry = history[claim._key] as Json?;
    if (entry == null || entry['dismissed'] == true) return false;
    entry['dismissed'] = true;
    _save(updated);
    return true;
  }

  Future<Uint8List?> asset(String id, {Cancellation? cancellation}) async {
    initialize();
    if (!_usable(_clock()) || cancellation?.cancelled == true) return null;
    Json? image;
    for (final a in (_manifest!['announcements'] as List).cast<Json>()) {
      if (a['id'] == id) image = a['image'] as Json?;
    }
    if (image == null) return null;
    final key = '$appId-png-${image['sha256']}';
    try {
      final value = storage.read(key);
      if (value != null) return checkPng(value, image);
    } on Exception {
      // A corrupt or inaccessible image can be re-fetched.
    }
    final reply = await transport.get(
      origin.resolve('/${image['path']}'),
      null,
      assetLimit,
      const Duration(seconds: 3),
      cancellation,
    );
    if (reply.status != 200 ||
        reply.body == null ||
        cancellation?.cancelled == true)
      return null;
    final result = checkPng(reply.body!, image);
    try {
      storage.writeAtomic(key, result);
    } on Exception {
      // A validated image can still be used when the cache is unavailable.
    }
    return result;
  }

  Json _copyState() => jsonDecode(jsonEncode(_state)) as Json;
  bool _usable(DateTime now) {
    final m = _manifest;
    final received = instant(_state['receivedAt']);
    return m != null &&
        received != null &&
        inWindow(m, now) &&
        !now.isBefore(received) &&
        now.difference(received) < offlineLimit;
  }

  void _save(Json updated) {
    final bytes = Uint8List.fromList(utf8.encode(jsonEncode(updated)));
    require(
      bytes.length <= _stateLimit,
      'Broadcast state exceeds storage limit',
    );
    storage.writeAtomic('$appId-state', bytes);
    _state = updated;
  }
}
