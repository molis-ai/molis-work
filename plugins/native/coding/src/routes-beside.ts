import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_CONVERSATION_EXPORT_FORMATS, agentConversationActions, type AgentConversationExportFormat } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentHostCapabilities as agent, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type CodingActivation, selected } from "./route-activation.js";
import { bodyOf, codingActions } from "./route-entry.js";
import { savedConfiguration } from "./run-inputs.js";
import type { CodingSessionRecord } from "./store.js";
import { codingErrors, sessionTitleFor, type CodingForkOrigin } from "./words.js";

/** What the person does beside a conversation, on its page: branch off it, ask about it without a trace, take a copy of it. It goes on as it was. */

const errors = defineErrorCodes("coding", { fork_archived: "conflict", nothing_finished: "invalid" });

/** What the person set for the conversation and keeps for its branch. Its draft, its picked materials, its priority and its token reminder stay with it. */
const KEPT = ["mcp-sources", "skills", "character", "character-skills", "goal-context"] as const;

const nothingFinished = () => errors.nothing_finished("Session has no finished round", { key: "coding.server.nothing-finished" });
const runtimeSession = ({ runtime_id, runtime_session_id }: CodingSessionRecord) => {
  if (!runtime_session_id) throw nothingFinished();
  return { runtime_id, session_id: runtime_session_id };
};
const asked = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function forkRoute(a: CodingActivation): PluginRouteBinding {
  const { context, projectId } = a;
  return a.route("coding.fork-session", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), { run_id } = bodyOf(request);
    if (record.archived) throw errors.fork_archived("Cannot branch off an archived session", { key: "coding.server.archived-fork" });
    if (run_id !== undefined && !asked(run_id)) throw codingErrors.invalid("Invalid round to branch after", { key: "common.error.invalid" });
    const session = runtimeSession(record), actions = codingActions(context, beforeWrite);
    const { runs, latest_run, forked_from } = await actions.invoke(agent.readSession, [session]);
    // A round that is still on is not carried over: with nothing before it there is nothing to branch off.
    if (!forked_from?.run && runs.length <= (latest_run && !isTerminalAgentPhase(latest_run.phase) ? 1 : 0)) throw nothingFinished();
    const branch = await actions.invoke(agentConversationActions.fork, { session, ...(run_id === undefined ? {} : { run_id }) });
    const made = await execution.sessions.branch(beforeWrite, projectId, record.session_id, { session_id: crypto.randomUUID(), runtime_session_id: branch.session_id, at: new Date().toISOString() });
    await beforeWrite(); beforeWrite.assert_current();
    const storage = context.services!.storage!;
    for (const key of KEPT) { const saved = storage.get(`${key}:${record.session_id}`); if (saved !== null && saved !== undefined) storage.set(`${key}:${made.session_id}`, saved); }
    return { session: { ...made, forked_from: { session_id: record.session_id, ...(run_id === undefined ? {} : { run_id }) } satisfies CodingForkOrigin } };
  });
}

function askRoute(a: CodingActivation): PluginRouteBinding {
  return a.route("coding.ask-beside", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), { question, earlier = [] } = bodyOf(request);
    if (!asked(question) || !Array.isArray(earlier) || !earlier.every(one => asked(one?.question) && typeof one?.answer === "string")) throw codingErrors.invalid("Invalid side question", { key: "common.error.invalid" });
    const chosen = savedConfiguration(execution.sessions.configuration(record.session_id));
    return codingActions(a.context, beforeWrite).invoke(agentConversationActions.ask, { session: runtimeSession(record), question: question.trim(),
      earlier: earlier.map(({ question, answer }) => ({ question, answer })),
      ...(chosen?.workspace_id ? { folder_selection: { workspace_id: chosen.workspace_id, ...(chosen.worktree ? { worktree_id: chosen.worktree.worktree_id } : {}) } } : {}),
      ...(chosen?.provider_id && chosen.model_id ? { model_selection: { provider_id: chosen.provider_id, model_id: chosen.model_id } } : {}) });
  });
}

function exportRoute(a: CodingActivation): PluginRouteBinding {
  return a.route("coding.export-session", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), { format } = request.query;
    if (!(AGENT_CONVERSATION_EXPORT_FORMATS as readonly unknown[]).includes(format)) throw codingErrors.invalid("Unknown export format", { key: "common.error.invalid" });
    const session = record.runtime_session_id ? runtimeSession(record) : undefined, actions = codingActions(a.context, beforeWrite);
    // The store excludes the live binding's own snapshot and orders the other sources just as on the page.
    const saved_history = execution.sessions.savedHistory(a.projectId, record.session_id);
    if (!session && !saved_history.length) throw nothingFinished();
    // One without a name of its own goes by what the page calls it, which for a branch is another word.
    const title = sessionTitleFor(session && record.untitled ? { ...record, forked_from: (await actions.invoke(agent.readSession, [session])).forked_from ? {} : null } : record);
    const file = await actions.invoke(agentConversationActions.export, { ...(session ? { session } : {}), saved_history, format: format as AgentConversationExportFormat, title });
    if (!file.rounds) throw nothingFinished();
    return file;
  });
}

export const besideRoutes = (a: CodingActivation): PluginRouteBinding[] => [forkRoute(a), askRoute(a), exportRoute(a)];
