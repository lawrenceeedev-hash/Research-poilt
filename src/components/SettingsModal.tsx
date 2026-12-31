import React, { useState, useEffect, useRef } from "react";
import {
  Sparkles,
  Check,
  RefreshCw,
  GraduationCap,
  CalendarClock,
  ExternalLink,
  Play,
  Download,
  Square,
} from "lucide-react";
import { api } from "../api";
import { BootstrapData, DomainPreset } from "../types";
import { fmtTime } from "../utils";
import { Modal } from "./Modal";

const GO_URL = "https://opencode.ai/zen/go/v1/chat/completions";
const OFFICIAL_URL = "https://opencode.ai/inference/openai/v1/chat/completions";
const DEFAULT_MODEL = "deepseek-v4.1-flash";

export function SettingsModal({
  boot,
  ai,
  close,
  onRefresh,
  tell,
}: {
  boot: BootstrapData;
  ai: any;
  close: () => void;
  onRefresh: () => Promise<void>;
  tell: (msg: string) => void;
}) {
  const [tab, setTab] = useState<
    "model" | "downloads" | "daily" | "agents" | "preset"
  >("model");
  const [busy, setBusy] = useState(false);

  const cfg = ai?.settings || {};
  const [aiForm, setAiForm] = useState<any>({
    endpoint: GO_URL,
    model: DEFAULT_MODEL,
    auth: "go",
    daily: 200,
    threshold: 80,
    enabled: 1,
    ...cfg,
  });
  useEffect(() => {
    if (ai?.settings?.endpoint) {
      setAiForm((prev: any) => ({ ...prev, ...ai.settings }));
    }
  }, [ai?.settings?.revision]);

  const [autoForm, setAutoForm] = useState<any>(
    boot.automation || {
      daily_enabled: 1,
      daily_hour: 8,
      sync_trackers: 1,
      auto_download_oa: 1,
      auto_summarize: 1,
      proxy_prefix: "",
      last_daily_run: "",
      stats: {
        total_papers: 0,
        reviewed_papers: 0,
        unreviewed_papers: 0,
        cached_pdfs: 0,
      },
    },
  );
  useEffect(() => {
    if (boot.automation) setAutoForm(boot.automation);
  }, [boot.automation?.updated, boot.automation?.last_daily_run]);

  const [agentForm, setAgentForm] = useState<any>(
    boot.agent_config || {
      default_backend: "http",
      codex_cmd: "codex.cmd",
      codex_model: "",
      agy_cmd: "agy",
      agy_model: "",
      model_presets: [],
      available: { http: true, codex: false, agy: false },
    },
  );
  useEffect(() => {
    if (boot.agent_config) setAgentForm(boot.agent_config);
  }, [boot.agent_config?.updated]);
  const [newPresetBackend, setNewPresetBackend] = useState("http");
  const [newPresetModel, setNewPresetModel] = useState("");
  const [newPresetLabel, setNewPresetLabel] = useState("");
  const [campusDomains, setCampusDomains] = useState<string[]>([]);
  const [directProxy, setDirectProxy] = useState(true);
  const [customPortalUrl, setCustomPortalUrl] = useState("");
  const [portalBusy, setPortalBusy] = useState("");
  const [batchPdfStatus, setBatchPdfStatus] = useState("");
  const [batchPdfRunning, setBatchPdfRunning] = useState(false);
  const batchAbortRef = useRef(false);

  useEffect(() => {
    window.desktop
      ?.getCampusSettings?.()
      .then((res) => {
        if (!res) return;
        setCampusDomains(res.domains || []);
        setDirectProxy(Boolean(res.directProxy));
      })
      .catch(() => {
        window.desktop
          ?.getCampusDomains?.()
          .then((list) => setCampusDomains(list || []))
          .catch(() => {});
      });
  }, []);

  const [prof, setProf] = useState({
    preset_key: boot.profile.preset_key,
    name: boot.profile.name,
    prompt_context: boot.profile.prompt_context,
    ingest_mode: boot.profile.ingest_mode,
    core_venues: boot.profile.core_venues.join(", "),
  });

  const saveAI = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api("ai", { ...aiForm, op: "configure" });
      setAiForm(res);
      tell("模型配置已保存");
      await onRefresh();
    } catch (err: any) {
      tell(err.message);
    } finally {
      setBusy(false);
    }
  };

  const testAI = async () => {
    setBusy(true);
    try {
      const modelName = await api("ai", { op: "test" });
      tell("连接测试成功 · " + modelName);
      await onRefresh();
    } catch (err: any) {
      tell(err.message);
    } finally {
      setBusy(false);
    }
  };

  const saveAutomation = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await api("automation", autoForm);
      setAutoForm(saved);
      tell("每日自动更新与下载策略已保存");
      await onRefresh();
    } catch (err: any) {
      tell(err.message);
    } finally {
      setBusy(false);
    }
  };

  const runDailyNow = async () => {
    setBusy(true);
    try {
      await api("daily-run", {});
      tell("已启动今日全量更新：同步全部主题 → 刷新动态 → 自动 AI 总结");
      await onRefresh();
    } catch (err: any) {
      tell(err.message);
    } finally {
      setBusy(false);
    }
  };

  const openPortal = async (url: string, label: string) => {
    setPortalBusy(label);
    try {
      const updated = await window.desktop.campusOpenPortal(url, label);
      setCampusDomains(updated || []);
      tell(`已更新「${label}」的高校认证会话`);
    } catch (err: any) {
      tell(err.message || "打开认证窗口失败");
    } finally {
      setPortalBusy("");
    }
  };

  const runEasyConnectBatchDownload = async () => {
    batchAbortRef.current = false;
    setBatchPdfRunning(true);
    setBatchPdfStatus("正在扫描尚未缓存 PDF 的论文…");
    let okCount = 0;
    let failCount = 0;
    let browserOnlyCount = 0;
    try {
      const res = await api<any>("papers?topic=0&limit=500");
      const missing = (res.items || []).filter(
        (w: any) => !w.versions?.[0]?.has_cached_pdf,
      );
      if (!missing.length) {
        setBatchPdfStatus("库内所有论文均已缓存本地 PDF。");
        return;
      }
      const isDirectSilentEligible = (v: any) => {
        const key = String(v?.edition_key || "").toLowerCase();
        const url = String(v?.url || "").toLowerCase();
        const venue = String(v?.venue || "").toLowerCase();
        if (key.startsWith("arxiv:") || v?.pdf) return "oa";
        if (
          url.includes("sciencedirect.com") ||
          url.includes("elsevier.com") ||
          url.includes("geoscienceworld.org") ||
          url.includes("seg.org") ||
          url.includes("wiley.com") ||
          key.startsWith("10.1016/") ||
          key.startsWith("10.1190/") ||
          key.startsWith("10.1111/") ||
          key.startsWith("10.1002/") ||
          venue.includes("geophysics")
        ) {
          return "browser";
        }
        if (
          url.includes("ieee.org") ||
          key.startsWith("10.1109/") ||
          url.includes("springer.com") ||
          key.startsWith("10.1007/") ||
          url.includes("nature.com") ||
          key.startsWith("10.1038/") ||
          url.includes("acm.org") ||
          key.startsWith("10.1145/") ||
          url.includes("mdpi.com") ||
          key.startsWith("10.3390/") ||
          url.includes("tandfonline.com") ||
          url.includes("cambridge.org") ||
          url.includes("oup.com") ||
          venue.includes("ieee")
        ) {
          return "campus_silent";
        }
        return "oa_try";
      };

      const targets = missing.map((w: any) => ({
        w,
        v: w.versions[0],
        mode: isDirectSilentEligible(w.versions[0]),
      }));
      const silentQueue = targets.filter((t: any) => t.mode !== "browser");
      browserOnlyCount = targets.length - silentQueue.length;

      for (let i = 0; i < silentQueue.length; i++) {
        if (batchAbortRef.current) break;
        const { w, v, mode } = silentQueue[i];
        setBatchPdfStatus(
          `EasyConnect 静默下载 (${i + 1}/${silentQueue.length}) · 成功 ${okCount} · ${String(w.title || "").slice(0, 32)}…`,
        );
        try {
          if (mode === "oa" || mode === "oa_try") {
            const oaRes = await api<any>("reader/pdf", {
              edition_id: v.id,
              force_download: true,
            });
            if (oaRes?.ready) {
              okCount++;
              continue;
            }
          }
        } catch {}

        if (mode === "campus_silent") {
          const targetUrl =
            v.pdf ||
            v.url ||
            (String(v.edition_key || "").startsWith("10.")
              ? `https://doi.org/${v.edition_key}`
              : "");
          if (targetUrl) {
            try {
              const r = await window.desktop.campusFetchPdf(
                v.id,
                targetUrl,
                w.title,
                { silent: true, timeoutMs: 12000 },
              );
              if (r?.ok) {
                okCount++;
                continue;
              }
            } catch {}
          }
        }
        failCount++;
      }

      const summary = `批量静默下载结束：成功 ${okCount} 篇${failCount ? `，未获取 ${failCount} 篇` : ""}${browserOnlyCount ? `；另有 ${browserOnlyCount} 篇属于 ScienceDirect / Geophysics / Wiley，可在阅读器中一键用 Edge 走 EasyConnect 捕获` : ""}。`;
      setBatchPdfStatus(summary);
      tell(summary);
      await onRefresh();
    } catch (e: any) {
      setBatchPdfStatus("批量下载出错：" + (e.message || String(e)));
    } finally {
      setBatchPdfRunning(false);
    }
  };

  const applyPreset = async (preset: DomainPreset, replaceFeeds: boolean) => {
    setBusy(true);
    try {
      const res = await api<any>("profile", {
        preset_key: preset.preset_key,
        apply_preset: true,
        replace_feeds: replaceFeeds,
        ingest_mode: prof.ingest_mode,
      });
      setProf({
        preset_key: res.profile.preset_key,
        name: res.profile.name,
        prompt_context: res.profile.prompt_context,
        ingest_mode: res.profile.ingest_mode,
        core_venues: res.profile.core_venues.join(", "),
      });
      tell(`已应用「${res.profile.name}」预设`);
      await onRefresh();
    } catch (err: any) {
      tell(err.message);
    } finally {
      setBusy(false);
    }
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("profile", prof);
      tell("阅读偏好与预设已保存");
      await onRefresh();
    } catch (err: any) {
      tell(err.message);
    } finally {
      setBusy(false);
    }
  };

  const toggleDirectProxy = async (next: boolean) => {
    setDirectProxy(next);
    try {
      await window.desktop.setCampusProxyMode(next);
      tell(
        next
          ? "已开启内置下载通道直连模式（绕过本机系统代理，优先走校园网 / EasyConnect）"
          : "内置下载通道已恢复跟随系统代理",
      );
    } catch (err: any) {
      tell(err.message || "切换网络模式失败");
    }
  };

  const isCliAuth = ["opencode_cli", "codex_cli", "agy_cli"].includes(
    aiForm.auth,
  );
  const avail = cfg.available || {};
  const stats = autoForm.stats || boot.automation?.stats || {};

  return (
    <Modal title="AI 模型 · 下载入口 · 每日自动化设置" wide close={close}>
      <div className="modal-tabs mb-3">
        <button
          type="button"
          className={tab === "model" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("model")}
        >
          AI 模型与配额
        </button>
        <button
          type="button"
          className={tab === "downloads" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("downloads")}
        >
          下载入口与高校认证
        </button>
        <button
          type="button"
          className={tab === "daily" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("daily")}
        >
          每日自动更新
        </button>
        <button
          type="button"
          className={tab === "agents" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("agents")}
        >
          问答 Agent
        </button>
        <button
          type="button"
          className={tab === "preset" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("preset")}
        >
          领域预设与日志
        </button>
      </div>

      {tab === "model" && (
        <form className="stack-md" onSubmit={saveAI}>
          <div className="stack-xs">
            <span className="muted-xs">
              快速预设：推荐优先使用本机 OpenCode CLI 的 DeepSeek Flash（免填 API Key，直接复用本机登录态）。
            </span>
            <div className="row-actions" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-primary xs"
                onClick={() =>
                  setAiForm({
                    ...aiForm,
                    model: "opencode-go/deepseek-v4.1-flash",
                    endpoint: "https://cli.local/opencode_cli",
                    auth: "opencode_cli",
                    key: "",
                  })
                }
              >
                OpenCode CLI · Flash（免密钥）
              </button>
              <button
                type="button"
                className="btn-outline xs"
                onClick={() =>
                  setAiForm({
                    ...aiForm,
                    model: "opencode/deepseek-v4.1-flash-free",
                    endpoint: "https://cli.local/opencode_cli",
                    auth: "opencode_cli",
                    key: "",
                  })
                }
              >
                OpenCode CLI · Flash Free
              </button>
              <button
                type="button"
                className="btn-outline xs"
                onClick={() =>
                  setAiForm({
                    ...aiForm,
                    model: "opencode-go/deepseek-v4-pro",
                    endpoint: "https://cli.local/opencode_cli",
                    auth: "opencode_cli",
                    key: "",
                  })
                }
              >
                OpenCode CLI · Pro（精读）
              </button>
              <button
                type="button"
                className="btn-outline xs"
                onClick={() =>
                  setAiForm({
                    ...aiForm,
                    model: DEFAULT_MODEL,
                    endpoint: OFFICIAL_URL,
                    auth: "custom",
                    key: "",
                  })
                }
              >
                OpenCode HTTP Key
              </button>
              <button
                type="button"
                className="btn-outline xs"
                onClick={() =>
                  setAiForm({
                    ...aiForm,
                    model: DEFAULT_MODEL,
                    endpoint: GO_URL,
                    auth: "go",
                    key: "",
                  })
                }
              >
                OpenCode Go
              </button>
            </div>
          </div>

          <div className="two-col">
            <label className="field-label">
              <span>运行引擎 / 认证方式</span>
              <select
                value={aiForm.auth || "opencode_cli"}
                onChange={(e) => {
                  const nextAuth = e.target.value;
                  const nextForm: any = { ...aiForm, auth: nextAuth };
                  if (nextAuth === "opencode_cli") {
                    nextForm.endpoint = "https://cli.local/opencode_cli";
                    if (!String(nextForm.model || "").includes("/")) {
                      nextForm.model = "opencode-go/deepseek-v4.1-flash";
                    }
                  } else if (nextAuth === "codex_cli") {
                    nextForm.endpoint = "https://cli.local/codex_cli";
                    if (!nextForm.model || nextForm.model.includes("deepseek")) {
                      nextForm.model = "default";
                    }
                  } else if (nextAuth === "agy_cli") {
                    nextForm.endpoint = "https://cli.local/agy_cli";
                    if (!nextForm.model || nextForm.model.includes("deepseek")) {
                      nextForm.model = "default";
                    }
                  } else if (
                    String(nextForm.endpoint || "").startsWith("https://cli.local/")
                  ) {
                    nextForm.endpoint = nextAuth === "go" ? GO_URL : OFFICIAL_URL;
                  }
                  setAiForm(nextForm);
                }}
              >
                <option value="opencode_cli">
                  本机 OpenCode CLI（免填密钥 · {avail.opencode_cli ? "已检测到" : "未检测到"}）
                </option>
                <option value="custom">HTTP 接口 · 独立 API Key</option>
                <option value="go">HTTP 接口 · 本机 OpenCode Go 密钥文件</option>
                <option value="none">HTTP 接口 · 无需密钥（本地 Ollama/vLLM）</option>
                <option value="codex_cli">
                  本机 Codex CLI 只读（{avail.codex_cli ? "已检测到" : "未检测到"}）
                </option>
                <option value="agy_cli">
                  本机 Antigravity CLI 只读（{avail.agy_cli ? "已检测到" : "未检测到"}）
                </option>
              </select>
            </label>
            <label className="field-label">
              <span>模型 ID</span>
              <input
                required
                value={aiForm.model || ""}
                onChange={(e) =>
                  setAiForm({ ...aiForm, model: e.target.value })
                }
                placeholder={
                  aiForm.auth === "opencode_cli"
                    ? "例如：opencode-go/deepseek-v4.1-flash"
                    : "例如：deepseek-v4.1-flash"
                }
              />
            </label>
          </div>

          {!isCliAuth ? (
            <label className="field-label">
              <span>API 地址（HTTPS 或本机 HTTP）</span>
              <input
                required
                value={aiForm.endpoint || ""}
                onChange={(e) =>
                  setAiForm({
                    ...aiForm,
                    endpoint: e.target.value,
                    key: "",
                    auth: aiForm.auth === "go" ? "custom" : aiForm.auth,
                  })
                }
              />
            </label>
          ) : (
            <div className="muted-xs">
              CLI 模式将在隔离临时目录以只读无工具模式调用本机命令行，自动继承系统代理并强制输出严格 JSON（不改动任何本地文件）。
            </div>
          )}
          {aiForm.auth === "custom" && (
            <label className="field-label">
              <span>API Key</span>
              <input
                type="password"
                autoComplete="new-password"
                value={aiForm.key || ""}
                onChange={(e) => setAiForm({ ...aiForm, key: e.target.value })}
                placeholder={
                  cfg.stored && cfg.endpoint === aiForm.endpoint
                    ? "已加密保存，留空不变"
                    : "输入 API Key"
                }
              />
            </label>
          )}
          <div className="two-col">
            <label className="field-label">
              <span>每日后台自动总结上限 (1–1000)</span>
              <input
                type="number"
                min={1}
                max={1000}
                value={aiForm.daily || 200}
                onChange={(e) =>
                  setAiForm({ ...aiForm, daily: +e.target.value })
                }
              />
            </label>
            <label className="field-label">
              <span>高质量分数线 (1–100)</span>
              <input
                type="number"
                min={1}
                max={100}
                value={aiForm.threshold || 80}
                onChange={(e) =>
                  setAiForm({ ...aiForm, threshold: +e.target.value })
                }
              />
            </label>
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              checked={!!aiForm.enabled}
              onChange={(e) =>
                setAiForm({ ...aiForm, enabled: e.target.checked })
              }
            />
            <span>自动为所有收集到的未评估论文做 AI 精读总结（有本地 PDF 优先全文精读）</span>
          </label>
          <div className="row-actions">
            <button type="submit" className="btn-primary" disabled={busy}>
              保存模型配置
            </button>
            <button
              type="button"
              className="btn-outline"
              disabled={busy}
              onClick={testAI}
            >
              <Sparkles size={14} /> 测试已保存连接
            </button>
          </div>
        </form>
      )}

      {tab === "downloads" && (
        <div className="stack-md">
          <div className="row-between">
            <div>
              <div className="fw-600">
                <GraduationCap size={15} /> EasyConnect 校园 VPN 下载设置
              </div>
              <div className="muted-xs">
                连上学校 EasyConnect 后按校园网 IP 自动放行，无需逐站配置：arXiv / OA 与 IEEE / Springer 支持静默下载；ScienceDirect / Geophysics（SEG）/ Wiley 点击「下载 / 捕获 PDF」由 Edge 自动捕获归档。
              </div>
            </div>
            <span className="pill accent tabular">
              已缓存全文 {stats.cached_pdfs || 0} / {stats.total_papers || 0}
            </span>
          </div>

          <div className="surface-card stack-sm">
            <label className="check-row">
              <input
                type="checkbox"
                checked={directProxy}
                onChange={(e) => toggleDirectProxy(e.target.checked)}
              />
              <span>
                <strong>内置下载通道直连校园网（推荐，默认开启）</strong>：绕过本机 Clash 等 HTTP 系统代理，确保流量直接走 EasyConnect 校园网出口
              </span>
            </label>
            <div className="muted-xs">
              提示：若本机同时开启 Clash / Mihomo，请关闭 TUN 虚拟网卡模式，以免抢占 EasyConnect 路由。
            </div>
          </div>

          <div className="surface-card stack-sm">
            <div className="fw-600">
              <Download size={14} /> 批量静默补齐库内 PDF
            </div>
            <div className="muted-xs">
              自动扫描尚未缓存 PDF 的论文，通过公开源与 EasyConnect 校园网逐篇静默下载（覆盖 arXiv / OpenAlex OA / Unpaywall / IEEE / Springer / ACM 等免人机验证出版商）。
            </div>
            <div className="row-between pt-1">
              <div className="row-actions">
                {!batchPdfRunning ? (
                  <button
                    type="button"
                    className="btn-primary sm"
                    onClick={runEasyConnectBatchDownload}
                  >
                    <Download size={13} /> 一键静默补齐库内 PDF
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-outline sm"
                    onClick={() => {
                      batchAbortRef.current = true;
                    }}
                  >
                    <Square size={12} /> 停止批量下载
                  </button>
                )}
              </div>
              <button
                type="button"
                className="btn-ghost sm"
                onClick={async () => {
                  await window.desktop.clearCampusSession();
                  setCampusDomains([]);
                  tell("已清除高校会话缓存");
                }}
              >
                清除会话缓存{campusDomains.length ? ` (${campusDomains.length})` : ""}
              </button>
            </div>
            {batchPdfStatus && (
              <div className="muted-xs">{batchPdfStatus}</div>
            )}
          </div>

          <details className="surface-card">
            <summary className="fw-600" style={{ cursor: "pointer" }}>
              高级：手动打开需账号/CARSI 登录的出版商入口（通常无需使用）
            </summary>
            <div className="stack-sm mt-2">
              <div className="muted-xs">
                仅当个别数据库在 EasyConnect 校园网下仍要求 CARSI 或个人账号登录时使用。
              </div>
              <div className="row-actions">
                <input
                  value={customPortalUrl}
                  onChange={(e) => setCustomPortalUrl(e.target.value)}
                  placeholder="例如：https://ieeexplore.ieee.org/"
                />
                <button
                  type="button"
                  className="btn-outline sm"
                  disabled={!customPortalUrl.trim() || !!portalBusy}
                  onClick={() => openPortal(customPortalUrl.trim(), "自定义出版商")}
                >
                  <ExternalLink size={12} /> 打开登录窗口
                </button>
              </div>
            </div>
          </details>
        </div>
      )}

      {tab === "daily" && (
        <form className="stack-md" onSubmit={saveAutomation}>
          <div className="stat-strip-4">
            <div>
              <span>库内总论文</span>
              <strong className="tabular">{stats.total_papers || 0}</strong>
            </div>
            <div>
              <span>已完成 AI 总结</span>
              <strong className="tabular num-accent">
                {stats.reviewed_papers || 0}
              </strong>
            </div>
            <div>
              <span>待 AI 总结</span>
              <strong className="tabular">{stats.unreviewed_papers || 0}</strong>
            </div>
            <div>
              <span>已缓存 PDF</span>
              <strong className="tabular">{stats.cached_pdfs || 0}</strong>
            </div>
          </div>

          <div className="surface-card stack-sm">
            <div className="row-between">
              <div>
                <div className="fw-600">
                  <CalendarClock size={15} /> 每日自动更新流水线
                </div>
                <div className="muted-xs">
                  上次每日全量更新：
                  {autoForm.last_daily_run
                    ? fmtTime(autoForm.last_daily_run)
                    : "尚未执行"}
                </div>
              </div>
              <button
                type="button"
                className="btn-primary sm"
                disabled={busy}
                onClick={runDailyNow}
              >
                <Play size={13} /> 立即执行今日全量更新
              </button>
            </div>
            <p className="muted-xs">
              流程：按订阅主题拉取新论文 → 刷新专家/课题组动态 → 自动尝试获取公开
              PDF → 所有未评估论文首先进行 AI 精读总结 → 按 AI 四维评分与被引重算推荐排名。若关机错过设定时间，下次打开软件自动补跑。
            </p>
          </div>

          <div className="two-col">
            <label className="check-row">
              <input
                type="checkbox"
                checked={!!autoForm.daily_enabled}
                onChange={(e) =>
                  setAutoForm({ ...autoForm, daily_enabled: e.target.checked })
                }
              />
              <span>开启每日定时自动更新数据库</span>
            </label>
            <label className="field-inline">
              <span>每日执行时间（整点）</span>
              <select
                value={autoForm.daily_hour ?? 8}
                onChange={(e) =>
                  setAutoForm({ ...autoForm, daily_hour: +e.target.value })
                }
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}:00
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="check-row">
            <input
              type="checkbox"
              checked={!!autoForm.auto_summarize}
              onChange={(e) =>
                setAutoForm({ ...autoForm, auto_summarize: e.target.checked })
              }
            />
            <span>所有入库论文自动首先进行 AI 精读总结并计算重要度排名</span>
          </label>

          <label className="check-row">
            <input
              type="checkbox"
              checked={!!autoForm.auto_download_oa}
              onChange={(e) =>
                setAutoForm({ ...autoForm, auto_download_oa: e.target.checked })
              }
            />
            <span>AI 总结前自动尝试下载公开 OA PDF（arXiv / OpenAlex / Unpaywall）以升级为全文精读</span>
          </label>

          <label className="check-row">
            <input
              type="checkbox"
              checked={!!autoForm.sync_trackers}
              onChange={(e) =>
                setAutoForm({ ...autoForm, sync_trackers: e.target.checked })
              }
            />
            <span>每日更新同时自动刷新所有主题关注的 GitHub / 学者 / RSS 动态</span>
          </label>

          <div>
            <button type="submit" className="btn-primary" disabled={busy}>
              保存自动化设置
            </button>
          </div>
        </form>
      )}

      {tab === "agents" && (
        <form
          className="stack-md"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              const saved = await api("agent-config", agentForm);
              setAgentForm(saved);
              tell("阅读问答 Agent 配置已保存");
              await onRefresh();
            } catch (err: any) {
              tell(err.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="muted-xs">
            全屏阅读论文时可随时在「自定义 HTTP」「Codex CLI」「Antigravity CLI」之间切换。CLI 调用默认锁定只读模式，仅访问当前论文缓存文本与截图。
          </p>
          <label className="field-label">
            <span>默认阅读问答引擎</span>
            <select
              value={agentForm.default_backend}
              onChange={(e) =>
                setAgentForm({ ...agentForm, default_backend: e.target.value })
              }
            >
              <option value="http">自定义 OpenAI 兼容 HTTP 接口（响应最快）</option>
              <option value="codex">Codex CLI（支持原生截图多模态）</option>
              <option value="agy">Antigravity CLI (agy)</option>
            </select>
          </label>
          <div className="two-col">
            <label className="field-label">
              <span>
                Codex 命令路径（
                {agentForm.available?.codex ? "本机已检测到" : "未检测到"}）
              </span>
              <input
                value={agentForm.codex_cmd || ""}
                onChange={(e) =>
                  setAgentForm({ ...agentForm, codex_cmd: e.target.value })
                }
                placeholder="codex.cmd"
              />
            </label>
            <label className="field-label">
              <span>Codex 指定模型（留空使用默认）</span>
              <input
                value={agentForm.codex_model || ""}
                onChange={(e) =>
                  setAgentForm({ ...agentForm, codex_model: e.target.value })
                }
                placeholder="例如：gpt-6.3-astra 或留空"
              />
            </label>
          </div>
          <div className="two-col">
            <label className="field-label">
              <span>
                Antigravity 命令路径（
                {agentForm.available?.agy ? "本机已检测到" : "未检测到"}）
              </span>
              <input
                value={agentForm.agy_cmd || ""}
                onChange={(e) =>
                  setAgentForm({ ...agentForm, agy_cmd: e.target.value })
                }
                placeholder="agy"
              />
            </label>
            <label className="field-label">
              <span>Antigravity 指定模型（留空使用默认）</span>
              <input
                value={agentForm.agy_model || ""}
                onChange={(e) =>
                  setAgentForm({ ...agentForm, agy_model: e.target.value })
                }
                placeholder="例如：gemini-4-neon-high 或留空"
              />
            </label>
          </div>

          <div className="surface-card stack-sm">
            <div className="fw-600">提问窗口自定义可选模型（适配 CC Switch）</div>
            <div className="muted-xs">
              系统已内置 DeepSeek V4.1 Flash / V4 Pro、Codex、Antigravity 预设；可在此追加更多模型 ID，在阅读器提问窗口与划词翻译气泡中一键切换，无需重复配置地址或密钥。
            </div>
            {(agentForm.model_presets || []).length > 0 && (
              <div className="preset-list-editor">
                {(agentForm.model_presets || []).map((p: any, i: number) => (
                  <div className="kv-row" key={`${p.backend}-${p.model}-${i}`}>
                    <span className="muted-xs truncate">
                      <strong>{p.label}</strong> · {p.backend} /{" "}
                      <code>{p.model}</code>
                    </span>
                    <button
                      type="button"
                      className="btn-ghost xs"
                      onClick={() =>
                        setAgentForm({
                          ...agentForm,
                          model_presets: (agentForm.model_presets || []).filter(
                            (_: any, idx: number) => idx !== i,
                          ),
                        })
                      }
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="preset-add-row">
              <select
                className="compact-select"
                value={newPresetBackend}
                onChange={(e) => setNewPresetBackend(e.target.value)}
              >
                <option value="http">HTTP 接口</option>
                <option value="opencode">OpenCode CLI</option>
                <option value="codex">Codex CLI</option>
                <option value="agy">Antigravity</option>
              </select>
              <input
                value={newPresetModel}
                onChange={(e) => setNewPresetModel(e.target.value)}
                placeholder="模型 ID（如 deepseek-v4-pro）"
              />
              <input
                value={newPresetLabel}
                onChange={(e) => setNewPresetLabel(e.target.value)}
                placeholder="显示名（可选）"
              />
              <button
                type="button"
                className="btn-outline sm"
                onClick={() => {
                  const m = newPresetModel.trim();
                  if (!m) return;
                  const next = [
                    ...(agentForm.model_presets || []),
                    {
                      backend: newPresetBackend,
                      model: m,
                      label: newPresetLabel.trim() || m,
                    },
                  ];
                  setAgentForm({ ...agentForm, model_presets: next });
                  setNewPresetModel("");
                  setNewPresetLabel("");
                }}
              >
                添加
              </button>
            </div>
          </div>

          <div>
            <button type="submit" className="btn-primary" disabled={busy}>
              保存 Agent 配置
            </button>
          </div>
        </form>
      )}

      {tab === "preset" && (
        <div className="stack-md">
          <div className="preset-grid">
            {boot.presets.map((p) => {
              const active = boot.profile.preset_key === p.preset_key;
              return (
                <div
                  className={"preset-card" + (active ? " active" : "")}
                  key={p.preset_key}
                >
                  <div>
                    <div className="row-between">
                      <strong>{p.name}</strong>
                      {active && (
                        <span className="pill good">
                          <Check size={11} /> 当前
                        </span>
                      )}
                    </div>
                    <p className="muted-xs mt-1">{p.description}</p>
                  </div>
                  <div className="row-actions mt-2">
                    <button
                      type="button"
                      className="btn-primary xs"
                      disabled={busy}
                      onClick={() => applyPreset(p, true)}
                    >
                      载入预设主题
                    </button>
                    <button
                      type="button"
                      className="btn-ghost xs"
                      disabled={busy}
                      onClick={() => applyPreset(p, false)}
                    >
                      仅用审稿视角
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <form className="stack-sm pt-2 border-top" onSubmit={saveProfile}>
            <div className="two-col">
              <label className="field-label">
                <span>默认入库方式</span>
                <select
                  value={prof.ingest_mode}
                  onChange={(e) =>
                    setProf({ ...prof, ingest_mode: e.target.value as any })
                  }
                >
                  <option value="direct">
                    抓取即入库并后台自动 AI 总结（推荐）
                  </option>
                  <option value="screen_first">
                    先 AI 初评成功再入库（未评暂存队列）
                  </option>
                </select>
              </label>
              <label className="field-label">
                <span>全局核心期刊 / 顶会（逗号分隔）</span>
                <input
                  value={prof.core_venues}
                  onChange={(e) =>
                    setProf({ ...prof, core_venues: e.target.value })
                  }
                />
              </label>
            </div>
            <label className="field-label">
              <span>AI 论文精读总结角色提示词</span>
              <textarea
                rows={3}
                value={prof.prompt_context}
                onChange={(e) =>
                  setProf({ ...prof, prompt_context: e.target.value })
                }
              />
            </label>
            <div>
              <button type="submit" className="btn-primary sm" disabled={busy}>
                保存阅读偏好
              </button>
            </div>
          </form>

          <div className="stack-xs pt-2 border-top">
            <div className="fw-600">最近数据源同步记录</div>
            {boot.sync.slice(0, 8).map((s) => (
              <div className="kv-row" key={s.key}>
                <div>
                  <div className="fw-600">{s.key}</div>
                  <div className="muted-xs tabular">
                    {s.start} 至 {s.stop}
                  </div>
                  {s.error && <div className="alert-warn mt-1">{s.error}</div>}
                </div>
                <span className="muted-xs tabular">
                  <RefreshCw size={11} /> {fmtTime(s.checked)} · {s.total} 条
                </span>
              </div>
            ))}
            <div className="muted-xs pt-2">本地数据目录：{boot.home}</div>
          </div>
        </div>
      )}
    </Modal>
  );
}
