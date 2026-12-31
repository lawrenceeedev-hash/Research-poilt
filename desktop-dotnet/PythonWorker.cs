using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace ResearchPilot;

public sealed record WorkerResponse(int Status, string Body, string Mime);

public sealed class PythonWorker : IAsyncDisposable
{
    private readonly string _projectRoot;
    private readonly string _dataDir;
    private Process? _proc;
    private StreamWriter? _stdin;
    private long _serial;
    private readonly ConcurrentDictionary<long, TaskCompletionSource<WorkerResponse>> _pending = new();
    private readonly TaskCompletionSource<bool> _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly SemaphoreSlim _writeLock = new(1, 1);
    private volatile bool _disposing;

    public PythonWorker(string projectRoot, string dataDir)
    {
        _projectRoot = projectRoot;
        _dataDir = dataDir;
    }

    public void Log(string line)
    {
        try
        {
            Directory.CreateDirectory(_dataDir);
            File.AppendAllText(
                Path.Combine(_dataDir, "desktop-dotnet.log"),
                $"{DateTime.UtcNow:O} {line}{Environment.NewLine}",
                Encoding.UTF8);
        }
        catch { }
    }

    private string ResolvePythonExe()
    {
        var envPy = Environment.GetEnvironmentVariable("RP_PYTHON");
        if (!string.IsNullOrWhiteSpace(envPy) && File.Exists(envPy)) return envPy;

        var venvPy = Path.Combine(_projectRoot, ".venv", "Scripts", "python.exe");
        if (File.Exists(venvPy)) return venvPy;

        return "python.exe";
    }

    public async Task StartAsync(CancellationToken ct = default)
    {
        var pyExe = ResolvePythonExe();
        var workerScript = Path.Combine(_projectRoot, "desktop_worker.py");
        if (!File.Exists(workerScript))
            throw new FileNotFoundException("未找到 desktop_worker.py", workerScript);

        var psi = new ProcessStartInfo
        {
            FileName = pyExe,
            WorkingDirectory = _projectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        psi.ArgumentList.Add("-B");
        psi.ArgumentList.Add("-u");
        psi.ArgumentList.Add(workerScript);
        psi.Environment["PYTHONUTF8"] = "1";
        psi.Environment["PYTHONIOENCODING"] = "utf-8";
        psi.Environment["RESEARCHPILOT_HOME"] = _dataDir;

        _proc = Process.Start(psi) ?? throw new InvalidOperationException("无法启动 Python 后端进程");
        _stdin = new StreamWriter(_proc.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };

        _ = Task.Run(() => ReadStdoutLoopAsync(_proc.StandardOutput), CancellationToken.None);
        _ = Task.Run(() => ReadStderrLoopAsync(_proc.StandardError), CancellationToken.None);
        _ = Task.Run(() => MonitorExitAsync(_proc), CancellationToken.None);

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(TimeSpan.FromSeconds(25));
        using var reg = timeoutCts.Token.Register(() =>
            _ready.TrySetException(new TimeoutException("Python 后端启动超时，请检查 .venv 环境与依赖")));
        await _ready.Task.ConfigureAwait(false);
    }

    private async Task ReadStdoutLoopAsync(StreamReader reader)
    {
        try
        {
            while (await reader.ReadLineAsync().ConfigureAwait(false) is { } line)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    using var doc = JsonDocument.Parse(line);
                    var root = doc.RootElement;
                    if (root.TryGetProperty("ready", out var rdy) && rdy.ValueKind == JsonValueKind.True)
                    {
                        _ready.TrySetResult(true);
                        continue;
                    }
                    if (root.TryGetProperty("id", out var idEl) && idEl.TryGetInt64(out var id))
                    {
                        if (_pending.TryRemove(id, out var tcs))
                        {
                            var status = root.TryGetProperty("status", out var s) ? s.GetInt32() : 500;
                            var body = root.TryGetProperty("body", out var b) ? (b.GetString() ?? "") : "";
                            var mime = root.TryGetProperty("mime", out var m) ? (m.GetString() ?? "application/json") : "application/json";
                            tcs.TrySetResult(new WorkerResponse(status, body, mime));
                        }
                    }
                }
                catch (Exception ex)
                {
                    Log("stdout parse error: " + ex.Message);
                }
            }
        }
        catch (Exception ex)
        {
            Log("stdout loop error: " + ex.Message);
        }
    }

    private async Task ReadStderrLoopAsync(StreamReader reader)
    {
        try
        {
            while (await reader.ReadLineAsync().ConfigureAwait(false) is { } line)
            {
                if (!string.IsNullOrWhiteSpace(line)) Log("[py] " + line);
            }
        }
        catch { }
    }

    private async Task MonitorExitAsync(Process proc)
    {
        try
        {
            await proc.WaitForExitAsync().ConfigureAwait(false);
            var err = new InvalidOperationException($"Python 后端意外退出 (code {proc.ExitCode})");
            _ready.TrySetException(err);
            foreach (var kv in _pending)
            {
                if (_pending.TryRemove(kv.Key, out var tcs))
                    tcs.TrySetException(err);
            }
            if (!_disposing) Log(err.Message);
        }
        catch { }
    }

    public async Task<WorkerResponse> AskAsync(string path, string method = "GET", string body = "")
    {
        if (_disposing || _proc is null || _proc.HasExited || _stdin is null)
            throw new InvalidOperationException("本地后端服务不可用");

        var id = Interlocked.Increment(ref _serial);
        var tcs = new TaskCompletionSource<WorkerResponse>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;

        var payload = JsonSerializer.Serialize(new { path, method, body, id });
        try
        {
            await _writeLock.WaitAsync().ConfigureAwait(false);
            try
            {
                await _stdin.WriteLineAsync(payload).ConfigureAwait(false);
            }
            finally
            {
                _writeLock.Release();
            }
        }
        catch
        {
            _pending.TryRemove(id, out _);
            throw;
        }

        return await tcs.Task.ConfigureAwait(false);
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposing) return;
        _disposing = true;
        try
        {
            if (_stdin is not null)
            {
                await _stdin.DisposeAsync().ConfigureAwait(false);
            }
        }
        catch { }
        try
        {
            if (_proc is not null && !_proc.HasExited)
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
                try
                {
                    await _proc.WaitForExitAsync(cts.Token).ConfigureAwait(false);
                }
                catch
                {
                    try { _proc.Kill(entireProcessTree: true); } catch { }
                }
            }
        }
        catch { }
        _proc?.Dispose();
        _writeLock.Dispose();
    }
}
