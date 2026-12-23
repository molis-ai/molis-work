import { defineWorkExecutorActions } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionDefinition, WorkExecutorActionOptions } from "@molis-ai/molis-work-contracts/platform/actions";

const role = (name: string, title: string, description: string, permissions: readonly string[], more?: Partial<WorkExecutorActionOptions>): WorkExecutorActionOptions =>
  ({ capability_id: `coding.executor.${name}`, title, description, permissions, subject_kinds: ["coding_session"], ...more });

function localized<I, O>(definition: ActionDefinition<I, O>, titleKey: string, descriptionKey: string): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, owner_only: true, title_text: { key: titleKey }, description_text: { key: descriptionKey } } };
}

/**
 * Coding as an executor the Assistant may hand a work to (PG-036): the six roles of the work-executor protocol, open to the local person
 * only. They answer from the code Coding's page runs (`executor.ts`), so a session opened here is one the page shows, with the same settings.
 * `owner_only` lets the Host compare the owner itself: without it every authority check of a running call blocks the Host on Coding's worker.
 */
const rawExecutorActions = defineWorkExecutorActions({
  state: role("state", "Coding 执行方概况", "Inspect available modes, the current workspace folder, and MCP servers when Coding takes on a task.", ["artifact:read"]),
  "session.open": role("session.open", "为工作新建编码会话", "Create a new coding session with an optional mode for the next turn. No model is called before the first turn starts.", ["storage:private"]),
  "session.read": role("session.read", "读取工作的编码会话", "Read the session, its next-turn mode, recent turns, and any pauses needing your check in Coding.", ["artifact:read"]),
  "session.update": role("session.update", "改编码会话的方式", "Change the session's mode for the next turn. The Coding page shows the same choice.", ["storage:private"]),
  // A long session may first have the round's own model write a digest of its earlier rounds: that wait runs beside the project's queue.
  "run.start": role("run.start", "为工作开始一轮编码", "Start a turn in an authorized workspace with the session settings or Coding defaults. The host checks permissions and requests review when required.",
    ["artifact:read", "storage:private"], { scheduling: "concurrent", execution: { cost: "metered" } }),
  "run.control": role("run.control", "控制工作的编码轮次", "Answer questions, add or withdraw follow-ups, or pause, resume, and stop an active turn.", []),
});

export const codingExecutorActions = {
  state: localized(rawExecutorActions.state, "coding.action.executor-state.title", "coding.action.executor-state.description"),
  "session.open": localized(rawExecutorActions["session.open"], "coding.action.executor-session-open.title", "coding.action.executor-session-open.description"),
  "session.read": localized(rawExecutorActions["session.read"], "coding.action.executor-session-read.title", "coding.action.executor-session-read.description"),
  "session.update": localized(rawExecutorActions["session.update"], "coding.action.executor-session-update.title", "coding.action.executor-session-update.description"),
  "run.start": localized(rawExecutorActions["run.start"], "coding.action.executor-run-start.title", "coding.action.executor-run-start.description"),
  "run.control": localized(rawExecutorActions["run.control"], "coding.action.executor-run-control.title", "coding.action.executor-run-control.description"),
} as const;
