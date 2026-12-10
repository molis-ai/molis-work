import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { acknowledgementErrors } from "./event-acknowledgement-error-codes.js";
import { commandErrors } from "./command-error-codes.js";
import { eventErrors } from "./event-error-codes.js";
import { stateErrors } from "./state-error-codes.js";

const goalErrorRaisers = { ...commandErrors, ...eventErrors, ...stateErrors, ...acknowledgementErrors };
export type GoalErrorCode = keyof typeof goalErrorRaisers;

/** The words a Goals refusal is shown in: one locale key per code (`goals.error.<code>`), read in the reader's language at the exit (plugins-10). */
export function goalErrorTextKey(code: GoalErrorCode): string {
  return `goals.error.${code.slice("goals.".length).replaceAll("_", "-")}`;
}

/**
 * Goals' refusals, each raising its code with its own words by key; the message stays the developer's detail. A caller that names its
 * own words passes them as before.
 */
export const goalErrors = Object.fromEntries(Object.entries(goalErrorRaisers).map(([code, raise]) => [code,
  (message: string, details?: Readonly<Record<string, unknown>>, text?: ActionErrorText) =>
    raise(message, details, text ?? { key: goalErrorTextKey(code as GoalErrorCode) })])) as typeof goalErrorRaisers;
