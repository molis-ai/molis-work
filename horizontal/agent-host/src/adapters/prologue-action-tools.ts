import { actionRefOf } from "./prologue-common.js";
import { GATEWAY_FEEDBACK, feedbackFor, type GatewayFeedback, GATEWAY_TOOLS, FIXED_SUGGEST, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import { createHash, randomUUID } from "node:crypto";
import { type DynamicTool, type EffectOrigin, type ToolRegistration, type ToolRunner, SYSTEM_TOOL_NAMES, type PolicyRule } from "@prologue/sdk";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { actionSchemaForModel, ActionError, type ActionSubject, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { knowledgeRefFromDigestHex, knowledgeSubjectHashInput } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { AgentFrozenRole, AgentRunOffer, AgentTextMaterial, AgentRunSkillRead } from "@molis-ai/molis-work-contracts/services/agent-host";
import { changeExecutor, changeTool } from "./prologue-action-gateway.js";
import { assertPinnedMaterialResult, withPinnedKnowledgeRevision } from "./prologue-action-invocation.js";
import { capabilityInput, actionClientFailure, currentAction, runActionTool, toolFeedback, type RoundReadResults, actionReads, actionDescription, actionEffect } from "./prologue-action-invocation.js";
import { offerWords } from "./prologue-gateway-review.js";
import { actionDigest } from "../review-decisions.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { RunToolAttempt } from "./prologue-node-kit.js";
import { AGENT_TOOLS, SURFACE_TOOLS } from "../tool-catalog.js";
import { skillReadFacts } from "../start-materials.js";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";

/** A round's tool before its runner is bound: the registration the model sees and the executor that answers it. */
export interface RoundTool { readonly executor: string; readonly registration: ToolRegistration }

/** The per-turn JSON Schema branches of a round's tools, by tool name (`DynamicTool.parameterBranches`). */
export type RoundParameterBranches = (name: string) => ReturnType<NonNullable<DynamicTool["parameterBranches"]>>;

/**
 * Every action tool's name starts with this (S-28): what tells an action call (asked before it runs, recorded at the action exit) from the
 * runtime's own tools, the gateway's and MCP's. No other tool name may start with it.
 */
export const ACTION_TOOL_PREFIX = "act__";

/** The longest tool name every supported protocol accepts (the OpenAI and Anthropic tool APIs both stop at 64 characters). */
const TOOL_NAME_CHARS = 64;

/** Enough of the identity digest that two actions of one round never share a name; a clash is refused, never resolved by order. */
const IDENTITY_HEX = 12;

/**
 * An action tool's name: the capability in a form the model can read, then a digest of exactly which provider's capability it is. It
 * depends on that action alone, so reordering the round's tools or adding and removing other providers never renames it, and the same
 * capability from two providers gets two names. The name is only for choosing: a call is run, reviewed and recorded against the provider
 * and capability the Host bound to that name.
 */
export function agentActionToolName(ref: ExactActionReference): string {
  const digest = createHash("sha256").update(JSON.stringify([ref.provider_id, ref.capability_id])).digest("hex").slice(0, IDENTITY_HEX);
  // A capability id is an identifier: keep the characters a tool name may hold, so the model still reads which capability it is.
  const readable = ref.capability_id.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, TOOL_NAME_CHARS - ACTION_TOOL_PREFIX.length - 2 - IDENTITY_HEX);
  return `${ACTION_TOOL_PREFIX}${readable}__${digest}`;
}

/** A round's action tools by the name the model calls them, for the actions it froze: the one way back from a name to its action. */
export function actionToolRefs(refs: readonly ExactActionReference[]): ReadonlyMap<string, ExactActionReference> {
  const byName = new Map<string, ExactActionReference>();
  for (const ref of refs) {
    const name = agentActionToolName(ref), held = byName.get(name);
    if (held && (held.capability_id !== ref.capability_id || held.provider_id !== ref.provider_id)) throw new Error(`Two actions of one round share the tool name ${name}`);
    byName.set(name, { capability_id: ref.capability_id, provider_id: ref.provider_id });
  }
  return byName;
}

/** The host tool a role grants to suggest: its tool is the round's own (below), not a Prologue system tool. */
export const SUGGEST_HOST_TOOL = GATEWAY_TOOLS.suggest;

/** The suggestion preview fits the default SDK observation budget. */
const SUGGEST_RESULT_BYTES = 32 * 1024;

function knowledgeSubjectHashRef(subject: ActionSubject): string {
  return knowledgeRefFromDigestHex(createHash("sha256").update(knowledgeSubjectHashInput(subject)).digest("hex"));
}

/** Build round-pinned revisions from text materials so mid-round `knowledge.read` on the same piece cannot silently mix two revisions (C13). */
export function pinnedMaterialRevisions(materials: readonly AgentTextMaterial[] | undefined): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const pinOne = (entry: { material_id?: string; subject?: ActionSubject; material_ref?: AgentTextMaterial["material_ref"]; source_version_uuid?: string; read_revision?: string }) => {
    // Only a live pick pins its piece: a quote, a snapshot or a fixed version was read as its own version, never as the live file or
    // piece it came from, which the round may still read as it is.
    if (entry.material_ref && entry.material_ref.pin.mode !== "current") return;
    const rev = entry.read_revision ?? (entry.material_ref?.pin.mode === "current" ? entry.material_ref.pin.read_revision : undefined);
    let subject: ActionSubject | undefined = entry.subject
      ?? entry.material_ref?.subject
      ?? (entry.source_version_uuid
        ? { kind: "artifact", id: entry.source_version_uuid }
        : undefined);
    if (!subject && rev && entry.material_id) {
      const suffix = `@${rev.slice(0, 64)}`;
      if (entry.material_id.endsWith(suffix)) {
        const key = entry.material_id.slice(0, -suffix.length);
        const colon = key.indexOf(":");
        if (colon > 0 && colon < key.length - 1) subject = { kind: key.slice(0, colon), id: key.slice(colon + 1) };
      }
    }
    if (!subject || !rev) return;
    map.set(`subject:${subject.kind}\u0000${subject.id}`, rev);
    map.set(`ref:${knowledgeSubjectHashRef(subject)}`, rev);
  };
  for (const item of materials ?? []) {
    pinOne(item);
    for (const overflow of item.overflow_materials ?? []) pinOne(overflow);
  }
  return map;
}

/**
 * SDK session-scoped callbacks; declarations are a projection of the authorized action directory. With `suggest`, one
 * more tool offers the person one of these same actions as a button: only an action frozen here, checked as it is now.
 */
export function prologueActionTools(
  actions: AgentFrozenRole["actions"],
  timeoutMs = Number.MAX_SAFE_INTEGER,
  runSignal?: AbortSignal,
  suggest = false,
  symbols = false,
  reviews?: PrologueActionReviews,
  pinnedRevisions?: ReadonlyMap<string, string>,
  results?: RoundReadResults,
  feedback: GatewayFeedback = feedbackFor(),
  queryGateway?: AgentFrozenRole["action_gateway"],
) {
  const tools = [...(actions?.tools ?? [])].sort((a, b) => compareCodeUnits(JSON.stringify([a.capability_id, a.provider.provider_id]),
    JSON.stringify([b.capability_id, b.provider.provider_id])));
  // A session's tools are bound again every round (`runtime.sessions.open`), so a changed definition reaches the model under the same name,
  // and an unchanged set sends the same tools byte for byte (the cached prefix stays).
  const suggests = Boolean(suggest && tools.length);
  const definitions = tools.map(view => {
    const schema = actionSchemaForModel(view.action.input_schema);
    return {
      description: actionDescription(view),
      parameters: schema.type !== "object" ? { type: "object", properties: { input: schema }, required: ["input"] } : schema,
      ...(actionReads(view)
        ? { effectKind: "read" as const, concurrentRead: view.action.scheduling === "concurrent" }
        : { effectKind: "external_send" as const }),
      timeoutMs: Math.min(timeoutMs, view.action.execution?.timeout_ms ?? timeoutMs),
    };
  });
  const names = actionToolRefs(tools.map(view => (actionRefOf(view))));
  // Names the round's own suggest and symbol tools: they change with the set of actions they point at, never with their order.
  const scope = createHash("sha256").update(JSON.stringify({ suggests, symbols, ...(queryGateway && { retry: true }), names: [...names.keys()] })).digest("hex").slice(0, 24);
  const executors: Record<string, ToolRunner> = {};
  const effects = new Map<string, ReturnType<typeof actionEffect>>();
  const contributions = tools.map((view, index) => {
    const reference = actionRefOf(view);
    const name = agentActionToolName(reference);
    effects.set(name, actionEffect(view));
    const wrapped = view.action.input_schema.type !== "object";
    executors[name] = call => runActionTool(call, runSignal, async execution => {
      const held = reviews && !actionReads(view) ? reviews.forCall(call.callId, name, call.args) : undefined;
      if (held) { await held.control.beforeEffect(); held.control.assertCurrent(); }
      await currentAction(actions!.client, view, feedback);
      const rawInput = wrapped ? call.args.input : call.args;
      const preparedInput = withPinnedKnowledgeRevision(reference, rawInput, pinnedRevisions, feedback);
      const { value: result, assertReadCurrent } = await execution.invoke(actions!.client, view, preparedInput, held);
      assertPinnedMaterialResult(reference, preparedInput, result, pinnedRevisions, feedback);
      return results && actionReads(view) ? results.encode(result, actions!.client, view, preparedInput, { callId: call.callId, signal: execution.signal, assertReadCurrent }) : JSON.stringify(result) ?? "null";
    }, feedback, reviews).finally(() => reviews?.release(call.callId));
    return { executor: name, registration: { name, ...definitions[index]! } };
  });
  if (suggests) contributions.push(suggestTool(actions!, new Map(contributions.map((row, index) => [row.registration.name, tools[index]!])), scope, executors, feedback, runSignal));
  if (queryGateway && reviews) {
    contributions.push(changeTool(timeoutMs));
    executors[GATEWAY_TOOLS.change] = changeExecutor(queryGateway, feedback, runSignal, reviews, undefined, results);
  }
  const toolNames = contributions.map(item => item.registration.name);
  const writes = new Set(contributions.filter(item => item.registration.effectKind === "external_send" && item.registration.name.startsWith(ACTION_TOOL_PREFIX)).map(item => item.registration.name));
  const roundTools: readonly RoundTool[] = contributions;
  const prepareReview = async (origin: EffectOrigin | undefined, name: string, args: unknown) => {
    const view = tools.find(view => agentActionToolName(actionRefOf(view)) === name);
    if (!view || !reviews || actionReads(view)) return;
    const input = view.action.input_schema.type === "object" ? args : (args as Record<string, unknown>).input;
    try { await reviews.prepare(origin, name, args, view, input, actions!.client); }
    catch (error) { throw actionClientFailure(view, error); }
  };
  return { tools: roundTools, executors, names: toolNames, scope, prepareReview, writes, effects };
}

/**
 * A round's tools bound to their live runners, as the Session-scoped `DynamicTool` entries the SDK takes: per-round tools
 * never enter the process-global catalog. Every tool must have its runner. This is the one place a round's tools, a child's included, meet
 * their runners, so it is where each attempt is named (`RunToolAttempt`): by the run and the call number the runtime stamped on the call. A call
 * it stamped with neither runs unnamed, and what it calls stays unlinked.
 */
export function bindRoundTools(
  tools: readonly RoundTool[],
  executors: Readonly<Record<string, ToolRunner>>,
  parameterBranches?: RoundParameterBranches,
  attempt?: RunToolAttempt,
): readonly DynamicTool[] {
  return tools.map(tool => {
    const execute = executors[tool.executor];
    if (!execute) throw new Error(`Missing executor "${tool.executor}" for dynamic tool "${tool.registration.name}"`);
    const name = tool.registration.name;
    const run: ToolRunner = !attempt ? execute : call => {
      const run_id = call.origin?.run, tool_call_id = call.callId;
      return run_id && tool_call_id ? attempt({ run_id, tool_call_id }, () => execute(call)) : execute(call);
    };
    return { registration: tool.registration, run, ...(parameterBranches ? { parameterBranches: () => parameterBranches(name) } : {}) };
  });
}

/** The round's suggest tool: names one of its own action tools, records the suggestion in its result, runs nothing. */
function suggestTool(actions: NonNullable<AgentFrozenRole["actions"]>, byName: ReadonlyMap<string, ActionView>, scope: string,
  executors: Record<string, ToolRunner>, feedback: GatewayFeedback, runSignal?: AbortSignal) {
  const name = SUGGEST_TOOL_PREFIX + scope;
  executors[name] = call => runActionTool(call, runSignal, async ({ signal }) => {
    const args = (call.args ?? {}) as Record<string, unknown>;
    const view = typeof args.action === "string" ? byName.get(args.action) : undefined;
    // Exactly the actions this round was given: a suggestion cannot reach for anything else (specs/ai-interaction-experience D25).
    if (!view) throw toolFeedback(new ActionError("actions.forbidden", feedback("ownTools"), { text_key: "common.error.forbidden" }));
    const current = await currentAction(actions.client, view, feedback);
    const reference = actionRefOf(current);
    const input = capabilityInput(current, args.input);
    try { await actions.client.check?.(reference, input); }
    catch (error) { throw actionClientFailure(view, error); }
    signal.throwIfAborted();
    const offer: AgentRunOffer = { offer_id: randomUUID(), offered_at: new Date().toISOString(), ...offerWords(args, feedback), reference, input, action_digest: actionDigest(current) };
    const result = JSON.stringify({ offered: offer.offer_id, offer, note: GATEWAY_FEEDBACK.offered.body });
    // The record travels in this result (prologue-stream.ts reads it back): one the SDK would cut short is refused, never told "shown".
    if (Buffer.byteLength(result) > SUGGEST_RESULT_BYTES) throw toolFeedback(new ActionError("actions.input_too_large", feedback("offerLimit", { limit: SUGGEST_RESULT_BYTES / 1024 }), { text_key: "common.error.too-large" }));
    feedback("offered");
    return result;
  }, feedback);
  return { executor: name, registration: { name,
    description: FIXED_SUGGEST.description.body,
    parameters: { type: "object", required: ["action", "title", "summary", "input"], properties: {
      action: { type: "string", enum: [...byName.keys()], description: FIXED_SUGGEST.action.body },
      title: { type: "string", description: FIXED_SUGGEST.title.body },
      summary: { type: "string", description: FIXED_SUGGEST.effect.body },
      input: { type: ["object", "array", "string", "number", "boolean", "null"], description: FIXED_SUGGEST.input.body },
      editable: { type: "array", items: { type: "string" }, description: FIXED_SUGGEST.editable.body },
      missing: { type: "array", items: { type: "object", properties: { field: { type: "string" }, question: { type: "string" } }, required: ["field", "question"] }, description: FIXED_SUGGEST.missing.body },
    } },
    effectKind: "external_send" as const, timeoutMs: 15_000 } };
}

/** Runtime tools the Host lets run without asking each time, as marked in `AGENT_TOOLS`. */
const UNASKED: ReadonlySet<string> = new Set(AGENT_TOOLS.flatMap(tool => tool.unasked && tool.runtime_name ? [tool.runtime_name] : []));

/** Scoped progress/read metadata runs automatically; external side effects still ask per policy. */
export const agentExecutionRules: readonly PolicyRule[] = [
  ...SYSTEM_TOOL_NAMES.filter(name => !UNASKED.has(name) && !(SURFACE_TOOLS as readonly string[]).includes(name))
    .map(name => ({ source: "runtime" as const, effect: "ask" as const, match: { what: "tool" as const, name } })),
  { source: "runtime", effect: "ask", match: { what: "tool", namePrefix: "mcp:" } },
  { source: "runtime", effect: "ask", match: { what: "tool", namePrefix: ACTION_TOOL_PREFIX } },
  // A round's suggestion to the person records a button and runs nothing; clicking it is the person's confirmation (D27).
  { source: "runtime", effect: "allow", match: { what: "tool", namePrefix: SUGGEST_TOOL_PREFIX } },
  ...(["path", "command", "network"] as const).map(what => ({ source: "runtime" as const, effect: "ask" as const, match: { what } })),
  { source: "runtime", effect: "ask", match: { what: "other", labelPrefix: "" } },
];

const reads = [skillCatalogActions.readBodies, skillCatalogActions.readResource].map(({ capability_id }) => ({
  capability_id, tool: agentActionToolName({ capability_id, provider_id: SKILLS_PROVIDER_ID }),
}));

/** Only these registered calls can record reads. Other capabilities can return arbitrary look-alike JSON. */
export function skillReadCapability(name: string, input: Record<string, unknown> | undefined): string | undefined {
  const byTool = reads.find(read => read.tool === name);
  if (byTool) return byTool.capability_id;
  if (name === GATEWAY_TOOLS.read && input?.provider_id === SKILLS_PROVIDER_ID) return reads.find(read => read.capability_id === input.capability_id)?.capability_id;
  return undefined;
}

/** The catalog handles a read names, in its order (a body read's `refs`, a resource read's `ref`); a full selection has none. */
export function skillReadHandles(name: string, input: Record<string, unknown> | undefined): readonly (string | undefined)[] {
  const args = (name === GATEWAY_TOOLS.read ? input?.input : input) as { refs?: unknown; ref?: unknown } | undefined;
  const asked = Array.isArray(args?.refs) ? args.refs : args?.ref === undefined ? [] : [args.ref];
  return asked.map(value => typeof value === "string" ? value : undefined);
}

/** Only the result id is exposed to the model. Saved facts count only if the SDK reports success for the matching tool call. */
export type SkillReadPages = Record<string, { call_id: string; reads: (Pick<AgentRunSkillRead, "ref" | "name"> | null)[] }>;

/** A read's answers follow its request order, so the n-th answer was asked by the n-th handle. */
export function rememberSkillReads(held: AgentRunSkillRead[], capability: string, callId: string, text: string,
  handles: readonly (string | undefined)[], pages?: SkillReadPages): void {
  let result: { source?: unknown; id?: unknown } | null;
  try { result = JSON.parse(text); } catch { return; }
  const page = result?.source === "untrusted-action-result" && typeof result.id === "string" ? pages?.[result.id] : undefined;
  const facts = page?.call_id === callId ? page.reads : skillReadFacts(capability, result);
  facts.forEach((fact, at) => {
    if (!fact?.ref?.source || typeof fact.name !== "string") return;
    if (held.some(entry => skillSelectionKey(entry.ref) === skillSelectionKey(fact.ref))) return;
    const handle = handles[at];
    held.push({ ref: fact.ref, name: fact.name, call_id: callId, ...(handle ? { handle } : {}) });
  });
}
