import React, { useEffect, useRef, useState, useCallback } from "react";
import * as pdfjsLib from "pdfjs-dist";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Crop,
  FileUp,
  Download,
  Send,
  Trash2,
  RefreshCw,
  Image as ImageIcon,
  X,
  Sparkles,
  Bot,
  Copy,
  Check,
  GraduationCap,
  Languages,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { api } from "../api";
import {
  AgentConfig,
  ChatBackend,
  ModelOption,
  PaperChatMessage,
  PaperDetail,
  PaperPdfInfo,
} from "../types";
import { fmtTime } from "../utils";
import { RichMarkdown } from "./RichMarkdown";
import {
  SelectionTranslateCard,
  clampPopupCoords,
  cleanSelectionText,
} from "./SelectionTranslateCard";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/assets/pdf.worker.min.mjs";

const BACKEND_LABELS: Record<string, string> = {
  http: "HTTP 接口",
  opencode: "OpenCode CLI",
  codex: "Codex CLI",
  agy: "Antigravity",
};

const READER_MODEL_STORAGE_KEY = "rp_reader_selected_model_v1";

type AnchorRect = { left: number; top: number; bottom: number };

function PdfScrollPage({
  pdfDoc,
  pageNumber,
  scale,
  baseWidth,
  baseHeight,
  viewportEl,
  cropMode,
  registerRef,
  onCropped,
  onSelectText,
}: {
  pdfDoc: any;
  pageNumber: number;
  scale: number;
  baseWidth: number;
  baseHeight: number;
  viewportEl: HTMLDivElement | null;
  cropMode: boolean;
  registerRef: (page: number, el: HTMLDivElement | null) => void;
  onCropped: (dataUrl: string, page: number, anchor: AnchorRect) => void;
  onSelectText: (text: string, page: number, anchor: AnchorRect) => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<any>(null);
  const textLayerTaskRef = useRef<any>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const [visible, setVisible] = useState(pageNumber <= 2);
  const [size, setSize] = useState({
    w: Math.round(baseWidth * scale),
    h: Math.round(baseHeight * scale),
  });
  const [cropRect, setCropRect] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);

  useEffect(() => {
    setSize({
      w: Math.round(baseWidth * scale),
      h: Math.round(baseHeight * scale),
    });
  }, [baseWidth, baseHeight, scale]);

  useEffect(() => {
    const el = stageRef.current;
    registerRef(pageNumber, el);
    return () => registerRef(pageNumber, null);
  }, [pageNumber, registerRef]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || !viewportEl) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setVisible(true);
      },
      { root: viewportEl, rootMargin: "700px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [viewportEl]);

  useEffect(() => {
    if (!visible || !pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {}
        }
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const vp = page.getViewport({ scale });
        setSize({ w: Math.round(vp.width), h: Math.round(vp.height) });
        const canvas = canvasRef.current!;
        const ctx = canvas.getContext("2d")!;
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = `${vp.width}px`;
        canvas.style.height = `${vp.height}px`;

        const task = page.render({
          canvasContext: ctx,
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;

        if (textLayerRef.current) {
          if (textLayerTaskRef.current) {
            try {
              textLayerTaskRef.current.cancel();
            } catch {}
            textLayerTaskRef.current = null;
          }
          const layer = textLayerRef.current;
          layer.innerHTML = "";
          layer.style.width = `${vp.width}px`;
          layer.style.height = `${vp.height}px`;
          layer.style.setProperty("--total-scale-factor", String(vp.scale));
          layer.style.setProperty("--scale-factor", String(vp.scale));
          const textContent = await page.getTextContent();
          if (cancelled) return;
          const TextLayerCtor = (pdfjsLib as any).TextLayer;
          if (typeof TextLayerCtor === "function") {
            try {
              const tl = new TextLayerCtor({
                textContentSource: textContent,
                container: layer,
                viewport: vp,
              });
              textLayerTaskRef.current = tl;
              await tl.render();
            } catch {
              if (cancelled) return;
              layer.innerHTML = "";
              for (const item of textContent.items as any[]) {
                if (!item.str) continue;
                const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
                const fontHeight = Math.hypot(tx[2], tx[3]) || 10;
                const span = document.createElement("span");
                span.textContent = item.str;
                span.style.left = `${tx[4]}px`;
                span.style.top = `${tx[5] - fontHeight}px`;
                span.style.fontSize = `${fontHeight}px`;
                if (item.width > 0) span.style.width = `${item.width * scale}px`;
                layer.appendChild(span);
              }
            }
          } else {
            for (const item of textContent.items as any[]) {
              if (!item.str) continue;
              const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
              const fontHeight = Math.hypot(tx[2], tx[3]) || 10;
              const span = document.createElement("span");
              span.textContent = item.str;
              span.style.left = `${tx[4]}px`;
              span.style.top = `${tx[5] - fontHeight}px`;
              span.style.fontSize = `${fontHeight}px`;
              if (item.width > 0) span.style.width = `${item.width * scale}px`;
              layer.appendChild(span);
            }
          }
        }
      } catch (e: any) {
        if (e?.name !== "RenderingCancelledException") {
          console.error(e);
        }
      }
    })();
    return () => {
      cancelled = true;
      if (textLayerTaskRef.current) {
        try {
          textLayerTaskRef.current.cancel();
        } catch {}
        textLayerTaskRef.current = null;
      }
    };
  }, [visible, pdfDoc, pageNumber, scale]);

  const onMouseDown = (e: React.MouseEvent) => {
    if (!cropMode || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    dragStartRef.current = { x, y };
    setCropRect({ x, y, w: 0, h: 0 });
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!cropMode || !dragStartRef.current || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const cx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const cy = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const sx = dragStartRef.current.x;
    const sy = dragStartRef.current.y;
    setCropRect({
      x: Math.min(sx, cx),
      y: Math.min(sy, cy),
      w: Math.abs(cx - sx),
      h: Math.abs(cy - sy),
    });
  };

  const onMouseUp = () => {
    if (cropMode) {
      if (dragStartRef.current && cropRect && canvasRef.current) {
        if (cropRect.w >= 18 && cropRect.h >= 18) {
          const canvas = canvasRef.current;
          const ratioX = canvas.width / canvas.clientWidth;
          const ratioY = canvas.height / canvas.clientHeight;
          const out = document.createElement("canvas");
          out.width = Math.max(1, Math.floor(cropRect.w * ratioX));
          out.height = Math.max(1, Math.floor(cropRect.h * ratioY));
          const ctx = out.getContext("2d")!;
          ctx.drawImage(
            canvas,
            cropRect.x * ratioX,
            cropRect.y * ratioY,
            cropRect.w * ratioX,
            cropRect.h * ratioY,
            0,
            0,
            out.width,
            out.height,
          );
          const stageRect = stageRef.current?.getBoundingClientRect();
          const anchor: AnchorRect = stageRect
            ? {
                left: stageRect.left + cropRect.x,
                top: stageRect.top + cropRect.y,
                bottom: stageRect.top + cropRect.y + cropRect.h,
              }
            : { left: 120, top: 120, bottom: 180 };
          onCropped(out.toDataURL("image/png"), pageNumber, anchor);
        }
      }
      dragStartRef.current = null;
      setCropRect(null);
      return;
    }

    const sel = window.getSelection();
    const raw = sel?.toString() || "";
    const txt = cleanSelectionText(raw);
    if (txt.length >= 2 && sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      const r = range.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        onSelectText(txt.slice(0, 3000), pageNumber, {
          left: r.left,
          top: r.top,
          bottom: r.bottom,
        });
      }
    }
  };

  return (
    <div
      ref={stageRef}
      data-page={pageNumber}
      className={"pdf-page-stage" + (cropMode ? " crop-cursor" : "")}
      style={{ width: `${size.w}px`, minHeight: `${size.h}px` }}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
    >
      <span className="pdf-page-badge tabular">P{pageNumber}</span>
      <canvas ref={canvasRef} className="pdf-canvas" />
      <div
        ref={textLayerRef}
        className={
          "pdf-text-layer textLayer" + (cropMode ? " disabled-select" : "")
        }
      />
      {cropRect && (
        <div
          className="crop-overlay"
          style={{
            left: cropRect.x,
            top: cropRect.y,
            width: cropRect.w,
            height: cropRect.h,
          }}
        />
      )}
    </div>
  );
}

export function PaperReaderView({
  workId,
  editionId,
  initialQuote,
  agentConfig,
  httpModel,
  onBack,
  onOpenSettings,
  tell,
}: {
  workId: number;
  editionId?: number;
  initialQuote?: string;
  agentConfig?: AgentConfig;
  httpModel?: string;
  onBack: () => void;
  onOpenSettings: () => void;
  tell: (msg: string) => void;
}) {
  const [paper, setPaper] = useState<PaperDetail | null>(null);
  const [eid, setEid] = useState<number>(editionId || 0);
  const [pdfInfo, setPdfInfo] = useState<PaperPdfInfo | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [autoStatus, setAutoStatus] = useState("");
  const [pdfError, setPdfError] = useState("");
  const [authedDomains, setAuthedDomains] = useState<string[]>([]);

  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [baseSize, setBaseSize] = useState({ w: 612, h: 792 });
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.25);
  const [pageInput, setPageInput] = useState("1");

  const [cropMode, setCropMode] = useState(false);
  const [selectionPopup, setSelectionPopup] = useState<{
    text: string;
    page: number;
    anchor: AnchorRect;
  } | null>(null);
  const [translateBox, setTranslateBox] = useState<{
    text: string;
    page: number;
    mode: "translate" | "explain";
    anchor: AnchorRect;
  } | null>(null);
  const [cropPopup, setCropPopup] = useState<{
    dataUrl: string;
    page: number;
    anchor: AnchorRect;
  } | null>(null);
  const [showFigures, setShowFigures] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [campusBusy, setCampusBusy] = useState(false);
  const [watchingBrowser, setWatchingBrowser] = useState(false);

  const modelOptions: ModelOption[] = agentConfig?.model_options?.length
    ? agentConfig.model_options
    : [
        {
          id: "http::deepseek-v4.1-flash",
          backend: "http",
          model: httpModel || "deepseek-v4.1-flash",
          label: `${httpModel || "DeepSeek V4.1 Flash"} (HTTP)`,
          available: true,
        },
      ];

  const resolveInitialSelection = (): { backend: ChatBackend; model: string } => {
    try {
      const saved = localStorage.getItem(READER_MODEL_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.backend && parsed?.model) {
          return {
            backend: parsed.backend as ChatBackend,
            model: String(parsed.model),
          };
        }
      }
    } catch {}
    const preferred =
      modelOptions.find(
        (o) => o.available && o.model.includes("deepseek-v4.1-flash"),
      ) ||
      modelOptions.find((o) => o.available) ||
      modelOptions[0];
    return {
      backend: (preferred?.backend || agentConfig?.default_backend || "http") as ChatBackend,
      model: preferred?.model || httpModel || "deepseek-v4.1-flash",
    };
  };

  const initialSel = resolveInitialSelection();
  const [backend, setBackend] = useState<ChatBackend>(initialSel.backend);
  const [selectedModel, setSelectedModel] = useState<string>(initialSel.model);
  const [customModelOpen, setCustomModelOpen] = useState(false);
  const [customModelDraft, setCustomModelDraft] = useState("");
  const [retryMenuForId, setRetryMenuForId] = useState<number>(0);

  const [messages, setMessages] = useState<PaperChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [pendingQuote, setPendingQuote] = useState(initialQuote || "");
  const [pendingImage, setPendingImage] = useState("");
  const [asking, setAsking] = useState(false);
  const [copiedId, setCopiedId] = useState<number>(0);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const autoTriedRef = useRef<Set<number>>(new Set());

  const registerPageRef = useCallback(
    (page: number, el: HTMLDivElement | null) => {
      if (el) pageRefs.current.set(page, el);
      else pageRefs.current.delete(page);
    },
    [],
  );

  const chooseModel = useCallback((nextBackend: ChatBackend, nextModel: string) => {
    setBackend(nextBackend);
    setSelectedModel(nextModel);
    try {
      localStorage.setItem(
        READER_MODEL_STORAGE_KEY,
        JSON.stringify({ backend: nextBackend, model: nextModel }),
      );
    } catch {}
  }, []);

  useEffect(() => {
    if (initialQuote) {
      setPendingQuote(initialQuote);
      setTimeout(() => composerInputRef.current?.focus(), 120);
    }
  }, [initialQuote]);

  // Global reader shortcuts (Alt+S for crop, Esc to dismiss) & Ctrl+V paste image
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCropMode(false);
        setSelectionPopup(null);
        setCropPopup(null);
        setTranslateBox(null);
        setRetryMenuForId(0);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "s") {
        if (numPages > 0) {
          e.preventDefault();
          setCropMode((v) => !v);
          setSelectionPopup(null);
          setCropPopup(null);
        }
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (!blob) continue;
          e.preventDefault();
          const reader = new FileReader();
          reader.onload = () => {
            setPendingImage(String(reader.result || ""));
            setCropPopup(null);
            tell("已粘贴剪贴板截图，可直接输入问题或直接发送");
            composerInputRef.current?.focus();
          };
          reader.readAsDataURL(blob);
          break;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [numPages, tell]);

  useEffect(() => {
    window.desktop
      ?.getCampusDomains?.()
      .then((list) => setAuthedDomains(list || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const d = await api<PaperDetail>(`paper/${workId}`);
        if (!alive) return;
        setPaper(d);
        const chosen =
          (editionId && d.versions.find((v) => v.id === editionId)?.id) ||
          d.versions[0]?.id ||
          0;
        setEid(chosen);
        const hist = await api<PaperChatMessage[]>(`reader/chat/${workId}`);
        if (alive) setMessages(hist);
      } catch (e: any) {
        if (alive) setPdfError(e.message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [workId, editionId]);

  const loadPdfDocument = useCallback(async (url: string) => {
    setPdfLoading(true);
    setPdfError("");
    try {
      const doc = await pdfjsLib.getDocument({ url, withCredentials: false })
        .promise;
      const firstPage = await doc.getPage(1);
      const vp1 = firstPage.getViewport({ scale: 1 });
      setBaseSize({ w: vp1.width || 612, h: vp1.height || 792 });
      setPdfDoc(doc);
      setNumPages(doc.numPages);
      setPageNum(1);
      setPageInput("1");
    } catch (e: any) {
      setPdfError("PDF 渲染失败：" + (e.message || String(e)));
    } finally {
      setPdfLoading(false);
    }
  }, []);

  const getPaperTargetUrl = useCallback(
    (p: PaperDetail | null, edition: number) => {
      if (!p) return "";
      const v = p.versions.find((x) => x.id === edition) || p.versions[0];
      return (
        v?.pdf ||
        v?.url ||
        (v?.edition_key?.startsWith("10.")
          ? `https://doi.org/${v.edition_key}`
          : "")
      );
    },
    [],
  );

  // Check cached PDF; if missing and user already authenticated any publisher (e.g. IEEE), silently auto-fetch!
  useEffect(() => {
    if (!eid || !paper) return;
    let alive = true;
    (async () => {
      try {
        const info = await api<PaperPdfInfo>(`reader/pdf/${eid}`);
        if (!alive) return;
        setPdfInfo(info);
        if (info.ready && info.url) {
          await loadPdfDocument(info.url);
          return;
        }
        setPdfDoc(null);
        setNumPages(0);

        if (autoTriedRef.current.has(eid)) return;
        autoTriedRef.current.add(eid);

        const domains =
          (await window.desktop?.getCampusDomains?.().catch(() => [])) || [];
        if (!alive) return;
        setAuthedDomains(domains);

        const targetUrl = getPaperTargetUrl(paper, eid);
        const version =
          paper.versions.find((v) => v.id === eid) || paper.versions[0];
        const isOaDirect =
          version?.edition_key?.startsWith("arxiv:") || Boolean(version?.pdf);

        if (isOaDirect) {
          setAutoStatus("正在自动获取公开原文 PDF…");
          try {
            const oaInfo = await api<PaperPdfInfo>("reader/pdf", {
              edition_id: eid,
              force_download: true,
            });
            if (alive && oaInfo.ready && oaInfo.url) {
              setPdfInfo(oaInfo);
              setAutoStatus("");
              await loadPdfDocument(oaInfo.url);
              return;
            }
          } catch {}
        }

        const lowerUrl = targetUrl.toLowerCase();
        const lowerKey = (version?.edition_key || "").toLowerCase();
        const lowerVenue = (version?.venue || "").toLowerCase();
        const isBrowserOnlyPublisher =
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

        if (targetUrl && !isBrowserOnlyPublisher && (domains.length > 0 || lowerUrl.includes("ieee.org") || lowerKey.startsWith("10.1109/") || lowerUrl.includes("springer.com") || lowerKey.startsWith("10.1007/"))) {
          setAutoStatus("正在通过 EasyConnect 校园网后台静默获取原文 PDF…");
          const res = await window.desktop?.campusFetchPdf(
            eid,
            targetUrl,
            paper.title,
            { silent: true, timeoutMs: 14000 },
          );
          if (!alive) return;
          setAutoStatus("");
          if (res?.ok && res.info?.url) {
            if (res.domains) setAuthedDomains(res.domains);
            setPdfInfo(res.info);
            await loadPdfDocument(res.info.url);
            tell("已通过 EasyConnect 校园网静默下载原文");
          }
        } else {
          setAutoStatus("");
        }
      } catch (e: any) {
        if (alive) {
          setAutoStatus("");
          setPdfError(e.message);
        }
      }
    })();
    return () => {
      alive = false;
      window.desktop?.campusCancelWatch?.().catch(() => {});
    };
  }, [eid, paper, loadPdfDocument, getPaperTargetUrl, tell]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, asking]);

  const scrollToPage = useCallback(
    (target: number) => {
      const clamped = Math.max(1, Math.min(numPages || 1, target));
      setPageNum(clamped);
      setPageInput(String(clamped));
      const el = pageRefs.current.get(clamped);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [numPages],
  );

  const handleViewportScroll = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !numPages) return;
    setSelectionPopup(null);
    const vpRect = vp.getBoundingClientRect();
    const anchorY = vpRect.top + vpRect.height * 0.3;
    let bestPage = pageNum;
    let bestDist = Infinity;
    pageRefs.current.forEach((el, p) => {
      const r = el.getBoundingClientRect();
      const center = (r.top + r.bottom) / 2;
      const d = Math.abs(center - anchorY);
      if (d < bestDist) {
        bestDist = d;
        bestPage = p;
      }
    });
    if (bestPage !== pageNum) {
      setPageNum(bestPage);
      setPageInput(String(bestPage));
    }
  }, [numPages, pageNum]);

  const attachLocalPdf = async (explicitPath?: string) => {
    if (!eid) return;
    try {
      const path =
        explicitPath || (await window.desktop.chooseSource("document"));
      if (!path) return;
      setPdfLoading(true);
      setPdfError("");
      const info = await api<PaperPdfInfo>("reader/pdf", {
        edition_id: eid,
        local_path: path,
      });
      setPdfInfo(info);
      if (info.url) await loadPdfDocument(info.url);
      tell("本地 PDF 已导入并解析图表");
    } catch (e: any) {
      setPdfError(e.message);
      setPdfLoading(false);
    }
  };

  const downloadPublicPdf = async () => {
    if (!eid) return;
    setPdfLoading(true);
    setPdfError("");
    try {
      const info = await api<PaperPdfInfo>("reader/pdf", {
        edition_id: eid,
        force_download: true,
      });
      setPdfInfo(info);
      if (info.url) await loadPdfDocument(info.url);
      tell("公开 PDF 已缓存，可离线阅读与提问");
    } catch (e: any) {
      setPdfError(e.message);
      setPdfLoading(false);
    }
  };

  const openInSystemBrowserAndWatch = async () => {
    if (!eid || !paper) return;
    const targetUrl = getPaperTargetUrl(paper, eid);
    if (!targetUrl) {
      setPdfError("该论文缺少原文链接，请使用「选择本地 PDF」。");
      return;
    }
    setWatchingBrowser(true);
    setPdfError("");
    setAutoStatus(
      "已在系统浏览器（Edge/Chrome）直接打开原站（走 EasyConnect）；点下载 PDF 后将自动从「下载」文件夹归档打开…",
    );
    try {
      const res = await window.desktop.campusOpenExternalAndWatch(
        eid,
        targetUrl,
        { timeoutMs: 180000 },
      );
      setAutoStatus("");
      if (res?.ok && res.info) {
        if (res.domains) setAuthedDomains(res.domains);
        setPdfInfo(res.info);
        if (res.info.url) await loadPdfDocument(res.info.url);
        tell(
          `已自动捕获并归档 ${res.fileName || "PDF"}，可直接连续滚动阅读与问 AI`,
        );
      } else if (res?.timeout) {
        setPdfError("3 分钟内未检测到新下载的 PDF，你可以直接将文件拖入此区域或重试。");
      } else if (res?.error) {
        setPdfError(res.error);
      }
    } catch (e: any) {
      setAutoStatus("");
      setPdfError(e.message || "打开系统浏览器失败");
    } finally {
      setWatchingBrowser(false);
    }
  };

  const cancelBrowserWatch = async () => {
    await window.desktop?.campusCancelWatch?.().catch(() => {});
    setWatchingBrowser(false);
    setAutoStatus("");
  };

  const fetchViaCampusAuth = async (trySilentFirst = false) => {
    if (!eid || !paper) return;
    const targetUrl = getPaperTargetUrl(paper, eid);
    if (!targetUrl) {
      setPdfError("该论文缺少原文链接，请使用「选择本地 PDF」。");
      return;
    }
    setCampusBusy(true);
    setPdfError("");
    try {
      if (trySilentFirst) {
        setAutoStatus("正在通过 EasyConnect 校园网静默尝试下载…");
        const silentRes = await window.desktop.campusFetchPdf(
          eid,
          targetUrl,
          paper.title,
          { silent: true, timeoutMs: 12000 },
        );
        setAutoStatus("");
        if (silentRes?.ok && silentRes.info?.url) {
          if (silentRes.domains) setAuthedDomains(silentRes.domains);
          setPdfInfo(silentRes.info);
          await loadPdfDocument(silentRes.info.url);
          tell("已通过 EasyConnect 静默下载原文 PDF");
          return;
        }
      }
      const res = await window.desktop.campusFetchPdf(
        eid,
        targetUrl,
        paper.title,
        { silent: false },
      );
      if (res?.ok && res.info) {
        if (res.domains) setAuthedDomains(res.domains);
        setPdfInfo(res.info);
        if (res.info.url) await loadPdfDocument(res.info.url);
        tell("已通过高校认证捕获原文并记住该期刊登录态，后续同类期刊将自动静默下载");
      } else if (res?.error) {
        setPdfError(res.error);
      }
    } catch (e: any) {
      setAutoStatus("");
      setPdfError(e.message || "无法打开高校认证窗口");
    } finally {
      setCampusBusy(false);
    }
  };

  const handleDropPdf = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".pdf")) {
      tell("请拖入 PDF 文件");
      return;
    }
    let localPath = window.desktop?.getFilePath?.(f) || "";
    if (!localPath && window.desktop?.getDroppedFilePath) {
      localPath = (await window.desktop.getDroppedFilePath(f)) || "";
    }
    if (!localPath) {
      tell("无法读取拖入文件路径，请点击「选择本地 PDF」");
      return;
    }
    await attachLocalPdf(localPath);
  };

  const sendQuestion = async (
    overrideQ?: string,
    overrideQuote?: string,
    overridePage?: number,
    opts?: {
      backend?: ChatBackend;
      model?: string;
      imageDataUrl?: string;
      existingImages?: string[];
    },
  ) => {
    if (!paper || !eid || asking) return;
    const qText = (overrideQ ?? question).trim();
    const qt = (overrideQuote ?? pendingQuote).trim();
    const imgUrl =
      opts?.imageDataUrl !== undefined ? opts.imageDataUrl : pendingImage;
    const existImgs = opts?.existingImages || [];
    if (!qText && !imgUrl && !existImgs.length) return;
    const useBackend = opts?.backend || backend;
    const useModel = opts?.model !== undefined ? opts.model : selectedModel;
    setAsking(true);
    setSelectionPopup(null);
    setCropPopup(null);
    setRetryMenuForId(0);
    try {
      const res = await api<{ messages: PaperChatMessage[] }>("reader/chat", {
        work_id: paper.id,
        edition_id: eid,
        backend: useBackend,
        model: useModel,
        question: qText,
        page: overridePage || pageNum,
        quote: qt,
        image_data_url: existImgs.length ? "" : imgUrl,
        existing_images: existImgs,
      });
      setMessages(res.messages);
      if (overrideQ === undefined) setQuestion("");
      if (overrideQuote === undefined) setPendingQuote("");
      if (opts?.imageDataUrl === undefined && !existImgs.length)
        setPendingImage("");
    } catch (e: any) {
      tell(e.message);
    } finally {
      setAsking(false);
    }
  };

  const saveTranslationToNote = async (
    source: string,
    translation: string,
    pg?: number,
  ) => {
    if (!paper) return;
    const block = `\n\n> [P${pg || pageNum}] ${source}\n\n${translation}\n`;
    const nextNote = ((paper.note || "").trimEnd() + block).trim();
    await api("paper/note", { work_id: paper.id, content: nextNote });
    setPaper((prev) => (prev ? { ...prev, note: nextNote } : prev));
    tell("已将划词译文写入论文阅读笔记");
  };

  const groupedOptions: Record<ChatBackend, ModelOption[]> = {
    http: [],
    opencode: [],
    codex: [],
    agy: [],
  };
  for (const opt of modelOptions) {
    if (groupedOptions[opt.backend]) groupedOptions[opt.backend].push(opt);
  }
  const currentSelectId = `${backend}::${selectedModel}`;
  const hasCurrentInOptions = modelOptions.some((o) => o.id === currentSelectId);

  const findPrevUserMsg = (assistantIdx: number): PaperChatMessage | null => {
    for (let i = assistantIdx - 1; i >= 0; i--) {
      if (messages[i].role === "user") return messages[i];
    }
    return null;
  };

  const askWithFigure = async (figUrl: string, figId: string) => {
    try {
      const res = await fetch(figUrl);
      const blob = await res.blob();
      const reader = new FileReader();
      reader.onload = () => {
        setPendingImage(String(reader.result));
        setQuestion(
          `请详细解读论文图表 ${figId} 的物理/算法含义、横纵轴及核心实验结论。`,
        );
        setShowFigures(false);
      };
      reader.readAsDataURL(blob);
    } catch {
      tell("读取图表失败");
    }
  };

  return (
    <div className="reader-shell">
      <header className="reader-topbar">
        <div className="reader-topbar-left">
          <button type="button" className="btn-outline sm" onClick={onBack}>
            <ArrowLeft size={14} /> 返回
          </button>
          <div className="reader-doc-title truncate" title={paper?.title || ""}>
            {paper?.title || "加载中…"}
          </div>
        </div>

        <div className="reader-topbar-right">
          {numPages > 0 && (
            <>
              <div className="reader-pager">
                <button
                  type="button"
                  className="icon-btn xs"
                  disabled={pageNum <= 1}
                  title="上一页"
                  onClick={() => scrollToPage(pageNum - 1)}
                >
                  <ChevronLeft size={15} />
                </button>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    scrollToPage(Number(pageInput) || 1);
                  }}
                >
                  <input
                    className="page-num-input tabular"
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value)}
                    aria-label="页码"
                  />
                </form>
                <span className="muted-xs tabular">/ {numPages}</span>
                <button
                  type="button"
                  className="icon-btn xs"
                  disabled={pageNum >= numPages}
                  title="下一页"
                  onClick={() => scrollToPage(pageNum + 1)}
                >
                  <ChevronRight size={15} />
                </button>
              </div>

              <div className="reader-zoom">
                <button
                  type="button"
                  className="icon-btn xs"
                  title="缩小"
                  onClick={() =>
                    setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))
                  }
                >
                  <ZoomOut size={14} />
                </button>
                <span className="muted-xs tabular">
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  className="icon-btn xs"
                  title="放大"
                  onClick={() =>
                    setScale((s) => Math.min(2.6, +(s + 0.15).toFixed(2)))
                  }
                >
                  <ZoomIn size={14} />
                </button>
              </div>

              <button
                type="button"
                className={cropMode ? "btn-primary sm" : "btn-outline sm"}
                title="在任意页面拖拽框选公式或图表截图发给 AI（快捷键 Alt+S，Esc 取消）"
                onClick={() => {
                  setCropMode((v) => !v);
                  setSelectionPopup(null);
                  setCropPopup(null);
                }}
              >
                <Crop size={14} /> {cropMode ? "框选中 (Esc)…" : "截图 (Alt+S)"}
              </button>

              {(pdfInfo?.figures?.length || 0) > 0 && (
                <button
                  type="button"
                  className={showFigures ? "btn-primary sm" : "btn-outline sm"}
                  onClick={() => setShowFigures((v) => !v)}
                >
                  <ImageIcon size={14} /> 图表 ({pdfInfo!.figures.length})
                </button>
              )}
            </>
          )}

          {!pdfInfo?.ready && (
            <>
              <button
                type="button"
                className="btn-primary sm"
                disabled={watchingBrowser}
                onClick={openInSystemBrowserAndWatch}
                title="用 Edge/Chrome 走 EasyConnect 直接打开原站，下载 PDF 后自动捕获归档（推荐用于 ScienceDirect / Geophysics）"
              >
                <Download size={14} />{" "}
                {watchingBrowser ? "等待下载…" : "Edge 捕获 PDF"}
              </button>

              <button
                type="button"
                className="btn-outline sm"
                disabled={campusBusy}
                onClick={() => fetchViaCampusAuth(true)}
                title="通过 EasyConnect 校园网直接静默下载（适合 IEEE / Springer / ACM）"
              >
                <GraduationCap size={14} />{" "}
                {campusBusy ? "获取中…" : "静默下载"}
              </button>
            </>
          )}

          <button
            type="button"
            className="btn-outline sm"
            onClick={() => attachLocalPdf()}
          >
            <FileUp size={14} /> {pdfInfo?.ready ? "更换 PDF" : "关联本地 PDF"}
          </button>
        </div>
      </header>

      <div className="reader-split">
        <section
          className={"reader-pdf-pane" + (dragOver ? " is-dragover" : "")}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDropPdf}
        >
          {showFigures && pdfInfo?.figures?.length ? (
            <div className="figures-strip">
              <div className="row-between mb-2">
                <strong>自动提取的论文原图（点击放大或发给 AI 解读）</strong>
                <button
                  type="button"
                  className="icon-btn xs"
                  onClick={() => setShowFigures(false)}
                >
                  <X size={14} />
                </button>
              </div>
              <div className="figures-grid">
                {pdfInfo.figures.map((fig) => (
                  <div className="figure-thumb-card" key={fig.id}>
                    <img
                      src={fig.url}
                      alt={fig.id}
                      onClick={() => setLightboxSrc(fig.url)}
                    />
                    <div className="row-between mt-1">
                      <span className="muted-xs tabular">
                        {fig.id} · P{fig.page}
                      </span>
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => askWithFigure(fig.url, fig.id)}
                      >
                        问 AI
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div
            ref={viewportRef}
            className="pdf-viewport"
            onScroll={handleViewportScroll}
            onMouseDown={() => {
              setSelectionPopup(null);
              setCropPopup(null);
            }}
          >
            {(pdfLoading || autoStatus) && !pdfDoc && (
              <div className="detail-empty">
                <RefreshCw size={24} className="spin" />
                <p className="muted-sm">
                  {autoStatus || "正在准备与解析 PDF…"}
                </p>
                {watchingBrowser && (
                  <button
                    type="button"
                    className="btn-ghost sm mt-2"
                    onClick={cancelBrowserWatch}
                  >
                    取消监听
                  </button>
                )}
              </div>
            )}

            {!pdfLoading && !autoStatus && !pdfDoc && (
              <div className="pdf-empty-guide">
                <Sparkles size={32} />
                <h3>获取论文 PDF 开始连续滚动精读</h3>
                <p className="muted-sm">
                  连上 EasyConnect 校园 VPN 后：IEEE / Springer / OA 论文支持直接静默下载；ScienceDirect / Geophysics（SEG）/ Wiley 论文点击「Edge 打开并自动捕获」，在浏览器下载后 1 秒自动归档打开。也可直接拖入本地 PDF。
                </p>
                {authedDomains.length > 0 && (
                  <div className="row-wrap" style={{ justifyContent: "center" }}>
                    <span className="muted-xs">已记录出版商：</span>
                    {authedDomains.map((d) => (
                      <span key={d} className="pill xs good">
                        {d}
                      </span>
                    ))}
                  </div>
                )}
                {pdfError && <div className="alert-warn">{pdfError}</div>}
                <div className="row-actions mt-2" style={{ flexWrap: "wrap", justifyContent: "center" }}>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={watchingBrowser}
                    onClick={openInSystemBrowserAndWatch}
                  >
                    <Download size={15} /> 在 Edge/Chrome 打开并自动捕获（ScienceDirect / SEG 推荐）
                  </button>
                  <button
                    type="button"
                    className="btn-outline"
                    disabled={campusBusy}
                    onClick={() => fetchViaCampusAuth(true)}
                  >
                    <GraduationCap size={15} />{" "}
                    {campusBusy ? "正在获取…" : "内置静默下载（IEEE / Springer）"}
                  </button>
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={downloadPublicPdf}
                  >
                    <Download size={15} /> 公开 OA PDF
                  </button>
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={() => attachLocalPdf()}
                  >
                    <FileUp size={15} /> 选择本地 PDF
                  </button>
                </div>
              </div>
            )}

            {pdfDoc && numPages > 0 && (
              <div className="pdf-scroll-stack">
                {Array.from({ length: numPages }, (_, idx) => idx + 1).map(
                  (p) => (
                    <PdfScrollPage
                      key={`${eid}-${p}`}
                      pdfDoc={pdfDoc}
                      pageNumber={p}
                      scale={scale}
                      baseWidth={baseSize.w}
                      baseHeight={baseSize.h}
                      viewportEl={viewportRef.current}
                      cropMode={cropMode}
                      registerRef={registerPageRef}
                      onCropped={(dataUrl, pg, anchor) => {
                        setPendingImage(dataUrl);
                        setPageNum(pg);
                        setPageInput(String(pg));
                        setCropMode(false);
                        setSelectionPopup(null);
                        setCropPopup({ dataUrl, page: pg, anchor });
                      }}
                      onSelectText={(text, pg, anchor) => {
                        setPageNum(pg);
                        setPageInput(String(pg));
                        setCropPopup(null);
                        setSelectionPopup({ text, page: pg, anchor });
                      }}
                    />
                  ),
                )}
              </div>
            )}

            {selectionPopup && !cropMode && (() => {
              const p = clampPopupCoords(selectionPopup.anchor, 310, 40);
              return (
                <div
                  className="selection-popover is-fixed"
                  style={{ left: p.left, top: p.top }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="btn-primary xs"
                    onClick={() => {
                      const cur = selectionPopup;
                      setSelectionPopup(null);
                      setTranslateBox({
                        text: cur.text,
                        page: cur.page,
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
                      const cur = selectionPopup;
                      setSelectionPopup(null);
                      setTranslateBox({
                        text: cur.text,
                        page: cur.page,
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
                      setPendingQuote(selectionPopup.text);
                      setSelectionPopup(null);
                      composerInputRef.current?.focus();
                    }}
                  >
                    引用提问 (P{selectionPopup.page})
                  </button>
                  <button
                    type="button"
                    className="btn-ghost xs"
                    title="复制整理后的干净文本"
                    onClick={() => {
                      navigator.clipboard?.writeText(selectionPopup.text);
                      setSelectionPopup(null);
                      tell("已复制选中文本");
                    }}
                  >
                    <Copy size={12} />
                  </button>
                </div>
              );
            })()}

            {cropPopup && (() => {
              const p = clampPopupCoords(cropPopup.anchor, 340, 148);
              const { dataUrl, page } = cropPopup;
              return (
                <div
                  className="crop-action-popover"
                  style={{ left: p.left, top: p.top }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <div className="crop-action-head">
                    <img
                      src={dataUrl}
                      alt="截图预览"
                      className="crop-action-thumb"
                      onClick={() => setLightboxSrc(dataUrl)}
                    />
                    <div className="min-w-0">
                      <div className="fw-600" style={{ fontSize: 12.5 }}>
                        已截取第 {page} 页区域
                      </div>
                      <div className="muted-xs">选择动作，或直接到右侧提问</div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn xxs"
                      onClick={() => setCropPopup(null)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="crop-action-btns">
                    <button
                      type="button"
                      className="btn-primary xs"
                      disabled={asking}
                      onClick={() => {
                        setCropPopup(null);
                        sendQuestion(
                          "请详细推导并解释这张论文截图中的核心公式、符号含义或图表结论：",
                          "",
                          page,
                          { imageDataUrl: dataUrl },
                        );
                      }}
                    >
                      <Sparkles size={12} /> 解释公式/图表
                    </button>
                    <button
                      type="button"
                      className="btn-outline xs"
                      disabled={asking}
                      onClick={() => {
                        setCropPopup(null);
                        sendQuestion(
                          "请准确翻译这张论文截图中的英文文字、图注或表格内容为专业中文（公式保留 LaTeX）：",
                          "",
                          page,
                          { imageDataUrl: dataUrl },
                        );
                      }}
                    >
                      <Languages size={12} /> 翻译图中文字
                    </button>
                    <button
                      type="button"
                      className="btn-outline xs"
                      disabled={asking}
                      onClick={() => {
                        setCropPopup(null);
                        sendQuestion(
                          "请将这张截图中的数学公式或表格精准识别为标准 LaTeX / Markdown 代码，并简要说明各符号含义：",
                          "",
                          page,
                          { imageDataUrl: dataUrl },
                        );
                      }}
                    >
                      识别 LaTeX
                    </button>
                    <button
                      type="button"
                      className="btn-ghost xs"
                      onClick={() => {
                        setPendingImage(dataUrl);
                        setCropPopup(null);
                        composerInputRef.current?.focus();
                      }}
                    >
                      仅填入提问框
                    </button>
                  </div>
                </div>
              );
            })()}

            {translateBox && (
              <SelectionTranslateCard
                sourceText={translateBox.text}
                initialMode={translateBox.mode}
                anchor={translateBox.anchor}
                workId={paper?.id}
                editionId={eid}
                page={translateBox.page}
                modelOptions={modelOptions}
                onClose={() => setTranslateBox(null)}
                onFollowUp={(source, _translation, pg) => {
                  setPendingQuote(source);
                  if (pg) {
                    setPageNum(pg);
                    setPageInput(String(pg));
                  }
                  setTranslateBox(null);
                  composerInputRef.current?.focus();
                }}
                onSaveToNote={saveTranslationToNote}
                tell={tell}
              />
            )}
          </div>
        </section>

        <aside className="reader-chat-pane">
          <div className="chat-header">
            <div className="row-between">
              <div className="row-actions">
                <Bot size={16} />
                <strong>论文问答 Agent</strong>
              </div>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn-link"
                  onClick={onOpenSettings}
                >
                  管理模型
                </button>
                {messages.length > 0 && (
                  <button
                    type="button"
                    className="icon-btn xs"
                    title="清空本篇对话历史"
                    onClick={async () => {
                      if (!paper || !confirm("清空本篇论文的全部对话记录？"))
                        return;
                      await api("reader/chat", {
                        op: "clear",
                        work_id: paper.id,
                      });
                      setMessages([]);
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>

            <div className="model-picker-row">
              <select
                className="model-picker-select"
                aria-label="选择问答模型"
                value={currentSelectId}
                onChange={(e) => {
                  const val = e.target.value;
                  const idx = val.indexOf("::");
                  if (idx > 0) {
                    chooseModel(
                      val.slice(0, idx) as ChatBackend,
                      val.slice(idx + 2),
                    );
                  }
                }}
              >
                {!hasCurrentInOptions && (
                  <option value={currentSelectId}>
                    {selectedModel} ({BACKEND_LABELS[backend] || backend} · 自定义)
                  </option>
                )}
                {(["http", "opencode", "codex", "agy"] as ChatBackend[]).map(
                  (bk) =>
                    groupedOptions[bk].length > 0 ? (
                      <optgroup
                        key={bk}
                        label={`${BACKEND_LABELS[bk]}${agentConfig?.available?.[bk] ? "" : "（未检测到）"}`}
                      >
                        {groupedOptions[bk].map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </optgroup>
                    ) : null,
                )}
              </select>
              <button
                type="button"
                className={"icon-btn xs" + (customModelOpen ? " is-active" : "")}
                title="临时指定任意模型 ID（不改动全局设置）"
                onClick={() => {
                  setCustomModelDraft(selectedModel);
                  setCustomModelOpen((v) => !v);
                }}
              >
                <SlidersHorizontal size={13} />
              </button>
            </div>

            {customModelOpen && (
              <div className="custom-model-bar">
                <select
                  className="compact-select"
                  value={backend}
                  onChange={(e) =>
                    chooseModel(e.target.value as ChatBackend, selectedModel)
                  }
                >
                  <option value="http">HTTP</option>
                  <option value="opencode">OpenCode</option>
                  <option value="codex">Codex</option>
                  <option value="agy">Agy</option>
                </select>
                <input
                  value={customModelDraft}
                  onChange={(e) => setCustomModelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && customModelDraft.trim()) {
                      e.preventDefault();
                      chooseModel(backend, customModelDraft.trim());
                      setCustomModelOpen(false);
                      tell(`已切换为 ${customModelDraft.trim()}`);
                    }
                  }}
                  placeholder="输入模型 ID，如 deepseek-v4-pro"
                />
                <button
                  type="button"
                  className="btn-primary xs"
                  onClick={() => {
                    if (!customModelDraft.trim()) return;
                    chooseModel(backend, customModelDraft.trim());
                    setCustomModelOpen(false);
                    tell(`已切换为 ${customModelDraft.trim()}`);
                  }}
                >
                  应用
                </button>
              </div>
            )}

            <div className="muted-xs row-between">
              <span className="truncate">
                当前：{BACKEND_LABELS[backend] || backend} · {selectedModel}
              </span>
              <span className="muted-xs" style={{ flex: "none" }}>
                支持 Ctrl+V 贴图
              </span>
            </div>
          </div>

          <div className="chat-messages">
            {!messages.length && (
              <div className="chat-welcome">
                <p className="muted-sm">
                  浏览论文时可随时<strong>划词翻译/精讲</strong>、
                  <strong>框选截图 (Alt+S)</strong> 或直接
                  <strong> Ctrl+V 粘贴截图</strong>提问，上方可随时切换不同模型。
                </p>
                <div className="quick-prompts">
                  {[
                    "推导并解释当前页的核心数学公式与符号含义",
                    "梳理本文的核心方法流程与关键假设",
                    "总结本文实验设计、主要基线和最明显的局限",
                  ].map((qp) => (
                    <button
                      type="button"
                      key={qp}
                      className="quick-chip"
                      disabled={asking}
                      onClick={() => sendQuestion(qp)}
                    >
                      {qp}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m, idx) => {
              const prevUser = m.role === "assistant" ? findPrevUserMsg(idx) : null;
              return (
                <div
                  key={m.id}
                  className={"chat-bubble " + (m.role === "user" ? "user" : "ai")}
                >
                  <div className="chat-bubble-meta">
                    <span className="truncate">
                      {m.role === "user"
                        ? `你 · 第 ${m.page || "?"} 页`
                        : `${BACKEND_LABELS[m.backend] || m.backend}${m.model ? " · " + m.model : ""}`}
                    </span>
                    <div className="row-actions" style={{ position: "relative" }}>
                      <span className="tabular">{fmtTime(m.created)}</span>
                      {m.role === "assistant" && prevUser && (
                        <button
                          type="button"
                          className="icon-btn xxs"
                          title="换个模型重新回答此问题"
                          disabled={asking}
                          onClick={() =>
                            setRetryMenuForId((cur) => (cur === m.id ? 0 : m.id))
                          }
                        >
                          <RotateCcw size={12} />
                        </button>
                      )}
                      {m.role === "assistant" && (
                        <button
                          type="button"
                          className="icon-btn xxs"
                          title="复制 Markdown"
                          onClick={() => {
                            navigator.clipboard?.writeText(m.content);
                            setCopiedId(m.id);
                            setTimeout(() => setCopiedId(0), 1500);
                          }}
                        >
                          {copiedId === m.id ? (
                            <Check size={12} />
                          ) : (
                            <Copy size={12} />
                          )}
                        </button>
                      )}
                      {retryMenuForId === m.id && prevUser && (
                        <div
                          className="retry-model-menu"
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          <div className="muted-xs mb-1">选择模型重新回答：</div>
                          {modelOptions.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className="retry-model-item"
                              onClick={() => {
                                chooseModel(opt.backend, opt.model);
                                sendQuestion(
                                  prevUser.content,
                                  prevUser.quote,
                                  prevUser.page || pageNum,
                                  {
                                    backend: opt.backend,
                                    model: opt.model,
                                    existingImages: prevUser.images || [],
                                  },
                                );
                              }}
                            >
                              <span
                                className={
                                  "avail-dot " + (opt.available ? "ok" : "off")
                                }
                              />
                              <span className="truncate">{opt.label}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {m.quote && (
                    <blockquote className="chat-quote">{m.quote}</blockquote>
                  )}

                  {m.images?.length > 0 && (
                    <div className="chat-imgs">
                      {m.images.map((src, i) => (
                        <img
                          key={i}
                          src={src}
                          alt="论文截图"
                          className="chat-attach-img"
                          onClick={() => setLightboxSrc(src)}
                        />
                      ))}
                    </div>
                  )}

                  {m.role === "assistant" ? (
                    <RichMarkdown
                      content={m.content}
                      onImageClick={(src) => setLightboxSrc(src)}
                    />
                  ) : (
                    <div className="pre">{m.content}</div>
                  )}
                </div>
              );
            })}

            {asking && (
              <div className="chat-bubble ai">
                <div className="inline-status">
                  <RefreshCw size={14} className="spin" />
                  <span>
                    {selectedModel || BACKEND_LABELS[backend]} 正在研读第{" "}
                    {pageNum} 页并生成解答…
                  </span>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <form
            className="chat-composer"
            onSubmit={(e) => {
              e.preventDefault();
              sendQuestion();
            }}
          >
            {(pendingQuote || pendingImage) && (
              <div className="composer-attachments">
                {pendingQuote && (
                  <div className="attach-quote">
                    <span className="truncate">
                      引用 P{pageNum}：{pendingQuote}
                    </span>
                    <button
                      type="button"
                      className="icon-btn xxs"
                      onClick={() => setPendingQuote("")}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
                {pendingImage && (
                  <div className="attach-img-pill">
                    <img
                      src={pendingImage}
                      alt="待发送截图"
                      onClick={() => setLightboxSrc(pendingImage)}
                    />
                    <span className="muted-xs">已附带公式/图表截图</span>
                    <button
                      type="button"
                      className="icon-btn xxs"
                      onClick={() => setPendingImage("")}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="composer-row">
              <textarea
                ref={composerInputRef}
                rows={2}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    sendQuestion();
                  }
                }}
                placeholder={`用 ${selectedModel || "AI"} 针对第 ${pageNum} 页提问…（支持 Ctrl+V 粘贴截图，Enter 发送）`}
              />
              <button
                type="submit"
                className="btn-primary send-btn"
                disabled={asking || (!question.trim() && !pendingImage)}
                title="发送提问"
              >
                <Send size={15} />
              </button>
            </div>
          </form>
        </aside>
      </div>

      {lightboxSrc && (
        <div
          className="lightbox-backdrop"
          onClick={() => setLightboxSrc(null)}
        >
          <img
            src={lightboxSrc}
            alt="放大预览"
            className="lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
          <button
            type="button"
            className="lightbox-close"
            onClick={() => setLightboxSrc(null)}
          >
            <X size={20} />
          </button>
        </div>
      )}
    </div>
  );
}
