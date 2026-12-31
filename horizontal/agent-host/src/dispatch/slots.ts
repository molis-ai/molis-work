import type { AgentRunPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";

/** What the Home's one budget needs from whoever keeps the person's setting. */
export interface DispatchSlotsPorts {
  /** How many run at once: the person's one setting, for every AI. */
  limit(): number;
  onLimit(changed: () => void): () => void;
  /** Runs what a turn has come for apart from whatever ended just then and gave its place up: nothing of that call is this one's. */
  apart(run: () => void): void;
  /** Whoever shows it reads it again. `helperOf`: it is a sub-task under a round of that conversation; null when nobody shows those. */
  changed(id: string, helperOf?: string | null): void;
  readonly failures: { failed(key: string, error: unknown): void; worked(key: string): void };
}

/** A round at work in a folder: whose conversation it is in. */
export interface RoundThere { readonly session_id: string; readonly plugin_id: string }

/** In one of these a round gave its turn up and waits, for the person or whoever paused it. */
const PARKED: ReadonlySet<AgentRunPhase> = new Set(["paused", "awaiting-input", "awaiting-review"]);
type Wake = { grant(): void; withdraw?(): void; sealedByRuntime?: boolean; owner?: object; accepted?: number };
const stopped = () => agentErrors.handout_withdrawn("Hand-out withdrawn", { key: "workbench.agent-host.error.handout-ended" });

/**
 * How much of what was handed out runs at once, in the whole Home: parts and sub-tasks, of every AI. Only live reservations and event callbacks live here.
 * A reservation is made synchronously before dispatch can yield. A paused run is
 * still the same run, but takes another turn in line before its next dispatch.
 */
export class DispatchSlots {
  readonly #active = new Set<string>();
  readonly #runs = new Map<string, { id: string; phase: AgentRunPhase }>();
  readonly #waiting = new Map<string, Wake>();
  readonly #resuming = new Map<string, Promise<void>>();
  /** Where each has to be alone (`AgentHandout.alone_in`), and who is there now: from its place in line until its step is over (`leave`), also between its rounds and while it waits for the person, as what it changed so far stands half done. `rounds`: no round may be at work there either, whoever's it is. */
  readonly #alone = new Map<string, { readonly place: string; readonly rounds: boolean }>();
  readonly #there = new Map<string, string>();
  /** The rounds at work where files are changed, by the place: what the runtime cannot hold back begins only once none is. */
  readonly #at = new Map<string, Map<string, RoundThere>>();
  readonly #off: () => void;
  #closed = false;

  constructor(private readonly ports: DispatchSlotsPorts) {
    this.#off = ports.onLimit(() => this.#fill());
  }

  /** `there`: its step was begun before the Host started. */
  alone(id: string, place: string, { there = false, rounds = false }: { readonly there?: boolean; readonly rounds?: boolean } = {}): void {
    this.#alone.set(id, { place, rounds });
    if (there && !this.#there.has(place)) this.#there.set(place, id);
  }

  /** A round begins to change files there, or is over, or waits for an answer. */
  arrives(place: string, run: string, who: RoundThere): void {
    const at = this.#at.get(place) ?? new Map<string, RoundThere>();
    this.#at.set(place, at.set(run, who));
  }
  departs(place: string, run: string): void {
    const at = this.#at.get(place);
    if (!at?.delete(run)) return;
    if (!at.size) this.#at.delete(place);
    this.#fill();
  }

  /** The part that has a place to itself, of those no round may be beside. */
  aloneAt(place: string): string | undefined {
    const id = this.#there.get(place);
    return id !== undefined && this.#alone.get(id)?.rounds ? id : undefined;
  }

  leave(id: string): void {
    const place = this.#alone.get(id)?.place;
    this.#alone.delete(id);
    if (place === undefined || this.#there.get(place) !== id) return;
    this.#there.delete(place);
    this.#fill();
  }

  /** The one at work where this one has to be alone, if another is. */
  behind(id: string): string | undefined {
    const place = this.#alone.get(id)?.place, other = place === undefined ? undefined : this.#there.get(place);
    return other === id ? undefined : other;
  }
  /** The round that is at work there, where this one may be beside none. */
  behindRound(id: string): RoundThere | undefined {
    const at = this.#alone.get(id);
    return at?.rounds ? this.#at.get(at.place)?.values().next().value : undefined;
  }
  #taken(id: string): boolean { return this.behind(id) !== undefined || this.behindRound(id) !== undefined; }

  #begins(id: string): void {
    this.#active.add(id);
    const place = this.#alone.get(id)?.place;
    if (place !== undefined) this.#there.set(place, id);
  }

  reserve(id: string): boolean {
    if (this.#closed) throw stopped();
    if (this.#active.has(id)) return true;
    // Those in line go first, except one that waits only for its place to be free.
    if (this.#taken(id) || [...this.#waiting.keys()].some(other => !this.#taken(other)) || this.#active.size >= this.ports.limit()) return false;
    this.#begins(id);
    return true;
  }

  wait(id: string, wake: Wake): void {
    if (this.#closed) { wake.withdraw?.(); return; }
    if (this.#waiting.has(id) || this.#active.has(id)) return;
    this.#waiting.set(id, { accepted: Date.now(), ...wake });
    this.#fill();
  }

  /** A closing service drops only its own pending launches. Live SDK permits belong to their runs. */
  detach(owner: object) {
    for (const [id, wake] of this.#waiting) {
      if (wake.owner === owner) this.#waiting.delete(id);
    }
  }

  #fill() {
    if (this.#closed || !this.#waiting.size) return;
    try {
      const limit = this.ports.limit();
      this.ports.failures.worked("home");
      if (this.#active.size >= limit) return;
      // The plugin and the original work may be reopened in either order. Preserve the receipt order among eligible tasks.
      const ready = [...this.#waiting].sort(([, a], [, b]) => a.accepted! - b.accepted!);
      for (const [id, wake] of ready) {
        if (this.#active.size >= limit) break;
        if (this.#waiting.get(id) !== wake || this.#taken(id)) continue;
        this.#waiting.delete(id);
        this.#begins(id);
        this.ports.apart(() => wake.grant());
      }
    } catch (error) { this.ports.failures.failed("home", error); }
  }

  /** Called at the common dispatch boundary, including after an answer or review. */
  async enter(id: string, parent?: string | null): Promise<void> {
    const existing = this.#resuming.get(id);
    if (existing) return existing;
    if (this.reserve(id)) return;
    if (this.#waiting.has(id)) throw stopped();
    const pending = new Promise<void>((grant, reject) => this.wait(id, { grant, sealedByRuntime: parent !== undefined, withdraw: () => reject(stopped()) }));
    this.#resuming.set(id, pending);
    const changed = () => this.ports.changed(id, parent);
    changed();
    try { await pending; }
    finally {
      this.#resuming.delete(id);
      if (!this.#closed) changed();
    }
  }

  /** The SDK owns the child. `parent`: the conversation whose page shows it, if one does. */
  slot(session: string, reservation: string, assertCurrent: () => void, parent: string | null) {
    const key = "subagent:" + session;
    let released = false;
    const check = () => {
      if (released || this.#closed) throw stopped();
      assertCurrent();
    };
    check();
    return {
      reservation, assertCurrent: check, waiting: () => this.waiting(key),
      enter: async () => {
        check();
        await this.enter(key, parent);
        const fence = () => {
          check();
          if (!this.reserved(key)) throw stopped();
        };
        fence();
        return fence;
      },
      suspend: () => { if (!released) this.suspend(key); },
      release: () => { if (!released) { released = true; this.forget(key); } },
    };
  }

  suspend(id: string) {
    this.#active.delete(id);
    this.#fill();
  }

  waiting(id: string) { return this.#waiting.has(id); }
  reserved(id: string) { return this.#active.has(id); }
  get closed() { return this.#closed; }

  phase(id: string, run: string, phase: AgentRunPhase) {
    if (this.#closed) return;
    const old = this.#runs.get(id);
    if (old && (old.id !== run || old.phase === phase)) return;
    // It waits for its turn, and this round never had one: the person's own there, in a conversation another plugin took. That neither takes the turn nor ends it.
    if (!old && this.#waiting.has(id)) return;
    if (isTerminalOrReconcilingAgentPhase(phase)) this.forget(id);
    else this.#runs.set(id, { id: run, phase });
    if (PARKED.has(phase)) this.suspend(id);
    // A parked run keeps its board step open. Wake status readers on the actual phase transition: as it comes to wait, and as it waits no more, wherever it was answered.
    if (PARKED.has(phase) || old && PARKED.has(old.phase)) this.ports.changed(id);
  }

  forget(id: string) {
    this.#waiting.get(id)?.withdraw?.();
    this.#waiting.delete(id);
    this.#runs.delete(id);
    this.#active.delete(id);
    this.#fill();
  }

  close() {
    this.#closed = true;
    this.#off();
    // The SDK seals its held child on shutdown. Rejecting its permit would explicitly cancel it.
    for (const wake of this.#waiting.values()) if (!wake.sealedByRuntime) wake.withdraw?.();
    this.#waiting.clear();
    this.#alone.clear();
    this.#there.clear();
    this.#at.clear();
    this.#active.clear();
    this.#runs.clear();
  }
}
