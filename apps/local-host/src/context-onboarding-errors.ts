import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";

/**
 * What the onboarding summary raises itself when the model's answer cannot be used. The failure screen sorts these by code
 * (`classifyContextModelFailure`), never by re-reading the message.
 */
export const contextOnboardingErrors = defineErrorCodes("onboarding.context", {
  /** A round of notes came back no shorter than what it read, so another round would not end. */
  notes_not_shorter: "upstream",
  /** A step of onboarding the journey's state or the given input does not allow: the text key says why. */
  invalid: "invalid",
  disk_full: "unavailable",
});

/** Only structured facts go into a journey. Its reader supplies the language, even when resuming after a restart. */
export interface ContextFailure {
  code: string;
  text_key: string;
  text_args?: ActionError["text_args"];
}

export function contextFailure(error: unknown): ContextFailure {
  if (error instanceof ActionError) {
    const key = error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? platformErrorKind(error.code) ?? "internal"];
    return { code: error.code, text_key: key, ...(error.text_args ? { text_args: error.text_args } : {}) };
  }
  if (error instanceof Error && error.name === "AbortError") return { code: "actions.cancelled", text_key: "common.error.cancelled" };
  return { code: "actions.execution_failed", text_key: "common.error.internal" };
}
