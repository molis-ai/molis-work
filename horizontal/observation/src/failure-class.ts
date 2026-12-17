import { platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObservationFailureClass } from "@molis-ai/molis-work-contracts/services/observation";

/** The codes that say it was sent and nobody knows whether it took effect; their sort as errors (`internal`, `upstream`) would hide that. */
const OUTCOME_UNKNOWN: ReadonlySet<string> = new Set(["actions.outcome_unknown", "actions.delivery_unknown"]);

/**
 * What sort of failure an action's structured code is, by the platform's own table. An owner's code the table does not have stays on record as
 * it is and is `unclassified`. Never the message: a class tells nothing about what was in the call (S-18).
 */
export function failureClass(code: string | undefined): ObservationFailureClass {
  if (code === undefined) return "unclassified";
  return OUTCOME_UNKNOWN.has(code) ? "outcome_unknown" : platformErrorKind(code) ?? "unclassified";
}
