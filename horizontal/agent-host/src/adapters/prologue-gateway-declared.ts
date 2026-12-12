import type { PackParameterBranches } from "@prologue/sdk";
import { isIrreversible, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenRole } from "@molis-ai/molis-work-contracts/services/agent-host";

type Gateway = NonNullable<AgentFrozenRole["action_gateway"]>;

/** Model labels never come from the localized provider, action, parameter or review titles. */
export function actionDescription(view: ActionView): string {
  const effect = actionReads(view) ? "Read only" : isIrreversible(view.action.effect) ? "Irreversible change" : "Change";
  const id = `${view.provider.provider_id} / ${view.capability_id}`;
  return [`${effect} [${id}]`, view.action.description, view.action.agent_scenario?.instructions].filter(Boolean).join("\n");
}

/** Only visit schema positions. A property named title, literal values, defaults and examples are business data. */
export function actionInputSchema(schema: ActionView["action"]["input_schema"]) {
  const result = structuredClone(schema);
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const node = value as Record<string, unknown>;
    delete node.title;
    for (const key of ["properties", "patternProperties", "dependentSchemas", "$defs", "definitions"]) {
      const children = node[key];
      if (children && typeof children === "object") Object.values(children).forEach(visit);
    }
    for (const key of ["items", "prefixItems", "additionalProperties", "contains", "oneOf", "allOf", "anyOf", "not", "if", "then", "else"]) visit(node[key]);
  }
  visit(result);
  return result;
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
 */
export const CAPABILITY_PARAMETERS = { type: "object", properties: {
  capability_id: { type: "string", description: "The exact capability id in the current catalog." },
  provider_id: { type: "string", description: "The provider id on the same entry. A display name cannot identify a provider." },
  input: { type: ["object", "array", "string", "number", "boolean", "null"], description: "Use the exact input_schema from find-capabilities. For an object schema, put the named fields inside input and use {} when it has no properties. Use a positional array only if the schema declares an array. Leave input out if the schema requires an empty array." },
}, required: ["capability_id", "provider_id"], additionalProperties: true };

/** What suggest-action takes: the button's words beside the same identity and input. */
export const SUGGEST_PARAMETERS = { type: "object", properties: {
  title: { type: "string", description: "The button's words, verb first, at most 40 characters, e.g. \"Add three items to the plan\"." },
  summary: { type: "string", description: "What clicking does in the person's words: which object, which key values, dates with their day and time zone." },
  capability_id: { type: "string", description: "The exact capability id in the current catalog." },
  provider_id: { type: "string", description: "The provider id on the same entry. A display name cannot identify a provider." },
  input: { type: ["object", "array", "string", "number", "boolean", "null"], description: "The full prepared JSON value matching input_schema from find-capabilities. For an object schema, put every required field inside input, including a field named title. The button title and summary do not supply business fields." },
  editable: { type: "array", items: { type: "string" }, description: "Top-level input fields the person may adjust before running it." },
  missing: { type: "array", items: { type: "object", properties: { field: { type: "string" }, question: { type: "string" } }, required: ["field", "question"] }, description: "Required fields you could not fill, each with the question to ask." },
}, required: ["title", "summary", "capability_id", "provider_id", "input"], additionalProperties: true };

/**
 * How much of what a round found is declared. The tools stay the same few (the Assistant's main round is already past
 * the runtime's deferral limit, BL-145), so the found capabilities ride on their `input`: at most this many per tool, a
 * schema up to this size, and this much for all of them in one request. Past that the oldest found are left out;
 * they are still callable, and find-capabilities still shows their schema.
 */
const PER_TOOL = 12;
const PER_BRANCH = 8 * 1024;
const PER_REQUEST = 24 * 1024;
const KEPT = 48;

type Tool = "read-capability" | "change-capability" | "change-reversible" | "suggest-action";

/**
 * The capabilities this round found, declared on the tools that call them.
 *
 * A tool's `input` becomes one branch per found capability (its identity as the title, the directory's own
 * input_schema as the body) beside the generic value it was registered with. Nothing else changes: the runtime still
 * checks calls against the registration, and gatewayProblem still checks the input against the capability's contract
 * before any review. Found ones belong to this round: a new round, or the Host after a restart, starts with none.
 */
export function declaredCapabilities(gateway: Gateway) {
  const found = new Map<string, { view: ActionView; direct: boolean }>();
  let answer: ReadonlyMap<Tool, readonly Record<string, unknown>[]> | undefined;
  const fits = (tool: Tool, row: { view: ActionView; direct: boolean }) => {
    const reads = actionReads(row.view);
    if (tool === "read-capability") return reads;
    if (tool === "suggest-action") return !!gateway.client.offer;
    return gateway.operate && !reads && (tool === "change-capability" || row.direct);
  };
  const branch = ({ view }: { view: ActionView }): Record<string, unknown> =>
    ({ ...actionInputSchema(view.action.input_schema), title: view.capability_id, description: actionDescription(view) });
  const allocate = (): ReadonlyMap<Tool, readonly Record<string, unknown>[]> => {
    const rows = [...found.values()];
    const tools: Tool[] = ["read-capability", "change-capability", "change-reversible", "suggest-action"];
    // Drop the oldest found until everything fits in one request.
    for (let from = 0; from < rows.length; from++) {
      const per = new Map(tools.map(tool => [tool, rows.slice(from).filter(row => fits(tool, row)).map(branch)
        .filter(one => JSON.stringify(one).length <= PER_BRANCH).slice(-PER_TOOL)] as const));
      if ([...per.values()].flat().reduce((bytes, one) => bytes + JSON.stringify(one).length, 0) <= PER_REQUEST) return per;
    }
    return new Map();
  };
  /** Found by find-capabilities and usable now (one that cannot run has no schema to call it with). */
  const note = (view: ActionView): void => {
    if (!view.availability.available) return;
    const key = JSON.stringify([view.capability_id, view.provider.provider_id]);
    // A capability found or attempted again is current context; it must not stay evicted by an older lookup.
    found.delete(key);
    found.set(key, { view, direct: mayRunDirect(view, gateway.client.direct?.(view)) });
    while (found.size > KEPT) found.delete(found.keys().next().value!);
    answer = undefined;
  };
  const parameterBranches: PackParameterBranches = tool => {
    answer ??= allocate();
    const list = answer.get(tool as Tool);
    return list?.length ? { input: list } : undefined;
  };
  return { note, parameterBranches };
}
