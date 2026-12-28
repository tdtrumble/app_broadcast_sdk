using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using AppBroadcast;
using Newtonsoft.Json.Linq;
using NUnit.Framework;

public sealed class ContractTests
{
    [Test]
    public void SelectsWithinScheduleAndNumericVersionBounds()
    {
        var manifest = new JObject {
            ["protocol"] = 1, ["appId"] = "mewjong", ["keyId"] = "test", ["sequence"] = 1,
            ["issuedAt"] = "2030-01-01T00:00:00.000Z", ["expiresAt"] = "2030-01-03T00:00:00.000Z",
            ["announcements"] = new JArray(new JObject {
                ["id"] = "test", ["revision"] = 1, ["title"] = "Synthetic test", ["body"] = "Test",
                ["minVersion"] = "1.9", ["startAt"] = "2030-01-02T00:00:00.000Z"
            })
        };
        Protocol.Validate(manifest, "mewjong");
        var context = new BroadcastEvent { Event = "startup", Platform = "windows", Version = "1.10",
            Session = "test", Presentations = new HashSet<string> { "modal" } };
        var edge = new DateTimeOffset(2030, 1, 2, 0, 0, 0, TimeSpan.Zero);
        Assert.IsNull(Evaluator.Choose(manifest, context, edge, new JObject())[0].Reason);
        Assert.AreEqual("schedule", Evaluator.Choose(manifest, context, edge.AddMilliseconds(-1), new JObject())[0].Reason);
    }

    [Test]
    public void ReplacesExistingInstallationCache()
    {
        var root = Path.Combine(Path.GetTempPath(), "app-broadcast-unity-" + Guid.NewGuid().ToString("N"));
        try
        {
            var store = new FileStorage(root);
            store.WriteAtomic("test-state", Encoding.UTF8.GetBytes("first"));
            store.WriteAtomic("test-state", Encoding.UTF8.GetBytes("second"));
            Assert.AreEqual("second", Encoding.UTF8.GetString(store.Read("test-state")));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }
}
