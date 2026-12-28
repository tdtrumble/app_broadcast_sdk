using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AppBroadcast
{
    public static class Protocol
    {
        public const int WireLimit = 262144;
        public const int AssetLimit = 2097152;
        public static readonly TimeSpan OfflineLimit = TimeSpan.FromDays(7);
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private static readonly Regex Token = new Regex(@"\A[a-z][a-z0-9_-]{0,63}\z");
        private static readonly Regex Version = new Regex(@"\A(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){0,3}\z");
        private static readonly Regex Asset = new Regex(@"\Aassets/(?:[a-z0-9_-]+/)*[a-z0-9_-]+\.png\z");
        private static readonly Regex Hash = new Regex(@"\A[a-f0-9]{64}\z");
        internal static readonly string[] Presentations = { "modal", "banner", "toast", "fullscreen", "inbox", "character" };
        internal static readonly string[] Frequencies = { "installation", "session", "daily", "weekly", "always", "untilDismissed" };
        internal static readonly string[] Actions = { "navigate", "store", "link" };
        internal static readonly string[] Conditions = { "minLaunchCount", "minInstallDays", "features" };

        internal static JObject Parse(byte[] bytes)
        {
            using (var reader = new JsonTextReader(new StringReader(Utf8.GetString(bytes))) {
                DateParseHandling = DateParseHandling.None, MaxDepth = 64
            })
            {
                var result = JObject.Load(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                Require(!reader.Read(), "Trailing JSON data");
                return result;
            }
        }

        public static JObject Verify(byte[] wire, string appId, IReadOnlyDictionary<string, RSAParameters> keys,
            DateTimeOffset now, out string hash, bool checkWindow = true)
        {
            Require(wire.Length <= WireLimit, "Manifest exceeds wire limit");
            var envelope = Parse(wire);
            var payload = Decode(Text(envelope["payload"]));
            var signature = Decode(Text(envelope["signature"]));
            var manifest = Parse(payload);
            var keyId = Text(manifest["keyId"]);
            Require(IsToken(keyId) && keys.ContainsKey(keyId), "Untrusted signing key");
            var key = keys[keyId];
            Require(key.Modulus?.Length == 384 && key.Modulus[0] >= 128 &&
                key.Exponent != null && key.Exponent.SequenceEqual(new byte[] { 1, 0, 1 }) && signature.Length == 384,
                "Expected RSA-3072 public exponent 65537");
            using (var rsa = RSA.Create())
            {
                rsa.ImportParameters(new RSAParameters { Modulus = key.Modulus, Exponent = key.Exponent });
                Require(rsa.VerifyData(payload, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1), "Bad signature");
            }
            Validate(manifest, appId);
            Require(!checkWindow || InWindow(manifest, now), "Release outside validity window");
            hash = Digest(payload);
            return manifest;
        }

        public static RSAParameters PublicKey(string modulus, string exponent)
        {
            return new RSAParameters { Modulus = Decode(modulus), Exponent = Decode(exponent) };
        }

        public static void Validate(JObject m, string app)
        {
            Require(new[] { "mewjong", "ora", "swisher" }.Contains(app) &&
                Text(m["appId"]) == app && Integer(m["protocol"], 1, 1), "Invalid app or protocol");
            Require(IsToken(Text(m["keyId"])) && Integer(m["sequence"], 1, int.MaxValue), "Invalid release identity");
            Require(Date(m["issuedAt"], out var issued) && Date(m["expiresAt"], out var expires) &&
                issued < expires && expires - issued <= TimeSpan.FromDays(30), "Invalid release lifetime");
            var list = m["announcements"] as JArray;
            Require(list != null && list.Count <= 100, "Invalid announcement array");
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in list)
            {
                var a = item as JObject;
                var id = Text(a?["id"]);
                Require(a != null && IsToken(id) && ids.Add(id), "Invalid or duplicate announcement ID");
                Require(Integer(a["revision"], 1, int.MaxValue) && Plain(a["title"], 120) && Plain(a["body"], 4000) &&
                    Optional(a, "enabled", t => t.Type == JTokenType.Boolean) &&
                    Optional(a, "trigger", t => IsTrigger(Text(t))) &&
                    Optional(a, "priority", t => Integer(t, -1000, 1000)) &&
                    new[] { "presentation", "dismissal" }.All(k => Optional(a, k, t => IsToken(Text(t)))) && Optional(a, "frequency", t => Frequencies.Contains(Text(t)) || IsToken(Text(t))),
                    "Invalid announcement: " + id);
                Require(Optional(a, "startAt", t => Date(t, out _)) && Optional(a, "endAt", t => Date(t, out _)) &&
                    (a["startAt"] == null || a["endAt"] == null || Moment(a["startAt"]) < Moment(a["endAt"])),
                    "Invalid announcement schedule");
                Require(Optional(a, "platforms", t => t is JArray arr && arr.Count >= 1 && arr.Count <= 16 &&
                    arr.All(x => IsToken(Text(x))) && arr.Select(Text).Distinct().Count() == arr.Count) &&
                    Optional(a, "minVersion", t => IsVersion(Text(t))) && Optional(a, "maxVersion", t => IsVersion(Text(t))) &&
                    (a["minVersion"] == null || a["maxVersion"] == null || CompareVersions(Text(a["minVersion"]), Text(a["maxVersion"])) <= 0),
                    "Invalid announcement targeting");
                Require(Optional(a, "image", t => t is JObject img && Plain(img["path"], 200) &&
                    Asset.IsMatch(Text(img["path"])) && Text(img["sha256"]) is string sha && Hash.IsMatch(sha) &&
                    Integer(img["bytes"], 45, AssetLimit)), "Invalid image");
                Require(Optional(a, "action", t => t is JObject act && IsToken(Text(act["type"])) && Plain(act["target"], 2048) &&
                    (Text(act["type"]) == "link" ? HttpsLink(act["target"]) :
                      !Actions.Contains(Text(act["type"])) || IsToken(Text(act["target"])))), "Invalid action");
                Require(Optional(a, "conditions", t => t is JObject rules &&
                    Optional(rules, "minLaunchCount", x => Integer(x, 0, int.MaxValue)) &&
                    Optional(rules, "minInstallDays", x => Integer(x, 0, 36500)) &&
                    Optional(rules, "features", x => Map(x, Scalar))), "Invalid conditions");
            }
            Require(Optional(m, "flags", t => Map(t, Scalar)) && Optional(m, "links", t => Map(t, HttpsLink)) &&
                Optional(m, "latestVersion", t => IsVersion(Text(t))) &&
                Optional(m, "recommendedVersion", t => IsVersion(Text(t))) &&
                Optional(m, "availability", t => new[] { "available", "limited", "unavailable" }.Contains(Text(t))),
                "Invalid manifest hints");
        }

        public static byte[] CheckImage(byte[] bytes, JObject image)
        {
            Require(bytes.Length == (int)image["bytes"] && bytes.Length >= 45 && bytes.Length <= AssetLimit &&
                Digest(bytes) == Text(image["sha256"]), "Image integrity check failed");
            Require(bytes.Take(16).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82 }),
                "Expected PNG header");
            var width = ReadUInt(bytes, 16);
            var height = ReadUInt(bytes, 20);
            Require(width > 0 && height > 0 && width <= 2048 && height <= 2048 && width * height <= 2097152,
                "Unsafe PNG dimensions");
            return bytes;
        }

        internal static bool InWindow(JObject m, DateTimeOffset now) =>
            now >= Moment(m["issuedAt"]) && now < Moment(m["expiresAt"]);
        internal static bool IsToken(string value) => value != null && Token.IsMatch(value);
        internal static bool IsVersion(string value) => value != null && Version.IsMatch(value);
        internal static bool IsTrigger(string value) => new[] { "startup", "firstLaunch", "resume", "afterUpdate", "idle", "sessionEnd" }.Contains(value)
            || (value != null && value.StartsWith("event:", StringComparison.Ordinal) && IsToken(value.Substring(6)));
        internal static string Text(JToken t) => t?.Type == JTokenType.String ? (string)t : null;
        internal static bool Date(JToken t, out DateTimeOffset date) =>
            DateTimeOffset.TryParseExact(Text(t), "yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out date);
        internal static DateTimeOffset Moment(JToken t) => Date(t, out var v) ? v : throw new InvalidDataException("Invalid timestamp");
        internal static string Digest(byte[] bytes)
        {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }
        internal static byte[] Decode(string v)
        {
            Require(v != null && Regex.IsMatch(v, @"\A[A-Za-z0-9_-]+\z"), "Invalid base64url");
            var bytes = Convert.FromBase64String(v.Replace('-', '+').Replace('_', '/') + new string('=', (4 - v.Length % 4) % 4));
            Require(Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_') == v, "Noncanonical base64url");
            return bytes;
        }
        internal static int CompareVersions(string a, string b)
        {
            var x = a.Split('.');
            var y = b.Split('.');
            for (int i = 0; i < 4; i++)
            {
                var left = i < x.Length ? int.Parse(x[i], CultureInfo.InvariantCulture) : 0;
                var right = i < y.Length ? int.Parse(y[i], CultureInfo.InvariantCulture) : 0;
                if (left != right) return left.CompareTo(right);
            }
            return 0;
        }
        internal static void Require(bool valid, string message)
        {
            if (!valid) throw new InvalidDataException(message);
        }
        private static bool Optional(JObject o, string key, Func<JToken, bool> check) => o[key] == null || check(o[key]);
        private static bool Plain(JToken t, int max) => Text(t) is string s && s.Length > 0 && s.Length <= max;
        private static bool Integer(JToken t, int min, int max) => t?.Type == JTokenType.Integer &&
            long.TryParse(t.ToString(Formatting.None), NumberStyles.Integer, CultureInfo.InvariantCulture, out var i) && i >= min && i <= max;
        private static bool Scalar(JToken t) => t.Type == JTokenType.Boolean ||
            ((t.Type == JTokenType.Integer || t.Type == JTokenType.Float) &&
                double.TryParse(t.ToString(Formatting.None), NumberStyles.Float, CultureInfo.InvariantCulture, out var n) &&
                !double.IsNaN(n) && !double.IsInfinity(n)) || (Text(t) is string s && s.Length <= 1024);
        private static bool Map(JToken t, Func<JToken, bool> check) => t is JObject obj &&
            obj.Properties().All(p => IsToken(p.Name) && check(p.Value));
        private static bool HttpsLink(JToken t) => Plain(t, 2048) && Text(t).StartsWith("https://", StringComparison.Ordinal) &&
            !Text(t).Any(c => char.IsWhiteSpace(c) || c == '\\') &&
            Uri.TryCreate(Text(t), UriKind.Absolute, out var uri) && uri.Host.Length > 0 && uri.UserInfo.Length == 0;
        private static uint ReadUInt(byte[] b, int i) => ((uint)b[i] << 24) | ((uint)b[i + 1] << 16) |
            ((uint)b[i + 2] << 8) | b[i + 3];
    }
}
