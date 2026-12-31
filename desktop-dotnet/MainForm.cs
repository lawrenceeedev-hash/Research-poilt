using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ResearchPilot;

public sealed class MainForm : Form
{
    private readonly string _projectRoot;
    private readonly string _dataDir;
    private readonly PythonWorker _worker;
    private readonly LocalHttpServer _server;
    private readonly CampusManager _campus;
    private readonly WebView2 _webView;
    private readonly NotifyIcon _tray;
    private readonly string _themeFile;
    private string _theme = "light";
    private bool _exiting;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    private const string DesktopBridgeScript = """
    (() => {
      if (window.desktop) return;
      let seq = 0;
      const pending = new Map();
      window.__rpResolve = (id, ok, payload) => {
        const slot = pending.get(id);
        if (!slot) return;
        pending.delete(id);
        if (ok) slot.resolve(payload);
        else slot.reject(new Error(String(payload || "操作失败")));
      };
      const invoke = (op, args) => new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        window.chrome.webview.postMessage({ id, op, args: args || [] });
      });
      window.desktop = {
        setTheme: (choice) => invoke("appearance", [choice]),
        chooseSource: (kind) => invoke("choose-source", [kind]),
        exportProject: (id, ext, name) => invoke("export-project", [id, ext, name]),
        campusFetchPdf: (editionId, url, title, opts) =>
          invoke("campus-fetch-pdf", [editionId, url, title, opts || {}]),
        campusOpenPortal: (url, label) => invoke("campus-open-portal", [url, label]),
        campusOpenExternal: (url) => invoke("campus-open-external", [url]),
        campusOpenExternalAndWatch: (editionId, url, opts) =>
          invoke("campus-open-external-and-watch", [editionId, url, opts || {}]),
        campusCancelWatch: () => invoke("campus-cancel-watch", []),
        getCampusDomains: () => invoke("get-campus-domains", []),
        getCampusSettings: () => invoke("get-campus-settings", []),
        setCampusProxyMode: (directProxy) => invoke("set-campus-proxy-mode", [Boolean(directProxy)]),
        clearCampusSession: () => invoke("clear-campus-session", []),
        getFilePath: () => "",
        getDroppedFilePath: (file) => new Promise((resolve) => {
          try {
            if (!file || !window.chrome?.webview?.postMessageWithAdditionalObjects) {
              resolve("");
              return;
            }
            const id = ++seq;
            pending.set(id, {
              resolve: (p) => resolve(String(p || "")),
              reject: () => resolve(""),
            });
            window.chrome.webview.postMessageWithAdditionalObjects(
              { id, op: "__drop_path", args: [] },
              [file]
            );
          } catch {
            resolve("");
          }
        }),
      };
    })();
    """;

    public MainForm(string projectRoot, string dataDir, PythonWorker worker, LocalHttpServer server)
    {
        _projectRoot = projectRoot;
        _dataDir = dataDir;
        _worker = worker;
        _server = server;
        _themeFile = Path.Combine(dataDir, "appearance.txt");
        try
        {
            if (File.Exists(_themeFile) && File.ReadAllText(_themeFile, Encoding.UTF8).Trim() == "dark")
                _theme = "dark";
        }
        catch { }

        Icon? appIcon = null;
        var icoPath = Path.Combine(projectRoot, "desktop", "pilot.ico");
        if (File.Exists(icoPath))
        {
            try { appIcon = new Icon(icoPath); } catch { }
        }
        _campus = new CampusManager(dataDir, worker, appIcon);

        Text = "ResearchPilot";
        var wa = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1920, 1080);
        var dpiScale = DeviceDpi / 96.0;
        var targetW = (int)Math.Round(1440 * dpiScale);
        var targetH = (int)Math.Round(940 * dpiScale);
        Width = Math.Min(targetW, (int)Math.Round(wa.Width * 0.94));
        Height = Math.Min(targetH, (int)Math.Round(wa.Height * 0.94));
        MinimumSize = new Size(
            Math.Min((int)Math.Round(980 * dpiScale), wa.Width),
            Math.Min((int)Math.Round(640 * dpiScale), wa.Height));
        StartPosition = FormStartPosition.CenterScreen;
        if (wa.Width < (int)Math.Round(1320 * dpiScale))
        {
            WindowState = FormWindowState.Maximized;
        }
        if (appIcon is not null) Icon = appIcon;

        _webView = new WebView2 { Dock = DockStyle.Fill };
        Controls.Add(_webView);

        ApplyThemeVisuals(_theme);

        var trayMenu = new ContextMenuStrip();
        trayMenu.Items.Add("显示工作台", null, (_, _) => BringToFrontSafe());
        trayMenu.Items.Add("隐藏到托盘，继续同步", null, (_, _) => Hide());
        trayMenu.Items.Add(new ToolStripSeparator());
        trayMenu.Items.Add("退出 ResearchPilot", null, (_, _) => ExitApplication());

        _tray = new NotifyIcon
        {
            Icon = appIcon ?? SystemIcons.Application,
            Text = "ResearchPilot · 个人科研工作台",
            ContextMenuStrip = trayMenu,
            Visible = true,
        };
        _tray.Click += (_, e) =>
        {
            if (e is MouseEventArgs me && me.Button == MouseButtons.Left)
                BringToFrontSafe();
        };

        Load += async (_, _) => await InitializeWebViewAsync();
        FormClosing += (_, e) =>
        {
            if (!_exiting)
            {
                _exiting = true;
                _campus.CancelWatch();
                _tray.Visible = false;
                _tray.Dispose();
            }
        };
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyDwmTitleBar(_theme == "dark");
    }

    private void ApplyDwmTitleBar(bool dark)
    {
        try
        {
            if (!IsHandleCreated) return;
            int val = dark ? 1 : 0;
            DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref val, sizeof(int));
        }
        catch { }
    }

    private void ApplyThemeVisuals(string choice)
    {
        _theme = choice == "dark" ? "dark" : "light";
        var bg = _theme == "dark" ? Color.FromArgb(16, 19, 23) : Color.FromArgb(247, 247, 245);
        BackColor = bg;
        _webView.DefaultBackgroundColor = bg;
        ApplyDwmTitleBar(_theme == "dark");
        if (_webView.CoreWebView2?.Profile is { } profile)
        {
            profile.PreferredColorScheme = _theme == "dark"
                ? CoreWebView2PreferredColorScheme.Dark
                : CoreWebView2PreferredColorScheme.Light;
        }
    }

    public void BringToFrontSafe()
    {
        if (InvokeRequired)
        {
            BeginInvoke(BringToFrontSafe);
            return;
        }
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    private void ExitApplication()
    {
        _exiting = true;
        _campus.CancelWatch();
        _tray.Visible = false;
        _tray.Dispose();
        Close();
        Application.Exit();
    }

    private async Task InitializeWebViewAsync()
    {
        try
        {
            var userDataDir = Path.Combine(_dataDir, "webview2-main");
            Directory.CreateDirectory(userDataDir);
            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            await _webView.EnsureCoreWebView2Async(env);

            var core = _webView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("RP_DEVTOOLS") == "1";

            ApplyThemeVisuals(_theme);

            await core.AddScriptToExecuteOnDocumentCreatedAsync(DesktopBridgeScript);

            core.NavigationStarting += (_, e) =>
            {
                if (!e.Uri.StartsWith(_server.BaseUrl, StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                }
            };

            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri) &&
                    (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
                {
                    try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
                    catch (Exception ex) { _worker.Log("openExternal error: " + ex.Message); }
                }
            };

            core.PermissionRequested += (_, e) =>
            {
                e.State = CoreWebView2PermissionState.Deny;
            };

            core.WebMessageReceived += (_, e) =>
            {
                _ = HandleWebMessageAsync(e);
            };

            core.Navigate(_server.BaseUrl);
        }
        catch (Exception ex)
        {
            _worker.Log("WebView2 init failed: " + ex);
            MessageBox.Show(
                "WebView2 初始化失败：" + ex.Message,
                "ResearchPilot 启动失败",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            ExitApplication();
        }
    }

    private async Task ReplyToJsAsync(long id, bool ok, object? payload)
    {
        if (IsDisposed || _webView.CoreWebView2 is null) return;
        var json = JsonSerializer.Serialize(payload);
        var script = $"window.__rpResolve && window.__rpResolve({id}, {(ok ? "true" : "false")}, {json});";
        if (InvokeRequired)
        {
            BeginInvoke(() => _ = _webView.CoreWebView2.ExecuteScriptAsync(script));
        }
        else
        {
            await _webView.CoreWebView2.ExecuteScriptAsync(script);
        }
    }

    private async Task HandleWebMessageAsync(CoreWebView2WebMessageReceivedEventArgs e)
    {
        long id = 0;
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            id = root.GetProperty("id").GetInt64();
            var op = root.GetProperty("op").GetString() ?? "";
            var args = root.TryGetProperty("args", out var a) && a.ValueKind == JsonValueKind.Array
                ? a.EnumerateArray().ToArray()
                : [];

            object? result = op switch
            {
                "__drop_path" => HandleDroppedFilePath(e),
                "appearance" => HandleAppearance(args),
                "choose-source" => HandleChooseSource(args),
                "export-project" => await HandleExportProjectAsync(args),
                "get-campus-domains" => _campus.ReadSavedDomains(),
                "get-campus-settings" => new
                {
                    directProxy = _campus.GetDirectProxy(),
                    domains = _campus.ReadSavedDomains(),
                },
                "set-campus-proxy-mode" => new
                {
                    directProxy = _campus.SetDirectProxy(args.Length > 0 && args[0].ValueKind == JsonValueKind.True),
                },
                "clear-campus-session" => await _campus.ClearSessionAsync(),
                "campus-open-portal" => await _campus.OpenPortalAsync(
                    this,
                    args.Length > 0 ? (args[0].GetString() ?? "") : "",
                    args.Length > 1 ? (args[1].GetString() ?? "") : ""),
                "campus-open-external" => CampusManager.OpenExternal(
                    args.Length > 0 ? (args[0].GetString() ?? "") : ""),
                "campus-cancel-watch" => HandleCancelWatch(),
                "campus-open-external-and-watch" => await HandleOpenExternalAndWatchAsync(args),
                "campus-fetch-pdf" => await HandleFetchPdfAsync(args),
                _ => throw new InvalidOperationException($"未知桌面指令：{op}"),
            };

            await ReplyToJsAsync(id, true, result);
        }
        catch (Exception ex)
        {
            _worker.Log("bridge error: " + ex.Message);
            if (id > 0) await ReplyToJsAsync(id, false, ex.Message);
        }
    }

    private static string HandleDroppedFilePath(CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var objs = e.AdditionalObjects;
            if (objs is not null && objs.Count > 0 && objs[0] is CoreWebView2File fileObj)
            {
                return fileObj.Path ?? "";
            }
        }
        catch { }
        return "";
    }

    private bool HandleAppearance(JsonElement[] args)
    {
        var choice = args.Length > 0 ? (args[0].GetString() ?? "") : "";
        if (choice is not ("dark" or "light")) throw new ArgumentException("Unknown theme");
        ApplyThemeVisuals(choice);
        try
        {
            Directory.CreateDirectory(_dataDir);
            File.WriteAllText(_themeFile, choice, Encoding.UTF8);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private string? HandleChooseSource(JsonElement[] args)
    {
        var kind = args.Length > 0 ? (args[0].GetString() ?? "") : "";
        if (kind == "document")
        {
            using var dlg = new OpenFileDialog
            {
                Title = "选择研究文档",
                Filter = "PDF 与 Markdown (*.pdf;*.md;*.markdown)|*.pdf;*.md;*.markdown|所有文件 (*.*)|*.*",
                CheckFileExists = true,
            };
            return dlg.ShowDialog(this) == DialogResult.OK ? dlg.FileName : null;
        }
        if (kind == "folder")
        {
            using var dlg = new FolderBrowserDialog
            {
                Description = "选择本地文件夹",
                UseDescriptionForTitle = true,
            };
            return dlg.ShowDialog(this) == DialogResult.OK ? dlg.SelectedPath : null;
        }
        return null;
    }

    private async Task<bool> HandleExportProjectAsync(JsonElement[] args)
    {
        if (args.Length < 3) return false;
        var pid = args[0].GetInt32();
        var ext = args[1].GetString() ?? "md";
        var name = args[2].GetString() ?? "export";
        if (pid < 1 || ext is not ("json" or "md")) return false;

        var safeName = string.Join("_", name.Split(Path.GetInvalidFileNameChars()));
        using var dlg = new SaveFileDialog
        {
            Title = "导出项目资料",
            FileName = $"{safeName}.{ext}",
            Filter = $"{ext.ToUpperInvariant()} (*.{ext})|*.{ext}",
        };
        if (dlg.ShowDialog(this) != DialogResult.OK) return false;

        var res = await _worker.AskAsync($"/api/project/{pid}?export={ext}", "GET", "");
        if (res.Status != 200) throw new InvalidOperationException("导出项目失败");
        await File.WriteAllTextAsync(dlg.FileName, res.Body, Encoding.UTF8);
        return true;
    }

    private bool HandleCancelWatch()
    {
        _campus.CancelWatch();
        return true;
    }

    private Task<object> HandleOpenExternalAndWatchAsync(JsonElement[] args)
    {
        var eid = args.Length > 0 ? args[0].GetInt32() : 0;
        var url = args.Length > 1 ? (args[1].GetString() ?? "") : "";
        int timeoutMs = 180000;
        if (args.Length > 2 && args[2].ValueKind == JsonValueKind.Object &&
            args[2].TryGetProperty("timeoutMs", out var t) && t.TryGetInt32(out var ms))
        {
            timeoutMs = ms;
        }
        return _campus.OpenExternalAndWatchAsync(eid, url, timeoutMs, BringToFrontSafe);
    }

    private Task<object> HandleFetchPdfAsync(JsonElement[] args)
    {
        var eid = args.Length > 0 ? args[0].GetInt32() : 0;
        var url = args.Length > 1 ? (args[1].GetString() ?? "") : "";
        var title = args.Length > 2 ? (args[2].GetString() ?? "") : "";
        bool silent = false;
        int timeoutMs = 14000;
        if (args.Length > 3 && args[3].ValueKind == JsonValueKind.Object)
        {
            if (args[3].TryGetProperty("silent", out var s) && s.ValueKind == JsonValueKind.True)
                silent = true;
            if (args[3].TryGetProperty("timeoutMs", out var t) && t.TryGetInt32(out var ms))
                timeoutMs = ms;
        }
        return _campus.FetchPdfAsync(this, eid, url, title, silent, timeoutMs);
    }
}
