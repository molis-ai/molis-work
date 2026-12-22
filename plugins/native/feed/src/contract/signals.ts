import type { RawEventAdapter } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorHostApi, ConnectorRawEvent } from "@molis-ai/molis-work-contracts/services/connector-host";

export interface SignalPage { limit?: number; offset?: number }
export interface SignalAdapterRef {
  plugin_id: string;
}
export const SIGNAL_CONTENT_REPLICA_ID = "signals_content";

export interface SignalDraft {
  project_id: string;
  source_id: string;
  provider_dedupe_id: string;
  kind: string;
  /** Provider event time. A poll without source time still has an observation timestamp. */
  occurred_at: string | null;
  observed_at: string;
  payload: Record<string, unknown>;
  content_refs?: string[];
  raw_event_id: string;
  adapter: SignalAdapterRef;
  provenance: Record<string, unknown>;
}

export interface SignalRecord extends SignalDraft {
  signal_id: string;
  revision: number;
  content_hash: string;
  validation: "accepted";
  superseded_by: string | null;
  withdrawn_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SignalReceipt {
  signal: SignalRecord;
  created: boolean;
  changed: boolean;
  deduped: boolean;
}

export interface SignalQuery {
  get(projectId: string, signalId: string): SignalRecord;
  list(projectId: string, sourceId?: string, page?: SignalPage): SignalRecord[];
}

export interface SignalCommands {
  submitDraft(draft: SignalDraft): SignalReceipt;
  deleteBySource(sourceId: string): void;
}

export interface SignalEvent {
  event_id: string;
  project_id: string;
  signal_id: string;
  source_id: string;
  type: "signal.accepted" | "signal.changed";
  revision: number;
  at: string;
}

export interface SignalEvents {
  list(projectId: string, sourceId?: string, page?: SignalPage): SignalEvent[];
}

export interface SignalsApi {
  readonly query: SignalQuery;
  readonly commands: SignalCommands;
  readonly events: SignalEvents;
}

export interface ListenerCheckpoint {
  project_id: string;
  source_id: string;
  cursor: unknown;
  state: "idle" | "listening" | "retry_wait" | "quarantined";
  attempt: number;
  retry_at: string | null;
  last_error_code: string | null;
  updated_at: string;
}

export interface ListenerRunRecord {
  run_id: string;
  operation_id: string;
  project_id: string;
  source_id: string;
  phase: "running" | "terminal" | "interrupted";
  outcome: string | null;
  created_count: number;
  deduped_count: number;
  recovery_count: number;
  empty: boolean;
  error_code: string | null;
  connector_receipt: Record<string, unknown> | null;
  started_at: string;
  completed_at: string | null;
  updated_at: string;
}

export interface ListenerRunReceipt extends ListenerRunRecord {
  replayed: boolean;
  accepted: Array<{ event: ConnectorRawEvent; receipt: SignalReceipt }>;
}

export interface ListenerHostApi {
  readonly connector: ConnectorHostApi;
  checkpoint(projectId: string, sourceId: string): ListenerCheckpoint;
  getRunByOperationId(projectId: string, operationId: string): ListenerRunRecord | null;
  listRuns(projectId: string): ListenerRunRecord[];
  recoverInterruptedRuns(): number;
  run(input: {
    project_id: string;
    source_id: string;
    connection_id: string;
    operation_id: string;
    adapter: RawEventAdapter;
    intent?: Record<string, unknown>;
    signal?: AbortSignal;
    /** Recheck caller authority before persisting each asynchronous result. */
    beforeEffect?(): Promise<void>;
  }): Promise<ListenerRunReceipt>;
}
