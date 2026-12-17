import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities as agent, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sessionState, type CodingSessionState } from "./projection.js";
import type { CodingActivation } from "./route-activation.js";
import type { CodingExecution } from "./routes.js";
import type { CodingBeforeWrite } from "./route-entry.js";
import { codingActions } from "./route-entry.js";
import { nextUpdatedAt, type CodingSessionRecord } from "./store.js";
import { codingStoreErrors } from "./store-errors.js";

const errors = defineErrorCodes("coding", { lifecycle_conflict: "conflict", lifecycle_incomplete: "conflict" });

/** One Coding owner command: keep its original mapping and busy guard through both existing writers. */
export async function changeCodingSessionLifecycle(a: CodingActivation, execution: CodingExecution, record: CodingSessionRecord,
  archived: boolean, beforeWrite: CodingBeforeWrite): Promise<CodingSessionRecord> {
  const { projectId, busy } = a, api = codingActions(a.context, beforeWrite);
  let expected = record;
  let settledState: CodingSessionState | undefined;
  const current = (): CodingSessionRecord => {
    beforeWrite.assert_current();
    const now = execution.sessions.get(projectId, record.session_id);
    // Passive projection (`follow` or the 5s `observe` job) may catch `state` up to the terminal state
    // already confirmed by `agent.readSession` without advancing `updated_at` or changing ownership.
    // Any business write (new round, rename, goal, intent, queue, concurrent archive/restore) or
    // transition into an active/reconciling state still conflicts.
    const stateMatches = now.state === expected.state || (settledState !== undefined && now.state === settledState);
    if (busy.has(record.session_id) || now.runtime_id !== expected.runtime_id || now.runtime_session_id !== expected.runtime_session_id
      || now.updated_at !== expected.updated_at || now.archived !== expected.archived || !stateMatches) {
      throw errors.lifecycle_conflict("Session changed during archive or restore", { key: "coding.session.lifecycle-conflict" });
    }
    return now;
  };
  current();
  const session = record.runtime_session_id ? { runtime_id: record.runtime_id, session_id: record.runtime_session_id } : undefined;
  let executionArchived: boolean | undefined;
  if (session) {
    const view = await api.invoke(agent.readSession, [session]);
    if (view.checkpoint_busy || view.recovery || view.latest_run && !isTerminalAgentPhase(view.latest_run.phase)) {
      throw errors.lifecycle_conflict("Session has active or unsettled work", { key: "coding.server.stop-before-archive" });
    }
    settledState = view.latest_run ? sessionState(view.latest_run) : "idle";
    executionArchived = (await api.invoke(agent.readSessionLifecycle, [session])).state === "archived";
    current();
  }
  // Both halves already there (or no execution session to change): a repeat is refused, as the store refuses it, never a silent success.
  // Only a change left half done gets through, so a later request can finish the other half.
  if (record.archived === archived && (!session || executionArchived === archived)) throw codingStoreErrors.session_unknown("Session already has the requested archive state", { key: archived ? "coding.error.already-archived" : "coding.error.not-archived" });
  try {
    const control = { beforeEffect: async () => { await beforeWrite(); current(); }, assert_authority_current: current };
    // The execution session changes first both ways, so the business record is listed again (and read by Search and Knowledge) only
    // once its execution session is restored: a read that overlaps the SDK's own restore is refused as "changed while read".
    if (archived && session) {
      await api.invoke(agent.endSessionWork, [session], control);
      if (!executionArchived) await api.invoke(agent.archiveSession, [session], control);
    }
    if (!archived && session && executionArchived) await api.invoke(agent.unarchiveSession, [session], control);
    current();
    // A later request finishing the other half finds the business record already there; the store refuses a repeat write.
    if (expected.archived !== archived) expected = await execution.sessions.archive(beforeWrite, projectId, record.session_id, nextUpdatedAt(expected.updated_at), current, archived);
    return current();
  } catch (error) {
    // Keep both durable facts. A later explicit request may finish either action; there is no inverse write here.
    if (error instanceof ActionError && ["actions.cancelled", "actions.forbidden", "actions.plugin_permission"].includes(error.code)) throw error;
    const business = execution.sessions.get(projectId, record.session_id).archived;
    const sdk = session ? await api.invoke(agent.readSessionLifecycle, [session]).catch(() => null) : null;
    if (session && (sdk === null || business !== (sdk.state === "archived"))) {
      throw errors.lifecycle_incomplete("Session lifecycle change is incomplete",
        { key: archived ? "coding.session.archive-incomplete" : "coding.session.restore-incomplete" },
        { lifecycle: { business: business ? "archived" : "active", execution: sdk?.state ?? null } });
    }
    throw error;
  }
}
