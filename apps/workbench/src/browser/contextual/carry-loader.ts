import type { ContextualCandidate, SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import type { CarryStep } from "./carry-source.js";

/** A step in the workbench's own viewport. */
export type CarryAt = CarryStep;

export interface CarryTarget { readonly element: Element; readonly value: SurfaceLanding }

export interface CarryPorts {
  /** Every way to put what is in hand at this landing, as its owner declared them. */
  ways(focus: SurfaceFocus, landing: SurfaceLanding): Promise<readonly ContextualCandidate[]>;
  /** The owner previews it there; nothing is written before the person confirms. */
  put(focus: SurfaceFocus, way: ContextualCandidate, at: CarryTarget): void;
  /** It is in the message box, and this takes it out again. */
  placed(undo: () => void): void;
  /** Why nothing was put there. */
  refused(message: string): void;
  failed(reason: unknown): void;
}

export interface CarryClient {
  /** The same places without a pointer: a list at `at`, the first one focused, while the same thing is `still` in hand. Closing it goes `back`. */
  places(focus: SurfaceFocus, target: CarryTarget | null, ports: CarryPorts, at: { readonly x: number; readonly y: number },
    on: { still(): boolean; left(): void; back(): void }): Promise<void>;
  /** Into the message box, unsent. */
  toAssistant(focus: SurfaceFocus, ports: CarryPorts): void;
  /** `native`: the browser carries it, out of an editor that keeps moving its own words at `from`. */
  begin(focus: SurfaceFocus, from: Element | null, ports: CarryPorts, native?: boolean): { step(at: CarryAt): void };
}
declare global { var molisWorkCarry: CarryClient | undefined }

let loading: Promise<CarryClient> | undefined;
/** Fetched by the first drag. */
export function loadCarry(): Promise<CarryClient> {
  return loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/assets/molis-work-carry.js";
    script.onload = () => resolve(globalThis.molisWorkCarry!);
    script.onerror = () => {
      script.remove();
      loading = undefined;
      reject(new Error("Drag client did not load"));
    };
    document.head.append(script);
  });
}

/** Steps taken while the client is still being fetched are kept to the last one: a drag that already ended never shows. */
export function createCarrying(ports: CarryPorts) {
  let current: { step(at: CarryAt): void } | null = null;
  let waiting: { last: CarryAt } | null = null;
  const over = (at: CarryAt) => at.phase === "drop" || at.phase === "cancel";
  return {
    /** `null`: it turned out to be nothing that can be carried. */
    start(focus: SurfaceFocus | Promise<SurfaceFocus | null>, from: Element | null, at: CarryAt) {
      current?.step({ phase: "cancel" });
      current = null;
      const mine = waiting = { last: at };
      void Promise.all([loadCarry(), focus]).then(([client, held]) => {
        if (waiting !== mine) return;
        waiting = null;
        if (!held || mine.last.phase === "cancel") return;
        const run = client.begin(held, from, ports, at.phase === "start" && at.native);
        run.step(mine.last);
        current = over(mine.last) ? null : run;
      }, reason => { if (waiting === mine) { waiting = null; ports.failed(reason); } });
    },
    step(at: CarryAt) {
      if (waiting) { waiting.last = at; return; }
      const run = current;
      if (over(at)) current = null;
      run?.step(at);
    },
  };
}

export type Carrying = ReturnType<typeof createCarrying>;
