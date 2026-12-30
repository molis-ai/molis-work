import type { AgentReviewRemember } from "@molis-ai/molis-work-contracts/services/agent-host";
import { el } from "./stage.js";
import type { ReadText, Review } from "./types.js";

type Answer = (review: Review, decision: "approve" | "reject", more: { remember?: AgentReviewRemember }) => Promise<void>;
interface Options {
  readText: ReadText;
  /** What a card's own fields need once they stand on the page. */
  bind(root: HTMLElement, review: Review): void;
  answer: Answer;
  /** All were asked for: what came of them is read again, whether or not one failed. */
  settled(failure: unknown): void;
}

const answerable = ({ alike, decisions }: Review) => alike !== undefined && decisions.approve.available && decisions.reject.available;

/** The cards of one place, those that ask for the same action together (decision 143), each where its first stood. */
export function askedTogether(reviews: readonly Review[]): { readonly key: string; readonly reviews: readonly Review[] }[] {
  const groups = new Map<string, Review[]>();
  for (const review of reviews) {
    const key = answerable(review) ? JSON.stringify([review.alike, review.run_id, review.delegated_from?.work_id ?? null]) : review.review_id;
    groups.set(key, [...groups.get(key) ?? [], review]);
  }
  return [...groups].map(([key, members]) => ({ key: members.length > 1 ? key : members[0]!.review_id, reviews: members }));
}

/** One card for several things: a tick for each, what exactly would be done to it behind it, and one answer for all that stay ticked. The others are refused. */
export function mountReviewGroup(card: HTMLElement, { readText, bind, answer, settled }: Options) {
  const out = new Set<string>();
  let reviews: readonly Review[] = [], drawn = "", busy = false;
  const parsed = (review: Review) => { const holder = document.createElement("template"); holder.innerHTML = review.html; return holder.content; };
  const facts = (content: DocumentFragment) => [...content.querySelectorAll("dl.assistant-fields > dt")].map((term) => ({ label: term.textContent?.trim() ?? "", value: term.nextElementSibling?.textContent?.trim() ?? "" }));

  const send = async (decision: "approve" | "reject", remember?: AgentReviewRemember) => {
    if (busy) return;
    busy = true; paintActions();
    let failure: unknown;
    // One after another, as each is a decision of its own; what fails is still there to answer.
    for (const review of reviews) {
      const yes = decision === "approve" && !out.has(review.review_id);
      try { await answer(review, yes ? "approve" : "reject", yes && remember ? { remember } : {}); } catch (error) { failure ??= error; }
    }
    busy = false; paintActions(); settled(failure);
  };
  const actions = el("div", "assistant-card-actions"), hint = el("p", "assistant-card-hint");
  const press = (words: string, variant: string, disabled: boolean, run: () => void) => {
    const button = el("button", `mw-btn mw-btn--${variant} mw-btn--sm`, words); button.type = "button"; button.disabled = disabled; button.dataset.assistantDecision = "";
    button.addEventListener("click", (event) => { if (event.isTrusted) run(); });
    return button;
  };
  function paintActions() {
    const kept = reviews.filter(({ review_id }) => !out.has(review_id)).length, lasting = reviews.every(({ decisions }) => decisions.keep?.includes("permanent"));
    actions.ariaBusy = String(busy);
    actions.replaceChildren(
      press(kept === reviews.length ? readText("workbench.assistant-review.allow-run") : readText("workbench.assistant-review.group-allow", { n: kept }), "primary", busy || !kept, () => void send("approve")),
      ...(lasting ? [press(readText("workbench.assistant-review.allow-remember-tool"), "secondary", busy || !kept, () => void send("approve", "permanent"))] : []),
      press(readText("workbench.agent-review.reject"), "secondary", busy, () => void send("reject")),
    );
    [...actions.children].forEach((button, index) => button.setAttribute("aria-keyshortcuts", String(index + 1)));
    hint.textContent = readText(out.size && kept ? "workbench.assistant-review.group-hint-out" : lasting ? "workbench.assistant-review.decision-hint-keep" : "workbench.assistant-review.decision-hint");
  }
  function update(next: readonly Review[]) {
    const now = JSON.stringify(next.map(({ review_id, version, decisions }) => [review_id, version, decisions]));
    reviews = next;
    for (const id of out) if (!next.some(({ review_id }) => review_id === id)) out.delete(id);
    if (now === drawn) return;
    drawn = now;
    const contents = next.map(parsed), known = contents.map(facts), shared = (fact: { label: string; value: string }) => known.every((row) => row.some(({ label, value }) => label === fact.label && value === fact.value));
    const list = el("ul", "assistant-review-group");
    contents.forEach((content, index) => {
      const review = next[index]!, own = known[index]!.filter((fact) => fact.value && !shared(fact)).slice(0, 2).map(({ value }) => value).join(" · ");
      const item = el("li"), label = el("label", "assistant-review-group__item"), tick = el("input");
      tick.type = "checkbox"; tick.checked = !out.has(review.review_id);
      tick.addEventListener("change", () => { if (tick.checked) out.delete(review.review_id); else out.add(review.review_id); paintActions(); });
      label.append(tick, el("span", "assistant-review-group__name", own || readText("workbench.agent-review.group-nth", { n: index + 1 })));
      const more = el("details"), body = el("div");
      for (const part of content.querySelectorAll(".assistant-card-head,.assistant-card-title,.assistant-card-actions,.assistant-card-hint")) part.remove();
      body.append(content); bind(body, review); more.append(el("summary", "", readText("workbench.agent-review.deck-more-detail")), body);
      item.append(label, more); list.append(item);
    });
    const first = parsed(next[0]!), head = first.querySelector(".assistant-card-head"), title = first.querySelector(".assistant-card-title");
    title?.append(" · ", readText("workbench.agent-review.group-count", { n: next.length }));
    card.replaceChildren(...[head, title].filter((part) => part !== null), list, actions, hint);
    if (head) bind(head as HTMLElement, next[0]!);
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
