import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const evaluationHostErrors = defineErrorCodes("evaluation_host", {
  /** The person has no text model to do a question with. */
  model_required: "unavailable",
  /** In a question's room, an action whose effect would reach past the room. */
  outside_room: "forbidden",
});

/** What a recorded capability refuses with inside a question's environment. The Assistant sees these as it would any owner's refusal. */
export const recordedCapabilityErrors = defineErrorCodes("recorded_capability", {
  /** The call failed when it was recorded; only that it did is kept. */
  failed: "unavailable",
  /** No answer is kept for what was asked. */
  nothing: "not_found",
});
