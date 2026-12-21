import type { AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { InteractionNextStep } from "@molis-ai/molis-work-contracts/platform/ui";
import type { InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { renderInteractionNextSteps } from "@molis-ai/molis-work-design-system";
import type { AssistantCard, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantTextHtml, assistantReviewHtml } from "@molis-ai/molis-work-app-workbench";
import { agentHostNoticeText, isAgentPeerNotice, readReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, renderSkillLine, say as uiSay } from "@molis-ai/molis-work-plugin-sdk/ui";
import { factualQuestion } from "@molis-ai/molis-work-service-agent-host";
import { agentQuestionHtml } from "../agent-question-card.js";
import { interactionNextSteps, type NextStep, type NextStepSay } from "../agent-next-steps.js";
import { assistantOutcomeSteps } from "./assistant-outcome.js";
import { deliveryNote, deliveryNoteHtml, type DeliveryNote } from "./assistant-delivery.js";
import { assistantReviewDisplay } from "./assistant-review-words.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";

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
    .filter(question => question.answerable !== false)
    .map(question => Object.hasOwn(drafts, question.pending_id) ? { ...question, answerable: false } : question);
  const steps = interactionNextSteps(waitingQuestions, view.cards,
    view.reviews.map(review => ({ review_id: review.review_id, title: readReviewWords(assistantReviewDisplay(review)?.summary ?? [review.summary], uiSay.text) })),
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
  const view = body as { conversation?: AgentSubagentConversation; work_id?: string } | null;
  const child = view?.conversation;
  if (child) for (const question of child.questions) {
    const owner = view?.work_id && factualQuestion(question, child.child.parent_run.session_id) ? view.work_id : undefined;
    Object.assign(question, { html: agentQuestionHtml(question, ports.say, owner ? ports.drafts(owner)[question.pending_id] : undefined),
      ...(owner && { shared_draft: true }) });
  }
  const drawCard = (card: AssistantCard) => Object.assign(card, { html: ports.card(card) });
  for (const candidate of [body, (body as { view?: unknown } | null)?.view]) {
    if (isView(candidate)) {
      const drafts = { ...ports.drafts(candidate.work.work_id) };
      for (const round of candidate.rounds) for (const question of round.awaiting_input) {
        if (!question.delegated_from) continue;
        const draft = ports.drafts(question.delegated_from.work_id)[question.pending_id];
        if (draft) drafts[question.pending_id] = draft;
      }
      drawAssistantRounds(candidate.rounds, candidate.objects, ports.say, drafts, candidate.work.executor.kind !== "plugin");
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

/** Every page uses the same renderer. Object buttons index one snapshot's
 * object list, so a page without that list renders those names as text. */
export function drawAssistantRounds(rounds: AssistantWorkView["rounds"], objects: AssistantWorkView["objects"],
  say: Parameters<typeof replyHtml>[3], drafts: Record<string, InteractionValues>, reask: boolean) {
  const objectsKey = JSON.stringify(objects);
  for (const round of rounds) {
    for (const question of round.awaiting_input) Object.assign(question, {
      html: agentQuestionHtml(question, say, drafts[question.pending_id], undefined, reask && question.unavailable_code === "closed"),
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
