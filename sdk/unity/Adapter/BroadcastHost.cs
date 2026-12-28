using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;

namespace AppBroadcast.Unity
{
    public sealed class BroadcastHost : MonoBehaviour
    {
        private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
        private HttpsTransport transport;
        private BroadcastClient client;
        private BroadcastEvent startup;

        public event Action<BroadcastEvent> Ready;
        public BroadcastClient Client => client;

        // Call on the Unity main thread. Ready callbacks are also delivered there.
        public void Configure(string app, Uri origin, IReadOnlyDictionary<string, RSAParameters> keys, BroadcastEvent initial)
        {
            if (client != null) throw new InvalidOperationException("Already configured");
            transport = new HttpsTransport();
            client = new BroadcastClient(app, origin, keys,
                new FileStorage(Path.Combine(Application.persistentDataPath, "AppBroadcast")), transport);
            client.Initialize();
            startup = initial;
            Report(initial);
        }

        public void CloseStartup()
        {
            if (startup != null) startup.StartupOpen = false;
            startup = null;
        }

        public async void Report(BroadcastEvent context)
        {
            if (client == null || lifetime.IsCancellationRequested) return;
            Ready?.Invoke(context);
            try
            {
                var result = await client.RefreshAsync(lifetime.Token);
                if (result == RefreshResult.Updated && !lifetime.IsCancellationRequested && startup?.StartupOpen == true)
                    Ready?.Invoke(startup);
            }
            catch (OperationCanceledException) { }
        }

        private void OnDestroy()
        {
            lifetime.Cancel();
            transport?.Dispose();
            lifetime.Dispose();
        }
    }
}
