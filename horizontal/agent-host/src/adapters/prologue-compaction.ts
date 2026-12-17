import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { createSameModelCompactor, type ContextCompactor, type ModelTarget, type Runtime } from "@prologue/sdk";
import { COMPACTION } from "../run-prompts.js";

/** A switch takes effect at the SDK's model boundary. An accepted request can still be superseded before then. */
export interface CompactionConnection {
  current: ModelTarget;
  pending?: ModelTarget;
}

/** Freeze the Manifest's emphasis with the role. Resolve the round's effective target for each snapshot. */
export function createPrologueCompactor(input: {
  runtime: Pick<Runtime, "sessions">;
  connection: CompactionConnection;
  prompt: string;
  /** Cold calls take this limit. Same-prefix calls inherit it from the round, including after a model switch. */
  maxOutputTokens?: number;
  selectPrompt?(prompt: OwnedPrompt): void;
}): ContextCompactor {
  // On either path the SDK rejects a snapshot cut at the output limit and charges its usage to the round.
  const compact = createSameModelCompactor({
    sessions: () => input.runtime.sessions,
    target: () => input.connection.current,
    prompt: composePrompt(COMPACTION.body, input.prompt),
    maxOutputTokens: input.maxOutputTokens,
  });
  return request => {
    input.selectPrompt?.(COMPACTION);
    return compact(request).catch(error => {
      if (error?.code === "CANCELLED") throw Object.assign(error, { text_key: "workbench.assistant-stop.compaction-cancelled" });
      if (error?.code === "CONTEXT_COMPACTION_INVALID" || error?.code === "MODEL_OUTPUT_TRUNCATED") {
        throw Object.assign(error, { text_key: "workbench.assistant-stop.compaction-failed" });
      }
      throw error;
    });
  };
}
