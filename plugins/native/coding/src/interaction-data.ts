import { type AgentSubagentConversation, isTerminalAgentPhase, agentHostCapabilities as agent, planTextMaterial, type AgentRunView, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginInteractionClient, PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { actionCardView, type ActionCard, questionDraftMaterial } from "@molis-ai/molis-work-plugin-sdk";
import { catalogLabels, codingErrors } from "./words.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillPick } from "@molis-ai/molis-work-contracts/services/skills";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CodingSessionRecord } from "./store.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { activeLeafSteps } from "./active-steps.js";
import { roundTaskText, type CodingRunView } from "./rounds.js";

type SkillFacts = { ref?: { run_id?: string }; frozen?: { skills?: Array<{ ref: SkillSelection; name: string; origin: string; named: boolean }> }; skill_reads?: Array<{ ref: SkillSelection; name: string }> };

/**
 * The Skills one round used (SKL-11): the catalog Skills it was started with (the person's choice for it), then those it read of its
 * own choice, from the Agent Host's record of its catalog reads. The role's own Skills are part of the role, not a pick.
 */
export function roundSkillPicks(run: SkillFacts, label = catalogLabels([])): SkillPick[] {
  const named = (run.frozen?.skills ?? []).filter(skill => skill.origin === "catalog").map(skill => ({ ref: skill.ref, name: label(skill), picked: "named" as const }));
  const keys = new Set(named.map(pick => skillSelectionKey(pick.ref)));
  return [...named, ...(run.skill_reads ?? []).filter(read => !keys.has(skillSelectionKey(read.ref))).map(read => ({ ref: read.ref, name: label(read), picked: "auto" as const }))];
}

type RoundsBody = { runs?: Array<{ ref: { run_id: string }; phase: string } & SkillFacts & { turns?: unknown; awaiting_input?: AgentPendingQuestion[]; cards?: Array<ActionCard & { run_id?: string }> }> };

/** Attach display data only to full page reads, after the action computed its fingerprint. */
export async function codingInteractionData<T>(body: T, interaction: PluginInteractionClient | undefined,
  listSkills?: () => Promise<readonly Pick<SkillPick, "ref" | "name">[]>): Promise<T> {
  const waited = (body as { version?: string; view?: AgentSubagentConversation } | undefined);
  const child = waited?.version && waited.view ? waited.view : body as AgentSubagentConversation | undefined;
  if (interaction && child?.child && Array.isArray(child.questions)) await Promise.all(child.questions.map(async question => {
    Object.assign(question, { view: await interaction.question(question) });
  }));
  const page = body as RoundsBody | undefined;
  if (!interaction || !Array.isArray(page?.runs)) return body;
  const needsNames = page.runs.some(run => Array.isArray(run.turns) && (run.skill_reads?.length || run.frozen?.skills?.some(skill => skill.origin === "catalog")));
  const label = catalogLabels(needsNames && listSkills ? await listSkills() : []);
  await Promise.all(page.runs.map(async run => {
    // Recovery reports also list runs, but carry receipt facts rather than turns.
    if (!Array.isArray(run.turns) || !Array.isArray(run.awaiting_input)) return;
    const questions = run.awaiting_input, cards = run.cards ?? [], views = cards.map(card => actionCardView(card));
    const [questionViews, cardViews, next] = await Promise.all([
      // The same question card the Assistant shows; Coding's page restores its own drafts into it.
      Promise.all(questions.map(question => interaction.question(question, { reask: true }))),
      // Coding keeps its cards and runs them; the platform only prepares their labels and controls.
      Promise.all(views.map(view => interaction.card(view))),
      // What follows a round is on its own card, right above the row, and said there alone.
      interaction.nextSteps({ questions, cards: views, finished: isTerminalAgentPhase(run.phase), follow_ups: [] }),
    ]);
    questions.forEach((question, index) => Object.assign(question, { view: questionViews[index] }));
    cards.forEach((card, index) => Object.assign(card, { view: cardViews[index] }));
    const picks = roundSkillPicks(run, label);
    // The Skills the round used (SKL-11). A round that used none says nothing (POLISH-19), as the Assistant's.
    Object.assign(run, { next_steps: next, ...(picks.length ? { skill_picks: picks } : {}) });
  }));
  return body;
}

// Merged from reask.ts
export interface ReaskRef {
  readonly run_id: string;
  readonly pending_id: string;
  readonly pending_revision: number | null;
}

export const codingReaskErrors = defineErrorCodes("coding", {
  reask_invalid: "invalid",
  reask_not_this_session: "forbidden",
  reask_question_open: "conflict",
  reask_question_gone: "not_found",
});

/**
 * 「请 AI 重新问」 on one of Coding's closed question cards (specs/ai-interaction-experience D5): a new round of this session
 * starts with the question and the person's draft as one marked material, built the same way as the Assistant's.
 *
 * The page names only which question (`reask: { run_id, pending_id }`); everything else the Host reads itself. The run
 * must be one of this session's (the session is the project's, picked by the route; the round is the caller's, from the
 * call context), and the question one that can no longer be answered: an open question is answered, not asked again.
 * The draft is the one the page kept for that question, never words the request carries.
 */
export async function reaskMaterial(drafts: Readonly<Record<string, unknown>>, record: CodingSessionRecord, reask: unknown, actions: PluginActionClient):
  Promise<{ reference: ReaskRef; material: AgentTextMaterial }> {
  const { run_id: runId, pending_id: pendingId, pending_revision } =
    (reask && typeof reask === "object" && !Array.isArray(reask) ? reask : {}) as Partial<ReaskRef>;
  if (typeof runId !== "string" || !runId || runId.length > 200 || typeof pendingId !== "string" || !pendingId || pendingId.length > 200) {
    throw codingReaskErrors.reask_invalid("Missing or invalid reask reference", { key: "common.error.invalid" });
  }
  if (!record.runtime_session_id) throw codingReaskErrors.reask_not_this_session("Question does not belong to the session", { key: "coding.error.question-elsewhere" });
  const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
  const runs = (await actions.invoke(agent.readSession, [session])).runs;
  if (!runs.some(ref => ref.run_id === runId)) throw codingReaskErrors.reask_not_this_session("Question does not belong to the session", { key: "coding.error.question-elsewhere" });
  const run: AgentRunView = await actions.invoke(agent.readRun, [session, { session_id: session.session_id, run_id: runId }]);
  const question = run.awaiting_input.find(item => item.pending_id === pendingId);
  if (!question || pending_revision !== undefined && pending_revision !== (question.pending_revision ?? null)) throw codingReaskErrors.reask_question_gone("Question is missing or its revision has changed", { key: "coding.error.question-gone" });
  if (question.answerable !== false) throw codingReaskErrors.reask_question_open("Question still accepts answers", { key: "coding.error.question-open" });
  const reference = { run_id: runId, pending_id: pendingId, pending_revision: question.pending_revision ?? null };
  const { title, text } = questionDraftMaterial(question, drafts[JSON.stringify([runId, pendingId, question.pending_revision])]);
  // The answers in it were never sent, so they are this round's alone.
  return { reference, material: planTextMaterial({ material_id: `reask-${pendingId}`, title, text, this_round_only: true }) };
}

// Merged from continuation.ts
/**
 * Continuing an unfinished round from where it stopped: whether this round may go on, the way it goes on, and the line the
 * new round shows for it. What the stopped round did is not Coding's to state: the new round is started with `resume:
 * "from-stop"` and the Agent Host gives it its own record of that round (agent-host continuation-facts.ts). Its task stays
 * the person's original task, as Coding recorded it when that round started (rounds.ts).
 */

/** The intent a role was started with; parallel rounds carry assignments a continuation cannot re-derive. */
const INTENT_BY_ROLE: Record<string, string> = {
  builder: "execute", writer: "edit", reader: "discuss", planner: "plan", reviewer: "review",
  // A parallel round goes on with its own subtasks; the Host's record lists the finished ones so they are not sent again.
  writers: "parallel",
};

interface ContinuationInput {
  /** 1-based position of the round in its session. */
  number: number;
  run: CodingRunView;
  /** The round ran a confirmed plan whose graph still has steps to do; it continues on that same graph. */
  plan_unfinished?: boolean;
}

export function codingContinuation(input: ContinuationInput): { intent: string; line: string } {
  const { run } = input;
  const left = activeLeafSteps(run.step_board?.nodes ?? []).filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state)).length;
  if (!(["failed", "stopped", "cancelled"].includes(run.phase) || run.phase === "completed" && input.plan_unfinished && left)) {
    throw run.phase === "completed"
      ? codingErrors.invalid("Cannot resume a completed round", { key: "coding.server.continue-already-done" })
      : codingErrors.invalid("Cannot resume an active round", { key: "coding.server.continue-not-ended" });
  }
  const intent = INTENT_BY_ROLE[run.frozen.role_id];
  if (!intent) throw codingErrors.invalid("Round mode does not support resuming", { key: "coding.server.continue-unsupported-mode" });
  if (!roundTaskText(run).text.trim()) throw codingErrors.invalid("Original task is missing", { key: "coding.server.continue-missing-task" });
  const state = run.phase === "completed" ? tryUiText("coding.round.plan-left", { count: left })
    : run.phase === "stopped" ? tryUiText("coding.round.stopped") : run.phase === "cancelled" ? tryUiText("coding.resume.cancelled")
    : run.stop_category === "interrupted" ? tryUiText("coding.resume.interrupted") : tryUiText("coding.round.failed");
  const line = tryUiText("coding.resume.line", { number: input.number, state: state ?? run.phase }) ?? `#${input.number} · ${run.phase}`;
  return { intent, line };
}
