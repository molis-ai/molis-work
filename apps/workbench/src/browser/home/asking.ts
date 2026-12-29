import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { HomeBlock, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeActionCard, HomeArrangement, HomeDrawing, HomePageData } from "@molis-ai/molis-work-design-system";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CircleRecorder } from "../work-circle-log.js";
import { arrangedBlocks, changesBetween, withoutChange, type Places, type ProposedChange } from "./proposal.js";

// What the person asks of the assistant on the home: an arrangement, shown in place before anything is saved, and a block drawn for them.
// A drawn block may ask to change something; what would run is shown and run here, on the person's own press.

export interface Proposal { before: readonly HomeBlock[]; blocks: HomeBlock[]; why: string; changes: ProposedChange[] }
export interface Drawing { request: string; saving?: boolean; state: "making" | "failed"; reason?: string; fault?: string }

/** The workbench's recorder of what a list showed and what was taken from it (docs/horizontal/observation.md). */
type ChoiceLog = ReturnType<CircleRecorder["interaction"]>;
const SUGGESTED = "home-arrange";

interface Turn { request: string; previous: string[]; queue: string[]; abort: AbortController }
interface PendingDrawing extends Drawing, Turn { piece: string; repair: boolean }

// A home request has one model call. The next boundary is the end of that call. Do not interrupt a write already in progress.
function start(request: string, active?: Turn, mode?: AgentSteerMode, queue: string[] = []): Turn | undefined {
  if (active && mode && mode !== "interrupt") { active.queue.push(request); return; }
  active?.abort.abort();
  const previous = active && mode === "interrupt" ? [...active.previous, active.request] : [];
  return { request, previous, queue: active?.queue ?? queue, abort: new AbortController() };
}
const words = ({ previous, request, queue }: Turn) => [...previous, request, ...queue].join("\n");
const message = ({ request, previous }: Turn) => ({ request, ...(previous.length ? { previous_requests: previous } : {}) });

export interface AskingPort {
  records?(): CircleRecorder | undefined;
  /** `changes` when the Host may have done something although no answer came. */
  read<Output>(body: unknown, signal: AbortSignal, changes?: boolean): Promise<Output>;
  /** Whether the page has its blocks now: a page that was left, or is being read again, has none. */
  here(): boolean;
  blocks(): readonly HomeBlock[];
  places(): Places;
  content(blockId: string): HomePieceContent | undefined;
  data(): HomePageData;
  /** Check that the answer still applies immediately before putting it in the layout. */
  put(blockId: string, content: HomePieceContent, name: string, accept: (piece: string) => boolean, settled: (saved: boolean) => void): void;
  save(blocks: HomeBlock[]): void;
  reason(error: unknown): string;
  /** Keeps what went wrong for the page to say with its way on; the answer names it there. */
  fault(error: unknown): string;
  redraw(): void;
  /** Whether the person pressed something in this block just now. */
  pressed(blockId: string): boolean;
  /** A suggestion stands on the page and may hold figures nobody has read yet. */
  proposed(): void;
  /** Nothing came of what the person said, for the page or for one block: their words go back to where they wrote them. */
  returned(request: string, blockId?: string): void;
  /** Something under a drawn block asks for an answer: it is brought into view. */
  asks(blockId: string): void;
}

interface AskedCard { card: HomeActionCard; running: boolean; failed?: string; settle(result: { output: unknown } | { error: unknown }): void }

const coded = (code: string, message: string) => Object.assign(new Error(message), { code });

export function createAsking(port: AskingPort) {
  const life = new AbortController(), drawings = new Map<string, PendingDrawing>(), crashed = new Map<string, { asset: string; reason: string }>();
  const cards = new Map<string, AskedCard>();
  /** What was run and may have been done all the same: said beside the block, and never offered again as if it had not been. */
  const unsure = new Map<string, string>();
  let arranging: Turn | null = null, trouble: { reason: string; fault?: string } | null = null;
  // The answer is kept, not a page made of it: the person may go on arranging meanwhile, and what they did stays.
  // Asked again while a suggestion stands, the new answer goes on from what is on the page.
  let suggested: { answers: { answer: HomeArrangement; places: Places }[]; left: ProposedChange[]; log?: ChoiceLog } | null = null;
  /** An answer that came while the page was away: what it would change is found once the page is back. */
  let unread: { turn: Turn; before?: ChoiceLog } | null = null;
  // One suggestion is listed once, however often the page is drawn. What was taken is what stood in it when the person agreed; whether it was
  // saved is the save's own receipt.
  const changeSubject = (change: ProposedChange) => port.records!()!.subject("home-change", change.kind === "moved" ? "moved" : `${change.kind}:${change.id}`);
  function listed(): void {
    const log = port.records?.()?.interaction(SUGGESTED), changes = proposal()?.changes;
    if (log && changes) { suggested!.log = log; log.presented(changes.map(changeSubject)); }
  }
  function forget(): void { suggested?.log?.dismissed(); suggested = null; unread = null; }
  function stopArranging(): void {
    if (!arranging) return;
    const turn = arranging;
    arranging = null;
    turn.abort.abort();
    port.returned(words(turn));
  }
  function proposal(): Proposal | null {
    if (!suggested || !port.here()) return null;
    const before = port.blocks(), { answers, left } = suggested, arranged = answers.reduce<HomeBlock[]>((blocks, { answer, places }) => arrangedBlocks(blocks, answer, places), [...before]);
    const blocks = left.reduce((next, change) => withoutChange(before, next, change), arranged), changes = changesBetween(before, blocks);
    return changes.length ? { before, blocks, why: answers.at(-1)!.answer.why, changes } : null;
  }

  /** Says what came of the answer. `true` when a suggestion stands on the page now that did not before. */
  function take(): boolean {
    if (!unread || !suggested || !port.here()) return false;
    const { turn, before } = unread;
    unread = null;
    if (proposal()) {
      before?.dismissed(); listed();
      // The next request must see the preview just painted, including any changes the person left out.
      if (turn.queue.length) queueMicrotask(() => {
        if (life.signal.aborted) return;
        if (!port.here() || !suggested || arranging) { port.returned(turn.queue.join("\n")); return; }
        void arrange(turn.queue.shift()!, undefined, turn.queue);
      });
      return true;
    }
    trouble = { reason: suggested.answers.at(-1)!.answer.why }; suggested = null; port.returned(words(turn));
    return false;
  }

  async function arrange(request: string, mode?: AgentSteerMode, queue?: string[]) {
    const mine = start(request, arranging ?? undefined, mode, queue);
    if (!mine) { port.redraw(); return; }
    arranging = mine;
    const places = port.places(), standing = suggested;
    trouble = null; port.redraw();
    try {
      const answer = await port.read<HomeArrangement>({ arrange: { ...message(mine), places: places.places } }, AbortSignal.any([life.signal, mine.abort.signal]));
      if (arranging !== mine) return;
      // The person may have answered the one that stood meanwhile; then this one starts from the page as it is.
      const kept = standing && suggested === standing ? standing : null;
      suggested = { answers: [...kept?.answers ?? [], { answer, places }], left: kept?.left ?? [] };
      unread = { turn: mine, ...(kept?.log ? { before: kept.log } : {}) };
    } catch (error) {
      if (arranging !== mine || mine.abort.signal.aborted || life.signal.aborted) return;
      trouble = { reason: port.reason(error), fault: port.fault(error) }; port.returned(words(mine));
    } finally { if (arranging === mine) { arranging = null; const stands = take(); port.redraw(); if (stands) port.proposed(); } }
  }

  function stopDrawing(id: string) {
    const held = drawings.get(id);
    if (!held) return;
    drawings.delete(id);
    held.abort.abort();
    if (held.state === "making") returnDrawing(id, held);
  }

  function returnDrawing(id: string, held: PendingDrawing) {
    const text = held.saving || held.repair ? held.queue.join("\n") : words(held);
    if (text) port.returned(text, id);
  }

  function changed(id: string, held: PendingDrawing) {
    held.abort.abort();
    held.state = "failed";
    held.saving = false;
    held.reason = say.text({ owner: "workbench", key: "workbench.home.draw.changed" });
    returnDrawing(id, held);
  }

  // Undoing a removal cannot revive a generation. A new piece at the same position is a different page.
  function reconcileDrawings() {
    if (!drawings.size) return;
    const blocks = new Map(port.blocks().map(block => [block.id, block]));
    for (const [id, drawing] of drawings) {
      const block = blocks.get(id);
      if (block?.kind !== "piece" || port.content(id)?.kind !== "page") stopDrawing(id);
      else if (drawing.state === "making" && block.piece_id !== drawing.piece) changed(id, drawing);
    }
  }

  async function draw(blockId: string, request: string, mode?: AgentSteerMode, problem?: string, queue?: string[]) {
    const held = port.content(blockId), block = port.blocks().find(block => block.id === blockId);
    if (held?.kind !== "page" || block?.kind !== "piece") return;
    const active = drawings.get(blockId);
    const turn = start(request, active?.state === "making" ? active : undefined, mode, queue);
    if (!turn) { port.redraw(); return; }
    const mine: PendingDrawing = { ...turn, state: "making", piece: block.piece_id, repair: problem !== undefined };
    const current = () => drawings.get(blockId) === mine && !mine.abort.signal.aborted && !life.signal.aborted;
    drawings.set(blockId, mine); port.redraw();
    try {
      const { name, html, css, js } = await port.read<HomeDrawing>({ draw: { ...message(mine), page_data: port.data(), ...(held.html ? { current: { html: held.html, css: held.css, js: held.js } } : {}), ...(problem ? { problem } : {}) } }, AbortSignal.any([life.signal, mine.abort.signal]));
      if (!current()) return;
      port.put(blockId, { kind: "page", html, css, js, asked: request }, name, piece => {
        if (!current()) return false;
        const latest = port.blocks().find(block => block.id === blockId);
        if (latest?.kind !== "piece" || latest.piece_id !== mine.piece) {
          changed(blockId, mine); port.redraw();
          return false;
        }
        mine.piece = piece; mine.saving = true; crashed.delete(blockId);
        return true;
      }, saved => {
        if (!current()) return;
        drawings.delete(blockId);
        if (mine.queue.length && saved && port.here()) {
          void draw(blockId, mine.queue.shift()!, undefined, undefined, mine.queue);
        } else {
          returnDrawing(blockId, mine);
          port.redraw();
        }
      });
    } catch (error) {
      if (!current()) return;
      drawings.set(blockId, { ...mine, state: "failed", reason: port.reason(error), fault: port.fault(error) });
      returnDrawing(blockId, mine);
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
    unsure: (blockId: string) => unsure.get(blockId),
    queued: (blockId?: string) => Boolean((blockId ? drawings.get(blockId) : arranging)?.queue.length),
    cancelAll() {
      stopArranging();
      for (const id of drawings.keys()) stopDrawing(id);
    },
    arrange, draw, take, reconcileDrawings,
    stop(blockId?: string) {
      const writing = blockId && drawings.get(blockId);
      if (writing && writing.saving) {
        if (writing.queue.length) port.returned(writing.queue.splice(0).join("\n"), blockId);
      } else if (blockId) stopDrawing(blockId);
      else stopArranging();
      port.redraw();
    },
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
    drop() { forget(); trouble = null; stopArranging(); port.redraw(); },
    fix(blockId: string) { const reason = crashed.get(blockId)?.reason; const held = port.content(blockId); if (reason && held?.kind === "page") void draw(blockId, held.asked, undefined, reason); },
    broke(blockId: string, asset: string, reason: string) { crashed.set(blockId, { asset, reason }); port.redraw(); },
    /** A drawn block asks to change something. One question at a time, and only just after the person pressed something in that block. */
    async invoke(blockId: string, reference: ActionReference, input: unknown, signal: AbortSignal, pressed: boolean): Promise<unknown> {
      if (cards.has(blockId)) throw coded("actions.conflict", "Another request is waiting for the person");
      // The block can take the focus by itself after a press on the page, so it also has to have been pressed inside.
      if (!pressed || !await pressedIn(blockId, AbortSignal.any([life.signal, signal]))) throw coded("actions.forbidden", "An action is asked for only when the person presses something");
      const until = AbortSignal.any([life.signal, signal]), card = await port.read<HomeActionCard>({ prepare: { reference, input } }, until);
      if (cards.has(blockId)) throw coded("actions.conflict", "Another request is waiting for the person");
      return new Promise((resolve, reject) => {
        // What the person has set going is not taken back by the block closing: the card stays, and says how it ended when the page is there again.
        const gone = () => { const error = coded("actions.cancelled", "The block was closed"); if (asked.running) reject(error); else asked.settle({ error }); };
        const asked: AskedCard = { card, running: false, settle(result) {
          until.removeEventListener("abort", gone);
          if (cards.get(blockId) === asked) cards.delete(blockId);
          port.redraw(); if ("output" in result) resolve(result.output); else reject(result.error);
        } };
        cards.set(blockId, asked);
        until.addEventListener("abort", gone, { once: true }); port.redraw(); port.asks(blockId);
      });
    },
    async decide(blockId: string, run: boolean) {
      const asked = cards.get(blockId);
      if (!asked || asked.running) return;
      if (!run) return asked.settle({ error: coded("actions.cancelled", "The person declined") });
      asked.running = true; delete asked.failed; unsure.delete(blockId); port.redraw();
      try { asked.settle({ output: (await port.read<{ output: unknown }>({ run: { reference: asked.card.reference, input: asked.card.input } }, life.signal, true)).output }); }
      catch (error) {
        if (cards.get(blockId) !== asked) return;
        if (stepOf(error) === "check_result") { unsure.set(blockId, port.reason(error)); return asked.settle({ error }); }
        asked.running = false; asked.failed = port.reason(error); port.redraw();
      }
    },
    dispose() { forget(); life.abort(); },
  };
}
