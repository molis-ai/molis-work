import type { HomeCardItem, HomePieceContent, SurfaceBlockRequest } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeActionCard, HomeFiguresAnswer } from "@molis-ai/molis-work-design-system";
import { codeOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as e, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withAnswerWords, type PositionHost, type PositionObjects } from "../project-position.js";
import type { WorkCardPort, WorkCardThing, WorkCardView } from "./work-card.js";

/** Reads figure blocks and consumes their one-shot plugin `surface_text` grants once, stripping the grants from the returned answer. */
export async function readFigureBlocks(
  read: (body: { figures: readonly { id: string; block: SurfaceBlockRequest }[] }, signal: AbortSignal) => Promise<HomeFiguresAnswer>,
  keepWords: PositionHost["words"],
  asked: readonly { id: string; block: SurfaceBlockRequest }[],
  signal: AbortSignal,
): Promise<HomeFiguresAnswer> {
  const { surface_text: _consumed, ...rest } = await withAnswerWords(await read({ figures: asked }, signal), keepWords, signal);
  return rest;
}

// A card the person kept from a conversation, on their home. What it can do is asked again each time it is pressed: what would run is shown,
// and runs on the person's own press. One that may have been done (`unsure`) says so on the card until it is known to be done. What was set
// going goes on when the page is left: how it ended is kept here by block, and written on the card when the page is there again.

type Card = Extract<HomePieceContent, { kind: "card" }>;
type Pressed = { state: "reading" | "failed" | "asked" | "running" | "unsure"; card?: HomeActionCard; reason?: string };
export interface KeptCardPort {
  mount(root: HTMLElement, port: WorkCardPort): WorkCardView | undefined;
  /** The card's objects through its own guarded list; `changed` when they may no longer stand as they were read. */
  objects(root: HTMLElement, pieceId: () => string, changed: () => void): PositionObjects | undefined;
  /** `changes` when the Host may have done something although no answer came. */
  read<Output>(body: unknown, signal: AbortSignal, changes?: boolean): Promise<Output>;
  /** Keeps plugin-owned words returned alongside figure answers for the page's life. */
  keepWords: PositionHost["words"];
  address(path: string): string;
  put(blockId: string, content: HomePieceContent): void;
  reason(error: unknown): string;
  failed(error: unknown): void;
}
type Ended = { done_at: string } | { unsure: true };
interface Mounted { block: string; piece: string; content: Card; pressed: Map<string, Pressed>; objects?: PositionObjects; view: WorkCardView; life: AbortController }

const word = (key: string) => say.text({ owner: "workbench", key });
// Two actions on the same card can have identical inputs, titles and summaries. Follow each row through local edits,
// never guessing which of two identical rows moved if a different device replaced the card.
const identities = new WeakMap<Card, string[]>();
function idsOf(content: Card): string[] {
  const known = identities.get(content);
  if (known) return known;
  const names = content.items.map(item => item.kind === "action" ? JSON.stringify([item.reference.provider_id, item.reference.capability_id, item.title, item.summary, item.input]) : "");
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const ids = names.map(name => name && counts.get(name)! > 1 ? crypto.randomUUID() : name);
  identities.set(content, ids);
  return ids;
}
const withEnd = ({ done_at: _done, unsure: _unsure, ...item }: Extract<HomeCardItem, { kind: "action" }>, end: Ended): HomeCardItem => ({ ...item, ...end });

export function createKeptCards(port: KeptCardPort) {
  const away = new Map<string, Pick<Mounted, "piece" | "pressed" | "content">>();
  const cards = new Map<HTMLElement, Mounted>(), ended = new Map<string, Map<string, Ended>>(), life = new AbortController();
  const drop = (slot: HTMLElement, card: Mounted) => {
    card.life.abort(); card.view.destroy(); card.objects?.destroy(); cards.delete(slot);
    // What was only being looked at is asked again; what is under way, or was tried and refused, is still so.
    for (const [id, { state, reason }] of card.pressed) if (state === "reading" || state === "failed" || state === "unsure" || state === "asked" && !reason) card.pressed.delete(id);
    if (card.pressed.size || ended.has(card.block)) away.set(card.block, { piece: card.piece, pressed: card.pressed, content: card.content });
  };
  /** The card on the page now; one whose page was left is only let go at the next drawing. */
  const standing = (block: string) => [...cards].find(([slot, card]) => slot.isConnected && card.block === block)?.[1];
  /** Kept with the card, so it says so after the page was left, and on the person's other devices. */
  function write(block: string): void {
    const card = standing(block), ends = ended.get(block);
    if (!card || !ends) return;
    ended.delete(block);
    const ids = idsOf(card.content);
    if (!ids.some(id => ends.has(id))) return;
    card.content = { ...card.content, items: card.content.items.map((item, index) => {
      const end = ends.get(ids[index]!);
      return end && item.kind === "action" ? withEnd(item, end) : item;
    }) };
    identities.set(card.content, ids);
    port.put(block, card.content);
  }

  const placeOf = ({ content, piece }: Mounted, id: string) => {
    const place = idsOf(content).indexOf(id);
    return place < 0 ? null : { piece_id: piece, place };
  };
  async function run(card: Mounted, id: string): Promise<void> {
    const { block, pressed } = card, of = placeOf(card, id), held = pressed.get(id);
    if (!of || held?.state !== "asked" || !held.card?.preview) return;
    const end = (how: Ended) => { const ends = ended.get(block) ?? new Map<string, Ended>(); ends.set(id, how); ended.set(block, ends); };
    pressed.set(id, { card: held.card, state: "running" }); card.view.redraw();
    try {
      await port.read({ run: { ...of, preview: held.card.preview } }, life.signal, true);
      if (life.signal.aborted) return;
      pressed.delete(id); end({ done_at: new Date().toISOString() }); standing(block)?.view.close(id);
    } catch (error) {
      if (life.signal.aborted) return;
      const reason = port.reason(error), unsure = stepOf(error) === "check_result";
      pressed.set(id, codeOf(error) === "actions.provider_changed" ? { state: "failed", reason } : { state: unsure ? "unsure" : "asked", ...(unsure ? {} : { card: held.card }), reason });
      if (unsure) end({ unsure: true });
    }
    write(block); standing(block)?.view.redraw();
  }

  function mount(slot: HTMLElement, block: string, piece: string, content: Card): Mounted | undefined {
    const previous = away.get(block);
    const life = new AbortController(), pressed = previous?.pressed ?? new Map<string, Pressed>();
    // A new read creates new objects. The same immutable piece still has the same rows, even identical ones.
    if (previous?.piece === piece && JSON.stringify(previous.content) === JSON.stringify(content)) identities.set(content, idsOf(previous.content));
    const card = { block, piece, content, pressed, life } as Mounted;
    const body = slot.ownerDocument.createElement("div"); slot.replaceChildren(body);
    const save = (items: HomeCardItem[], ids: string[]) => {
      const next = { ...card.content, items };
      identities.set(next, ids);
      port.put(block, next);
    };
    const ask = async (id: string) => {
      const of = placeOf(card, id);
      if (!of) return;
      pressed.set(id, { state: "reading" }); card.view.redraw();
      try {
        const prepared = await port.read<HomeActionCard>({ prepare: of }, life.signal);
        if (!life.signal.aborted) pressed.set(id, { state: "asked", card: prepared });
      }
      catch (error) { if (life.signal.aborted) return; pressed.set(id, { state: "failed", reason: port.reason(error) }); }
      if (!life.signal.aborted) card.view.redraw();
    };
    card.objects = port.objects(slot, () => card.piece, () => card.view?.refresh());
    const view = port.mount(body, {
      row: subject => card.objects?.row(subject) ?? Promise.reject(new Error("The page cannot read objects")),
      look: (subject, trigger) => { void card.objects?.act("peek", subject, trigger).catch(port.failed); },
      figures: (figures, signal) => readFigureBlocks((body, s) => port.read<HomeFiguresAnswer>(body, s), port.keepWords, figures, signal), address: port.address,
      stands({ id }) {
        const at = card.content.items[idsOf(card.content).indexOf(id)], done = at?.kind === "action" ? at.done_at : undefined, now = pressed.get(id);
        // Under way, or refused after the person said yes: it stays in view also where the page was drawn anew meanwhile.
        if (now?.state === "running" || now?.state === "asked" && now.reason) return { shown: true };
        if (at?.kind === "action" && at.unsure) return { shown: false, again: true, note: word("workbench.home.card.unsure") };
        return { shown: false, ...(done ? { again: true, note: say.text({ owner: "workbench", key: "workbench.home.card.done-at", args: [{ name: "at", kind: "date", at: done, style: "datetime" }] }) } : {}) };
      },
      draw(action, place) {
        const held = pressed.get(action.id), trouble = held?.reason ? `<p class="home-ask__trouble" role="alert">${e(held.reason)}</p>` : "";
        const html = held?.card ? held.card.html + trouble : trouble || `<p class="work-card__quiet" role="status">${e(word("workbench.home.word.reading"))}</p>`;
        if (place.dataset.state !== (held?.state ?? "") || !place.childElementCount) { place.innerHTML = html; place.dataset.state = held?.state ?? ""; }
        place.dataset.action = action.id; place.inert = held?.state === "running"; place.setAttribute("aria-busy", String(held?.state === "running" || held?.state === "reading"));
        if (!held) queueMicrotask(() => { if (!pressed.has(action.id)) void ask(action.id); });
      },
      closed({ id }) { const state = pressed.get(id)?.state; if (state === "failed" || state === "unsure") pressed.delete(id); },
      async arrange(order) {
        const items = order.map(({ place, off }): HomeCardItem => { const { off: _off, ...item } = card.content.items[place]!; return { ...item, ...(off ? { off: true as const } : {}) }; });
        const ids = idsOf(card.content);
        save(items, order.map(({ place }) => ids[place]!));
      },
      failed: port.failed,
    });
    if (!view) { card.objects?.destroy(); return undefined; }
    away.delete(block);
    card.view = view;
    // Only the person's own press runs what is shown, and closing it asks for nothing.
    body.addEventListener("click", event => {
      const press = event.target instanceof Element ? event.target.closest<HTMLElement>(".work-card__do [data-ix-action]") : null, id = press?.closest<HTMLElement>(".work-card__do")?.dataset.action;
      if (!press || !id || !event.isTrusted) return;
      if (press.dataset.ixAction === "run") void run(card, id);
      else { pressed.delete(id); card.view.close(id); card.view.redraw(); }
    }, { signal: life.signal });
    return card;
  }

  return {
    /** Follows what is on the page: a card keeps its place in it, and what is open there, while its order changes. */
    sync(root: HTMLElement, contentOf: (pieceId: string) => HomePieceContent | undefined) {
      for (const [slot, card] of cards) if (!slot.isConnected) drop(slot, card);
      for (const slot of root.querySelectorAll<HTMLElement>("[data-home-card-slot]")) {
        const piece = slot.closest<HTMLElement>("[data-home-card-piece]")?.dataset.homeCardPiece ?? "", content = contentOf(piece);
        if (content?.kind !== "card") continue;
        let card = cards.get(slot);
        if (!card) { card = mount(slot, slot.dataset.homeCardSlot!, piece, content); if (!card) continue; cards.set(slot, card); }
        if (card.piece !== piece || (card.content !== content && JSON.stringify(card.content) !== JSON.stringify(content))) {
          card.piece = piece; card.content = content; card.objects?.invalidate();
        }
        const ids = idsOf(card.content);
        card.view.update({ things: card.content.items.map((item, index): WorkCardThing => item.kind === "action"
          ? { kind: "action", id: ids[index]!, title: item.title, summary: item.summary, off: item.off } : item) });
        // The page is being drawn: what ended meanwhile changes it once it is.
        if (ended.has(card.block)) { const { block } = card; queueMicrotask(() => write(block)); }
      }
    },
    refresh() { for (const card of cards.values()) card.view.refresh(); },
    dispose() { life.abort(); for (const [slot, card] of cards) drop(slot, card); },
  };
}
