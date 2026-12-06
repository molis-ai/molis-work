import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";

/**
 * Tells open Coding pages that one session changed (and, when named, the background-work overview and search): its row was written,
 * or its round or a subagent of it moved in the Agent Host. After a stop or revocation the service refuses, and no page reads again (C-09).
 */
export function tellSessionChanged(context: Pick<PluginStartContext, "services">, sessionId: string, topics: readonly InvalidateTopic[] = ["self"]): void {
  try { context.services?.ui.invalidate({ topics, subjects: [{ kind: "coding_session", id: sessionId }] }); }
  catch { /* No page of a stopped installation reads again. */ }
}
