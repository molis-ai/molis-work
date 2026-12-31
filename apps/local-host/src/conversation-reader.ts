import { answersModel, pluginBehind, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";

/** The person at their page, not a round's materials gathered with their access; or their own Assistant. No plugin asking as the person, and no outside client. */
export function conversationReader(caller: ActionCallContext): "person" | "assistant" | null {
  const reader = caller.project_id && !pluginBehind(caller) ? overviewReaderKind(caller) : null;
  return reader === "person" && answersModel(caller) ? null : reader;
}
