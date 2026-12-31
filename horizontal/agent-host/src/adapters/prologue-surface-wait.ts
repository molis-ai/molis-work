import type { AgentSurfaceWait } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostSurfaceContext, HostSurfaceDriver, HostSurfaceStep, HostSurfaceWait } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { PrologueEvent } from "./prologue-stream-state.js";

/**
 * One wait for an interface a round may use but not yet: the person has it, or another round does (Decision 138). It stands before the look,
 * so what the round then sees is as things are when it goes on, and it costs no model call while it lasts.
 *
 * Whatever ends the round's claim ends the wait too, and the look then answers as it would have without one: the round stopped or withdrawn,
 * its plugin or the network switched off, the application closing. So does the person writing to the round: it reads that first.
 */

/** Not everything that ends a wait is told: a switch turned off, a pause that has run out. It is asked again this often. */
const ASK_AGAIN_MS = 400;

/** What the person wrote to a live round that it has not been given yet. The runtime gives it at the next model call, which a wait keeps off. */
export class UnheardWords {
  private readonly waiting = new Set<string>();
  private readonly given = new Set<string>();
  /** The runtime took it. */
  accepted(id: string): void { if (!this.given.has(id)) this.waiting.add(id); }
  /** It is in the conversation now, or was taken back. Said by the runtime's own events, which can come before its answer. */
  over(id: string): void { this.given.add(id); this.waiting.delete(id); }
  get any(): boolean { return this.waiting.size > 0; }
}

/**
 * What a round is at, from the runtime's own events: every call has a result, also one that was refused. A question of the model's has an end of its
 * own; an approval has none there, and the Host says when it was answered (`answered`). With no call left nothing is asked any more, however it ended.
 * What the Host itself puts to the person for the round (`askPerson`: before its next step, before work goes to another plugin or tool) is in none of
 * these events: the Host says that it is put and that it is over (`hostAsks`).
 */
export class RoundSteps {
  private calls = 0;
  private readonly asked = new Set<string>();
  private readonly byHost = new Set<string>();
  private now: HostSurfaceStep = "thinking";
  constructor(private readonly tell: (now: HostSurfaceStep) => void) {}
  answered(pendingId: string): void { if (this.asked.delete(pendingId)) this.told(); }
  hostAsks(reviewId: string, asking: boolean): void { if (asking) this.byHost.add(reviewId); else this.byHost.delete(reviewId); this.told(); }
  observe(event: PrologueEvent): void {
    const pending = (event as { pendingRef?: { id: string } }).pendingRef?.id;
    switch (event.type) {
      case "tool-call": this.calls += 1; break;
      case "tool-result": this.calls = Math.max(0, this.calls - 1); if (!this.calls) this.asked.clear(); break;
      case "awaiting-approval": case "awaiting-input": this.asked.add(pending!); break;
      case "pending-settled": case "pending-expired": case "pending-cancelled": this.asked.delete(pending!); break;
      default: return;
    }
    this.told();
  }
  private told(): void {
    const now = this.asked.size || this.byHost.size ? "asking" : this.calls ? "doing" : "thinking";
    if (now !== this.now) this.tell(this.now = now);
  }
}

export interface SurfaceWaitPorts {
  /** The step that asked is stopped. */
  readonly signal: AbortSignal | undefined;
  /** The round still holds this interface and may use it. */
  readonly current: () => boolean;
  readonly words: UnheardWords;
  /** What the round waits for now; null once it does not. */
  readonly tell: (waiting: AgentSurfaceWait | null) => void;
}

/** `look`: ask the interface now, whatever it answers. `words`: the person wrote to the round while it waited. `declined`: they said it does without this interface. */
export async function waitForSurface(driver: HostSurfaceDriver, context: HostSurfaceContext, { signal, current, words, tell }: SurfaceWaitPorts): Promise<"look" | "words" | "declined"> {
  let told: HostSurfaceWait | null = null, again = () => {}, off: (() => void) | undefined;
  const wake = () => again();
  signal?.addEventListener("abort", wake);
  try {
    for (;;) {
      if (!signal?.aborted && current() && driver.declined?.(context)) return "declined";
      const why = signal?.aborted || !current() ? null : driver.waitsFor?.(context) ?? null;
      if (!why) return "look";
      if (words.any) return "words";
      off ??= driver.onWaitChanged?.(wake, context);
      if (why !== told) { told = why; tell({ surface: driver.kind, for: why }); }
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, ASK_AGAIN_MS);
        again = () => { clearTimeout(timer); resolve(); };
      });
    }
  } finally {
    off?.(); signal?.removeEventListener("abort", wake);
    if (told) tell(null);
  }
}
