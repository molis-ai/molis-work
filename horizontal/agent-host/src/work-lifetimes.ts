import { randomUUID } from "node:crypto";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentWorkLifetime, AgentWorkSubject } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createKeyedQueue, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { agentErrors } from "./errors.js";
import { reviewProposalVersion, type ReviewDecisionControl } from "./review-decisions.js";

export const WORK_LIFETIME_SCHEMA_VERSION = 1;

interface StoredLifetime extends AgentWorkLifetime {
  readonly schema: typeof WORK_LIFETIME_SCHEMA_VERSION;
  /** Tells this writer's own commit from another's when the acknowledgement was lost. */
  readonly submission_id: string;
}

/** Ended by the person's own act, which another act of theirs in it undoes. Taken back, handed to somebody else or deleted, it stays ended. */
const goesOnAgain = (reason: string | null) => reason === "stopped" || reason === "archived";

/** Where the lifetimes are kept: the Agent's own store. `version` is the record's; absent is 0. */
export interface WorkLifetimeStorage {
  read(id: string): Promise<unknown | undefined>;
  compareAndSet(id: string, expectedVersion: number, value: unknown, control: ReviewDecisionControl): Promise<void>;
  list(): Promise<readonly string[]>;
}

/** Whose session it is. */
export interface SessionWorkOwner { readonly project_id: string; readonly plugin_id: string; readonly install_id: string; readonly actor_id: string }

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** Keyed by who the work is for and who does it, never by an install id or generation (Decision 70). */
export function workLifetimeKey({ actor_id, project_id, executor, work }: AgentWorkSubject): string {
  if (![actor_id, executor.plugin_id, executor.install_id, executor.role_id, work.owner_id, work.id].every(text) || project_id !== null && !text(project_id)) {
    throw agentErrors.work_invalid("Work has no trusted owner", { key: "common.error.invalid" });
  }
  return reviewProposalVersion({ actor_id, project_id, executor: { plugin_id: executor.plugin_id, role_id: executor.role_id }, work });
}

function stored(value: unknown, key: string): StoredLifetime {
  const state = value as StoredLifetime;
  if (!isRecord(value) || value.schema !== WORK_LIFETIME_SCHEMA_VERSION || !text(value.epoch) || !text(value.submission_id) || !Number.isSafeInteger(value.version)
    || !["open", "ending", "ended"].includes(String(value.lifecycle)) || (value.lifecycle === "open") !== (value.ended_at === null)
    || workLifetimeKey(state.subject) !== key) throw agentErrors.work_unreadable("Stored work lifetime is unreadable", { key: "common.error.unavailable" });
  return structuredClone(state);
}

const shown = ({ subject, version, epoch, lifecycle, ended_at, ended_reason }: StoredLifetime): AgentWorkLifetime =>
  structuredClone({ subject, version, epoch, lifecycle, ended_at, ended_reason });
const begun = (subject: AgentWorkSubject): StoredLifetime =>
  ({ schema: WORK_LIFETIME_SCHEMA_VERSION, submission_id: randomUUID(), subject, version: 0, epoch: randomUUID(), lifecycle: "open", ended_at: null, ended_reason: null });
const assertControl = (control: ReviewDecisionControl) => requireSynchronous(control.assertCurrent(), "Final work check must be synchronous");
const closedError = () => agentErrors.work_ended("Work service is closed", { key: "common.error.forbidden" });

/**
 * How long each piece of an Agent's work goes on: open until the person stops it, archives or deletes it, and open again where they go on with what
 * they stopped or brought back from the archive (S-stopped-work-reopen). A round, an input or a hand-out holds the lifetime it was accepted under, so nothing of an ended work
 * writes any more (S-work-lifetimes). It says nothing of what the work may do: that is the permission service's.
 *
 * One live owner per Home. It serializes each work, keeps tombstones, and refuses before an asynchronous ending is stored.
 */
export class WorkLifetimes {
  readonly #states = new Map<string, StoredLifetime | undefined>();
  readonly #queues = createKeyedQueue();
  /** An ending was asked for: nothing new is accepted, whether or not it could be stored yet. */
  readonly #blocked = new Set<string>();
  readonly #unreadable = new Set<string>();
  readonly #changing = new Set<string>();
  readonly #endAttempts = new Map<string, number>();
  /** Counts what ended or replaced a lifetime, so that a holder knows its own from a later one. */
  readonly #fences = new Map<string, number>();
  readonly #listeners = new Set<(key: string) => void>();
  readonly #lists = new Set<Promise<unknown>>();
  #closed = false;

  constructor(private readonly storage: WorkLifetimeStorage, private readonly now: () => number = Date.now) {}

  /** Hears, at once, that a work's lifetime ended or was replaced. */
  subscribe(listener: (key: string) => void): () => void {
    if (this.#closed) throw closedError();
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #assertOpen(key: string, state: StoredLifetime | undefined): void {
    if (this.#closed || this.#blocked.has(key) || this.#unreadable.has(key) || state && state.lifecycle !== "open") {
      throw agentErrors.work_ended("Work has ended or is unresolved", { key: "workbench.agent-host.error.work-inactive" });
    }
  }

  #serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(closedError());
    return this.#queues.run(key, () => { if (this.#closed) throw closedError(); return operation(); });
  }

  #fence(key: string): void { this.#fences.set(key, (this.#fences.get(key) ?? 0) + 1); }

  async #load(key: string, fresh = false): Promise<StoredLifetime | undefined> {
    if (!fresh && !this.#unreadable.has(key) && this.#states.has(key)) return this.#states.get(key);
    try {
      const value = await this.storage.read(key), state = value === undefined ? undefined : stored(value, key);
      if (this.#states.has(key) && this.#states.get(key)?.version !== state?.version) this.#fence(key);
      this.#unreadable.delete(key);
      this.#states.set(key, state);
      return state;
    } catch (error) {
      if (!this.#unreadable.has(key)) this.#fence(key);
      this.#unreadable.add(key);
      throw error;
    }
  }

  #replace(key: string): void {
    this.#changing.add(key);
    this.#fence(key);
    for (const listener of this.#listeners) listener(key);
  }

  #change<T>(key: string, operation: () => Promise<T>): Promise<T> {
    return this.#serialize(key, async () => { try { return await operation(); } finally { this.#changing.delete(key); } });
  }

  async #save(key: string, next: StoredLifetime, control: ReviewDecisionControl, assertAllowed: () => void = () => {}): Promise<AgentWorkLifetime> {
    const fixed: StoredLifetime = { ...next, submission_id: randomUUID(), version: next.version + 1 };
    try {
      await this.storage.compareAndSet(key, next.version, fixed, { beforeEffect: control.beforeEffect,
        assertCurrent: () => { assertControl(control); if (this.#closed) throw closedError(); assertAllowed(); } });
    } catch (error) {
      // A failed acknowledgement may follow a committed write. Only this exact submission proves success.
      if ((await this.#load(key, true))?.submission_id !== fixed.submission_id) throw error;
    }
    this.#states.set(key, fixed);
    return shown(fixed);
  }

  read(subject: AgentWorkSubject): Promise<AgentWorkLifetime | undefined> {
    const key = workLifetimeKey(subject);
    return this.#serialize(key, async () => { const state = await this.#load(key); return state && shown(state); });
  }

  /** An input or a hand-out holds its work's lifetime, also of a work that has not started its first round. */
  async hold(subject: AgentWorkSubject): Promise<() => void> {
    const key = workLifetimeKey(subject), attempt = this.#endAttempts.get(key), epoch = (await this.read(subject))?.epoch;
    const check = () => {
      const current = this.#states.get(key);
      this.#assertOpen(key, current);
      if (this.#endAttempts.get(key) !== attempt || epoch !== undefined && current?.epoch !== epoch) throw agentErrors.work_ended("Original work ended", { key: "workbench.agent-host.error.work-ended" });
    };
    check();
    return check;
  }

  /** The lifetime a round runs in. */
  async capture(subject: AgentWorkSubject): Promise<HeldWork> {
    const key = workLifetimeKey(subject), work = await this.read(subject);
    if (!work) throw agentErrors.work_unreadable("Work lifetime has not been loaded", { key: "common.error.unavailable" });
    this.assertCurrent(subject, work.epoch);
    const fence = this.#fences.get(key) ?? 0;
    return { subject: structuredClone(subject), epoch: work.epoch, version: JSON.stringify([work.epoch, work.version]),
      // S-subtask-stop-record permits one transition from this exact lifetime to its own stop; a new one cannot stand in for it.
      stoppedByPerson: () => {
        const state = this.#states.get(key);
        return !this.#closed && !this.#unreadable.has(key) && state?.epoch === work.epoch && state.lifecycle !== "open" && state.ended_reason === "stopped"
          && this.#fences.get(key) === fence + 1;
      },
      assertCurrent: () => {
        this.assertCurrent(subject, work.epoch);
        if ((this.#fences.get(key) ?? 0) !== fence) throw agentErrors.work_changed("Work ended and began again", { key: "workbench.agent-host.error.work-changed" });
      } };
  }

  /** A stop can lose its caller between the synchronous refusal and the durable ending. An open or reopened work is never blocked by it. */
  blockedEnd(subject: AgentWorkSubject): Pick<AgentWorkLifetime, "epoch" | "lifecycle"> | undefined {
    const key = workLifetimeKey(subject), current = this.#states.get(key);
    return this.#blocked.has(key) && current && current.lifecycle !== "ended" ? { epoch: current.epoch, lifecycle: current.lifecycle } : undefined;
  }

  ensure(subject: AgentWorkSubject, control: ReviewDecisionControl): Promise<AgentWorkLifetime> {
    const fixed = structuredClone(subject), key = workLifetimeKey(fixed);
    return this.#serialize(key, async () => {
      const current = await this.#load(key);
      this.#assertOpen(key, current);
      return current ? shown(current) : this.#save(key, begun(fixed), control, () => this.#assertOpen(key, current));
    });
  }

  /** Whether the person's next act in this work goes on with it. */
  async mayResume(subject: AgentWorkSubject): Promise<boolean> {
    const work = await this.read(subject);
    return work?.lifecycle === "ended" && goesOnAgain(work.ended_reason);
  }

  /** The person goes on with a work that ended by their own act, by another act of theirs in it (S-stopped-work-reopen). */
  resume(subject: AgentWorkSubject, control: ReviewDecisionControl): Promise<AgentWorkLifetime | undefined> {
    const key = workLifetimeKey(subject), endAttempt = this.#endAttempts.get(key) ?? 0;
    return this.#change(key, async () => {
      const current = await this.#load(key, true);
      const settled = () => {
        if (current?.lifecycle !== "ended" || !goesOnAgain(current.ended_reason) || (this.#endAttempts.get(key) ?? 0) !== endAttempt)
          throw agentErrors.work_ended("Work did not end by a settled act of the person", { key: "workbench.agent-host.error.work-inactive" });
      };
      if (current && current.lifecycle !== "open") {
        settled();
        await control.beforeEffect(); assertControl(control);
        this.#replace(key);
        await this.#save(key, { ...current, epoch: randomUUID(), lifecycle: "open", ended_at: null, ended_reason: null }, control, settled);
      }
      // Open already: this very act was stored and its answer lost, or nothing had ended it.
      if ((this.#endAttempts.get(key) ?? 0) === endAttempt) this.#blocked.delete(key);
      const open = this.#states.get(key);
      return open && shown(open);
    });
  }

  /** Refuses at once, before the queue. A stale stop names its original epoch, never the new work. */
  beginEnd(subject: AgentWorkSubject, epoch: string | null, reason: string, control: ReviewDecisionControl): Promise<AgentWorkLifetime> {
    if (this.#closed) return Promise.reject(closedError());
    const fixed = structuredClone(subject), key = workLifetimeKey(fixed), known = this.#states.get(key), endedReason = reason.trim();
    if (!endedReason || !this.#states.has(key) || (known?.epoch ?? null) !== epoch) return Promise.reject(agentErrors.work_changed("Ending work requires its original epoch", { key: "workbench.agent-host.error.work-changed" }));
    assertControl(control);
    // What ends it for good is said of an ended work too; otherwise it ended once, and stays ended the way it was.
    const says = (state: StoredLifetime) => !goesOnAgain(endedReason) && state.ended_reason !== endedReason && state.ended_reason !== "deleted";
    if (known?.lifecycle === "ended" && !says(known)) return Promise.resolve(shown(known));
    this.#endAttempts.set(key, (this.#endAttempts.get(key) ?? 0) + 1);
    this.#blocked.add(key);
    if (!known || known.lifecycle === "open") this.#replace(key);
    return this.#change(key, async () => {
      await control.beforeEffect(); assertControl(control);
      const current = await this.#load(key, true);
      if ((current?.epoch ?? null) !== epoch && !(epoch === null && !known)) throw agentErrors.work_changed("Work epoch changed", { key: "workbench.agent-host.error.work-changed" });
      if (current && current.lifecycle !== "open") {
        return says(current) ? this.#save(key, { ...current, lifecycle: "ending", ended_reason: endedReason }, control) : shown(current);
      }
      return this.#save(key, { ...(current ?? begun(fixed)), lifecycle: "ending", ended_at: new Date(this.now()).toISOString(), ended_reason: endedReason }, control);
    });
  }

  async finishEnd(subject: AgentWorkSubject, epoch: string, control: ReviewDecisionControl): Promise<AgentWorkLifetime> {
    const key = workLifetimeKey(subject);
    await control.beforeEffect(); assertControl(control);
    return this.#serialize(key, async () => {
      const current = await this.#load(key, true);
      if (!current || current.epoch !== epoch || current.lifecycle === "open") throw agentErrors.work_changed("Work has not begun ending", { key: "common.error.conflict" });
      return current.lifecycle === "ended" ? shown(current) : this.#save(key, { ...current, lifecycle: "ended" }, control);
    });
  }

  async #ofSession(owner: SessionWorkOwner, sessionId: string): Promise<StoredLifetime[]> {
    if (this.#closed) throw closedError();
    const all = (async () => {
      const ids = await this.storage.list();
      return Promise.all(ids.map(key => this.#serialize(key, () => this.#load(key, true))));
    })();
    this.#lists.add(all);
    void all.finally(() => this.#lists.delete(all)).catch(() => undefined);
    return (await all).filter((state): state is StoredLifetime => state !== undefined && state.subject.project_id === owner.project_id && state.subject.actor_id === owner.actor_id
      && state.subject.work.id === sessionId && state.subject.work.owner_id === owner.plugin_id
      && state.subject.executor.plugin_id === owner.plugin_id && state.subject.executor.install_id === owner.install_id);
  }

  /** Every work done in one session of an owner ends with the session's archive. */
  async endSessionWork(owner: SessionWorkOwner, sessionId: string, control: ReviewDecisionControl): Promise<void> {
    for (const { subject } of await this.#ofSession(owner, sessionId)) {
      // As it is when its turn comes: one that had ended may have been gone on with meanwhile.
      const { epoch, lifecycle } = (await this.read(subject))!;
      if (lifecycle !== "ended") await this.finishEnd(subject, (await this.beginEnd(subject, epoch, "archived", control)).epoch, control);
    }
  }

  /** What ended with the archive alone goes on once its owner brings the session back; what held the lifetime before it does not. */
  async resumeSessionWork(owner: SessionWorkOwner, sessionId: string, control: ReviewDecisionControl): Promise<void> {
    for (const { subject, epoch, lifecycle, ended_reason } of await this.#ofSession(owner, sessionId)) {
      if (lifecycle === "open" || ended_reason !== "archived") continue;
      // An archive cut off between its two halves left it ending.
      if (lifecycle === "ending") await this.finishEnd(subject, epoch, control);
      await this.resume(subject, control);
    }
  }

  /** Requires a successful load before any round is let through. */
  assertCurrent(subject: AgentWorkSubject, epoch: string): void {
    const key = workLifetimeKey(subject), state = this.#states.get(key);
    this.#assertOpen(key, state);
    if (this.#changing.has(key)) throw agentErrors.work_changed("Work change is still pending", { key: "workbench.agent-host.error.work-pending" });
    if (!state || state.epoch !== epoch) throw agentErrors.work_changed("Original work is no longer open", { key: "workbench.agent-host.error.work-changed" });
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled([this.#queues.settled(), ...this.#lists]);
    this.#listeners.clear(); this.#states.clear(); this.#blocked.clear();
  }
}

/** The lifetime a round was accepted under. */
export interface HeldWork {
  readonly subject: AgentWorkSubject;
  readonly epoch: string;
  readonly version: string;
  /** The person's own stop ended exactly this lifetime (S-subtask-stop-record). */
  stoppedByPerson(): boolean;
  assertCurrent(): void;
}
