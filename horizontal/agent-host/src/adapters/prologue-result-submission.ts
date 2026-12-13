import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { assertJsonMatches } from "@molis-ai/molis-work-plugin-sdk";
import type { DynamicTool } from "@prologue/sdk";
import { SUBMIT_RESULT_TOOL, type AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/** A receipt on the run itself. Only the owner later decides what to do with the submitted data. */
export function resultSubmissionTool(schema: NonNullable<AgentRoleDeclaration["result_schema"]>, sessionId: string, beforeEffect: () => Promise<void>, select?: SelectPrompt): DynamicTool {
  return {
    registration: { name: SUBMIT_RESULT_TOOL, description: TOOL_PROMPTS.submitResult.body,
      parameters: { ...schema }, effectKind: "read", timeoutMs: 10_000 },
    run: async ({ origin, args, signal }) => {
      if (origin?.session !== sessionId) throw new Error(toolReply(TOOL_PROMPTS.submitSession, select));
      assertJsonMatches(schema, args, (_kind, reason) => { throw new Error(reason); });
      await beforeEffect();
      signal?.throwIfAborted();
      return toolReply(TOOL_PROMPTS.submitReceipt, select);
    },
  };
}
