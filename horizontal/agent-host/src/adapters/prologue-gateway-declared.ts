import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ACTION_EFFECTS, CAPABILITY_FIELDS, SUGGEST_FIELDS } from "../gateway-prompts.js";
import type { RoundParameterBranches } from "./prologue-action-tools.js";
import { actionSchemaForModel, isIrreversible, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenRole } from "@molis-ai/molis-work-contracts/services/agent-host";

type Gateway = NonNullable<AgentFrozenRole["action_gateway"]>;

/** One exact identity as the round saw it offered: capability and provider together. */
export const identityKey = (args: ExactActionReference) => JSON.stringify([args.provider_id, args.capability_id]);
export const offeredKey = (view: ActionView) => identityKey({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

/** This tool has exactly one target, fixed by the plugin that started the read-only round. */
export const ROUND_REPORT_TOOL = "report-round";

/** Carry the declared effect alongside its projection. A title or a tool result cannot select a label. */
export function actionEffect(view: ActionView): OwnedPrompt {
  return actionReads(view) ? ACTION_EFFECTS.read : isIrreversible(view.action.effect) ? ACTION_EFFECTS.irreversible : ACTION_EFFECTS.change;
}

/** Model labels never come from the localized provider, action, parameter or review titles. */
export function actionDescription(view: ActionView): string {
  const effect = actionEffect(view).body;
  const id = `${view.provider.provider_id} / ${view.capability_id}`;
  return [`${effect} [${id}]`, view.action.description, view.action.agent_scenario?.title, view.action.agent_scenario?.instructions].filter(Boolean).join("\n");
}

export function mayRunDirect(view: ActionView, permitted: boolean | undefined): boolean {
  return Boolean(permitted && !view.action.agent_scenario?.review);
}

export function actionReads(view: ActionView): boolean {
  return view.operation === "query" && view.action.effect === "read";
}

export function accountPostQuery(view: ActionView): boolean {
  const post = view.action.account?.post;
  return actionReads(view) && !!post && post.graphql === undefined;
}

/**
 * What read-capability, change-capability and change-reversible take: the exact identity find-capabilities returned, and the input.
 * Open on purpose: the runtime drops keys a closed schema does not list, so a field written beside the identity would vanish and the
 * capability would run on what is left. Open, it reaches the gateway, which refuses it with the contract (suggest-action likewise).
 */
export const CAPABILITY_PARAMETERS = { type: "object", properties: {
  capability_id: { type: "string", description: CAPABILITY_FIELDS.id.body },
  provider_id: { type: "string", description: CAPABILITY_FIELDS.provider.body },
  input: { type: ["object", "array", "string", "number", "boolean", "null"], description: CAPABILITY_FIELDS.input.body },
}, required: ["capability_id", "provider_id"], additionalProperties: true };

/** What suggest-action takes: the button's words beside the same identity and input. */
export const SUGGEST_PARAMETERS = { type: "object", properties: {
  title: { type: "string", description: SUGGEST_FIELDS.title.body },
  summary: { type: "string", description: SUGGEST_FIELDS.summary.body },
  capability_id: { type: "string", description: CAPABILITY_FIELDS.id.body },
  provider_id: { type: "string", description: CAPABILITY_FIELDS.provider.body },
  input: { type: ["object", "array", "string", "number", "boolean", "null"], description: SUGGEST_FIELDS.input.body },
  editable: { type: "array", items: { type: "string" }, description: SUGGEST_FIELDS.editable.body },
  missing: { type: "array", items: { type: "object", properties: { field: { type: "string" }, question: { type: "string" } }, required: ["field", "question"] }, description: SUGGEST_FIELDS.missing.body },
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
  // One bounded projection at a time. Match the entire declared branch when the SDK hands back
  // the request. No text parsing, and no plugin schema can add a label to this table.
  // The report is bound before discovery. It keeps its effect when find-capabilities rebuilds the other tools.
  const report = gateway.report && actionEffect(gateway.report.view);
  const effects = new Map<string, OwnedPrompt>();
  if (report) effects.set(ROUND_REPORT_TOOL, report);
  const allocate = (): ReadonlyMap<Tool, readonly Record<string, unknown>[]> => {
    effects.clear();
    if (report) effects.set(ROUND_REPORT_TOOL, report);
    const tools: Tool[] = ["read-capability", "change-capability", "change-reversible", "suggest-action"];
    const per = new Map(tools.map(tool => [tool, [] as Record<string, unknown>[]] as const));
    // Keep the newest suffix that fits all declaring tools. Project a given schema only once,
    // including when a large catalog would previously have rebuilt it on every eviction.
    let remaining = PER_REQUEST;
    for (const row of [...found.values()].reverse()) {
      const destinations = tools.filter(tool => per.get(tool)!.length < PER_TOOL && fits(tool, row));
      if (!destinations.length) continue;
      const { view } = row;
      const description = actionDescription(view);
      const branch = { ...actionSchemaForModel(view.action.input_schema), title: view.capability_id, description };
      const size = Buffer.byteLength(JSON.stringify(branch), "utf8");
      if (size > PER_BRANCH) continue;
      const cost = size * destinations.length;
      if (cost > remaining) break;
      remaining -= cost;
      for (const tool of destinations) per.get(tool)!.unshift(branch);
      effects.set(description, actionEffect(view));
    }
    return per;
  };
  /** Found by find-capabilities and usable now (one that cannot run has no schema to call it with). */
  const note = (view: ActionView): void => {
    const key = offeredKey(view);
    // A capability found or attempted again is current context; it must not stay evicted by an older lookup.
    found.delete(key);
    if (view.availability.available) found.set(key, { view, direct: mayRunDirect(view, gateway.client.direct?.(view)) });
    while (found.size > KEPT) found.delete(found.keys().next().value!);
    answer = undefined;
  };
  const parameterBranches: RoundParameterBranches = tool => {
    answer ??= allocate();
    const list = answer.get(tool as Tool);
    return list?.length ? { input: list } : undefined;
  };
  // Scheduling precedes validation. Unknown or evicted targets wait their turn. Dispatch still rechecks the live action.
  const concurrentRead = ({ provider_id, capability_id }: Readonly<Record<string, unknown>>): boolean => {
    if (typeof provider_id !== "string" || typeof capability_id !== "string") return false;
    const view = found.get(identityKey({ provider_id, capability_id }))?.view;
    return view !== undefined && actionReads(view) && view.action.scheduling === "concurrent";
  };
  return { note, parameterBranches, effects, concurrentRead };
}
