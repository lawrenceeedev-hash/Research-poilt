import React, { useState } from "react";
import {
  GitBranch,
  GraduationCap,
  Rss,
  Globe,
  BookOpen,
  UserCheck,
} from "lucide-react";
import { Modal } from "./Modal";
import { Topic, TopicTracker, TrackerKind } from "../types";

const PLATFORMS: {
  kind: TrackerKind;
  label: string;
  desc: string;
  placeholder: string;
  icon: any;
}[] = [
  {
    kind: "github",
    label: "GitHub 组织 / 专家 / 仓库",
    desc: "自动拉取最新开源仓库、Star 与 Releases",
    placeholder: "例如：stanford-sep 或 owner/repo 或完整 GitHub 链接",
    icon: GitBranch,
  },
  {
    kind: "scholar",
    label: "学者追踪 (OpenAlex / ORCID)",
    desc: "自动获取学者主页指标与最新发表论文，一键入库",
    placeholder: "例如：专家英文名、ORCID (0000-0002-...) 或 OpenAlex ID",
    icon: GraduationCap,
  },
  {
    kind: "researchgate",
    label: "ResearchGate 主页 / 课题组",
    desc: "归档直达卡片，可并联 OpenAlex 学者自动追新论文",
    placeholder: "https://www.researchgate.net/profile/... 或 /lab/...",
    icon: UserCheck,
  },
  {
    kind: "google_scholar",
    label: "Google Scholar 学者主页",
    desc: "归档直达卡片，可并联 OpenAlex 学者自动追新论文",
    placeholder: "https://scholar.google.com/citations?user=...",
    icon: BookOpen,
  },
  {
    kind: "homepage",
    label: "课题组 / 实验室 / 专家主页",
    desc: "自动探测站点 RSS 订阅与页面正文更新",
    placeholder: "https://sep.stanford.edu/ 或个人学术主页网址",
    icon: Globe,
  },
  {
    kind: "rss",
    label: "RSS / Atom 科研动态源",
    desc: "支持实验室博客、期刊 TOC、arXiv、HuggingFace Feed",
    placeholder: "https://.../feed.xml 或 atom.xml",
    icon: Rss,
  },
];

export function TrackerModal({
  editing,
  defaultTopicId,
  topics,
  busy,
  close,
  onSave,
}: {
  editing: TopicTracker | null;
  defaultTopicId: number | null;
  topics: Topic[];
  busy: boolean;
  close: () => void;
  onSave: (payload: any) => Promise<void>;
}) {
  const [kind, setKind] = useState<TrackerKind>(editing?.kind || "github");
  const [name, setName] = useState(editing?.name || "");
  const [target, setTarget] = useState(editing?.target || "");
  const [feedId, setFeedId] = useState<string>(
    editing?.feed_id
      ? String(editing.feed_id)
      : defaultTopicId
        ? String(defaultTopicId)
        : topics[0]
          ? String(topics[0].id)
          : "",
  );
  const [scholarQuery, setScholarQuery] = useState(
    editing?.scholar_query || "",
  );
  const [note, setNote] = useState(editing?.note || "");

  const currentMeta =
    PLATFORMS.find((p) => p.kind === kind) || PLATFORMS[0];
  const needsLinkedScholar =
    kind === "researchgate" ||
    kind === "google_scholar" ||
    kind === "homepage";

  return (
    <Modal
      title={editing ? "编辑关注动态" : "关注专家 / 课题组 / 科研站点"}
      subtitle="将关注对象归属到指定论文主题，自动汇聚 GitHub 开源动态、学者新论文与科研博客更新。"
      wide
      close={close}
    >
      <form
        className="stack-md"
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave({
            op: editing ? "update" : "create",
            id: editing?.id,
            kind,
            name,
            target,
            feed_id: feedId ? Number(feedId) : null,
            scholar_query: scholarQuery,
            note,
            fetch_now: !editing,
          });
        }}
      >
        <div className="platform-grid">
          {PLATFORMS.map((p) => {
            const Icon = p.icon;
            return (
              <button
                type="button"
                key={p.kind}
                className={
                  "platform-card" + (kind === p.kind ? " active" : "")
                }
                onClick={() => setKind(p.kind)}
              >
                <Icon size={16} />
                <div className="min-w-0">
                  <div className="fw-600">{p.label}</div>
                  <div className="muted-xs">{p.desc}</div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="two-col">
          <label className="field-label">
            <span>显示名称（课题组或专家名）*</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：Stanford SEP / Tariq Alkhalifah"
            />
          </label>
          <label className="field-label">
            <span>归属论文主题</span>
            <select
              value={feedId}
              onChange={(e) => setFeedId(e.target.value)}
            >
              <option value="">全局（不限主题）</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="field-label">
          <span>目标链接 / 账号 / 标识 *</span>
          <input
            required
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={currentMeta.placeholder}
          />
        </label>

        {needsLinkedScholar && (
          <label className="field-label">
            <span>
              并联自动追新论文（可选：填该专家英文名或 ORCID，通过 OpenAlex 自动同步新论文）
            </span>
            <input
              value={scholarQuery}
              onChange={(e) => setScholarQuery(e.target.value)}
              placeholder="例如：Tariq Alkhalifah 或 0000-0001-xxxx-xxxx"
            />
          </label>
        )}

        <label className="field-label">
          <span>备注（可选）</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：物理引导地震成像核心团队，重点关注开源代码"
          />
        </label>

        <div className="row-actions">
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? "正在保存并拉取…" : editing ? "保存修改" : "添加并立即拉取动态"}
          </button>
          <button type="button" className="btn-ghost" onClick={close}>
            取消
          </button>
        </div>
      </form>
    </Modal>
  );
}
