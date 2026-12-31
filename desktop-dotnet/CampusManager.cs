using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ResearchPilot;

public sealed class CampusManager
{
    private readonly string _dataDir;
    private readonly string _mediaDir;
    private readonly PythonWorker _worker;
    private readonly Icon? _appIcon;

    private readonly string _domainsFile;
    private readonly string _settingsFile;

    private CoreWebView2Environment? _directEnv;
    private CoreWebView2Environment? _systemEnv;
    private CancellationTokenSource? _watchCts;
    private readonly object _watchLock = new();

    private static readonly string[] KnownPublisherHosts =
    [
        "ieeexplore.ieee.org",
        "sciencedirect.com",
        "link.springer.com",
        "nature.com",
        "library.seg.org",
        "onlinelibrary.wiley.com",
        "dl.acm.org",
        "academic.oup.com",
        "pubs.geoscienceworld.org",
        "agupubs.onlinelibrary.wiley.com",
        "tandfonline.com",
        "cambridge.org",
        "mdpi.com",
        "arxiv.org",
    ];

    public CampusManager(string dataDir, PythonWorker worker, Icon? appIcon)
    {
        _dataDir = dataDir;
        _mediaDir = Path.Combine(dataDir, "media");
        _worker = worker;
        _appIcon = appIcon;
        _domainsFile = Path.Combine(dataDir, "campus-domains.json");
        _settingsFile = Path.Combine(dataDir, "campus-settings.json");
    }

    public bool GetDirectProxy()
    {
        try
        {
            if (!File.Exists(_settingsFile)) return true;
            using var doc = JsonDocument.Parse(File.ReadAllText(_settingsFile, Encoding.UTF8));
            if (doc.RootElement.TryGetProperty("directProxy", out var prop) &&
                (prop.ValueKind == JsonValueKind.True || prop.ValueKind == JsonValueKind.False))
            {
                return prop.GetBoolean();
            }
        }
        catch { }
        return true;
    }

    public bool SetDirectProxy(bool directProxy)
    {
        Directory.CreateDirectory(_dataDir);
        File.WriteAllText(
            _settingsFile,
            JsonSerializer.Serialize(new { directProxy }),
            Encoding.UTF8);
        return directProxy;
    }

    public List<string> ReadSavedDomains()
    {
        try
        {
            if (!File.Exists(_domainsFile)) return [];
            var list = JsonSerializer.Deserialize<List<string>>(File.ReadAllText(_domainsFile, Encoding.UTF8));
            return list ?? [];
        }
        catch
        {
            return [];
        }
    }

    public void RememberDomain(string rawUrl)
    {
        try
        {
            if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri)) return;
            var host = uri.Host.ToLowerInvariant();
            if (host.StartsWith("www.", StringComparison.Ordinal)) host = host[4..];
            if (string.IsNullOrEmpty(host) || host is "doi.org" or "dx.doi.org") return;
            var set = new HashSet<string>(ReadSavedDomains(), StringComparer.OrdinalIgnoreCase) { host };
            Directory.CreateDirectory(_dataDir);
            File.WriteAllText(
                _domainsFile,
                JsonSerializer.Serialize(set.ToList(), new JsonSerializerOptions { WriteIndented = true }),
                Encoding.UTF8);
        }
        catch { }
    }

    private async Task<CoreWebView2Environment> GetCampusEnvAsync()
    {
        var direct = GetDirectProxy();
        if (direct)
        {
            if (_directEnv is null)
            {
                var folder = Path.Combine(_dataDir, "webview2-campus-direct");
                Directory.CreateDirectory(folder);
                var opts = new CoreWebView2EnvironmentOptions("--no-proxy-server");
                _directEnv = await CoreWebView2Environment.CreateAsync(null, folder, opts);
            }
            return _directEnv;
        }
        else
        {
            if (_systemEnv is null)
            {
                var folder = Path.Combine(_dataDir, "webview2-campus-system");
                Directory.CreateDirectory(folder);
                _systemEnv = await CoreWebView2Environment.CreateAsync(null, folder);
            }
            return _systemEnv;
        }
    }

    public Task<bool> ClearSessionAsync()
    {
        try { if (File.Exists(_domainsFile)) File.Delete(_domainsFile); } catch { }
        foreach (var sub in new[] { "webview2-campus-direct", "webview2-campus-system" })
        {
            try
            {
                var dir = Path.Combine(_dataDir, sub);
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
            }
            catch { }
        }
        _directEnv = null;
        _systemEnv = null;
        return Task.FromResult(true);
    }

    public static object OpenExternal(string rawUrl)
    {
        if (!Uri.TryCreate(rawUrl?.Trim(), UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("无效的链接地址");
        }
        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        return new { ok = true, url = uri.AbsoluteUri };
    }

    public void CancelWatch()
    {
        lock (_watchLock)
        {
            if (_watchCts is not null)
            {
                try { _watchCts.Cancel(); } catch { }
                _watchCts.Dispose();
                _watchCts = null;
            }
        }
    }

    private static readonly Guid FolderIdDownloads = new("374DE290-123F-4565-9164-39C4925E467B");

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHGetKnownFolderPath(
        [MarshalAs(UnmanagedType.LPStruct)] Guid rfid,
        uint dwFlags,
        IntPtr hToken,
        out IntPtr ppszPath);

    private static string GetDownloadsDirectory()
    {
        IntPtr ptr = IntPtr.Zero;
        try
        {
            if (SHGetKnownFolderPath(FolderIdDownloads, 0, IntPtr.Zero, out ptr) == 0 && ptr != IntPtr.Zero)
            {
                var path = Marshal.PtrToStringUni(ptr);
                if (!string.IsNullOrWhiteSpace(path) && Directory.Exists(path)) return path;
            }
        }
        catch { }
        finally
        {
            if (ptr != IntPtr.Zero) Marshal.FreeCoTaskMem(ptr);
        }
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
    }

    private static bool IsValidPdfFile(string filePath)
    {
        try
        {
            var fi = new FileInfo(filePath);
            if (!fi.Exists || fi.Length < 4096) return false;
            using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            Span<byte> head = stackalloc byte[5];
            return fs.Read(head) == 5 &&
                   head[0] == '%' && head[1] == 'P' && head[2] == 'D' && head[3] == 'F' && head[4] == '-';
        }
        catch
        {
            return false;
        }
    }

    public async Task<object> OpenExternalAndWatchAsync(
        int editionId,
        string rawUrl,
        int timeoutMs,
        Action bringMainToFront)
    {
        if (editionId < 1) throw new ArgumentException("无效的论文版本 ID");
        if (!Uri.TryCreate(rawUrl?.Trim(), UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("该论文缺少可打开的原文链接");
        }

        CancelWatch();
        var cts = new CancellationTokenSource();
        lock (_watchLock) { _watchCts = cts; }

        var downloadsDir = GetDownloadsDirectory();
        var startedUtc = DateTime.UtcNow;
        var clampedTimeout = Math.Clamp(timeoutMs <= 0 ? 180000 : timeoutMs, 30000, 300000);
        cts.CancelAfter(clampedTimeout);

        var baseline = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
        try
        {
            foreach (var f in Directory.EnumerateFiles(downloadsDir, "*.pdf"))
            {
                try { baseline[f] = File.GetLastWriteTimeUtc(f); } catch { }
            }
        }
        catch { }

        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });

        var sizeTrack = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
        var timedOut = false;

        try
        {
            while (!cts.IsCancellationRequested)
            {
                await Task.Delay(1200, cts.Token).ConfigureAwait(false);
                List<(string FullPath, string Name, long Size, DateTime Mtime)> candidates = [];
                try
                {
                    foreach (var full in Directory.EnumerateFiles(downloadsDir, "*.pdf"))
                    {
                        try
                        {
                            var fi = new FileInfo(full);
                            if (!fi.Exists || fi.Length < 4096) continue;
                            var mtime = fi.LastWriteTimeUtc;
                            var isNew = baseline.TryGetValue(full, out var prevMtime)
                                ? mtime > prevMtime.AddMilliseconds(500)
                                : mtime >= startedUtc.AddSeconds(-2.5);
                            if (isNew)
                            {
                                candidates.Add((full, fi.Name, fi.Length, mtime));
                            }
                        }
                        catch { }
                    }
                }
                catch { }

                candidates.Sort((a, b) => b.Mtime.CompareTo(a.Mtime));
                foreach (var c in candidates)
                {
                    if (!sizeTrack.TryGetValue(c.FullPath, out var prevSize) || prevSize != c.Size)
                    {
                        sizeTrack[c.FullPath] = c.Size;
                        continue;
                    }
                    if (!IsValidPdfFile(c.FullPath)) continue;

                    var res = await _worker.AskAsync(
                        "/api/reader/pdf",
                        "POST",
                        JsonSerializer.Serialize(new { edition_id = editionId, local_path = c.FullPath })
                    ).ConfigureAwait(false);

                    if (res.Status == 200)
                    {
                        RememberDomain(uri.AbsoluteUri);
                        bringMainToFront();
                        using var doc = JsonDocument.Parse(res.Body);
                        return new
                        {
                            ok = true,
                            fileName = c.Name,
                            info = doc.RootElement.Clone(),
                            domains = ReadSavedDomains(),
                        };
                    }

                    var detail = "PDF 自动导入失败";
                    try
                    {
                        using var errDoc = JsonDocument.Parse(res.Body);
                        if (errDoc.RootElement.TryGetProperty("detail", out var d))
                            detail = d.GetString() ?? detail;
                    }
                    catch { }
                    return new { ok = false, error = detail };
                }
            }
        }
        catch (OperationCanceledException)
        {
            timedOut = (DateTime.UtcNow - startedUtc).TotalMilliseconds >= clampedTimeout - 1000;
        }
        finally
        {
            lock (_watchLock)
            {
                if (_watchCts == cts) _watchCts = null;
            }
            cts.Dispose();
        }

        if (timedOut) return new { ok = false, timeout = true, url = uri.AbsoluteUri };
        return new { ok = false, canceled = true };
    }

    public async Task<List<string>> OpenPortalAsync(Form owner, string url, string label)
    {
        if (!Uri.TryCreate(url?.Trim(), UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("请填写有效的出版商入口网址");
        }

        var env = await GetCampusEnvAsync();
        var tcs = new TaskCompletionSource<List<string>>(TaskCreationOptions.RunContinuationsAsynchronously);
        var lastUrl = uri.AbsoluteUri;
        var baseTitle = $"高校认证 · {(string.IsNullOrWhiteSpace(label) ? uri.Host : label)}";

        var portal = new Form
        {
            Text = $"{baseTitle} — {uri.AbsoluteUri}",
            Width = 1160,
            Height = 800,
            StartPosition = FormStartPosition.CenterParent,
            Icon = _appIcon,
        };
        var wv = new WebView2 { Dock = DockStyle.Fill };
        portal.Controls.Add(wv);

        portal.FormClosed += (_, _) =>
        {
            RememberDomain(uri.AbsoluteUri);
            RememberDomain(lastUrl);
            try { wv.Dispose(); } catch { }
            tcs.TrySetResult(ReadSavedDomains());
        };

        portal.Show(owner);
        try
        {
            await wv.EnsureCoreWebView2Async(env);
            wv.CoreWebView2.NewWindowRequested += (_, e) =>
            {
                if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var next) &&
                    (next.Scheme == Uri.UriSchemeHttp || next.Scheme == Uri.UriSchemeHttps))
                {
                    e.Handled = true;
                    wv.CoreWebView2.Navigate(next.AbsoluteUri);
                }
            };
            wv.CoreWebView2.SourceChanged += (_, _) =>
            {
                var cur = wv.CoreWebView2.Source;
                if (!string.IsNullOrWhiteSpace(cur))
                {
                    lastUrl = cur;
                    portal.Text = $"{baseTitle} — {(cur.Length > 110 ? cur[..110] : cur)}";
                }
            };
            wv.CoreWebView2.Navigate(uri.AbsoluteUri);
        }
        catch (Exception ex)
        {
            _worker.Log("portal init error: " + ex.Message);
            portal.Close();
        }

        return await tcs.Task;
    }

    public async Task<object> FetchPdfAsync(
        Form owner,
        int editionId,
        string url,
        string title,
        bool silent,
        int timeoutMs)
    {
        if (editionId < 1) throw new ArgumentException("无效的论文版本 ID");
        if (!Uri.TryCreate(url?.Trim(), UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException("该论文缺少可打开的原文链接");
        }

        var tmpDir = Path.Combine(_mediaDir, "tmp");
        Directory.CreateDirectory(tmpDir);
        var env = await GetCampusEnvAsync();
        var clampedSilentMs = Math.Clamp(timeoutMs <= 0 ? 14000 : timeoutMs, 5000, 35000);

        var tcs = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        var settled = 0;
        var lastUrl = uri.AbsoluteUri;
        var autoAttempted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        var authForm = new Form
        {
            Text = $"高校认证下载 · {(title.Length > 40 ? title[..40] : title)}",
            Width = 1180,
            Height = 820,
            Icon = _appIcon,
            ShowInTaskbar = !silent,
            StartPosition = silent ? FormStartPosition.Manual : FormStartPosition.CenterParent,
        };
        if (silent)
        {
            authForm.Location = new Point(-24000, -24000);
            authForm.Opacity = 0;
        }
        var wv = new WebView2 { Dock = DockStyle.Fill };
        authForm.Controls.Add(wv);

        System.Windows.Forms.Timer? silentTimer = null;

        void Finish(object payload)
        {
            if (Interlocked.Exchange(ref settled, 1) != 0) return;
            void CloseUi()
            {
                try { silentTimer?.Stop(); silentTimer?.Dispose(); } catch { }
                try { if (!authForm.IsDisposed) authForm.Close(); } catch { }
                tcs.TrySetResult(payload);
            }
            if (authForm.IsHandleCreated && authForm.InvokeRequired)
                authForm.BeginInvoke(CloseUi);
            else
                CloseUi();
        }

        async Task UploadPdfFileAsync(string tmpPath, string sourceUrl)
        {
            try
            {
                if (!IsValidPdfFile(tmpPath))
                {
                    try { File.Delete(tmpPath); } catch { }
                    return;
                }
                var res = await _worker.AskAsync(
                    "/api/reader/pdf",
                    "POST",
                    JsonSerializer.Serialize(new { edition_id = editionId, local_path = tmpPath })
                ).ConfigureAwait(false);
                try { File.Delete(tmpPath); } catch { }

                if (res.Status == 200)
                {
                    RememberDomain(lastUrl);
                    RememberDomain(sourceUrl);
                    using var doc = JsonDocument.Parse(res.Body);
                    Finish(new
                    {
                        ok = true,
                        silent,
                        info = doc.RootElement.Clone(),
                        domains = ReadSavedDomains(),
                    });
                }
                else
                {
                    var detail = "PDF 导入失败";
                    try
                    {
                        using var errDoc = JsonDocument.Parse(res.Body);
                        if (errDoc.RootElement.TryGetProperty("detail", out var d))
                            detail = d.GetString() ?? detail;
                    }
                    catch { }
                    Finish(new { ok = false, error = detail });
                }
            }
            catch (Exception ex)
            {
                try { File.Delete(tmpPath); } catch { }
                Finish(new { ok = false, error = ex.Message });
            }
        }

        authForm.FormClosed += (_, _) =>
        {
            try { silentTimer?.Stop(); silentTimer?.Dispose(); } catch { }
            try { wv.Dispose(); } catch { }
            Finish(new { ok = false, canceled = true });
        };

        if (silent)
        {
            silentTimer = new System.Windows.Forms.Timer { Interval = clampedSilentMs };
            silentTimer.Tick += (_, _) => Finish(new { ok = false, needsAuth = true });
            silentTimer.Start();
            authForm.Show();
        }
        else
        {
            authForm.Show(owner);
        }

        try
        {
            await wv.EnsureCoreWebView2Async(env);
            var core = wv.CoreWebView2;

            core.NewWindowRequested += (_, e) =>
            {
                if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var next) &&
                    (next.Scheme == Uri.UriSchemeHttp || next.Scheme == Uri.UriSchemeHttps))
                {
                    e.Handled = true;
                    core.Navigate(next.AbsoluteUri);
                }
            };

            core.SourceChanged += (_, _) =>
            {
                var cur = core.Source;
                if (!string.IsNullOrWhiteSpace(cur))
                {
                    lastUrl = cur;
                    if (!silent && !authForm.IsDisposed)
                        authForm.Text = $"高校认证下载 — {(cur.Length > 100 ? cur[..100] : cur)}";
                }
            };

            core.DownloadStarting += (_, e) =>
            {
                if (Volatile.Read(ref settled) != 0) return;
                var tmpFile = Path.Combine(tmpDir, $"campus_{editionId}_{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}.pdf");
                e.ResultFilePath = tmpFile;
                e.Handled = true;
                var op = e.DownloadOperation;
                op.StateChanged += (_, _) =>
                {
                    if (op.State == CoreWebView2DownloadState.Completed)
                    {
                        _ = Task.Run(() => UploadPdfFileAsync(tmpFile, op.Uri));
                    }
                    else if (op.State == CoreWebView2DownloadState.Interrupted)
                    {
                        try { File.Delete(tmpFile); } catch { }
                    }
                };
            };

            core.WebResourceResponseReceived += async (_, e) =>
            {
                if (Volatile.Read(ref settled) != 0) return;
                try
                {
                    var resp = e.Response;
                    if (resp is null || resp.StatusCode < 200 || resp.StatusCode >= 300) return;
                    var ct = resp.Headers.Contains("Content-Type")
                        ? resp.Headers.GetHeader("Content-Type").ToLowerInvariant()
                        : "";
                    if (!ct.Contains("application/pdf", StringComparison.Ordinal)) return;

                    using var stream = await resp.GetContentAsync();
                    if (stream is null) return;
                    var tmpFile = Path.Combine(tmpDir, $"campus_stream_{editionId}_{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}.pdf");
                    using (var fs = new FileStream(tmpFile, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        await stream.CopyToAsync(fs);
                    }
                    _ = Task.Run(() => UploadPdfFileAsync(tmpFile, e.Request.Uri));
                }
                catch { }
            };

            core.NavigationCompleted += async (_, e) =>
            {
                if (Volatile.Read(ref settled) != 0 || !e.IsSuccess) return;
                var curUrl = core.Source ?? "";
                if (!curUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                    !curUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                    return;
                lastUrl = curUrl;

                var ieee = Regex.Match(curUrl, @"^https?://ieeexplore\.ieee\.org/(?:abstract/)?document/(\d+)", RegexOptions.IgnoreCase);
                if (ieee.Success)
                {
                    var stampUrl = $"https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber={ieee.Groups[1].Value}";
                    if (autoAttempted.Add(stampUrl))
                    {
                        core.Navigate(stampUrl);
                    }
                    return;
                }

                if (!autoAttempted.Add(curUrl)) return;
                try
                {
                    var jsResult = await core.ExecuteScriptAsync("""
                    (() => {
                      const meta = document.querySelector('meta[name="citation_pdf_url"]');
                      if (meta && meta.content && /^https?:\/\//i.test(meta.content)) return meta.content;
                      const selectors = [
                        'a[href*="/stamp/stamp.jsp"]',
                        'a[href*="/content/pdf/"]',
                        'a[href*="/doi/pdf/"]',
                        'a[href*="/doi/epdf/"]',
                        'a[href*="/pdfft"]',
                        'a[data-track-action*="pdf" i]',
                        'a.pdf-download',
                        'a[href$=".pdf"]'
                      ];
                      for (const sel of selectors) {
                        const el = document.querySelector(sel);
                        if (el && el.href && /^https?:\/\//i.test(el.href)) return el.href;
                      }
                      return "";
                    })()
                    """);
                    var candidate = JsonSerializer.Deserialize<string>(jsResult) ?? "";
                    if (!string.IsNullOrWhiteSpace(candidate) &&
                        !string.Equals(candidate, curUrl, StringComparison.OrdinalIgnoreCase) &&
                        autoAttempted.Add(candidate) &&
                        Volatile.Read(ref settled) == 0)
                    {
                        if (silent || Regex.IsMatch(candidate, @"\.pdf(\?|$)|/content/pdf/|/doi/pdf/", RegexOptions.IgnoreCase))
                        {
                            core.Navigate(candidate);
                        }
                    }
                }
                catch { }
            };

            core.Navigate(uri.AbsoluteUri);
        }
        catch (Exception ex)
        {
            _worker.Log("campus fetch init error: " + ex.Message);
            Finish(new { ok = false, needsAuth = silent, error = ex.Message });
        }

        return await tcs.Task;
    }
}
