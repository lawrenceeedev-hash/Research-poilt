const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  protocol,
  session,
  shell,
  Menu,
  nativeTheme,
  Tray,
} = require("electron");
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const path = require("node:path");
const fs = require("node:fs");
const root = path.resolve(__dirname, "..");
const home = "pilot://app/";
const icon = path.join(__dirname, "pilot.ico");
const testing = process.env.RP_TEST === "1" && process.env.RESEARCHPILOT_HOME;
if (testing) app.setPath("userData", testing);
app.setName("ResearchPilot");
app.setAppUserModelId("ResearchPilot.Desktop");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "pilot",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);
let win,
  tray,
  child,
  quitting = false,
  stopping = false,
  serial = 0;
const pending = new Map();
const log = (line) => {
  try {
    fs.appendFileSync(
      path.join(app.getPath("userData"), "desktop.log"),
      new Date().toISOString() + " " + line + "\n",
    );
  } catch {}
};
function show() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function worker() {
  return new Promise((resolve, reject) => {
    const python = app.isPackaged
      ? path.join(process.resourcesPath, "python", "python.exe")
      : process.env.RP_PYTHON || "python";
    child = spawn(python, ["-B", "-u", path.join(root, "desktop_worker.py")], {
      cwd: root,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });
    const timeout = setTimeout(() => reject(Error("后台启动超时")), 45000);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", log);
    child.on("error", reject);
    child.stdin.on("error", (e) => log(e.message));
    child.on("close", (code) => {
      clearTimeout(timeout);
      for (const [, entry] of pending) entry.reject(Error("后台已退出"));
      pending.clear();
      child = null;
      if (!quitting) {
        const reason =
          "本地研究服务意外退出（" +
          code +
          "）。日志位置：" +
          app.getPath("userData");
        if (win) {
          dialog.showErrorBox("ResearchPilot", reason);
          app.quit();
        } else reject(Error(reason));
      }
    });
    readline
      .createInterface({ input: child.stdout, crlfDelay: Infinity })
      .on("line", (line) => {
        let data;
        try {
          data = JSON.parse(line);
        } catch {
          log("Unexpected worker output");
          return;
        }
        if (data.ready) {
          clearTimeout(timeout);
          resolve();
          return;
        }
        const entry = pending.get(data.id);
        if (entry) {
          pending.delete(data.id);
          entry.resolve(data);
        }
      });
  });
}
function ask(path, method = "GET", body = "") {
  return new Promise((resolve, reject) => {
    if (!child || quitting) return reject(Error("服务不可用"));
    const id = ++serial;
    pending.set(id, { resolve, reject });
    child.stdin.write(
      JSON.stringify({ path, method, body, id }) + "\n",
      (err) => {
        if (err) {
          pending.delete(id);
          reject(err);
        }
      },
    );
  });
}
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/assets/app.js", ["app.js", "application/javascript"]],
  ["/assets/style.css", ["style.css", "text/css"]],
  ["/assets/katex.min.css", ["katex.min.css", "text/css"]],
  ["/assets/pdf.worker.min.mjs", ["pdf.worker.min.mjs", "application/javascript"]],
]);
const mediaMimes = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};
function mediaBaseDir() {
  return path.resolve(
    process.env.RESEARCHPILOT_HOME ||
      path.join(process.env.LOCALAPPDATA || app.getPath("home"), "ResearchPilot"),
    "media",
  );
}
async function handle(req) {
  const u = new URL(req.url);
  if (u.host !== "app") return new Response(null, { status: 403 });
  const headers = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self' 'unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
  };
  if (assets.has(u.pathname) && req.method === "GET") {
    const [file, mime] = assets.get(u.pathname);
    return new Response(
      await fs.promises.readFile(path.join(root, "web", file)),
      { headers: { ...headers, "Content-Type": mime } },
    );
  }
  if (u.pathname.startsWith("/assets/fonts/") && req.method === "GET") {
    const name = path.basename(decodeURIComponent(u.pathname));
    const fontPath = path.join(root, "web", "fonts", name);
    if (fs.existsSync(fontPath)) {
      const ext = path.extname(fontPath).toLowerCase();
      return new Response(await fs.promises.readFile(fontPath), {
        headers: {
          ...headers,
          "Content-Type": mediaMimes[ext] || "application/octet-stream",
        },
      });
    }
    return new Response(null, { status: 404 });
  }
  if (u.pathname.startsWith("/media/") && req.method === "GET") {
    const base = mediaBaseDir();
    const rel = decodeURIComponent(u.pathname.slice("/media/".length));
    const full = path.resolve(base, rel);
    if (!full.startsWith(base + path.sep) || !fs.existsSync(full)) {
      return new Response(null, { status: 404 });
    }
    const ext = path.extname(full).toLowerCase();
    return new Response(await fs.promises.readFile(full), {
      headers: {
        ...headers,
        "Content-Type": mediaMimes[ext] || "application/octet-stream",
      },
    });
  }
  if (
    !u.pathname.startsWith("/api/") ||
    !["GET", "POST"].includes(req.method) ||
    req.headers.get("x-pilot") !== "1"
  )
    return new Response(null, { status: 403 });
  try {
    const result = await ask(
      u.pathname + u.search,
      req.method,
      req.method === "POST" ? await req.text() : "",
    );
    return new Response(result.body, {
      status: result.status,
      headers: { ...headers, "Content-Type": result.mime },
    });
  } catch (e) {
    return new Response(null, { status: 503 });
  }
}
function nativeAction(channel, fn) {
  ipcMain.handle(channel, (evt, ...args) => {
    if (
      evt.sender !== win.webContents ||
      evt.senderFrame !== win.webContents.mainFrame ||
      evt.senderFrame.url !== home
    )
      throw Error("Invalid caller");
    return fn(...args);
  });
}
async function main() {
  const themeFile = path.join(app.getPath("userData"), "appearance.txt");
  let theme = "light";
  try {
    if (fs.readFileSync(themeFile, "utf8").trim() === "dark") theme = "dark";
  } catch (e) {
    if (e.code !== "ENOENT") log(e.message);
  }
  const background = () =>
    nativeTheme.shouldUseDarkColors ? "#101317" : "#f7f7f5";
  nativeTheme.themeSource = theme;
  nativeAction("appearance", (choice) => {
    if (choice !== "dark" && choice !== "light") throw Error("Unknown theme");
    nativeTheme.themeSource = choice;
    win.setBackgroundColor(background());
    try {
      fs.writeFileSync(themeFile, choice, "utf8");
      return true;
    } catch (e) {
      log(e.message);
      return false;
    }
  });
  await worker();
  session.defaultSession.setPermissionRequestHandler((_web, _perm, done) =>
    done(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);
  protocol.handle("pilot", handle);
  nativeAction("choose-source", async (kind) => {
    if (!["folder", "document"].includes(kind)) return;
    const file = kind === "document";
    const r = await dialog.showOpenDialog(win, {
      title: file ? "选择研究文档" : "选择本地文件夹",
      properties: [file ? "openFile" : "openDirectory"],
      filters: file
        ? [{ name: "PDF 与 Markdown", extensions: ["pdf", "md", "markdown"] }]
        : [],
    });
    if (!r.canceled) return r.filePaths[0];
  });
  nativeAction("export-project", async (id, ext, name) => {
    if (!Number.isSafeInteger(id) || id < 1 || !["json", "md"].includes(ext))
      return;
    const r = await dialog.showSaveDialog(win, {
      title: "导出项目资料",
      defaultPath: String(name).replace(/[\\/:*?"<>|]/g, "_") + "." + ext,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (r.canceled) return false;
    const data = await ask("/api/project/" + id + "?export=" + ext);
    if (data.status !== 200) throw Error("导出项目失败");
    await fs.promises.writeFile(r.filePath, data.body, "utf8");
    return true;
  });

  const campusSession = session.fromPartition("persist:campus-auth");
  const campusDomainsFile = path.join(
    app.getPath("userData"),
    "campus-domains.json",
  );
  const campusSettingsFile = path.join(
    app.getPath("userData"),
    "campus-settings.json",
  );

  const readCampusSettings = () => {
    try {
      const obj = JSON.parse(fs.readFileSync(campusSettingsFile, "utf8"));
      return { directProxy: obj && typeof obj.directProxy === "boolean" ? obj.directProxy : true };
    } catch {
      return { directProxy: true };
    }
  };
  const applyCampusProxy = async (directProxy) => {
    try {
      await campusSession.setProxy(
        directProxy ? { mode: "direct" } : { mode: "system" },
      );
    } catch (e) {
      log("campus setProxy error: " + e.message);
    }
  };
  await applyCampusProxy(readCampusSettings().directProxy);

  const attachBrowserMenu = (browserWin) => {
    browserWin.webContents.on("context-menu", () => {
      if (browserWin.isDestroyed()) return;
      const wc = browserWin.webContents;
      Menu.buildFromTemplate([
        { label: "后退", enabled: wc.canGoBack(), click: () => wc.goBack() },
        { label: "前进", enabled: wc.canGoForward(), click: () => wc.goForward() },
        { label: "刷新页面", click: () => wc.reload() },
        { type: "separator" },
        {
          label: "复制当前网址",
          click: () => clipboard.writeText(wc.getURL() || ""),
        },
      ]).popup({ window: browserWin });
    });
  };

  const KNOWN_PUBLISHER_HOSTS = [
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

  const readSavedDomains = () => {
    try {
      const list = JSON.parse(fs.readFileSync(campusDomainsFile, "utf8"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const rememberDomain = (rawUrl) => {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
      if (!host || host === "doi.org" || host === "dx.doi.org") return;
      const set = new Set(readSavedDomains());
      set.add(host);
      fs.writeFileSync(
        campusDomainsFile,
        JSON.stringify([...set], null, 2),
        "utf8",
      );
    } catch {}
  };
  const listAuthedDomains = async () => {
    const set = new Set(readSavedDomains());
    try {
      const cookies = await campusSession.cookies.get({});
      for (const c of cookies) {
        const d = String(c.domain || "").toLowerCase().replace(/^\./, "");
        if (!d) continue;
        for (const pub of KNOWN_PUBLISHER_HOSTS) {
          if (pub === d || pub.endsWith("." + d) || d.endsWith("." + pub)) {
            set.add(pub);
          }
        }
      }
    } catch {}
    return [...set];
  };

  const cleanUA = () =>
    (win?.webContents.getUserAgent() || "")
      .replace(/\s*Electron\/[^\s]+/gi, "")
      .replace(/\s*ResearchPilot\/[^\s]+/gi, "");

  nativeAction("get-campus-domains", async () => listAuthedDomains());
  nativeAction("get-campus-settings", async () => ({
    ...readCampusSettings(),
    domains: await listAuthedDomains(),
  }));
  nativeAction("set-campus-proxy-mode", async (directProxy) => {
    const next = { directProxy: Boolean(directProxy) };
    fs.writeFileSync(campusSettingsFile, JSON.stringify(next, null, 2), "utf8");
    await applyCampusProxy(next.directProxy);
    return next;
  });

  nativeAction("campus-open-portal", async (url, label) => {
    if (!/^https?:\/\//i.test(String(url || ""))) {
      throw Error("请填写有效的出版商入口网址");
    }
    const targetUrl = String(url).trim();
    return new Promise((resolve) => {
      let lastUrl = targetUrl;
      const baseTitle = `高校认证 · ${String(label || url).slice(0, 32)}`;
      const portalWin = new BrowserWindow({
        parent: win,
        title: `${baseTitle} — ${targetUrl.slice(0, 100)}`,
        width: 1160,
        height: 800,
        minWidth: 820,
        minHeight: 560,
        icon,
        autoHideMenuBar: true,
        webPreferences: {
          session: campusSession,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      const ua = cleanUA();
      if (ua) portalWin.webContents.setUserAgent(ua);
      attachBrowserMenu(portalWin);
      const syncTitle = (u) => {
        if (!portalWin.isDestroyed() && /^https?:\/\//i.test(u || "")) {
          lastUrl = u;
          portalWin.setTitle(`${baseTitle} — ${u.slice(0, 110)}`);
        }
      };
      portalWin.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
        if (/^https?:\/\//i.test(nextUrl)) {
          portalWin.loadURL(nextUrl).catch(() => {});
        }
        return { action: "deny" };
      });
      portalWin.webContents.on("did-navigate", (_e, u) => syncTitle(u));
      portalWin.webContents.on("did-navigate-in-page", (_e, u) => syncTitle(u));
      portalWin.webContents.on("did-finish-load", () => {
        syncTitle(portalWin.webContents.getURL());
      });
      portalWin.on("closed", async () => {
        rememberDomain(url);
        rememberDomain(targetUrl);
        rememberDomain(lastUrl);
        resolve(await listAuthedDomains());
      });
      portalWin.loadURL(targetUrl).catch((err) => {
        log("campus portal error: " + err.message);
      });
    });
  });

  nativeAction("clear-campus-session", async () => {
    await campusSession.clearStorageData();
    await campusSession.clearCache();
    try {
      fs.unlinkSync(campusDomainsFile);
    } catch {}
    return true;
  });

  nativeAction("campus-open-external", async (rawUrl) => {
    if (!/^https?:\/\//i.test(String(rawUrl || ""))) {
      throw Error("无效的链接地址");
    }
    const targetUrl = String(rawUrl).trim();
    await shell.openExternal(targetUrl);
    return { ok: true, url: targetUrl };
  });

  let activeDownloadWatchCancel = null;
  nativeAction("campus-cancel-watch", async () => {
    if (activeDownloadWatchCancel) {
      activeDownloadWatchCancel();
      activeDownloadWatchCancel = null;
    }
    return true;
  });

  nativeAction(
    "campus-open-external-and-watch",
    async (editionId, rawUrl, opts = {}) => {
      if (!Number.isSafeInteger(editionId) || editionId < 1) {
        throw Error("无效的论文版本 ID");
      }
      if (!/^https?:\/\//i.test(String(rawUrl || ""))) {
        throw Error("该论文缺少可打开的原文链接");
      }
      if (activeDownloadWatchCancel) {
        activeDownloadWatchCancel();
        activeDownloadWatchCancel = null;
      }

      const targetUrl = String(rawUrl).trim();
      const downloadsDir = app.getPath("downloads");
      const startedAt = Date.now();
      const timeoutMs = Math.min(
        Math.max(30000, Number(opts.timeoutMs) || 180000),
        300000,
      );

      // Snapshot existing PDFs so we only import newly downloaded files
      const baseline = new Map();
      try {
        for (const name of await fs.promises.readdir(downloadsDir)) {
          if (!/\.pdf$/i.test(name)) continue;
          try {
            const st = await fs.promises.stat(path.join(downloadsDir, name));
            baseline.set(name, st.mtimeMs);
          } catch {}
        }
      } catch {}

      await shell.openExternal(targetUrl);

      return new Promise((resolve) => {
        let done = false;
        const sizeTrack = new Map();
        const cleanup = () => {
          clearInterval(poll);
          clearTimeout(timer);
          if (activeDownloadWatchCancel === cancel) {
            activeDownloadWatchCancel = null;
          }
        };
        const finish = (payload) => {
          if (done) return;
          done = true;
          cleanup();
          resolve(payload);
        };
        const cancel = () => finish({ ok: false, canceled: true });
        activeDownloadWatchCancel = cancel;

        const timer = setTimeout(() => {
          finish({ ok: false, timeout: true, url: targetUrl });
        }, timeoutMs);

        const poll = setInterval(async () => {
          if (done) return;
          try {
            const entries = await fs.promises.readdir(downloadsDir);
            const candidates = [];
            for (const name of entries) {
              if (!/\.pdf$/i.test(name)) continue;
              const full = path.join(downloadsDir, name);
              try {
                const st = await fs.promises.stat(full);
                if (!st.isFile() || st.size < 4096) continue;
                const prevMtime = baseline.get(name);
                const isNew =
                  prevMtime === undefined
                    ? st.mtimeMs >= startedAt - 2500
                    : st.mtimeMs > prevMtime + 500;
                if (isNew) {
                  candidates.push({ name, full, size: st.size, mtime: st.mtimeMs });
                }
              } catch {}
            }
            candidates.sort((a, b) => b.mtime - a.mtime);
            for (const c of candidates) {
              const prevSize = sizeTrack.get(c.full);
              sizeTrack.set(c.full, c.size);
              if (prevSize !== c.size) continue; // wait one tick for write completion
              let fd;
              try {
                fd = await fs.promises.open(c.full, "r");
                const head = Buffer.alloc(5);
                await fd.read(head, 0, 5, 0);
                await fd.close();
                fd = null;
                if (head.toString("ascii") !== "%PDF-") continue;
              } catch {
                if (fd) await fd.close().catch(() => {});
                continue;
              }
              const res = await ask(
                "/api/reader/pdf",
                "POST",
                JSON.stringify({ edition_id: editionId, local_path: c.full }),
              );
              if (res.status === 200) {
                rememberDomain(rawUrl);
                show();
                finish({
                  ok: true,
                  fileName: c.name,
                  info: JSON.parse(res.body),
                  domains: await listAuthedDomains(),
                });
                return;
              }
              let detail = "PDF 自动导入失败";
              try {
                detail = JSON.parse(res.body).detail || detail;
              } catch {}
              finish({ ok: false, error: detail });
              return;
            }
          } catch {}
        }, 1200);
      });
    },
  );

  nativeAction("campus-fetch-pdf", async (editionId, url, title, opts = {}) => {
    if (!Number.isSafeInteger(editionId) || editionId < 1) {
      throw Error("无效的论文版本 ID");
    }
    if (!/^https?:\/\//i.test(String(url || ""))) {
      throw Error("该论文缺少可打开的原文链接");
    }

    const silent = !!opts.silent;
    const startUrl = String(url).trim();
    const silentTimeoutMs = Math.min(
      Math.max(5000, Number(opts.timeoutMs) || 14000),
      35000,
    );
    const tmpDir = path.join(mediaBaseDir(), "tmp");
    await fs.promises.mkdir(tmpDir, { recursive: true });

    return new Promise((resolve) => {
      let settled = false;
      let triggeredPdfUrl = "";
      let autoAttempted = new Set();
      let silentTimer = null;
      let lastPublisherUrl = startUrl;

      const finish = (payload) => {
        if (settled) return;
        settled = true;
        if (silentTimer) clearTimeout(silentTimer);
        try {
          campusSession.removeListener("will-download", onDownload);
          campusSession.webRequest.onHeadersReceived(null);
        } catch {}
        if (authWin && !authWin.isDestroyed()) {
          authWin.close();
        }
        resolve(payload);
      };

      const baseFetchTitle = `高校认证下载 · ${String(title || "").slice(0, 40)}`;
      const authWin = new BrowserWindow({
        parent: silent ? undefined : win,
        show: !silent,
        title: `${baseFetchTitle}（登录并打开/点击 PDF 后自动归档）`,
        width: 1180,
        height: 820,
        minWidth: 820,
        minHeight: 560,
        icon,
        autoHideMenuBar: true,
        webPreferences: {
          session: campusSession,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });

      const ua = cleanUA();
      if (ua) authWin.webContents.setUserAgent(ua);
      if (!silent) attachBrowserMenu(authWin);

      if (silent) {
        silentTimer = setTimeout(() => {
          finish({ ok: false, needsAuth: true });
        }, silentTimeoutMs);
      }

      authWin.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
        if (/^https?:\/\//i.test(nextUrl)) {
          authWin.loadURL(nextUrl).catch(() => {});
        }
        return { action: "deny" };
      });
      authWin.webContents.on("did-navigate", (_e, navUrl) => {
        if (!silent && !authWin.isDestroyed() && /^https?:\/\//i.test(navUrl)) {
          authWin.setTitle(`${baseFetchTitle} — ${navUrl.slice(0, 100)}`);
        }
      });

      const onDownload = (_evt, item) => {
        const tmpFile = path.join(
          tmpDir,
          `campus_${editionId}_${Date.now()}.pdf`,
        );
        item.setSavePath(tmpFile);
        item.once("done", async (_e, state) => {
          if (state !== "completed") {
            fs.promises.unlink(tmpFile).catch(() => {});
            return;
          }
          try {
            const fd = await fs.promises.open(tmpFile, "r");
            const head = Buffer.alloc(5);
            await fd.read(head, 0, 5, 0);
            const stat = await fd.stat();
            await fd.close();
            if (head.toString("ascii") !== "%PDF-" || stat.size < 4096) {
              await fs.promises.unlink(tmpFile).catch(() => {});
              return;
            }
            const res = await ask(
              "/api/reader/pdf",
              "POST",
              JSON.stringify({ edition_id: editionId, local_path: tmpFile }),
            );
            await fs.promises.unlink(tmpFile).catch(() => {});
            if (res.status === 200) {
              rememberDomain(lastPublisherUrl);
              rememberDomain(item.getURL());
              finish({
                ok: true,
                silent,
                info: JSON.parse(res.body),
                domains: await listAuthedDomains(),
              });
            } else {
              let detail = "PDF 导入失败";
              try {
                detail = JSON.parse(res.body).detail || detail;
              } catch {}
              finish({ ok: false, error: detail });
            }
          } catch (err) {
            await fs.promises.unlink(tmpFile).catch(() => {});
            finish({ ok: false, error: String(err.message || err) });
          }
        });
      };

      campusSession.on("will-download", onDownload);

      // Capture inline PDF viewers (IEEE stamp.jsp iframe / ScienceDirect / SEG / Springer PDF stream)
      campusSession.webRequest.onHeadersReceived(
        { urls: ["http://*/*", "https://*/*"] },
        (details, callback) => {
          try {
            const hdrs = details.responseHeaders || {};
            const ctKey = Object.keys(hdrs).find(
              (k) => k.toLowerCase() === "content-type",
            );
            const ctVal = ctKey ? String(hdrs[ctKey][0] || "").toLowerCase() : "";
            const isPdf =
              ctVal.includes("application/pdf") &&
              details.statusCode >= 200 &&
              details.statusCode < 300;
            if (
              isPdf &&
              !settled &&
              details.url !== triggeredPdfUrl &&
              ["mainFrame", "subFrame"].includes(details.resourceType)
            ) {
              triggeredPdfUrl = details.url;
              lastPublisherUrl = details.url;
              setTimeout(() => {
                if (!settled && authWin && !authWin.isDestroyed()) {
                  authWin.webContents.downloadURL(details.url);
                }
              }, 120);
            }
          } catch {}
          callback({ responseHeaders: details.responseHeaders });
        },
      );

      // Auto-resolve PDF link on publisher article pages once authenticated (especially in silent mode or after redirect).
      authWin.webContents.on("did-finish-load", async () => {
        if (settled || !authWin || authWin.isDestroyed()) return;
        const curUrl = authWin.webContents.getURL();
        if (!/^https?:\/\//i.test(curUrl)) return;
        lastPublisherUrl = curUrl;

        // 1. IEEE Xplore document page -> jump directly to stamp.jsp PDF viewer
        const ieeeDirect = curUrl.match(
          /^https?:\/\/ieeexplore\.ieee\.org\/(?:abstract\/)?document\/(\d+)/i,
        );
        if (ieeeDirect) {
          const stampUrl = `https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=${ieeeDirect[1]}`;
          if (!autoAttempted.has(stampUrl)) {
            autoAttempted.add(stampUrl);
            authWin.loadURL(stampUrl).catch(() => {});
          }
          return;
        }

        // 2. General publisher article pages: inspect standard citation_pdf_url meta or PDF download anchors
        if (autoAttempted.has(curUrl)) return;
        autoAttempted.add(curUrl);
        try {
          const pdfCandidate = await authWin.webContents.executeJavaScript(`(() => {
            const meta = document.querySelector('meta[name="citation_pdf_url"]');
            if (meta && meta.content && /^https?:\\/\\//i.test(meta.content)) return meta.content;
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
              if (el && el.href && /^https?:\\/\\//i.test(el.href)) return el.href;
            }
            return "";
          })()`);
          if (
            pdfCandidate &&
            pdfCandidate !== curUrl &&
            !autoAttempted.has(pdfCandidate) &&
            !settled
          ) {
            autoAttempted.add(pdfCandidate);
            if (/\.pdf(\?|$)/i.test(pdfCandidate) || /\/content\/pdf\/|\/doi\/pdf\//i.test(pdfCandidate)) {
              authWin.webContents.downloadURL(pdfCandidate);
            } else if (silent) {
              authWin.loadURL(pdfCandidate).catch(() => {});
            }
          }
        } catch {}
      });

      authWin.on("closed", () => {
        finish({ ok: false, canceled: true });
      });

      authWin.loadURL(startUrl).catch((err) => {
        log("campus loadURL error: " + err.message);
        if (silent) finish({ ok: false, needsAuth: true });
      });
    });
  });
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    title: "ResearchPilot",
    width: 1390,
    height: 920,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: background(),
    show: false,
    icon,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url))
      shell.openExternal(url).catch((e) => log(e.message));
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("context-menu", (_e, { isEditable, selectionText }) => {
    if (isEditable || selectionText)
      Menu.buildFromTemplate(
        (isEditable
          ? ["undo", "redo", "cut", "copy", "paste", "selectAll"]
          : ["copy"]
        ).map((role) => ({ role })),
      ).popup({ window: win });
  });
  win.once("ready-to-show", show);
  win.on("closed", () => {
    win = null;
    app.quit();
  });
  tray = new Tray(icon);
  tray.setToolTip("ResearchPilot · 个人科研工作台");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "显示工作台", click: show },
      { label: "隐藏到托盘，继续同步", click: () => win.hide() },
      { type: "separator" },
      { label: "退出 ResearchPilot", click: () => app.quit() },
    ]),
  );
  tray.on("click", show);
  await win.loadURL(home);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", show);
  app.on("before-quit", (e) => {
    quitting = true;
    if (!child) return;
    e.preventDefault();
    if (stopping) return;
    stopping = true;
    tray?.destroy();
    const current = child;
    const timer = setTimeout(() => current.kill(), 5000);
    current.once("close", () => {
      clearTimeout(timer);
      app.quit();
    });
    current.stdin.end();
  });
  app
    .whenReady()
    .then(main)
    .catch((err) => {
      log(err.stack);
      dialog.showErrorBox("ResearchPilot 启动失败", String(err.message));
      app.quit();
    });
}
