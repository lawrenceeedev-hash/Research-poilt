import React, { useEffect, useState } from "react";
import {
  Library,
  Sparkles,
  Award,
  Bookmark,
  CircleDot,
  Folder,
  FolderOpen,
  FolderPlus,
  ChevronRight,
  ChevronDown,
  Plus,
  Pencil,
  Trash2,
  Globe,
  RefreshCw,
  Settings,
  Sun,
  Moon,
  Activity,
  Inbox,
  Download,
} from "lucide-react";
import { SmartView, Topic } from "../types";

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

export function TopicSidebar({
  topics,
  selectedTopicId,
  smartView,
  globalCounts,
  syncRunning,
  queueCount,
  batch,
  onSelectSmart,
  onSelectTopic,
  onCreateTopic,
  onEditTopic,
  onDeleteTopic,
  onOpenSearch,
  onOpenTasks,
  onOpenSettings,
  onNotify,
}: {
  topics: Topic[];
  selectedTopicId: number | null;
  smartView: SmartView;
  globalCounts: Record<string, number>;
  syncRunning: boolean;
  queueCount: number;
  batch: any;
  onSelectSmart: (v: SmartView) => void;
  onSelectTopic: (tid: number) => void;
  onCreateTopic: (parentId?: number | null) => void;
  onEditTopic: (topic: Topic) => void;
  onDeleteTopic: (topic: Topic) => void;
  onOpenSearch: () => void;
  onOpenTasks: () => void;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
}) {
  const [dark, setDark] = useState(darkQuery.matches);
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});

  const chooseTheme = async (choice: "light" | "dark") => {
    try {
      if (!(await window.desktop?.setTheme(choice))) {
        onNotify("主题已切换，但未能保存偏好");
      }
    } catch {
      onNotify("主题切换失败");
    }
  };

  useEffect(() => {
    const sync = () => setDark(darkQuery.matches);
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.ctrlKey &&
        e.shiftKey &&
        !e.altKey &&
        e.code === "KeyL" &&
        !e.repeat
      ) {
        e.preventDefault();
        chooseTheme(darkQuery.matches ? "light" : "dark");
      }
    };
    darkQuery.addEventListener("change", sync);
    window.addEventListener("keydown", shortcut);
    return () => {
      darkQuery.removeEventListener("change", sync);
      window.removeEventListener("keydown", shortcut);
    };
  }, []);

  const childrenMap = new Map<number | null, Topic[]>();
  for (const t of topics) {
    const pid =
      t.parent_id && topics.some((x) => x.id === t.parent_id)
        ? t.parent_id
        : null;
    const arr = childrenMap.get(pid) || [];
    arr.push(t);
    childrenMap.set(pid, arr);
  }

  const renderTree = (parentId: number | null, depth = 0): React.ReactNode => {
    const list = childrenMap.get(parentId) || [];
    return list.map((t) => {
      const kids = childrenMap.get(t.id) || [];
      const hasKids = kids.length > 0;
      const isCollapsed = !!collapsed[t.id];
      const active = selectedTopicId === t.id;
      return (
        <div key={t.id} className="tree-branch">
          <div
            className={"tree-row" + (active ? " active" : "")}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => onSelectTopic(t.id)}
          >
            <button
              type="button"
              className="tree-chevron"
              aria-label={isCollapsed ? "展开子主题" : "折叠子主题"}
              style={{ visibility: hasKids ? "visible" : "hidden" }}
              onClick={(e) => {
                e.stopPropagation();
                setCollapsed((p) => ({ ...p, [t.id]: !p[t.id] }));
              }}
            >
              {isCollapsed ? (
                <ChevronRight size={13} />
              ) : (
                <ChevronDown size={13} />
              )}
            </button>
            <span
              className="tree-folder-icon"
              style={t.color ? { color: t.color } : undefined}
            >
              {active || (hasKids && !isCollapsed) ? (
                <FolderOpen size={15} />
              ) : (
                <Folder size={15} />
              )}
            </span>
            <span className="tree-name truncate" title={t.name}>
              {t.name}
            </span>
            <span className="tree-badges">
              {t.unread_tracker > 0 && (
                <span
                  className="dot-badge"
                  title={`${t.unread_tracker} 条未读动态`}
                />
              )}
              <em className="tree-count tabular">{t.paper_count}</em>
            </span>
            <div
              className="tree-actions"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="icon-btn xxs"
                title="新建子主题"
                onClick={() => onCreateTopic(t.id)}
              >
                <FolderPlus size={12} />
              </button>
              <button
                type="button"
                className="icon-btn xxs"
                title="编辑主题"
                onClick={() => onEditTopic(t)}
              >
                <Pencil size={12} />
              </button>
              <button
                type="button"
                className="icon-btn xxs"
                title="删除主题（保留论文）"
                onClick={() => onDeleteTopic(t)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
          {hasKids && !isCollapsed && renderTree(t.id, depth + 1)}
        </div>
      );
    });
  };

  const batchActive = batch?.id && batch.state !== "finished";
  const batchDone = batchActive
    ? batch.items.length - batch.counts.working - batch.counts.queued
    : 0;
  const totalPapers = globalCounts.all || 0;
  const reviewedPapers = globalCounts.reviewed || 0;

  return (
    <aside className="z-sidebar">
      <div className="z-brand">
        <div className="brand-mark">RP</div>
        <div className="min-w-0">
          <div className="brand-title">ResearchPilot</div>
          <div className="brand-sub">主题文献与 AI 精读库</div>
        </div>
      </div>

      <button
        type="button"
        className="sidebar-search-btn"
        onClick={onOpenSearch}
      >
        <Globe size={14} />
        <span>在线检索 / 导入经典</span>
      </button>

      <div className="z-section">
        <div className="z-section-label">文献视图</div>
        {[
          ["all", "全部论文", Library, globalCounts.all],
          ["must_read", "重点推荐", Sparkles, globalCounts.must_read],
          ["classic", "高引经典", Award, globalCounts.classic],
          ["fav", "我的收藏", Bookmark, globalCounts.fav],
          ["unread", "未读论文", CircleDot, globalCounts.unread],
          ["undownloaded", "未下载 PDF", Download, globalCounts.undownloaded],
          ["unclassified", "未归类文献", Inbox, undefined],
        ].map(([key, label, IconComp, cnt]: any) => {
          const active = selectedTopicId === null && smartView === key;
          const Icon = IconComp;
          return (
            <button
              type="button"
              key={key}
              className={"z-nav-item" + (active ? " active" : "")}
              onClick={() => onSelectSmart(key as SmartView)}
            >
              <Icon size={15} />
              <span className="truncate">{label}</span>
              {cnt !== undefined && (
                <em className="tree-count tabular">{cnt}</em>
              )}
            </button>
          );
        })}
      </div>

      <div className="z-topics-wrap">
        <div className="z-section-head">
          <span className="z-section-label">我的论文主题</span>
          <button
            type="button"
            className="icon-btn xs"
            title="新建论文主题"
            onClick={() => onCreateTopic(null)}
          >
            <Plus size={14} />
          </button>
        </div>
        <div className="z-tree">
          {renderTree(null)}
          {!topics.length && (
            <button
              type="button"
              className="z-nav-item muted"
              onClick={() => onCreateTopic(null)}
            >
              <Plus size={14} />
              <span>创建第一个主题区</span>
            </button>
          )}
        </div>
      </div>

      <div className="z-bottom">
        <button
          type="button"
          className={
            "task-capsule" + (syncRunning || batchActive ? " live" : "")
          }
          onClick={onOpenTasks}
        >
          {syncRunning || batchActive ? (
            <RefreshCw size={13} className="spin" />
          ) : (
            <Activity size={13} />
          )}
          <span className="truncate">
            {syncRunning
              ? "正在每日更新文献…"
              : batchActive
                ? `AI 自动总结 ${batchDone}/${batch.items.length}`
                : queueCount > 0
                  ? `${queueCount} 篇待初评`
                  : totalPapers > 0
                    ? `AI 已总结 ${reviewedPapers}/${totalPapers} 篇`
                    : "后台任务与批量精读"}
          </span>
        </button>

        <button
          type="button"
          className="z-nav-item"
          onClick={onOpenSettings}
        >
          <Settings size={15} />
          <span>AI 模型与系统设置</span>
        </button>

        <div
          className="theme-switch"
          role="group"
          aria-label="外观主题"
          title="切换主题 Ctrl+Shift+L"
        >
          <button
            type="button"
            aria-pressed={!dark}
            onClick={() => chooseTheme("light")}
          >
            <Sun size={13} />
            浅色
          </button>
          <button
            type="button"
            aria-pressed={dark}
            onClick={() => chooseTheme("dark")}
          >
            <Moon size={13} />
            暗色
          </button>
        </div>
      </div>
    </aside>
  );
}
