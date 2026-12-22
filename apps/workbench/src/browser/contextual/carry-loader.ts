import type { ContextualCandidate, SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import type { CarryStep } from "./carry-source.js";

/** A step in the workbench's own viewport. */
export type CarryAt = CarryStep;

export interface CarryPorts {
  /** Every way to put what is in hand at this landing, as its owner declared them. */
  ways(focus: SurfaceFocus, landing: SurfaceLanding): Promise<readonly ContextualCandidate[]>;
  /** The owner previews it there; nothing is written before the person confirms. */
  put(focus: SurfaceFocus, way: ContextualCandidate, at: { readonly element: Element; readonly value: SurfaceLanding }): void;
  /** Into the message box, unsent, with the way to take it out again. */
  toAssistant(focus: SurfaceFocus): void;
  /** Why nothing was put there. */
  refused(message: string): void;
  failed(reason: unknown): void;
}

/** One place on the list a person picks from. */
export interface CarryChoice { readonly title: string; readonly hint?: string; run(): void }

export interface CarryClient {
  /** The same places without a pointer: a list at `at`, the first one focused. Closing it gives the focus back. */
  pick(label: string, choices: readonly CarryChoice[], at: { readonly x: number; readonly y: number }, back: () => void): void;
  /** `null` once nothing is dragged any more. */
  begin(focus: SurfaceFocus, from: Element | null, ports: CarryPorts): { step(at: CarryAt): void };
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
  let waiting: { focus: SurfaceFocus; last: CarryAt } | null = null;
  const over = (at: CarryAt) => at.phase === "drop" || at.phase === "cancel";
  return {
    start(focus: SurfaceFocus, from: Element | null, at: CarryAt) {
      current?.step({ phase: "cancel" });
      current = null;
      const mine = waiting = { focus, last: at };
      void loadCarry().then(client => {
        if (waiting !== mine) return;
        waiting = null;
        if (mine.last.phase === "cancel") return;
        const run = client.begin(focus, from, ports);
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
