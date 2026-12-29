import { createHash } from "node:crypto";
import { ACTION_ERROR_CODE, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderItem, IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationAccountPresentation } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { SOURCE_PULL_EVIDENCE_KEY_MISSING, type ConnectorSourceCatalogEntry, type PluginSourcePullClient, type SourcePullResult } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { FeedApplication } from "./application.js";
import { feedErrors } from "./contract/feed.js";
import type { ListenerCheckpoint, ListenerRunReceipt, SignalRecord } from "./contract/signals.js";
import { sourceDeletedAt } from "./contract/sources.js";
import type { FeedSourceRecord, FeedSourceRunRecord } from "./projection.js";
import type { FeedSourceHistoryHolding, FeedSourceHistoryRelease } from "./source-history.js";

/** Whether the Home has a connected account for a service the Feed page sends people to Connectors for. Never a token. */
export interface ConnectorAuthStatus {
  github: { bound: boolean };
  gmail: { bound: boolean };
  others?: readonly ConnectorAccountService[];
}
export interface ConnectorAccountService extends Pick<ConnectorSourceCatalogEntry, "service_id" | "integration_id" | "plugin_id" | "label_ref"> { readonly bound?: boolean }

export type FeedSourceSyncInput = { idempotencyKey: string } & FeedSyncExecution;
export interface FeedSyncExecution {
  signal?: AbortSignal;
  beforeEffect?(): Promise<void>;
}
export interface FeedSourcePorts {
  acquireSync?(projectId: string, sourceId: string): () => void;
  feed: FeedApplication;
  /** Whose call this is; what it brought in is judged as them. */
  caller?: ActionCallContext;
  sourcePull?: Pick<PluginSourcePullClient, "plan" | "pull" | "connector" | "vocabulary">;
  transaction<T>(operation: () => T): T;
  commit?<T>(operation: () => T): Promise<T>;
  reclaimContent?(source: FeedSourceRecord, contentRefs: readonly string[]): Promise<void>;
  holdContent?(source: FeedSourceRecord, contentRefs: readonly string[]): Promise<void>;
  releaseHistory?(input: { project_id: string; source_id: string; holding?: FeedSourceHistoryHolding }): Promise<FeedSourceHistoryRelease>;
  appendEvent(projectId: string, sourceId: string, type: string, reason: string, payload?: Record<string, unknown>): void;
}
export interface FeedSourceSyncResult {
  source: FeedSourceRecord;
  run: FeedSourceRunRecord;
  created: number;
  deduped: number;
  replayed: boolean;
}

export type ConnectorSyncMode = NonNullable<Parameters<IntegrationProviderPort["sync"]>[0]["mode"]>;
export interface FeedRetryResult { recovered: number; blocked: number; conflicts: number; set_aside: number }
export interface FeedConnectorListener {
  run(operationId: string, mode: ConnectorSyncMode, execution?: FeedSyncExecution & { retry_set_aside?: boolean; onStart?(): void }): Promise<ListenerRunReceipt>;
  retry?(beforeEffect: () => Promise<void>): Promise<FeedRetryResult>;
  checkpoint(): ListenerCheckpoint;
  account?(cursor: unknown): IntegrationAccountPresentation | null;
}
export interface FeedConnectorSyncPorts {
  feed: FeedApplication;
  /** Whose call this is; what it brought in is judged as them. */
  caller?: ActionCallContext;
  acquireSync?(projectId: string, sourceId: string): () => void;
  connectionAuthority?(source: FeedSourceRecord): () => void | Promise<void>;
  sourceMetadata?(source: FeedSourceRecord, cursor: unknown): Pick<FeedSourceRecord, "account_label" | "config"> | Record<string, never>;
  commit?<T>(operation: () => T): Promise<T>;
  createListener(source: FeedSourceRecord, afterAccepted: (
    item: IntegrationProviderItem,
    signal: Pick<SignalRecord, "signal_id" | "revision">,
    occurredAt: string | null,
  ) => void | Promise<void>, commit?: <T>(operation: () => T) => Promise<T>): Promise<FeedConnectorListener>;
  transaction<T>(operation: () => T): T;
  appendEvent(projectId: string, sourceId: string, type: string, reason: string, payload: Record<string, unknown>): void;
  /** Asks for every file of a message, inside the commit that stored it. */
  wantAttachments?(itemId: string): void;
}

export function checkedQuery(value: string): string {
  const query = value.trim();
  if (!query) throw feedErrors.source_query_invalid("Web query is empty", { key: "feed.error.query-required" });
  return query;
}
export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
export function stableId(prefix: string, value: string): string {
  return `${prefix}-${sha256(value).slice(0, 32)}`;
}
export function sameHttpsUrl(left: string, right: string): boolean {
  try {
    const a = new URL(left), b = new URL(right);
    a.hash = "";
    b.hash = "";
    return a.protocol === "https:" && b.protocol === "https:" && a.toString() === b.toString();
  } catch {
    return false;
  }
}

/** Claims a source for a pull or a removal and answers its release. `held` says whether anyone still has it. */
export type FeedSourceSyncLease = ((projectId: string, sourceId: string) => () => void) & { held(projectId: string, sourceId: string): boolean };
export function createFeedSourceSyncLease(): FeedSourceSyncLease {
  const active = new Map<string, symbol>();
  const keyOf = (projectId: string, sourceId: string) => JSON.stringify([projectId, sourceId]);
  return Object.assign((projectId: string, sourceId: string) => {
    const key = keyOf(projectId, sourceId);
    if (active.has(key)) throw feedErrors.source_sync_interrupted("Source pull is already running", { key: "feed.error.pull-busy" });
    const claim = Symbol(key);
    active.set(key, claim);
    return () => { if (active.get(key) === claim) active.delete(key); };
  }, { held: (projectId: string, sourceId: string) => active.has(keyOf(projectId, sourceId)) });
}

/** Trusted execution options, never source configuration or transport input. */
export interface FeedSourceSyncAuthority {
  signal?: AbortSignal;
  beforeEffect?(): void | Promise<void>;
}
export interface FeedSourceSyncGuard {
  (): Promise<void>;
  check(): void;
  readonly refused: boolean;
}

export function createFeedSourceSyncGuard(
  feed: FeedApplication, source: FeedSourceRecord, authority: FeedSourceSyncAuthority,
  options: { afterOwnFailure?: boolean } = {},
): FeedSourceSyncGuard {
  const configuration = (row: FeedSourceRecord) => JSON.stringify([row.kind, row.sync_kind, row.definition_id, row.config, row.credential_ref]);
  const original = configuration(source);
  const revision = (row: FeedSourceRecord) => JSON.stringify(options.afterOwnFailure
    ? [row.name, row.description, row.enabled, row.schedule]
    : [row.updated_at, row.name, row.description, row.enabled, row.status, row.schedule]);
  const originalRevision = revision(source);
  let refused = false, refusal: unknown;
  const verify = () => {
    authority.signal?.throwIfAborted();
    const current = feed.sources.get(source.project_id, source.source_id);
    if (sourceDeletedAt(current)) throw feedErrors.source_not_found("Source deleted before pull commit", { key: "feed.error.pull-source-deleted" });
    if (!current.enabled || current.status === "paused" || current.status === "disconnected") {
      throw feedErrors.source_paused("Source paused or disconnected before pull commit", { key: "feed.error.pull-source-stopped" });
    }
    if (configuration(current) !== original) throw feedErrors.source_configuration_changed("Source configuration changed during pull", { key: "feed.error.pull-source-changed" });
    if (revision(current) !== originalRevision) throw feedErrors.source_changed("Source revision changed during pull", { key: "feed.error.pull-source-changed" });
  };
  const refusing = (error: unknown): never => { refused = true; refusal = error; throw error; };
  const guard = async () => {
    if (refused) throw refusal;
    try {
      authority.signal?.throwIfAborted();
      await authority.beforeEffect?.();
      verify();
    } catch (error) { refusing(error); }
  };
  const check = () => {
    if (refused) throw refusal;
    try { verify(); } catch (error) { refusing(error); }
  };
  return Object.defineProperties(guard, { refused: { get: () => refused }, check: { value: check } }) as FeedSourceSyncGuard;
}

export function cursorForMaterials(current: unknown, materials: SourcePullResult["materials"]): unknown {
  if (materials.length === 0) return current;
  const newest = [...materials].sort((left, right) => right.captured_at.localeCompare(left.captured_at))[0]!;
  return {
    ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
    lastCapturedAt: newest.captured_at,
    ...(newest.published_at ? { lastPublishedAt: newest.published_at } : {}),
    lastCandidateId: newest.candidate_id,
  };
}

function isSafeCode(value: unknown): value is string {
  return typeof value === "string" && (ACTION_ERROR_CODE.test(value) || /^[a-z][a-z0-9_]{1,63}$/u.test(value));
}

export function terminalErrorCode(result: SourcePullResult): string | null {
  if (!["failed", "cancelled", "reconciliation_required"].includes(result.outcome)) return null;
  const receiptCode = result.receipts
    .map((receipt) => receipt && typeof receipt === "object" && "errorCode" in receipt ? receipt.errorCode : undefined)
    .find(isSafeCode);
  if (receiptCode) return receiptCode;
  const stopReason = result.budget && typeof result.budget === "object" && "stopReason" in result.budget ? result.budget.stopReason : undefined;
  if (isSafeCode(stopReason)) return stopReason;
  return `feed.${result.outcome === "failed" ? "provider_failed" : result.outcome}`;
}

export function safeErrorCode(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
  return isSafeCode(code) ? code : "feed.provider_interrupted";
}

export function interruptedText(code: string) {
  if (code === "feed_parse_failed") return { key: "feed.run.not-rss-atom" };
  if (code === "feed_unavailable") return { key: "feed.run.source-unavailable" };
  if (code === "budget_exhausted") return { key: "feed.error.search-limit" };
  if (code === SOURCE_PULL_EVIDENCE_KEY_MISSING) return { key: "feed.error.evidence-key-missing" };
  return { key: "feed.error.pull-interrupted" };
}

export function resolveSourceFaults(feed: FeedApplication, projectId: string, sourceId: string): void {
  for (const entry of feed.listInboxEntries(projectId)) {
    if (entry.subject_type === "source_fault" && entry.subject_id === sourceId && (entry.status === "open" || entry.status === "in_progress")) {
      feed.setInboxEntryStatus(projectId, entry.entry_id, "done");
    }
  }
}

export function recordSourceFault(
  feed: FeedApplication,
  projectId: string,
  sourceId: string,
  detail: { error_code: string; category: string; retryable: boolean; user_action: string },
  at: string,
): void {
  const stored = feed.createInboxEntry({
    projectId, subjectType: "source_fault", subjectId: sourceId, reason: "source_fault",
    detail: { ...detail, detected_at: at }, at,
  });
  if (stored.entry.status === "done" || stored.entry.status === "dismissed") {
    feed.setInboxEntryStatus(projectId, stored.entry.entry_id, "open");
  }
}
