import { SYSTEM_LIBRARY_WORDS } from "../system-action-words.js";
import { agentHostNoticeText, isAgentPeerNotice, readReviewWords, isTerminalOrReconcilingAgentPhase, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { InteractionNextStep } from "@molis-ai/molis-work-contracts/platform/ui";
import type { InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { renderInteractionNextSteps, renderInteractionOperation, type InteractionOperationView, type InteractionField } from "@molis-ai/molis-work-design-system";
import type { AssistantPendingReview, AssistantCard, AssistantSubtaskView, AssistantWorkView, AssistantActivity, AssistantWorkObject, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantAskedFromHtml, assistantTextHtml, assistantReviewHtml, assistantUnsettledHtml } from "@molis-ai/molis-work-app-workbench";
import { escapeHtml, renderSkillLine, say as uiSay, say as stored, runStateText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { drawReviewWords } from "@molis-ai/molis-work-service-agent-host";
import { agentQuestionHtml, thisTimeOnly } from "../agent-question-card.js";
import { interactionNextSteps, type NextStep, type NextStepSay, NEXT_STEP, cardOutcomeSteps, CARD_RESULT_OPEN } from "../agent-question-card.js";
import { assistantReviewDisplay, shownInQueue } from "@molis-ai/molis-work-service-assistant";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import type { AgentInputQuestion, AgentQueuedInput, AgentTurnSteer } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { actionSubjectKey, isIrreversible, validActionResultLinkRef, validActionResultSummaryRef } from "@molis-ai/molis-work-contracts/platform/actions";
import { automationAdoptionActions } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { wallClockIn } from "@molis-ai/molis-work-plugin-sdk";

/**
 * A reply's text drawn as HTML, by language, the work's objects and the text itself (B-08): every read of a view drew every reply
 * of every round again. Without a request language the text is drawn each time. The cache's own memory floor, not a limit on
 * replies: what it keeps (keys and HTML together) stays under this many characters, the longest-unused going first; a reply larger
 * than all of it is drawn and not kept.
 */
const DRAWN_TEXT_CHARS = 4 * 1024 * 1024;

const drawnText = new Map<string, string>();

let drawnChars = 0;

type SourceMaterials = AssistantWorkView["rounds"][number]["materials"];

function replyHtml(text: string, objects: AssistantWorkView["objects"], objectsKey: string, say: (text: string, values?: Record<string, string | number>) => string, materials?: SourceMaterials): string {
  const locale = activeLocale();
  if (!locale) return assistantTextHtml(text, objects, say, materials);
  const sources = materials?.some(item => item.citation) ? JSON.stringify(materials.map(item => item.citation && [item.title, item.citation])) : "";
  const key = `${locale}\0${objectsKey}\0${sources}\0${text}`;
  const drawn = drawnText.get(key);
  if (drawn !== undefined) {
    drawnText.delete(key);
    drawnText.set(key, drawn);
    return drawn;
  }
  const html = assistantTextHtml(text, objects, say, materials);
  const size = key.length + html.length;
  if (size > DRAWN_TEXT_CHARS) return html;
  drawnText.set(key, html);
  drawnChars += size;
  for (const [oldest, kept] of drawnText) {
    if (drawnChars <= DRAWN_TEXT_CHARS) break;
    drawnText.delete(oldest);
    drawnChars -= oldest.length + kept.length;
  }
  return html;
}

const NOTICE = {
  "peer-update": "common.conversation.notice.peer-update",
  "task-unavailable": "common.conversation.notice.task-unavailable",
  "subagent-input": "workbench.subtask-conversation.notice.subagent-input",
} as const;

interface NextWord { readonly value: string; readonly ref: { key: string; args?: Record<string, string | number> } }

function projectNextStep({ label, source, waitingLabel, ...state }: NextStep<NextWord>) {
  const value = (word: string | NextWord) => typeof word === "string" ? word : word.value;
  const ref = (word: string | NextWord | undefined) => typeof word === "string" ? undefined : word?.ref;
  const step: InteractionNextStep = { ...state, label: value(label), source: value(source), waitingLabel: waitingLabel === undefined ? undefined : value(waitingLabel) };
  return { step, words: [step.id, { label: ref(label), title: ref(source), waiting: ref(waitingLabel) }] as const };
}

function renderNextRow(steps: ReturnType<typeof projectNextStep>[], label: string, max: number, more?: (count: number) => string): string {
  const html = renderInteractionNextSteps(steps.map(row => row.step), label, { max, more });
  const words = steps.slice(0, max).map(row => row.words);
  return html + `<template data-assistant-next-words="${escapeHtml(JSON.stringify(words))}"></template>`;
}

/**
 * The conversation's next steps for the row above the input (specs/context-program §21.2, FLOW-01…05): what waits on the
 * person, then the outcome slot (§21.9); the first three, the rest folded into 「还有 N 项」, and every one of them for when
 * the person unfolds it. A caller that has the view's delivery note already passes it (null for none), so a reply works it out once.
 */
export function assistantStepRow(view: AssistantWorkView, say: NextStepSay, note: DeliveryNote | null = deliveryNote(view), drafts: Record<string, InteractionValues> = {}): { next_html: string; next_all_html: string; has_waiting_step: boolean } {
  const copy: NextStepSay<NextWord> = (key, args) => ({ value: say(key, args), ref: { key, args } });
  const waiting = copy("workbench.assistant-view-html.waiting");
  // What else waits on the person in this work: a round whose outcome must be checked, a sub-task it handed out whose card is not here.
  const here = new Set([...view.delegated_reviews ?? [], ...view.delegated_questions ?? []].map(({ delegated_from }) => delegated_from?.work_id));
  const elsewhere: NextStep<NextWord>[] = [
    ...(view.work.state === "needs-check" ? [{ id: "check", label: copy("workbench.assistant-view-html.check"), source: copy("workbench.assistant-view-html.turn-s-outcome-needs-checking"), primary: false, waiting: true, waitingLabel: waiting }] : []),
    ...(view.delegated ?? []).filter(child => !child.taken_back && !here.has(child.work_id) && (child.state === "waiting-input" || child.state === "waiting-review" || child.state === "needs-check")).slice(0, 1)
      .map(child => ({ id: `work:${child.work_id}`, label: copy("workbench.assistant-view-html.open-sub-task-waiting"), source: child.title, primary: false, waiting: true, waitingLabel: waiting })),
  ];
  // A restored answer belongs to the person. The strip may focus its card, never submit a replacement.
  const waitingQuestions = [...view.rounds.flatMap(round => round.awaiting_input), ...view.delegated_questions ?? []]
    .filter(question => question.answerable !== false)
    .map(question => Object.hasOwn(drafts, question.pending_id) ? { ...question, answerable: false } : question);
  const steps = interactionNextSteps(waitingQuestions,
    // What stands on a card of several things is offered there, beside what it is about.
    view.cards.filter(card => !card.on_card),
    [...view.reviews, ...view.delegated_reviews ?? []].map(review => {
      const summary = assistantReviewDisplay(review)?.summary ?? [review.summary];
      return { review_id: review.review_id, title: drawReviewWords([summary], () => readReviewWords(summary, uiSay.text)) };
    }),
    [...elsewhere, ...assistantOutcomeSteps(view, copy, note)], copy).map(projectNextStep);
  if (!steps.length) return { next_html: "", next_all_html: "", has_waiting_step: false };
  const label = say("workbench.assistant-view-html.next");
  return { next_html: renderNextRow(steps, label, 3, count => say("workbench.assistant-view-html.count-more", { count })),
    next_all_html: renderNextRow(steps, label, steps.length), has_waiting_step: steps.some(({ step }) => step.waiting) };
}

const isCard = (value: unknown): value is AssistantCard => Boolean(value) && typeof (value as AssistantCard).card_id === "string" && Array.isArray((value as AssistantCard).fields);

const isView = (value: unknown): value is AssistantWorkView => Boolean(value) && Array.isArray((value as AssistantWorkView).rounds) && Array.isArray((value as AssistantWorkView).cards);

/**
 * A reply's work views and cards, drawn on the Host so the page only binds them (specs/ai-interaction-experience A1, H2):
 * each waiting question with the person's half-written answer, each card, text, review, the next steps above the input, and the delivery note.
 * Read by the Assistant's own page; the records themselves are unchanged.
 */
export function drawAssistantReply(body: unknown, ports: { say: (text: string, values?: Record<string, string | number>) => string; drafts(workId: string): Record<string, InteractionValues>; card(card: AssistantCard): string }): void {
  const drawAsked = <T extends Parameters<typeof assistantReviewDisplay>[0]>(asked: T, draw: (asked: T, say: typeof ports.say, display: ReturnType<typeof assistantReviewDisplay>) => string) => {
    const display = assistantReviewDisplay(asked);
    const words = display ? [display.summary, ...display.fields.flatMap(field => typeof field.value === "string" ? [field.label] : [field.label, field.value])] : [];
    Object.assign(asked, { html: drawReviewWords(words, () => draw(asked, ports.say, display)) });
  };
  const drawReview = (review: AssistantPendingReview) => { drawAsked(review, assistantReviewHtml); review.later?.forEach(step => drawAsked(step, assistantReviewHtml)); };
  if (isSubtaskView(body)) {
    const drafts = ports.drafts(body.work_id);
    for (const question of body.conversation.questions) Object.assign(question, { html: agentQuestionHtml(question, ports.say, question.shared_draft ? drafts[question.pending_id] : undefined) });
    body.reviews.forEach(drawReview);
  }
  const drawCard = (card: AssistantCard) => Object.assign(card, { html: ports.card(card) });
  for (const candidate of [body, (body as { view?: unknown } | null)?.view]) {
    if (isView(candidate)) {
      const drafts = { ...ports.drafts(candidate.work.work_id) };
      for (const question of candidate.delegated_questions ?? []) {
        const draft = ports.drafts(question.delegated_from.work_id)[question.pending_id];
        if (draft) drafts[question.pending_id] = draft;
        Object.assign(question, { html: agentQuestionHtml(question, ports.say, draft) });
      }
      drawAssistantRounds(candidate.rounds, candidate.objects, ports.say, drafts, candidate.work.executor.kind !== "plugin");
      // A card of a sub-task says whose it is, first.
      const askedFrom = <T extends { delegated_from?: { work_id: string } }>(asked: T) => {
        const from = asked.delegated_from && candidate.delegated?.find(({ work_id }) => work_id === asked.delegated_from!.work_id);
        if (from) Object.assign(asked, { html: assistantAskedFromHtml({ work_id: from.work_id, title: from.title, ...(from.by ? { by: from.by.title } : {}) }) + (asked as T & { html: string }).html });
      };
      candidate.delegated_questions?.forEach(askedFrom);
      [...candidate.reviews, ...candidate.delegated_reviews ?? []].forEach(drawReview);
      candidate.delegated_reviews?.forEach(askedFrom);
      for (const write of candidate.unsettled_writes ?? []) drawAsked(write, assistantUnsettledHtml);
      candidate.cards.forEach(drawCard);
      // The work's delivery note (receipts 3e-2a), worked out once for the row's outcome step and for the note itself: drawn here, placed after the rounds by the page; empty when there is none.
      const note = deliveryNote(candidate);
      Object.assign(candidate, assistantStepRow(candidate, ports.say, note, drafts), { delivery_html: note ? deliveryNoteHtml(note, ports.say) : "" });
    }
  }
  const card = isCard(body) ? body : (body as { card?: unknown } | null)?.card;
  if (isCard(card)) drawCard(card);
}

const isSubtaskView = (body: unknown): body is AssistantSubtaskView => Boolean(body && typeof body === "object" && "conversation" in body && "process" in body);

/** Every page uses the same renderer. Object buttons index one snapshot's
 * object list, so a page without that list renders those names as text. `own`: the Assistant itself does this work, not a plugin. */
export function drawAssistantRounds(rounds: AssistantWorkView["rounds"], objects: AssistantWorkView["objects"],
  say: Parameters<typeof replyHtml>[3], drafts: Record<string, InteractionValues>, own: boolean) {
  const objectsKey = JSON.stringify(objects);
  for (const round of rounds) {
    for (const question of round.awaiting_input) Object.assign(question, {
      html: agentQuestionHtml(question, say, drafts[question.pending_id], own ? thisTimeOnly(question, say) : undefined, own && question.unavailable_code === "closed"),
    });
    if (round.skills?.length) Object.assign(round, { skills_html: renderSkillLine({ picks: round.skills, round: round.run_id, words: {
      used: say("workbench.skill-picks.used"), auto: say("workbench.skill-picks.auto"), named: say("workbench.skill-picks.named"),
      none: say("workbench.skill-picks.none"), choose: say("workbench.skill-picks.choose") } }) });
    for (const turn of round.turns) drawAssistantTurn(turn, objects, say, objectsKey, round.materials);
  }
}

/** Ordinary reads and streamed turn replacements use the same escaping, link and language rules. */
export function drawAssistantTurn(turn: AssistantWorkView["rounds"][number]["turns"][number], objects: AssistantWorkView["objects"],
  say: Parameters<typeof replyHtml>[3], objectsKey = JSON.stringify(objects), materials?: SourceMaterials) {
  if (turn.kind === "notice" && !turn.text) turn.text = isAgentPeerNotice(turn.notice) ? say(NOTICE[turn.notice]) : agentHostNoticeText(turn, say) ?? turn.text;
  if (turn.kind === "assistant") Object.assign(turn, { html: replyHtml(turn.text, objects, objectsKey, say, materials) });
  return turn;
}

const FACT = {
  applied: "common.input-receipts.fact.applied",
  read: "common.input-receipts.fact.read",
  received: "common.input-receipts.fact.received",
  unread: "common.input-receipts.fact.unread",
  withdrawn: "common.input-receipts.fact.withdrawn",
} as const;

const QUESTION = {
  cancelled: "common.input-receipts.question.cancelled",
  expired: "common.input-receipts.question.expired",
  open: "common.input-receipts.question.open",
  settled: "common.input-receipts.question.settled",
  unresolved: "common.input-receipts.question.unresolved",
} as const;

/** Whether the person can open this object from where the work shows it: it has a place to open, and its owner still has it. One test for the delivery note and the round outcome. */
export function isOpenable(object: AssistantWorkObject): boolean {
  return Boolean(object.open) && object.state !== "missing";
}

/** How the latest round ended, as the delivery note says it. */
type DeliveryEnd = "completed" | "failed" | "stopped";

/** One supplement of the person, as the runtime's ledger has it. Facts only; the words are `deliveryNoteHtml`'s. */
interface DeliverySupplement {
  id: string;
  text: string;
  state: AgentTurnSteer["state"];
  /** The earlier supplement this one corrects: its words when that one is shown, null when only the ledger names it. */
  about: { text: string | null } | null;
  questions: AgentInputQuestion[];
}

interface DeliveryResult {
  /** The place in `view.objects`, which is where the page's `data-assistant-object` finds the object. */
  index: number;
  kind: string;
  id: string;
  title: string;
  state: AssistantWorkObject["state"];
  movedTo: string | null;
  /** Decided by `isOpenable`, the test the round outcome uses too. */
  open: boolean;
}

/**
 * What a work's delivery note says (specs/ai-input-receipts §9.2, stage 3e-2a): facts only, no wording. Every part stands on
 * its own record: the ledger for the supplements, the AI's statement kept apart, the round's activity, the sub-tasks, the
 * `result` edges, the session's queue. Which result came of which supplement is not here: nothing records it.
 */
export interface DeliveryNote {
  /** The note's key in the conversation (`data-ix-record`), which the outcome slot's steps name as well. */
  record: string;
  end: DeliveryEnd;
  supplements: DeliverySupplement[];
  changes: Array<Pick<AssistantActivity, "call_id" | "target"> & { state: AssistantActivity["state"] | "not-run" }>;
  subtasks: Array<{ title: string; state: AssistantWorkState }>;
  results: DeliveryResult[];
  /** Null: the queue was not read this time. `[]`: it was read, and nothing waits. */
  queue: Array<{ text: string; source: AgentQueuedInput["source"] }> | null;
}

/** The verbs of what the Assistant or its professional Agent changed; reading and looking things up are not a delivery. */
const CHANGES: ReadonlySet<string> = new Set(["change", "file-change"]);

/** The reading row and this note describe the same step. Keep its original state on the round for recovery. */
function deliveryChange({ call_id, target, state, settled, reason, error_code }: AssistantActivity): DeliveryNote["changes"][number] {
  if (state === "unknown" && settled && settled !== "pending") return { call_id, target, state: settled };
  if (state === "failed" && reason !== "declined" && (reason === "interrupted" || error_code === "mainline.subject_in_use")) return { call_id, target, state: "not-run" };
  return { call_id, target, state };
}

/** Null while any round is live, or while the latest one is not settled (`unknown`, `reconcile-required`); otherwise how the latest one ended. A work that needs checking after a continuation does not change how that round ended. */
function endOf(view: AssistantWorkView): DeliveryEnd | null {
  const last = view.rounds.at(-1);
  if (!last) return null;
  if (view.rounds.some(round => round.phase !== "unknown" && !isTerminalOrReconcilingAgentPhase(round.phase))) return null;
  if (last.phase === "unknown" || last.phase === "reconcile-required") return null;
  return last.phase === "completed" ? "completed" : last.phase === "failed" ? "failed" : "stopped";
}

/**
 * The delivery note's facts, or null: nothing to say while a round is live, and no note for a work the person never added
 * to. A `notice` turn is the Host's own line and is not listed; the Host's and other sessions' words show only on the queue.
 */
export function deliveryNote(view: AssistantWorkView): DeliveryNote | null {
  const end = endOf(view);
  if (!end) return null;
  // The same supplement is on every round that carries it; it keeps its first place and its latest facts.
  const sent = new Map<string, { text: string; steer: AgentTurnSteer }>();
  for (const round of view.rounds) for (const turn of round.turns) if (turn.kind === "user" && turn.steer) sent.set(turn.steer.id, { text: turn.text, steer: turn.steer });
  if (!sent.size) return null;
  const supplements = [...sent.values()].map(({ text, steer }): DeliverySupplement => ({
    id: steer.id, text, state: steer.state, questions: steer.questions ?? [],
    about: steer.about ? { text: sent.get(steer.about)?.text ?? null } : null,
  }));
  return {
    record: NEXT_STEP.record("delivery", view.work.work_id), end, supplements,
    changes: view.rounds.flatMap(round => round.activity.filter(item => CHANGES.has(item.verb)).map(deliveryChange)),
    subtasks: (view.delegated ?? []).filter(child => !child.taken_back).map(child => ({ title: child.title, state: child.state })),
    results: view.objects.flatMap((object, index): DeliveryResult[] => object.relation !== "result" ? []
      : [{ index, kind: object.subject.kind, id: object.subject.id, title: object.title, state: object.state, movedTo: object.moved_to?.title ?? null, open: isOpenable(object) }]),
    queue: view.queued_inputs ? view.queued_inputs.filter(shownInQueue).map(item => ({ text: item.text, source: item.source })) : null,
  };
}

const DOT = " · ";

const esc = escapeHtml;

/** A bit of the person's words, for a button or a line: enough to know which one. */
const clip = (text: string, max = 24) => { const chars = Array.from(text.replace(/\s+/g, " ").trim()); return chars.length > max ? chars.slice(0, max).join("") + "…" : chars.join(""); };

/** How a result stands now, in the words the card in the conversation uses; empty when it is as recorded. */
function resultState(result: DeliveryResult, say: (text: string, values?: Record<string, string | number>) => string): string {
  if (result.state === "changed") return say("workbench.assistant-delivery.changed-since");
  if (result.state === "missing") return say("workbench.assistant-delivery.no-longer-exists");
  if (result.state === "unavailable") return say("workbench.assistant-delivery.cannot-be-read-now");
  if (result.state !== "moved") return "";
  return result.movedTo === null ? say("workbench.assistant-delivery.another-project") : say("workbench.assistant-delivery.moved-to", { name: result.movedTo });
}

/**
 * The note as html: the record the page puts in the conversation as it is, every piece of text escaped. Two groups stay apart: what the runtime's record says, and what the AI says
 * of itself (never checked by Molis); then what was done, the results, and what is still missing. Never a word that says a
 * supplement was followed or a thing completed.
 */
export function deliveryNoteHtml(note: DeliveryNote, say: (text: string, values?: Record<string, string | number>) => string): string {
  const quoted = (text: string) => say("workbench.assistant-delivery.quoted-supplement", { text: clip(text) });
  // The page binds a supplement's button to its receipt (`shared.link`) by the input id.
  const supplement = (one: DeliverySupplement) => `<button class="mw-btn mw-btn--sm mw-btn--link" type="button" data-input="${esc(one.id)}">${esc(quoted(one.text))}</button>`;
  const line = (...parts: string[]) => parts.join(DOT);
  const group = (title: string, items: string[], attrs = "") => items.length
    ? `<div${attrs}><p class="mw-receipt__who">${esc(title)}</p><ul class="mw-tray__list">${items.map(item => `<li>${item}</li>`).join("")}</ul></div>` : "";
  const change = (item: DeliveryNote["changes"][number]) => esc(say("workbench.assistant-delivery.change", { target: item.target,
    state: item.state === "completed" ? say("workbench.assistant-delivery.edited") : item.state === "failed" ? say("workbench.assistant-delivery.not-finished")
      : item.state === "not-run" ? say("workbench.call-row.not-run") : say("workbench.assistant-delivery.result-unconfirmed") }));
  const part = (item: DeliveryNote["subtasks"][number]) => esc(say("workbench.assistant-delivery.sub-task", { title: item.title, state: runStateText(item.state) }));
  const ended = (item: DeliveryNote["subtasks"][number]) => item.state === "completed" || item.state === "failed" || item.state === "stopped";
  const unsure = (item: DeliveryNote["changes"][number]) => item.state === "started" || item.state === "unknown";
  const result = (item: DeliveryResult) => {
    const word = resultState(item, say), name = item.open
      ? `<button class="assistant-inline-object" type="button" data-assistant-object="${item.index}" data-ix-press="open:${esc(item.kind)}:${esc(item.id)}">${esc(item.title)}</button>` : esc(item.title);
    return word ? line(name, esc(word)) : name;
  };
  const recorded = note.supplements.map(one => line(supplement(one), esc(say(FACT[one.state])),
    ...one.about ? [esc(say("workbench.assistant-delivery.corrects", { target: one.about.text === null ? say("workbench.assistant-delivery.earlier-one") : quoted(one.about.text) }))] : [],
    ...one.questions.map(question => esc(say("workbench.assistant-delivery.question-about", { state: say(QUESTION[question.state]) }))))
    // The page says here what the receipt under the message says: which step it added (`InputReceipts.added`).
    + `<span data-input-added="${esc(one.id)}"></span>`);
  const missing = [
    ...note.supplements.filter(one => one.state !== "read" && one.state !== "withdrawn").map(one => line(supplement(one), esc(say(FACT[one.state])))),
    ...note.supplements.flatMap(one => one.questions.filter(question => question.state === "open" || question.state === "unresolved")
      .map(question => line(supplement(one), esc(say("workbench.assistant-delivery.question-about", { state: say(QUESTION[question.state]) }))))),
    ...note.subtasks.filter(item => !ended(item)).map(part),
    ...note.changes.filter(unsure).map(change),
    ...note.results.filter(item => item.state === "missing" || item.state === "unavailable").map(item => esc(say("workbench.assistant-delivery.result-that-can-t-be-read", { title: item.title, state: resultState(item, say) }))),
    ...note.queue === null ? [] : note.queue.length ? note.queue.map(item => esc(say("workbench.assistant-delivery.waiting-queue", { text: item.text ? quoted(item.text) : say("common.input-receipts.another-session") }))
      + (item.source === "host" ? DOT + esc(say("workbench.assistant-delivery.written-molis")) : "")) : [esc(say("workbench.assistant-delivery.nothing-waiting-queue"))],
  ];
  const title = note.end === "completed" ? say("workbench.assistant-delivery.latest-turn-has-ended") : note.end === "failed" ? say("workbench.assistant-delivery.latest-turn-failed") : say("workbench.assistant-delivery.latest-turn-was-stopped");
  return `<div class="mw-receipt" data-ix-record="${esc(note.record)}" aria-live="off"><div class="mw-receipt__body"><p class="mw-receipt__who">${esc(title)}</p>`
    + group(say("workbench.assistant-delivery.records"), recorded)
    + group(say("workbench.assistant-delivery.what-was-done"), [...note.changes.filter(item => !unsure(item)).map(change), ...note.subtasks.filter(ended).map(part)])
    + group(say("workbench.assistant-delivery.what-work-made"), note.results.map(result)) + group(say("workbench.assistant-delivery.what-still-missing"), missing) + "</div></div>";
}

/**
 * The delivery note's steps in the outcome slot (specs/context-program §21.9): one to bring the note into view, and the
 * first result that opens, pressed through the note's own button. None when the latest round failed: the slot then gives
 * only the retry, and the note is still drawn. The note is the record `delivery:<work>` in the conversation. A caller that
 * has the view's note already passes it (null for none), so a reply works it out once.
 */
export function deliverySteps<Word>(view: AssistantWorkView, say: NextStepSay<Word>, note: DeliveryNote | null = deliveryNote(view)): NextStep<Word>[] {
  if (!note || view.rounds.at(-1)?.phase === "failed") return [];
  const { record } = note, first = note.results.find(item => item.open);
  return [{ id: record, label: say("workbench.assistant-delivery.see-delivery-note"), source: say("workbench.assistant-delivery.what-was-added-work-what-came") },
    ...first ? [{ id: NEXT_STEP.press(record, `open:${first.kind}:${first.id}`), label: say("workbench.assistant-delivery.open-title", { title: first.title }), source: say("workbench.assistant-delivery.what-work-made"), primary: false }] : []];
}

/** The most steps the outcome slot gives the row; the row shows three in all and folds the rest. */
const OUTCOME_STEPS = 2;

/**
 * The outcome slot of the row above the input (specs/context-program §21.9, SLOT-01): what the latest finished thing came
 * to, placed after whatever waits on the person. One outcome at a time, the first that has something: the work's delivery
 * note (receipts 3e), then the result of the card that ran last (interaction AC-06), then the work's results, or
 * its retry when it failed. Each owner adds its own branch here and draws its record in the conversation; nothing else
 * draws an outcome. A step leads to that record by `NEXT_STEP.record` or `NEXT_STEP.press`, so pressing it does only what
 * the record's own control does. A caller that has the view's delivery note already passes it (null for none).
 */
export function assistantOutcomeSteps<Word>(view: AssistantWorkView, say: NextStepSay<Word>, note: DeliveryNote | null = deliveryNote(view)): NextStep<Word>[] {
  const delivery = deliverySteps(view, say, note);
  if (delivery.length) return delivery.slice(0, OUTCOME_STEPS);
  for (const outcome of [cardOutcome, roundOutcome]) {
    const steps = outcome(view, say);
    if (steps.length) return steps.slice(0, OUTCOME_STEPS);
  }
  return [];
}

/**
 * The result of the card that ran last, once the latest round is over, and only a card that ran since that round began.
 * A failed round leaves the slot to its retry alone (context-program §21.9); the card still shows its result in the conversation.
 */
function cardOutcome<Word>(view: AssistantWorkView, say: NextStepSay<Word>): NextStep<Word>[] {
  const last = view.rounds.at(-1);
  if (last && (last.phase === "unknown" || last.phase === "failed" || !isTerminalAgentPhase(last.phase))) return [];
  return cardOutcomeSteps(view.cards, last?.started_at ?? "", say);
}

/** What the latest round made, by its own record: what an earlier one made stays under that one (decision 120). A failed round offers a retry instead. */
function roundOutcome<Word>(view: AssistantWorkView, say: NextStepSay<Word>): NextStep<Word>[] {
  const last = view.rounds.at(-1);
  // Stuck, it has just been told to say more or try another way: not the same words again. Nor where something of it turned out to be done: they would do that twice.
  if (last?.phase === "failed") return last.stuck || last.activity.some(item => item.settled === "completed") ? [] : [{ id: "retry", label: say("workbench.assistant-outcome.try-the-same-words-again"), source: last.text }];
  if (last?.phase !== "completed") return [];
  const made = new Set(last.made?.map(item => actionSubjectKey(item.subject)));
  return view.objects.filter(object => object.relation === "result" && isOpenable(object) && made.has(actionSubjectKey(object.subject))).slice(0, OUTCOME_STEPS)
    .map((object, index) => ({ id: `open:${object.subject.kind}:${object.subject.id}`, label: say("workbench.assistant-outcome.open-title", { title: object.title }), source: say("workbench.works-client.work-result"),
      ...(index ? { primary: false } : {}) }));
}

const EFFECT = { read: "workbench.assistant-card-view.reads-only-changes-nothing", local_write: "workbench.assistant-card-view.changes-data-can-be-taken-back",
  exec: "workbench.assistant-card-view.runs-a-program", external_send: "workbench.assistant-card-view.sends-out-cannot-be-undone",
  destructive: "workbench.assistant-card-view.changes-data-cannot-be-undone" } as const;

const CARD_RING = { ready: "ready", running: "running", done: "done", failed: "failed", unknown: "verify", stale: "stale", dismissed: "cancelled", "needs-input": "answer" } as const;

const STATUS: Partial<Record<AssistantCard["status"], string>> = {
  running: "workbench.assistant-card-view.status-running", done: "workbench.assistant-card-view.status-done", failed: "workbench.assistant-card-view.status-failed",
  unknown: "workbench.assistant-card-view.status-unknown", stale: "workbench.assistant-card-view.status-stale", dismissed: "workbench.assistant-card-view.status-dismissed",
  "needs-input": "workbench.assistant-card-view.status-needs-input",
};

const canPrepare = (card: AssistantCard) => card.status === "ready" || card.status === "needs-input" || card.status === "failed";

/** The weekday beside a day, as the page's client writes it while the person types. */
const WEEKDAYS = ["workbench.assistant-card-view.sun", "workbench.assistant-card-view.mon", "workbench.assistant-card-view.tue", "workbench.assistant-card-view.wed", "workbench.assistant-card-view.thu", "workbench.assistant-card-view.fri", "workbench.assistant-card-view.sat"] as const;

const weekdayOf = (day: string, say: (text: string, values?: Record<string, string | number>) => string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(`${day}T12:00:00Z`)) ? say(WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]!) : "";

/** One field the person may still change: picked from its choices, a day typed, a moment as a day and a time in their zone. */
function cardField(field: AssistantCard["fields"][number], question: string | undefined, say: (text: string, values?: Record<string, string | number>) => string, zone: string | undefined): InteractionField {
  const label = question ?? field.label;
  if (field.options) {
    // Several may be picked when the field takes several: what it holds now (its prepared value) starts picked.
    let picked: unknown = field.raw;
    if (field.multiple) { try { picked = JSON.parse(field.raw ?? "[]"); } catch { picked = []; } }
    const on = (value: string) => Array.isArray(picked) ? picked.includes(value) : value === picked;
    return { id: field.key, label, control: { kind: "choice", ...(field.multiple ? { multiple: true } : {}),
      options: field.options.map(option => ({ value: option.value, label: option.label, ...(option.description ? { description: option.description } : {}), selected: on(option.value) })) } };
  }
  if (field.input === "date") return { id: field.key, label, control: { kind: "date", value: field.raw ?? "", weekday: weekdayOf(field.raw ?? "", say) } };
  if (field.input === "datetime") {
    const at = Date.parse(field.raw ?? ""), clock = wallClockIn(Number.isFinite(at) ? at : Date.now(), zone);
    return { id: field.key, label, control: { kind: "datetime", date: Number.isFinite(at) ? clock.day : "", time: Number.isFinite(at) ? clock.time : "", zone: clock.offset,
      weekday: Number.isFinite(at) ? weekdayOf(clock.day, say) : "",
      dateLabel: say("workbench.assistant-card-view.date"), timeLabel: say("workbench.assistant-card-view.time-24-hour") } };
  }
  return { id: field.key, label, control: { kind: "text", value: field.value, multiline: field.value.includes("\n") || field.value.length > 60 } };
}

/** What a card acts with. A platform action is called what the reader's own language calls it; its registered name is for the model. */
function cardTarget({ provider_id, capability_id, provider, capability_title }: AssistantCard, say: (text: string) => string): { prefix: string; label: string } {
  const title = provider_id ? SYSTEM_LIBRARY_WORDS[`${provider_id}/${capability_id}`]?.title : undefined;
  return title ? { prefix: say("workbench.assistant-card-view.action"), label: "literal" in title ? title.literal : stored.text({ ...title, owner: "workbench" }) } : { prefix: provider, label: capability_title };
}

/**
 * The card drawn: what it does and to what, the fields the person may change while it can run, the rest as the exact
 * values that would run, and once it ran (or could not), how it stands, with its result's 「打开」 as the control the row's
 * outcome step presses (AC-06, `cardOutcomeSteps`). A stale card offers only a fresh preparation, where
 * its keeper can make one (`redo`; the Assistant can, a plugin's round card cannot); one whose outcome was never confirmed offers only
 * putting it away.
 */
export function assistantCardView(card: AssistantCard, say: (text: string, values?: Record<string, string | number>) => string, zone?: string, redo = true): InteractionOperationView {
  const open = canPrepare(card);
  const asked = (key: string) => card.missing.find(item => item.field === key)?.question;
  const editable = open ? card.fields.filter(field => field.editable) : [];
  const shown = card.fields.filter(field => !editable.includes(field));
  const state = STATUS[card.status], outcome = card.outcome ? stored.text(card.outcome) : "";
  const result = card.status === "done" ? card.presentation : undefined;
  const resultSummary = result ? (validActionResultSummaryRef(result.summary_text) ? stored.text(result.summary_text) : result.summary) : "";
  const dismiss = { id: "dismiss", label: say("workbench.assistant-card-view.dismiss") };
  // An unconfirmed outcome is never run again as it stands; once the person has checked at the owner's, they put the card away.
  const actions = open ? [{ id: "run", label: card.status === "failed" ? say("workbench.assistant-card-view.try-again", { title: card.title }) : card.title, variant: "primary" as const }, dismiss]
    : card.status === "unknown" ? [dismiss] : [];
  const origin = card.from ? say("workbench.assistant-card-view.title-page", { title: card.from.title || card.from.surface })
    + (card.source_object?.title ? ` · ${say("workbench.assistant-card-view.selected-title", { title: card.source_object.title })}` : "") : "";
  const adoption = card.capability_id === automationAdoptionActions.adopt.capability_id;
  return {
    id: card.card_id, kicker: open ? say("workbench.assistant-card-view.ready-run") : say("workbench.assistant-card-view.action"), state: CARD_RING[card.status], title: card.title,
    // The badge names one of the five effects. A value outside them (a card stored before 113 W1-d held `write` or `irreversible`; the
    // development Home is rebuilt, not migrated) draws no badge rather than a blank word; running the card reads the action's own effect anyway.
    ...(Object.hasOwn(EFFECT, card.effect) ? { badge: { label: say(EFFECT[card.effect]), tone: isIrreversible(card.effect) ? "failed" as const : "quiet" as const, state: null } } : {}),
    target: cardTarget(card, say), ...(origin ? { about: origin } : {}), impact: card.summary,
    ...(editable.length ? { fields: editable.map(field => cardField(field, asked(field.key), say, zone)) } : {}),
    // The buttons come after everything that would run: under the exact values when there are any, else under the fields.
    ...(shown.length ? { preview: { title: say("workbench.assistant-card-view.what-will-be-used"), rows: shown.map((field): [string, string] => [asked(field.key) ?? field.label, field.value]), ...(actions.length ? { actions } : {}) } }
      : actions.length ? { actions } : {}),
    ...((state && !open) || outcome ? { status: { text: state && outcome ? say("workbench.assistant-card-view.outcome", { state: say(STATUS[card.status]!), outcome }) : state ? say(STATUS[card.status]!) : outcome, busy: card.status === "running",
      ...(card.status === "failed" ? { tone: "failed" as const } : ["unknown", "stale", "needs-input"].includes(card.status) ? { tone: "waiting" as const } : {}) } } : {}),
    ...(result ? { result: { title: result.title ?? resultSummary, body: result.text ?? "",
      ...(result.truncated ? { note: say("common.model.answer-truncated") } : {}),
      ...(result.link ? { actions: [{ id: "result", label: validActionResultLinkRef(result.link.label_text) ? stored.text(result.link.label_text) : adoption ? say("workbench.automation-adoption.open-kit") : result.link.label,
        href: result.link.href, variant: "primary" as const, press: CARD_RESULT_OPEN,
        // 继续接入 names what the settings must make true, so the way back waits for it (specs/draft-and-return §4, R4): never read from the address.
        ...(!adoption && result.pending_connection ? { return_setup: result.pending_connection.authorization_id } : {}) }] } : {}) } } : {}),
    ...(card.status === "stale" && redo ? { recovery: [{ id: "redo", label: say("workbench.assistant-card-view.ask-assistant-prepare-again-latest-state") }] } : {}),
  };
}

/** The Assistant additionally binds its own adoption dialog and connection area. */
export function assistantCardHtml(...args: Parameters<typeof assistantCardView>): string {
  const [card, say] = args, view = assistantCardView(...args);
  const result = card.status === "done" ? card.presentation : undefined;
  // A result that left a connection to finish gets the platform's connection card under it (ASC-69); the page fills it from the
  // request's real state, and until then, or when it cannot be drawn, the result's own 「继续接入」 link stays the way on.
  const pending = result?.pending_connection ? '<div class="mw-platform-area connection-need-area assistant-connection-need" data-assistant-connection hidden></div>' : "";
  const confirm = card.capability_id === automationAdoptionActions.adopt.capability_id && canPrepare(card);
  return renderInteractionOperation(view) + (confirm ? adoptionConfirmation(card, say) : "") + pending;
}

function adoptionConfirmation(card: AssistantCard, say: (text: string, values?: Record<string, string | number>) => string): string {
  const title = say("workbench.automation-adoption.review-title");
  return `<div data-assistant-adoption-confirm hidden>${renderInteractionOperation({
    id: `${card.card_id}-confirm`, kicker: "", title, target: cardTarget(card, say),
    preview: { title: say("workbench.automation-adoption.review-changes"), rows: card.fields.map(field => [field.label, ""]),
      actions: [{ id: "edit-adoption", label: say("common.control.back") },
        { id: "confirm-adoption", label: say("common.control.confirm"), variant: "primary" }] },
  })}</div>`;
}
