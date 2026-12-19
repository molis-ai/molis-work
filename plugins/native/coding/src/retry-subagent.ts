import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingData } from "./model-data.js";

/** A live parent gets only the Host's verified assignment. The historical opening remains display-only. */
type RetryChild = Pick<AgentSubagentView, "subagent_id" | "role_id" | "continuation_task" | "error"> & { state: string };
export function codingRetryRequest(child: RetryChild): MaterialText {
  return codingData("retry_subagent", {
    subagent_id: child.subagent_id, role_id: child.role_id, state: child.state, error: child.error,
    task: child.continuation_task?.status === "available" ? child.continuation_task.text : null,
  });
}
