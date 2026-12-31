import React, { useEffect, useState } from "react";
import {
  Bookmark,
  ExternalLink,
  Sparkles,
  FileText,
  GitFork,
  Maximize2,
  Minimize2,
  RefreshCw,
  Check,
  Plus,
  BookOpen,
  Quote,
  Tag,
  NotebookPen,
  Download,
  Languages,
  Copy,
} from "lucide-react";
import { api } from "../api";
import { AgentConfig, PaperDetail, Topic } from "../types";
import { EDITION_TYPES, READ_STATES, SCORE_LABELS, fmtDate, fmtTime } from "../utils";
import { SendPreview } from "./Modal";
import {
  SelectionTranslateCard,
  clampPopupCoords,
  cleanSelectionText,
} from "./SelectionTranslateCard";

export function PaperDetailPane({
  workId,
  initialEditionId,
  topics,
  currentTopicId,
  aiSettings,
  agentConfig,
  expanded,
  onToggleExpand,
  onOpenReader,
  onPaperMutated,
  onOpenPaper,
  tell,
}: {
  workId: number | null;
  initialEditionId?: number;
  topics: Topic[];
  currentTopicId: number | null;
  aiSettings: any;
  agentConfig?: AgentConfig;
  expanded: boolean;
  onToggleExpand: () => void;
  onOpenReader: (wid: number, eid: number, initialQuote?: string) => void;
  onPaperMutated: () => Promise<void>;
  onOpenPaper: (wid: number) => void;
  tell: (msg: string) => void;
}) {
  const [detail, setDetail] = useState<PaperDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [eid, setEid] = useState<number>(0);
  const [tab, setTab] = useState<"review" | "abstract" | "citations" | "note">(
    "review",
  );
  const [assessments, setAssessments] = useState<any[]>([]);
  const [reviewId, setReviewId] = useState(0);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [preview, setPreview] = useState<any>(null);
  const [codeChecks, setCodeChecks] = useState<Record<string, string>>({});
  const [graph, setGraph] = useState<any>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [topicPickerOpen, setTopicPickerOpen] = useState(false);
  const [noteState, setNoteState] = useState("未读");
  const [noteContent, setNoteContent] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [pdfBusy, setPdfBusy] = useState("");
  const [selPopup, setSelPopup] = useState<{
    text: string;
    anchor: { left: number; top: number; bottom: number };
  } | null>(null);
  const [translateBox, setTranslateBox] = useState<{
    text: string;
    mode: "translate" | "explain";
    anchor: { left: number; top: number; bottom: number };
  } | null>(null);

  const loadDetail = async (id: number) => {
    setLoading(true);
    setErr("");
    setGraph(null);
    setPreview(null);
    setTopicPickerOpen(false);
    setSelPopup(null);
    setTranslateBox(null);
    try {
      const d = await api<PaperDetail>(`paper/${id}`);
      setDetail(d);
      setNoteState(d.state || "未读");
      setNoteContent(d.note || "");
      const chosen =
        (initialEditionId &&
          d.versions.find((v) => v.id === initialEditionId)?.id) ||
        d.versions[0]?.id ||
        0;
      setEid(chosen);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!workId) {
      setDetail(null);
      return;
    }
    loadDetail(workId);
    return () => {
      window.desktop?.campusCancelWatch?.().catch(() => {});
    };
  }, [workId, initialEditionId]);

  const loadAssessments = async (editionId: number) => {
    if (!editionId) return;
    try {
      const list = await api<any[]>(`review/${editionId}?pid=0`);
      setAssessments(list.filter((x) => x.kind === "review"));
    } catch (e: any) {
      tell(e.message);
    }
  };

  useEffect(() => {
    if (eid) loadAssessments(eid);
  }, [eid]);

  if (!workId) {
    return (
      <div className="detail-empty">
        <BookOpen size={34} />
        <h3>选择一篇论文开始辅助阅读</h3>
        <p className="muted-sm">
          支持键盘 <code>J / K</code> 快速切篇，<code>S</code> 收藏，
          <code>F</code> 全宽沉浸阅读。
        </p>
      </div>
    );
  }

  if (loading && !detail) {
    return (
      <div className="detail-empty">
        <RefreshCw size={22} className="spin" />
        <p className="muted-sm">加载论文详情…</p>
      </div>
    );
  }

  if (!detail) {
    return <div className="detail-empty">{err || "未找到论文"}</div>;
  }

  const version =
    detail.versions.find((v) => v.id === eid) || detail.versions[0];
  const currentReview =
    assessments.find((x) => x.id === reviewId) || assessments[0];

  const quickGetPdf = async () => {
    if (!version || !detail) return;
    const targetUrl =
      version.pdf ||
      version.url ||
      (version.edition_key?.startsWith("10.")
        ? `https://doi.org/${version.edition_key}`
        : "");
    const lowerUrl = targetUrl.toLowerCase();
    const lowerKey = (version.edition_key || "").toLowerCase();
    const lowerVenue = (version.venue || "").toLowerCase();
    const isOa = lowerKey.startsWith("arxiv:") || Boolean(version.pdf);
    const isBrowserOnly =
      lowerUrl.includes("sciencedirect.com") ||
      lowerUrl.includes("elsevier.com") ||
      lowerUrl.includes("geoscienceworld.org") ||
      lowerUrl.includes("seg.org") ||
      lowerUrl.includes("wiley.com") ||
      lowerKey.startsWith("10.1016/") ||
      lowerKey.startsWith("10.1190/") ||
      lowerKey.startsWith("10.1111/") ||
      lowerKey.startsWith("10.1002/") ||
      lowerVenue.includes("geophysics");

    setErr("");
    try {
      if (isOa) {
        setPdfBusy("正在下载公开 PDF…");
        const oaRes = await api<any>("reader/pdf", {
          edition_id: version.id,
          force_download: true,
        });
        if (oaRes?.ready) {
          await loadDetail(detail.id);
          await onPaperMutated();
          tell("公开 PDF 已缓存，可直接全文精读或双击阅读");
          return;
        }
      }

      if (!targetUrl) {
        tell("该论文缺少原文链接，可进入全屏阅读器手动关联本地 PDF");
        return;
      }

      if (!isBrowserOnly) {
        setPdfBusy("正在通过 EasyConnect 静默下载…");
        const silentRes = await window.desktop.campusFetchPdf(
          version.id,
          targetUrl,
          detail.title,
          { silent: true, timeoutMs: 13000 },
        );
        if (silentRes?.ok) {
          await loadDetail(detail.id);
          await onPaperMutated();
          tell("已通过 EasyConnect 静默下载原文 PDF");
          return;
        }
      }

      setPdfBusy("已在 Edge 打开，等待下载 PDF 自动捕获…");
      const watchRes = await window.desktop.campusOpenExternalAndWatch(
        version.id,
        targetUrl,
        { timeoutMs: 180000 },
      );
      if (watchRes?.ok) {
        await loadDetail(detail.id);
        await onPaperMutated();
        tell(`已自动捕获并归档 ${watchRes.fileName || "PDF"}`);
      } else if (watchRes?.timeout) {
        tell("3 分钟内未检测到新下载的 PDF，可进入全屏阅读器拖入本地文件");
      } else if (watchRes?.error) {
        setErr(watchRes.error);
      }
    } catch (e: any) {
      setErr(e.message || "获取 PDF 失败");
    } finally {
      setPdfBusy("");
    }
  };

  const toggleFav = async () => {
    await api("paper/note", { work_id: detail.id, fav: !detail.fav });
    await loadDetail(detail.id);
    await onPaperMutated();
  };

  const toggleTopicMembership = async (tid: number) => {
    const next = detail.tags.includes(tid)
      ? detail.tags.filter((x) => x !== tid)
      : [...detail.tags, tid];
    try {
      await api("paper/topics", { work_id: detail.id, topic_ids: next });
      setDetail({ ...detail, tags: next });
      await onPaperMutated();
    } catch (e: any) {
      tell(e.message);
    }
  };

  const runAI = async (mode: string, confirmed = false) => {
    setBusy(
      confirmed || mode === "abstract" ? "AI 正在总结与核验，请稍候…" : "提取材料…",
    );
    setErr("");
    try {
      let path: string | undefined;
      if (!confirmed && mode === "pdf") {
        path = await window.desktop.chooseSource("document");
        if (!path) return;
      }
      const payload = {
        mode,
        path,
        eid: version.id,
        revision: preview?.revision || aiSettings?.revision,
        token: preview?.token,
      };
      if (mode !== "abstract" && mode !== "cached_pdf" && !confirmed) {
        const res = await api("ai", { ...payload, op: "preview" });
        setPreview({ ...res, mode });
        return;
      }
      const newId = await api("ai", { ...payload, op: "manual" });
      setReviewId(newId);
      setPreview(null);
      await loadAssessments(version.id);
      await loadDetail(detail.id);
      await onPaperMutated();
      tell("AI 精读总结已保存");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  const checkCode = async (url: string) => {
    if (!currentReview) return;
    setCodeChecks((p) => ({ ...p, [url]: "核验中…" }));
    try {
      const msg = await api<string>("ai", {
        op: "code",
        id: currentReview.id,
        url,
      });
      setCodeChecks((p) => ({ ...p, [url]: msg }));
    } catch (e: any) {
      setCodeChecks((p) => ({ ...p, [url]: e.message }));
    }
  };

  const loadGraph = async () => {
    setGraphLoading(true);
    setErr("");
    try {
      const g = await api(`citations/${version.id}`);
      setGraph(g);
      await onPaperMutated();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setGraphLoading(false);
    }
  };

  const importRelated = async (item: any) => {
    try {
      const res = await api<{ work_id: number }>("citations/import", {
        item,
        topic_id: currentTopicId || 0,
      });
      tell("已导入论文库");
      await onPaperMutated();
      setGraph((prev: any) =>
        prev
          ? {
              ...prev,
              references: prev.references.map((r: any) =>
                r.key === item.key
                  ? { ...r, in_library: true, work_id: res.work_id }
                  : r,
              ),
              cited_by: prev.cited_by.map((r: any) =>
                r.key === item.key
                  ? { ...r, in_library: true, work_id: res.work_id }
                  : r,
              ),
            }
          : prev,
      );
    } catch (e: any) {
      tell(e.message);
    }
  };

  const saveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    setNoteSaving(true);
    try {
      await api("paper/note", {
        work_id: detail.id,
        state: noteState,
        content: noteContent,
      });
      tell("阅读状态与笔记已保存");
      await loadDetail(detail.id);
      await onPaperMutated();
    } catch (err: any) {
      tell(err.message);
    } finally {
      setNoteSaving(false);
    }
  };

  const handleDetailMouseUp = (e: React.MouseEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(tag)) return;
    const sel = window.getSelection();
    const txt = cleanSelectionText(sel?.toString() || "");
    if (txt.length >= 2 && sel && sel.rangeCount > 0) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        setSelPopup({
          text: txt.slice(0, 3000),
          anchor: { left: r.left, top: r.top, bottom: r.bottom },
        });
        return;
      }
    }
    setSelPopup(null);
  };

  const saveDetailTranslationToNote = async (
    source: string,
    translation: string,
  ) => {
    if (!detail) return;
    const block = `\n\n> ${source}\n\n${translation}\n`;
    const nextContent = ((noteContent || detail.note || "").trimEnd() + block).trim();
    await api("paper/note", { work_id: detail.id, content: nextContent });
    setNoteContent(nextContent);
    await loadDetail(detail.id);
    tell("已将划词译文写入阅读笔记");
  };

  return (
    <div
      className="detail-pane"
      onMouseDown={() => setSelPopup(null)}
      onMouseUp={handleDetailMouseUp}
    >
      <div className="detail-toolbar">
        <div className="row-wrap">
          <span className={"pill " + version.kind}>
            {EDITION_TYPES[version.kind] || version.kind}
          </span>
          <span
            className={"pill tabular " + (version.ai ? "accent" : "subtle")}
            title={
              version.ai
                ? "推荐指数 = AI 四维评分(75%) + 引文/核心期刊/主题匹配(25%) + 全文加权"
                : "尚未完成 AI 精读评估（初筛上限 55 分），AI 总结后将按多维度权重重算"
            }
          >
            {version.ai
              ? `推荐指数 ${detail.importance}`
              : `初筛 ${detail.importance} · 待 AI 评估`}
          </span>
          {version.has_cached_pdf && (
            <span className="pill good tabular">
              已缓存 PDF{version.cached_pdf_pages ? ` · ${version.cached_pdf_pages}页` : ""}
            </span>
          )}
          {detail.citations > 0 && (
            <span className="pill gold tabular">被引 {detail.citations}</span>
          )}
          <select
            aria-label="阅读状态"
            className="compact-select"
            value={detail.state}
            onChange={async (e) => {
              const st = e.target.value;
              setNoteState(st);
              await api("paper/note", { work_id: detail.id, state: st });
              await loadDetail(detail.id);
              await onPaperMutated();
            }}
          >
            {READ_STATES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <div className="row-actions">
          <button
            type="button"
            className="btn-primary sm"
            onClick={() => onOpenReader(detail.id, version.id)}
            title="进入「左 PDF + 右侧 AI 问答」全屏读论文模式"
          >
            <BookOpen size={14} /> 全屏读论文 & 问 AI
          </button>
          <button
            type="button"
            className={"icon-btn" + (detail.fav ? " is-fav" : "")}
            title={detail.fav ? "取消收藏 (S)" : "收藏 (S)"}
            onClick={toggleFav}
          >
            <Bookmark size={16} fill={detail.fav ? "currentColor" : "none"} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={expanded ? "退出全宽 (F)" : "全宽沉浸阅读 (F)"}
            onClick={onToggleExpand}
          >
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        </div>
      </div>

      <div className="detail-header">
        <h2 className="detail-title">{detail.title}</h2>
        <div className="detail-meta">
          <span>
            {version.authors.slice(0, 8).join(", ")}
            {version.authors.length > 8
              ? ` 等 (${version.authors.length} 位作者)`
              : ""}
          </span>
          <span className="sep">·</span>
          <strong>{version.venue || version.provider}</strong>
          <span className="sep">·</span>
          <span className="tabular">{fmtDate(version.public_date)}</span>
        </div>

        <div className="detail-links">
          {!version.has_cached_pdf ? (
            <button
              type="button"
              className="btn-primary sm"
              disabled={!!pdfBusy}
              onClick={quickGetPdf}
              title="IEEE/Springer/OA 自动走 EasyConnect 静默下载；ScienceDirect/Geophysics 自动用 Edge 打开并捕获下载的 PDF"
            >
              <Download size={13} /> {pdfBusy || "下载 / 捕获 PDF"}
            </button>
          ) : (
            <span className="pill xs good">
              已缓存 PDF（{version.cached_pdf_pages || "?"} 页）
            </span>
          )}
          {pdfBusy && pdfBusy.includes("Edge") && (
            <button
              type="button"
              className="btn-ghost sm"
              onClick={() => {
                window.desktop?.campusCancelWatch?.().catch(() => {});
                setPdfBusy("");
              }}
            >
              取消监听
            </button>
          )}
          {/^https?:\/\//i.test(version.url) && (
            <button
              type="button"
              className="btn-outline sm"
              onClick={() =>
                window.desktop
                  ?.campusOpenExternal?.(version.url)
                  .catch((e: any) => tell(e.message || "打开失败"))
              }
              title="在系统浏览器（Edge/Chrome）中通过 EasyConnect 直接打开原文"
            >
              原文页面 <ExternalLink size={13} />
            </button>
          )}
          {/^https?:\/\//i.test(version.pdf) && (
            <a
              className="btn-outline sm"
              href={version.pdf}
              target="_blank"
              rel="noreferrer"
            >
              PDF 原文 <ExternalLink size={13} />
            </a>
          )}
          <div className="topic-assign-wrap">
            <button
              type="button"
              className="btn-outline sm"
              onClick={() => setTopicPickerOpen((v) => !v)}
            >
              <Tag size={13} /> 归类主题 ({detail.tags.length})
            </button>
            {topicPickerOpen && (
              <div className="topic-popover">
                <div className="muted-xs mb-1">勾选论文所属主题（可多选）</div>
                {topics.map((t) => (
                  <label className="popover-check" key={t.id}>
                    <input
                      type="checkbox"
                      checked={detail.tags.includes(t.id)}
                      onChange={() => toggleTopicMembership(t.id)}
                    />
                    <span className="truncate">{t.name}</span>
                  </label>
                ))}
                {!topics.length && (
                  <div className="muted-xs">请先在左侧新建论文主题</div>
                )}
              </div>
            )}
          </div>
          {detail.versions.length > 1 && (
            <select
              aria-label="切换版本"
              className="compact-select"
              value={version.id}
              onChange={(e) => {
                setEid(+e.target.value);
                setPreview(null);
              }}
            >
              {detail.versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {EDITION_TYPES[v.kind]} · {v.public_date || "无日期"} ·{" "}
                  {v.provider}
                </option>
              ))}
            </select>
          )}
        </div>

        {(detail.tags.length > 0 || detail.concepts.length > 0) && (
          <div className="concept-row">
            {detail.tags.map((tid) => {
              const t = topics.find((x) => x.id === tid);
              return t ? (
                <span key={"t-" + tid} className="pill xs accent">
                  {t.name}
                </span>
              ) : null;
            })}
            {detail.concepts.slice(0, 4).map((c) => (
              <span key={c} className="tag-chip">
                {c}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="detail-tabs">
        <button
          type="button"
          className={tab === "review" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("review")}
        >
          <Sparkles size={14} /> AI 精读总结
        </button>
        <button
          type="button"
          className={tab === "abstract" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("abstract")}
        >
          <FileText size={14} /> 摘要与版本
        </button>
        <button
          type="button"
          className={tab === "citations" ? "tab-btn on" : "tab-btn"}
          onClick={() => {
            setTab("citations");
            if (!graph && !graphLoading) loadGraph();
          }}
        >
          <GitFork size={14} /> 引文脉络
        </button>
        <button
          type="button"
          className={tab === "note" ? "tab-btn on" : "tab-btn"}
          onClick={() => setTab("note")}
        >
          <NotebookPen size={14} /> 阅读笔记{detail.note ? " ·" : ""}
        </button>
      </div>

      <div
        className="detail-scroll"
        onScroll={() => setSelPopup(null)}
      >
        {busy && (
          <div className="inline-status">
            <RefreshCw size={15} className="spin" /> {busy}
          </div>
        )}
        {err && (
          <div className="alert-warn" role="alert">
            {err}
          </div>
        )}

        {tab === "review" && (
          <div className="stack-md">
            <div className="action-strip">
              {version.has_cached_pdf ? (
                <>
                  <button
                    type="button"
                    className="btn-primary sm"
                    disabled={!!busy}
                    onClick={() => runAI("cached_pdf", true)}
                    title="直接读取已下载缓存的本地 PDF 全文进行深度精读与四维打分"
                  >
                    <Sparkles size={14} /> AI 全文精读总结（已缓存 PDF）
                  </button>
                  <button
                    type="button"
                    className="btn-outline sm"
                    disabled={!!busy || (version.abstract || "").trim().length < 100}
                    onClick={() => runAI("abstract")}
                  >
                    摘要速评
                  </button>
                  <button
                    type="button"
                    className="btn-ghost sm"
                    disabled={!!busy}
                    onClick={() => runAI("pdf")}
                  >
                    <FileText size={14} /> 换用其他 PDF
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-primary sm"
                    disabled={!!busy || (version.abstract || "").trim().length < 100}
                    onClick={() => runAI("abstract")}
                  >
                    <Sparkles size={14} /> 摘要初评
                  </button>
                  {version.edition_key.startsWith("arxiv:") && (
                    <button
                      type="button"
                      className="btn-outline sm"
                      disabled={!!busy}
                      onClick={() => runAI("arxiv")}
                    >
                      精读 arXiv 全文
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-outline sm"
                    disabled={!!busy}
                    onClick={() => runAI("pdf")}
                  >
                    <FileText size={14} /> 选择本地 PDF 精读
                  </button>
                </>
              )}
              {assessments.length > 1 && (
                <select
                  className="compact-select ml-auto"
                  value={currentReview?.id}
                  onChange={(e) => setReviewId(+e.target.value)}
                >
                  {assessments.map((r) => (
                    <option key={r.id} value={r.id}>
                      #{r.id} · {r.level} · {r.model}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {preview && (
              <SendPreview
                value={preview}
                busy={!!busy}
                cancel={() => setPreview(null)}
                submit={() => runAI(preview.mode, true)}
              />
            )}

            {currentReview ? (
              <div className="review-sheet">
                <div className="score-banner">
                  <div className="score-total">
                    <div className="score-num tabular">
                      {currentReview.data.score}
                    </div>
                    <div>
                      <div className="fw-600">{currentReview.level}</div>
                      {currentReview.quality && (
                        <span className="pill good mt-1">
                          {currentReview.quality}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="score-bars">
                    {Object.keys(SCORE_LABELS).map((k) => {
                      const val = currentReview.data.scores?.[k] ?? 0;
                      return (
                        <div className="score-bar-item" key={k}>
                          <div className="row-between muted-xs">
                            <span>{SCORE_LABELS[k]}</span>
                            <strong className="tabular">{val}/10</strong>
                          </div>
                          <div className="bar-track">
                            <div
                              className="bar-fill"
                              style={{ width: `${val * 10}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="summary-callout">
                  <div className="section-kicker">核心总结</div>
                  <p>{currentReview.data.summary}</p>
                </div>

                {currentReview.data.structured &&
                  Object.keys(currentReview.data.structured).length > 0 && (
                    <div className="structured-grid">
                      {currentReview.data.structured.problem && (
                        <div className="struct-cell">
                          <span>核心痛点</span>
                          <p>{currentReview.data.structured.problem}</p>
                        </div>
                      )}
                      {currentReview.data.structured.core_idea && (
                        <div className="struct-cell">
                          <span>核心思路</span>
                          <p>{currentReview.data.structured.core_idea}</p>
                        </div>
                      )}
                      {currentReview.data.structured.key_metrics && (
                        <div className="struct-cell">
                          <span>关键指标</span>
                          <p>{currentReview.data.structured.key_metrics}</p>
                        </div>
                      )}
                      {currentReview.data.structured.open_gap && (
                        <div className="struct-cell">
                          <span>主要局限 / 空白</span>
                          <p>{currentReview.data.structured.open_gap}</p>
                        </div>
                      )}
                    </div>
                  )}

                <div className="prose-block">
                  <h4>方法拆解与主要创新</h4>
                  <p>{currentReview.data.method}</p>
                  <p>{currentReview.data.innovation}</p>
                </div>

                <div className="prose-block">
                  <h4>核实后的实验结果与原文引证</h4>
                  {currentReview.data.experiments?.length ? (
                    currentReview.data.experiments.map(
                      (ex: any, idx: number) => (
                        <div className="quote-card" key={idx}>
                          <div className="quote-finding">{ex.finding}</div>
                          <div className="quote-source">
                            <Quote size={12} />{" "}
                            {ex.source === "A"
                              ? "摘要原文"
                              : `PDF 第 ${ex.source.slice(1)} 页`}
                          </div>
                          <blockquote>{ex.quote}</blockquote>
                        </div>
                      ),
                    )
                  ) : (
                    <p className="muted-sm">
                      摘要阶段未定位到可核实定量实验，建议导入全文 PDF 精读。
                    </p>
                  )}
                  {currentReview.data.evidence?.length > 0 && (
                    <details className="collapsible">
                      <summary>
                        方法原文依据 ({currentReview.data.evidence.length} 条)
                      </summary>
                      {currentReview.data.evidence.map(
                        (ev: any, idx: number) => (
                          <div className="quote-card" key={idx}>
                            <div className="quote-source">
                              {ev.source === "A"
                                ? "摘要"
                                : `PDF 第 ${ev.source.slice(1)} 页`}
                            </div>
                            <blockquote>{ev.quote}</blockquote>
                          </div>
                        ),
                      )}
                    </details>
                  )}
                </div>

                <div className="prose-block">
                  <h4>局限性与可改进点</h4>
                  <p>{currentReview.data.limitations}</p>
                  <p className="highlight-box">
                    <strong>延伸思路：</strong>
                    {currentReview.data.improvements}
                  </p>
                </div>

                <details className="collapsible">
                  <summary>评分依据与库内对照前作</summary>
                  <p className="muted-sm">{currentReview.data.rationale}</p>
                  {(currentReview.data.prior || []).map(
                    (pr: any, idx: number) => (
                      <div className="mini-card" key={idx}>
                        <strong>
                          B{idx + 1} · {pr.title}
                        </strong>
                        <div className="muted-xs">
                          {pr.year} · {pr.id}
                        </div>
                        <p className="muted-xs mt-1">{pr.abstract}</p>
                      </div>
                    ),
                  )}
                </details>

                {currentReview.data.code?.length > 0 && (
                  <div className="prose-block">
                    <h4>论文代码仓库</h4>
                    {currentReview.data.code.map((url: string) => (
                      <div className="kv-row" key={url}>
                        <a href={url} target="_blank" rel="noreferrer">
                          {url} ↗
                        </a>
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => checkCode(url)}
                        >
                          {codeChecks[url] || "核验 GitHub 状态"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="muted-xs">
                  模型：{currentReview.model} ·{" "}
                  {fmtTime(currentReview.created)}
                  {currentReview.usage?.total_tokens
                    ? ` · ${currentReview.usage.total_tokens} tokens`
                    : ""}
                </div>
              </div>
            ) : (
              <div className="empty-card">
                <Sparkles size={24} />
                <p>
                  {version.has_cached_pdf
                    ? "该论文已下载本地 PDF，点击上方「AI 全文精读总结（已缓存 PDF）」即可直接深度分析并生成多维推荐分。"
                    : "尚未生成 AI 精读总结，点击上方按钮分析，或在后台自动总结队列中等待完成。"}
                </p>
              </div>
            )}
          </div>
        )}

        {tab === "abstract" && (
          <div className="stack-md">
            <div className="prose-block">
              <h4>原文摘要</h4>
              <p className="abstract-text">
                {version.abstract ||
                  "当前数据源未提供公开摘要，请点击上方原文链接查看或导入 PDF 精读。"}
              </p>
            </div>
            <div className="prose-block">
              <h4>已归并版本 ({detail.versions.length})</h4>
              {detail.versions.map((v) => (
                <button
                  type="button"
                  key={v.id}
                  className={
                    "version-item" + (v.id === version.id ? " active" : "")
                  }
                  onClick={() => setEid(v.id)}
                >
                  <div>
                    <div className="fw-600">
                      {EDITION_TYPES[v.kind]} · {v.venue || v.provider}
                    </div>
                    <div className="muted-xs tabular">
                      {v.edition_key} · {fmtDate(v.public_date)} · 被引{" "}
                      {v.citations}
                    </div>
                  </div>
                  {v.id === version.id && <Check size={16} />}
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === "citations" && (
          <div className="stack-md">
            <div className="row-between">
              <span className="muted-sm">
                通过 OpenAlex 引文网络顺藤摸瓜，一键把重要参考文献或后续高引工作收入当前主题。
              </span>
              <button
                type="button"
                className="btn-outline sm"
                disabled={graphLoading}
                onClick={loadGraph}
              >
                <RefreshCw
                  size={13}
                  className={graphLoading ? "spin" : ""}
                />{" "}
                刷新
              </button>
            </div>
            {graphLoading && (
              <div className="inline-status">
                <RefreshCw size={14} className="spin" /> 正在查询 OpenAlex 引文图谱…
              </div>
            )}
            {graph && (
              <>
                <div className="prose-block">
                  <h4>施引高影响后续工作 ({graph.cited_by.length})</h4>
                  {!graph.cited_by.length && (
                    <p className="muted-sm">暂无 OpenAlex 施引记录。</p>
                  )}
                  {graph.cited_by.map((item: any) => (
                    <div className="citation-card" key={item.key}>
                      <div className="citation-main">
                        <div className="fw-600">{item.title}</div>
                        <div className="muted-xs tabular">
                          {item.venue || "OpenAlex"} · {fmtDate(item.date)} ·
                          被引 {item.citations}
                        </div>
                      </div>
                      {item.in_library ? (
                        <button
                          type="button"
                          className="btn-ghost xs"
                          onClick={() =>
                            item.work_id && onOpenPaper(item.work_id)
                          }
                        >
                          已在库中
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn-outline xs"
                          onClick={() => importRelated(item)}
                        >
                          <Plus size={12} /> 导入
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="prose-block">
                  <h4>关键前置参考文献 ({graph.references.length})</h4>
                  {!graph.references.length && (
                    <p className="muted-sm">暂无公开参考文献记录。</p>
                  )}
                  {graph.references.map((item: any) => (
                    <div className="citation-card" key={item.key}>
                      <div className="citation-main">
                        <div className="fw-600">{item.title}</div>
                        <div className="muted-xs tabular">
                          {item.venue || "OpenAlex"} · {fmtDate(item.date)} ·
                          被引 {item.citations}
                        </div>
                      </div>
                      {item.in_library ? (
                        <span className="pill xs subtle">已在库中</span>
                      ) : (
                        <button
                          type="button"
                          className="btn-outline xs"
                          onClick={() => importRelated(item)}
                        >
                          <Plus size={12} /> 导入
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {tab === "note" && (
          <form className="stack-md" onSubmit={saveNote}>
            <div className="row-between">
              <label className="field-inline">
                <span>阅读进度</span>
                <select
                  value={noteState}
                  onChange={(e) => setNoteState(e.target.value)}
                >
                  {READ_STATES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              {detail.note_updated && (
                <span className="muted-xs tabular">
                  上次更新：{fmtTime(detail.note_updated)}
                </span>
              )}
            </div>
            <textarea
              rows={12}
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="自由记录你的阅读笔记、公式推导要点、值得复现的细节或疑问（支持 Markdown 纯文本，本地自动持久化）…"
            />
            <div>
              <button
                type="submit"
                className="btn-primary sm"
                disabled={noteSaving}
              >
                {noteSaving ? "保存中…" : "保存阅读笔记"}
              </button>
            </div>
          </form>
        )}
      </div>

      {selPopup && (() => {
        const p = clampPopupCoords(selPopup.anchor, 320, 40);
        return (
          <div
            className="selection-popover is-fixed"
            style={{ left: p.left, top: p.top }}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="btn-primary xs"
              onClick={() => {
                const cur = selPopup;
                setSelPopup(null);
                setTranslateBox({
                  text: cur.text,
                  mode: "translate",
                  anchor: cur.anchor,
                });
              }}
            >
              <Languages size={12} /> 翻译
            </button>
            <button
              type="button"
              className="btn-outline xs"
              onClick={() => {
                const cur = selPopup;
                setSelPopup(null);
                setTranslateBox({
                  text: cur.text,
                  mode: "explain",
                  anchor: cur.anchor,
                });
              }}
            >
              <Sparkles size={12} /> 精讲
            </button>
            <button
              type="button"
              className="btn-outline xs"
              onClick={() => {
                const txt = selPopup.text;
                setSelPopup(null);
                onOpenReader(detail.id, version.id, txt);
              }}
            >
              去阅读器提问
            </button>
            <button
              type="button"
              className="btn-ghost xs"
              title="复制"
              onClick={() => {
                navigator.clipboard?.writeText(selPopup.text);
                setSelPopup(null);
                tell("已复制选中文本");
              }}
            >
              <Copy size={12} />
            </button>
          </div>
        );
      })()}

      {translateBox && (
        <SelectionTranslateCard
          sourceText={translateBox.text}
          initialMode={translateBox.mode}
          anchor={translateBox.anchor}
          workId={detail.id}
          editionId={version.id}
          modelOptions={agentConfig?.model_options}
          onClose={() => setTranslateBox(null)}
          onFollowUp={(source) => {
            setTranslateBox(null);
            onOpenReader(detail.id, version.id, source);
          }}
          onSaveToNote={saveDetailTranslationToNote}
          tell={tell}
        />
      )}
    </div>
  );
}
