import { questionDraftMaterial } from "@molis-ai/molis-work-plugin-sdk";
import { AGENT_QUESTION_UNAVAILABLE_KEYS, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantErrors } from "./assistant-errors.js";
import type { StoredWork } from "./assistant-store.js";

/**
 * 「请 AI 重新问」 on one of the Assistant's closed question cards (specs/ai-interaction-experience D5): the person's Send
 * names the question (`reask: { run_id, pending_id }`), and the round carries one material that states only facts: the
 * question, why it ended, and the draft the person wrote but did not send.
 * The page names only which question; the Host reads it from the work's own run, and the draft from the work, so a page
 * cannot hand the model words of its own as "the draft". Only a question that can no longer be answered is asked again:
 * an open one is answered, not re-asked. An executor plugin's work has questions of the plugin's own, asked again on its page.
 */
export async function reaskMaterial(work: StoredWork, reask: unknown, rounds: readonly { run_id: string | null }[],
  runtime: { read(ref: { session_id: string; run_id: string }): Promise<{ awaiting_input: readonly AgentPendingQuestion[] }> }): Promise<AssistantMaterial> {
  const { run_id: runId, pending_id: pendingId } = (reask && typeof reask === "object" ? reask : {}) as { run_id?: unknown; pending_id?: unknown };
  if (typeof runId !== "string" || typeof pendingId !== "string" || work.executor.kind === "plugin") throw assistantErrors.invalid("Reask requires the original question", { key: "common.error.invalid" });
  if (!work.session_id || !rounds.some(round => round.run_id === runId)) throw assistantErrors.scope("Question belongs to another work", { key: "workbench.assistant.error.question-scope" });
  const question = (await runtime.read({ session_id: work.session_id, run_id: runId })).awaiting_input.find(item => item.pending_id === pendingId);
  if (!question) throw assistantErrors.stale("Question no longer exists", { key: "workbench.assistant.error.question-gone" });
  if (question.answerable !== false) throw assistantErrors.state("Question is still open", { key: "workbench.assistant.error.question-open" });
  if (question.unavailable_code !== "closed") throw assistantErrors.state("The original question is not confirmed closed", { key: AGENT_QUESTION_UNAVAILABLE_KEYS[question.unavailable_code ?? "unreadable"] });
  const { title, text } = questionDraftMaterial(question, work.question_drafts?.[pendingId]);
  return { material_id: `reask-${pendingId}`.slice(0, 80), kind: "text", title, explicit: true, text, draft: true };
}
