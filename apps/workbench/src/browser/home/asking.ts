import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomeBlock, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeActionCard, HomeArrangement, HomeDrawing, HomePageData } from "@molis-ai/molis-work-design-system";
import type { CircleRecorder } from "../work-circle-log.js";
import { arrangedBlocks, changesBetween, withoutChange, type Places, type ProposedChange } from "./proposal.js";

// What the person asks of the assistant on the home: an arrangement, shown in place before anything is saved, and a block drawn for them.
// A drawn block may ask to change something; what would run is shown and run here, on the person's own press.

export interface Proposal { before: readonly HomeBlock[]; blocks: HomeBlock[]; why: string; changes: ProposedChange[] }
export interface Drawing { request: string; state: "making" | "failed"; reason?: string }

/** The workbench's recorder of what a list showed and what was taken from it (docs/horizontal/observation.md). */
type ChoiceLog = ReturnType<CircleRecorder["interaction"]>;
const SUGGESTED = "home-arrange";

export interface AskingPort {
  records?(): CircleRecorder | undefined;
  read<Output>(body: unknown, signal: AbortSignal): Promise<Output>;
  blocks(): readonly HomeBlock[];
  places(): Places;
  content(blockId: string): HomePieceContent | undefined;
  data(): HomePageData;
  put(blockId: string, content: HomePieceContent, name: string): void;
  save(blocks: HomeBlock[]): void;
  reason(error: unknown): string;
  redraw(): void;
  /** Whether the person pressed something in this block just now. */
  pressed(blockId: string): boolean;
  /** A suggestion stands on the page and may hold figures nobody has read yet. */
  proposed(): void;
}

const coded = (code: string, message: string) => Object.assign(new Error(message), { code });

export function createAsking(port: AskingPort) {
  const life = new AbortController(), drawings = new Map<string, Drawing & { abort: AbortController }>(), crashed = new Map<string, { asset: string; reason: string }>();
  const cards = new Map<string, { card: HomeActionCard; running: boolean; failed?: string; settle(result: { output: unknown } | { error: unknown }): void }>();
  let arranging: { request: string; abort: AbortController } | null = null, trouble: { request: string; reason: string } | null = null;
  // The answer is kept, not a page made of it: the person may go on arranging meanwhile, and what they did stays.
  let suggested: { answer: HomeArrangement; places: Places; left: ProposedChange[]; log?: ChoiceLog } | null = null;
  // One suggestion is listed once, however often the page is drawn. What was taken is what stood in it when the person agreed; whether it was
  // saved is the save's own receipt.
  const changeSubject = (change: ProposedChange) => port.records!()!.subject("home-change", change.kind === "moved" ? "moved" : `${change.kind}:${change.id}`);
  function listed(): void {
    const log = port.records?.()?.interaction(SUGGESTED), changes = proposal()?.changes;
    if (log && changes) { suggested!.log = log; log.presented(changes.map(changeSubject)); }
  }
  function forget(): void { suggested?.log?.dismissed(); suggested = null; }
  function proposal(): Proposal | null {
    if (!suggested) return null;
    const before = port.blocks(), { answer, places, left } = suggested, blocks = left.reduce((next, change) => withoutChange(before, next, change), arrangedBlocks(before, answer, places)), changes = changesBetween(before, blocks);
    return changes.length ? { before, blocks, why: answer.why, changes } : null;
  }

  async function arrange(request: string) {
    arranging?.abort.abort();
    const mine = arranging = { request, abort: new AbortController() }, places = port.places();
    trouble = null; forget(); port.redraw();
    try {
      const answer = await port.read<HomeArrangement>({ arrange: { request, places: places.places } }, AbortSignal.any([life.signal, mine.abort.signal]));
      if (arranging !== mine) return;
      suggested = { answer, places, left: [] };
      if (!proposal()) { suggested = null; trouble = { request, reason: answer.why }; } else listed();
    } catch (error) {
      if (arranging !== mine || mine.abort.signal.aborted || life.signal.aborted) return;
      trouble = { request, reason: port.reason(error) };
    } finally { if (arranging === mine) { arranging = null; port.redraw(); if (suggested) port.proposed(); } }
  }

  async function draw(blockId: string, request: string, problem?: string) {
    drawings.get(blockId)?.abort.abort();
    const held = port.content(blockId), mine = { request, state: "making" as const, abort: new AbortController() };
    if (held?.kind !== "page") return;
    drawings.set(blockId, mine); port.redraw();
    try {
      const { name, html, css, js } = await port.read<HomeDrawing>({ draw: { request, page_data: port.data(), ...(held.html ? { current: { html: held.html, css: held.css, js: held.js } } : {}), ...(problem ? { problem } : {}) } }, AbortSignal.any([life.signal, mine.abort.signal]));
      if (drawings.get(blockId) !== mine) return;
      drawings.delete(blockId); crashed.delete(blockId);
      port.put(blockId, { kind: "page", html, css, js, asked: request }, name);
    } catch (error) {
      if (drawings.get(blockId) !== mine || life.signal.aborted) return;
      if (mine.abort.signal.aborted) drawings.delete(blockId); else drawings.set(blockId, { ...mine, state: "failed", reason: port.reason(error) });
    }
    port.redraw();
  }

  /** A block draws in a process of its own: what it sends can be here before the browser has told this page that the person pressed there. */
  async function pressedIn(blockId: string, until: AbortSignal): Promise<boolean> {
    for (let left = 10; left > 0 && !until.aborted; left--) {
      if (port.pressed(blockId)) return true;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return !until.aborted && port.pressed(blockId);
  }

  return {
    arranging: () => arranging?.request ?? null, trouble: () => trouble, proposal,
    drawing: (blockId: string): Drawing | undefined => drawings.get(blockId),
    crashed(blockId: string, asset: string) { const held = crashed.get(blockId); return held?.asset === asset ? held.reason : undefined; },
    card: (blockId: string) => cards.get(blockId),
    arrange, draw,
    stop(blockId?: string) { if (blockId) { drawings.get(blockId)?.abort.abort(); } else { arranging?.abort.abort(); arranging = null; } port.redraw(); },
    /** Leaves one change out of the suggestion; the last one leaves nothing to agree to. */
    leaveOut(index: number) {
      const change = proposal()?.changes[index];
      if (!suggested || !change) return;
      suggested.left.push(change); if (!proposal()) forget(); port.redraw();
    },
    agree() {
      const taken = proposal(), log = suggested?.log;
      suggested = null;
      if (!taken) return;
      if (log) taken.changes.forEach((change, index) => log.chosen(changeSubject(change), index));
      port.save(taken.blocks);
    },
    drop() { forget(); trouble = null; arranging?.abort.abort(); arranging = null; port.redraw(); },
    fix(blockId: string) { const reason = crashed.get(blockId)?.reason; const held = port.content(blockId); if (reason && held?.kind === "page") void draw(blockId, held.asked, reason); },
    broke(blockId: string, asset: string, reason: string) { crashed.set(blockId, { asset, reason }); port.redraw(); },
    /** A drawn block asks to change something. One question at a time, and only just after the person pressed something in that block. */
    async invoke(blockId: string, reference: ActionReference, input: unknown, signal: AbortSignal): Promise<unknown> {
      if (cards.has(blockId)) throw coded("actions.conflict", "Another request is waiting for the person");
      if (!await pressedIn(blockId, AbortSignal.any([life.signal, signal]))) throw coded("actions.forbidden", "An action is asked for only when the person presses something");
      const until = AbortSignal.any([life.signal, signal]), card = await port.read<HomeActionCard>({ prepare: { reference, input } }, until);
      if (cards.has(blockId)) throw coded("actions.conflict", "Another request is waiting for the person");
      return new Promise((resolve, reject) => {
        const gone = () => settle({ error: coded("actions.cancelled", "The block was closed") });
        const settle = (result: { output: unknown } | { error: unknown }) => { until.removeEventListener("abort", gone); cards.delete(blockId); port.redraw(); if ("output" in result) resolve(result.output); else reject(result.error); };
        cards.set(blockId, { card, running: false, settle });
        until.addEventListener("abort", gone, { once: true }); port.redraw();
      });
    },
    async decide(blockId: string, run: boolean) {
      const asked = cards.get(blockId);
      if (!asked || asked.running) return;
      if (!run) return asked.settle({ error: coded("actions.cancelled", "The person declined") });
      asked.running = true; delete asked.failed; port.redraw();
      try { asked.settle({ output: (await port.read<{ output: unknown }>({ run: { reference: asked.card.reference, input: asked.card.input } }, life.signal)).output }); }
      catch (error) { if (cards.get(blockId) !== asked) return; asked.running = false; asked.failed = port.reason(error); port.redraw(); }
    },
    dispose() { forget(); life.abort(); },
  };
}
