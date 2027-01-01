import { showFailure } from "../dom.js";
import { AGENT_QUESTION_UNAVAILABLE_KEYS } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderInteractionQuestion, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { writeStoredJson, writtenOnCard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { HostInteraction } from "./helpers.js";
import { questionAnswered } from "./helpers.js";
import type { Page } from "./page.js";
import { api, sessionPath } from "./helpers.js";
import type { PendingQuestion, QuestionRun } from "./shapes.js";
import { continueRound } from "./configuration.js";
import { refreshState } from "./configuration.js";
import { readCurrent } from "./read.js";
import { draftKey, toInput } from "./helpers.js";

/** A question card: the SDK view with the shared interaction client bound to it. */
interface QuestionCard extends HTMLElement { ix?: HostInteraction }

/** What a question card needs to answer: where it is, and what it asks. */
interface Asking {
  readonly page: Page;
  readonly card: QuestionCard;
  readonly note: HTMLElement;
  readonly id: string;
  readonly key: string;
  readonly run: QuestionRun;
  readonly question: PendingQuestion;
  client: HostInteraction | null;
}

/** The control of `card` that `held` was in the card before it: by what it stands for, since what is around it may have changed. */
function sameControl(card: HTMLElement, held: Element): HTMLElement | null {
  const field = held.closest<HTMLElement>("[data-ix-field]")?.dataset.ixField, name = ["data-ix-option", "data-ix-other", "data-ix-action"].find(attr => held.hasAttribute(attr));
  const control = held.id ? "#" + CSS.escape(held.id) : name && `[${name}="${CSS.escape(held.getAttribute(name)!)}"]`;
  return control ? card.querySelector<HTMLElement>((field === undefined ? "" : `[data-ix-field="${CSS.escape(field)}"] `) + control) : null;
}
const answerable = (card: HTMLElement) => card.dataset.answerable === "true";
const lock = (card: HTMLElement, on: boolean) => card.querySelectorAll<HTMLButtonElement | HTMLFieldSetElement>("fieldset,button").forEach(node => {
  node.disabled = on;
});

/** Keeps what was written in the card, to restore after a reload. */
function remember(asking: Asking, values: Record<string, unknown> | null = asking.client?.read() ?? null) {
  const { page, id, key } = asking, { s } = page;
  const drafts = s.questionDrafts.get(id) || {};
  if (values) drafts[key] = values;
  else delete drafts[key];
  s.questionDrafts.set(id, drafts);
  writeStoredJson(draftKey(page, id) + ":questions", drafts, "session");
}

/** The card was answered: it becomes the receipt, and the session is read again. */
async function submit(asking: Asking) {
  const { page, card, note, id, key, run, question } = asking, { input, lifetime } = page, { draft } = page.refs, { s } = page, client = asking.client;
  if (!client || card.dataset.busy === "true" || !answerable(card)) return;
  remember(asking);
  card.dataset.busy = "true";
  lock(card, true);
  note.textContent = uiText.text("coding.question.sending");
  try {
    const values = client.read();
    const { message } = await api<{ message: string }>(page, sessionPath(id) + "/control", "POST", { ...writtenOnCard(question.pending_id, values), kind: "answer", run_id: run.ref.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision, values });
    s.answeredQuestions.add(key);
    remember(asking, null);
    client.destroy();
    questionAnswered(card, note, message, input, s.current === id && lifetime.visible && card.isConnected);
    void draft.save(id, draft.local(id) || "").catch(() => {
      // The draft is saved again with the next change.
    });
    if (s.current === id) {
      void readCurrent(page);
      void refreshState(page).catch(() => {
        // The session list is read again with the next poll.
      });
    }
  } catch (error) {
    if (lifetime.alive) refuse(asking, client, error);
  } finally {
    delete card.dataset.busy;
  }
}

/** The Host refused the answer: a round that ended closes the card; any other refusal leaves it to be corrected. */
function refuse(asking: Asking, client: HostInteraction, error: unknown) {
  const { page, card, note, id, key } = asking, { s } = page;
  const code = error !== null && typeof error === "object" && "code" in error ? String(error.code) : "";
  const closed = ["coding.round_ended", "agent.pending_not_open"].includes(code), at = document.activeElement;
  if (closed) {
    s.answeredQuestions.add(key);
    card.dataset.refused = "true";
    if (s.current === id) void readCurrent(page);
  }
  showFailure(note, error);
  const locked = closed || !answerable(card);
  lock(card, locked);
  if (locked && s.current === id && page.lifetime.visible && card.isConnected && (card.contains(at) || at === document.body)) toInput(page);
  const details = error !== null && typeof error === "object" && "body" in error ? (error.body as { details?: { errors?: Record<string, string> } } | null)?.details : undefined;
  if (details?.errors) client.showErrors(details.errors, { focus: true });
}

/** Binds the Host's client to a new card; what was written before a reload comes back. */
function bind(page: Page, card: QuestionCard, key: string, run: QuestionRun, question: PendingQuestion) {
  const { host } = page, { draft } = page.refs, { s } = page;
  const id = s.current, note = card.querySelector<HTMLElement>("[data-ix-note]");
  if (!note) return;
  const asking: Asking = { page, card, note, id, key, run, question, client: null };
  asking.client = card.ix = host.interaction(card, {
    onAction: () => void continueRound(page, null, { reask: { run_id: run.ref.run_id, pending_id: question.pending_id } }),
    onChange: () => {
      remember(asking);
      draft.later(() => {
        void draft.save(id, draft.local(id) || "").catch(error => {
          showFailure(note, error, uiText.text("coding.question.unsaved"));
        });
      });
    },
    onSubmit: () => submit(asking),
  });
  const saved = s.questionDrafts.get(id)?.[key];
  if (saved && typeof saved === "object") asking.client.write(saved as InteractionValues);
}

/** The card for a waiting question: kept while its definition is the same, drawn again when the definition changed. */
function questionCard(page: Page, block: HTMLElement, run: QuestionRun, question: PendingQuestion, key: string): QuestionCard | null {
  const cards = [...block.querySelectorAll<QuestionCard>("[data-coding-question]")];
  let form = cards.find(node => node.dataset.questionKey === key) ?? null;
  const html = question.view && renderInteractionQuestion(question.view);
  const old = form && !form.dataset.busy && html && form.dataset.questionDefinition !== html ? form : null;
  if (old) form = null;
  if (form || !html) return form;
  const template = document.createElement("template");
  template.innerHTML = html;
  const made = template.content.firstElementChild;
  if (!(made instanceof HTMLElement)) return null;
  made.dataset.codingQuestion = "";
  made.dataset.questionKey = key;
  made.dataset.questionDefinition = html;
  // A keyboard that is on a control stays on it; in the old card's place, the new one is not moved again, which would lose it. While the
  // person writes elsewhere (the composer is outside this page) nothing here takes it from them.
  const held = old && document.hasFocus() && old.contains(document.activeElement) ? document.activeElement : null;
  old?.ix?.destroy();
  if (old) old.replaceWith(made); else block.append(made);
  bind(page, made, key, run, question);
  if (held) sameControl(made, held)?.focus({ preventScroll: true });
  return made;
}

/** Whether the card can still be answered, and what it says if not. */
function syncCard(_page: Page, form: HTMLElement, run: QuestionRun, question: PendingQuestion) {
  const canAnswer = (question.parked || !isTerminalOrReconcilingAgentPhase(run.phase)) && question.answerable !== false;
  form.dataset.answerable = String(canAnswer);
  const ring = form.querySelector<HTMLElement>(".mw-ix-kicker .mw-state-ring");
  if (ring) ring.dataset.mwState = canAnswer ? "answer" : "unavailable";
  if (form.dataset.busy === "true") return;
  form.querySelectorAll<HTMLButtonElement | HTMLFieldSetElement>("fieldset,button:not([data-ix-action=reask])").forEach(node => {
    node.disabled = !canAnswer;
  });
  const note = form.querySelector("[data-ix-note]");
  if (!canAnswer && note) note.textContent = question.unavailable_code ? uiText.text(AGENT_QUESTION_UNAVAILABLE_KEYS[question.unavailable_code]) : question.unavailable_reason || uiText.text("coding.question.closed");
}

/**
 * Render the localized view with the SDK, restore the draft and bind the shared client.
 * A card that can no longer be answered keeps the person's words for review.
 */
export function renderQuestions(page: Page, block: HTMLElement, run: QuestionRun) {
  const { s } = page, live = new Set<string>();
  for (const question of run.awaiting_input || []) {
    const key = JSON.stringify([run.ref.run_id, question.pending_id, question.pending_revision]);
    live.add(key);
    if (s.answeredQuestions.has(key)) continue;
    const form = questionCard(page, block, run, question, key);
    if (form) syncCard(page, form, run, question);
  }
  for (const form of block.querySelectorAll<QuestionCard>("[data-coding-question]")) {
    if (live.has(form.dataset.questionKey ?? "") || form.dataset.busy || form.dataset.refused) continue;
    const had = form.contains(document.activeElement);
    form.ix?.destroy();
    form.remove();
    if (had) toInput(page);
  }
}
