import type { HomeCardItem, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeActionCard, HomeFiguresAnswer } from "@molis-ai/molis-work-design-system";
import { escapeHtml as e, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PositionObjects } from "../project-position.js";
import type { WorkCardPort, WorkCardThing, WorkCardView } from "./work-card.js";

// A card the person kept from a conversation, on their home. What it can do is asked again each time it is pressed: what would run is shown,
// and runs on the person's own press.

type Card = Extract<HomePieceContent, { kind: "card" }>;
type Pressed = { state: "reading" | "failed" | "asked" | "running" | "done"; card?: HomeActionCard; reason?: string };
export interface KeptCardPort {
  mount(root: HTMLElement, port: WorkCardPort): WorkCardView | undefined;
  /** The card's objects through its own guarded list; `changed` when they may no longer stand as they were read. */
  objects(root: HTMLElement, pieceId: () => string, changed: () => void): PositionObjects | undefined;
  read<Output>(body: unknown, signal: AbortSignal): Promise<Output>;
  address(path: string): string;
  put(blockId: string, content: HomePieceContent): void;
  reason(error: unknown): string;
  failed(error: unknown): void;
}
interface Mounted { piece: string; content: Card; pressed: Map<string, Pressed>; objects?: PositionObjects; view: WorkCardView; life: AbortController }

const word = (key: string) => say.text({ owner: "workbench", key });
const actionId = (item: Extract<HomeCardItem, { kind: "action" }>) => JSON.stringify([item.reference.provider_id, item.reference.capability_id, item.title, item.input]);
const thingOf = (item: HomeCardItem): WorkCardThing => item.kind === "action"
  ? { kind: "action", id: actionId(item), title: item.title, summary: item.summary, off: item.off } : item;

export function createKeptCards(port: KeptCardPort) {
  const cards = new Map<HTMLElement, Mounted>();
  const drop = (slot: HTMLElement, card: Mounted) => { card.life.abort(); card.view.destroy(); card.objects?.destroy(); cards.delete(slot); };

  function mount(slot: HTMLElement, block: string, piece: string, content: Card): Mounted | undefined {
    const life = new AbortController(), pressed = new Map<string, Pressed>();
    const card = { piece, content, pressed, life } as Mounted;
    const body = slot.ownerDocument.createElement("div"); slot.replaceChildren(body);
    const ask = async (id: string, run: boolean) => {
      const place = card.content.items.findIndex(item => item.kind === "action" && actionId(item) === id), held = pressed.get(id), of = { piece_id: card.piece, place };
      if (place < 0) return;
      pressed.set(id, run ? { ...held, state: "running" } : { state: "reading" }); card.view.redraw();
      try {
        if (run) { await port.read({ run: of }, life.signal); pressed.set(id, { state: "done" }); }
        else pressed.set(id, { state: "asked", card: await port.read<HomeActionCard>({ prepare: of }, life.signal) });
      } catch (error) {
        if (life.signal.aborted) return;
        pressed.set(id, run ? { state: "asked", card: held?.card, reason: port.reason(error) } : { state: "failed", reason: port.reason(error) });
      }
      if (!life.signal.aborted) card.view.redraw();
    };
    card.objects = port.objects(slot, () => card.piece, () => card.view?.refresh());
    const view = port.mount(body, {
      row: subject => card.objects?.row(subject) ?? Promise.reject(new Error("The page cannot read objects")),
      look: (subject, trigger) => { void card.objects?.act("peek", subject, trigger).catch(port.failed); },
      figures: (figures, signal) => port.read<HomeFiguresAnswer>({ figures }, signal), address: port.address,
      stands: ({ id }) => pressed.get(id)?.state === "done" ? { shown: false, note: word("workbench.home.card.done") } : { shown: false },
      draw(action, place) {
        const held = pressed.get(action.id), trouble = held?.reason ? `<p class="home-ask__trouble" role="alert">${e(held.reason)}</p>` : "";
        const html = held?.card ? held.card.html + trouble : trouble || `<p class="work-card__quiet" role="status">${e(word("workbench.home.word.reading"))}</p>`;
        if (place.dataset.state !== (held?.state ?? "") || !place.childElementCount) { place.innerHTML = html; place.dataset.state = held?.state ?? ""; }
        place.dataset.action = action.id; place.inert = held?.state === "running"; place.setAttribute("aria-busy", String(held?.state === "running" || held?.state === "reading"));
        if (!held) queueMicrotask(() => { if (!pressed.has(action.id)) void ask(action.id, false); });
      },
      async arrange(order) {
        const items = order.map(({ place, off }): HomeCardItem => { const { off: _off, ...item } = card.content.items[place]!; return { ...item, ...(off ? { off: true as const } : {}) }; });
        port.put(block, { ...card.content, items });
      },
      failed: port.failed,
    });
    if (!view) { card.objects?.destroy(); return undefined; }
    card.view = view;
    // Only the person's own press runs what is shown, and closing it asks for nothing.
    body.addEventListener("click", event => {
      const press = event.target instanceof Element ? event.target.closest<HTMLElement>(".work-card__do [data-ix-action]") : null, id = press?.closest<HTMLElement>(".work-card__do")?.dataset.action;
      if (!press || !id || !event.isTrusted) return;
      if (press.dataset.ixAction === "run") void ask(id, true);
      else { pressed.delete(id); body.querySelector<HTMLElement>(`[data-work-card-act^="see:"][data-work-card-act*="${CSS.escape(id)}"]`)?.click(); }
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
        if (card.piece !== piece) { card.piece = piece; card.content = content; card.objects?.invalidate(); }
        card.view.update({ things: content.items.map(thingOf) });
      }
    },
    refresh() { for (const card of cards.values()) card.view.refresh(); },
    dispose() { for (const [slot, card] of cards) drop(slot, card); },
  };
}
