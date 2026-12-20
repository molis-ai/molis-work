import { CODING_PLUGIN_ID } from "./contract.js";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sessionState } from "./projection.js";
import { codingOutputs } from "./outputs.js";
import { CODING_REPORT_TYPE } from "./artifacts.js";
import { codingReportEntry } from "./report.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertWorkEventWindow, defineWorkEventsAction, withinWorkEventWindow, type WorkEvent, type WorkEventCollection, type WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindOwnerPluginAction, type ActionHandlerBinding } from "@molis-ai/molis-work-plugin-sdk";
import { CODING_RING, codingStanding } from "./home-background.js";
import { sessionTitleFor } from "./session-title.js";
import type { CodingSessionStore } from "./store.js";

/**
 * What Coding puts on the work line (specs/work-line §5): its sessions. One whose round is under way or waiting, or that still holds
 * open steps or running commands, sits beside now; one that ended in the window is behind it. The work under way is not said here:
 * it is the session's row in the table of background tasks (home-background.ts), which serves this same object, so the line shows
 * the event in progress or waiting from that row and back in its own state when the row is gone.
 */
const rawCodingWorkEventsAction = defineWorkEventsAction("coding.events", ["coding_session", "coding_run", "artifact"], "Coding 事件", ["artifact:read"], ["round-finished", "artifact-delivered"]);
export const codingWorkEventsAction = { ...rawCodingWorkEventsAction, action: { ...rawCodingWorkEventsAction.action, owner_only: true as const, title_text: { key: "coding.action.events.title" }, description: "Read this project's Coding session activity within a time window for the mainline.", description_text: { key: "coding.action.events.description" } } };

/** The sessions that ended in the window, newest first; bounded to one mainline digest slice (results remain readable in full via session list). */
// R8 mainline digest window cap (returns the latest ended items without blocking full session history).
const MAX_ENDED = 20;

export function codingWorkEvents(sessions: CodingSessionStore, projectId: string, window: WorkEventWindow): WorkEvent[] {
  const held = new Set(sessions.backgroundSessions().map(session => session.session_id));
  const events: WorkEvent[] = [];
  let ended = 0;
  for (const session of sessions.list(projectId)) {
    const active = held.has(session.session_id);
    if (!active && (!withinWorkEventWindow(session.updated_at, window) || ++ended > MAX_ENDED)) continue;
    const label = uiText.text("coding.home-background.open-session"), standing = codingStanding(session.state), title = sessionTitleFor(session);
    events.push({ event_id: "coding-session:" + session.session_id, subject: { kind: "coding_session", id: session.session_id }, title: title || label,
      summary: standing ?? uiText.text("coding.home-background.the-round-ended"), content: "", facts: [], category: "personal",
      placement: active ? "active" : "occurred", occurred_at: session.updated_at, state: CODING_RING[session.state] ?? "round-ended", needs_attention: false,
      open: { kind: "item", surface: CODING_PLUGIN_ID, id: session.session_id, title: title || label, label } });
  }
  return events;
}

export function codingWorkEventsHandler(context: PluginStartContext, sessions: CodingSessionStore): ActionHandlerBinding {
  return bindOwnerPluginAction(context, codingWorkEventsAction, async (input): Promise<WorkEventCollection> => {
    assertWorkEventWindow(input);
    const records = sessions.list(context.project_id ?? "");
    const bound = records.filter(session => session.runtime_session_id);
    const rounds = bound.length ? await context.services!.actions!.invoke(agent.readFinishedRuns,
      [bound.map(session => ({ runtime_id: session.runtime_id, session_id: session.runtime_session_id! }))]) : [];
    const finished: WorkEvent[] = rounds.filter(run => withinWorkEventWindow(run.ended_at, input))
      .sort((a, b) => b.ended_at.localeCompare(a.ended_at)).slice(0, MAX_ENDED).flatMap(run => {
        const session = bound.find(record => record.runtime_id === run.runtime_id && record.runtime_session_id === run.session_id);
        if (!session) return [];
        const title = sessionTitleFor(session), label = uiText.text("coding.home-background.open-session");
        return [{ event_id: `coding-run:${run.runtime_id}:${run.session_id}:${run.run_id}`, event_kind: "round-finished",
          subject: { kind: "coding_run", id: run.run_id }, title: title || label,
          summary: uiText.text("coding.home-background.the-round-ended"), content: "", facts: [], category: "personal", placement: "occurred",
          occurred_at: run.ended_at, state: CODING_RING[sessionState({ phase: run.phase })] ?? "round-ended", needs_attention: false,
          open: { kind: "item", surface: CODING_PLUGIN_ID, id: session.session_id, title: title || label, label } }];
      });
    const delivered: WorkEvent[] = codingOutputs(context, [CODING_REPORT_TYPE]).flatMap(({ record, reference }) => {
      const report = codingReportEntry(record);
      if (!report || report.archived || !withinWorkEventWindow(report.saved_at, input)) return [];
      return [{ event_id: `report:${reference.version_uuid}`, event_kind: "artifact-delivered",
        subject: { kind: "artifact", id: reference.version_uuid }, title: report.title,
        summary: uiText.text("coding.work-events.artifact-delivered"), content: "", facts: [], category: "personal", placement: "occurred",
        occurred_at: report.saved_at, needs_attention: false,
        open: { kind: "item", surface: CODING_PLUGIN_ID, id: report.session_id, title: report.title, label: uiText.text("coding.home-background.open-session") } }];
    });
    return { source: { surface: CODING_PLUGIN_ID, title: uiText.text("coding.directory.name"), icon: "code" }, events: [...codingWorkEvents(sessions, context.project_id ?? "", input), ...finished, ...delivered] };
  });
}
