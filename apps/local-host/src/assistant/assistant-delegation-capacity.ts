import type { AgentRunPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import type { DelegationEvent } from "./assistant-inputs.js";
import type { AssistantStore } from "./assistant-store.js";
import { assistantErrors } from "./assistant-errors.js";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { outsideWebSessionRequest, repeatingFailure } from "@molis-ai/molis-work-host-base";

/** Only the unconsumed assignment. The board owns the step and the Send ledger owns its receipt. */
export interface PendingDelegation {
  node_id: string;
  generation: number;
  accepted_at: string;
  parent_session: string;
  role: string | null;
  parent_version: string;
  child_version: string;
  event: Extract<DelegationEvent, { source: "delegation" }>;
  materials: AssistantMaterial[];
}

type Wake = { grant(): void; withdraw?(): void; sealedByRuntime?: boolean; owner?: object; accepted?: number };
const stopped = () => assistantErrors.cancelled("Delegation withdrawn", { key: "workbench.assistant.error.work-ended" });

/**
 * The Home's execution budget. Only live reservations and event callbacks live here.
 * A reservation is made synchronously before dispatch can yield. A paused run is
 * still the same run, but takes another turn in line before its next dispatch.
 */
export class DelegationCapacity {
  readonly #active = new Set<string>();
  readonly #runs = new Map<string, { id: string; phase: AgentRunPhase }>();
  readonly #waiting = new Map<string, Wake>();
  readonly #resuming = new Map<string, Promise<void>>();
  readonly #off: () => void;
  readonly #failure = repeatingFailure("assistant", "delegation_budget_unavailable");
  #closed = false;

  constructor(private readonly store: AssistantStore, private readonly actorId: string) {
    this.#off = store.preferences.onBudgetsChanged(actor => { if (actor === actorId) this.#fill(); });
  }

  reserve(id: string): boolean {
    if (this.#closed) throw stopped();
    if (this.#active.has(id)) return true;
    if (this.#waiting.size || this.#active.size >= this.store.preferences.budgets(this.actorId).activeDelegations) return false;
    this.#active.add(id);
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
      const limit = this.store.preferences.budgets(this.actorId).activeDelegations;
      this.#failure.worked("home");
      if (this.#active.size >= limit) return;
      // The plugin and the original work may be reopened in either order. Preserve the receipt order among eligible tasks.
      const ready = [...this.#waiting].sort(([, a], [, b]) => a.accepted! - b.accepted!);
      for (const [id, wake] of ready) {
        if (this.#active.size >= limit) break;
        if (this.#waiting.get(id) !== wake) continue;
        this.#waiting.delete(id);
        this.#active.add(id);
        outsidePluginAction(() => outsideWebSessionRequest(() => wake.grant()));
      }
    } catch (error) { this.#failure.failed("home", error); }
  }

  /** Called at the common dispatch boundary, including after an answer or review. */
  async enter(id: string, parent?: string | null): Promise<void> {
    const existing = this.#resuming.get(id);
    if (existing) return existing;
    if (this.reserve(id)) return;
    if (this.#waiting.has(id)) throw stopped();
    const pending = new Promise<void>((grant, reject) => this.wait(id, { grant, sealedByRuntime: parent !== undefined, withdraw: () => reject(stopped()) }));
    this.#resuming.set(id, pending);
    const changed = () => {
      if (parent === undefined) this.store.workChanged(id);
      else if (parent !== null) this.store.subtasksChanged(parent);
    };
    changed();
    try { await pending; }
    finally {
      this.#resuming.delete(id);
      if (!this.#closed) changed();
    }
  }

  /** The SDK owns the child. A plugin's child has no assistant work to notify. */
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
    if (isTerminalAgentPhase(phase) || phase === "reconcile-required") { this.forget(id); return; }
    this.#runs.set(id, { id: run, phase });
    if (phase === "paused" || phase === "awaiting-input" || phase === "awaiting-review") {
      this.suspend(id);
      // A parked run keeps its board step open. Wake status readers on the actual phase transition.
      this.store.workChanged(id);
    }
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
    this.#active.clear();
    this.#runs.clear();
  }
}
