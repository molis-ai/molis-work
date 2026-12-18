import type { AssistantSurfaceContext } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createHead } from "./head.js";
import type { createMaterials } from "./materials.js";
import { emit, uuid } from "./shared.js";
import type { ReadText, Tray } from "./types.js";

export interface Starter { label: string; prompt?: string; key?: string; kind?: string; hint?: string; object_key?: string }
interface Options {
  signal: AbortSignal;
  readText: ReadText;
  tray: Tray;
  heading: ReturnType<typeof createHead>;
  materials: ReturnType<typeof createMaterials>;
  input: HTMLTextAreaElement;
}

export function createStarters({ signal, readText, tray, heading, materials, input }: Options) {
  /* Starting points for what is open (specs/archive/contextual-interaction §6.4.2): what the action directory offers for it,
     through the context row's controller — the row's own plan while something is in hand. Choosing one of those runs
     it as a click on the row would. With nothing offered, three plain questions that only fill the input. Pages do not
     list their own. */
  const plainStarters = () => [
    { label: readText("workbench.assistant-composer.summarize-page"), prompt: readText("workbench.assistant-composer.summarize-key-points-page") },
    { label: readText("workbench.assistant-composer.list-page-s-key-points"), prompt: readText("workbench.assistant-composer.list-key-points-page-one-one") },
    { label: readText("workbench.assistant-composer.what-could-come-next"), prompt: readText("workbench.assistant-composer.based-page-what-could-i-do-next") },
  ];
  const offered = {
    signature: "", request: "", answer: null as { at: number; items: Starter[]; object_key: string } | null, timer: 0,
    // Nothing (undefined) while the answer is on its way (briefly: rules only), then the items, possibly none.
    read(ctx: AssistantSurfaceContext) {
      const inHand = Boolean(tray.sel && !tray.removed.has("selection"));
      const signature = JSON.stringify([ctx.plugin_id, ctx.object || null, inHand]);
      // What is in hand changes with every selection: ask each time (the row answers from the plan it shows).
      // Kept while the same thing stays open, but asked again after a while: a plugin switched off drops out.
      const fresh = this.answer && Date.now() - this.answer.at < 15000;
      if (signature === this.signature && !inHand && (fresh || !this.answer)) return this.answer ? this.answer.items : undefined;
      if (signature !== this.signature) { this.signature = signature; this.answer = null; }
      const req = this.request = uuid();
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => { if (this.request === req && !this.answer) this.settle(req, "", []); }, 2000);
      emit(new CustomEvent("molis:assistant-starters-request", { detail: { context: ctx, request_id: req } }));
      return this.answer ? this.answer.items : undefined;
    },
    settle(req: string, objectKey: string, items: Starter[]) {
      if (req !== this.request) return;
      const changed = !this.answer || JSON.stringify([this.answer.object_key, this.answer.items]) !== JSON.stringify([objectKey, items]);
      this.answer = { object_key: objectKey, items, at: Date.now() };
      if (!changed) return;
      // Answered while being read (the row's plan is at hand): the reader shows it; otherwise repaint the empty work.
      queueMicrotask(heading.paintEmpty);
    },
  };
  signal.addEventListener("abort", () => clearTimeout(offered.timer), { once: true });
  document.addEventListener("molis:assistant-starters", (event) => {
    const detail = (event as CustomEvent<{ request_id: string; object_key?: string; items?: Starter[] }>).detail || {};
    const items = Array.isArray(detail.items) ? detail.items.filter((item) => item && typeof item.key === "string" && typeof item.label === "string") : [];
    offered.settle(detail.request_id, typeof detail.object_key === "string" ? detail.object_key : "", items);
  }, { signal });
  const startersFor = (): Starter[] => {
    const ctx = materials.pageCtx();
    if (!ctx) return [];
    const items = offered.read(ctx);
    if (items === undefined) return [];
    if (!items.length) return plainStarters();
    const objectKey = offered.answer!.object_key;
    return items.map((item) => ({ label: item.label, hint: item.hint, kind: item.kind, key: item.key, object_key: objectKey }));
  };
  /** Puts words in the box as if they were typed, so the composer keeps them as the draft (a starter, a page's words, a retry). */
  const setWords = (text: string) => { input.value = text; window.molisFit?.(input); input.dispatchEvent(new Event("input", { bubbles: true })); };
  // A plain question fills the input; an offered action runs through the row, and nothing is typed for it.
  const useStarter = (starter: Starter) => {
    if (starter.key) {
      emit(new CustomEvent("molis:assistant-starter-choose", { detail: { object_key: starter.object_key, key: starter.key } }));
      return false;
    }
    setWords(starter.prompt!);
    return true;
  };

  return { startersFor, useStarter, setWords };
}
