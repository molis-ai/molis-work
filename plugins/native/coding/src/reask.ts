import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, planTextMaterial, type AgentRunView, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { questionDraftMaterial } from "@molis-ai/molis-work-plugin-sdk";
import type { CodingSessionRecord } from "./store.js";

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
  return { reference, material: planTextMaterial({ material_id: `reask-${pendingId}`, title, text }) };
}
