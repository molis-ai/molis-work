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
  secret_mode?: "strip" | "raw";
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
