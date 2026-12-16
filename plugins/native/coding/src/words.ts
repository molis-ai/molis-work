import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { TextArgValue } from "@molis-ai/molis-work-contracts/platform/ui";
import { CODING_PLUGIN_ID } from "./contract.js";
import { say, t, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

/** A value is an SDK text argument or another of Coding's keys read in the same language (a field's name). */
type Values = Readonly<Record<string, TextArgValue | { readonly key: string }>>;
/** The runtime marks a canceled child as a failed step with its own code. */
export function childStepLabel(step: { state: string; error_code?: string }): string {
  return t.text(step.state === "completed" ? "coding.delegation-state.completed"
    : step.state === "started" ? "coding.state.running"
    : step.state !== "failed" ? "coding.timeline.no-result"
    : step.error_code === "CANCELLED" ? "coding.state.cancelled" : "coding.timeline.failed");
}

export type CodingText = (key: string, values?: Values) => string;

const codingInvalid = defineErrorCodes("coding", { invalid: "invalid" }).invalid;

/** Use the calling activation's SDK context; nested field labels are read in the same language. */
const resolveValues = (values: Values) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined).map(([name, value]) => [name, typeof value === "object" && "key" in value ? say.text({ ...value, owner: CODING_PLUGIN_ID }) : value]));

export const codingText: CodingText = (key, values = {}) => t.text(key, resolveValues(values));

/**
 * An error worded from one of Coding's stable keys: `make` builds it (an `ActionError` or one of the declared
 * error codes) from the active wording, which is what code that catches it inside Coding sees. `codingErrorIn` words it
 * again in the page's language as it leaves a route; its class, code, kind and details stay as they were.
 */
export function codingError<E extends Error>(make: (message: string) => E, key: string, values: Values = {}): E {
  return Object.assign(make(codingText(key, values)), { codingWord: { key, values } });
}

/** The typed `ActionError` form of `codingError` (`coding.invalid`, HTTP 400). */
export const codingFailure = (key: string, values?: Values): ActionError => codingError(message => codingInvalid(message), key, values);

/** A route's error in its caller's language, when Coding worded it from a key; any other error passes as it is so `actionErrorResponse` maps uncoded failures to internal 500. */
export function codingErrorIn(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const reported = error as Error & { codingWord?: { key: string; values?: Values } };
  if (reported.codingWord) {
    const { values, ...word } = reported.codingWord;
    error.message = say.text({ ...word, owner: CODING_PLUGIN_ID, args: textArgs(resolveValues(values ?? {})) });
  }
  return error;
}

/** Typed `ActionError` worded from a Coding key when a UI text context is active, with a fallback outside a request/page context. */
export function codingLocalFailure(key: string, fallback: string, values?: Values): ActionError {
  let message: string | undefined;
  try { message = codingText(key, values); } catch { /* outside UI text context */ }
  return Object.assign(codingInvalid(message ?? fallback), { codingWord: { key, ...(values ? { values } : {}) } });
}
