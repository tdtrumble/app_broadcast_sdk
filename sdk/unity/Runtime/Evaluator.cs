using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace AppBroadcast
{
    public sealed class BroadcastEvent
    {
        public string Platform { get; set; }
        public string Version { get; set; }
        public string Event { get; set; }
        public string Session { get; set; }
        public bool StartupOpen { get; set; }
        public int? LaunchCount { get; set; }
        public DateTimeOffset? InstalledAt { get; set; }
        public JObject Features { get; set; }
        public ISet<string> Presentations { get; set; } = new HashSet<string>();
        public ISet<string> Actions { get; set; } = new HashSet<string>();
    }

    public sealed class Decision
    {
        internal Decision(JObject a, string reason) { Announcement = (JObject)a.DeepClone(); Reason = reason; }
        public JObject Announcement { get; }
        public string Reason { get; }
    }

    public static class Evaluator
    {
        internal static string Key(JObject a) => (string)a["id"] + ":" + (int)a["revision"];
        internal static bool Popup(JObject a) => new[] { "modal", "fullscreen", "character" }.Contains((string)a["presentation"] ?? "modal");

        public static IReadOnlyList<Decision> Choose(JObject manifest, BroadcastEvent e, DateTimeOffset now,
            JObject history, ISet<string> busy = null)
        {
            return ((JArray)manifest["announcements"]).Cast<JObject>()
                .OrderByDescending(a => (int?)a["priority"] ?? 0)
                .ThenBy(a => (string)a["id"], StringComparer.Ordinal)
                .Select(a => new Decision(a, Reason(manifest, a, e, now, history, busy))).ToArray();
        }

        private static string Reason(JObject m, JObject a, BroadcastEvent e, DateTimeOffset now, JObject history, ISet<string> busy)
        {
            if (!Protocol.IsToken(e.Platform) || !Protocol.IsVersion(e.Version) || !Protocol.IsTrigger(e.Event) ||
                string.IsNullOrEmpty(e.Session) || e.Session.Length > 128) return "context";
            if (!Protocol.InWindow(m, now)) return "release-window";
            if ((bool?)a["enabled"] == false) return "disabled";
            if (((string)a["trigger"] ?? "startup") != e.Event) return "trigger";
            if ((a["startAt"] != null && now < Protocol.Moment(a["startAt"])) ||
                (a["endAt"] != null && now >= Protocol.Moment(a["endAt"]))) return "schedule";
            if (a["platforms"] is JArray platforms && !platforms.Values<string>().Contains(e.Platform)) return "platform";
            if ((a["minVersion"] != null && Protocol.CompareVersions(e.Version, (string)a["minVersion"]) < 0) ||
                (a["maxVersion"] != null && Protocol.CompareVersions(e.Version, (string)a["maxVersion"]) > 0)) return "version";
            var p = (string)a["presentation"] ?? "modal";
            var f = (string)a["frequency"] ?? "installation";
            var dismissal = (string)a["dismissal"] ?? "revision";
            var action = (string)a["action"]?["type"];
            if (!Protocol.Presentations.Contains(p) || !e.Presentations.Contains(p) || !Protocol.Frequencies.Contains(f) ||
                (dismissal != "revision" && dismissal != "none") || (f == "untilDismissed" && dismissal == "none") ||
                (action != null && (!Protocol.Actions.Contains(action) || !e.Actions.Contains(action)))) return "unsupported";
            if (a["conditions"] is JObject rules &&
                (rules.Properties().Any(x => !Protocol.Conditions.Contains(x.Name)) ||
                (rules["minLaunchCount"] != null && (!e.LaunchCount.HasValue || e.LaunchCount.Value < (int)rules["minLaunchCount"])) ||
                (rules["minInstallDays"] != null && (!e.InstalledAt.HasValue ||
                    (now - e.InstalledAt.Value).TotalDays < (int)rules["minInstallDays"])) ||
                (rules["features"] is JObject features && features.Properties().Any(
                    x => e.Features?[x.Name] == null || !SameScalar(x.Value, e.Features[x.Name]))))) return "conditions";
            var key = Key(a);
            if (busy?.Contains(key) == true || busy?.Contains("id:" + (string)a["id"]) == true) return "claimed";
            var h = history[key] as JObject;
            if ((bool?)h?["dismissed"] == true) return "dismissed";
            if (e.Event == "startup" && Popup(a) &&
                ((string)history["$startup"] == e.Session || (bool?)history["$startup:" + e.Session] == true || busy?.Contains("$startup") == true)) return "startup-cap";
            var hasLast = long.TryParse(h?["at"]?.ToString(), out var last);
            var elapsed = now.ToUnixTimeMilliseconds() - (double)last;
            if ((f == "installation" && hasLast) || (f == "session" && (string)h?["session"] == e.Session) ||
                (f == "daily" && hasLast && elapsed < 86400000) || (f == "weekly" && hasLast && elapsed < 604800000)) return "frequency";
            return null;
        }

        private static bool SameScalar(JToken left, JToken right)
        {
            bool Number(JToken t) => t.Type == JTokenType.Integer || t.Type == JTokenType.Float;
            return Number(left) && Number(right) ? (double)left == (double)right : JToken.DeepEquals(left, right);
        }
    }
}
