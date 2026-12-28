import 'dart:convert';
import 'protocol.dart';

class BroadcastEvent {
  const BroadcastEvent({
    required this.platform,
    required this.version,
    required this.event,
    required this.session,
    this.startupOpen = false,
    this.presentations = const {},
    this.actions = const {},
    this.launchCount,
    this.installedAt,
    this.features = const {},
  });
  final String platform;
  final String version;
  final String event;
  final String session;
  final bool startupOpen;
  final Set<String> presentations;
  final Set<String> actions;
  final int? launchCount;
  final DateTime? installedAt;
  final Json features;
}

class Decision {
  Decision(Json value, this.reason)
    : announcement = jsonDecode(jsonEncode(value)) as Json;
  final Json announcement;
  final String? reason;
}

String noticeKey(Json a) => '${a['id']}:${a['revision']}';
bool isPopup(Json a) => const {
  'modal',
  'fullscreen',
  'character',
}.contains(a['presentation'] ?? 'modal');

List<Decision> evaluateManifest(
  Json m,
  BroadcastEvent e,
  DateTime now,
  Json history, [
  Set<String> busy = const {},
]) {
  final items = List<Json>.from(m['announcements'] as List);
  items.sort((a, b) {
    final priority = ((b['priority'] ?? 0) as int).compareTo(
      (a['priority'] ?? 0) as int,
    );
    return priority == 0
        ? (a['id'] as String).compareTo(b['id'] as String)
        : priority;
  });
  return items
      .map((a) => Decision(a, _reason(m, a, e, now, history, busy)))
      .toList();
}

String? _reason(
  Json m,
  Json a,
  BroadcastEvent e,
  DateTime now,
  Json history,
  Set<String> busy,
) {
  if (!token(e.platform) ||
      !version(e.version) ||
      !trigger(e.event) ||
      e.session.isEmpty ||
      e.session.length > 128)
    return 'context';
  if (!inWindow(m, now)) return 'release-window';
  if (a['enabled'] == false) return 'disabled';
  if ((a['trigger'] ?? 'startup') != e.event) return 'trigger';
  final starts = instant(a['startAt']);
  final ends = instant(a['endAt']);
  if ((starts != null && now.isBefore(starts)) ||
      (ends != null && !now.isBefore(ends)))
    return 'schedule';
  if (a['platforms'] is List && !(a['platforms'] as List).contains(e.platform))
    return 'platform';
  if ((a['minVersion'] != null &&
          compareVersions(e.version, a['minVersion'] as String) < 0) ||
      (a['maxVersion'] != null &&
          compareVersions(e.version, a['maxVersion'] as String) > 0))
    return 'version';
  final p = a['presentation'] ?? 'modal';
  final f = a['frequency'] ?? 'installation';
  final d = a['dismissal'] ?? 'revision';
  final action = (a['action'] as Json?)?['type'];
  if (!presentations.contains(p) ||
      !e.presentations.contains(p) ||
      !frequencies.contains(f) ||
      !const {'none', 'revision'}.contains(d) ||
      (f == 'untilDismissed' && d == 'none') ||
      (action != null &&
          (!actions.contains(action) || !e.actions.contains(action))))
    return 'unsupported';
  final rules = a['conditions'] as Json? ?? {};
  if (rules.keys.any((k) => !conditions.contains(k)) ||
      (rules['minLaunchCount'] != null &&
          (e.launchCount == null ||
              e.launchCount! < (rules['minLaunchCount'] as int))) ||
      (rules['minInstallDays'] != null &&
          (e.installedAt == null ||
              now.difference(e.installedAt!) <
                  Duration(days: rules['minInstallDays'] as int))) ||
      ((rules['features'] as Json?)?.entries.any(
            (v) => e.features[v.key] != v.value,
          ) ??
          false))
    return 'conditions';
  final key = noticeKey(a);
  if (busy.contains(key) || busy.contains('id:${a['id']}')) return 'claimed';
  final h = history[key] as Json? ?? {};
  if (h['dismissed'] == true) return 'dismissed';
  if (e.event == 'startup' &&
      isPopup(a) &&
      (history[r'$startup'] == e.session ||
          history['\$startup:${e.session}'] == true ||
          busy.contains(r'$startup')))
    return 'startup-cap';
  final last = h['at'] as int?;
  final elapsed = last == null ? null : now.millisecondsSinceEpoch - last;
  if ((f == 'installation' && last != null) ||
      (f == 'session' && h['session'] == e.session) ||
      (f == 'daily' && elapsed != null && elapsed < 86400000) ||
      (f == 'weekly' && elapsed != null && elapsed < 604800000))
    return 'frequency';
  return null;
}
