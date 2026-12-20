import { CODING_PLUGIN_ID } from "./contract.js";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { roundRequest, withRound } from "./rounds.js";
import { defineErrorCodes, searchRevisionOf, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type CodingActivation, selected } from "./route-activation.js";
import { codingActions, type CodingBeforeWrite } from "./route-entry.js";
import { subjectRange } from "./route-actions.js";
import { codingSavedHistoryPage } from "./saved-history-view.js";
import { sessionTitleFor } from "./session-title.js";
import type { CodingSessionRecord } from "./store.js";
import type { CodingExecution } from "./routes.js";

const sourceErrors = defineErrorCodes("coding", { subject_archived: "unavailable", subject_changed: "conflict" }, { subject_changed: "retry" });

/** The owner's existing listing material; updated_at/state retain their original Search invalidation meaning. */
export function codingSessionEntry(record: CodingSessionRecord, goalTitle?: string): SearchEntry {
  const title = sessionTitleFor(record), summary = record.goal_id ? (tryUiText("coding.server.linked-goal", { title: goalTitle ?? record.goal_id }) ?? `Linked goal: ${goalTitle ?? record.goal_id}`) : "";
  return { subject: { kind: "coding_session", id: record.session_id },
    revision: `${record.updated_at}:${record.state}`, title, summary, updated_at: record.updated_at,
    content: "context", open: { surface: CODING_PLUGIN_ID, id: record.session_id } };
}

/** The current bounded material, shared by references and Search; the caller's original Action control remains in force. */
export async function codingSessionSubject(a: CodingActivation, request: PluginRouteRequest, execution: CodingExecution, beforeWrite: CodingBeforeWrite, reader: string) {
  const record = selected(a, request, execution);
  const current = () => {
    const now = execution.sessions.get(a.projectId, record.session_id);
    if (now.archived) throw sourceErrors.subject_archived("Archived sessions cannot serve as task sources", { key: "coding.error.source-archived" });
    if (now.runtime_id !== record.runtime_id || now.runtime_session_id !== record.runtime_session_id || now.updated_at !== record.updated_at) {
      throw sourceErrors.subject_changed("Session changed during read", { key: "coding.error.session-changed" });
    }
  };
  current();
  if (record.goal_id) await execution.goalTitles.read([record.goal_id], beforeWrite);
  const saved = execution.sessions.configuration(record.session_id);
  const intent = saved === null ? undefined : (JSON.parse(saved) as { intent?: string }).intent;
  const entry = codingSessionEntry(record, record.goal_id ? execution.goalTitles.known(record.goal_id) : undefined), summary = entry.summary;
  const lines = [`Status: ${record.state}${intent ? `; next turn mode: ${intent}` : ""}`, summary];
  // A copied session keeps its historical requests and answers even before it has a local runtime binding.
  for (const run of codingSavedHistoryPage(execution, a.projectId, record.session_id, undefined, 3).runs) {
    lines.push("", ...run.messages.filter(message => message.role === "user" || message.role === "assistant").map(message => message.text));
  }
  if (record.runtime_session_id) {
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, actions = codingActions(a.context, beforeWrite);
    const snapshot = await actions.invoke(agent.readSession, [session]);
    const runs = await Promise.all(snapshot.runs.slice(-3).map(ref => actions.invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view))));
    const earlier = snapshot.runs.length - runs.length;
    if (earlier) lines.push(`${earlier} earlier turns omitted (coding.runs.list, session_id=${record.session_id}, before=${earlier})`);
    for (const run of runs) {
      const task = roundRequest(run);
      const reply = [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text ?? "";
      const changed = [...new Set(run.activity.filter(item => item.activity_kind === "file-change" && item.state === "completed").map(item => item.target))];
      lines.push("", `Turn (${run.phase}): ${task}`, ...(changed.length ? [`Changed files: ${changed.join(", ")}`] : []), ...(reply ? [`Result: ${reply}`] : []));
    }
  }
  current();
  const content = lines.filter((line, index) => line || index > 1).join("\n");
  const revision = `content-v1:${searchRevisionOf([entry.title, summary, content])}`;
  return subjectContextPage({ subject: { kind: "coding_session", id: record.session_id }, revision, title: entry.title, content, ...(record.goal_id ? { attached_to: [{ kind: "goal", id: record.goal_id }] } : {}), open: { surface: CODING_PLUGIN_ID, id: record.session_id } }, subjectRange(request), reader);
}
