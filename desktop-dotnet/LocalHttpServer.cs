using System.Net;
using System.Net.Sockets;
using System.Text;

namespace ResearchPilot;

public sealed class LocalHttpServer : IAsyncDisposable
{
    private readonly string _webDir;
    private readonly string _mediaDir;
    private readonly PythonWorker _worker;
    private readonly HttpListener _listener = new();
    private readonly CancellationTokenSource _cts = new();
    private Task? _loopTask;

    public int Port { get; }
    public string BaseUrl => $"http://127.0.0.1:{Port}/";

    private static readonly Dictionary<string, (string File, string Mime)> StaticRoutes = new(StringComparer.Ordinal)
    {
        ["/"] = ("index.html", "text/html; charset=utf-8"),
        ["/assets/app.js"] = ("app.js", "application/javascript; charset=utf-8"),
        ["/assets/style.css"] = ("style.css", "text/css; charset=utf-8"),
        ["/assets/katex.min.css"] = ("katex.min.css", "text/css; charset=utf-8"),
        ["/assets/pdf.worker.min.mjs"] = ("pdf.worker.min.mjs", "application/javascript; charset=utf-8"),
    };

    private static readonly Dictionary<string, string> MediaMimes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".pdf"] = "application/pdf",
        [".png"] = "image/png",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".webp"] = "image/webp",
        [".svg"] = "image/svg+xml",
        [".woff2"] = "font/woff2",
        [".woff"] = "font/woff",
        [".ttf"] = "font/ttf",
    };

    private const string CspHeader =
        "default-src 'self'; script-src 'self' 'unsafe-eval'; worker-src 'self' blob:; " +
        "style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; " +
        "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

    public LocalHttpServer(string projectRoot, string dataDir, PythonWorker worker)
    {
        _webDir = Path.GetFullPath(Path.Combine(projectRoot, "web"));
        _mediaDir = Path.GetFullPath(Path.Combine(dataDir, "media"));
        _worker = worker;
        Port = AllocateLoopbackPort();
        _listener.Prefixes.Add(BaseUrl);
    }

    private static int AllocateLoopbackPort()
    {
        using var tcp = new TcpListener(IPAddress.Loopback, 0);
        tcp.Start();
        return ((IPEndPoint)tcp.LocalEndpoint).Port;
    }

    public void Start()
    {
        _listener.Start();
        _loopTask = Task.Run(AcceptLoopAsync);
    }

    private async Task AcceptLoopAsync()
    {
        while (!_cts.IsCancellationRequested)
        {
            HttpListenerContext ctx;
            try
            {
                ctx = await _listener.GetContextAsync().ConfigureAwait(false);
            }
            catch
            {
                break;
            }
            _ = Task.Run(() => HandleRequestAsync(ctx));
        }
    }

    private static void AddSecurityHeaders(HttpListenerResponse resp)
    {
        resp.Headers["Cache-Control"] = "no-store";
        resp.Headers["X-Content-Type-Options"] = "nosniff";
        resp.Headers["Content-Security-Policy"] = CspHeader;
    }

    private async Task HandleRequestAsync(HttpListenerContext ctx)
    {
        var req = ctx.Request;
        var resp = ctx.Response;
        try
        {
            AddSecurityHeaders(resp);
            var url = req.Url;
            if (url is null)
            {
                resp.StatusCode = 400;
                resp.Close();
                return;
            }

            var pathName = url.AbsolutePath;
            var method = req.HttpMethod.ToUpperInvariant();

            if (method == "GET" && StaticRoutes.TryGetValue(pathName, out var asset))
            {
                var filePath = Path.Combine(_webDir, asset.File);
                if (!File.Exists(filePath))
                {
                    resp.StatusCode = 404;
                    resp.Close();
                    return;
                }
                var bytes = await File.ReadAllBytesAsync(filePath).ConfigureAwait(false);
                resp.ContentType = asset.Mime;
                resp.ContentLength64 = bytes.Length;
                await resp.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
                resp.Close();
                return;
            }

            if (method == "GET" && pathName.StartsWith("/assets/fonts/", StringComparison.Ordinal))
            {
                var fontName = Path.GetFileName(Uri.UnescapeDataString(pathName));
                var fontPath = Path.Combine(_webDir, "fonts", fontName);
                if (!File.Exists(fontPath))
                {
                    resp.StatusCode = 404;
                    resp.Close();
                    return;
                }
                var ext = Path.GetExtension(fontPath);
                var bytes = await File.ReadAllBytesAsync(fontPath).ConfigureAwait(false);
                resp.ContentType = MediaMimes.GetValueOrDefault(ext, "application/octet-stream");
                resp.ContentLength64 = bytes.Length;
                await resp.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
                resp.Close();
                return;
            }

            if (method == "GET" && pathName.StartsWith("/media/", StringComparison.Ordinal))
            {
                var rel = Uri.UnescapeDataString(pathName["/media/".Length..]).Replace('/', Path.DirectorySeparatorChar);
                var full = Path.GetFullPath(Path.Combine(_mediaDir, rel));
                var prefix = _mediaDir.EndsWith(Path.DirectorySeparatorChar)
                    ? _mediaDir
                    : _mediaDir + Path.DirectorySeparatorChar;
                if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
                {
                    resp.StatusCode = 404;
                    resp.Close();
                    return;
                }
                var ext = Path.GetExtension(full);
                var bytes = await File.ReadAllBytesAsync(full).ConfigureAwait(false);
                resp.ContentType = MediaMimes.GetValueOrDefault(ext, "application/octet-stream");
                resp.ContentLength64 = bytes.Length;
                await resp.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
                resp.Close();
                return;
            }

            if (!pathName.StartsWith("/api/", StringComparison.Ordinal) ||
                (method != "GET" && method != "POST") ||
                !string.Equals(req.Headers["X-Pilot"], "1", StringComparison.Ordinal))
            {
                resp.StatusCode = 403;
                resp.Close();
                return;
            }

            string body = "";
            if (method == "POST")
            {
                using var sr = new StreamReader(req.InputStream, Encoding.UTF8);
                body = await sr.ReadToEndAsync().ConfigureAwait(false);
            }

            var result = await _worker.AskAsync(url.PathAndQuery, method, body).ConfigureAwait(false);
            var outBytes = Encoding.UTF8.GetBytes(result.Body);
            resp.StatusCode = result.Status;
            resp.ContentType = result.Mime;
            resp.ContentLength64 = outBytes.Length;
            await resp.OutputStream.WriteAsync(outBytes).ConfigureAwait(false);
            resp.Close();
        }
        catch (Exception ex)
        {
            _worker.Log("http error: " + ex.Message);
            try
            {
                resp.StatusCode = 503;
                resp.Close();
            }
            catch { }
        }
    }

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { }
        try { _listener.Close(); } catch { }
        if (_loopTask is not null)
        {
            try { await _loopTask.ConfigureAwait(false); } catch { }
        }
        _cts.Dispose();
    }
}
