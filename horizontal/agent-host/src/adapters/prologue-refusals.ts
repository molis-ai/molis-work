import { ACTION_ERROR_TEXT_KEYS, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ExactRef, Runtime } from "@prologue/sdk";

/** What survives a restart. Never copy the diagnostic, stack or operation details into a receipt. */
/**
 * `words`: a plugin's own key as it read where the refusal arrived. A plugin's words are readable only inside its own live activation, never
 * by its id, so a later reader (a receipt on a page) keeps these; the platform's keys are always read again in the reader's language.
 */
export type SavedRefusal = Pick<ActionError, "code" | "kind" | "text_key" | "text_args"> & { readonly words?: string };

export function savedRefusal(error: unknown): SavedRefusal {
  if (error instanceof ActionError) {
    return {
      code: error.code,
      kind: actionErrorKind(error),
      ...(error.text_key ? { text_key: error.text_key } : {}),
      ...(error.text_args ? { text_args: error.text_args } : {}),
    };
  }
  const code = errorCode(error);
  return { code: typeof code === "string" ? code : "actions.execution_failed" };
}

/** Only for views whose public port returns a string. A headless runtime has no language context. */
export function refusalWords(key: string, args?: SavedRefusal["text_args"]): string {
  return tryUiText(key, args) ?? key;
}

/**
 * A saved refusal in words this process can read: its own key, else the shared sentence for its kind. A plugin's own key is read only with
 * that plugin's dictionary, which this process does not hold, so it is never shown as the key itself.
 */
export function savedRefusalWords(refusal: SavedRefusal): string {
  const own = refusal.text_key ? tryUiText(refusal.text_key, refusal.text_args) : undefined;
  return own ?? refusalWords(ACTION_ERROR_TEXT_KEYS[refusal.kind ?? "internal"]);
}

type SdkSession = NonNullable<Awaited<ReturnType<Runtime["sessions"]["open"]>>>;

/**
 * Load a run's recorded SDK events in one place: terminal runs replay from the sealed ledger, while non-terminal or
 * interrupted runs read committed progress (retrying `replay` if the run settled between `terminalRuns()` and
 * `readRunProgress()`).
 */
export async function readSdkRunEvents(
  session: Pick<SdkSession, "terminalRuns" | "replay" | "readRunProgress">,
  run: string | ExactRef<"run">,
  terminalRuns?: readonly ExactRef<"run">[],
): Promise<Awaited<ReturnType<SdkSession["replay"]>>> {
  const runId = typeof run === "string" ? run : run.id;
  const terminals = terminalRuns ?? await session.terminalRuns();
  const terminal = terminals.find(entry => entry.id === runId);
  const ref: ExactRef<"run"> = terminal ?? (typeof run === "string" ? { kind: "run", id: runId, revision: 1 } : run);
  if (terminal) return session.replay(terminal);
  try {
    return await session.readRunProgress(ref);
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "RUN_NOT_REPLAYABLE") throw error;
    return session.replay(ref);
  }
}
