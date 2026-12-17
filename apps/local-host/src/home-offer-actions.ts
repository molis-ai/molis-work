import { subjectOfferChoices, type SubjectOfferChoiceView } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionHandler, ACTION_REFERENCE_SCHEMA, SUBJECT_OFFER_SCHEMA, SUBJECT_OFFERS_INPUT_SCHEMA, exactActionView,
  type ActionCallContext, type ActionClient, type ActionDefinition, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { callerDirectory, confirmSubjectOffer, prepareSubjectOffers, type PreparedSubjectOffer, type PreparedSubjectOffers } from "./contextual/contextual-service.js";
export type HomeActionOffer = PreparedSubjectOffer;
export type HomeActionOffers = PreparedSubjectOffers;
const availability = { anyOf: [{ type: "object", properties: { available: { const: true } }, required: ["available"] },
  { type: "object", properties: { available: { const: false }, code: { type: "string" }, reason: { type: "string" } }, required: ["available", "code", "reason"] }] };
const recommendationKey = { type: "string", pattern: "^offer\\.[a-f0-9]{58}$" } as const;
const preparedOffer = { ...SUBJECT_OFFER_SCHEMA, properties: { ...SUBJECT_OFFER_SCHEMA.properties, source: ACTION_REFERENCE_SCHEMA, recommendation_key: recommendationKey }, required: [...SUBJECT_OFFER_SCHEMA.required, "source"] } as const;
const choicesInput = { type: "object", properties: { subject_kind: { type: "string", minLength: 1 } } } as const;
const executeInput = { ...SUBJECT_OFFERS_INPUT_SCHEMA, properties: { ...SUBJECT_OFFERS_INPUT_SCHEMA.properties, offer: preparedOffer }, required: [...SUBJECT_OFFERS_INPUT_SCHEMA.required, "offer"] } as const;
const metadata = { scope: "project" as const, scheduling: "concurrent" as const, audiences: ["user", "agent", "workflow", "mcp"] as const, permissions: ["home:read"], subject_kinds: [] };
export type HomeOfferExecutionInput = InferActionInput<typeof executeInput>;
export const homeOfferActions: {
  choices: ActionDefinition<InferActionInput<typeof choicesInput>, { choices: SubjectOfferChoiceView[] }>;
  offers: ActionDefinition<InferActionInput<typeof SUBJECT_OFFERS_INPUT_SCHEMA>, HomeActionOffers>;
  execute: ActionDefinition<HomeOfferExecutionInput, { title: string; result: unknown }>;
} = {
  choices: { capability_id: "home.actions.choices", operation: "query", action: { ...metadata, title: "事项动作的规则选项", description: "Discover action identities a rule may choose from the source plugin's declarations. Prepare and validate the actual input for the event separately.", kind: "query", effect: "read",
    input_schema: choicesInput,
    output_schema: { type: "object", properties: { choices: { type: "array", items: { type: "object", properties: {
      key: recommendationKey, offer_id: { type: "string" }, title: { type: "string" }, source: ACTION_REFERENCE_SCHEMA, action: ACTION_REFERENCE_SCHEMA,
      provider_title: { type: "string" }, subject_kinds: { type: "array", items: { type: "string" } }, availability,
    }, required: ["key", "offer_id", "title", "source", "action", "provider_title", "subject_kinds", "availability"] } } }, required: ["choices"] } } },
  offers: { capability_id: "home.actions.prepare", operation: "query", action: { ...metadata, title: "事项可用动作", description: "Discover actions currently offered for this event and check permissions and complete inputs without executing anything.", kind: "query", effect: "read",
    input_schema: SUBJECT_OFFERS_INPUT_SCHEMA, output_schema: { type: "object", properties: { offers: { type: "array", items: { ...preparedOffer, properties: { ...preparedOffer.properties, availability }, required: [...preparedOffer.required, "availability"] } }, issues: { type: "array", items: { type: "string" } }, sources: { type: "array", items: ACTION_REFERENCE_SCHEMA } }, required: ["offers", "issues", "sources"] } } },
  execute: { capability_id: "home.actions.execute", operation: "command", action: { ...metadata, title: "执行事项动作", description: "Revalidate the original provider, action and input before invoking the shared execution service. The original action owns idempotency and recovery.", kind: "operation", effect: "local_write",
    input_schema: executeInput,
    output_schema: { type: "object", properties: { title: { type: "string" }, result: {} }, required: ["title", "result"] } } },
};
/**
 * `home.actions.*` keep their contracts for every caller (Dock, Agents, workflows, MCP) and are thin over the contextual
 * service (specs/archive/contextual-interaction §6.4.3): the same derivation, preparation and pre-run check as the context row.
 */
export function createHomeOfferHandlers(client: ActionClient): ActionHandlerBinding[] {
  return [
    bindActionHandler(homeOfferActions.choices, async (input, caller) => ({ choices: subjectOfferChoices(await client.discover(caller), input.subject_kind) })),
    bindActionHandler(homeOfferActions.offers, (input, caller) => prepareSubjectOffers(callerDirectory(client, caller), input)),
    bindActionHandler(homeOfferActions.execute, async (input, caller) => {
      const offer = await confirmSubjectOffer(callerDirectory(client, caller), input);
      const guarded: ActionCallContext = { ...caller, validate_authority: async reference => {
        await caller.validate_authority?.(reference);
        await caller.validate_authority?.(offer.source);
        const source = await exactActionView(client, caller, offer.source);
        if (!source?.availability.available) throw new ActionError("actions.offer_source_changed", "Original action provider withdrawn", { text_key: "workbench.home.error.item-changed" });
      } };
      return { title: offer.title, result: await client.invoke(guarded, offer.action, offer.input) };
    }),
  ];
}
