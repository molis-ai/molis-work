import type { OnboardingDraftBatch, OnboardingDocumentsResult } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";

/** Only the fields the page reads or edits in the Host's /api/onboarding/context responses. */
export interface Taker {
  plugin_id: string;
  name: string;
}
export interface Config {
  model?: string | null;
  ai_available?: boolean;
  resume?: { id: string; title?: string } | null;
  mailboxes?: { service_id: string; title: string; account_title?: string; configured: boolean; connections: ConnectorConnectionView[] }[];
  draft_takers?: Taker[];
  document_takers?: Taker[];
}
export interface Reference {
  label: string;
  title: string;
  path: string;
  version: number;
  text: { sha256: string; bytes: number };
  original: { filename: string; sha256: string; size_bytes: number };
  recognized_by_content?: boolean;
  used_in_summary?: boolean;
  adopted?: boolean;
  duplicate_of?: string;
  secret_mode?: "strip";
}
export interface SourceFile {
  path: string;
  size: number;
  modified_ms: number;
  identity: string;
}
export interface FileMetadata {
  files: SourceFile[];
  skipped: number;
  truncated: boolean;
  cancelled?: boolean;
  total_entries?: number;
  skipped_reasons?: { ignored: number; secret: number; unreadable: number; time?: number };
  ignored_rules?: string[];
}
export interface Source {
  kind: SourceKind;
  selected: boolean;
  path?: string;
  files?: { path: string; staged?: string; reason?: string }[];
  staged_digests?: Record<string, string>;
  text?: string;
  url?: string;
  service_id?: string;
  connection_id?: string;
  days?: number;
  metadata?: FileMetadata;
  excluded?: string[];
  references?: Reference[];
  skipped?: number;
  issues?: { path: string; reason: string }[];
  error?: string;
  held_secrets?: { key: string; path: string; size_bytes: number; preview_names: string[] }[];
  reused_references?: Reference[];
  reading?: { done: number; total: number };
}
export interface Timing {
  ms: number;
  calls: number;
}
export type NotTaken = "unavailable" | "moved" | "refused";
export interface Journey {
  id: string;
  phase: "selecting" | "reading" | "review" | "failed" | "adopting" | "complete";
  sources: Source[];
  model: string | null;
  error: string | null;
  summary: { title: string; body: string; truncated: boolean; references: Reference[] } | null;
  project_id: string;
  project_title?: string | null;
  takers?: Taker[];
  summary_open?: OnboardingDocumentsResult["parts"][number]["open"] | null;
  existing?: boolean;
  failure_kind?: string | null;
  last_read_paths?: string[];
  scope_delta?: { added: string[]; added_count: number; removed: string[]; removed_count: number; reused: number } | null;
  stale_summary?: { title: string; body: string; truncated: boolean } | null;
  late_ignored?: { model: string | null } | null;
  adoption?: { title: string; body: string; blank: boolean; take?: { surface: string } };
  take_result?: { open: { item_id: string; title: string } | null; materials: number; of: number; not_taken?: NotTaken };
  drafts_taker?: string;
  drafts?: {
    plugin_id: string | null;
    surface: string | null;
    status: "pending" | "ready" | "failed" | "none";
    batches: { batch_id: string; snapshot: OnboardingDraftBatch | null }[];
    total: number;
    error: string | null;
    added?: string[];
    timing: Timing;
  };
  auto_start?: boolean;
  previewed?: boolean;
  requires_reselection?: boolean;
  needs_model?: boolean;
  oauth_status?: "pending" | "connected" | "cancelled" | "failed";
  synthesis?: { stage: number; completed: number; total: number; batches: { done: number; all: number }; timing: Timing };
  reading_bytes?: { done: number; total: number };
}

export type SourceKind = keyof typeof names;
export const names = {
  downloads: "workbench.context-onboarding.downloads",
  documents: "workbench.context-onboarding.documents",
  desktop: "workbench.context-onboarding.desktop",
  custom: "workbench.context-onboarding.another-folder",
  files: "workbench.context-onboarding.pick-files",
  directory: "workbench.context-onboarding.folder-materials",
  sessions: "workbench.context-onboarding.sessions",
  browser: "workbench.context-onboarding.browser-content",
  mail: "workbench.context-onboarding.work-email",
  chat: "workbench.context-onboarding.chat-history",
};
export interface Step {
  kind: string;
  view: string;
  step: string;
  bar: { start: string; center: string; end: string };
  html?: string;
  left?: string;
  right?: string;
  rightCls?: string;
  modelFailure?: { error: unknown } | null;
}
export type Render = (focus?: string, part?: "right") => void;

// IndexedDB keeps the File's bytes but does not reliably clone webkitRelativePath.
export type UploadFile = { path: string; file: File };
export const pickedFile = (file: File): UploadFile => ({ path: file.webkitRelativePath || file.name, file });

export type Scan = {
  kind: SourceKind;
  list: UploadFile[];
  chosen: UploadFile[];
  index: number;
  bytes: number;
  reasons: NonNullable<FileMetadata["skipped_reasons"]>;
  rules: string[];
  baseEntries: number;
  dupEntries: number;
};
export type Grant = { id: SourceKind; path?: string; state: string };
interface DirectoryCommands {
  context_directory_status: Grant[];
  context_directory_authorize: Grant;
  context_directory_forget: Grant;
  context_directory_preview: FileMetadata;
  context_directory_stage: { path: string; staged?: string; reason?: string };
}
type ScanEvent = { id: string; visited: number; kept: number; bytes: number };
type Desktop = {
  core: { invoke<K extends keyof DirectoryCommands>(command: K, args?: Record<string, unknown>): Promise<DirectoryCommands[K]> };
  event?: { listen(name: string, receive: (event: { payload: ScanEvent }) => void): Promise<unknown> };
};
export const desktop = (globalThis as typeof globalThis & { __TAURI__?: Desktop }).__TAURI__;
export const native = Boolean(desktop?.core?.invoke);
export const invoke = <K extends keyof DirectoryCommands>(command: K, args?: Record<string, unknown>) => desktop!.core.invoke(command, args);

export const uploadsByPath = (files: readonly UploadFile[]) => {
  const taken = new Map<string, File>();
  for (const { path: name, file } of files) {
    let path = name;
    for (let n = 2; taken.has(path); n++) path = "(" + n + ")/" + name;
    taken.set(path, file);
  }
  return taken;
};

export type Problem = string | object;
export type Intro = "opening" | "language" | "appearance" | null;
export interface SessionCounts {
  allowed: boolean;
  readable: number;
  reported: number;
  blocked: number;
  error?: Problem;
}

/** One page, one mutable selection. Only Host replies replace the current journey. */
export class Selection {
  config: Config = {};
  journey: Journey | null = null;
  sessions: SessionCounts | null = null;
  grants: Partial<Record<SourceKind, Grant>> = {};
  uploads = new Map<SourceKind, UploadFile[]>();
  source = (kind: string) => this.journey!.sources.find((s) => s.kind === kind);
  existing = () => Boolean(this.journey?.existing);
  picked = () => this.journey!.sources.filter((s) => s.selected && (s.kind !== "sessions" || this.existing()));
}

export class Progress {
  counting: { done: number; total: number; kept: number; bytes: number; nativeDir?: boolean; saving?: boolean } | null = null;
  readingLocal = "";
  uploading: { k: number; n: number; done: number; total: number } | null = null;
  pausedScan: Scan | null = null;
  pausedUploads = new Map<string, Scan>();
  partialRestoredKinds = new Set<string>();
}

export class Choices {
  takePicked = "";
  documentsPicked = "";
  draftsPicked = "";
  draftPicked: Set<string> | null = null;
  takeNotice: NotTaken | "partial" | "" = "";
}

export class Page {
  busy = false;
  error: Problem = "";
  loadError: unknown = "";
  introStep: Intro = null;
  expanded: string | null = null;
  blank = false;
  blankName = "";
  materialsOnly = false;
  editing = false;
  reviewFiles = false;
  folded = new Set<string>();
  scopeVisible: Record<string, number> = {};
  mrFilter = "all";
}

export const contextPath = "/api/onboarding/context";
export const api = <T>(path: string, body?: unknown) =>
  molisWorkRequest<T>(path, { body, fallback: globalThis.t.text("workbench.context-onboarding.request-failed-try-again") });
export const failureText = (value: unknown) => (typeof value === "string" ? value : molisWorkRequest.text(value));
export const keepFailure = (err: unknown): Problem =>
  err && typeof err === "object" ? err : globalThis.t.text("workbench.context-onboarding.request-failed-try-again");

export function journeyRequests(selection: Selection) {
  const params = new URLSearchParams(location.search),
    project = params.get("project");
  const projectQuery = project ? "?project=" + encodeURIComponent(project) : "";
  const readConfig = () => api<Config>(contextPath + projectQuery);
  const endpoint = (suffix?: string) => contextPath + "/" + selection.journey!.id + (suffix ? "/" + suffix : "");
  const readJourney = (id: string) => api<Journey>(contextPath + "/" + encodeURIComponent(id) + projectQuery);
  return { params, project, endpoint, readConfig, readJourney };
}
export type Requests = ReturnType<typeof journeyRequests>;

/** A selection or draft is snapshotted now, then written after the preceding save. */
export function createSaves(selection: Selection, choices: Choices) {
  let queue: Promise<unknown> = Promise.resolve();
  let inputTimer = 0;

  function save() {
    clearTimeout(inputTimer);
    const journey = selection.journey!;
    const id = journey.id;
    const sources = journey.sources.map(({ references, issues, error, skipped, held_secrets, reused_references, reading, ...s }) =>
      JSON.parse(JSON.stringify(s)),
    );
    const auto_start = journey.auto_start === true,
      previewed = journey.previewed === true;
    const next = queue
      .catch(() => {})
      .then(async () => {
        const saved = await api<Journey>(contextPath + "/" + id + "/selection", {
          sources,
          auto_start,
          previewed,
          ...(choices.draftsPicked ? { drafts_taker: choices.draftsPicked } : {}),
        });
        const current = selection.journey;
        if (current && current.id === id) {
          current.scope_delta = saved.scope_delta;
          current.stale_summary = saved.stale_summary;
          current.summary = saved.summary;
          for (const ss of saved.sources) {
            const cur = selection.source(ss.kind);
            if (cur) {
              cur.references = ss.references;
              cur.reused_references = ss.reused_references;
              cur.held_secrets = ss.held_secrets;
              cur.staged_digests = ss.staged_digests;
            }
          }
        }
        return saved;
      });
    queue = next;
    return next;
  }
  function scheduleSave(failed: (error: unknown) => void) {
    clearTimeout(inputTimer);
    inputTimer = window.setTimeout(() => {
      inputTimer = 0;
      save().catch(failed);
    }, 400);
  }
  function flushInput() {
    if (!inputTimer) return;
    clearTimeout(inputTimer);
    inputTimer = 0;
    return save();
  }
  function preserveEdits() {
    const summary = selection.journey!.summary;
    if (!summary) return;
    const name = document.getElementById("cx-project-title") as HTMLInputElement | null;
    const body = document.getElementById("cx-summary-editor") as HTMLTextAreaElement | null;
    if (name) summary.title = name.value;
    if (body) summary.body = body.value;
  }
  function saveDraft() {
    const { id, summary } = selection.journey!;
    const draft = { title: summary!.title, body: summary!.body };
    const next = queue.catch(() => {}).then(() => api(contextPath + "/" + id + "/draft", draft));
    queue = next;
    return next;
  }
  return { save, scheduleSave, flushInput, preserveEdits, saveDraft, pending: () => queue };
}
export type Saves = ReturnType<typeof createSaves>;
