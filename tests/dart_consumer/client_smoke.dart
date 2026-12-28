import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:app_broadcast/app_broadcast.dart';
import 'package:app_broadcast/src/protocol.dart' show validate;

void check(bool value, String name) {
  if (!value) throw StateError(name);
}

BroadcastEvent context(Json c, {bool startupOpen = true}) => BroadcastEvent(
  event: c['event'] as String,
  platform: c['platform'] as String,
  version: c['version'] as String,
  session: c['session'] as String,
  startupOpen: startupOpen,
  presentations: (c['presentations'] as List).cast<String>().toSet(),
  actions: (c['actions'] as List).cast<String>().toSet(),
  launchCount: c['launchCount'] as int?,
  installedAt: c['installedAt'] == null
      ? null
      : DateTime.parse(c['installedAt'] as String),
  features: c['features'] as Json? ?? {},
);

Json read(String path) => jsonDecode(File(path).readAsStringSync()) as Json;

void fixtures(String path) {
  final fixture = read(path);
  final cases = (fixture['cases'] as List).cast<Json>();
  for (final test in cases) {
    final c = {...fixture['context'] as Json, ...?test['context'] as Json?};
    final manifest = {
      ...fixture['manifest'] as Json,
      'announcements': [
        {...fixture['notice'] as Json, ...test['notice'] as Json},
      ],
    };
    validate(manifest, manifest['appId'] as String);
    final outcomes = evaluateManifest(
      manifest,
      context(c),
      DateTime.parse(c['now'] as String),
      test['history'] as Json? ?? {},
      (test['busy'] as List? ?? []).cast<String>().toSet(),
    );
    check(
      outcomes.single.reason == test['expected'],
      'Fixture: ${test['name']}',
    );
  }
  stdout.writeln('Dart decision fixtures passed: ${cases.length}');
}

Future<void> main(List<String> args) async {
  final config = read(args.single);
  fixtures(config['fixtures'] as String);
  final root = config['directory'] as String;
  final mode = File('$root/response-mode');
  final store = FileStorage(Directory('$root/dart-store'));
  final jwk = config['jwk'] as Json;
  final keys = {
    'fixture': BroadcastPublicKey(jwk['n'] as String, jwk['e'] as String),
  };
  final origin = Uri.parse(config['origin'] as String);
  var now = DateTime.parse(config['now'] as String);
  final c = config['context'] as Json;
  final event = context(c);
  BroadcastClient client({String app = 'mewjong', Storage? persistence}) =>
      BroadcastClient(
        appId: app,
        origin: origin,
        keys: keys,
        storage: persistence ?? store,
        transport: HttpTransport(),
        clock: () => now,
        allowLoopbackHttp: true,
      );
  void serve(String name) => mode.writeAsStringSync(name, flush: true);

  serve('static');
  final live = client()..initialize();
  check(
    live.evaluate(event).isEmpty && !live.flag('example', false),
    'cold defaults',
  );
  final refreshes = await Future.wait([live.refresh(), live.refresh()]);
  check(
    refreshes.first == RefreshResult.updated &&
        refreshes.last == RefreshResult.throttled,
    'serialized refresh',
  );
  check(
    await live.refresh(force: true) == RefreshResult.unchanged,
    'conditional 304',
  );
  check(
    live.flag('example', false) && live.flag('example', 'default') == 'default',
    'typed flag',
  );
  final reserved = live.tryClaim(event)!;
  check(live.tryClaim(event) == null, 'claim exclusion');
  live.release(reserved);
  final claim = live.tryClaim(event)!;
  check(live.confirm(claim) && live.dismiss(claim), 'confirm and dismiss');
  check(
    (await live.asset('fixture-notice'))!.length > 45,
    'validated remote PNG',
  );

  serve('offline');
  final restarted = client();
  check(
    restarted.evaluate(event).single.reason == 'dismissed',
    'offline restart suppression',
  );
  check(
    (await restarted.asset('fixture-notice'))!.length > 45,
    'offline PNG cache',
  );
  check(
    await restarted.refresh(force: true) == RefreshResult.unavailable,
    'offline refresh',
  );
  serve('tamper');
  check(
    await restarted.refresh(force: true) == RefreshResult.rejected,
    'tamper rejection',
  );
  check(restarted.flag('example', false), 'last known good');
  serve('swap-app');
  check(
    await restarted.refresh(force: true) == RefreshResult.rejected,
    'app binding',
  );
  serve('redirect');
  check(
    await restarted.refresh(force: true) == RefreshResult.unavailable,
    'redirect refused',
  );
  serve('delay');
  check(
    await restarted.refresh(force: true) == RefreshResult.unavailable,
    'timeout',
  );
  final cancel = Cancellation();
  final cancelled = restarted.refresh(force: true, cancellation: cancel);
  Timer(const Duration(milliseconds: 50), cancel.cancel);
  check(await cancelled == RefreshResult.unavailable, 'cancellation');
  serve('new');
  check(
    await restarted.refresh(force: true) == RefreshResult.updated,
    'new release',
  );
  check(
    restarted.tryClaim(context(c, startupOpen: false)) == null,
    'closed startup',
  );
  check(restarted.tryClaim(event) == null, 'startup cap survives refresh');
  check(
    restarted.tryClaim(context({...c, 'session': 'new-session'})) != null,
    'revision reset',
  );
  serve('static');
  check(
    await restarted.refresh(force: true) == RefreshResult.rejected,
    'lower-sequence replay',
  );
  check(
    await client(app: 'ora').refresh() == RefreshResult.updated &&
        await client(app: 'swisher').refresh() == RefreshResult.updated,
    'inert app profiles',
  );
  serve('newer');
  final interrupted = client(persistence: FaultStorage(store));
  check(
    await interrupted.refresh(force: true) == RefreshResult.rejected,
    'interrupted write',
  );
  check(
    client().evaluate(event).single.announcement['revision'] == 2,
    'atomic existing cache',
  );
  now = now.add(const Duration(days: 7));
  check(!restarted.flag('example', false), 'offline lifetime');
  File('$root/dart-store/mewjong-state').writeAsBytesSync([255, 254]);
  check(client().evaluate(event).isEmpty, 'corrupt storage fallback');
  stdout.writeln(
    'Dart path package, real HTTP, storage, RSA, timeout, assets, replay and restart passed',
  );
}

class FaultStorage implements Storage {
  FaultStorage(this.inner);
  final Storage inner;
  @override
  Uint8List? read(String key) => inner.read(key);
  @override
  void writeAtomic(String key, Uint8List bytes) =>
      throw const FileSystemException('simulated interrupted write');
}
