import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { createSameModelCompactor, isTerminalEventType, type ContextCompactor, type ModelTarget, type Runtime } from "@prologue/sdk";
import { COMPACTION } from "../run-prompts.js";
import type { TrackTextRun } from "./prologue-inference.js";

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
  /** Track ephemeral cold-compaction runs so `assertDirectoriesIdle` recognizes them as directory-less model calls (P1-14). */
  trackTextRun?: TrackTextRun;
}): ContextCompactor {
  const sessions = () => {
    const base = input.runtime.sessions;
    const track = input.trackTextRun;
    if (!track) return base;
    return {
      ...base,
      async create(...args: Parameters<typeof base.create>) {
        const session = await base.create(...args);
        const startRun = session.startRun.bind(session);
        return {
          ...session,
          async startRun(...runArgs: Parameters<typeof session.startRun>) {
            const starting = startRun(...runArgs);
            const forget = track(session.ref.id, starting.then(run => run.ref.id, () => undefined));
            try {
              const run = await starting;
              let done = false;
              const release = () => { if (!done) { done = true; forget(); } };
              const unsubscribe = run.subscribe(event => {
                if (isTerminalEventType(event.type)) {
                  queueMicrotask(unsubscribe);
                  release();
                }
              });
              const state = (run as { state?: string }).state;
              if (state === "completed" || state === "failed" || state === "cancelled" || state === "tripped") {
                queueMicrotask(unsubscribe);
                release();
              }
              return run;
            } catch (error) {
              forget();
              throw error;
            }
          },
        };
      },
    };
  };
  // On either path the SDK rejects a snapshot cut at the output limit and charges its usage to the round.
  const compact = createSameModelCompactor({
    sessions,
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
