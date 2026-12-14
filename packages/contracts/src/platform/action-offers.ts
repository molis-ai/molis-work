import { inputSchemaFor } from "./action-input.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "./action-subjects.js";
import type { ActionDefinition, ActionReference } from "./actions.js";
import type { SurfacePlace } from "../services/contextual.js";
export const SUBJECT_OFFERS_INPUT_TYPE = "molis.subject-offers.input.v1";
export const SUBJECT_OFFERS_OUTPUT_TYPE = "molis.subject-offers.output.v1";
export interface SubjectOffersInput { subject: ActionSubject; request_id: string }
export interface SubjectActionOffer { offer_id: string; title: string; action: ActionReference; input: unknown }
/** A rule may select this declared offer; only the original query prepares its current business input. */
export interface SubjectOfferChoice {
  readonly offer_id: string;
  readonly title: string;
  readonly action: Pick<ActionReference, "capability_id">;
  /** Omit to use the query's kinds; otherwise a nonempty subset of them. */
  readonly subject_kinds?: readonly string[];
  /** Offered only while the thing in hand is in one of these places; omitted, anywhere. */
  readonly places?: readonly SurfacePlace[];
}
const id = { type: "string", minLength: 1 } as const;
export const ACTION_REFERENCE_SCHEMA = { type: "object", properties: { capability_id: id, provider_id: id }, required: ["capability_id"] } as const;
export const SUBJECT_OFFERS_INPUT_SCHEMA = { type: "object", properties: { subject: ACTION_SUBJECT_SCHEMA, request_id: id }, required: ["subject", "request_id"] } as const;
export const SUBJECT_OFFER_SCHEMA = { type: "object", properties: { offer_id: id, title: id, action: ACTION_REFERENCE_SCHEMA, input: {} }, required: ["offer_id", "title", "action", "input"] } as const;
export const SUBJECT_OFFERS_OUTPUT_SCHEMA = { type: "object", properties: { offers: { type: "array", items: SUBJECT_OFFER_SCHEMA } }, required: ["offers"] };
export function defineSubjectOffersAction(capabilityId: string, kinds: string[], title: string, permissions: string[], choices?: readonly SubjectOfferChoice[]): ActionDefinition<SubjectOffersInput, { offers: SubjectActionOffer[] }> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "Prepare complete arguments for this provider’s actual actions on the current item. This does not execute the actions.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent",
    permissions, audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: kinds,
    ...(choices ? { subject_offer_choices: choices } : {}),
    input_type: SUBJECT_OFFERS_INPUT_TYPE, output_type: SUBJECT_OFFERS_OUTPUT_TYPE, input_schema: inputSchemaFor<SubjectOffersInput>()(SUBJECT_OFFERS_INPUT_SCHEMA), output_schema: SUBJECT_OFFERS_OUTPUT_SCHEMA } };
}
