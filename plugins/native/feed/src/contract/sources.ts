import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
export type SourceStatus = "active" | "paused" | "error" | "disconnected";
/** Identity for the Sources owner's portable project section, not a plugin or authorization. */
export const SOURCE_CONTENT_REPLICA_ID = 'sources_content';
export type SourceSyncKind = "public_source" | "github" | "gmail" | "connector" | "manual";

export function isAccountConnectorSyncKind(
  kind: string,
): kind is Extract<SourceSyncKind, "github" | "gmail" | "connector"> {
  return kind === "github" || kind === "gmail" || kind === "connector";
}
export type SourceHistoryDecision = "retain_history" | "delete_local_history";
export type SourceSchedule =
  | { mode: "manual" }
  | {
      mode: "interval";
      enabled: boolean;
      interval_minutes: number;
      next_pull_at: string | null;
    };

/** Durable desired state. Listener cursor, lease and retry state are deliberately absent. */
export interface SourceRecord {
  project_id: string;
  source_id: string;
  kind: string;
  definition_id: string | null;
  sync_kind: SourceSyncKind;
  name: string;
  description: string;
  status: SourceStatus;
  enabled: boolean;
  origin: "molis_work";
  config: Record<string, unknown>;
  schedule: SourceSchedule;
  connection_ref: string | null;
  account_label: string | null;
  last_sync_at: string | null;
  last_outcome: string | null;
  last_error_code: string | null;
  imported_at: string;
  updated_at: string;
}

export interface SourceQuery {
  list(projectId: string, includeDeleted?: boolean): SourceRecord[];
  get(projectId: string, sourceId: string): SourceRecord;
}

export interface SourceCommands {
  save(source: SourceRecord): SourceRecord;
  setEnabled(projectId: string, sourceId: string, enabled: boolean, at?: string): SourceRecord;
  retire(
    projectId: string,
    sourceId: string,
    historyDecision: SourceHistoryDecision,
    at?: string,
  ): SourceRecord;
}

export interface SourceEvent {
  event_id: string;
  project_id: string;
  source_id: string;
  type: "source.created" | "source.updated" | "source.status_changed" | "source.retired";
  payload: Record<string, unknown>;
  at: string;
}

export interface SourceEvents {
  list(projectId: string, sourceId?: string): SourceEvent[];
}

export interface SourcesApi {
  readonly query: SourceQuery;
  readonly commands: SourceCommands;
  readonly events: SourceEvents;
}

/** Nothing comes from it until the person looks: it lost its account, or the last fetch failed. */
export const sourceStuck = (source: Pick<SourceRecord, "status" | "last_error_code" | "last_outcome">): boolean => source.status === "disconnected" || source.status === "error"
  || source.last_error_code === "feed.auth_required" || source.last_outcome === "failed" && !!source.last_error_code;

export function sourceDeletedAt(source: Pick<SourceRecord, "config">): string | null {
  const lifecycle = source.config._molis_work_lifecycle;
  if (!isRecord(lifecycle)) return null;
  const value = (lifecycle as Record<string, unknown>).deleted_at;
  return typeof value === "string" && value ? value : null;
}
