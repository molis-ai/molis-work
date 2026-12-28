import { defineWorkExecutorActions } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionDefinition, WorkExecutorActionOptions } from "@molis-ai/molis-work-contracts/platform/actions";

const role = (name: string, title: string, description: string, permissions: readonly string[], more?: Partial<WorkExecutorActionOptions>): WorkExecutorActionOptions =>
  ({ capability_id: `coding.executor.${name}`, title, description, permissions, subject_kinds: ["coding_session"], ...more });

/** Which session a role is about: the one its input names, or the one that opening answers with. */
function localized<I, O>(definition: ActionDefinition<I, O>, titleKey: string, descriptionKey: string, session?: Pick<ActionDefinition["action"], "input_subject" | "result_subject">): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...session, owner_only: true, title_text: { key: titleKey }, description_text: { key: descriptionKey } } };
}

/**
 * Coding as an executor the Assistant may hand a work to (PG-036): the six roles of the work-executor protocol, open to the local person
 * only. They answer from the code Coding's page runs (`executor.ts`), so a session opened here is one the page shows, with the same settings.
 * `owner_only` lets the Host compare the owner itself: without it every authority check of a running call blocks the Host on Coding's worker.
 */
const rawExecutorActions = defineWorkExecutorActions({
  state: role("state", "Coding 执行方概况", "Inspect available modes, the current workspace folder, and MCP servers when Coding takes on a task.", ["artifact:read"]),
  "session.open": role("session.open", "为任务新建 Coding 对话", "Create a new coding session, optionally with its mode or role, its folder or a worktree of it, and what counts as done. No model is called before the first turn starts.", ["storage:private"]),
  "session.read": role("session.read", "读取任务的 Coding 对话", "Read where the whole session stands, its next-turn mode, recent turns, and any pauses needing your check in Coding.", ["artifact:read"]),
  "session.update": role("session.update", "切换 Coding 对话方式", "Change the session's mode for the next turn. The Coding page shows the same choice.", ["storage:private"]),
  "run.start": role("run.start", "为工作开始一轮编码", "Start a turn in an authorized workspace with the session settings or Coding defaults. The host checks permissions and requests review when required.",
    ["artifact:read", "storage:private"], { scheduling: "concurrent", execution: { cost: "metered" } }),
  "run.control": role("run.control", "控制工作的编码轮次", "Answer questions, add or withdraw follow-ups, or pause, resume, and stop an active turn.", []),
});

const NAMED = { input_subject: { id: "session_id" } } as const;
export const codingExecutorActions = {
  state: localized(rawExecutorActions.state, "coding.action.executor-state.title", "coding.action.executor-state.description"),
  "session.open": localized(rawExecutorActions["session.open"], "coding.action.executor-session-open.title", "coding.action.executor-session-open.description", { result_subject: { id: "session_id" } }),
  "session.read": localized(rawExecutorActions["session.read"], "coding.action.executor-session-read.title", "coding.action.executor-session-read.description", NAMED),
  "session.update": localized(rawExecutorActions["session.update"], "coding.action.executor-session-update.title", "coding.action.executor-session-update.description", NAMED),
  "run.start": localized(rawExecutorActions["run.start"], "coding.action.executor-run-start.title", "coding.action.executor-run-start.description", NAMED),
  "run.control": localized(rawExecutorActions["run.control"], "coding.action.executor-run-control.title", "coding.action.executor-run-control.description", NAMED),
} as const;
