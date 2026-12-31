import React, { useEffect, useState, useCallback } from "react";
import {
  Search,
  X,
  Bookmark,
  RefreshCw,
  Sparkles,
  Award,
  Plus,
  ExternalLink,
  Pencil,
  Trash2,
  GitBranch,
  GraduationCap,
  Rss,
  Globe,
  BookOpen,
  UserCheck,
  Star,
  CheckCheck,
  Layers3,
  FileText,
  FolderOpen,
  FileUp,
} from "lucide-react";
import { api } from "../api";
import {
  PaperListItem,
  SmartView,
  Topic,
  TopicTracker,
  TrackerItem,
  TrackerKind,
} from "../types";
import { EDITION_TYPES, fmtDate, fmtTime } from "../utils";

const SMART_TITLES: Record<SmartView, { title: string; desc: string }> = {
  all: { title: "全部论文", desc: "所有已收录的领域文献，按综合推荐度排序" },
  must_read: {
    title: "重点推荐",
    desc: "高 AI 评分、高被引或命中核心期刊的优先精读论文",
  },
  classic: {
    title: "高引经典",
    desc: "被引次数 ≥ 20 的领域基线与里程碑文献",
  },
  fav: { title: "我的收藏", desc: "星标收藏的常用参考论文" },
  unread: { title: "未读论文", desc: "尚未标记已读的新收集论文" },
  undownloaded: {
    title: "未下载 PDF",
    desc: "尚未缓存本地原文 PDF 的论文，方便按重要度集中下载",
  },
  unclassified: {
    title: "未归类文献",
    desc: "尚未归属到任何主题文件夹的论文，可在右侧快速归类",
  },
};

const KIND_META: Record<
  TrackerKind,
  { label: string; icon: any; cls: string }
> = {
  github: { label: "GitHub", icon: GitBranch, cls: "plat-gh" },
  scholar: { label: "OpenAlex 学者", icon: GraduationCap, cls: "plat-sch" },
  researchgate: { label: "ResearchGate", icon: UserCheck, cls: "plat-rg" },
  google_scholar: { label: "Google Scholar", icon: BookOpen, cls: "plat-gs" },
  homepage: { label: "课题组主页", icon: Globe, cls: "plat-web" },
  rss: { label: "RSS / 博客", icon: Rss, cls: "plat-rss" },
  custom: { label: "科研站点", icon: Globe, cls: "plat-web" },
};

export function TopicFeedPane({
  selectedTopic,
  smartView,
  topics,
  status,
  selectedPaperId,
  onSelectPaper,
  onOpenReader,
  onSyncTopic,
  onOpenSearch,
  onEditTopic,
  onStartTopicBatch,
  onAddTracker,
  onEditTracker,
  onGlobalRefresh,
  tell,
}: {
  selectedTopic: Topic | null;
  smartView: SmartView;
  topics: Topic[];
  status: any;
  selectedPaperId: number | null;
  onSelectPaper: (wid: number, eid?: number) => void;
  onOpenReader: (wid: number, eid?: number) => void;
  onSyncTopic: (topicId: number, mode?: "normal" | "classics") => void;
  onOpenSearch: () => void;
  onEditTopic: (t: Topic) => void;
  onStartTopicBatch: (topicId: number) => void;
  onAddTracker: (topicId: number | null) => void;
  onEditTracker: (tr: TopicTracker) => void;
  onGlobalRefresh: () => Promise<void>;
  tell: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<"papers" | "trackers">("papers");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [sort, setSort] = useState("importance");
  const [filterMode, setFilterMode] = useState("all");
  const [pdfFilter, setPdfFilter] = useState<"all" | "undownloaded" | "downloaded">("all");
  const [limit, setLimit] = useState(40);
  const [papersData, setPapersData] = useState<{
    total: number;
    counts: Record<string, number>;
    items: PaperListItem[];
  }>({ total: 0, counts: {}, items: [] });
  const [papersLoading, setPapersLoading] = useState(false);

  const [trackers, setTrackers] = useState<TopicTracker[]>([]);
  const [trackerItems, setTrackerItems] = useState<TrackerItem[]>([]);
  const [activeTrackerId, setActiveTrackerId] = useState<number>(0);
  const [trackerBusy, setTrackerBusy] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{
    paper: PaperListItem;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const dismiss = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    window.addEventListener("mousedown", dismiss);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", dismiss);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  const openLocalPdfAction = async (
    paper: PaperListItem,
    action: "open" | "reveal",
  ) => {
    setCtxMenu(null);
    try {
      await api("reader/pdf/open", {
        work_id: paper.id,
        edition_id: paper.primary.id,
        action,
      });
    } catch (e: any) {
      tell(e.message || "打开本地 PDF 失败");
    }
  };

  const attachLocalPdfForPaper = async (paper: PaperListItem) => {
    setCtxMenu(null);
    try {
      const path = await window.desktop?.chooseSource?.("document");
      if (!path) return;
      await api("reader/pdf", {
        edition_id: paper.primary.id,
        local_path: path,
      });
      tell("本地 PDF 已关联并缓存");
      await loadPapers();
      await onGlobalRefresh();
    } catch (e: any) {
      tell(e.message || "关联本地 PDF 失败");
    }
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 200);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    setActiveTrackerId(0);
    setLimit(40);
    if (!selectedTopic && smartView === "undownloaded") {
      setPdfFilter("all");
    }
  }, [selectedTopic?.id, smartView]);

  const loadPapers = useCallback(async () => {
    setPapersLoading(true);
    try {
      const topicParam = selectedTopic
        ? selectedTopic.id
        : smartView === "unclassified"
          ? -1
          : 0;
      const tierParam = selectedTopic
        ? filterMode === "reviewed" ||
          filterMode === "unreviewed" ||
          filterMode === "must_read" ||
          filterMode === "classic" ||
          filterMode === "undownloaded" ||
          filterMode === "downloaded"
          ? filterMode
          : "all"
        : smartView === "unclassified"
          ? "all"
          : smartView;
      const kindParam =
        filterMode === "formal" || filterMode === "preprint"
          ? filterMode
          : "all";
      const effectivePdf =
        !selectedTopic && smartView === "undownloaded" ? "undownloaded" : pdfFilter;

      const qs = new URLSearchParams({
        q: debouncedQ,
        topic: String(topicParam),
        tier: tierParam,
        kind: kindParam,
        pdf: effectivePdf,
        sort,
        offset: "0",
        limit: String(limit),
      });
      const res = await api<any>("papers?" + qs.toString());
      setPapersData(res);
      if (
        res.items.length > 0 &&
        (!selectedPaperId ||
          !res.items.some((x: PaperListItem) => x.id === selectedPaperId))
      ) {
        onSelectPaper(res.items[0].id);
      }
    } catch (e: any) {
      tell(e.message);
    } finally {
      setPapersLoading(false);
    }
  }, [
    selectedTopic?.id,
    smartView,
    debouncedQ,
    sort,
    filterMode,
    pdfFilter,
    limit,
    selectedPaperId,
  ]);

  const loadTrackers = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        topic: String(selectedTopic ? selectedTopic.id : 0),
        tracker_id: String(activeTrackerId),
        limit: "80",
      });
      const res = await api<{
        trackers: TopicTracker[];
        items: TrackerItem[];
      }>("trackers?" + qs.toString());
      setTrackers(res.trackers);
      setTrackerItems(res.items);
    } catch (e: any) {
      tell(e.message);
    }
  }, [selectedTopic?.id, activeTrackerId]);

  useEffect(() => {
    loadPapers();
  }, [loadPapers, status?.last, status?.aiRevision]);

  useEffect(() => {
    loadTrackers();
  }, [loadTrackers, status?.aiRevision]);

  // Keyboard J/K/S navigation inside paper list
  useEffect(() => {
    if (subTab !== "papers") return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j" || e.key === "k") {
        if (!papersData.items.length) return;
        e.preventDefault();
        const idx = papersData.items.findIndex((x) => x.id === selectedPaperId);
        const next =
          e.key === "j"
            ? Math.min(papersData.items.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        onSelectPaper(papersData.items[next].id);
      } else if (e.key === "s" && selectedPaperId) {
        e.preventDefault();
        const cur = papersData.items.find((x) => x.id === selectedPaperId);
        if (cur) {
          api("paper/note", { work_id: cur.id, fav: !cur.fav }).then(() => {
            loadPapers();
            onGlobalRefresh();
          });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [subTab, papersData.items, selectedPaperId, loadPapers]);

  const refreshTrackers = async (id = 0) => {
    setTrackerBusy(true);
    try {
      const res = await api<any>("trackers", {
        op: "refresh",
        id: id || undefined,
        topic: selectedTopic ? selectedTopic.id : 0,
      });
      if (id) {
        tell(
          res.error
            ? res.error
            : `已刷新动态，获取 ${res.total} 条（新增 ${res.added} 条）`,
        );
      } else {
        tell(`已刷新 ${res.refreshed} 个关注源`);
      }
      await loadTrackers();
      await onGlobalRefresh();
    } catch (e: any) {
      tell(e.message);
    } finally {
      setTrackerBusy(false);
    }
  };

  const deleteTracker = async (tr: TopicTracker) => {
    if (!confirm(`确定移除关注「${tr.name}」吗？`)) return;
    await api("trackers", { op: "delete", id: tr.id });
    if (activeTrackerId === tr.id) setActiveTrackerId(0);
    tell("已移除关注");
    await loadTrackers();
    await onGlobalRefresh();
  };

  const importPaperFromTracker = async (item: TrackerItem) => {
    try {
      const res = await api<{ work_id: number }>("trackers/import", {
        item_id: item.id,
        topic_id: selectedTopic ? selectedTopic.id : item.feed_id || 0,
      });
      tell("论文已导入当前主题库");
      await loadPapers();
      await loadTrackers();
      await onGlobalRefresh();
      onSelectPaper(res.work_id);
    } catch (e: any) {
      tell(e.message);
    }
  };

  const unreadTrackerCount = trackers.reduce(
    (acc, t) => acc + (t.unread_count || 0),
    0,
  );
  const heading = selectedTopic
    ? {
        title: selectedTopic.name,
        desc:
          selectedTopic.description ||
          (selectedTopic.query
            ? `自动追踪词：${selectedTopic.query}`
            : "手动收集主题文件夹"),
      }
    : SMART_TITLES[smartView];

  const topicMap = new Map(topics.map((t) => [t.id, t]));

  return (
    <section className="z-mid-col">
      <div className="mid-header">
        <div className="row-between">
          <div className="min-w-0">
            <h2 className="mid-title truncate">{heading.title}</h2>
            <div className="muted-xs truncate">{heading.desc}</div>
          </div>
          <div className="row-actions">
            {selectedTopic && (
              <button
                type="button"
                className="icon-btn xs"
                title="编辑当前主题"
                onClick={() => onEditTopic(selectedTopic)}
              >
                <Pencil size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn xs"
              title={
                selectedTopic
                  ? "一键回溯本主题高引经典论文"
                  : "在线检索与经典回溯"
              }
              disabled={status?.running}
              onClick={() =>
                selectedTopic && selectedTopic.query
                  ? onSyncTopic(selectedTopic.id, "classics")
                  : onOpenSearch()
              }
            >
              <Award size={14} />
            </button>
            <button
              type="button"
              className="icon-btn xs"
              title={
                selectedTopic ? "同步本主题新论文" : "同步全部已启用主题"
              }
              disabled={status?.running}
              onClick={() =>
                onSyncTopic(selectedTopic ? selectedTopic.id : 0, "normal")
              }
            >
              <RefreshCw
                size={14}
                className={status?.running ? "spin" : ""}
              />
            </button>
          </div>
        </div>

        <div className="mid-tabs">
          <button
            type="button"
            className={subTab === "papers" ? "tab-btn on" : "tab-btn"}
            onClick={() => setSubTab("papers")}
          >
            <FileText size={13} /> 论文列表 ({papersData.total})
          </button>
          <button
            type="button"
            className={subTab === "trackers" ? "tab-btn on" : "tab-btn"}
            onClick={() => setSubTab("trackers")}
          >
            <Globe size={13} /> 专家与动态 ({trackers.length})
            {unreadTrackerCount > 0 && (
              <span className="pill-mini">{unreadTrackerCount}</span>
            )}
          </button>
        </div>
      </div>

      {subTab === "papers" && (
        <>
          <div className="mid-controls">
            <div className="search-input-wrap">
              <Search size={14} />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="检索当前范围标题、摘要、AI 总结、作者、笔记…"
              />
              {q && (
                <button
                  type="button"
                  className="icon-btn xs"
                  onClick={() => setQ("")}
                >
                  <X size={13} />
                </button>
              )}
            </div>
            <div className="row-between">
              <div className="row-actions">
                <select
                  aria-label="排序方式"
                  className="compact-select"
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                >
                  <option value="importance">综合推荐排序</option>
                  <option value="score">AI 质量分优先</option>
                  <option value="citations">被引次数优先</option>
                  <option value="date">最新发表优先</option>
                </select>
                {(selectedTopic || smartView !== "undownloaded") && (
                  <select
                    aria-label="PDF 下载状态筛选"
                    className="compact-select"
                    value={pdfFilter}
                    onChange={(e) =>
                      setPdfFilter(
                        e.target.value as "all" | "undownloaded" | "downloaded",
                      )
                    }
                  >
                    <option value="all">全部 PDF 状态</option>
                    <option value="undownloaded">
                      未下载
                      {papersData.counts.undownloaded !== undefined
                        ? ` (${papersData.counts.undownloaded})`
                        : ""}
                    </option>
                    <option value="downloaded">
                      已下载
                      {papersData.counts.downloaded !== undefined
                        ? ` (${papersData.counts.downloaded})`
                        : ""}
                    </option>
                  </select>
                )}
                {selectedTopic && (
                  <select
                    aria-label="筛选"
                    className="compact-select"
                    value={filterMode}
                    onChange={(e) => setFilterMode(e.target.value)}
                  >
                    <option value="all">全部形态</option>
                    <option value="must_read">仅看重点推荐</option>
                    <option value="classic">仅看高引经典</option>
                    <option value="reviewed">已 AI 总结</option>
                    <option value="unreviewed">待 AI 总结</option>
                    <option value="formal">仅正式发表</option>
                    <option value="preprint">仅预印本</option>
                  </select>
                )}
              </div>
              {selectedTopic && (papersData.counts.unreviewed || 0) > 0 && (
                <button
                  type="button"
                  className="btn-link"
                  title="对本主题尚未分析的论文启动后台批量 AI 总结"
                  onClick={() => onStartTopicBatch(selectedTopic.id)}
                >
                  <Layers3 size={13} /> 批量 AI 总结 (
                  {papersData.counts.unreviewed})
                </button>
              )}
            </div>
          </div>

          <div
            className="mid-scroll"
            onScroll={() => ctxMenu && setCtxMenu(null)}
          >
            {papersData.items.map((w) => {
              const p = w.primary;
              const selected = w.id === selectedPaperId;
              return (
                <article
                  key={w.id}
                  className={
                    "paper-row-card" + (selected ? " selected" : "")
                  }
                  title="双击进入全屏阅读，右键访问本地 PDF"
                  onClick={() => onSelectPaper(w.id)}
                  onDoubleClick={() => onOpenReader(w.id, p.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onSelectPaper(w.id);
                    const vw = window.innerWidth || 1280;
                    const vh = window.innerHeight || 800;
                    setCtxMenu({
                      paper: w,
                      x: Math.max(8, Math.min(vw - 230, e.clientX)),
                      y: Math.max(8, Math.min(vh - 190, e.clientY)),
                    });
                  }}
                >
                  <div className="paper-row-head">
                    <div className="row-wrap">
                      <span
                        className={
                          "imp-badge tabular " +
                          (w.tier === "must_read"
                            ? "must"
                            : w.tier === "classic"
                              ? "gold"
                              : "")
                        }
                        title="综合推荐指数"
                      >
                        {w.importance}
                      </span>
                      <span className={"pill xs " + p.kind}>
                        {EDITION_TYPES[p.kind] || p.kind}
                      </span>
                      {w.citations > 0 && (
                        <span className="pill xs gold tabular">
                          被引 {w.citations}
                        </span>
                      )}
                      {p.has_cached_pdf && (
                        <span className="pill xs good">PDF</span>
                      )}
                      {p.ai ? (
                        <span
                          className={
                            "pill xs tabular " +
                            (p.ai.quality ? "good" : "accent")
                          }
                        >
                          AI {p.ai.score}
                        </span>
                      ) : (
                        <span className="pill xs subtle">待 AI 总结</span>
                      )}
                      {w.state !== "未读" && (
                        <span className="pill xs subtle">{w.state}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className={"icon-btn xs" + (w.fav ? " is-fav" : "")}
                      title={w.fav ? "取消收藏 (S)" : "收藏 (S)"}
                      onClick={(e) => {
                        e.stopPropagation();
                        api("paper/note", {
                          work_id: w.id,
                          fav: !w.fav,
                        }).then(() => {
                          loadPapers();
                          onGlobalRefresh();
                        });
                      }}
                    >
                      <Bookmark
                        size={14}
                        fill={w.fav ? "currentColor" : "none"}
                      />
                    </button>
                  </div>

                  <h3 className="paper-row-title">{w.title}</h3>

                  {p.ai?.summary ? (
                    <p className="paper-row-summary">{p.ai.summary}</p>
                  ) : p.abstract_preview ? (
                    <p className="paper-row-summary muted">
                      {p.abstract_preview}…
                    </p>
                  ) : null}

                  <div className="paper-row-meta muted-xs">
                    <span className="truncate">
                      {p.venue || p.provider} · {fmtDate(p.public_date)}
                    </span>
                    {!selectedTopic && w.tags.length > 0 && (
                      <span className="topic-mini-tag truncate">
                        {topicMap.get(w.tags[0])?.name || ""}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}

            {!papersData.items.length && !papersLoading && (
              <div className="empty-card">
                <Sparkles size={24} />
                <p className="muted-sm">
                  {selectedTopic
                    ? "该主题下还没有论文。点击右上角同步、回溯高引经典，或从其他论文右侧面板归入本主题。"
                    : "没有匹配的论文，尝试切换视图或点击左侧「在线检索 / 导入经典」。"}
                </p>
              </div>
            )}

            {papersData.items.length < papersData.total && (
              <button
                type="button"
                className="btn-outline wide mt-2"
                onClick={() => setLimit((n) => n + 40)}
              >
                加载更多（剩余 {papersData.total - papersData.items.length} 篇）
              </button>
            )}
          </div>

          {ctxMenu && (
            <div
              className="paper-context-menu"
              style={{ left: ctxMenu.x, top: ctxMenu.y }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {ctxMenu.paper.primary.has_cached_pdf ? (
                <>
                  <button
                    type="button"
                    className="ctx-menu-item"
                    onClick={() => openLocalPdfAction(ctxMenu.paper, "open")}
                  >
                    <ExternalLink size={13} />
                    <span>用系统默认程序打开本地 PDF</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-menu-item"
                    onClick={() => openLocalPdfAction(ctxMenu.paper, "reveal")}
                  >
                    <FolderOpen size={13} />
                    <span>在文件夹中定位本地 PDF</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-menu-item"
                    onClick={() => {
                      const target = ctxMenu.paper;
                      setCtxMenu(null);
                      onOpenReader(target.id, target.primary.id);
                    }}
                  >
                    <BookOpen size={13} />
                    <span>在软件内全屏精读</span>
                  </button>
                  <div className="ctx-menu-sep" />
                  <button
                    type="button"
                    className="ctx-menu-item"
                    onClick={() => attachLocalPdfForPaper(ctxMenu.paper)}
                  >
                    <FileUp size={13} />
                    <span>替换本地 PDF…</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="ctx-menu-item"
                    onClick={() => attachLocalPdfForPaper(ctxMenu.paper)}
                  >
                    <FileUp size={13} />
                    <span>关联本地 PDF…</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-menu-item"
                    onClick={() => {
                      const target = ctxMenu.paper;
                      setCtxMenu(null);
                      onOpenReader(target.id, target.primary.id);
                    }}
                  >
                    <BookOpen size={13} />
                    <span>进入阅读器下载 / 捕获 PDF</span>
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}

      {subTab === "trackers" && (
        <>
          <div className="mid-controls">
            <div className="row-between">
              <button
                type="button"
                className="btn-primary sm"
                onClick={() =>
                  onAddTracker(selectedTopic ? selectedTopic.id : null)
                }
              >
                <Plus size={14} /> 关注专家 / 课题组 / 网站
              </button>
              <div className="row-actions">
                {unreadTrackerCount > 0 && (
                  <button
                    type="button"
                    className="btn-ghost xs"
                    onClick={async () => {
                      await api("trackers", {
                        op: "read",
                        topic: selectedTopic ? selectedTopic.id : 0,
                      });
                      await loadTrackers();
                      await onGlobalRefresh();
                    }}
                  >
                    <CheckCheck size={13} /> 全部已读
                  </button>
                )}
                <button
                  type="button"
                  className="btn-outline sm"
                  disabled={trackerBusy || !trackers.length}
                  onClick={() => refreshTrackers(0)}
                >
                  <RefreshCw
                    size={13}
                    className={trackerBusy ? "spin" : ""}
                  />{" "}
                  刷新动态
                </button>
              </div>
            </div>
          </div>

          <div className="mid-scroll stack-md">
            {trackers.length > 0 && (
              <div className="tracker-cards">
                {activeTrackerId > 0 && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setActiveTrackerId(0)}
                  >
                    ← 查看本主题全部关注源动态
                  </button>
                )}
                {trackers.map((tr) => {
                  const meta = KIND_META[tr.kind] || KIND_META.custom;
                  const Icon = meta.icon;
                  const active = activeTrackerId === tr.id;
                  const openUrl =
                    tr.meta?.profile_url ||
                    (tr.kind === "github"
                      ? `https://github.com/${tr.target}`
                      : /^https?:\/\//i.test(tr.target)
                        ? tr.target
                        : "");
                  return (
                    <div
                      key={tr.id}
                      className={
                        "tracker-card" + (active ? " active" : "")
                      }
                      onClick={() =>
                        setActiveTrackerId(active ? 0 : tr.id)
                      }
                    >
                      <div className="row-between">
                        <div className="row-wrap min-w-0">
                          <span className={"pill xs " + meta.cls}>
                            <Icon size={11} /> {meta.label}
                          </span>
                          <strong className="truncate">{tr.name}</strong>
                          {tr.unread_count > 0 && (
                            <span className="pill-mini">
                              {tr.unread_count}
                            </span>
                          )}
                        </div>
                        <div
                          className="row-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {openUrl && (
                            <a
                              className="icon-btn xs"
                              href={openUrl}
                              target="_blank"
                              rel="noreferrer"
                              title="在浏览器打开主页"
                            >
                              <ExternalLink size={13} />
                            </a>
                          )}
                          <button
                            type="button"
                            className="icon-btn xs"
                            title="立即拉取更新"
                            disabled={trackerBusy}
                            onClick={() => refreshTrackers(tr.id)}
                          >
                            <RefreshCw size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn xs"
                            title="编辑关注"
                            onClick={() => onEditTracker(tr)}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn xs"
                            title="移除关注"
                            onClick={() => deleteTracker(tr)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      <div className="muted-xs truncate mt-1">
                        {tr.note || tr.meta?.bio || tr.meta?.institution || tr.target}
                      </div>
                      {tr.meta?.h_index > 0 && (
                        <div className="muted-xs tabular mt-1">
                          总发文 {tr.meta.works_count} · 总被引{" "}
                          {tr.meta.cited_by_count} · h-index {tr.meta.h_index}
                        </div>
                      )}
                      {tr.meta?.linked_scholar && (
                        <div className="muted-xs tabular mt-1">
                          已并联学者：{tr.meta.linked_scholar.display_name}（总被引{" "}
                          {tr.meta.linked_scholar.cited_by_count}）
                        </div>
                      )}
                      {tr.last_error && (
                        <div className="muted-xs warn-text mt-1">
                          {tr.last_error}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {!trackers.length && (
              <div className="empty-card">
                <Globe size={26} />
                <h3>还没有关注本领域的专家或课题组</h3>
                <p className="muted-sm">
                  点击上方添加 GitHub 课题组/专家仓库、ResearchGate、Google
                  Scholar、OpenAlex 学者或实验室 RSS 博客。
                </p>
              </div>
            )}

            {trackerItems.length > 0 && (
              <div className="stack-xs">
                <div className="z-section-label">最新动态流 ({trackerItems.length})</div>
                {trackerItems.map((it) => (
                  <div
                    key={it.id}
                    className={
                      "feed-item-card" + (!it.is_read ? " unread" : "")
                    }
                  >
                    <div className="row-between muted-xs">
                      <span className="truncate">
                        {!it.is_read && <i className="unread-dot" />}
                        <strong>{it.tracker_name}</strong> ·{" "}
                        {({
                          repo: "GitHub 仓库",
                          release: "版本发布",
                          paper: "新论文",
                          post: "博客/动态",
                          update: "主页更新",
                        } as any)[it.kind] || "动态"}
                      </span>
                      <span className="tabular">
                        {fmtTime(it.published_at)}
                      </span>
                    </div>
                    <div className="fw-600 mt-1">
                      {it.url ? (
                        <a
                          href={it.url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() =>
                            api("trackers", { op: "read", item_id: it.id })
                          }
                        >
                          {it.title} ↗
                        </a>
                      ) : (
                        it.title
                      )}
                    </div>
                    {it.summary && (
                      <p className="paper-row-summary mt-1">{it.summary}</p>
                    )}
                    <div className="row-between mt-2">
                      <div className="row-wrap muted-xs tabular">
                        {it.metrics?.stars !== undefined && (
                          <span className="pill xs subtle">
                            <Star size={11} /> {it.metrics.stars}
                          </span>
                        )}
                        {it.metrics?.language && (
                          <span className="pill xs subtle">
                            {it.metrics.language}
                          </span>
                        )}
                        {it.metrics?.citations !== undefined && (
                          <span className="pill xs gold">
                            被引 {it.metrics.citations}
                          </span>
                        )}
                        {it.metrics?.venue && (
                          <span className="truncate">{it.metrics.venue}</span>
                        )}
                      </div>
                      {it.kind === "paper" && it.payload?.key && (
                        <button
                          type="button"
                          className="btn-outline xs"
                          onClick={() => importPaperFromTracker(it)}
                        >
                          <Plus size={12} /> 导入主题库
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
