import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities, type AgentDraftTextRequest, type AgentDraftTextResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingActionControl, type CodingBeforeWrite } from "./route-entry.js";

/**
 * One of Coding's three drafts (the commit message, the digest of earlier rounds, an untitled session's title): the platform's draft action, reached
 * like every other provider's action, under the caller's fence. Whether Coding may call it is the Host's permission service's
 * answer (`local_write`, allowed by default within the space; refused with `actions.plugin_permission` once the person denies it),
 * and a refusal stops only these three drafts (PG-035, batch 113 P 0a).
 */
export function codingDraft(context: PluginStartContext, input: AgentDraftTextRequest, beforeWrite: CodingBeforeWrite): Promise<AgentDraftTextResult> {
  if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
  return context.services.actions.invoke(agentHostCapabilities.draftText, input, codingActionControl(beforeWrite));
}
