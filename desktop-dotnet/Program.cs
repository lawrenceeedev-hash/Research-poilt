using System.IO.Pipes;

namespace ResearchPilot;

internal static class Program
{
    private const string MutexName = "Local\\ResearchPilot_DotNet_SingleInstance_v1";
    private const string PipeName = "ResearchPilot_DotNet_Wakeup_v1";

    private static string ResolveProjectRoot()
    {
        var candidates = new List<string>
        {
            Environment.GetEnvironmentVariable("RP_ROOT") ?? "",
            Environment.CurrentDirectory,
            AppContext.BaseDirectory,
        };
        foreach (var start in candidates.Where(c => !string.IsNullOrWhiteSpace(c)))
        {
            var dir = new DirectoryInfo(start);
            for (int depth = 0; depth < 6 && dir is not null; depth++, dir = dir.Parent)
            {
                if (File.Exists(Path.Combine(dir.FullName, "desktop_worker.py")) &&
                    File.Exists(Path.Combine(dir.FullName, "web", "index.html")))
                {
                    return dir.FullName;
                }
            }
        }
        throw new DirectoryNotFoundException("未找到 ResearchPilot 工程目录（需包含 desktop_worker.py 与 web/index.html）");
    }

    private static string ResolveDataDir()
    {
        var envHome = Environment.GetEnvironmentVariable("RESEARCHPILOT_HOME");
        if (!string.IsNullOrWhiteSpace(envHome)) return Path.GetFullPath(envHome);
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "ResearchPilot");
    }

    private static void SignalRunningInstance()
    {
        try
        {
            using var client = new NamedPipeClientStream(".", PipeName, PipeDirection.Out);
            client.Connect(800);
            client.WriteByte(1);
        }
        catch { }
    }

    private static void StartWakeupListener(MainForm form, CancellationToken ct)
    {
        _ = Task.Run(async () =>
        {
            while (!ct.IsCancellationRequested)
            {
                try
                {
                    using var server = new NamedPipeServerStream(PipeName, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                    await server.WaitForConnectionAsync(ct).ConfigureAwait(false);
                    _ = server.ReadByte();
                    form.BringToFrontSafe();
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch
                {
                    await Task.Delay(300, ct).ConfigureAwait(false);
                }
            }
        }, ct);
    }

    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();

        var isTest = Environment.GetEnvironmentVariable("RP_TEST") == "1";
        bool createdNew = true;
        using var mutex = isTest ? null : new Mutex(true, MutexName, out createdNew);
        if (!isTest && mutex is not null && !createdNew)
        {
            SignalRunningInstance();
            return;
        }

        string projectRoot;
        string dataDir;
        try
        {
            projectRoot = ResolveProjectRoot();
            dataDir = ResolveDataDir();
            Directory.CreateDirectory(dataDir);
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "ResearchPilot 启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        var worker = new PythonWorker(projectRoot, dataDir);
        LocalHttpServer? http = null;
        using var wakeupCts = new CancellationTokenSource();

        try
        {
            worker.StartAsync().GetAwaiter().GetResult();
            http = new LocalHttpServer(projectRoot, dataDir, worker);
            http.Start();

            using var form = new MainForm(projectRoot, dataDir, worker, http);
            if (!isTest) StartWakeupListener(form, wakeupCts.Token);
            Application.Run(form);
        }
        catch (Exception ex)
        {
            worker.Log("fatal: " + ex);
            MessageBox.Show(
                "启动失败：" + ex.Message,
                "ResearchPilot",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
        finally
        {
            wakeupCts.Cancel();
            if (http is not null) http.DisposeAsync().AsTask().GetAwaiter().GetResult();
            worker.DisposeAsync().AsTask().GetAwaiter().GetResult();
        }
    }
}
