import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";

/**
 * What the onboarding summary raises itself when the model's answer cannot be used. The failure screen sorts these by code
 * (`classifyContextModelFailure`), never by re-reading the message.
 */
export const contextOnboardingErrors = defineErrorCodes("onboarding.context", {
  /** A round of notes came back no shorter than what it read, so another round would not end. */
  notes_not_shorter: "upstream",
  /** A step of onboarding the journey's state or the given input does not allow: the message says why. */
  invalid: "invalid",
});
