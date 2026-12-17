import { folderQuestion } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { InteractionNextStep } from "@molis-ai/molis-work-contracts/platform/ui";
import type { InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { renderInteractionNextSteps } from "@molis-ai/molis-work-design-system";
import type { AssistantCard, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantTextHtml, assistantReviewHtml, readAssistantReviewWords } from "@molis-ai/molis-work-app-workbench";
import { escapeHtml, renderSkillLine, say as uiSay } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentQuestionHtml } from "../agent-question-card.js";
import { interactionNextSteps, type NextStep, type NextStepSay } from "../agent-next-steps.js";
import { composerQuestion } from "./assistant-inputs.js";
import { assistantOutcomeSteps } from "./assistant-outcome.js";
import { deliveryNote, deliveryNoteHtml, type DeliveryNote } from "./assistant-delivery.js";
import { assistantReviewDisplay } from "./assistant-review-words.js";
import { activeLocale } from "../web-locale.js";

/**
 * A reply's text drawn as HTML, by language, the work's objects and the text itself (B-08): every read of a view drew every reply
 * of every round again. Without a request language the text is drawn each time. The cache's own memory floor, not a limit on
 * replies: what it keeps (keys and HTML together) stays under this many characters, the longest-unused going first; a reply larger
 * than all of it is drawn and not kept.
 */
const DRAWN_TEXT_CHARS = 4 * 1024 * 1024;
const drawnText = new Map<string, string>();
let drawnChars = 0;
function replyHtml(text: string, objects: AssistantWorkView["objects"], objectsKey: string, say: (text: string, values?: Record<string, string | number>) => string): string {
  const locale = activeLocale();
  if (!locale) return assistantTextHtml(text, objects, say);
  const key = `${locale}\0${objectsKey}\0${text}`;
  const drawn = drawnText.get(key);
  if (drawn !== undefined) {
    drawnText.delete(key);
    drawnText.set(key, drawn);
    return drawn;
  }
  const html = assistantTextHtml(text, objects, say);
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
  "peer-update": "workbench.subtask-conversation.notice.peer-update",
  "task-unavailable": "workbench.subtask-conversation.notice.task-unavailable",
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
  // What else waits on the person in this work: a round whose outcome must be checked, a sub-task it handed out.
  const elsewhere: NextStep<NextWord>[] = [
    ...(view.work.state === "needs-check" ? [{ id: "check", label: copy("workbench.assistant-view-html.check"), source: copy("workbench.assistant-view-html.turn-s-outcome-needs-checking"), primary: false, waiting: true, waitingLabel: waiting }] : []),
    ...(view.delegated ?? []).filter(child => !child.taken_back && (child.state === "waiting-input" || child.state === "waiting-review" || child.state === "needs-check")).slice(0, 1)
      .map(child => ({ id: `work:${child.work_id}`, label: copy("workbench.assistant-view-html.open-sub-task-waiting"), source: child.title, primary: false, waiting: true, waitingLabel: waiting })),
  ];
  // A restored answer belongs to the person. The strip may focus its card, never submit a replacement.
  const waitingQuestions = view.rounds.flatMap(round => round.awaiting_input)
    .map(question => Object.hasOwn(drafts, question.pending_id) ? { ...question, answerable: false } : question);
  const steps = interactionNextSteps(waitingQuestions, view.cards,
    view.reviews.map(review => ({ review_id: review.review_id, title: readAssistantReviewWords(assistantReviewDisplay(review)?.summary ?? [review.summary], uiSay.text) })),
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
 * each waiting question with the person's half-written answer (and whether words from the composer answer it or go into its draft), each card, text, review, the next steps above the input, and the delivery note.
 * Read by the Assistant's own page; the records themselves are unchanged.
 */
export function drawAssistantReply(body: unknown, ports: { say: (text: string, values?: Record<string, string | number>) => string; drafts(workId: string): Record<string, InteractionValues>; card(card: AssistantCard): string }): void {
  const child = (body as { conversation?: AgentSubagentConversation } | null)?.conversation;
  if (child) for (const question of child.questions) Object.assign(question, { html: agentQuestionHtml(question, ports.say) });
  const drawCard = (card: AssistantCard) => Object.assign(card, { html: ports.card(card) });
  for (const candidate of [body, (body as { view?: unknown } | null)?.view]) {
    if (isView(candidate)) {
      const drafts = ports.drafts(candidate.work.work_id);
      for (const round of candidate.rounds) {
        const words = composerQuestion(round.awaiting_input.filter(item => !folderQuestion(item.questions)));
        // A closed question is asked again by a new round of the Assistant's own; an executor plugin's work has questions of the plugin's own.
        const reask = candidate.work.executor.kind !== "plugin";
        for (const question of round.awaiting_input) Object.assign(question, { html: agentQuestionHtml(question, ports.say, drafts[question.pending_id], undefined, reask), ...(question !== words?.question ? {} : words.field ? { draft_from_composer: words.field } : { from_composer: true }) });
      }
      // The Skills each round used, one line with its reply (SKL-11). A round that used none says nothing (POLISH-19): a Skill for
      // the next round is chosen from the input's own menu. The page opens the shell's panel from the line's buttons.
      for (const round of candidate.rounds) {
        if (round.skills?.length) Object.assign(round, { skills_html: renderSkillLine({ picks: round.skills, round: round.run_id, words: {
          used: ports.say("workbench.skill-picks.used"), auto: ports.say("workbench.skill-picks.auto"), named: ports.say("workbench.skill-picks.named"),
          none: ports.say("workbench.skill-picks.none"), choose: ports.say("workbench.skill-picks.choose") } }) });
      }
      const objectsKey = JSON.stringify(candidate.objects);
      for (const round of candidate.rounds) for (const turn of round.turns) {
        if (turn.kind === "notice" && !turn.text && turn.notice) turn.text = ports.say(NOTICE[turn.notice]);
        if (turn.kind === "assistant") Object.assign(turn, { html: replyHtml(turn.text, candidate.objects, objectsKey, ports.say) });
      }
      for (const review of candidate.reviews) Object.assign(review, { html: assistantReviewHtml(review, ports.say, assistantReviewDisplay(review)) });
      candidate.cards.forEach(drawCard);
      // The work's delivery note (receipts 3e-2a), worked out once for the row's outcome step and for the note itself: drawn here, placed after the rounds by the page; empty when there is none.
      const note = deliveryNote(candidate);
      Object.assign(candidate, assistantStepRow(candidate, ports.say, note, drafts), { delivery_html: note ? deliveryNoteHtml(note, ports.say) : "" });
    }
  }
  const card = isCard(body) ? body : (body as { card?: unknown } | null)?.card;
  if (isCard(card)) drawCard(card);
}
