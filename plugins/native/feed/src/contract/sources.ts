import { runIsMissed } from "@molis-ai/molis-work-contracts/platform/actions";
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

export function sourceDeletedAt(source: Pick<SourceRecord, "config">): string | null {
  const lifecycle = source.config._molis_work_lifecycle;
  if (!lifecycle || typeof lifecycle !== "object" || Array.isArray(lifecycle)) return null;
  const value = (lifecycle as Record<string, unknown>).deleted_at;
  return typeof value === "string" && value ? value : null;
}

type IntervalSchedule = Extract<SourceSchedule, { mode: "interval" }> & { readonly next_pull_at: string };
/** How a source is pulled on its own, or null when it is not: by hand only, off, paused, deleted, or without its account. */
export function pullSchedule(source: Pick<SourceRecord, "config" | "enabled" | "status" | "schedule">): IntervalSchedule | null {
  const { schedule } = source;
  if (sourceDeletedAt(source) || !source.enabled || source.status === "paused" || source.status === "disconnected") return null;
  return schedule.mode === "interval" && schedule.enabled && schedule.next_pull_at !== null && Number.isFinite(Date.parse(schedule.next_pull_at)) ? schedule as IntervalSchedule : null;
}
/** When it is pulled next. The platform passes over the times nothing was running for, so one long gone stands for the next of its interval. */
export function nextPullAt(source: Parameters<typeof pullSchedule>[0], now: number): string | null {
  const schedule = pullSchedule(source);
  if (!schedule || !runIsMissed(schedule.next_pull_at, now)) return schedule?.next_pull_at ?? null;
  const at = Date.parse(schedule.next_pull_at), step = schedule.interval_minutes * 60_000;
  return new Date(at + (Math.floor((now - at) / step) + 1) * step).toISOString();
}
