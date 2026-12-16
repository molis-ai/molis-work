import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentReviewRequest, ReviewDecisionRecord, ReviewReference } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";

export interface ReviewDecisionControl {
  beforeEffect(): void | Promise<void>;
  assertCurrent(): void;
}

/** The Node adapter owns encrypted bytes and CAS. The decision service owns their current schema. */
export interface ReviewDecisionStorage {
  read(id: string): Promise<unknown | undefined>;
  create(id: string, value: unknown, control: ReviewDecisionControl): Promise<void>;
  /** Multi-key writes require one guarded transaction. A single-key store cannot emulate it by looping. */
  createMany?(entries: readonly { id: string; value: unknown }[], control: ReviewDecisionControl): Promise<void>;
  withControl<T>(control: ReviewDecisionControl, work: () => Promise<T>): Promise<T>;
}

/** Frozen presentation permits history without a live gateway or workspace. It never restores an executor. */
export interface StoredReviewDecision { readonly record: ReviewDecisionRecord; readonly request: AgentReviewRequest }
export interface ReviewDecisionEntry extends StoredReviewDecision { readonly control: ReviewDecisionControl }

export type ReviewDecisionSave =
  | ({ readonly state: "committed" } & StoredReviewDecision)
  | ({ readonly state: "conflict" } & StoredReviewDecision)
  | { readonly state: "not-saved"; readonly error: unknown }
  | { readonly state: "unknown"; readonly error: unknown };

/** Only frozen execution facts belong here. Callers project out labels, clocks and mutable SDK state. */
export function reviewProposalVersion(proposal: unknown): string {
  const canonical = canonicalJsonText(proposal);
  if (canonical === undefined) throw agentErrors.review_unreadable("Cannot read the proposal to compute its version", { key: "common.error.unavailable" });
  return createHash("sha256").update(canonical).digest("hex");
}

/** Version is deliberately absent: one original operation cannot get a second decision under a new version key. */
export function reviewDecisionKey(reference: Pick<ReviewReference, "owner" | "id">): string {
  return reviewProposalVersion({ owner: reference.owner, id: reference.id });
}

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const revision = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const date = (value: unknown): boolean => text(value) && Number.isFinite(Date.parse(value));
const delegation = (value: unknown): boolean => object(value) && text(value.id) && revision(value.revision) && text(value.work_epoch) && text(value.grantor_id);

function source(value: unknown): boolean {
  if (!object(value)) return false;
  if (value.kind === "person") return text(value.actor_id);
  if (value.kind === "delegation") return delegation(value.delegation);
  if (value.kind === "policy") return text(value.owner) && text(value.id) && revision(value.revision) && text(value.set_by) && date(value.set_at);
  if (value.kind !== "ai" || !delegation(value.delegation) || !text(value.reason) || !object(value.assessment)) return false;
  return [value.assessment.id, value.assessment.version, value.assessment.provider_id, value.assessment.model_id].every(text);
}

function reference(value: unknown): value is ReviewReference {
  return object(value) && text(value.id) && text(value.version) && object(value.owner)
    && value.owner.kind === "agent-review"
    && [value.owner.project_id, value.owner.plugin_id, value.owner.install_id].every(text);
}

function decision(value: unknown): value is ReviewDecisionRecord {
  return object(value) && reference(value.reference) && ["approve", "reject"].includes(String(value.decision))
    && text(value.actor_id) && date(value.decided_at) && (value.note === null || typeof value.note === "string") && source(value.source)
    && (value.source && object(value.source) && value.source.kind === "person" ? value.source.actor_id === value.actor_id : true);
}

function presentation(value: unknown, record: ReviewDecisionRecord): value is AgentReviewRequest {
  return object(value) && value.review_id === record.reference.id && isDeepStrictEqual(value.reference, record.reference)
    && value.project_id === record.reference.owner.project_id && value.plugin_id === record.reference.owner.plugin_id
    && date(value.requested_at)
    && object(value.document) && value.document.kind === value.kind
    // A plugin's declared operation is drawn as one of the two platform shapes, whatever kind it declared (batch 109-2).
    && ["text-edit", "command", "tool-operation", "mcp", "rewind", "file-changes", "operation"].includes(String(value.kind))
    && (value.run === null ? object(value.operation) && text(value.operation.operation_id)
      : object(value.run) && text(value.run.session_id) && text(value.run.run_id));
}

export const REVIEW_DECISION_SCHEMA_VERSION = 1;
interface SavedDecision extends StoredReviewDecision { schema: typeof REVIEW_DECISION_SCHEMA_VERSION; submission_id: string; write_id: string }

/** One immutable encrypted fact per original operation, including its provenance. Never replays delivery. */
export class ReviewDecisionStore {
  constructor(readonly storage: ReviewDecisionStorage) {}

  async #read(key: string, owner: Pick<ReviewReference, "owner" | "id">): Promise<SavedDecision | undefined> {
    const value = await this.storage.read(key);
    if (value === undefined) return undefined;
    if (!object(value) || value.schema !== REVIEW_DECISION_SCHEMA_VERSION || !text(value.submission_id) || !text(value.write_id) || !decision(value.record)
      || reviewDecisionKey(value.record.reference) !== key || !isDeepStrictEqual(value.record.reference.owner, owner.owner)
      || value.record.reference.id !== owner.id || !presentation(value.request, value.record)) throw agentErrors.review_unreadable("Stored review decision is unreadable", { key: "workbench.agent-review.error.decision-unreadable" });
    return { schema: REVIEW_DECISION_SCHEMA_VERSION, submission_id: value.submission_id, write_id: value.write_id, record: structuredClone(value.record), request: structuredClone(value.request) };
  }

  async read(owner: Pick<ReviewReference, "owner" | "id"> & Partial<Pick<ReviewReference, "version">>, submissionId?: string): Promise<StoredReviewDecision | undefined> {
    const saved = await this.#read(reviewDecisionKey(owner), owner);
    if (submissionId !== undefined && saved?.submission_id !== submissionId) return undefined;
    if (saved && owner.version !== undefined && saved.record.reference.version !== owner.version) throw agentErrors.review_version_changed("Stored decision does not match the proposal version", { key: "workbench.agent-review.error.decision-mismatch" });
    return saved && { record: saved.record, request: saved.request };
  }

  withControl<T>(control: ReviewDecisionControl, work: () => Promise<T>): Promise<T> { return this.storage.withControl(control, work); }

  async save(record: ReviewDecisionRecord, request: AgentReviewRequest, control: ReviewDecisionControl): Promise<ReviewDecisionSave> {
    return (await this.saveMany([{ record, request, control }]))[0]!;
  }

  async saveMany(entries: readonly ReviewDecisionEntry[], submissionId?: string): Promise<ReviewDecisionSave[]> {
    // A replay carries the same submission id. Only this writer's token can resolve a lost return as its own commit.
    const writeId = randomUUID(), results: ReviewDecisionSave[] = [];
    let pending = entries.flatMap(({ record, request, control }, index) => {
      if (!decision(record) || !presentation(request, record)) {
        results[index] = { state: "not-saved", error: agentErrors.review_unreadable("Review decision lacks a trusted owner or source", { key: "common.error.unavailable" }) };
        return [];
      }
      const value: SavedDecision = { schema: REVIEW_DECISION_SCHEMA_VERSION, submission_id: submissionId ?? writeId, write_id: writeId,
        record: structuredClone(record), request: structuredClone(request) };
      return [{ id: reviewDecisionKey(value.record.reference), value, control, index }];
    });
    let retriedConflict = false;
    while (pending.length) {
      // A guard can fail after another owner's asynchronous preparation. Abort that transaction and remove only its refusals.
      const refused = new Map<number, unknown>();
      const assertAccepted = () => { if (refused.size) throw refused.values().next().value; };
      const control: ReviewDecisionControl = {
        beforeEffect: async () => {
          await Promise.all(pending.map(async item => {
            try { await item.control.beforeEffect(); } catch (error) { refused.set(item.index, error); }
          }));
          assertAccepted();
        },
        assertCurrent: () => {
          for (const item of pending) {
            try { item.control.assertCurrent(); } catch (error) { refused.set(item.index, error); }
          }
          assertAccepted();
        },
      };
      try {
        if (pending.length === 1) await this.storage.create(pending[0]!.id, pending[0]!.value, control);
        else if (this.storage.createMany) await this.storage.createMany(pending.map(({ id, value }) => ({ id, value })), control);
        else throw agentErrors.capability_unavailable("Decision storage cannot commit multiple records atomically", { key: "common.error.invalid" });
        for (const { index, value } of pending) results[index] = { state: "committed", record: value.record, request: value.request };
        break;
      } catch (error) {
        await Promise.all(pending.map(async ({ index, id, value }) => {
          results[index] = await this.#readBack(id, value, refused.get(index) ?? error);
        }));
        const conflict = pending.some(({ index }) => results[index]!.state === "conflict");
        if (!refused.size && (!conflict || retriedConflict)) break;
        retriedConflict ||= conflict;
        pending = pending.filter(({ index }) => !refused.has(index) && results[index]!.state === "not-saved");
      }
    }
    return results;
  }

  async #readBack(key: string, saved: SavedDecision, error: unknown): Promise<ReviewDecisionSave> {
    try {
      const current = await this.#read(key, saved.record.reference);
      if (!current) return { state: "not-saved", error };
      return { state: isDeepStrictEqual(current, saved) ? "committed" : "conflict", record: current.record, request: current.request };
    } catch (readError) { return { state: "unknown", error: readError }; }
  }
}
