import type { ContextualCandidate, SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import type { ContextApi, ContextHost, KnownSurfaces } from "./api.js";
import type { CarriedItem, CarriedLink, CarryStep, DroppedFiles } from "./carry-source.js";
import type { MadeReport } from "./make-loader.js";

/** A step in the workbench's own viewport. */
export type CarryAt = CarryStep;

export interface CarryTarget { readonly element: Element; readonly value: SurfaceLanding }

export interface CarryPorts {
  readonly api: ContextApi;
  route(path: string): string;
  /** The owner previews it there; nothing is written before the person confirms. */
  put(focus: SurfaceFocus, way: ContextualCandidate, at: CarryTarget): void;
  /** What letting go did, with the way back, clear of the place it went to. */
  said(message: string, undo: () => void, clearOf: string): void;
  /** What a plugin made of it, with the way to it and back. */
  finished(report: MadeReport): void;
  /** The creation panel, for an entry that has something to ask first. */
  make(focus: SurfaceFocus, key: string): void;
  /** From the personal space to a project: puts the object aside and opens the panel that sends it. Null where, or for a kind, that is not published. */
  publish: NonNullable<ContextHost["publish"]>;
  /** Why nothing was put there. */
  refused(message: string, detail: unknown): void;
  failed(reason: unknown): void;
}

export interface CarryClient {
  /** The same places without a pointer: a list under `bar`, or at a point, while the same thing is `still` in hand. Closing it gives the focus back. */
  places(focus: SurfaceFocus, target: CarryTarget | null, ports: CarryPorts, bar: Element | { readonly x: number; readonly y: number }, still?: () => boolean, left?: () => void): Promise<void>;
  /** To one place at once, by a button that names it: the Assistant's message box, or what is open in the work area (`target`). */
  send(focus: SurfaceFocus, to: "assistant" | "page", target: CarryTarget | null, ports: CarryPorts): Promise<void>;
  /** Files from outside the window. Without any: they are still over it, and the row stays. With them: they were let go where nothing took them. */
  files(ports: CarryPorts, dropped?: DroppedFiles): void;
  /** `picture`: what is dragged is this picture. It goes where files go as itself, and into a page as `focus`, the link to it. */
  begin(focus: SurfaceFocus, from: Element | null, ports: CarryPorts, picture?: Promise<File>): { step(at: CarryAt): void };
  /** What a link stands for, as something in hand; null when it is nothing that can be carried. `home`: this project's own page. */
  linked(link: CarriedLink, here: { readonly home: string; readonly known: KnownSurfaces; item(item: CarriedItem): Promise<SurfaceFocus | null> }): Promise<SurfaceFocus | null>;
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
    /** `null`: it turned out to be nothing that can be carried, which is said when it is let go (`nothing`). */
    start(focus: SurfaceFocus | Promise<SurfaceFocus | null>, from: Element | null, at: CarryAt, nothing = globalThis.t.text("workbench.carry.no-object"), picture?: Promise<File>) {
      current?.step({ phase: "cancel" });
      current = null;
      const mine = waiting = { last: at };
      void Promise.all([loadCarry(), focus]).then(([client, held]) => {
        if (waiting !== mine) return;
        waiting = null;
        if (mine.last.phase === "cancel") return;
        const run = held ? client.begin(held, from, ports, picture) : { step: (at: CarryAt) => { if (at.phase === "drop") ports.refused(nothing, ""); } };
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
