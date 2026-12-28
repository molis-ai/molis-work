import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { feedbackFor, GATEWAY_FEEDBACK, GATEWAY_TOOLS, type GatewayFeedback } from "../gateway-prompts.js";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { listArg, providerTextOwner, recurrenceValueText, textArgs, tryOwnedTextRef, tryUiText, WORKBENCH_TEXT_OWNER, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FRAGMENT_OFFERS_INPUT_SCHEMA, type FragmentGranularity, isIrreversible, ActionError, type ServiceSelection, type ActionFieldWords, COMMON_ACTION_FIELD_KEYS, actionFieldChild, actionFieldChoiceTextRef, actionFieldChoiceWords, actionFieldItemsSchema, actionFieldLabelSource, actionFieldOptions, actionFieldValue, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionDigest, reviewField, reviewText } from "../review-decisions.js";
import { actionRefOf } from "./prologue-common.js";
import { OFFER_CARD_ITEMS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentActionOffer, AgentOfferCard, AgentOfferItem, AgentRunOffer, AgentReviewWords, AgentToolOperationReviewDocument, AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import { asksEachTime, toolFeedback } from "./prologue-action-invocation.js";
import { parseCapability, gatewayInput } from "./prologue-action-invocation.js";

/** What the person reviews of a gateway or single-action call: a suggestion's words, the exact input, and each field of it under the action's own labels. */

/** A suggestion's own words beside its action: the button, what clicking does, what the person may adjust and what is still missing. */
export function offerWords(args: Record<string, unknown>, feedback: GatewayFeedback): Pick<AgentActionOffer, "title" | "summary" | "editable" | "missing"> {
  const text = (value: unknown, field: string, max: number) => { if (typeof value !== "string" || !value.trim() || value.length > max) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("offerLength", { field, max }), { text_key: "common.error.invalid" })); return value.trim(); };
  const editable = Array.isArray(args.editable) ? args.editable.filter((item): item is string => typeof item === "string") : undefined;
  const missing = Array.isArray(args.missing) ? args.missing.flatMap(item => item && typeof item === "object" && typeof (item as { field?: unknown }).field === "string" && typeof (item as { question?: unknown }).question === "string"
    ? [{ field: (item as { field: string }).field, question: (item as { question: string }).question }] : []) : undefined;
  return { title: text(args.title, "title", 40), summary: text(args.summary, "summary", 600), ...(editable?.length ? { editable } : {}), ...(missing?.length ? { missing } : {}) };
}

/** Several things for one card, each told apart by what it names. A shape that is none of the three is refused whole: half of what was meant would mislead. */
export function offerCard(args: Record<string, unknown>, feedback: GatewayFeedback): AgentOfferCard {
  const wrong = () => toolFeedback(new ActionError("actions.input_invalid", feedback("offerItems", { most: OFFER_CARD_ITEMS }), { text_key: "common.error.invalid" }));
  const { title, summary } = offerWords(args, feedback), items = args.items, named = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  if (!Array.isArray(items) || items.length < 2 || items.length > OFFER_CARD_ITEMS || args.capability_id !== undefined) throw wrong();
  return { title, summary, items: items.map((item: unknown): AgentOfferItem => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw wrong();
    const one = item as Record<string, unknown>, subject = named(one.subject_kind) && named(one.subject_id) ? { kind: one.subject_kind, id: one.subject_id } : undefined;
    if (named(one.capability_id)) {
      if (!named(one.provider_id)) throw wrong();
      return { kind: "action", offer: { ...offerWords(one, feedback), reference: { capability_id: one.capability_id, provider_id: one.provider_id }, input: one.input ?? {} } };
    }
    if (named(one.block_id)) {
      if (!named(one.plugin_id)) throw wrong();
      return { kind: "figure", plugin_id: one.plugin_id, block_id: one.block_id, ...(subject ? { subject } : {}) };
    }
    if (!subject) throw wrong();
    return { kind: "object", subject };
  }) };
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

interface ValuePresentation {
  readonly words: AgentReviewWords;
  /** True when `words` holds the declared words of a `oneOf`/`anyOf` choice (a platform key or the plugin's `title_text`), so no static fallback `value` should shadow it. */
  readonly structuredChoice?: true;
}

/** A plugin's own word (`title_text`) bound to the plugin that declares the action, with the plain title it stands for. */
const ownWord = (text: TextRef | undefined, title: string, owner: TextOwner | null): OwnedTextRef | null => {
  const own = text && owner && tryOwnedTextRef(text, owner);
  return own ? "literal" in own ? own : { ...own, fallback: title } : null;
};

/** The words a declared choice value reads in: an allowlisted platform key, or the declaring plugin's own. */
function choiceWord(value: string, declared: unknown, owner: TextOwner | null): OwnedTextRef | undefined {
  const words = actionFieldChoiceWords(value, declared);
  return actionFieldChoiceTextRef(value, declared) ?? ownWord(words?.title_text, words?.title ?? value, owner) ?? undefined;
}

/** A yes/no, an annotated `oneOf`/`anyOf` choice, or a list of names/choices reads in words; any other value is shown as the data it is. */
function valueWords(value: unknown, declared: unknown, owner: TextOwner | null): ValuePresentation | undefined {
  if (typeof value === "boolean") return { words: [{ owner: "workbench", key: value ? "common.generated.yes" : "common.generated.no" }] };
  if (typeof value === "string") {
    const choice = choiceWord(value, declared, owner);
    return choice ? { words: [choice], structuredChoice: true } : undefined;
  }
  if (Array.isArray(value) && value.every(item => typeof item === "string")) {
    const itemsSchema = actionFieldItemsSchema(declared);
    if (itemsSchema !== undefined) {
      const choiceRefs = value.map(item => choiceWord(item, itemsSchema, owner));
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

function inputField(key: string, value: unknown, declared: ActionFieldWords | undefined, owner: TextOwner | null): AgentToolReviewField {
  const label = actionFieldLabelSource(key, declared), presented = valueWords(value, declared, owner);
  const label_text: AgentReviewWords = [label.defaultKey ? { owner: "workbench", key: COMMON_ACTION_FIELD_KEYS[label.defaultKey] } : ownWord(label.title_text, label.label, owner) ?? label.label];
  if (presented?.structuredChoice) return { key: label.defaultKey ?? key, label_text, value_text: presented.words };
  return { key: label.defaultKey ?? key, label_text,
    value: cutWithEllipsis(reviewValue(key, value, declared), 4000, { prefixLength: 4000 }),
    ...(presented ? { value_text: presented.words } : {}), ...(typeof value === "string" ? { subject: true } : {}) };
}

const selectionSize = {
  word: "workbench.assistant-review.selection.word", range: "workbench.assistant-review.selection.range",
  block: "workbench.assistant-review.selection.block", blocks: "workbench.assistant-review.selection.blocks",
  object: "workbench.assistant-review.selection.object", objects: "workbench.assistant-review.selection.objects",
} as const satisfies Record<FragmentGranularity, string>;

/** Only for the shared fragment schema. Keep the selection verbatim and the source identifiable.
 * References, role metadata and file bytes remain available under exact arguments. */
function selectionFields(child: string, value: unknown): AgentToolReviewField[] | undefined {
  if (child === "granularity" && typeof value === "string" && Object.hasOwn(selectionSize, value))
    return [reviewField("selection-scope", { value_text: [reviewText(selectionSize[value as FragmentGranularity])] })];
  if (child === "targets" && Array.isArray(value) && value.length) {
    const fields: AgentToolReviewField[] = [];
    for (const item of value as unknown[]) {
      if (!item || typeof item !== "object" || !("text" in item) || typeof item.text !== "string") return;
      const ref = "ref" in item ? item.ref : undefined;
      const title = ref && typeof ref === "object" && "title" in ref ? ref.title : undefined;
      const content = item.text || (typeof title === "string" ? title : undefined);
      if (!content) return;
      fields.push(reviewField("selected-content", { value: content }));
    }
    return fields;
  }
  if (child === "heading_path" && Array.isArray(value) && value.every(item => typeof item === "string"))
    return [reviewField("section", { value_text: [{ owner: "workbench", key: "common.generated.formatted", args: textArgs({ value: listArg(value) }) }] })];
  if (!value || typeof value !== "object") return;
  if (child === "file" && "media_type" in value && typeof value.media_type === "string")
    return [reviewField("file-type", { value: value.media_type })];
  if (child === "object" || child === "belongs_to") {
    const title = "title" in value && value.title;
    const name = typeof title === "string" && title || ("id" in value && value.id);
    if (typeof name === "string") return [reviewField(child === "object" ? "source" : "parent", { value: name })];
  }
}

/** Bookkeeping a person does not decide: the card itself is the confirmation, and the retry key means nothing to them. */
const BOOKKEEPING_FIELDS = new Set(["idempotency_key", "user_confirmed"]);

/** The input as a person reads it: each field by its declared title, text as text; the exact JSON stays a field of its own. */
export function inputFields(schema: Record<string, unknown>, input: unknown, owner: TextOwner | null = null): AgentToolReviewField[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    const presented = valueWords(input, schema, owner);
    if (presented?.structuredChoice) return [reviewField("content", { value_text: presented.words })];
    return [reviewField("content", { value: reviewValue("", input, schema), ...(presented ? { value_text: presented.words } : {}) })];
  }
  const properties = (schema.properties && typeof schema.properties === "object" ? schema.properties : {}) as Record<string, ActionFieldWords>;
  // Each supplied business value stays visible, except the two bookkeeping fields.
  return Object.entries(input as Record<string, unknown>).flatMap(([key, value]) => {
    if (value === undefined || BOOKKEEPING_FIELDS.has(key)) return [];
    // One level of nesting reads field by field, as the person would name them.
    if (value && typeof value === "object" && !Array.isArray(value) && (value as { type?: unknown }).type !== "doc" && recurrenceValueText(properties[key], value) === null) {
      const children = Object.entries(value);
      const fragment = key === "fragment" && isDeepStrictEqual(properties[key], FRAGMENT_OFFERS_INPUT_SCHEMA.properties.fragment);
      if (children.length) return children.flatMap(([child, inner]) => {
        if (inner === undefined || BOOKKEEPING_FIELDS.has(child)) return [];
        const fields = fragment ? selectionFields(child, inner) : undefined;
        return fields ?? [inputField(child, inner, actionFieldChild(properties[key], child), owner)];
      });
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
  const proposal = sent && typeof sent === "object" && !Array.isArray(sent) ? sent as Record<string, unknown> : {};
  const delivery = accountSelection?.delivery;
  const { provider } = view, owner = provider.kind === "system" ? WORKBENCH_TEXT_OWNER : providerTextOwner(provider);
  // Bind signed labels to the provider once. A string shown under the owner's label stays in the exact inputs,
  // but need not be repeated among the ordinary top-level fields.
  const featured = new Set<string>();
  const pluginReview = review && { kind: review.kind, title_text: [ownWord(review.title_text, review.title, owner) ?? review.title],
    fields: review.fields.flatMap(({ field, label, label_text }) => {
      const value = proposal[field];
      if (typeof value !== "string" || featured.has(field)) return [];
      featured.add(field);
      return [{ label_text: [ownWord(label_text, label, owner) ?? label], value }];
    }) };
  const ordinary = featured.size ? Object.fromEntries(Object.entries(proposal).filter(([key]) => !featured.has(key))) : sent;
  // A name with arguments of its own is composed only where every owner's words are at hand: the plain title stands for it here.
  const named = provider.title_args ? undefined : provider.title_text;
  const action_text = [named && "key" in named && named.owner === owner?.owner ? { ...named, fallback: provider.title } : provider.title, " · ", ownWord(view.action.title_text, view.action.title, owner) ?? view.action.title];
  const summary_text = accountSelection?.label ? [...action_text, " · ", accountSelection.label] : action_text;
  return { kind: "tool-operation", tool, summary_text, action_text, ...(pluginReview ? { plugin_review: pluginReview } : {}), fields: [
    reviewField("effect", { value_text: [reviewText(effect === "read" ? "workbench.assistant-review.value.scoped-query"
      : isIrreversible(effect) ? "workbench.assistant-review.value.irreversible" : "workbench.assistant-review.value.reversible")] }),
    ...view.action.execution?.cost === "metered" ? [reviewField("cost", { value_text: [reviewText("workbench.assistant-review.value.metered")] })] : [],
    ...delivery ? [
      reviewField("site", { value: [delivery.method + " " + delivery.url, ...Object.entries(delivery.headers ?? {}).map(([key, value]) => key + ": " + value)].join("\n"), format: "exact" }),
      reviewField("content", { value: typeof delivery.content === "string" ? delivery.content : JSON.stringify(delivery.content, null, 2), format: "exact" }),
    ] : inputFields(view.action.input_schema, ordinary, owner),
    reviewField("exact-arguments", { value: JSON.stringify(sent, null, 2), format: "exact" }),
    reviewField("capability", { value: `${view.action.description} (${view.capability_id}, ${view.provider.provider_id})`, format: "exact" }),
  ] } satisfies AgentToolOperationReviewDocument;
}
