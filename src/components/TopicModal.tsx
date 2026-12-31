import React, { useState } from "react";
import { Modal } from "./Modal";
import { Topic } from "../types";

const COLORS = [
  "",
  "#165b55",
  "#2563eb",
  "#7c3aed",
  "#b45309",
  "#be123c",
  "#0f766e",
];

export function TopicModal({
  editing,
  defaultParentId,
  topics,
  busy,
  close,
  onSave,
}: {
  editing: Topic | null;
  defaultParentId: number | null;
  topics: Topic[];
  busy: boolean;
  close: () => void;
  onSave: (payload: any) => Promise<void>;
}) {
  const [name, setName] = useState(editing?.name || "");
  const [parentId, setParentId] = useState<string>(
    editing?.parent_id
      ? String(editing.parent_id)
      : defaultParentId
        ? String(defaultParentId)
        : "",
  );
  const [query, setQuery] = useState(editing?.query || "");
  const [description, setDescription] = useState(editing?.description || "");
  const [keywords, setKeywords] = useState(
    (editing?.keywords || []).join(", "),
  );
  const [venues, setVenues] = useState((editing?.venues || []).join(", "));
  const [color, setColor] = useState(editing?.color || "");
  const [enabled, setEnabled] = useState(editing ? !!editing.enabled : true);

  const parentChoices = topics.filter((t) => !editing || t.id !== editing.id);

  return (
    <Modal
      title={editing ? "编辑论文主题" : "新建论文主题"}
      subtitle="类似 Zotero 集合，支持嵌套子主题；填写检索词后可自动抓取该方向新论文，留空则作为手动收藏夹。"
      close={close}
    >
      <form
        className="stack-md"
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave({
            id: editing?.id || 0,
            name,
            parent_id: parentId ? Number(parentId) : null,
            query,
            description,
            keywords,
            venues,
            color,
            enabled: query.trim() ? enabled : false,
          });
        }}
      >
        <div className="two-col">
          <label className="field-label">
            <span>主题名称 *</span>
            <input
              autoFocus
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：扩散模型去噪 / 多模态推理"
            />
          </label>
          <label className="field-label">
            <span>父主题（可选，支持嵌套）</span>
            <select
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
            >
              <option value="">作为顶级主题</option>
              {parentChoices.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="field-label">
          <span>自动追踪英文检索词（可选）</span>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="例如：seismic super resolution（留空则仅手动归类论文）"
          />
        </label>

        <label className="field-label">
          <span>主题说明</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="简述该主题重点关注的问题或阅读标准"
          />
        </label>

        <div className="two-col">
          <label className="field-label">
            <span>主题推荐加权词（逗号分隔）</span>
            <input
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="例如：diffusion, physics-informed, benchmark"
            />
          </label>
          <label className="field-label">
            <span>主题核心期刊 / 顶会（逗号分隔）</span>
            <input
              value={venues}
              onChange={(e) => setVenues(e.target.value)}
              placeholder="例如：Geophysics, IEEE TGRS, ICLR"
            />
          </label>
        </div>

        <div className="row-between">
          <div className="row-actions">
            <span className="muted-xs">文件夹色标：</span>
            {COLORS.map((c) => (
              <button
                type="button"
                key={c || "default"}
                className={"color-dot" + (color === c ? " active" : "")}
                style={{ background: c || "var(--accent)" }}
                title={c || "默认"}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
          {query.trim() && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>开启自动同步</span>
            </label>
          )}
        </div>

        <div className="row-actions">
          <button type="submit" className="btn-primary" disabled={busy}>
            {editing ? "保存主题修改" : "创建主题"}
          </button>
          <button type="button" className="btn-ghost" onClick={close}>
            取消
          </button>
        </div>
      </form>
    </Modal>
  );
}
