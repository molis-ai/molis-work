import { generationErrors, generationWords, type GenerationFailure } from "./error.js";
import { MAX_BODY_CHARS } from "./document.js";
import { readPagesText } from "./ui-text-safe.js";
import type { PagesBody, PagesRecord, PagesGenerationRecord } from "./contract.js";
import type { NewDocument } from "./action-schema.js";
import type { PagesSql } from "./store.js";
import type { PluginModelResult, PluginModelRetry } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { readPage } from "./pagination.js";
import type { RecordChange } from "./refresh.js";

/** Duration a `running` generation row holds its lease before a crash recovery or retry may supersede it. */
export const GENERATION_LEASE_MS = 180_000;

const INTERRUPTED_GENERATION = { failure: "interrupted" as const, message: "Document generation was interrupted" };

type AnswerFlags = Pick<PluginModelResult, "json_invalid" | "truncated">;
type GenerationReceipt = PagesGenerationRecord & { failure?: GenerationFailure; answer?: AnswerFlags };

/** Only the fact that the model answered and its flags go on the receipt. The text and check belong to this activation. */
export interface PendingGenerationSave {
  request: PagesGenerationRecord;
  saving: boolean;
  readonly text: string;
  readonly flags: AnswerFlags;
  readonly retry: PluginModelRetry;
}

function receipt(row: Readonly<Record<string, unknown>>): GenerationReceipt {
  return JSON.parse(String(row.record_json)) as GenerationReceipt;
}

/** Pages keeps its own failure kind with the original diagnostic. The public action returns
 * a string in the reader's language. External messages remain literal, even when identical. */
function readGeneration({ failure, answer, ...stored }: GenerationReceipt): PagesGenerationRecord {
  // Only the flag the person needs to see leaves the receipt: the answer stopped at the model's output limit.
  const record = answer?.truncated ? { ...stored, truncated: true as const } : stored;
  if (!failure || !Object.hasOwn(generationWords, failure) || !record.error) return record;
  const args = failure === "too_large" ? { limit: MAX_BODY_CHARS } : undefined;
  return { ...record, error: readPagesText(generationWords[failure], record.error, args) };
}

/** Whether a `running` generation timestamp is still within its active lease window. */
export function isGenerationLeaseActive(updatedAt: string, nowMs = Date.now()): boolean {
  const updatedMs = Date.parse(updatedAt);
  return Number.isFinite(updatedMs) && nowMs - updatedMs < GENERATION_LEASE_MS;
}

/** What a generation attempt is remembered by: one request, in the state it was last written. */
const attemptKey = (record: Pick<PagesGenerationRecord, "request_id" | "updated_at">) => `${record.request_id}\u0000${record.updated_at}`;

/**
 * The generation receipts of a Pages store: one row per request, a lease while it runs, and the memory of which attempts this
 * instance started. `PagesStore` extends it, so the receipts and the documents they produce share one connection and one unit of work.
 */
export abstract class PagesGenerationStore {
  /** `attempts` is the memory of the generation calls one plugin instance (or one own-connection store family) started. */
  constructor(protected readonly db: PagesSql, protected readonly attempts: Map<string, boolean>, protected readonly atomically: <T>(run: () => T) => T,
    protected readonly changed?: RecordChange) {}

  abstract get(id: string): PagesRecord;
  abstract create(input: Pick<NewDocument, "title" | "body">): PagesRecord;

  /** Memory only: a refused call releases only this instance's attempt, including after reopening its Store. */
  releaseGenerationAttempt(record: Pick<PagesGenerationRecord, "request_id" | "updated_at">): void {
    const key = attemptKey(record);
    if (this.attempts.has(key)) this.attempts.set(key, false);
  }

  private storedGeneration(requestId: string): GenerationReceipt | null {
    const row = this.db.get("SELECT record_json FROM page_generations WHERE request_id = ?", [requestId]);
    return row ? receipt(row) : null;
  }

  generation(requestId: string): PagesGenerationRecord | null {
    const stored = this.storedGeneration(requestId);
    return stored && readGeneration(stored);
  }

  generations(request: PageRequest = {}): Page<PagesGenerationRecord> {
    return readPage(this.db, request, "page_generations", ["updated_at", "request_id"],
      row => readGeneration(receipt(row)), { descending: true });
  }

  beginGeneration(record: PagesGenerationRecord): PagesGenerationRecord {
    const started = this.atomically((): { replayed: PagesGenerationRecord } | { prior: PagesGenerationRecord | null; next: PagesGenerationRecord } => {
      const stored = this.storedGeneration(record.request_id);
      const prior = stored && readGeneration(stored);
      if (prior && prior.request_hash !== record.request_hash) throw generationErrors.changed();
      if (prior?.status === "completed") return { replayed: prior };
      // Time is only a fallback for an unknown attempt after restart. A live model call owns its request until it ends.
      if (prior?.status === "running" && (this.attempts.get(attemptKey(prior)) ?? isGenerationLeaseActive(prior.updated_at))) {
        throw generationErrors.busy();
      }
      // An answer held for a save-only retry does not outlive the plugin's run: after a restart the person's retry asks again, and
      // the flags of the lost answer do not carry over.
      const { truncated: _lost, ...base } = prior ?? record;
      const next = { ...base, status: "running" as const, error: null, updated_at: new Date(Math.max(Date.now(), prior ? Date.parse(prior.updated_at) + 1 : 0)).toISOString() };
      this.saveGeneration(next);
      return { prior, next };
    });
    if ("replayed" in started) return started.replayed;
    if (started.prior) this.attempts.delete(attemptKey(started.prior));
    this.attempts.set(attemptKey(started.next), true);
    return started.next;
  }

  completeGeneration(record: PagesGenerationRecord, body: PagesBody, answer?: AnswerFlags, onReplay?: () => void): PagesRecord {
    const document = this.atomically(() => {
      const prior = this.storedGeneration(record.request_id);
      if (prior?.status === "completed" && prior.document_id) {
        onReplay?.();
        return this.get(prior.document_id);
      }
      const writable = prior?.status === "running" || (prior?.status === "failed" && !!prior.answer);
      if (!writable || prior.status !== record.status || prior.updated_at !== record.updated_at || prior.request_hash !== record.request_hash) {
        throw generationErrors.superseded();
      }
      const created = this.create({ title: record.title, body });
      this.saveGeneration({ ...record, answer, status: "completed", document_id: created.id, error: null, updated_at: new Date().toISOString() });
      return created;
    });
    this.attempts.delete(attemptKey(record));
    return document;
  }

  /** Running generations left behind past their lease after a crash are marked failed on startup so sync and retries recover cleanly. */
  recoverExpiredGenerations(nowMs = Date.now()): number {
    return this.atomically(() => {
      const rows = this.db.all("SELECT request_id, updated_at, record_json FROM page_generations WHERE json_extract(record_json, '$.status') = 'running'");
      let recovered = 0;
      for (const row of rows) {
        const record = receipt(row);
        if (this.attempts.get(attemptKey(record)) || isGenerationLeaseActive(record.updated_at, nowMs)) continue;
        this.failGeneration(record, INTERRUPTED_GENERATION, nowMs);
        recovered += 1;
      }
      return recovered;
    });
  }

  failGeneration(record: PagesGenerationRecord, reason: string | { failure?: GenerationFailure; message: string; answer?: AnswerFlags }, nowMs = Date.now()): PagesGenerationRecord | undefined {
    const { message, failure, answer } = typeof reason === "string" ? { message: reason } : reason;
    const priorMs = Date.parse(record.updated_at);
    const nextMs = Number.isFinite(priorMs) ? Math.max(nowMs, priorMs + 1) : nowMs;
    const next = { ...record, status: "failed" as const, error: [...message].slice(0, 500).join(""), updated_at: new Date(nextMs).toISOString() };
    const result = this.db.run("UPDATE page_generations SET updated_at = ?, record_json = ? WHERE request_id = ? AND updated_at = ? AND json_extract(record_json, '$.status') = 'running'",
      [next.updated_at, JSON.stringify({ ...next, failure, answer }), record.request_id, record.updated_at]);
    this.attempts.delete(attemptKey(record));
    if (!Number(result.changes)) return;
    this.changed?.("generation", record.request_id);
    return next;
  }

  private saveGeneration(record: GenerationReceipt): void {
    this.db.run("INSERT INTO page_generations (request_id, updated_at, record_json) VALUES (?, ?, ?) ON CONFLICT(request_id) DO UPDATE SET updated_at = excluded.updated_at, record_json = excluded.record_json",
      [record.request_id, record.updated_at, JSON.stringify(record)]);
    this.changed?.("generation", record.request_id);
  }
}
