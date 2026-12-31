import React, { useEffect, useState } from "react";
import { X, ShieldAlert } from "lucide-react";

export function Modal({
  title,
  subtitle,
  wide,
  close,
  children,
}: {
  title: string;
  subtitle?: string;
  wide?: boolean;
  close: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-label={title}
        className={"modal-card" + (wide ? " modal-wide" : "")}
      >
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p className="muted-sm">{subtitle}</p>}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function SendPreview({
  value,
  busy,
  cancel,
  submit,
}: {
  value: any;
  busy: boolean;
  cancel: () => void;
  submit: (selected: any[]) => void;
}) {
  const [marked, setMarked] = useState<string[]>([]);
  const options = value.options || [];
  const chosen = options.filter((x: any) => marked.includes(x.label));

  return (
    <div className="preview-box">
      <div className="preview-head">
        <ShieldAlert size={16} />
        <div>
          <strong>确认外发至模型的内容范围</strong>
          <div className="muted-xs">
            {value.model} · {value.endpoint}
          </div>
        </div>
      </div>
      {value.options ? (
        <>
          <p className="muted-sm">
            勾选要一同发送的项目材料（最多 6 项）。未勾选内容不会离开本机。
          </p>
          <div className="preview-scroll">
            {options.map((x: any) => (
              <label className="preview-option" key={x.label}>
                <input
                  type="checkbox"
                  checked={marked.includes(x.label)}
                  disabled={marked.length >= 6 && !marked.includes(x.label)}
                  onChange={(e) =>
                    setMarked(
                      e.target.checked
                        ? [...marked, x.label]
                        : marked.filter((s) => s !== x.label),
                    )
                  }
                />
                <div className="preview-option-body">
                  <div className="preview-option-title">
                    <span className="pill subtle">{x.label}</span> {x.title}
                  </div>
                  <div className="pre muted-xs">{x.text}</div>
                </div>
              </label>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="muted-sm">
            {value.level} · {Object.keys(value.source || {}).length} 页 ·{" "}
            {Object.values<string>(value.source || {}).join("").length} 字符。请确认
            PDF 对应此版本后再发送。
          </p>
          <details className="collapsible">
            <summary>检查提取的 PDF 文本内容</summary>
            <div className="preview-scroll">
              {Object.entries<string>(value.source || {}).map(([k, txt]) => (
                <p key={k} className="muted-xs">
                  <strong>{k}</strong> {txt}
                </p>
              ))}
            </div>
          </details>
        </>
      )}
      <div className="row-actions">
        <button
          type="button"
          className="btn-primary"
          disabled={busy || (value.options && !chosen.length)}
          onClick={() => submit(chosen)}
        >
          {busy ? "分析中…" : "确认发送并分析"}
        </button>
        <button
          type="button"
          className="btn-ghost"
          disabled={busy}
          onClick={cancel}
        >
          取消
        </button>
      </div>
    </div>
  );
}
