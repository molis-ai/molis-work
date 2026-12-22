import { ACTION_ERROR_TEXT_KEYS, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind, canonicalJsonText, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ExactRef, Runtime } from "@prologue/sdk";
import { isDeepStrictEqual } from "node:util";
import type { AgentExactDelegationScope, ReviewDecisionSource } from "@molis-ai/molis-work-contracts/services/agent-host";
import { exactDelegationScopeMatches } from "../delegations.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";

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
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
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

export interface ExactPermission {
  readonly scope: AgentExactDelegationScope;
  readonly title: string;
  readonly control: ReviewDecisionControl;
  readonly work: PrologueWorkDelegation;
}

/** The exact proposal comes from the effect owner. Lossy or secret-bearing input has no reusable scope. */
export function reusableInput(input: unknown): string | undefined {
  try {
    const text = canonicalJsonText(input);
    if (text && redactSecrets(text) === text && isDeepStrictEqual(JSON.parse(text), input)) return text;
  } catch { /* Unrepresentable values require the original review. */ }
}

export function matchExactPermission(held: ExactPermission, retain: (control: ReviewDecisionControl) => void) {
  const { scope, control, work } = held;
  const permission = work.permission, automatic = permission.automatic;
  if (permission.mode !== "automatic" || !automatic?.selection.scopes.some(row => exactDelegationScopeMatches(row, scope))) return undefined;
  const assertCurrent = () => { work.assertCurrent(); control.assertCurrent(); };
  const source: Extract<ReviewDecisionSource, { kind: "delegation" }> = { kind: "delegation", delegation: {
    id: automatic.selection.id, revision: automatic.selection.revision, work_epoch: permission.work_epoch, grantor_id: automatic.selection.granted_by,
  } };
  return { source, assertCurrent, beforeEffect: control.beforeEffect, activate: () => { assertCurrent(); retain(control); } };
}
