import React, { useState } from "react";
import {
  X,
  RefreshCw,
  Play,
  Pause,
  Layers3,
  CheckCircle2,
  FileText,
  Sparkles,
} from "lucide-react";
import { api } from "../api";
import { SendPreview } from "./Modal";

const TASK_LABELS: Record<string, string> = {
  working: "分析中",
  queued: "等待中",
  done: "已完成",
  failed: "失败",
  missing: "缺摘要",
  skipped: "已跳过",
};

const QUEUE_LABELS: Record<string, string> = {
  queued: "等待初评",
  working: "正在分析",
  failed: "需重试",
  missing: "缺摘要",
};

export function TaskDrawer({
  open,
  close,
  ai,
  status,
  onSync,
  onRefresh,
  onOpenPaper,
  onOpenSettings,
  tell,
}: {
  open: boolean;
  close: () => void;
  ai: any;
  status: any;
  onSync: () => void;
  onRefresh: () => Promise<void>;
  onOpenPaper: (wid: number, eid?: number) => void;
  onOpenSettings: () => void;
  tell: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"batch" | "queue" | "usage">("batch");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [preview, setPreview] = useState<any>(null);
  const [filter, setFilter] = useState("all");

  if (!open) return null;

  const cfg = ai?.settings;
  const batch = ai?.batch;
  const queue = ai?.queue || [];
  const usage = ai?.usage || [];

  const runAI = async (payload: any) => {
    setBusy(payload.op);
    setErr("");
    try {
      const res = await api("ai", payload);
      if (payload.op === "retry") tell("失败项已重新排队");
      if (payload.op === "admit") {
        setPreview(null);
        tell("初评完成并已入库");
      }
      if (payload.op === "preview") setPreview({ ...res, key: payload.eid });
      await onRefresh();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  const total = batch?.items?.length || 0;
  const counts = batch?.counts || {};
  const done = total ? total - (counts.queued || 0) - (counts.working || 0) : 0;
  const pct = total ? Math.floor((done * 100) / total) : 0;
  const live = batch?.state === "running";
  const paused = batch?.state === "paused";
  const ended = batch?.state === "finished";
  const left = cfg ? Math.max(0, cfg.daily - cfg.used) : 0;
  const filteredTasks = (batch?.items || []).filter(
    (t: any) => filter === "all" || t.state === filter,
  );

  return (
    <div
      className="drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="drawer-panel" role="dialog" aria-label="后台任务中心">
        <div className="drawer-head">
          <div>
            <h2>后台任务与批量研读</h2>
            <p className="muted-xs">
              {status?.running
                ? `同步中 · ${status.current}`
                : cfg
                  ? `今日后台额度剩余 ${left} / ${cfg.daily} · 模型 ${cfg.model}`
                  : "连接中…"}
            </p>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="btn-outline sm"
              disabled={status?.running}
              onClick={onSync}
            >
              <RefreshCw size={14} className={status?.running ? "spin" : ""} />
              立即同步
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭"
              onClick={close}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="drawer-tabs">
          <button
            type="button"
            className={tab === "batch" ? "tab-btn on" : "tab-btn"}
            onClick={() => setTab("batch")}
          >
            <Layers3 size={14} /> 批量补评 ({batch?.available || 0})
          </button>
          <button
            type="button"
            className={tab === "queue" ? "tab-btn on" : "tab-btn"}
            onClick={() => setTab("queue")}
          >
            <Sparkles size={14} /> 入库队列 ({queue.length})
          </button>
          <button
            type="button"
            className={tab === "usage" ? "tab-btn on" : "tab-btn"}
            onClick={() => setTab("usage")}
          >
            调用记录
          </button>
        </div>

        <div className="drawer-body">
          {err && (
            <div className="alert-warn" role="alert">
              {err}
            </div>
          )}

          {tab === "batch" && batch && (
            <div className="stack-md">
              <div className="surface-card">
                <div className="row-between">
                  <div>
                    <div className="muted-xs">存量未分析论文</div>
                    <h3 className="mt-1">
                      {total > 0
                        ? `已处理 ${done} / ${total} (${pct}%)`
                        : `${batch.available} 篇待分析`}
                    </h3>
                  </div>
                  <div className="row-actions">
                    {live && (
                      <button
                        type="button"
                        className="btn-outline sm"
                        disabled={!!busy}
                        onClick={() =>
                          runAI({ op: "batch", action: "pause", id: batch.id })
                        }
                      >
                        <Pause size={14} /> 暂停
                      </button>
                    )}
                    {paused && (
                      <button
                        type="button"
                        className="btn-primary sm"
                        disabled={!!busy}
                        onClick={() =>
                          runAI({ op: "batch", action: "resume", id: batch.id })
                        }
                      >
                        <Play size={14} /> 继续
                      </button>
                    )}
                    {ended && !!(counts.failed + counts.missing) && (
                      <button
                        type="button"
                        className="btn-outline sm"
                        disabled={!!busy}
                        onClick={() =>
                          runAI({ op: "batch", action: "retry", id: batch.id })
                        }
                      >
                        <RefreshCw size={14} /> 重试失败项
                      </button>
                    )}
                    {(!total || ended) && !!batch.available && (
                      <button
                        type="button"
                        className="btn-primary sm"
                        disabled={!!busy}
                        onClick={() => runAI({ op: "batch", action: "start" })}
                      >
                        <Play size={14} />{" "}
                        {total ? "开始新批次" : "开始批量分析"}
                      </button>
                    )}
                  </div>
                </div>
                {total > 0 ? (
                  <>
                    <progress
                      className="slim-progress"
                      value={done}
                      max={total}
                    />
                    <div className="stat-strip-6">
                      {[
                        "done",
                        "working",
                        "queued",
                        "failed",
                        "missing",
                        "skipped",
                      ].map((k) => (
                        <div key={k}>
                          <span>{TASK_LABELS[k]}</span>
                          <strong>{counts[k] || 0}</strong>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="muted-sm mt-2">
                    其中 {batch.ready} 篇有公开摘要可直接分析，优先处理高引论文。
                  </p>
                )}
                {batch.reason && <p className="alert-warn mt-2">{batch.reason}</p>}
                {cfg?.auth === "go" &&
                  !cfg?.available?.go_cred &&
                  cfg?.available?.opencode_cli && (
                    <div className="alert-warn mt-2 row-between">
                      <span>
                        未找到 OpenCode Go 密钥文件，但本机已登录 OpenCode CLI（免填密钥）。
                      </span>
                      <button
                        type="button"
                        className="btn-primary xs"
                        disabled={!!busy}
                        onClick={async () => {
                          setBusy("switch");
                          setErr("");
                          try {
                            await api("ai", {
                              ...cfg,
                              op: "configure",
                              auth: "opencode_cli",
                              model: "opencode-go/deepseek-v4.1-flash",
                              endpoint: "https://cli.local/opencode_cli",
                              key: "",
                            });
                            if (batch?.id && (counts.failed || 0) > 0) {
                              await api("ai", {
                                op: "batch",
                                action: "retry",
                                id: batch.id,
                              });
                            } else if (batch?.available) {
                              await api("ai", { op: "batch", action: "start" });
                            }
                            tell("已切换为本机 OpenCode CLI（DeepSeek Flash）并启动批量总结");
                            await onRefresh();
                          } catch (e: any) {
                            setErr(e.message);
                          } finally {
                            setBusy("");
                          }
                        }}
                      >
                        一键切换并重试
                      </button>
                    </div>
                  )}
                {batch.waiting && (
                  <p className="muted-sm mt-2">
                    已达今日后台额度上限，明天自动恢复，或前往设置调高额度。
                  </p>
                )}
                <div className="row-between mt-3">
                  <span className="muted-xs">后台运行，切换页面不中断</span>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => {
                      close();
                      onOpenSettings();
                    }}
                  >
                    调整模型与额度 →
                  </button>
                </div>
              </div>

              {total > 0 && (
                <div className="surface-card">
                  <div className="row-between mb-2">
                    <strong>任务明细</strong>
                    <select
                      className="compact-select"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    >
                      <option value="all">全部 ({total})</option>
                      {Object.keys(TASK_LABELS).map((k) => (
                        <option key={k} value={k}>
                          {TASK_LABELS[k]} ({counts[k] || 0})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="task-list">
                    {filteredTasks.slice(0, 40).map((t: any) => (
                      <div className="task-row" key={t.id}>
                        <span
                          className={
                            "pill " +
                            (t.state === "done"
                              ? "good"
                              : t.state === "failed" || t.state === "missing"
                                ? "warn"
                                : "subtle")
                          }
                        >
                          {TASK_LABELS[t.state]}
                        </span>
                        <div className="task-row-main">
                          <button
                            type="button"
                            className="link-title"
                            onClick={() => {
                              onOpenPaper(t.work_id, t.edition_id);
                              close();
                            }}
                          >
                            {t.title}
                          </button>
                          <div className="muted-xs">
                            {t.message || t.model || t.edition_key}
                          </div>
                        </div>
                        {t.score != null && (
                          <strong className="num-accent">{t.score}</strong>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "queue" && (
            <div className="stack-md">
              <div className="surface-card">
                <div className="row-between">
                  <div>
                    <strong>入库前初评队列</strong>
                    <p className="muted-xs">
                      仅当设置为「先 AI 初评再入库」时，新抓取论文会在此排队。
                    </p>
                  </div>
                  {queue.some((x: any) => x.state === "failed") && (
                    <button
                      type="button"
                      className="btn-outline sm"
                      disabled={!!busy}
                      onClick={() => runAI({ op: "retry" })}
                    >
                      重试失败项
                    </button>
                  )}
                </div>
              </div>
              {preview && (
                <SendPreview
                  value={preview}
                  busy={!!busy}
                  cancel={() => setPreview(null)}
                  submit={() =>
                    runAI({ op: "admit", key: preview.key, token: preview.token })
                  }
                />
              )}
              {!queue.length && (
                <div className="empty-card">
                  <CheckCircle2 size={28} />
                  <p>当前队列为空，所有已抓取文献均已在库中可见。</p>
                </div>
              )}
              {queue.map((x: any) => (
                <div className="surface-card" key={x.key}>
                  <div className="row-between">
                    <span className="pill subtle">{QUEUE_LABELS[x.state]}</span>
                    <span className="muted-xs">{x.created}</span>
                  </div>
                  <div className="mt-1 fw-600">{x.title}</div>
                  <div className="muted-xs">{x.key}</div>
                  {x.error && <div className="alert-warn mt-2">{x.error}</div>}
                  {x.state !== "working" && (
                    <div className="row-actions mt-2">
                      {x.state !== "missing" && (
                        <button
                          type="button"
                          className="btn-link"
                          disabled={!!busy}
                          onClick={() => runAI({ op: "admit", key: x.key })}
                        >
                          立即初评入库
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-link"
                        disabled={!!busy}
                        onClick={async () => {
                          const path =
                            await window.desktop.chooseSource("document");
                          if (path) {
                            await runAI({
                              op: "preview",
                              eid: x.key,
                              path,
                              mode: "pdf",
                              candidate: true,
                            });
                          }
                        }}
                      >
                        <FileText size={13} /> 补充 PDF
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === "usage" && (
            <div className="surface-card">
              <strong className="block mb-2">最近 12 次模型调用</strong>
              {!usage.length && <p className="muted-sm">暂无调用记录。</p>}
              {usage.map((u: any) => (
                <div className="kv-row" key={u.id}>
                  <span>
                    {({
                      auto: "自动初评",
                      batch: "批量补评",
                      test: "连接测试",
                      manual: "单篇精读",
                      project: "项目关联",
                      synthesis: "方向推演",
                    } as any)[u.purpose] || u.purpose}{" "}
                    · {u.model}
                  </span>
                  <span className="muted-xs tabular">
                    {u.created.replace("T", " ").slice(0, 16)} · {u.status} ·{" "}
                    {u.tokens ?? "-"} tok
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
