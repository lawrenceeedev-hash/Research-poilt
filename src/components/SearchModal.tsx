import React, { useState } from "react";
import { Globe, Award } from "lucide-react";
import { Modal } from "./Modal";
import { Topic } from "../types";

export function SearchModal({
  busy,
  topics,
  defaultTopicId,
  close,
  onSubmit,
}: {
  busy: boolean;
  topics: Topic[];
  defaultTopicId: number | null;
  close: () => void;
  onSubmit: (
    query: string,
    mode: "normal" | "classics",
    topicId: number,
  ) => void;
}) {
  const [mode, setMode] = useState<"normal" | "classics">("normal");
  const [query, setQuery] = useState("");
  const [topicId, setTopicId] = useState<string>(
    defaultTopicId ? String(defaultTopicId) : "",
  );

  return (
    <Modal
      title="在线文献检索与高引经典回溯"
      subtitle="从 OpenAlex / Crossref / arXiv 拉取公开论文，并可直接归类到指定主题区。"
      close={close}
    >
      <div className="mode-cards">
        <button
          type="button"
          className={mode === "normal" ? "mode-card active" : "mode-card"}
          onClick={() => setMode("normal")}
        >
          <Globe size={18} />
          <div>
            <strong>多源前沿检索</strong>
            <div className="muted-xs">
              支持英文关键词、DOI（10.xxx）或 arXiv:编号
            </div>
          </div>
        </button>
        <button
          type="button"
          className={mode === "classics" ? "mode-card active" : "mode-card"}
          onClick={() => setMode("classics")}
        >
          <Award size={18} />
          <div>
            <strong>高引经典回溯</strong>
            <div className="muted-xs">
              按 OpenAlex 总被引降序抓取该方向必读奠基论文
            </div>
          </div>
        </button>
      </div>

      <form
        className="stack-md mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) onSubmit(query.trim(), mode, Number(topicId) || 0);
        }}
      >
        <label className="field-label">
          <span>
            {mode === "classics"
              ? "输入主题英文关键词"
              : "输入英文关键词、DOI 或 arXiv:编号"}
          </span>
          <input
            autoFocus
            required
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "classics"
                ? "例如：seismic super resolution / diffusion denoising"
                : "例如：diffusion seismic / 10.1190/... / arxiv:2401.00001"
            }
          />
        </label>

        <label className="field-label">
          <span>自动归入论文主题（可选）</span>
          <select
            value={topicId}
            onChange={(e) => setTopicId(e.target.value)}
          >
            <option value="">按主题关键词自动匹配</option>
            {topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>

        <div className="row-actions">
          <button type="submit" className="btn-primary" disabled={busy}>
            {mode === "classics" ? "拉取高引经典论文" : "开始检索入库"}
          </button>
          <button type="button" className="btn-ghost" onClick={close}>
            取消
          </button>
        </div>
      </form>
    </Modal>
  );
}
