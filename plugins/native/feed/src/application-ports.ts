import type { SourcesApi } from "./contract/sources.js";
import type { SignalCommands } from "./contract/signals.js";
import type { FeedApi } from "./contract/feed.js";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ListenerCheckpoint, ListenerRunRecord } from "./contract/listener.js";
import type { FeedArtifactProducer, FeedOutRuleStore } from "./out-rules.js";
import type { FeedItemRecord, FeedOutRuleRecord } from "./projection.js";
import type { FeedSourceHistory } from "./source-history.js";
import type { FeedAttentionPort } from "./store/items/types.js";
import type { FeedChange } from "./refresh.js";

export interface FeedApplicationPorts {
  readonly changed?: FeedChange;
  readonly historyReads: {
    refs(sourceId: string, after: string, keptOnly?: boolean): string[];
    interrupted(sourceId: string): string[];
    clearInterrupted(sourceId: string): void;
    projectRefs(afterSourceId: string, afterRef: string): ReadonlyArray<{ readonly source_id: string; readonly ref: string }>;
  };
  readonly sources: SourcesApi;
  readonly signals: Pick<SignalCommands, "deleteBySource">;
  readonly attention: FeedAttentionPort;
  readonly feed: FeedApi;
  readonly outRules?: FeedOutRuleStore;
  readonly artifacts?: FeedArtifactProducer;
  /** Defers artifact capture until after Feed's own WAL DB transaction commits (`113-4`, pure WAL, zero cross-DB ATTACH). */
  readonly deferCapture?: (item: FeedItemRecord, matched: readonly FeedOutRuleRecord[]) => void;
  /** Evidence bodies outside the project database; without it a deleted source leaves them in place. */
  readonly history?: FeedSourceHistory;
  readonly captureJudgment?: (item: { project_id: string; item_id: string; rule_ids: string[] }, caller?: ActionCallContext) => Promise<void>;
  subscribeInboxCreated(listener: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }) => void): void;
  readonly homeJudgment?: (subject: { kind: "feed_item" | "inbox_entry"; id: string; project_id: string }, caller?: ActionCallContext) => Promise<void>;
  readonly inboxJudgment?: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }, caller?: ActionCallContext) => Promise<void>;
  readonly listener: {
    listRuns(projectId: string, page?: { source_id?: string; after_id?: string; cursor?: string | null; limit: number; summaries?: boolean }): ListenerRunRecord[];
    getRunByOperationId(projectId: string, operationId: string): ListenerRunRecord | null;
    saveRun(run: ListenerRunRecord): ListenerRunRecord;
    recoverInterruptedRuns(before: string): number;
    checkpoint(projectId: string, sourceId: string, at: string): ListenerCheckpoint;
    writeCursor(projectId: string, sourceId: string, cursor: unknown, at: string): void;
    deleteSourceState(sourceId: string): void;
  };
  transaction<T>(operation: () => T): T;
  appendEvent(projectId: string, objectType: string, objectId: string, type: string,
    reason: string, payload: Record<string, unknown>, at: string): void;
}
