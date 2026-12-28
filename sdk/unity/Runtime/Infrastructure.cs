using System;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AppBroadcast
{
    public sealed class FileStorage : IStorage
    {
        private readonly string root;
        public FileStorage(string installationDirectory) { root = Path.GetFullPath(installationDirectory); }

        public byte[] Read(string key)
        {
            var name = PathFor(key);
            try
            {
                using (var input = new FileStream(name, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                {
                    if (input.Length > Protocol.AssetLimit) throw new IOException("Cache file too large");
                    using (var output = new MemoryStream())
                    {
                        input.CopyTo(output);
                        return output.ToArray();
                    }
                }
            }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        public void WriteAtomic(string key, byte[] content)
        {
            var name = PathFor(key);
            Directory.CreateDirectory(root);
            var temp = name + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    file.Write(content, 0, content.Length);
                    file.Flush(true);
                }
                if (File.Exists(name)) File.Replace(temp, name, null);
                else File.Move(temp, name);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }

        private string PathFor(string key)
        {
            if (!Regex.IsMatch(key, @"\A[a-z0-9_-]{1,100}\z")) throw new ArgumentException("Invalid storage key");
            return Path.Combine(root, key);
        }
    }

    public sealed class HttpsTransport : ITransport, IDisposable
    {
        private readonly HttpClient client = new HttpClient(new HttpClientHandler {
            AllowAutoRedirect = false, UseCookies = false, UseDefaultCredentials = false
        });

        public async Task<Reply> GetAsync(Uri uri, string etag, int byteLimit, CancellationToken cancel)
        {
            using (var request = new HttpRequestMessage(HttpMethod.Get, uri))
            {
                if (etag != null && EntityTagHeaderValue.TryParse(etag, out var tag)) request.Headers.IfNoneMatch.Add(tag);
                using (var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel).ConfigureAwait(false))
                {
                    var reply = new Reply { Status = (int)response.StatusCode, ETag = response.Headers.ETag?.ToString() };
                    if (reply.Status != 200) return reply;
                    if (response.Content.Headers.ContentLength > byteLimit) throw new IOException("HTTP response too large");
                    using (var stream = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                    using (var bytes = new MemoryStream())
                    {
                        var buffer = new byte[8192];
                        int count;
                        while ((count = await stream.ReadAsync(buffer, 0, buffer.Length, cancel).ConfigureAwait(false)) > 0)
                        {
                            if (bytes.Length + count > byteLimit) throw new IOException("HTTP response too large");
                            bytes.Write(buffer, 0, count);
                        }
                        reply.Body = bytes.ToArray();
                        return reply;
                    }
                }
            }
        }

        public void Dispose() => client.Dispose();
    }
}
