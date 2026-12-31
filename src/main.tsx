import React, { useEffect, useState, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { BootstrapData, SmartView, Topic, TopicTracker } from "./types";
import { TopicSidebar } from "./components/TopicSidebar";
import { TopicFeedPane } from "./components/TopicFeedPane";
import { PaperDetailPane } from "./components/PaperDetailPane";
import { PaperReaderView } from "./components/PaperReaderView";
import { TopicModal } from "./components/TopicModal";
import { TrackerModal } from "./components/TrackerModal";
import { SearchModal } from "./components/SearchModal";
import { SettingsModal } from "./components/SettingsModal";
import { TaskDrawer } from "./components/TaskDrawer";

const EMPTY_BOOT: BootstrapData = {
  profile: {
    id: 1,
    preset_key: "seismic_ai",
    name: "智能地震勘探处理",
    description: "",
    focus_keywords: [],
    method_keywords: [],
    core_venues: [],
    prompt_context: "",
    ingest_mode: "direct",
    updated: "",
  },
  presets: [],
  topics: [],
  sync: [],
  home: "",
};

function App() {
  const [boot, setBoot] = useState<BootstrapData>(EMPTY_BOOT);
  const [ai, setAI] = useState<any>(null);
  const [status, setStatus] = useState<any>({});
  const [globalCounts, setGlobalCounts] = useState<Record<string, number>>({});

  const [selectedTopicId, setSelectedTopicId] = useState<number | null>(null);
  const [smartView, setSmartView] = useState<SmartView>("all");
  const [selectedPaperId, setSelectedPaperId] = useState<number | null>(null);
  const [selectedEditionId, setSelectedEditionId] = useState<
    number | undefined
  >(undefined);
  const [readerTarget, setReaderTarget] = useState<{
    workId: number;
    editionId?: number;
    initialQuote?: string;
  } | null>(null);
  const [expanded, setExpanded] = useState(false);

  const [topicModal, setTopicModal] = useState<{
    editing: Topic | null;
    parentId: number | null;
  } | null>(null);
  const [trackerModal, setTrackerModal] = useState<{
    editing: TopicTracker | null;
    topicId: number | null;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");

  const tell = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? "" : t)), 4200);
  }, []);

  const refreshAll = useCallback(async () => {
    const [b, a, countsRes] = await Promise.all([
      api<BootstrapData>("bootstrap"),
      api("ai"),
      api<any>("papers?topic=0&limit=1"),
    ]);
    setBoot(b);
    setAI(a);
    setGlobalCounts(countsRes.counts || {});
    setSelectedTopicId((old) =>
      old && b.topics.some((t) => t.id === old) ? old : null,
    );
  }, []);

  useEffect(() => {
    refreshAll().catch((e) => tell(e.message));
    let gen = -1;
    let last = "";
    let running = false;
    const poll = async () => {
      try {
        const s = await api<any>("status");
        setStatus(s);
        if (gen !== s.aiRevision || last !== s.last || running !== s.running) {
          await refreshAll();
          if (!s.running && running && (s.query || s.mode === "classics")) {
            tell(`检索完成，共入库 ${s.result?.length || 0} 篇论文`);
          }
          gen = s.aiRevision;
        }
        last = s.last;
        running = s.running;
      } catch {
        tell("本地服务连接中断，请重新启动 ResearchPilot");
      }
    };
    poll();
    const timer = setInterval(poll, 2500);
    return () => clearInterval(timer);
  }, [refreshAll, tell]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "f") {
        e.preventDefault();
        setExpanded((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const selectedTopic =
    boot.topics.find((t) => t.id === selectedTopicId) || null;

  const triggerSync = useCallback(
    async (
      query = "",
      mode: "normal" | "classics" = "normal",
      topicId = 0,
    ) => {
      setBusy(true);
      try {
        await api("sync", { query, mode, topic_id: topicId });
        setSearchOpen(false);
        tell(
          mode === "classics"
            ? "正在从 OpenAlex 回溯高引经典论文…"
            : query
              ? "正在多源检索公开论文…"
              : "已启动主题同步",
        );
        setStatus(await api("status"));
      } catch (e: any) {
        tell(e.message);
      } finally {
        setBusy(false);
      }
    },
    [tell],
  );

  const saveTopic = async (payload: any) => {
    setBusy(true);
    try {
      const res = await api<{ id: number }>("topics", {
        op: "save",
        ...payload,
      });
      setTopicModal(null);
      tell(payload.id ? "主题已更新" : "主题已创建");
      await refreshAll();
      if (!payload.id && res.id) setSelectedTopicId(res.id);
    } catch (e: any) {
      tell(e.message);
    } finally {
      setBusy(false);
    }
  };

  const deleteTopic = async (topic: Topic) => {
    if (
      !confirm(
        `确定删除主题「${topic.name}」？已收集的论文会继续保留在「全部论文」中。`,
      )
    )
      return;
    try {
      await api("topics", { op: "delete", id: topic.id });
      if (selectedTopicId === topic.id) setSelectedTopicId(null);
      tell("主题已删除");
      await refreshAll();
    } catch (e: any) {
      tell(e.message);
    }
  };

  const saveTracker = async (payload: any) => {
    setBusy(true);
    try {
      const res = await api<any>("trackers", payload);
      setTrackerModal(null);
      if (res.refresh?.error) {
        tell(`已添加关注（${res.refresh.error}）`);
      } else if (res.refresh) {
        tell(`已添加关注并获取 ${res.refresh.total} 条动态`);
      } else {
        tell("关注设置已更新");
      }
      await refreshAll();
    } catch (e: any) {
      tell(e.message);
    } finally {
      setBusy(false);
    }
  };

  const startTopicBatch = async (topicId: number) => {
    try {
      await api("ai", { op: "batch", action: "start", topic_id: topicId });
      tell("已启动当前主题的后台批量 AI 总结");
      setDrawerOpen(true);
      await refreshAll();
    } catch (e: any) {
      tell(e.message);
    }
  };

  return (
    <>
      {readerTarget ? (
        <PaperReaderView
          workId={readerTarget.workId}
          editionId={readerTarget.editionId}
          initialQuote={readerTarget.initialQuote}
          agentConfig={boot.agent_config}
          httpModel={ai?.settings?.model}
          onBack={() => {
            setReaderTarget(null);
            refreshAll();
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          tell={tell}
        />
      ) : (
        <div className={"z-app-shell" + (expanded ? " is-expanded" : "")}>
      {!expanded && (
        <TopicSidebar
          topics={boot.topics}
          selectedTopicId={selectedTopicId}
          smartView={smartView}
          globalCounts={globalCounts}
          syncRunning={!!status.running}
          queueCount={ai?.queue?.length || 0}
          batch={ai?.batch}
          onSelectSmart={(v) => {
            setSelectedTopicId(null);
            setSmartView(v);
          }}
          onSelectTopic={(tid) => setSelectedTopicId(tid)}
          onCreateTopic={(parentId = null) =>
            setTopicModal({ editing: null, parentId })
          }
          onEditTopic={(t) => setTopicModal({ editing: t, parentId: t.parent_id })}
          onDeleteTopic={deleteTopic}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenTasks={() => setDrawerOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onNotify={tell}
        />
      )}

      {!expanded && (
        <TopicFeedPane
          selectedTopic={selectedTopic}
          smartView={smartView}
          topics={boot.topics}
          status={status}
          selectedPaperId={selectedPaperId}
          onSelectPaper={(wid, eid) => {
            setSelectedPaperId(wid);
            setSelectedEditionId(eid);
          }}
          onOpenReader={(wid, eid) =>
            setReaderTarget({ workId: wid, editionId: eid })
          }
          onSyncTopic={(tid, mode = "normal") => triggerSync("", mode, tid)}
          onOpenSearch={() => setSearchOpen(true)}
          onEditTopic={(t) => setTopicModal({ editing: t, parentId: t.parent_id })}
          onStartTopicBatch={startTopicBatch}
          onAddTracker={(tid) => setTrackerModal({ editing: null, topicId: tid })}
          onEditTracker={(tr) =>
            setTrackerModal({ editing: tr, topicId: tr.feed_id })
          }
          onGlobalRefresh={refreshAll}
          tell={tell}
        />
      )}

      <section className="z-detail-col">
        {status.errors?.length > 0 && (
          <details className="inline-global-warn">
            <summary>{status.errors.length} 项同步异常</summary>
            {status.errors.map((err: string, idx: number) => (
              <div key={idx}>{err}</div>
            ))}
          </details>
        )}
        <PaperDetailPane
          workId={selectedPaperId}
          initialEditionId={selectedEditionId}
          topics={boot.topics}
          currentTopicId={selectedTopicId}
          aiSettings={ai?.settings}
          agentConfig={boot.agent_config}
          expanded={expanded}
          onToggleExpand={() => setExpanded((v) => !v)}
          onOpenReader={(wid, eid, initialQuote) =>
            setReaderTarget({ workId: wid, editionId: eid, initialQuote })
          }
          onPaperMutated={refreshAll}
          onOpenPaper={(wid) => {
            setSelectedPaperId(wid);
            setSelectedEditionId(undefined);
          }}
          tell={tell}
        />
      </section>
        </div>
      )}

      {topicModal && (
        <TopicModal
          editing={topicModal.editing}
          defaultParentId={topicModal.parentId}
          topics={boot.topics}
          busy={busy}
          close={() => setTopicModal(null)}
          onSave={saveTopic}
        />
      )}

      {trackerModal && (
        <TrackerModal
          editing={trackerModal.editing}
          defaultTopicId={trackerModal.topicId}
          topics={boot.topics}
          busy={busy}
          close={() => setTrackerModal(null)}
          onSave={saveTracker}
        />
      )}

      {searchOpen && (
        <SearchModal
          busy={busy || !!status.running}
          topics={boot.topics}
          defaultTopicId={selectedTopicId}
          close={() => setSearchOpen(false)}
          onSubmit={(q, mode, tid) => triggerSync(q, mode, tid)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          boot={boot}
          ai={ai}
          close={() => setSettingsOpen(false)}
          onRefresh={refreshAll}
          tell={tell}
        />
      )}

      <TaskDrawer
        open={drawerOpen}
        close={() => setDrawerOpen(false)}
        ai={ai}
        status={status}
        onSync={() => triggerSync("", "normal", selectedTopicId || 0)}
        onRefresh={refreshAll}
        onOpenPaper={(wid, eid) => {
          setSelectedPaperId(wid);
          setSelectedEditionId(eid);
        }}
        onOpenSettings={() => {
          setDrawerOpen(false);
          setSettingsOpen(true);
        }}
        tell={tell}
      />

      {toast && (
        <div role="status" className="toast-pill">
          {toast}
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
