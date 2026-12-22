import { feedbackFor, type GatewayFeedback } from "../gateway-prompts.js";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { listArg, recurrenceValueText, textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isIrreversible, ActionError, type ServiceSelection, type COMMON_ACTION_FIELD_KEYS, actionFieldChoiceTextRef, actionFieldItemsSchema, actionFieldLabelSource, actionFieldOptions, actionFieldValue, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { reviewField, reviewText } from "../review-decisions.js";
import type { AgentActionOffer, AgentReviewWords, AgentToolOperationReviewDocument, AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import { toolFeedback } from "./prologue-action-invocation.js";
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

interface ReadableProperty { title?: string; description?: string; properties?: Record<string, ReadableProperty> }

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

const INPUT_KEYS = {
  title: "workbench.assistant-review.field.title",
  name: "workbench.assistant-review.field.name",
  text: "workbench.assistant-review.field.text",
  body: "workbench.assistant-review.field.body",
  content: "workbench.assistant-review.field.content",
  notes: "workbench.assistant-review.field.notes",
  note: "workbench.assistant-review.field.note",
  description: "workbench.assistant-review.field.description",
  summary: "workbench.assistant-review.field.summary",
  kind: "workbench.assistant-review.field.kind",
  type: "workbench.assistant-review.field.type",
  status: "workbench.assistant-review.field.status",
  priority: "workbench.assistant-review.field.priority",
  category_id: "workbench.assistant-review.field.category_id",
  tags: "workbench.assistant-review.field.tags",
  url: "workbench.assistant-review.field.url",
  date: "workbench.assistant-review.field.date",
  start_date: "workbench.assistant-review.field.start_date",
  end_date: "workbench.assistant-review.field.end_date",
  due_date: "workbench.assistant-review.field.due_date",
  start_time: "workbench.assistant-review.field.start_time",
  end_time: "workbench.assistant-review.field.end_time",
  time_zone: "workbench.assistant-review.field.time_zone",
  starts_at: "workbench.assistant-review.field.starts_at",
  ends_at: "workbench.assistant-review.field.ends_at",
  remind_at: "workbench.assistant-review.field.remind_at",
  expected_revision: "workbench.assistant-review.field.expected_revision",
  expected_version: "workbench.assistant-review.field.expected_version",
  id: "workbench.assistant-review.field.id",
  item: "workbench.assistant-review.field.item",
  markdown: "workbench.assistant-review.field.markdown",
  folder_id: "workbench.assistant-review.field.folder_id",
  project_id: "workbench.assistant-review.field.project_id",
  starred: "workbench.assistant-review.field.starred",
} as const satisfies Record<keyof typeof COMMON_ACTION_FIELD_KEYS, `workbench.assistant-review.field.${string}`>;

function inputField(key: string, value: unknown, declared?: ReadableProperty): AgentToolReviewField {
  const label = actionFieldLabelSource(key, declared), presented = valueWords(value, declared);
  const label_text = [label.defaultKey ? reviewText(INPUT_KEYS[label.defaultKey]) : label.label];
  if (presented?.structuredChoice) return { key: label.defaultKey ?? key, label_text, value_text: presented.words };
  return { key: label.defaultKey ?? key, label_text,
    value: cutWithEllipsis(reviewValue(key, value, declared), 4000, { prefixLength: 4000 }),
    ...(presented ? { value_text: presented.words } : {}), ...(typeof value === "string" ? { subject: true } : {}) };
}

/** Bookkeeping a person does not decide: the card itself is the confirmation, and the retry key means nothing to them. */
const BOOKKEEPING_FIELDS = new Set(["idempotency_key", "user_confirmed"]);

/** The input as a person reads it: each field by its declared title, text as text; the exact JSON stays a field of its own. */
export function inputFields(schema: Record<string, unknown>, input: unknown): AgentToolReviewField[] {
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
        ? [] : [inputField(child, inner, properties[key]?.properties?.[child])]);
    }
    return [inputField(key, value, properties[key])];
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
    ] : inputFields(view.action.input_schema, sent),
    reviewField("exact-arguments", { value: JSON.stringify(sent, null, 2), format: "exact" }),
    reviewField("capability", { value: `${view.action.description} (${view.capability_id}, ${view.provider.provider_id})`, format: "exact" }),
  ] } satisfies AgentToolOperationReviewDocument;
}
