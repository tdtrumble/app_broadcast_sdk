using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using UnityEngine;
using AppBroadcast;
using AppBroadcast.Unity;

public sealed class LifecycleExample : MonoBehaviour
{
    public void Attach(BroadcastHost host, Uri configuredOrigin, IDictionary<string, RSAParameters> provisionedKeys)
    {
        host.Ready += context =>
        {
            var claim = host.Client.TryClaim(context);
            if (claim == null) return;
            // Replace this with your own renderer. Confirm only after it reports success.
            Debug.Log((string)claim.Announcement["title"]);
            host.Client.Confirm(claim);
        };
        host.Configure("mewjong", configuredOrigin, new Dictionary<string, RSAParameters>(provisionedKeys),
            new BroadcastEvent { Platform = "windows", Version = Application.version, Event = "startup",
                Session = Guid.NewGuid().ToString("N"), StartupOpen = true,
                Presentations = new HashSet<string> { "banner" } });
    }
}
