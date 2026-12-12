import { agentHostCapabilities as agent, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingDraft } from "./drafts.js";
import { CODING_SESSION_TITLE } from "./prompts.js";
import { codingActions, type CodingBeforeWrite } from "./route-entry.js";
import { readRound, roundTask, saveRound, withRound } from "./rounds.js";
import type { CodingActivation } from "./route-activation.js";
import type { CodingExecution } from "./routes.js";
import { DEFAULT_SESSION_TITLE } from "./session-title.js";
import { tellSessionChanged } from "./session-notice.js";

const SESSION_TITLE_OUTPUT = {
  name: "coding_session_title",
  schema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string", pattern: "\\S" } } },
};

/**
 * A session still under its untitled marker gets a title the model writes from the person's first request (decision 91): the
 * request stays whole where it is and is never cut into a title. A session the person already named keeps its name, and so does
 * one renamed while the model wrote: the rename lands only if the marker is still there in the write's own transaction, and only
 * after `beforeWrite` passed. Coding asks once a round has started, whoever started it (the page, a queued round, a delegation's first
 * round), from that round's follower (start-round.ts). A failure leaves the marker, which the person can rename, and the next round
 * asks again.
 */
export async function nameUntitledSession(a: CodingActivation, execution: CodingExecution, sessionId: string, run: AgentRunRef,
  model: { provider_id: string; model_id: string } | null, beforeWrite: CodingBeforeWrite): Promise<void> {
  const record = execution.sessions.get(a.projectId, sessionId);
  if (record.title !== DEFAULT_SESSION_TITLE || !record.runtime_session_id) return;
  const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, actions = codingActions(a.context, beforeWrite);
  const first = (await actions.invoke(agent.readSession, [session])).runs[0];
  if (!first) return;
  const words = roundTask(withRound(a.context, await actions.invoke(agent.readRun, [session, first]))).trim();
  if (!words) return;
  const drafted = await codingDraft(a.context, { purpose: "Name this coding conversation", prompt: CODING_SESSION_TITLE.prompt_id, output: SESSION_TITLE_OUTPUT, material: words,
    ...(model ? { model_selection: model } : {}) }, beforeWrite);
  if (drafted.json_invalid) {
    // A title attempt belongs to the round that asked, including a retry in a later round.
    await beforeWrite();
    beforeWrite.assert_current();
    const storage = a.context.services!.storage!;
    const round = readRound(storage, run)!; // The follower starts only once this round's receipt is saved.
    saveRound(storage, run, { ...round, title_draft_reply: drafted.text, title_draft_truncated: drafted.truncated });
    tellSessionChanged(a.context, sessionId);
    return;
  }
  const title = (drafted.value as { title: string }).title.trim();
  await execution.sessions.rename(beforeWrite, a.projectId, sessionId, title, new Date().toISOString(), DEFAULT_SESSION_TITLE);
}
