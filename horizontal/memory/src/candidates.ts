import type { MemoryCandidateRecord, MemoryLedgerPort, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import { refusedAsNothing, type MemoryBackendCandidate, type MemoryBackendEntry, type MemoryBackendPort } from "./backend.js";
import type { MemoryCaller } from "./service.js";
import type { MemoryOperations } from "./operations.js";
import { belongsToMemorySession } from "./classification.js";
import { learnedInSession, type MemorySourceSession } from "./session-links.js";
import { candidateExpired } from "./policy.js";

const expiryOperation = (scope: MemoryScope, owner: string, candidate: string) => `candidate-expiry:${scope}:${owner}:${candidate}`;

interface Ports {
  backend: MemoryBackendPort;
  ledger: MemoryLedgerPort;
  operations: MemoryOperations;
  sourceSession?: MemorySourceSession;
  beforeEffect?(): void | Promise<void>;
  now(): Date;
  isForgotten(scope: MemoryScope, owner: string, id: string): boolean;
}

/** SDK candidate facts, conditional decisions and their explanatory ledger projection. No query writes. */
export class MemoryCandidates {
  constructor(private readonly ports: Ports) {}

  /**
   * Join the ledger's notes with the SDK. The SDK holds a suggestion only while it waits: accepting turns that same record
   * into the memory (same id), giving it up or letting it lapse leaves a bodiless tombstone. So a waiting suggestion comes
   * from the SDK, and a settled one from the ledger, which recorded how it was settled. Reading never repairs missing facts.
   */
  async records(caller: MemoryCaller, scope: MemoryScope, owner: string, canonical?: Map<string, MemoryBackendCandidate>,
    listed?: readonly MemoryBackendCandidate[]): Promise<MemoryCandidateRecord[]> {
    const backend = this.ports.backend.withCaller(caller);
    // A model's read of a space it may not read at all is answered with nothing; only the person sees the refusal.
    const read = <T>(rows: Promise<readonly T[]>) => caller.person ? rows : refusedAsNothing(rows);
    const held = new Map((listed ?? await read(backend.candidates.list(scope, owner))).map(item => [item.candidate_id, item]));
    let formal: Map<string, MemoryBackendEntry> | undefined;
    const out: MemoryCandidateRecord[] = [];
    for (const note of this.ports.ledger.candidates(caller.actor_id).filter(item => item.scope === scope && item.owner === owner)) {
      if (this.ports.isForgotten(scope, owner, note.candidate_id)) continue;
      let found = held.get(note.candidate_id);
      if (!found && note.state === "pending" && (!caller.person || caller.memory_session)) {
        try { found = await backend.candidates.get({ scope, owner, candidate_id: note.candidate_id, ...(caller.signal ? { signal: caller.signal } : {}) }); }
        catch (error) {
          caller.signal?.throwIfAborted();
          if (error instanceof Error && "code" in error && error.code === "MEMORY_SCOPE_DENIED") continue;
          throw error;
        }
      }
      if (found) {
        if (!belongsToMemorySession(caller, found.meta) && !learnedInSession(caller, found.meta, found.sources ?? [], this.ports.sourceSession)) continue;
        canonical?.set(found.candidate_id, found);
        out.push({ ...note, version: found.version, state: "pending" });
        continue;
      }
      // Settled: the ledger says how. A Session's own view lists only what still has content in that Session.
      if (note.state !== "pending") { if (!caller.memory_session) out.push(note); continue; }
      // The ledger still says waiting, but the SDK no longer does: the decision committed and its ledger write did not land.
      formal ??= new Map((await read(backend.list(scope, owner))).map(entry => [entry.memory_id, entry]));
      const kept = formal.get(note.candidate_id);
      if (kept) {
        if (!belongsToMemorySession(caller, kept.meta)) continue;
        out.push({ ...note, version: kept.version, state: "accepted", memory_id: kept.memory_id });
        continue;
      }
      // Given up or lapsed in the SDK: the original operation, retried, confirms it and records which it was.
      if (!caller.memory_session) out.push(note);
    }
    return out;
  }

  async settle(caller: MemoryCaller, record: MemoryCandidateRecord, state: "discarded" | "expired"): Promise<MemoryCandidateRecord> {
    caller = this.ports.operations.caller(caller.person && caller.project_id === null ? { ...caller, project_id: record.project_id } : caller);
    const where = { scope: record.scope, owner: record.owner, candidate_id: record.candidate_id, ...this.ports.operations.candidate(caller, record, state) };
    await this.ports.backend.withCaller(caller).candidates.close(where);
    // A replay closes the same original version, so it records the same next one.
    const next: MemoryCandidateRecord = { ...record, state, version: where.expected_version + 1 };
    this.ports.ledger.saveCandidate(next);
    return next;
  }

  /** Called only by upkeep; a later pass resumes the same candidate decision after partial persistence. */
  async expire(caller: MemoryCaller, scope: MemoryScope, owner: string): Promise<void> {
    const canonical = new Map<string, MemoryBackendCandidate>();
    for (const record of await this.records(caller, scope, owner, canonical)) {
      const waiting = canonical.get(record.candidate_id);
      // Without its SDK record a ledger-waiting suggestion was closed already; only the expiry pass's own close is resumed here.
      const due = record.state === "pending" && (waiting ? candidateExpired(waiting, this.ports.now().getTime())
        : this.ports.operations.find({ ...caller, operation_id: expiryOperation(scope, owner, record.candidate_id) }, "step:expire") !== undefined);
      if (!due) continue;
      await this.ports.beforeEffect?.();
      caller.signal?.throwIfAborted();
      if (this.ports.isForgotten(scope, owner, record.candidate_id)) continue;
      const operation = this.ports.operations.child({ ...caller, operation_id: expiryOperation(scope, owner, record.candidate_id) }, "expire");
      await this.settle(operation, record, "expired");
    }
  }
}
