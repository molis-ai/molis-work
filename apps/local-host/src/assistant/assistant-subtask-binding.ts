import { isTerminalAgentPhase, type AgentRuntimeAdapter, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentBoardCell } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AssistantSubtaskBinding } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { assistantErrors } from "./assistant-errors.js";

/** Re-read at every effect boundary. A take-back revokes this qualification before it waits on stopping the Run. */
export function assertSubtaskWork(store: AssistantStore, actor: string, binding: AssistantSubtaskBinding): StoredWork {
  if (!binding || typeof binding.work_id !== "string" || typeof binding.parent_work_id !== "string"
    || !binding.run || typeof binding.run.run_id !== "string" || typeof binding.run.session_id !== "string") throw assistantErrors.invalid("Incomplete subtask binding", { key: "common.error.invalid" });
  const work = store.get(actor, binding.work_id), parent = store.get(actor, binding.parent_work_id);
  const own = work.delegated_by;
  if (!own || own.taken_back_at || work.archived || parent.archived || own.taskboard_id !== binding.taskboard_id || own.node_id !== binding.node_id
    || parent.taskboard_id !== own.taskboard_id || parent.delegated_by) throw assistantErrors.stale("Subtask owner changed or work taken back", { key: "workbench.assistant.error.subtask-owner" });
  if (work.executor.kind !== binding.executor?.kind || (work.executor.kind === "plugin"
    ? binding.executor.kind !== "plugin" || work.executor.plugin_id !== binding.executor.plugin_id || !work.executor.session_id || work.executor.session_id !== binding.executor_session_id
    : work.session_id !== binding.run.session_id || binding.executor_session_id !== undefined)) throw assistantErrors.stale("Subtask session or executor changed", { key: "workbench.assistant.error.subtask-session" });
  return work;
}

export function assertSubtaskRun(binding: AssistantSubtaskBinding, latest: Pick<AgentRunView, "ref" | "phase"> | null | undefined, operation?: "send" | "continue"): void {
  if (!latest || latest.ref.session_id !== binding.run.session_id || latest.ref.run_id !== binding.run.run_id) throw assistantErrors.stale("Subtask run changed", { key: "workbench.assistant.error.subtask-changed" });
  if (operation === "send" && isTerminalAgentPhase(latest.phase)) throw assistantErrors.stale("Subtask run ended", { key: "workbench.assistant.error.subtask-ended" });
  if (operation === "continue" && !isTerminalAgentPhase(latest.phase)) throw assistantErrors.stale("Subtask run not ready to resume", { key: "workbench.assistant.error.finish-round" });
}

/** Stored Work references locate the original graph; the graph's current assignee is still its own fact. */
export async function assertSubtaskGraph(adapter: AgentRuntimeAdapter, work: StoredWork, parent: StoredWork): Promise<void> {
  const own = work.delegated_by, graphs = adapter.collaboration?.boards;
  if (!own || !graphs) throw assistantErrors.scope("Cannot verify subtask owner", { key: "workbench.assistant.error.subtask-unverified" });
  assertSubtaskNodes(await graphs.read(own.taskboard_id), work, parent);
}

export function assertSubtaskNodes(nodes: readonly AgentBoardCell[], work: StoredWork, parent: StoredWork): void {
  const own = work.delegated_by;
  if (!own) throw assistantErrors.scope("Cannot verify subtask owner", { key: "workbench.assistant.error.subtask-unverified" });
  const root = nodes.find(node => node.node_id === "work"), child = nodes.find(node => node.node_id === own.node_id);
  if (!root || root.parent || root.session_id !== parent.session_id || child?.parent !== root.node_id || child.session_id !== work.session_id)
    throw assistantErrors.stale("Subtask owner changed or work taken back", { key: "workbench.assistant.error.subtask-owner" });
}
