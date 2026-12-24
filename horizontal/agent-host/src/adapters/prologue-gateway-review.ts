import { randomUUID } from "node:crypto";
import { feedbackFor, GATEWAY_FEEDBACK, GATEWAY_TOOLS, type GatewayFeedback } from "../gateway-prompts.js";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { listArg, providerTextOwner, recurrenceValueText, textArgs, tryOwnedTextRef, tryUiText, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isIrreversible, ActionError, type ServiceSelection, type ActionFieldWords, COMMON_ACTION_FIELD_KEYS, actionFieldChoiceTextRef, actionFieldItemsSchema, actionFieldLabelSource, actionFieldOptions, actionFieldValue, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionDigest, reviewField, reviewText } from "../review-decisions.js";
import { actionRefOf } from "./prologue-common.js";
import type { AgentActionOffer, AgentRunOffer, AgentReviewWords, AgentToolOperationReviewDocument, AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import { asksEachTime, toolFeedback } from "./prologue-action-invocation.js";
import { parseCapability, gatewayInput } from "./prologue-action-invocation.js";

/** What the person reviews of a gateway or single-action call: a suggestion's words, the exact input, and each field of it under the action's own labels. */

/** A suggestion's own words beside its action: the button, what clicking does, what the person may adjust and what is still missing. */
export function offerWords(args: Record<string, unknown>, feedback: GatewayFeedback): Pick<AgentActionOffer, "title" | "summary" | "editable" | "missing"> {
  const text = (value: unknown, field: string, max: number) => { if (typeof value !== "string" || !value.trim() || value.length > max) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("offerLength", { field, max }), { text_key: "common.error.invalid" })); return value.trim(); };
  const editable = Array.isArray(args.editable) ? args.editable.filter((item): item is string => typeof item === "string").slice(0, 20) : undefined;
  const missing = Array.isArray(args.missing) ? args.missing.flatMap(item => item && typeof item === "object" && typeof (item as { field?: unknown }).field === "string" && typeof (item as { question?: unknown }).question === "string"
    ? [{ field: (item as { field: string }).field, question: (item as { question: string }).question.slice(0, 300) }] : []).slice(0, 10) : undefined;
  return { title: text(args.title, "title", 40), summary: text(args.summary, "summary", 600), ...(editable?.length ? { editable } : {}), ...(missing?.length ? { missing } : {}) };
}

/** What a suggestion's record may weigh: the SDK would cut a longer result short, and the run would keep half a button. */
const OFFER_RECORD_BYTES = 32 * 1024;

/**
 * A suggestion the round itself records: the tool's own result, which the run's view reads back (`rememberOffer`). It runs nothing and
 * queues no review; the click is the person's confirmation, checked then against the action as it is and this digest of what was offered.
 */
export function roundOfferRecord(view: ActionView, words: ReturnType<typeof offerWords>, input: unknown, feedback: GatewayFeedback): string {
  if (asksEachTime(view)) throw toolFeedback(new ActionError("actions.gateway_mismatch", feedback("offerAsks"), { text_key: "common.error.invalid" }));
  const offer: AgentRunOffer = { offer_id: randomUUID(), offered_at: new Date().toISOString(), ...words, reference: actionRefOf(view), input, action_digest: actionDigest(view) };
  const record = JSON.stringify({ offered: offer.offer_id, offer, note: GATEWAY_FEEDBACK.offered.body });
  if (Buffer.byteLength(record) > OFFER_RECORD_BYTES) throw toolFeedback(new ActionError("actions.input_too_large", feedback("offerLimit", { limit: OFFER_RECORD_BYTES / 1024 }), { text_key: "common.error.too-large" }));
  feedback("offered");
  return record;
}

interface ReadableProperty extends ActionFieldWords {
  properties?: Record<string, ReadableProperty>; anyOf?: readonly ReadableProperty[]; oneOf?: readonly ReadableProperty[];
}

/** What a field says of one of its own fields, also where the object is nullable or one of several forms. */
function childProperty(declared: ReadableProperty | undefined, child: string): ReadableProperty | undefined {
  if (!declared) return undefined;
  if (declared.properties && Object.hasOwn(declared.properties, child)) return declared.properties[child];
  for (const form of [...declared.anyOf ?? [], ...declared.oneOf ?? []]) {
    const found = childProperty(form, child);
    if (found) return found;
  }
  return undefined;
}

interface ValuePresentation {
  readonly words: AgentReviewWords;
  /** True when `words` holds structured platform choice keys (`oneOf`/`anyOf` `$comment: "i18n:..."`), so no static fallback `value` should shadow it. */
  readonly structuredChoice?: true;
}

/** A yes/no, an annotated `oneOf`/`anyOf` choice, or a list of names/choices reads in words; any other value is shown as the data it is. */
function valueWords(value: unknown, declared?: unknown): ValuePresentation | undefined {
  if (typeof value === "boolean") return { words: [{ owner: "workbench", key: value ? "common.generated.yes" : "common.generated.no" }] };
  if (typeof value === "string") {
    const choice = actionFieldChoiceTextRef(value, declared);
    return choice ? { words: [choice], structuredChoice: true } : undefined;
  }
  if (Array.isArray(value) && value.every(item => typeof item === "string")) {
    const itemsSchema = actionFieldItemsSchema(declared);
    if (itemsSchema !== undefined) {
      const choiceRefs = value.map(item => actionFieldChoiceTextRef(item, itemsSchema));
      if (choiceRefs.some(Boolean)) {
        const labels = new Map(actionFieldOptions(itemsSchema, tryUiText)?.map(option => [option.value, option.label]));
        const words: (string | OwnedTextRef)[] = value.flatMap((item, index) => {
          const word: string | OwnedTextRef = choiceRefs[index] ?? cutWithEllipsis(labels.get(item) ?? item, 4000, { prefixLength: 4000 });
          return index ? [{ owner: "workbench", key: "common.punctuation.clause-separator" }, word] : [word];
        });
        return { words, structuredChoice: true };
      }
      const options = actionFieldOptions(itemsSchema, tryUiText);
      if (options) {
        const labels = new Map(options.map(option => [option.value, option.label]));
        return { words: [{ owner: "workbench", key: "common.generated.formatted", args: textArgs({ value: listArg(value.map(item => labels.get(item) ?? item)) }) }] };
      }
    }
    return { words: [{ owner: "workbench", key: "common.generated.formatted", args: textArgs({ value: listArg(value) }) }] };
  }
  return undefined;
}

const reviewValue = (key: string, value: unknown, declared?: unknown) =>
  recurrenceValueText(declared, value) ?? (actionFieldValue(key, value, declared, tryUiText) || JSON.stringify(value) || "");

function inputField(key: string, value: unknown, declared: ReadableProperty | undefined, owner: TextOwner | null): AgentToolReviewField {
  const label = actionFieldLabelSource(key, declared), presented = valueWords(value, declared);
  const own = label.title_text && owner && tryOwnedTextRef(label.title_text, owner);
  const label_text: AgentReviewWords = [label.defaultKey ? { owner: "workbench", key: COMMON_ACTION_FIELD_KEYS[label.defaultKey] } : own ? { ...own, fallback: label.label } : label.label];
  if (presented?.structuredChoice) return { key: label.defaultKey ?? key, label_text, value_text: presented.words };
  return { key: label.defaultKey ?? key, label_text,
    value: cutWithEllipsis(reviewValue(key, value, declared), 4000, { prefixLength: 4000 }),
    ...(presented ? { value_text: presented.words } : {}), ...(typeof value === "string" ? { subject: true } : {}) };
}

/** Bookkeeping a person does not decide: the card itself is the confirmation, and the retry key means nothing to them. */
const BOOKKEEPING_FIELDS = new Set(["idempotency_key", "user_confirmed"]);

/** The input as a person reads it: each field by its declared title, text as text; the exact JSON stays a field of its own. */
export function inputFields(schema: Record<string, unknown>, input: unknown, owner: TextOwner | null = null): AgentToolReviewField[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    const presented = valueWords(input, schema);
    if (presented?.structuredChoice) return [reviewField("content", { value_text: presented.words })];
    return [reviewField("content", { value: reviewValue("", input, schema), ...(presented ? { value_text: presented.words } : {}) })];
  }
  const properties = (schema.properties && typeof schema.properties === "object" ? schema.properties : {}) as Record<string, ReadableProperty>;
  // Each supplied business value stays visible, except the two bookkeeping fields.
  return Object.entries(input as Record<string, unknown>).flatMap(([key, value]) => {
    if (value === undefined || BOOKKEEPING_FIELDS.has(key)) return [];
    // One level of nesting reads field by field, as the person would name them.
    if (value && typeof value === "object" && !Array.isArray(value) && (value as { type?: unknown }).type !== "doc" && recurrenceValueText(properties[key], value) === null) {
      const children = Object.entries(value);
      if (children.length) return children.flatMap(([child, inner]) => inner === undefined || BOOKKEEPING_FIELDS.has(child)
        ? [] : [inputField(child, inner, childProperty(properties[key], child), owner)]);
    }
    return [inputField(key, value, properties[key], owner)];
  });
}

/** The readable review for a requested change: which capability, from whom, what it does, with the exact input. */
export function gatewayReview(input: string, view: ActionView, tool: string = GATEWAY_TOOLS.change, accountSelection?: ServiceSelection) {
  const args = JSON.parse(input) as Record<string, unknown>;
  const parsed = parseCapability(feedbackFor(), args);
  return actionToolReview(view, tool, gatewayInput(view, parsed), accountSelection);
}

/** Both the round's fixed tools and its searchable gateway present the view held for the original proposal. */
export function actionToolReview(view: ActionView, tool: string, sent: unknown, accountSelection?: ServiceSelection) {
  const effect = view.action.effect;
  const review = view.action.agent_scenario?.review;
  const proposal = sent && typeof sent === 'object' && !Array.isArray(sent) ? sent as Record<string, unknown> : {};
  const pluginReview = review && { kind: review.kind, title: review.title, fields: review.fields.flatMap(({ field, label }) =>
    typeof proposal[field] === 'string' ? [{ label, value: proposal[field] }] : []) };
  const delivery = accountSelection?.delivery;
  const summary_text = [view.provider.title, view.action.title, accountSelection?.label].filter(Boolean).flatMap((part, index) => index ? [" · ", part!] : [part!]);
  return { kind: "tool-operation", tool, summary_text, ...(pluginReview ? { plugin_review: pluginReview } : {}), fields: [
    reviewField("effect", { value_text: [reviewText(effect === "read" ? "workbench.assistant-review.value.scoped-query"
      : isIrreversible(effect) ? "workbench.assistant-review.value.irreversible" : "workbench.assistant-review.value.reversible")] }),
    ...delivery ? [
      reviewField("site", { value: [delivery.method + " " + delivery.url, ...Object.entries(delivery.headers ?? {}).map(([key, value]) => key + ": " + value)].join("\n"), format: "exact" }),
      reviewField("content", { value: typeof delivery.content === "string" ? delivery.content : JSON.stringify(delivery.content, null, 2), format: "exact" }),
    ] : inputFields(view.action.input_schema, sent, providerTextOwner(view.provider)),
    reviewField("exact-arguments", { value: JSON.stringify(sent, null, 2), format: "exact" }),
    reviewField("capability", { value: `${view.action.description} (${view.capability_id}, ${view.provider.provider_id})`, format: "exact" }),
  ] } satisfies AgentToolOperationReviewDocument;
}
