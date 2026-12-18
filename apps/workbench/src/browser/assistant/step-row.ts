import type { InteractionClient } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { PageMessage } from "./page-messages.js";
import { dockRow, type el } from "./stage.js";
import type { ReadText, View } from "./types.js";
import type { createConversation } from "./conversation.js";

type StepField = "title" | "label" | "waiting";
interface StepWords {
  id: string; title: string; label: string; waiting?: string | null;
  refs?: Partial<Record<StepField, { key: string; args?: Parameters<ReadText>[1] }>>;
}
export interface RecordElement extends HTMLElement {
  ix?: InteractionClient; ixBase?: string; ixKey?: string; ixBound?: ChildNode | null;
}

export const createStepRow = (input: {
  row: HTMLElement; thread: HTMLElement; el: typeof el; readText: ReadText;
  setReviewWord(node: Element | null, words: string): void;
  jumpTo(node: HTMLElement): void; bindText(node: HTMLElement): void;
  drawn: ReturnType<typeof createConversation>["drawn"]; view(): View | null; open(): boolean;
  settled(draw: () => void): void;
  other(id: string): void; reply(message: PageMessage): void; take(message: PageMessage): void;
}) => {
  const { row, thread, el, setReviewWord } = input;
  let offer: { message: PageMessage; unconfirmed: boolean } | null, offerNode: HTMLElement | null, unfolded = false, shownWork: string | undefined;
  const visible = dockRow(row, input.settled);
  let stepWords: StepWords[] = [];
  let previous: string | undefined;
  const press = (node: HTMLElement, control: HTMLButtonElement | null | undefined) => { input.jumpTo(node); if (control && !control.disabled) control.click(); };
  // A step's id names the record it leads to (review:, question:, card:, or an outcome's own key), as the conversation keys it.
  const at = (node: HTMLElement | null | undefined, name: string, value: string) => node?.querySelector<HTMLButtonElement>("[data-" + name + '="' + CSS.escape(value) + '"]');
  const go = (id: string) => {
    for (const node of thread.querySelectorAll<RecordElement>("[data-review],[data-question],[data-card],[data-ix-record]")) {
      const { review, question, card, ixRecord } = node.dataset, key = review ? "review:" + review : question ? "question:" + question : card ? "card:" + card : ixRecord!;
      if (id !== key && !id.startsWith(key + ":")) continue;
      const rest = id.slice(key.length + 1), cut = rest.indexOf(":");
      const option = cut > 0 && at(at(node, "ix-field", rest.slice(0, cut)), "ix-option", rest.slice(cut + 1));
      // As the person would: the option first (the card's client keeps the draft), then the card's own submit; otherwise
      // the record's own control, and only while it holds no edits the person has not sent.
      if (node.ixBase !== JSON.stringify(node.ix?.read())) { input.jumpTo(node); return; }
      if (option && !option.disabled) { option.click(); press(node, node.querySelector<HTMLButtonElement>("[type=submit]")); }
      else press(node, card && rest === "run" ? at(node, "ix-action", "run") : at(node, "ix-press", rest));
      return;
    }
    input.other(id);
  };
  const offerStep = () => {
    const step = el("button", "mw-ix-step"); step.type = "button"; step.dataset.stepOffer = ""; step.dataset.secondary = "";
    const reply = Boolean(offer!.message.thread && offer!.message.source.plugin_id && offer!.message.object);
    step.title = reply ? globalThis.t.text("workbench.assistant-step-row.assistant-reads-content-comment-thread-posts-its-reply") : offer!.message.text + (offer!.unconfirmed ? "\n" + globalThis.t.text("workbench.assistant-step-row.not-confirmed-something-just-asked-there-put-input") : "");
    step.append(el("span", "", globalThis.t.text(reply ? "workbench.assistant-step-row.ask-assistant-reply-source" : offer!.unconfirmed ? "workbench.assistant-step-row.source-wants-hand-over" : "workbench.assistant-step-row.suggested-source", { source: offer!.message.source.title })));
    step.addEventListener("click", () => { const taken = offer!.message; offer = offerNode = null; step.remove(); paint(); if (reply) input.reply(taken); else input.take(taken); });
    return step;
  };
  const rowContent = (html: string) => {
    if (!html.includes('data-assistant-next-words=')) return { key: html, words: [] };
    const template = document.createElement('template'); template.innerHTML = html;
    const metadata = template.content.querySelector<HTMLElement>('template[data-assistant-next-words]');
    if (!metadata) return { key: html, words: [] };
    const refs = new Map<string, StepWords["refs"]>(JSON.parse(metadata.dataset.assistantNextWords!)); metadata.remove();
    const words: StepWords[] = [];
    // Keep the binding while the step ids, state and structure agree. The Host supplies each original field and each
    // fixed field's reference, so even a response drawn in an earlier language can update the same buttons.
    for (const step of template.content.querySelectorAll<HTMLElement>('[data-ix-step]')) {
      const label = step.querySelector<HTMLElement>('[data-ix-step-label]')!, waiting = step.querySelector<HTMLElement>('.mw-sr-only');
      const id = step.dataset.ixStepId!;
      words.push({ id, title: step.title, label: label.textContent, waiting: waiting?.textContent, refs: refs.get(id) });
      step.removeAttribute('title'); label.textContent = '';
      if (waiting) waiting.textContent = '';
    }
    template.content.querySelector<HTMLElement>('[data-ix-steps]')?.removeAttribute('aria-label');
    const more = template.content.querySelector<HTMLElement>('[data-ix-steps-more]'); if (more) more.textContent = '';
    return { key: template.innerHTML, words };
  };
  const currentWord = (word: StepWords, field: StepField) => {
    const ref = word.refs?.[field];
    // The Host has already chosen the full key. Re-read that reference when the language changes.
    return ref ? input.readText(ref.key, ref.args) : word[field];
  };
  const retitle = () => {
    if (!stepWords.length) return;
    for (const word of stepWords) {
      const step = at(row, 'ix-step-id', word.id)!;
      const review = word.id.startsWith('review:');
      const card = review ? at(thread, 'review', word.id.slice('review:'.length)) : null;
      const title = card?.querySelector<HTMLElement>('.assistant-card-title')?.textContent ?? currentWord(word, 'title')!;
      const label = currentWord(word, 'label'), waiting = currentWord(word, 'waiting');
      step.setAttribute('translate', 'no');
      if (step.title !== title) step.title = title;
      setReviewWord(step.querySelector<HTMLElement>('[data-ix-step-label]'), label!);
      setReviewWord(step.querySelector<HTMLElement>('.mw-sr-only'), waiting!);
      if (review) step.setAttribute('aria-label', (waiting ? waiting + ' ' : '') + label + (title ? ' · ' + title : ''));
    }
    row.querySelector<HTMLElement>('[data-ix-steps]')?.setAttribute('aria-label', globalThis.t.text('workbench.assistant-view-html.next'));
    const more = row.querySelector<HTMLElement>('[data-ix-steps-more]');
    if (more) setReviewWord(more, globalThis.t.text('workbench.assistant-view-html.count-more', { count: Number(more.dataset.ixStepsMore) }));
  };
  const draw = () => {
    const view = input.view(), open = input.open(), work = view?.work.work_id;
    // An outcome's record is drawn whole by its owner; its result buttons open as a reply's do, bound once per drawing.
    for (const node of thread.querySelectorAll<RecordElement>("[data-ix-record]")) if (node.ixBound !== node.firstChild) { input.bindText(node); node.ixBound = node.firstChild; }
    if (work !== shownWork) { shownWork = work; unfolded = false; previous = undefined; }
    const html = !open && offer ? "" : (unfolded ? view?.next_all_html : view?.next_html) || "";
    if (previous !== html) {
      const { key, words } = rowContent(html);
      input.drawn(row, html, { onStep: (_: unknown, button: HTMLElement) => go(button.dataset.ixStepId!) }, key);
      stepWords = words;
      previous = html;
    }
    retitle();
    // The suggestion keeps its one button while it stands: a new button on every paint (a resize, a poll) would play its entrance again.
    if (offer) {
      let group = row.querySelector<HTMLElement>(".mw-ix-steps");
      if (!group) { group = el("div", "mw-ix-steps"); group.dataset.overflowFade = ""; group.role = "group"; group.ariaLabel = globalThis.t.text("workbench.assistant-step-row.next"); row.append(group); }
      if (offerNode?.parentNode !== group) group.append(offerNode ||= offerStep());
    }
    const hasSteps = !!row.querySelector<HTMLElement>(".mw-ix-step");
    visible(hasSteps && (open || !!offer), hasSteps);
  };
  const paint = () => input.settled(draw);
  row.addEventListener("click", (event) => {
    if (!(event.target as HTMLElement).closest?.("[data-ix-steps-more]")) return;
    unfolded = true; paint();
    row.querySelector<HTMLElement>('[data-ix-step="3"]')?.focus();
  });
  return { paint, offer(message: PageMessage, unconfirmed: boolean) { offerNode?.remove(); offerNode = null; offer = { message, unconfirmed }; paint(); } };
};
