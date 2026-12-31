import React, { useEffect, useState } from "react";
import {
  Languages,
  Sparkles,
  RefreshCw,
  Copy,
  Check,
  X,
  MessageSquarePlus,
  NotebookPen,
} from "lucide-react";
import { api } from "../api";
import { ChatBackend, ModelOption, TranslateResult } from "../types";
import { RichMarkdown } from "./RichMarkdown";

export function cleanSelectionText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/([A-Za-z])-\s*\n\s*([a-z])/g, "$1$2")
    .replace(/[ \t]*\n[ \t]*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function clampPopupCoords(
  rect: { left: number; top: number; bottom: number },
  boxWidth: number,
  boxHeight: number,
): { left: number; top: number } {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const left = Math.max(12, Math.min(vw - boxWidth - 12, rect.left));
  const preferBelow = rect.bottom + 10 + boxHeight <= vh - 12;
  const top = preferBelow
    ? Math.max(12, rect.bottom + 10)
    : Math.max(12, Math.min(vh - boxHeight - 12, rect.top - boxHeight - 10));
  return { left, top };
}

export function SelectionTranslateCard({
  sourceText,
  initialMode = "translate",
  anchor,
  workId,
  editionId,
  page,
  modelOptions,
  defaultBackend,
  defaultModel,
  onClose,
  onFollowUp,
  onSaveToNote,
  tell,
}: {
  sourceText: string;
  initialMode?: "translate" | "explain";
  anchor: { left: number; top: number; bottom: number };
  workId?: number;
  editionId?: number;
  page?: number;
  modelOptions?: ModelOption[];
  defaultBackend?: ChatBackend;
  defaultModel?: string;
  onClose: () => void;
  onFollowUp?: (source: string, translation: string, page?: number) => void;
  onSaveToNote?: (source: string, translation: string, page?: number) => Promise<void> | void;
  tell?: (msg: string) => void;
}) {
  const [mode, setMode] = useState<"translate" | "explain">(initialMode);
  const [backend, setBackend] = useState<ChatBackend | "">(defaultBackend || "");
  const [model, setModel] = useState<string>(defaultModel || "");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [result, setResult] = useState<TranslateResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [savingNote, setSavingNote] = useState(false);

  const pos = clampPopupCoords(anchor, 420, 290);

  const runTranslate = async (
    nextMode: "translate" | "explain",
    force = false,
    overrideBackend?: ChatBackend | "",
    overrideModel?: string,
  ) => {
    setLoading(true);
    setError("");
    const useBackend = overrideBackend !== undefined ? overrideBackend : backend;
    const useModel = overrideModel !== undefined ? overrideModel : model;
    try {
      const res = await api<TranslateResult>("reader/translate", {
        text: sourceText,
        mode: nextMode,
        work_id: workId || 0,
        edition_id: editionId || 0,
        page: page || 0,
        backend: useBackend || undefined,
        model: useModel || undefined,
        force,
      });
      setResult(res);
    } catch (e: any) {
      setError(e.message || "翻译失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runTranslate(mode, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceText]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const currentSelectValue =
    backend && model ? `${backend}::${model}` : "__auto__";

  return (
    <div
      className="translate-popover"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="translate-popover-head">
        <div className="row-actions">
          <button
            type="button"
            className={"tp-mode-btn" + (mode === "translate" ? " on" : "")}
            disabled={loading}
            onClick={() => {
              if (mode !== "translate") {
                setMode("translate");
                runTranslate("translate", false);
              }
            }}
          >
            <Languages size={12} /> 学术翻译
          </button>
          <button
            type="button"
            className={"tp-mode-btn" + (mode === "explain" ? " on" : "")}
            disabled={loading}
            onClick={() => {
              if (mode !== "explain") {
                setMode("explain");
                runTranslate("explain", false);
              }
            }}
          >
            <Sparkles size={12} /> 术语精讲
          </button>
          {page ? <span className="muted-xs tabular">P{page}</span> : null}
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="icon-btn xxs"
            title="强制重新翻译"
            disabled={loading}
            onClick={() => runTranslate(mode, true)}
          >
            <RefreshCw size={12} className={loading ? "spin" : ""} />
          </button>
          <button
            type="button"
            className="icon-btn xxs"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="translate-source-preview" title={sourceText}>
        {sourceText}
      </div>

      <div className="translate-popover-body">
        {loading && (
          <div className="inline-status">
            <RefreshCw size={13} className="spin" />
            <span>
              正在{mode === "explain" ? "精讲" : "翻译"}
              {model ? `（${model}）` : "（DeepSeek V4.1 Flash）"}…
            </span>
          </div>
        )}
        {!loading && error && <div className="alert-warn">{error}</div>}
        {!loading && !error && result && (
          <RichMarkdown content={result.translation} />
        )}
      </div>

      <div className="translate-popover-foot">
        <div className="row-actions min-w-0">
          {modelOptions && modelOptions.length > 0 ? (
            <select
              className="tp-model-select"
              aria-label="翻译模型"
              value={currentSelectValue}
              disabled={loading}
              onChange={(e) => {
                const val = e.target.value;
                if (val === "__auto__") {
                  setBackend("");
                  setModel("");
                  runTranslate(mode, false, "", "");
                  return;
                }
                const [b, m] = val.split("::");
                setBackend(b as ChatBackend);
                setModel(m);
                runTranslate(mode, false, b as ChatBackend, m);
              }}
            >
              <option value="__auto__">自动（DeepSeek Flash 优先）</option>
              {modelOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                  {!opt.available ? " [未就绪]" : ""}
                </option>
              ))}
            </select>
          ) : (
            <span className="muted-xs truncate">
              {result?.model || "deepseek-v4.1-flash"}
            </span>
          )}
          {result?.cached && (
            <span className="pill xs good" title="命中本地翻译缓存">
              缓存
            </span>
          )}
        </div>

        <div className="row-actions">
          {result && (
            <button
              type="button"
              className="btn-ghost xs"
              onClick={() => {
                navigator.clipboard?.writeText(result.translation);
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
                tell?.("译文已复制");
              }}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />} 复制
            </button>
          )}
          {result && onSaveToNote && (
            <button
              type="button"
              className="btn-ghost xs"
              disabled={savingNote}
              onClick={async () => {
                setSavingNote(true);
                try {
                  await onSaveToNote(sourceText, result.translation, page);
                } finally {
                  setSavingNote(false);
                }
              }}
            >
              <NotebookPen size={12} /> 存笔记
            </button>
          )}
          {onFollowUp && (
            <button
              type="button"
              className="btn-primary xs"
              onClick={() =>
                onFollowUp(sourceText, result?.translation || "", page)
              }
            >
              <MessageSquarePlus size={12} /> 继续追问
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
