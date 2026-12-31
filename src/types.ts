export interface DomainProfile {
  id: number;
  preset_key: string;
  name: string;
  description: string;
  focus_keywords: string[];
  method_keywords: string[];
  core_venues: string[];
  prompt_context: string;
  ingest_mode: "direct" | "screen_first";
  updated: string;
}

export interface DomainPreset extends Omit<DomainProfile, "id" | "updated"> {
  default_feeds: { name: string; query: string }[];
}

export interface Topic {
  id: number;
  name: string;
  query: string;
  enabled: number;
  parent_id: number | null;
  description: string;
  keywords: string[];
  venues: string[];
  color: string;
  sort_order: number;
  direct_count: number;
  paper_count: number;
  tracker_count: number;
  unread_tracker: number;
}

export type TrackerKind =
  | "github"
  | "scholar"
  | "rss"
  | "researchgate"
  | "google_scholar"
  | "homepage"
  | "custom";

export interface TopicTracker {
  id: number;
  feed_id: number | null;
  name: string;
  kind: TrackerKind;
  target: string;
  scholar_query: string;
  note: string;
  meta: Record<string, any>;
  last_checked: string;
  last_error: string;
  created: string;
  unread_count: number;
  item_count: number;
}

export interface TrackerItem {
  id: number;
  tracker_id: number;
  tracker_name: string;
  tracker_kind: TrackerKind;
  feed_id: number | null;
  external_id: string;
  kind: "repo" | "release" | "paper" | "post" | "update";
  title: string;
  summary: string;
  url: string;
  published_at: string;
  metrics: Record<string, any>;
  payload: Record<string, any>;
  is_read: number;
  created_at: string;
}

export interface SyncRecord {
  key: string;
  checked: string;
  error: string;
  total: number;
  next_at: string;
  start: string;
  stop: string;
  cursor: string;
}

export interface AIOverview {
  id: number;
  summary: string;
  score: number;
  scores?: Record<string, number>;
  structured?: {
    problem?: string;
    core_idea?: string;
    datasets?: string[];
    baselines?: string[];
    key_metrics?: string;
    open_gap?: string;
    tags?: string[];
  };
  quality: string;
  level: string;
}

export interface PaperListItem {
  id: number;
  title: string;
  fav: number;
  state: string;
  tags: number[];
  citations: number;
  concepts: string[];
  importance: number;
  tier: "must_read" | "classic" | "high" | "standard";
  signals: string[];
  core_venue: boolean;
  version_count: number;
  primary: {
    id: number;
    kind: string;
    edition_key: string;
    public_date: string;
    venue: string;
    provider: string;
    url: string;
    pdf: string;
    status: string;
    authors: string[];
    author_count: number;
    abstract_preview: string;
    has_abstract: boolean;
    has_cached_pdf?: boolean;
    cached_pdf_pages?: number;
    ai?: AIOverview | null;
  };
}

export interface PaperEdition {
  id: number;
  work_id: number;
  kind: string;
  edition_key: string;
  public_date: string;
  venue: string;
  url: string;
  status: string;
  authors: string[];
  abstract: string;
  provider: string;
  pdf: string;
  citations: number;
  concepts: string[];
  references_count: number;
  has_cached_pdf?: boolean;
  cached_pdf_pages?: number;
  ai?: AIOverview | null;
}

export interface PaperDetail {
  id: number;
  title: string;
  fav: number;
  state: string;
  tags: number[];
  citations: number;
  concepts: string[];
  importance: number;
  tier: string;
  signals: string[];
  core_venue: boolean;
  note: string;
  note_updated: string;
  versions: PaperEdition[];
}

export type ChatBackend = "http" | "opencode" | "codex" | "agy";

export interface ModelPreset {
  backend: ChatBackend;
  model: string;
  label: string;
}

export interface ModelOption extends ModelPreset {
  id: string;
  available: boolean;
  custom?: boolean;
}

export interface AgentConfig {
  id: number;
  default_backend: "http" | "codex" | "agy";
  codex_cmd: string;
  codex_model: string;
  agy_cmd: string;
  agy_model: string;
  model_presets?: ModelPreset[];
  model_options?: ModelOption[];
  updated: string;
  available: {
    http: boolean;
    http_direct?: boolean;
    opencode?: boolean;
    codex: boolean;
    agy: boolean;
  };
}

export interface TranslateResult {
  translation: string;
  model: string;
  backend: ChatBackend;
  target_lang: string;
  mode: "translate" | "explain";
  source_text: string;
  cached: boolean;
}

export interface PaperFigure {
  id: string;
  page: number;
  rel_path: string;
  url: string;
  width: number;
  height: number;
}

export interface PaperPdfInfo {
  ready: boolean;
  edition_id: number;
  url?: string;
  page_count?: number;
  figures: PaperFigure[];
  updated?: string;
}

export interface PaperChatMessage {
  id: number;
  work_id: number;
  edition_id: number;
  role: "user" | "assistant";
  backend: string;
  model: string;
  content: string;
  page: number;
  quote: string;
  images: string[];
  created: string;
}

export interface AutomationConfig {
  id: number;
  daily_enabled: number;
  daily_hour: number;
  sync_trackers: number;
  auto_download_oa: number;
  auto_summarize: number;
  proxy_prefix: string;
  last_daily_run: string;
  updated: string;
  stats: {
    total_papers: number;
    reviewed_papers: number;
    unreviewed_papers: number;
    cached_pdfs: number;
  };
}

export interface BootstrapData {
  profile: DomainProfile;
  presets: DomainPreset[];
  topics: Topic[];
  agent_config?: AgentConfig;
  automation?: AutomationConfig;
  sync: SyncRecord[];
  home: string;
}

export type SmartView =
  | "all"
  | "must_read"
  | "classic"
  | "fav"
  | "unread"
  | "undownloaded"
  | "unclassified";

declare global {
  interface Window {
    desktop: {
      setTheme(choice: "light" | "dark"): Promise<boolean>;
      chooseSource(kind: "folder" | "document"): Promise<string | undefined>;
      exportProject(id: number, ext: string, name: string): Promise<boolean>;
      campusFetchPdf(
        editionId: number,
        url: string,
        title: string,
        opts?: { silent?: boolean; timeoutMs?: number },
      ): Promise<{
        ok: boolean;
        silent?: boolean;
        needsAuth?: boolean;
        info?: PaperPdfInfo;
        domains?: string[];
        canceled?: boolean;
        error?: string;
      }>;
      campusOpenPortal(url: string, label: string): Promise<string[]>;
      campusOpenExternal(url: string): Promise<{ ok: boolean; url: string }>;
      campusOpenExternalAndWatch(
        editionId: number,
        url: string,
        opts?: { timeoutMs?: number },
      ): Promise<{
        ok: boolean;
        fileName?: string;
        info?: PaperPdfInfo;
        domains?: string[];
        canceled?: boolean;
        timeout?: boolean;
        error?: string;
      }>;
      campusCancelWatch(): Promise<boolean>;
      getCampusDomains(): Promise<string[]>;
      getCampusSettings(): Promise<{ directProxy: boolean; domains: string[] }>;
      setCampusProxyMode(directProxy: boolean): Promise<{ directProxy: boolean }>;
      clearCampusSession(): Promise<boolean>;
      getFilePath(file: File): string;
      getDroppedFilePath?(file: File): Promise<string>;
    };
  }
}
