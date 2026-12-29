import type { Blueprint } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { OnboardingDraftBatch, OnboardingDocumentsResult } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { AgentPendingQuestion, AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { ArrangementPlugin, ArrangementProposal, ArrangementTargetKind } from "@molis-ai/molis-work-contracts/services/arrangement";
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
  document_takers?: Taker[];
  folder_takers?: Taker[];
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
export type NotTaken = "not_default" | "unavailable" | "moved" | "refused";
export interface Journey {
  id: string;
  phase: "selecting" | "reading" | "arranging" | "review" | "failed" | "adopting" | "complete";
  sources: Source[];
  model: string | null;
  error: string | null;
  summary: { title: string; body: string; truncated: boolean; references: Reference[] } | null;
  project_id: string;
  project_title?: string | null;
  /** What the person wrote before the conversation, and the ready-made scene they picked instead. */
  wish?: string;
  /** `answer`: what they said to the one thing the scene asks; null once they left it, absent while it is still to be asked. */
  pick?: { scene_id: string; answer?: AgentQuestionAnswer | null; title?: string; first_task?: string; personal?: boolean };
  arrangement?: { target: ArrangementTargetKind; work_id?: string; proposal: ArrangementProposal | null; replaced?: { change_id: string } };
  /** The folder the person chose for the code. */
  code_folder?: string;
  existing?: boolean;
  failure_kind?: string | null;
  adoption?: { title: string; body: string; blank: boolean; take?: { plugin_id: string; surface: string } };
  take_result?: { open: { item_id: string; title: string } | null; materials: number; of: number; not_taken?: NotTaken };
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
  /** Where a kept summary opens (external-session rounds). */
  summary_open?: OnboardingDocumentsResult["parts"][number]["open"] | null;
  auto_start?: boolean;
  previewed?: boolean;
  requires_reselection?: boolean;
  oauth_status?: "pending" | "connected" | "cancelled" | "failed";
  reading_bytes?: { done: number; total: number };
}
/** What an existing project looks like before the round changes it. */
export interface Space { title: string; plugins: ArrangementPlugin[]; roles: string[] }
export interface TalkRound {
  run_id: string;
  text: string;
  phase: string;
  turns: { kind: string; text: string }[];
  awaiting_input: readonly AgentPendingQuestion[];
  stop_reason?: string;
}
/** The round's conversation, as the Assistant's own endpoint answers it. */
export interface Talk { work: { work_id: string; state: string }; rounds: TalkRound[] }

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
  /** Null when the person closed the chooser. */
  context_directory_authorize: Grant | null;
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
export interface SessionCounts {
  allowed: boolean;
  readable: number;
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

/** What the person changed in the plan before adopting it. Kept in the page: the scene itself stays as it was proposed. */
export class Choices {
  title: string | null = null;
  firstTask: string | null = null;
  /** Where the person said a new space goes; null while the scene decides. */
  personal: boolean | null = null;
  left = new Set<string>();
  /** The to-dos found in the materials that are kept; null until the person looks, which keeps them all. */
  drafts: Set<string> | null = null;
  take: string | null = null;
  documents = "";
}

/** The step the person is on, among those the round's own phase leaves open. */
export type At = "ask" | "materials" | "model" | "talk" | "plan";
export class Page {
  busy = false;
  /** Counts edits, including typing the original words back while a press is waiting. */
  wishEdits = 0;
  error: Problem = "";
  loadError: unknown = "";
  at: At = "ask";
  /** The round changes a project the person has: adds to it, or tidies it. */
  tidy = false;
  /** A folder was opened as the project, so the materials step names it. */
  opened = false;
  title = "";
  adding: "browser" | "account" | null = null;
  /** The files are listed one by one, and how many of them. */
  listing = false;
  shown = 200;
  /** Sources taken off the list on the materials step stay there, unticked, until the person leaves it. */
  unticked = new Set<SourceKind>();
  /** The chosen folder has nothing that can be read, or this computer does not let it be read. */
  folder: { state: "empty" | "closed"; name: string; kind: SourceKind } | null = null;
  /** The person would rather see the plan than answer: a question that arrives is left to the Assistant. */
  decide = false;
  /** The person puts their own saved setups in order: whose name the actions stand beside, and the one that is trimmed now. */
  sorting: { at: string; trim: { id: string; whole: Blueprint; left: Set<string>; open: string; shown: boolean } | null } | null = null;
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

export const sameJourney = (current: Journey | null, origin: Pick<Journey, "id" | "project_id">) =>
  current?.id === origin.id && current.project_id === origin.project_id;

/** The selection is snapshotted now, then written after the preceding save. Nothing is written once the round has moved on. */
export function createSaves(selection: Selection) {
  let queue: Promise<unknown> = Promise.resolve(), inputTimer = 0;

  function save() {
    clearTimeout(inputTimer); inputTimer = 0;
    const journey = selection.journey!, { id, project_id, wish, pick } = journey;
    if (journey.phase !== "selecting") return queue;
    const sources = journey.sources.map(({ references, issues, error, skipped, held_secrets, reused_references, reading, ...source }) => structuredClone(source));
    const body = { sources, auto_start: journey.auto_start === true, previewed: journey.previewed === true, ...(wish ? { wish } : {}), ...(pick ? { pick: { ...pick } } : {}) };
    const next = queue.catch(() => {}).then(async () => {
      const saved = await api<Journey>(contextPath + "/" + id + "/selection", body);
      if (!sameJourney(selection.journey, { id, project_id })) return saved;
      for (const kept of saved.sources) {
        const source = selection.source(kept.kind);
        if (source) Object.assign(source, { references: kept.references, reused_references: kept.reused_references, held_secrets: kept.held_secrets, staged_digests: kept.staged_digests });
      }
      return saved;
    });
    queue = next;
    return next;
  }
  return {
    save,
    later(failed: (error: unknown) => void) {
      clearTimeout(inputTimer);
      inputTimer = window.setTimeout(() => { save().catch(failed); }, 400);
    },
    flush: () => inputTimer ? save() : queue,
  };
}
export type Saves = ReturnType<typeof createSaves>;
