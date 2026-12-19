import type { GatewayFeedback } from "../gateway-feedback.js";
import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { toolFeedback } from "./prologue-action-invocation.js";

/** The input of a gateway call: what the model named, and the exact value its capability receives. */

/** `beside`: any other fields written next to the identity, which are not the capability's input. */
export interface CapabilityArgs { capability_id: string; provider_id: string; input?: unknown; beside: string[] }

export function parseCapability(feedback: GatewayFeedback, args: Record<string, unknown>): CapabilityArgs {
  for (const field of ["capability_id", "provider_id"] as const) {
    if (typeof args[field] !== "string" || !args[field]) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("missingId", { field }), { text_key: "common.error.invalid" }));
  }
  const { capability_id: _id, provider_id: _provider, input, ...beside } = args;
  return { capability_id: args.capability_id as string, provider_id: args.provider_id as string, input, beside: Object.keys(beside) };
}

/**
 * What a gateway call gives the capability: its `input` as written. Fields written beside the identity are not read
 * into it; the call is refused with the capability's contract instead, as any other input that does not match it.
 */
export function gatewayInput(view: ActionView, args: CapabilityArgs): unknown {
  if (args.beside.length) throw new ActionError("actions.input_invalid", "Fields outside capability input", { text_key: "common.error.invalid" });
  return capabilityInput(view, args.input);
}

/**
 * The input a capability receives: exactly the value the model wrote, which the capability's contract judges (a string
 * of JSON, a number written as text or plain text for an object is refused, with the contract, not read as what it might
 * mean). Only an input left out entirely is `{}` for an object contract: the tools declare `input` optional. The person
 * reviews exactly this input when review is required.
 */
export function capabilityInput(view: ActionView, input: unknown): unknown {
  const schema = view.action.input_schema;
  return input !== undefined ? input : schema.type === "object" ? {} : schema.type === "array" && schema.maxItems === 0 ? [] : input;
}
