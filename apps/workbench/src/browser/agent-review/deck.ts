import type { DeckChoice } from "./decisions.js";
import type { ReviewMemory } from "./memory.js";

/** A card handed back: the version it was answered at, what it said then, and why the Host did not keep the answer. */
export interface ReturnedCard { readonly version: string; readonly label: string; readonly code?: string; readonly reason?: string; readonly changed?: true }
type CardState = DeckChoice | "saving" | "changed" | null;
type Word = () => string;

export const all = <T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string) => [...root.querySelectorAll<T>(selector)];
const one = <T extends HTMLElement = HTMLElement>(root: ParentNode | null | undefined, selector: string) => root?.querySelector<T>(selector) ?? null;
/** Only new words are written: over a plugin's page, words that change restart the time a card has to stand still (S-47), and a list is read again all the while. */
export const write = (node: Element | null | undefined, words: string) => { if (node && node.textContent !== words) node.textContent = words; };
export const focusOn = (target: HTMLElement) => {
  if (!target.matches("button,input,textarea,select,summary,[tabindex]")) target.tabIndex = -1;
  target.focus({ preventScroll: true });
};
export const cardId = (card: HTMLElement) => card.dataset.agentReviewItem!;
export const deckRun = (deck: HTMLElement) => deck.dataset.agentReviewDeck!;
export const deckCards = (deck: HTMLElement) => all(deck, "[data-deck-card]");
export const defaultOption = (card: HTMLElement) => one<HTMLButtonElement>(card, ".agent-review-op.is-default:not([disabled])");
export const noteOf = (card: HTMLElement) => one<HTMLTextAreaElement>(card, "[data-deck-other]")?.value ?? "";
/** The version an answer is given to: of a card for several things, all of theirs, so that one that joined them is asked about anew. */
export const versionOf = (card: HTMLElement) => card.dataset.deckTogether ?? card.dataset.agentReviewVersion!;
/** The things a card asks about: its own, then the later steps it lists, each by its step (`later_of`: the review they are answered with). */
export const membersOf = (card: HTMLElement): { review_id: string; version: string; later_of?: string }[] => card.dataset.deckTogether
  ? (JSON.parse(card.dataset.deckTogether) as [string, string][]).map(([review_id, version], index) => ({ review_id, version, ...(index ? { later_of: cardId(card) } : {}) })) : [{ review_id: cardId(card), version: card.dataset.agentReviewVersion! }];
const lets = (choice: DeckChoice | null) => choice === "approve" || choice === "always" || choice === "sends" || choice === "files" || choice === "no-more";
export const labelOf = (card: HTMLElement) => one(card, ".agent-review-card__q")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
/** The keyboard was in the deck (or nowhere, after the answered card went away): the next thing to answer takes it. */
export const keyboardIn = (deck: HTMLElement) => !document.activeElement || document.activeElement === document.body || deck.contains(document.activeElement);

const STATE_WORD: Record<DeckChoice, Word> = {
  approve: () => t.text("workbench.agent-review.deck-state-approve"), always: () => t.text("workbench.agent-review.deck-state-always"), sends: () => t.text("workbench.agent-review.deck-state-sends"),
  files: () => t.text("workbench.agent-review.deck-state-files"), "no-more": () => t.text("workbench.agent-review.step-no-more"), skip: () => t.text("workbench.agent-review.deck-state-skip"),
  note: () => t.text("workbench.agent-review.deck-state-note"), fix: () => t.text("workbench.agent-review.checks-fix-first"),
  later: () => t.text("workbench.agent-review.deck-state-later"),
};
export const choiceWord = (choice: DeckChoice) => STATE_WORD[choice]();
const RING: Record<DeckChoice, string> = { approve: "done", always: "done", sends: "done", files: "done", "no-more": "done", skip: "cancelled", note: "cancelled", fix: "cancelled", later: "paused" };

/**
 * 105-1b scheme D: a round's cards, one at a time. agent-review-surface.ts draws every card and this lays the person's state back on: each
 * card's answer by review and version (`memory`), and per round the page, the fold, the open details, what came back from a submission and
 * its last outcome. A refresh that redraws the deck loses none of them.
 */
export function reviewDecks(memory: ReviewMemory, busy: ReadonlySet<string>) {
  const pages = new Map<string, string>(), folded = new Set<string>(), open = new Set<string>(), submitting = new Map<string, number>();
  const returned = new Map<string, ReturnedCard>(), status = new Map<string, { text: string; alert: boolean; error?: unknown }>();
  const saidErrors = new WeakMap<Element, unknown>();
  /** What was last read out for each round: a redraw writes the same words into a new line and says nothing. */
  const readOut = new Map<string, string>();
  /** The exclusions belong to this card, including the versions of all its members. */
  const draft = (card: HTMLElement, saved = memory.choice(cardId(card))) =>
    saved?.version === versionOf(card) && Array.isArray(saved.leftOut) ? saved : null;
  const excluded = (card: HTMLElement) => new Set(draft(card)?.leftOut);

  const chosen = (card: HTMLElement): DeckChoice | null => {
    const saved = draft(card);
    if (!saved) return null;
    // A restored draft and answer must still agree before the summary can submit them.
    return saved.choice === "later" || (saved.choice === "note") === Boolean(noteOf(card).trim()) ? saved.choice : null;
  };
  /** The summary and the submission both count an unticked item in a yes as skipped. */
  const answersOf = (card: HTMLElement, choice = chosen(card)) => {
    const leftOut = excluded(card);
    return membersOf(card).map(member => ({ ...member, choice: lets(choice) && leftOut.has(member.review_id) ? "skip" as const : choice }));
  };
  const stateOf = (card: HTMLElement): CardState => busy.has(cardId(card)) ? "saving" : chosen(card) ?? (returned.has(cardId(card)) ? "changed" : null);
  const stateWord = (card: HTMLElement) => {
    const state = stateOf(card);
    return state === "saving" ? t.text("workbench.agent-review.deck-state-saving") : state === "changed" ? t.text("workbench.agent-review.deck-state-changed")
      : state ? choiceWord(state) : t.text("workbench.agent-review.deck-state-none");
  };
  const setRing = (deck: HTMLElement, holder: HTMLElement | null, card: HTMLElement) => {
    const state = stateOf(card), name = state === "saving" ? "saving" : state === "changed" ? "approval" : state ? RING[state] : "idle";
    if (!holder || one(holder, ":scope > [data-mw-state]")?.dataset.mwState === name) return;
    const ring = one<HTMLTemplateElement>(deck, "template[data-deck-rings]")?.content.querySelector(`[data-mw-state="${name}"]`);
    if (ring) holder.replaceChildren(ring.cloneNode(true));
  };
  /** The card on screen: the page asked for, else the first card nobody has answered, else the first. */
  const pageOf = (deck: HTMLElement): string => {
    const cards = deckCards(deck), page = pages.get(deckRun(deck));
    if (page && (page === "summary" ? cards.length > 1 && cards.every(chosen) : cards.some(card => cardId(card) === page))) return page;
    const next = cardId(cards.find(card => !chosen(card)) ?? cards[0]!);
    pages.set(deckRun(deck), next);
    return next;
  };

  const drawHead = (deck: HTMLElement, cards: HTMLElement[]) => {
    const run = deckRun(deck), shut = folded.has(run), answered = cards.filter(chosen).length;
    const count = one(deck, "[data-deck-chosen]");
    if (count) { count.hidden = !answered; write(count, t.text("workbench.agent-review.deck-chosen", { n: answered })); }
    const fold = one(deck, "[data-deck-fold]");
    if (fold) {
      const label = shut ? t.text("workbench.agent-review.deck-expand") : t.text("workbench.agent-review.deck-collapse");
      fold.setAttribute("aria-expanded", String(!shut)); fold.setAttribute("aria-label", label); fold.title = label;
      write(one(fold, ".mw-sr-only"), label);
    }
    const body = one(deck, "[data-deck-body]");
    if (body) body.hidden = shut;
  };
  /** The last submission's outcome, or that one is still to be asked about. */
  const drawStatus = (deck: HTMLElement, unknown: boolean) => {
    const line = one(deck, "[data-deck-status]"), said = status.get(deckRun(deck)) ?? (unknown ? { text: t.text("common.error.outcome-unknown"), alert: true, error: undefined } : null);
    if (!line) return;
    line.hidden = !said; line.toggleAttribute("data-follow-head", Boolean(said?.alert));
    if (!said?.error) { saidErrors.delete(line); write(line, said?.text ?? ""); }
    else if (saidErrors.get(line) !== said.error) { molisWorkRequest.show(line, said.error); saidErrors.set(line, said.error); }
    const run = deckRun(deck), words = said ? line.textContent ?? "" : "";
    if (words && readOut.get(run) !== words) window.molisAnnounce?.(words, { urgent: said!.alert });
    if (words) readOut.set(run, words); else readOut.delete(run);
  };
  const drawCard = (card: HTMLElement, page: string, locked: boolean) => {
    const id = cardId(card), choice = chosen(card), blocked = locked || busy.has(id), note = noteOf(card).trim();
    card.hidden = page !== id; card.setAttribute("aria-busy", String(busy.has(id)));
    for (const button of all<HTMLButtonElement>(card, ".agent-review-op")) {
      button.setAttribute("aria-pressed", String(choice === button.dataset.deckChoice));
      button.classList.toggle("is-default", !choice && button.dataset.deckChoice === card.dataset.deckDefault);
      button.disabled = blocked || Boolean(note);
    }
    const other = one<HTMLTextAreaElement>(card, "[data-deck-other]"), send = one<HTMLButtonElement>(card, "[data-deck-choice=note]");
    if (other) { other.disabled = blocked; other.closest(".agent-review-other")?.classList.toggle("is-on", choice === "note"); }
    if (send) send.disabled = blocked || !note;
    const folder = one<HTMLSelectElement>(card, "[data-deck-folder]"), picked = folder && memory.folder(id);
    if (folder) { folder.disabled = blocked; if (picked && [...folder.options].some(item => item.value === picked)) folder.value = picked; }
    const now = one(card, "[data-deck-current]");
    if (now) {
      now.hidden = !choice && !busy.has(id);
      write(now, busy.has(id) ? t.text("workbench.agent-review.deck-state-saving") : choice ? t.text("workbench.agent-review.deck-current", { choice: choiceWord(choice) }) : "");
    }
    const leftOut = excluded(card);
    const ticks = all<HTMLInputElement>(card, "[data-deck-member]"), out = ticks.filter(tick => leftOut.has(tick.dataset.deckMember!)).length;
    for (const tick of ticks) { tick.checked = !leftOut.has(tick.dataset.deckMember!); tick.disabled = blocked; }
    const count = one(card, "[data-deck-group-count]");
    if (count) { count.hidden = !out; write(count, out ? t.text("workbench.agent-review.group-out", { n: out }) : ""); }
    // With nothing left ticked there is nothing to say yes to.
    if (ticks.length && out === ticks.length) for (const button of all<HTMLButtonElement>(card, ".agent-review-op")) if (lets(button.dataset.deckChoice as DeckChoice)) button.disabled = true;
    drawReturned(card);
    const more = one(card, "[data-deck-more]"), region = one(card, "[data-deck-more-body]");
    if (more) { more.setAttribute("aria-expanded", String(open.has(id))); if (region) region.hidden = !open.has(id); }
  };
  const drawReturned = (card: HTMLElement) => {
    const back = returned.get(cardId(card)), place = one(card, "[data-deck-returned]");
    if (!place) return;
    place.hidden = !back;
    if (!back) return;
    const changed = back.changed || back.code === "agent.review_version_changed" || !membersOf(card).some(({ version }) => version === back.version), label = labelOf(card);
    write(one(place, "[data-deck-returned-text]"), changed ? t.text("workbench.agent-review.deck-returned-changed")
      : t.text("workbench.agent-review.deck-returned-other", { reason: back.reason ?? "" }));
    const diff = one(place, "[data-deck-returned-diff]");
    if (diff) diff.hidden = !changed || !back.label || back.label === label;
    write(one(place, "[data-deck-was]"), back.label); write(one(place, "[data-deck-now]"), label);
  };
  const drawPager = (deck: HTMLElement, cards: HTMLElement[], page: string, locked: boolean) => {
    const at = cards.findIndex(card => cardId(card) === page), marks = all<HTMLButtonElement>(deck, ".agent-review-pager__mark");
    write(one(deck, "[data-deck-n]"), t.text("workbench.agent-review.deck-page", { i: at + 1, n: cards.length }));
    const prev = one<HTMLButtonElement>(deck, "[data-deck-page=prev]"), next = one<HTMLButtonElement>(deck, "[data-deck-page=next]");
    if (prev) prev.disabled = locked || at <= 0;
    if (next) next.disabled = locked || at === cards.length - 1 && !cards.every(chosen);
    cards.forEach((card, index) => {
      const mark = marks.find(item => item.dataset.deckGoto === cardId(card));
      if (!mark) return;
      const label = t.text("workbench.agent-review.deck-pip", { i: index + 1, state: stateWord(card) });
      setRing(deck, mark, card); mark.setAttribute("aria-label", label); mark.title = label; mark.disabled = locked;
      if (cardId(card) === page) mark.setAttribute("aria-current", "step"); else mark.removeAttribute("aria-current");
    });
  };
  const drawSummary = (deck: HTMLElement, summary: HTMLElement, cards: HTMLElement[], unknown: boolean, locked: boolean) => {
    const rows = all<HTMLButtonElement>(summary, ".agent-review-sum__row");
    let approve = 0, skip = 0, later = 0, deletes = false;
    for (const card of cards) {
      const choice = chosen(card), row = rows.find(item => item.dataset.deckGoto === cardId(card));
      if (!row) continue;
      const word = one(row, "[data-deck-sum-choice]"), danger = choice === "approve" && card.hasAttribute("data-deck-deletes");
      setRing(deck, one(row, "[data-deck-sum-ring]"), card); write(word, stateWord(card));
      if (word) { if (danger) word.dataset.tone = "danger"; else delete word.dataset.tone; }
      const note = one(row, "[data-deck-sum-note]"), said = choice === "note" ? noteOf(card).trim() : "";
      if (note) { note.hidden = !said; write(note, said ? t.text("workbench.agent-review.deck-quote", { text: said }) : ""); }
      row.disabled = locked;
      if (choice) for (const item of answersOf(card, choice)) {
        if (item.choice === "later") later++; else if (lets(item.choice)) approve++; else skip++;
      }
      deletes ||= danger;
    }
    const count = approve + skip, line = one(summary, "[data-deck-line]");
    if (line) {
      const words = locked ? t.text("workbench.agent-review.deck-saving", { n: submitting.get(deckRun(deck))! })
        : !count ? t.text("workbench.agent-review.deck-sum-none")
        : [approve ? t.text("workbench.agent-review.deck-sum-approve", { n: approve }) : "", skip ? t.text("workbench.agent-review.deck-sum-skip", { n: skip }) : "",
          later ? t.text("workbench.agent-review.deck-sum-later", { n: later }) : ""].filter(Boolean).join(" · ");
      const warning = !locked && count && deletes ? " · " + t.text("workbench.agent-review.deck-sum-delete") : "";
      if (line.textContent !== words + warning) {
        line.textContent = words;
        if (warning) { const mark = document.createElement("span"); mark.dataset.tone = "danger"; mark.textContent = warning; line.append(mark); }
      }
    }
    const submit = one<HTMLButtonElement>(summary, "[data-deck-submit]"), back = one<HTMLButtonElement>(summary, "[data-deck-page=back]");
    if (submit) {
      if (!submit.hasAttribute("aria-busy")) submit.disabled = locked || !count;
      write(one(submit, "[data-slot=button-label]"), unknown ? t.text("workbench.agent-review.deck-check-submission") : t.text("workbench.agent-review.deck-submit", { n: count }));
      write(one(submit, ".mw-btn__key"), (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl") + "↵");
    }
    if (back) back.disabled = locked;
  };
  const hydrate = (deck: HTMLElement) => {
    const cards = deckCards(deck), locked = submitting.has(deckRun(deck));
    // An answer given to another version of the card is not carried over: the card says it changed and asks again.
    for (const card of cards) {
      const id = cardId(card), saved = memory.choice(id);
      if (!saved || draft(card, saved)) continue;
      memory.clearChoice(id);
      if (!returned.has(id)) returned.set(id, { version: saved.version, label: "", changed: true });
    }
    const page = pageOf(deck), sheet = one(deck, "[data-deck-sheet]"), summary = one(deck, "[data-deck-summary]");
    const unknown = cards.some(card => { const choice = chosen(card); return choice && choice !== "later" && membersOf(card).some(memory.submission); });
    deck.setAttribute("aria-busy", String(locked));
    drawHead(deck, cards); drawStatus(deck, unknown);
    if (sheet) sheet.hidden = page === "summary";
    if (summary) summary.hidden = page !== "summary";
    for (const card of cards) drawCard(card, page, locked);
    const shown = cards.find(card => cardId(card) === page), later = one<HTMLButtonElement>(sheet, "[data-deck-choice=later]");
    if (later) { later.setAttribute("aria-pressed", String(shown !== undefined && chosen(shown) === "later")); later.disabled = locked || !shown || busy.has(page); }
    if (cards.length > 1 && sheet) drawPager(deck, cards, page, locked);
    if (summary) drawSummary(deck, summary, cards, unknown, locked);
  };

  /** A page turn: the card or the summary comes in once from the side it came from (never on a redraw). */
  const showPage = (deck: HTMLElement, page: string, step: number, focus: ((shown: HTMLElement) => HTMLElement) | null) => {
    pages.set(deckRun(deck), page); hydrate(deck);
    const shown = page === "summary" ? one(deck, "[data-deck-summary]") : deckCards(deck).find(card => cardId(card) === page);
    if (!shown) return;
    if (step) {
      const turning = step > 0 ? "is-turning-next" : "is-turning-back";
      shown.classList.remove("is-turning-next", "is-turning-back"); void shown.offsetWidth; shown.classList.add(turning);
      shown.addEventListener("animationend", () => shown.classList.remove(turning), { once: true });
    }
    if (focus) focusOn(focus(shown));
  };
  const indexOf = (deck: HTMLElement, page: string) => { const cards = deckCards(deck); return page === "summary" ? cards.length : cards.findIndex(card => cardId(card) === page); };
  const submitOf = (summary: HTMLElement) => one(summary, "[data-deck-submit]:not([disabled])") ?? summary;
  return {
    chosen, pageOf, hydrate, submitting, returned, status,
    /** What is answered for each thing on a card: what the person took out of a yes is skipped. */
    answersOf,
    /** Taking the last one out again of a card that was let through leaves it unanswered. */
    tick(deck: HTMLElement, card: HTMLElement, id: string, on: boolean) {
      const choice = chosen(card), leftOut = excluded(card);
      if (on) leftOut.delete(id); else leftOut.add(id);
      memory.saveChoice(cardId(card), versionOf(card), lets(choice) && leftOut.size === membersOf(card).length ? null : choice, [...leftOut]);
      hydrate(deck);
    },
    folded: (deck: HTMLElement) => folded.has(deckRun(deck)),
    /** The page to show next: a card handed back, or `null` for the first one still to answer. */
    setPage(run: string, page: string | null) { if (page) pages.set(run, page); else pages.delete(run); },
    /** After an answer: the next card nobody has answered, after this one and then from the top; with none left, the summary. */
    advance(deck: HTMLElement, card: HTMLElement) {
      const cards = deckCards(deck), at = cards.indexOf(card), next = [...cards.slice(at + 1), ...cards.slice(0, at + 1)].find(other => !chosen(other));
      const page = next ? cardId(next) : "summary", step = indexOf(deck, page) - indexOf(deck, pageOf(deck));
      showPage(deck, page, step, keyboardIn(deck) ? shown => page === "summary" ? submitOf(shown) : defaultOption(shown) ?? shown : null);
    },
    turn(deck: HTMLElement, delta: 1 | -1) {
      const cards = deckCards(deck), to = indexOf(deck, pageOf(deck)) + delta;
      if (cards.length < 2 || to < 0 || to > cards.length || to === cards.length && !cards.every(chosen)) return;
      const page = to === cards.length ? "summary" : cardId(cards[to]!);
      showPage(deck, page, delta, shown => page === "summary" ? submitOf(shown) : shown);
    },
    goto(deck: HTMLElement, id: string) {
      const to = indexOf(deck, id);
      if (to < 0) return;
      showPage(deck, id, to - indexOf(deck, pageOf(deck)), shown => {
        const choice = chosen(shown);
        return choice && one(shown, `.agent-review-op[data-deck-choice="${choice}"]:not([disabled])`) || shown;
      });
    },
    toggleFold(deck: HTMLElement) {
      const run = deckRun(deck);
      if (!folded.delete(run)) folded.add(run);
      hydrate(deck); one(deck, "[data-deck-fold]")?.focus({ preventScroll: true });
    },
    toggleMore(deck: HTMLElement, id: string) { if (!open.delete(id)) open.add(id); hydrate(deck); },
  };
}
export type ReviewDecks = ReturnType<typeof reviewDecks>;
