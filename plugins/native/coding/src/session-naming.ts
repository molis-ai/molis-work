import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingDraft } from "./drafts.js";
import { CODING_SESSION_TITLE } from "./prompts.js";
import { codingActions, type CodingBeforeWrite } from "./route-entry.js";
import { roundTask, withRound } from "./rounds.js";
import type { CodingActivation } from "./route-activation.js";
import type { CodingExecution } from "./routes.js";
import { DEFAULT_SESSION_TITLE } from "./session-title.js";
import type { CodingSessionRecord } from "./store.js";

/** The longest title the session's title field takes by hand (renaming, delegating): a longer one the model writes is no title. */
const TITLE_FIELD_CHARS = 200;

/**
 * The title the model wrote, read from the structured answer its instruction asks for: one JSON object, `{"title": "..."}`
 * (`prompts/coding.session-title.en.md`). The draft action returns text only, so the object is the reply's own outermost braces;
 * an answer that is not such an object, or whose title is empty or does not fit the title field, names nothing. Nothing is cut out
 * of free prose: what the model said is used as its `title` field, or not at all.
 */
export function draftedSessionTitle(reply: string): string | null {
  const from = reply.indexOf("{"), to = reply.lastIndexOf("}");
  if (from < 0 || to < from) return null;
  let value: unknown;
  try { value = JSON.parse(reply.slice(from, to + 1)); } catch { return null; }
  const title = value && typeof value === "object" && !Array.isArray(value) ? (value as { title?: unknown }).title : undefined;
  if (typeof title !== "string") return null;
  const trimmed = title.trim();
  return trimmed && trimmed.length <= TITLE_FIELD_CHARS ? trimmed : null;
}

/**
 * A session still under its untitled marker gets a title the model writes from the person's first request (decision 91): the
 * request stays whole where it is and is never cut into a title. A session the person already named keeps its name, and so does
 * one renamed while the model wrote: the rename lands only if the marker is still there in the write's own transaction, and only
 * after `beforeWrite` passed. Coding asks once a round has started, whoever started it (the page, a queued round, a delegation's first
 * round), from that round's follower (start-round.ts). A failure leaves the marker, which the person can rename, and the next round
 * asks again.
 */
export async function nameUntitledSession(a: CodingActivation, execution: CodingExecution, sessionId: string,
  model: { provider_id: string; model_id: string } | null, beforeWrite: CodingBeforeWrite): Promise<CodingSessionRecord | null> {
  const record = execution.sessions.get(a.projectId, sessionId);
  if (record.title !== DEFAULT_SESSION_TITLE || !record.runtime_session_id) return null;
  const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, actions = codingActions(a.context, beforeWrite);
  const first = (await actions.invoke(agent.readSession, [session])).runs[0];
  if (!first) return null;
  const words = roundTask(withRound(a.context, await actions.invoke(agent.readRun, [session, first]))).trim();
  if (!words) return null;
  const drafted = await codingDraft(a.context, { purpose: "Name this coding conversation", prompt: CODING_SESSION_TITLE.prompt_id, material: words,
    ...(model ? { model_selection: model } : {}) }, beforeWrite);
  const title = draftedSessionTitle(drafted.text);
  if (!title) return null;
  const named = await execution.sessions.rename(beforeWrite, a.projectId, sessionId, title, new Date().toISOString(), DEFAULT_SESSION_TITLE);
  return named.title === title ? named : null;
}
