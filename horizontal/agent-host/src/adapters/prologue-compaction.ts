import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import {
  createPrologueError, createSameModelCompactor, type CompactionModelRun, type CompactionModelSessions, type ContextCompactor, type ModelTarget,
  type Runtime,
} from "@prologue/sdk";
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
  /** The round's own output limit. A model switch keeps the round's parameters, so it holds for every snapshot of the round. */
  maxOutputTokens?: number;
  selectPrompt?(prompt: OwnedPrompt): void;
}): ContextCompactor {
  const compact = createSameModelCompactor({
    sessions: () => boundedSessions(input.runtime.sessions, input.maxOutputTokens),
    target: () => input.connection.current,
    prompt: composePrompt(COMPACTION.body, input.prompt),
  });
  return request => {
    input.selectPrompt?.(COMPACTION);
    return compact(request);
  };
}

/**
 * A snapshot written on its own call is sent with the round's output limit, and a snapshot the model stopped at that limit
 * fails instead of replacing the history: its end (blockers, unknown outcomes, the next action) is what a cut loses.
 * The round then continues on the history it had (`continueWhenCompactionFails`).
 */
function boundedSessions(sessions: CompactionModelSessions, maxOutputTokens: number | undefined): CompactionModelSessions {
  return {
    async create(options) {
      const session = await sessions.create(options);
      return {
        startRun: async start => untruncated(await session.startRun(maxOutputTokens === undefined ? start
          : { ...start, params: { ...start.params, maxOutputTokens } })),
      };
    },
  };
}

function untruncated(run: CompactionModelRun): CompactionModelRun {
  return {
    get sealed() { return run.sealed; },
    cancel: () => run.cancel(),
    subscribe: listener => run.subscribe(event => listener(event.type === "completed" && event.stopReason === "max-tokens"
      ? { type: "failed", error: createPrologueError("MODEL_OUTPUT_TRUNCATED", "The working snapshot stopped at the output limit before it was complete.") }
      : event)),
  };
}
