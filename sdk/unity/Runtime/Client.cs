using System;
using System.Collections.Generic;
using System.IO;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AppBroadcast
{
    public interface IStorage
    {
        byte[] Read(string key);
        void WriteAtomic(string key, byte[] content);
    }

    public interface ITransport
    {
        Task<Reply> GetAsync(Uri uri, string etag, int byteLimit, CancellationToken cancel);
    }

    public sealed class Reply
    {
        public int Status { get; set; }
        public string ETag { get; set; }
        public byte[] Body { get; set; }
    }

    public enum RefreshResult { Updated, Unchanged, Throttled, Rejected, Unavailable }

    public sealed class Claim
    {
        private readonly JObject announcement;
        internal Claim(JObject a, string session, bool popup)
        {
            announcement = (JObject)a.DeepClone();
            Key = Evaluator.Key(a);
            Session = session;
            Popup = popup;
        }
        public JObject Announcement => (JObject)announcement.DeepClone();
        internal string Key { get; }
        internal string Session { get; }
        internal bool Popup { get; }
        internal BroadcastClient Owner { get; set; }
        internal bool Confirmed { get; set; }
        internal bool CanDismiss => (string)announcement["dismissal"] != "none";
    }

    public sealed class BroadcastClient
    {
        private readonly object gate = new object();
        private readonly SemaphoreSlim refresh = new SemaphoreSlim(1);
        private readonly string app;
        private readonly Uri origin;
        private readonly IStorage store;
        private readonly ITransport transport;
        private readonly Func<DateTimeOffset> clock;
        private readonly IReadOnlyDictionary<string, RSAParameters> keys;
        private readonly Dictionary<string, Claim> claims = new Dictionary<string, Claim>();
        private JObject state = new JObject();
        private JObject manifest;
        private DateTimeOffset nextRefresh = DateTimeOffset.MinValue;
        private bool loaded;
        private const int StateLimit = 1048576;

        public BroadcastClient(string appId, Uri origin, IReadOnlyDictionary<string, RSAParameters> trust,
            IStorage storage, ITransport transport, Func<DateTimeOffset> clock = null, bool allowLoopbackHttp = false)
        {
            if (!new[] { "mewjong", "ora", "swisher" }.Contains(appId)) throw new ArgumentException("Unknown app", nameof(appId));
            if (origin == null || !origin.IsAbsoluteUri || origin.UserInfo.Length != 0 || origin.PathAndQuery != "/" ||
                origin.Fragment.Length != 0 || (origin.Scheme != "https" &&
                !(allowLoopbackHttp && origin.Scheme == "http" && origin.IsLoopback)))
                throw new ArgumentException("Expected an HTTPS origin", nameof(origin));
            app = appId;
            this.origin = origin;
            keys = trust.ToDictionary(pair => pair.Key, pair => new RSAParameters {
                Modulus = pair.Value.Modulus?.ToArray(), Exponent = pair.Value.Exponent?.ToArray()
            }, StringComparer.Ordinal);
            store = storage;
            this.transport = transport;
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        }

        public void Initialize()
        {
            lock (gate)
            {
                if (loaded) return;
                loaded = true;
                try
                {
                    var data = store.Read(app + "-state");
                    if (data == null || data.Length > StateLimit) return;
                    var local = Protocol.Parse(data);
                    var wire = Protocol.Text(local["wire"]);
                    if (wire == null) return;
                    var opened = Protocol.Verify(Convert.FromBase64String(wire), app, keys, clock(), out var digest, false);
                    Protocol.Require(Protocol.Text(local["hash"]) == digest && Protocol.Date(local["receivedAt"], out _) &&
                        local["history"] is JObject, "Corrupt cache state");
                    state = local;
                    manifest = opened;
                }
                catch (Exception e) when (Recoverable(e)) { }
            }
        }

        public async Task<RefreshResult> RefreshAsync(CancellationToken cancel = default, bool force = false)
        {
            Initialize();
            await refresh.WaitAsync(cancel).ConfigureAwait(false);
            try
            {
                string etag;
                lock (gate)
                {
                    var now = clock();
                    if (!force && now < nextRefresh) return RefreshResult.Throttled;
                    nextRefresh = now.AddHours(6);
                    etag = Usable(now) ? Protocol.Text(state["etag"]) : null;
                }

                Reply response;
                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel))
                {
                    timeout.CancelAfter(TimeSpan.FromSeconds(3));
                    try
                    {
                        response = await transport.GetAsync(new Uri(origin, "/v1/" + app + ".json"), etag,
                            Protocol.WireLimit, timeout.Token).ConfigureAwait(false);
                        timeout.Token.ThrowIfCancellationRequested();
                    }
                    catch (OperationCanceledException) when (!cancel.IsCancellationRequested) { return RefreshResult.Unavailable; }
                    catch (Exception e) when (Recoverable(e))
                    {
                        cancel.ThrowIfCancellationRequested();
                        return RefreshResult.Unavailable;
                    }
                }
                cancel.ThrowIfCancellationRequested();
                if (response.Status == 304) return etag != null ? RefreshResult.Unchanged : RefreshResult.Rejected;
                if (response.Status != 200 || response.Body == null) return RefreshResult.Unavailable;
                lock (gate)
                {
                    try
                    {
                        var now = clock();
                        var next = Protocol.Verify(response.Body, app, keys, now, out var hash);
                        var previous = (int?)manifest?["sequence"] ?? 0;
                        var sequence = (int)next["sequence"];
                        if (sequence < previous || (sequence == previous && (string)state["hash"] != hash))
                            return RefreshResult.Rejected;
                        if (previous == sequence) return RefreshResult.Unchanged;
                        var updated = (JObject)state.DeepClone();
                        updated["wire"] = Convert.ToBase64String(response.Body);
                        updated["hash"] = hash;
                        updated["receivedAt"] = now.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
                        updated["etag"] = response.ETag?.Length <= 256 ? response.ETag : null;
                        updated["history"] = updated["history"] ?? new JObject();
                        Save(updated);
                        manifest = next;
                        return RefreshResult.Updated;
                    }
                    catch (Exception e) when (Recoverable(e)) { return RefreshResult.Rejected; }
                }
            }
            finally { refresh.Release(); }
        }

        public JObject LocalHints()
        {
            Initialize();
            lock (gate)
            {
                var hints = new JObject();
                if (Usable(clock()))
                    foreach (var name in new[] { "flags", "links", "latestVersion", "recommendedVersion", "availability" })
                        if (manifest[name] != null) hints[name] = manifest[name].DeepClone();
                return hints;
            }
        }

        public T Flag<T>(string name, T fallback)
        {
            Initialize();
            lock (gate)
            {
                var flag = Usable(clock()) && manifest["flags"] is JObject flags ? flags[name] : null;
                if (flag == null) return fallback;
                if ((flag.Type == JTokenType.Boolean && typeof(T) == typeof(bool)) ||
                    (flag.Type == JTokenType.String && typeof(T) == typeof(string)) ||
                    ((flag.Type == JTokenType.Integer || flag.Type == JTokenType.Float) && typeof(T) == typeof(double)))
                    return flag.ToObject<T>();
                return fallback;
            }
        }

        public IReadOnlyList<Decision> Evaluate(BroadcastEvent context)
        {
            Initialize();
            lock (gate) return GetDecisions(context, clock());
        }

        public Claim TryClaim(BroadcastEvent context, string id = null)
        {
            Initialize();
            lock (gate)
            {
                var now = clock();
                var decision = GetDecisions(context, now).FirstOrDefault(d =>
                    d.Reason == null && (id == null || (string)d.Announcement["id"] == id));
                if (decision == null) return null;
                var a = decision.Announcement;
                var claim = new Claim(a, context.Session, context.Event == "startup" && Evaluator.Popup(a));
                claim.Owner = this;
                claims.Add(claim.Key, claim);
                return claim;
            }
        }

        public void Release(Claim claim)
        {
            lock (gate) if (Owns(claim)) claims.Remove(claim.Key);
        }

        public bool Confirm(Claim claim)
        {
            lock (gate)
            {
                if (!Owns(claim)) return false;
                var updated = (JObject)state.DeepClone();
                var history = (JObject)updated["history"];
                var entry = history[claim.Key] as JObject ?? new JObject();
                entry["at"] = clock().ToUnixTimeMilliseconds();
                entry["session"] = claim.Session;
                history[claim.Key] = entry;
                if (claim.Popup) history["$startup:" + claim.Session] = true;
                Save(updated);
                claims.Remove(claim.Key);
                claim.Confirmed = true;
                return true;
            }
        }

        public bool Dismiss(Claim claim)
        {
            lock (gate)
            {
                if (claim == null || !claim.Confirmed || !claim.CanDismiss ||
                    !(state["history"]?[claim.Key] is JObject entry) || (bool?)entry["dismissed"] == true) return false;
                // A confirmation belongs to the client instance that issued it.
                if (!ReferenceEquals(claim.Owner, this)) return false;
                var updated = (JObject)state.DeepClone();
                updated["history"][claim.Key]["dismissed"] = true;
                Save(updated);
                return true;
            }
        }

        public async Task<byte[]> AssetAsync(string id, CancellationToken cancel = default)
        {
            Initialize();
            JObject image;
            lock (gate)
            {
                if (!Usable(clock())) return null;
                var a = ((JArray)manifest["announcements"]).FirstOrDefault(x => Protocol.Text(x["id"]) == id);
                image = a?["image"] as JObject;
                if (image == null) return null;
            }
            var cacheKey = app + "-png-" + (string)image["sha256"];
            try
            {
                var cached = store.Read(cacheKey);
                if (cached != null) return Protocol.CheckImage(cached, image);
            }
            catch (Exception e) when (Recoverable(e)) { }

            using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel))
            {
                timeout.CancelAfter(TimeSpan.FromSeconds(3));
                var result = await transport.GetAsync(new Uri(origin, "/" + (string)image["path"]), null,
                    Protocol.AssetLimit, timeout.Token).ConfigureAwait(false);
                timeout.Token.ThrowIfCancellationRequested();
                if (result.Status != 200 || result.Body == null) return null;
                var png = Protocol.CheckImage(result.Body, image);
                try { store.WriteAtomic(cacheKey, png); }
                catch (Exception e) when (Recoverable(e)) { }
                return png;
            }
        }

        private bool Owns(Claim c) => c != null && claims.TryGetValue(c.Key, out var active) && ReferenceEquals(c, active);

        private IReadOnlyList<Decision> GetDecisions(BroadcastEvent e, DateTimeOffset now)
        {
            if (!Usable(now) || (e.Event == "startup" && !e.StartupOpen)) return Array.Empty<Decision>();
            var busy = new HashSet<string>(claims.Keys, StringComparer.Ordinal);
            foreach (var claim in claims.Values) busy.Add("id:" + (string)claim.Announcement["id"]);
            if (claims.Values.Any(c => c.Popup && c.Session == e.Session)) busy.Add("$startup");
            return Evaluator.Choose(manifest, e, now, (JObject)state["history"], busy);
        }

        private bool Usable(DateTimeOffset now) => manifest != null && Protocol.InWindow(manifest, now) &&
            Protocol.Date(state["receivedAt"], out var received) && received <= now && now - received < Protocol.OfflineLimit;

        private void Save(JObject updated)
        {
            var bytes = Encoding.UTF8.GetBytes(updated.ToString(Formatting.None));
            if (bytes.Length > StateLimit) throw new IOException("Broadcast state exceeds storage limit");
            store.WriteAtomic(app + "-state", bytes);
            state = updated;
        }

        private static bool Recoverable(Exception e) => e is InvalidDataException || e is IOException || e is UnauthorizedAccessException ||
            e is JsonException || e is FormatException || e is ArgumentException || e is CryptographicException ||
            e is System.Net.Http.HttpRequestException || e is InvalidOperationException || e is OverflowException;
    }
}
