import { agentReviewDeckDecisions, type DeckChoice, type ReviewDecision } from "./decisions.js";
import { all, cardId, choiceWord, deckCards, deckRun, defaultOption, focusOn, keyboardIn, labelOf, membersOf, noteOf, versionOf, type ReviewDecks } from "./deck.js";
import type { ReviewMemory } from "./memory.js";
import { isAbort, type ReviewRequests, type ReviewResult } from "./requests.js";
import type { AgentReviewHost, ReviewList } from "./entry.js";
import { runBusy } from "../browser-utils.js";

// Why the Host handed a card back: the queue's own words (returnedChoice in horizontal/agent-host/src/reviews.ts), else the general one.
const REASON_WORD: Readonly<Record<string, () => string>> = {
  "common.error.conflict": () => t.text("common.error.conflict"), "common.error.unavailable": () => t.text("common.error.unavailable"),
  "workbench.agent-review.authority-ended": () => t.text("workbench.agent-review.authority-ended"), "workbench.agent-review.cannot-decide": () => t.text("workbench.agent-review.cannot-decide"),
  "workbench.agent-review.change-unavailable": () => t.text("workbench.agent-review.change-unavailable"), "workbench.agent-review.decision-saving": () => t.text("workbench.agent-review.decision-saving"),
  "workbench.agent-review.no-owner": () => t.text("workbench.agent-review.no-owner"), "workbench.agent-review.no-waiter": () => t.text("workbench.agent-review.no-waiter"),
  "workbench.agent-review.owner-unreadable": () => t.text("workbench.agent-review.owner-unreadable"), "workbench.agent-review.review-missing": () => t.text("workbench.agent-review.review-missing"),
  "workbench.agent-review.unreadable": () => t.text("workbench.agent-review.unreadable"),
};
const reasonText = (reason: unknown): string => {
  if (typeof reason === "string" && reason) return reason;
  const { literal, key } = (reason ?? {}) as { literal?: unknown; key?: unknown };
  if (typeof literal === "string") return literal;
  return (typeof key === "string" && Object.hasOwn(REASON_WORD, key) ? REASON_WORD[key]! : REASON_WORD["workbench.agent-review.cannot-decide"]!)();
};

interface Parts { readonly host: AgentReviewHost; readonly memory: ReviewMemory; readonly requests: ReviewRequests; readonly decks: ReviewDecks; readonly busy: Set<string> }

/** The person's hand on a round's deck in one list: choosing, turning, and the one submission. */
export function deckAnswers({ host, memory, requests, decks, busy }: Parts, list: ReviewList) {
  const { container } = list;
  const deckOf = (run: string) => all(container, "[data-agent-review-deck]").find(item => deckRun(item) === run);
  /**
   * One submission of a round's deck: the answered cards only (`agentReviewDeckDecisions`), confirmed where the Host asks, then each card's own
   * result. A saved answer leaves the deck as that operation's result row; a card handed back keeps its place and says why.
   */
  const submit = async (deck: HTMLElement) => {
    const run = deckRun(deck), cards = deckCards(deck);
    if (decks.submitting.has(run)) return;
    const answers = () => cards.flatMap(card => decks.answersOf(card).map(({ review_id, version, later_of, choice }) => {
      return { review_id, version, ...(later_of ? { later_of } : {}), choice, folder: card.querySelector<HTMLSelectElement>("[data-deck-folder]")?.value,
        note: choice === "fix" ? card.querySelector<HTMLElement>("[data-deck-choice=fix]")?.dataset.agentReviewNote ?? "" : noteOf(card) };
    }));
    const picks = answers(), plan = agentReviewDeckDecisions(picks, picks.filter(({ later_of }) => !later_of).length > 1 && !host.decide), sending = [...plan.items, ...plan.singles];
    if (!sending.length) return;
    const cardOf = (id: string) => cards.find(card => membersOf(card).some(({ review_id }) => review_id === id));
    const thing = (card: HTMLElement, id: string) => card.querySelector(`[data-deck-member="${CSS.escape(id)}"]`)?.closest("label")?.textContent?.trim();
    const answered = picks.filter(({ review_id, later_of }) => sending.some(input => input.review_id === (later_of ?? review_id)));
    const lines = answered.map(({ review_id, choice }) => { const card = cardOf(review_id)!, name = thing(card, review_id); return choiceWord(choice!) + " · " + labelOf(card) + (name ? " · " + name : ""); });
    if (!await host.confirm(t.text("workbench.agent-review.deck-confirm", { n: answered.length }) + "\n" + lines.join("\n"))) {
      if (cards.length === 1) memory.saveChoice(cardId(cards[0]!), versionOf(cards[0]!), null);
      if (deck.isConnected) decks.hydrate(deck);
      return;
    }
    const here = list.showing(), hadFocus = container.contains(document.activeElement);
    if (!here.current() || decks.submitting.has(run) || !deck.isConnected || JSON.stringify(picks) !== JSON.stringify(answers())) return;
    decks.submitting.set(run, answered.length); for (const input of sending) busy.add(input.review_id);
    decks.status.delete(run); decks.hydrate(deck);
    const results: ReviewResult[] = [];
    const single = async (input: ReviewDecision): Promise<ReviewResult> => {
      try { return { review_id: input.review_id, receipt: await requests.decide(input, here.control) }; }
      catch (error) {
        if (isAbort(error) || memory.submission(input)) throw error;
        return { review_id: input.review_id, code: (error as { code?: string }).code ?? "", reason: (error as Error).message };
      }
    };
    let failure: Error | null = null;
    try {
      await runBusy(deck.querySelector<HTMLElement>("[data-deck-submit]"), async () => {
        if (plan.items.length) results.push(...await requests.decideAll(plan.items, here.control));
        for (const input of plan.singles) results.push(await single(input));
      });
    } catch (error) { failure = error as Error; }
    finally { decks.submitting.delete(run); for (const input of sending) busy.delete(input.review_id); }
    if (!here.current()) return;
    let saved = 0, returned = 0, firstBack: string | undefined;
    for (const result of results) {
      const id = result.review_id, input = sending.find(item => item.review_id === id), card = cardOf(id);
      if (!input || !card || !result.receipt && memory.submission(input)) continue;
      const count = 1 + (input.later?.length ?? 0);
      if (result.receipt) { saved += count; memory.clearChoice(id); memory.saveFolder(id, null); decks.returned.delete(id); if (!result.receipt.delivery_error) memory.saveNote(id, ""); }
      else { returned += count; firstBack ??= id; memory.saveChoice(id, versionOf(card), null); decks.returned.set(id, { version: input.version, label: labelOf(card), code: result.code, reason: reasonText(result.reason) }); }
    }
    const said = failure ? failure.message || t.text("workbench.agent-review.unavailable")
      : [saved ? t.text("workbench.agent-review.deck-saved", { n: saved }) : "", returned ? t.text("workbench.agent-review.deck-returned", { n: returned }) : ""].filter(Boolean).join(" ");
    if (said) decks.status.set(run, { text: said, alert: failure !== null, ...(failure ? { error: failure } : {}) });
    if (returned || !failure) decks.setPage(run, firstBack ?? null);
    for (const { receipt } of results) if (receipt) host.onDecision({ receipt, error: null });
    if (failure) host.onDecision({ receipt: null, error: failure.message });
    if (!here.current()) return;
    if (deck.isConnected) decks.hydrate(deck);
    await list.refresh();
    // Someone who has gone on to something else meanwhile, as to write a message, is not called back.
    if (!hadFocus || !keyboardIn(container) || !here.current()) return;
    const target = landing(run, firstBack, failure !== null, sending[0]!.review_id);
    if (target) { focusOn(target); target.scrollIntoView({ block: "nearest" }); }
  };
  /** Where the keyboard lands on what a submission left: the first card handed back, else the first answer's result. */
  const landing = (run: string, back: string | undefined, failed: boolean, first: string): HTMLElement | null | undefined => {
    if (back) {
      const card = all(container, "[data-deck-card]").find(item => membersOf(item).some(({ review_id }) => review_id === back));
      return card && !card.hidden ? defaultOption(card) ?? card : null;
    }
    if (failed) return deckOf(run)?.querySelector<HTMLElement>("[data-deck-submit]:not([disabled]),[data-deck-card]:not([hidden])");
    const row = all(container, "[data-agent-review-item]").find(item => cardId(item) === first && !item.hasAttribute("data-deck-card"));
    // Where only what waits is listed there is no result to land on: the card that still waits takes it.
    return row ? row.querySelector<HTMLElement>(":scope > details > summary") ?? row : deckOf(run)?.querySelector<HTMLElement>("[data-deck-card]:not([hidden])");
  };
  const choose = async (deck: HTMLElement, card: HTMLElement | null | undefined, choice: DeckChoice) => {
    if (!card || decks.submitting.has(deckRun(deck)) || busy.has(cardId(card))) return;
    if (choice !== "later" && (choice === "note") !== Boolean(noteOf(card).trim())) return;
    memory.saveChoice(cardId(card), versionOf(card), choice);
    decks.returned.delete(cardId(card)); decks.status.delete(deckRun(deck));
    if (deckCards(deck).length > 1) { decks.advance(deck, card); return; }
    // One card: the answer is the submission. 「稍后处理」 only leaves it pending.
    decks.hydrate(deck);
    if (choice !== "later") await submit(deck);
  };
  return {
    click(pressed: Element, deck: HTMLElement) {
      const target = pressed.closest<HTMLButtonElement>("[data-deck-fold],[data-deck-more],[data-deck-choice],[data-deck-page],[data-deck-goto],[data-deck-submit]");
      if (!target || !deck.contains(target) || target.disabled) return;
      const { deckChoice, deckGoto, deckPage } = target.dataset;
      if (target.hasAttribute("data-deck-fold")) decks.toggleFold(deck);
      else if (target.hasAttribute("data-deck-more")) decks.toggleMore(deck, cardId(target.closest<HTMLElement>("[data-deck-card]")!));
      else if (target.hasAttribute("data-deck-submit")) void submit(deck);
      else if (deckChoice) { const page = decks.pageOf(deck); void choose(deck, target.closest<HTMLElement>("[data-deck-card]") ?? deckCards(deck).find(card => cardId(card) === page), deckChoice as DeckChoice); }
      else if (deckGoto) decks.goto(deck, deckGoto);
      else if (deckPage) decks.turn(deck, deckPage === "next" ? 1 : -1);
    },
    /**
     * ↑↓ between the answers and the note line, ↵ confirms (on the card itself: its default, or keeps the answer and moves on), ← → turn,
     * 1–9 answer directly, Esc folds the round into one line, ⌘/Ctrl+↵ submits from the summary. In the note line ↵ sends the note and
     * every other key types.
     */
    key(event: KeyboardEvent, deck: HTMLElement) {
      const cards = deckCards(deck), page = decks.pageOf(deck), target = event.target as HTMLElement, plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      const other = target.closest<HTMLTextAreaElement>("[data-deck-other]");
      if (other) {
        const card = other.closest<HTMLElement>("[data-deck-card]")!;
        if (event.key === "Enter" && plain && !event.shiftKey) { event.preventDefault(); void choose(deck, card, "note"); }
        else if (event.key === "ArrowUp" && plain && !event.shiftKey && other.selectionStart === 0 && other.selectionEnd === 0) {
          const last = all(card, ".agent-review-op:not([disabled])").at(-1);
          if (last) { event.preventDefault(); last.focus(); }
        }
        return;
      }
      if (target.matches('input,textarea,select,[contenteditable=""],[contenteditable=true]')) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === "Enter") { if (page === "summary") { event.preventDefault(); void submit(deck); } return; }
      if (!plain) return;
      if (event.key === "Escape") { event.preventDefault(); decks.toggleFold(deck); return; }
      if (decks.folded(deck) || decks.submitting.has(deckRun(deck))) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") { if (cards.length > 1) { event.preventDefault(); decks.turn(deck, event.key === "ArrowRight" ? 1 : -1); } return; }
      const card = target.closest<HTMLElement>("[data-deck-card]");
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const holder = card ?? target.closest<HTMLElement>("[data-deck-summary]"), down = event.key === "ArrowDown";
        const stops = holder ? all(holder, card ? ".agent-review-op:not([disabled]),[data-deck-other]:not([disabled])" : ".agent-review-sum__row:not([disabled]),[data-deck-submit]:not([disabled])") : [];
        if (!stops.length) return;
        event.preventDefault();
        const at = stops.indexOf(target);
        (at < 0 ? stops.at(down ? 0 : -1) : stops[at + (down ? 1 : -1)])?.focus();
        return;
      }
      const here = card ?? (page === "summary" ? null : cards.find(item => cardId(item) === page));
      if (!here) return;
      if (/^[1-9]$/.test(event.key)) {
        const option = all<HTMLButtonElement>(here, ".agent-review-op")[Number(event.key) - 1];
        if (option && !option.disabled) { event.preventDefault(); void choose(deck, here, option.dataset.deckChoice as DeckChoice); }
      } else if (event.key === "Enter" && target === here) {
        const option = defaultOption(here);
        if (option) { event.preventDefault(); void choose(deck, here, option.dataset.deckChoice as DeckChoice); }
        else if (decks.chosen(here) && cards.length > 1) { event.preventDefault(); decks.advance(deck, here); }
      }
    },
  };
}
