import type { AssistantThreadContext } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { planTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";

export interface AssistantThreadRound {
  request_id: string;
  attempt_id: string;
  message_id: string;
  run_id: string | null;
  state: "failed" | "starting" | "running" | "delivered" | "delivery-failed" | "stopped" | "needs-check";
  error?: string;
  context: AssistantThreadContext;
  reader: ActionReference;
  writer: ActionReference;
}
export interface ThreadReplyStatus {
  work_id: string;
  revision: number;
  message_id: string;
  state: string;
  error?: string;
}

/** Discussion rounds consume only the owner-frozen snapshot; ordinary work memories and method catalogs stay out. */
export function threadReplyMaterials(round: AssistantThreadRound) {
  const title = round.context.title + " · Thread context";
  return { materials: [planTextMaterial({ material_id: "thread-" + round.attempt_id, title, text: round.context.text })],
    told: { undos: [] as string[], unsettled: [] as string[] } };
}
