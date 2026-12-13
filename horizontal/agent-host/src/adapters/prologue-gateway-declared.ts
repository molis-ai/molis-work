import { type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";

export function scenarioDescription(view: ActionView): string {
  const pack = view.action.agent_scenario;
  return pack ? [pack.title, pack.instructions].join("\n") : "";
}

export function mayRunDirect(view: ActionView, permitted: boolean | undefined): boolean {
  return Boolean(permitted && !view.action.agent_scenario?.review);
}

export function actionReads(view: ActionView): boolean {
  return view.operation === "query" && view.action.effect === "read";
}

/**
 * What read-capability, change-capability and change-reversible take: the exact identity find-capabilities returned, and the input.
 * Open on purpose: the runtime drops keys a closed schema does not list, so a field written beside the identity would vanish and the
 * capability would run on what is left. Open, it reaches the gateway, which refuses it with the contract (suggest-action likewise).
 *
 * Tool schemas remain byte-identical across turns to preserve the KV-cache prefix (P1-16); discovered capability
 * parameter schemas travel in `find-capabilities` tool results and input-refusal tool messages.
 */
export const CAPABILITY_PARAMETERS = { type: "object", properties: {
  capability_id: { type: "string" }, provider_id: { type: "string" },
  input: { type: ["object", "array", "string", "number", "boolean", "null"], description: "Use the exact input_schema from find-capabilities. For an object schema, put the named fields inside input and use {} when it has no properties. Use a positional array only if the schema declares an array. Leave input out if the schema requires an empty array." },
}, required: ["capability_id", "provider_id"], additionalProperties: true };

/** What suggest-action takes: the button's words beside the same identity and input. */
export const SUGGEST_PARAMETERS = { type: "object", properties: {
  title: { type: "string", description: "The button's words, verb first, at most 40 characters, e.g. \"加入计划（3 项）\"." },
  summary: { type: "string", description: "What clicking does in the person's words: which object, which key values, dates with their day and time zone." },
  capability_id: { type: "string" }, provider_id: { type: "string" },
  input: { type: ["object", "array", "string", "number", "boolean", "null"], description: "The full prepared JSON value matching input_schema from find-capabilities. For an object schema, put every required field inside input, including a field named title. The button title and summary do not supply business fields." },
  editable: { type: "array", items: { type: "string" }, description: "Top-level input fields the person may adjust before running it." },
  missing: { type: "array", items: { type: "object", properties: { field: { type: "string" }, question: { type: "string" } }, required: ["field", "question"] }, description: "Required fields you could not fill, each with the question to ask." },
}, required: ["title", "summary", "capability_id", "provider_id", "input"], additionalProperties: true };
