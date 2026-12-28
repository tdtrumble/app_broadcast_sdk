using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using AppBroadcast;
using Newtonsoft.Json.Linq;

internal static class ClientSmoke
{
    private static void Check(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }

    private static BroadcastEvent Context(JObject c) => new BroadcastEvent {
        Event = (string)c["event"], Platform = (string)c["platform"], Version = (string)c["version"],
        Session = (string)c["session"], StartupOpen = true,
        Actions = new HashSet<string>(c["actions"].Values<string>()),
        Presentations = new HashSet<string>(c["presentations"].Values<string>()),
        LaunchCount = (int?)c["launchCount"], InstalledAt = c["installedAt"] == null
            ? (DateTimeOffset?)null : Protocol.Moment(c["installedAt"]),
        Features = c["features"] as JObject
    };

    private static JObject Merge(JToken defaults, JToken overlay)
    {
        var value = (JObject)defaults.DeepClone();
        if (overlay != null) value.Merge(overlay);
        return value;
    }

    private static void Fixtures(string path)
    {
        var fixture = Protocol.Parse(File.ReadAllBytes(path));
        foreach (JObject test in fixture["cases"])
        {
            var m = (JObject)fixture["manifest"].DeepClone();
            m["announcements"] = new JArray(Merge(fixture["notice"], test["notice"]));
            var c = Merge(fixture["context"], test["context"]);
            Protocol.Validate(m, (string)m["appId"]);
            var busy = test["busy"]?.Values<string>() ?? Enumerable.Empty<string>();
            var outcomes = Evaluator.Choose(m, Context(c), Protocol.Moment(c["now"]),
                test["history"] as JObject ?? new JObject(), new HashSet<string>(busy));
            Check(outcomes.Single().Reason == (string)test["expected"], "Fixture: " + (string)test["name"]);
        }
        Console.WriteLine("C# decision fixtures passed: " + fixture["cases"].Count());
    }

    private static async Task Main(string[] args)
    {
        var config = Protocol.Parse(File.ReadAllBytes(args[0]));
        Fixtures((string)config["fixtures"]);
        var origin = new Uri((string)config["origin"]);
        var root = (string)config["directory"];
        var mode = Path.Combine(root, "response-mode");
        var scenario = Path.Combine(root, "csharp-store");
        var store = new FileStorage(scenario);
        var now = Protocol.Moment(config["now"]);
        var keys = new Dictionary<string, RSAParameters> {
            ["fixture"] = Protocol.PublicKey((string)config["jwk"]["n"], (string)config["jwk"]["e"])
        };
        var context = Context((JObject)config["context"]);
        using (var transport = new HttpsTransport())
        {
            BroadcastClient Client(string app = "mewjong", IStorage persistence = null) =>
                new BroadcastClient(app, origin, keys, persistence ?? store, transport, () => now, true);

            File.WriteAllText(mode, "static");
            var client = Client();
            client.Initialize();
            Check(client.Evaluate(context).Count == 0 && client.Flag("example", false) == false, "cold defaults");
            var refresh = await Task.WhenAll(client.RefreshAsync(), client.RefreshAsync());
            Check(refresh.SequenceEqual(new[] { RefreshResult.Updated, RefreshResult.Throttled }), "serialized refresh");
            Check((await client.RefreshAsync(force: true)) == RefreshResult.Unchanged, "conditional 304");
            Check(client.Flag("example", false) && client.Flag("example", "fallback") == "fallback", "typed flag");
            var claim = client.TryClaim(context);
            Check(claim != null && client.TryClaim(context) == null, "claim exclusion");
            client.Release(claim);
            claim = client.TryClaim(context);
            Check(claim != null && client.Confirm(claim) && client.Dismiss(claim), "confirm and dismiss");
            Check((await client.AssetAsync("fixture-notice")).Length > 45, "validated remote PNG");
            File.WriteAllText(mode, "offline");
            var restarted = Client();
            Check(restarted.Evaluate(context).Single().Reason == "dismissed", "offline restart suppression");
            Check((await restarted.AssetAsync("fixture-notice")).Length > 45, "offline PNG cache");
            Check(await restarted.RefreshAsync(force: true) == RefreshResult.Unavailable, "offline refresh");
            File.WriteAllText(mode, "tamper");
            Check(await restarted.RefreshAsync(force: true) == RefreshResult.Rejected, "tamper rejection");
            Check(restarted.Flag("example", false), "last known good");
            File.WriteAllText(mode, "swap-app");
            Check(await restarted.RefreshAsync(force: true) == RefreshResult.Rejected, "app binding");
            File.WriteAllText(mode, "redirect");
            Check(await restarted.RefreshAsync(force: true) == RefreshResult.Unavailable, "redirect refused");
            File.WriteAllText(mode, "delay");
            Check(await restarted.RefreshAsync(force: true) == RefreshResult.Unavailable, "timeout");
            using (var cancel = new CancellationTokenSource(50))
            {
                try
                {
                    await restarted.RefreshAsync(cancel.Token, true);
                    throw new Exception("expected cancellation");
                }
                catch (OperationCanceledException) { }
            }
            File.WriteAllText(mode, "new");
            Check(await restarted.RefreshAsync(force: true) == RefreshResult.Updated, "new release");
            var late = Context((JObject)config["context"]);
            late.StartupOpen = false;
            Check(restarted.TryClaim(late) == null, "closed startup");
            Check(restarted.TryClaim(context) == null, "startup cap survives refresh");
            context.Session = "new-session";
            Check(restarted.TryClaim(context) != null, "revision reset");
            File.WriteAllText(mode, "static");
            Check(await restarted.RefreshAsync(force: true) == RefreshResult.Rejected, "lower-sequence replay");
            Check(await Client("ora").RefreshAsync() == RefreshResult.Updated &&
                await Client("swisher").RefreshAsync() == RefreshResult.Updated, "inert app profiles");
            var interrupted = Client(persistence: new FaultStorage(store));
            File.WriteAllText(mode, "newer");
            Check(await interrupted.RefreshAsync(force: true) == RefreshResult.Rejected, "interrupted write");
            Check(Client().Evaluate(context).Single().Announcement.Value<int>("revision") == 2, "atomic existing cache");
            now = now.AddDays(7);
            Check(!restarted.Flag("example", false), "offline lifetime");
            File.WriteAllBytes(Path.Combine(scenario, "mewjong-state"), new byte[] { 255, 254 });
            Check(Client().Evaluate(context).Count == 0, "corrupt storage fallback");
        }
        Console.WriteLine("C# real HTTP, storage, RSA, timeout, assets, replay and restart passed");
    }

    private sealed class FaultStorage : IStorage
    {
        private readonly IStorage inner;
        public FaultStorage(IStorage inner) { this.inner = inner; }
        public byte[] Read(string key) => inner.Read(key);
        public void WriteAtomic(string key, byte[] bytes) => throw new IOException("simulated interrupted write");
    }
}
