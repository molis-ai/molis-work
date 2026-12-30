import type { Relation } from "@molis-ai/molis-work-contracts/services/relations";
import { renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type MatterCardView, renderMatterCard, renderSceneChoice } from "../../matters-parts.js";
import { dayWithin } from "../../matters-words.js";
import { type createRelationReader, linkWords, markOf, wantsOf as wants } from "./relations.js";

/** Where a card stands: in what the circle opens, or under the reply that told of it. */
export type CardPlace = "circle" | "reply";
export interface LinkCardPorts {
  readonly relations: ReturnType<typeof createRelationReader>;
  /** The one the page would draw for the person to settle. */
  next(): Relation | undefined;
  /** The person's answer, taken or refused; a refusal has been said by then. */
  order(relation: Relation, first: string): Promise<boolean>;
  pass(relation: Relation): Promise<boolean>;
  /** The conversation goes on, in these words. */
  goOn(work: string, words: string): Promise<boolean>;
  undo(relation_id: string): Promise<boolean>;
  open(subject: { readonly kind: string; readonly id: string }): void;
  /** Both come to the front of the page of matters. */
  page(relation_id: string): void;
}

/** By the names that came with it: a card is there before the page has read its matters. */
const nameIn = ({ a, b }: Relation) => (id: string): string => (a.item_id === id ? a : b).title;
/** The two matters of a relation, drawn small: the same relation, the same answers and the same words as on the page of matters (122-3 ⑥). */
export function createLinkCards(ports: LinkCardPorts) {
  interface Card { readonly slot: HTMLElement; readonly id: string; readonly place: CardPlace; seen?: Relation; passed: boolean; went: boolean; busy: boolean; drawn: string }
  const cards = new Set<Card>();

  const source = (relation: Relation, id: string, place: CardPlace): { mark: string; source: string } => {
    const part = relation.read?.parts.find(one => one.item_id === id);
    if (part) return { mark: part.mark, source: t.text("workbench.matters.read-in", { thing: part.subject.title }) };
    const used = relation.habit?.things.find(thing => thing.item_id === id);
    if (used) return { mark: used.subject.title, source: used.times.slice(-1).map(at => at === null ? "" : t.text("workbench.matters.card-opened", { when: dayWithin(at, new Date(), true) })).join("") };
    const one = relation.evidence.find(({ item_id }) => item_id === id);
    return { mark: one ? markOf(one) : "", source: one?.did === "wants" && place === "reply" ? t.text("workbench.matters.card-this-talk") : one?.by ? t.text("workbench.matters.card-talk", { talk: one.by.title }) : one?.who === "person" ? t.text("workbench.matters.card-you") : "" };
  };
  function view(card: Card, relation: Relation): MatterCardView {
    const { kind, state, reason } = relation, about = wants(relation), first = about && relation.a.item_id === about.item_id ? relation.b : relation.a, then = first === relation.a ? relation.b : relation.a, nameOf = nameIn(relation);
    const pair = [first, then].map(({ item_id }) => ({ name: nameOf(item_id), ...source(relation, item_id, card.place) })), order = kind === "order" || state === "linked";
    const undo = { label: t.text("workbench.mainline.undo"), do: "undo" };
    if (state === "linked") return { pair, order, settled: { words: t.text(about ? "workbench.matters.card-ordered-talk" : "workbench.matters.card-ordered", { first: nameOf(relation.a.item_id), then: nameOf(relation.b.item_id) }), undo } };
    if (card.passed) return { pair, order, settled: about ? { words: t.text("workbench.matters.card-goes-on") } : { words: kind === "together" ? t.text("workbench.matters.across-dismissed") : kind === "affected" ? relation.read ? t.text("workbench.matters.card-checked") : t.text("workbench.matters.link-checked") : t.text("workbench.matters.link-none"), undo } };
    const pass = renderSceneChoice("pass", t.text(kind === "together" ? "workbench.matters.across-dismiss" : kind === "affected" ? "workbench.matters.link-mark-checked" : about ? "workbench.matters.card-go-on" : "workbench.matters.link-no-order"));
    if (card.place === "circle") return { pair, order, actions: renderSceneChoice("page", t.text("workbench.matters.card-page")) + pass };
    const things = kind !== "affected" ? [] : relation.read ? relation.read.parts.map(({ subject }) => subject) : reason.subject ? [reason.subject] : [];
    return { pair, order, actions: things.map(({ title }, at) => renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.matters.link-open", { thing: title }), attrs: { "data-mt-scene": `open:${at}` } })).join("")
      + (kind === "affected" ? "" : renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.link-first", { name: nameOf(first.item_id) }), attrs: { "data-mt-scene": "first" } })) + pass };
  }
  function draw(card: Card): void {
    const now = ports.relations.of(card.id), { found, failed } = ports.relations.read(), free = ports.relations.free(card.id), over = (words: string, acts = "") => `<p class="mt-card-over">${words}${acts}</p>`;
    if (now) { card.seen = now; card.passed = false; }
    // What could not be looked up is not over: the records are off, or whose things they are does not answer.
    const unread = found?.missing.find(({ code }) => code === "unread" || code === "off")?.code;
    // Answered here it still says how; answered elsewhere, or no longer so, that is all there is to say.
    const html = card.seen && (now || card.passed) ? renderMatterCard(view(card, card.seen)) : card.went ? over(t.text("workbench.matters.card-goes-on"))
      : failed && !found ? over(t.text("workbench.matters.rel-failed")) : unread ? over(t.text(unread === "off" ? "workbench.matters.rel-off" : "workbench.matters.rel-unread"))
      : free ? over(t.text("workbench.matters.card-free"), renderSceneChoice("free", t.text("workbench.matters.card-free-go"))) : found ? over(t.text("workbench.matters.card-over")) : "";
    if (html === card.drawn) return;
    const held = card.slot.contains(document.activeElement);
    card.drawn = html; card.slot.innerHTML = html;
    if (held) card.slot.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }
  async function act(card: Card, what: string): Promise<void> {
    const relation = card.seen, free = what === "free" ? ports.relations.free(card.id) : undefined;
    if (free && !card.busy) {
      card.busy = true; card.slot.setAttribute("aria-busy", "true");
      try { card.went = await ports.goOn(free, t.text("workbench.matters.card-free-words")); } finally { card.busy = false; card.slot.removeAttribute("aria-busy"); draw(card); }
      return;
    }
    if (!relation || card.busy) return;
    const about = wants(relation), first = about && relation.a.item_id === about.item_id ? relation.b.item_id : relation.a.item_id;
    if (what === "page") { ports.page(card.id); return; }
    if (what.startsWith("open:")) { const subject = relation.read?.parts[Number(what.slice(5))]?.subject ?? relation.reason.subject; if (subject) ports.open(subject); return; }
    card.busy = true; card.slot.setAttribute("aria-busy", "true");
    try {
      if (what === "first") await ports.order(relation, first);
      else if (what === "undo") { if (await ports.undo(card.id)) card.passed = false; }
      else if (what === "pass") {
        // Before the answer is back it is off the list already: it stays in its place meanwhile.
        card.passed = true;
        if (!await ports.pass(relation)) card.passed = false;
      }
    } finally { card.busy = false; card.slot.removeAttribute("aria-busy"); draw(card); }
  }
  return {
    mount(slot: HTMLElement, id: string, place: CardPlace) {
      const card: Card = { slot, id, place, passed: false, went: false, busy: false, drawn: "" }, press = (event: Event) => { const what = (event.target as Element).closest<HTMLElement>("[data-mt-scene]")?.dataset.mtScene; if (what) void act(card, what); };
      slot.classList.add("mt-card-slot"); slot.addEventListener("click", press); cards.add(card); draw(card);
      return { update: () => { if (!card.busy) draw(card); }, destroy: () => { cards.delete(card); slot.removeEventListener("click", press); } };
    },
    /** What is known of the relations changed. */
    changed(): void { for (const card of cards) if (!card.busy) draw(card); },
    any: () => cards.size > 0,
    ids: (): string[] => [...new Set([...cards].map(({ id }) => id))],
    /** The one the page would draw for the person to settle; one just put away under the circle stays there, to be taken back, for as long as that is open. */
    next: (): { id: string; title: string; from: string } | undefined => {
      const one = [...cards].find(({ place, passed }) => place === "circle" && passed)?.seen ?? ports.next();
      return one && { id: one.relation_id, ...linkWords(one, nameIn(one)) };
    },
  };
}
