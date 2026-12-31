import type { AgentReviewLaterAnswer, AgentReviewRemember } from "@molis-ai/molis-work-contracts/services/agent-host";
import { el } from "./stage.js";
import type { ReadText, Review } from "./types.js";

/** One thing the card asks about: the step that waits, or a later one of the same reply. */
type Asked = Omit<Review, "later"> & { step_id?: string };
type Answer = (review: Review, decision: "approve" | "reject", more: { remember?: AgentReviewRemember; later: readonly AgentReviewLaterAnswer[] }) => Promise<void>;
interface Options {
  readText: ReadText;
  /** What a card's own fields need once they stand on the page. */
  bind(root: HTMLElement): void;
  answer: Answer;
  /** They were answered, or could not be: what came of it is read again. */
  settled(failure: unknown): void;
}

/** Whether a card asks for several things that may be answered together (decision 143 ③). */
export const asksForMore = ({ later, decisions }: Review): boolean => Boolean(later?.length) && decisions.approve.available && decisions.reject.available;
const idOf = ({ step_id, review_id }: Asked) => step_id ?? review_id;

/** One card for several things: a tick for each, what exactly would be done to it behind it, and one answer for all that stay ticked. The others are refused. */
export function mountReviewGroup(card: HTMLElement, { readText, bind, answer, settled }: Options) {
  const out = new Set<string>();
  let asking!: Review, reviews: readonly Asked[] = [], drawn = "", busy = false;
  const parsed = (review: Asked) => { const holder = document.createElement("template"); holder.innerHTML = review.html; return holder.content; };
  const facts = (content: DocumentFragment) => [...content.querySelectorAll("dl.assistant-fields > dt")].map((term) => ({ label: term.textContent?.trim() ?? "", value: term.nextElementSibling?.textContent?.trim() ?? "" }));

  const send = async (decision: "approve" | "reject", remember?: AgentReviewRemember) => {
    if (busy) return;
    busy = true; paintActions();
    let failure: unknown;
    const answers = reviews.map((one) => ({ one, yes: decision === "approve" && !out.has(idOf(one)) })), kept = remember && answers.findIndex(({ yes }) => yes);
    // One answer for them all, given with the step that waits. What is to stay allowed is said once, by the first that was let through.
    try {
      await answer(asking, answers[0]!.yes ? "approve" : "reject", { ...(kept === 0 ? { remember } : {}), later: answers.slice(1).map(({ one, yes }, index) =>
        ({ step_id: one.step_id!, version: one.version, decision: yes ? "approve" : "reject", ...(kept === index + 1 ? { remember: "permanent" as const } : {}) })) });
    } catch (error) { failure = error; }
    busy = false; paintActions(); settled(failure);
  };
  const actions = el("div", "assistant-card-actions"), hint = el("p", "assistant-card-hint");
  const press = (words: string, variant: string, disabled: boolean, run: () => void) => {
    const button = el("button", `mw-btn mw-btn--${variant} mw-btn--sm`, words); button.type = "button"; button.disabled = disabled; button.dataset.assistantDecision = "";
    button.addEventListener("click", (event) => { if (event.isTrusted) run(); });
    return button;
  };
  function paintActions() {
    const kept = reviews.filter((one) => !out.has(idOf(one))).length, lasting = reviews.every(({ decisions }) => decisions.keep?.includes("permanent"));
    actions.ariaBusy = String(busy);
    actions.replaceChildren(
      press(kept === reviews.length ? readText("workbench.assistant-review.allow-run") : readText("workbench.assistant-review.group-allow", { n: kept }), "primary", busy || !kept, () => void send("approve")),
      ...(lasting ? [press(readText("workbench.assistant-review.allow-remember-tool"), "secondary", busy || !kept, () => void send("approve", "permanent"))] : []),
      press(readText("workbench.agent-review.reject"), "secondary", busy, () => void send("reject")),
    );
    [...actions.children].forEach((button, index) => button.setAttribute("aria-keyshortcuts", String(index + 1)));
    hint.textContent = readText(out.size && kept ? "workbench.assistant-review.group-hint-out" : lasting ? "workbench.assistant-review.decision-hint-keep" : "workbench.assistant-review.decision-hint");
  }
  function update(review: Review) {
    const next: readonly Asked[] = [review, ...review.later as Asked[]], now = JSON.stringify(next.map((one) => [idOf(one), one.version, one.decisions]));
    asking = review; reviews = next;
    for (const id of out) if (!next.some((one) => idOf(one) === id)) out.delete(id);
    if (now === drawn) return;
    drawn = now;
    const contents = next.map(parsed), known = contents.map(facts), shared = (fact: { label: string; value: string }) => known.every((row) => row.some(({ label, value }) => label === fact.label && value === fact.value));
    const list = el("ul", "assistant-review-group");
    contents.forEach((content, index) => {
      const review = next[index]!, own = known[index]!.filter((fact) => fact.value && !shared(fact)).slice(0, 2).map(({ value }) => value).join(" · ");
      const item = el("li"), label = el("label", "assistant-review-group__item"), tick = el("input");
      tick.type = "checkbox"; tick.checked = !out.has(idOf(review));
      tick.addEventListener("change", () => { if (tick.checked) out.delete(idOf(review)); else out.add(idOf(review)); paintActions(); });
      label.append(tick, el("span", "assistant-review-group__name", own || readText("workbench.agent-review.group-nth", { n: index + 1 })));
      const more = el("details"), body = el("div");
      for (const part of content.querySelectorAll(".assistant-card-head,.assistant-card-title,.assistant-card-actions,.assistant-card-hint")) part.remove();
      body.append(content); bind(body); more.append(el("summary", "", readText("workbench.agent-review.deck-more-detail")), body);
      item.append(label, more); list.append(item);
    });
    const first = parsed(next[0]!), head = first.querySelector(".assistant-card-head"), title = first.querySelector(".assistant-card-title");
    title?.append(" · ", readText("workbench.agent-review.group-count", { n: next.length }));
    card.replaceChildren(...[head, title].filter((part) => part !== null), list, actions, hint);
    if (head) bind(head as HTMLElement);
    paintActions();
  }
  card.tabIndex = -1;
  card.addEventListener("keydown", (event) => {
    if (!event.isTrusted || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || !/^[1-9]$/u.test(event.key) || (event.target as Element).matches("textarea, select, [contenteditable]")) return;
    const button = [...actions.querySelectorAll("button")][Number(event.key) - 1];
    if (button && !button.disabled) { event.preventDefault(); button.click(); }
  });
  return { update };
}
