import { GATEWAY_FEEDBACK, feedbackFor, type GatewayFeedback } from "../gateway-feedback.js";
import { createHash, randomUUID } from "node:crypto";
import { type DynamicTool, type EffectOrigin, type PackParameterBranches, type ScenarioPack, type ToolRunner } from "@prologue/sdk";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { actionSchemaForModel, ActionError, type ActionSubject, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { knowledgeRefFromDigestHex, knowledgeSubjectHashInput } from "@molis-ai/molis-work-contracts/services/knowledge";
import type { AgentFrozenRole, AgentRunOffer, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { GATEWAY_TOOLS, FIXED_SUGGEST, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import { changeExecutor, changeTool, assertPinnedMaterialResult, capabilityInput, offerWords, withPinnedKnowledgeRevision } from "./prologue-action-gateway.js";
import { actionClientFailure, currentAction, runActionTool, type RoundReadResults } from "./prologue-action-invocation.js";
import { actionReads, actionDescription, actionEffect } from "./prologue-gateway-declared.js";
import { actionDigest } from "../action-digest.js";
import { afterWriteTool } from "./prologue-after-write.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";

/** Every action tool's name starts with this: what tells an action call (recorded at the action exit) from the runtime's own tools. */
export const MOLIS_ACTION_TOOL_PREFIX = "molis-action-";
export const agentActionToolName = (ref: ExactActionReference, scope: string) => MOLIS_ACTION_TOOL_PREFIX + scope + "-" + createHash("sha256")
  .update(JSON.stringify([ref.capability_id, ref.provider_id])).digest("hex").slice(0, 24);
/** A run's action tools by the name the model calls them: the naming above, for the actions it froze under its scope. */
export const actionToolRefs = (refs: readonly ExactActionReference[], scope: string): ReadonlyMap<string, ExactActionReference> =>
  new Map(refs.map(ref => [agentActionToolName(ref, scope), { capability_id: ref.capability_id, provider_id: ref.provider_id }]));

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
  // The SDK retains the first declaration under an id. Fingerprint exactly what it will keep, including the
  // effect and timeout. A localized label does not create a new tool; a new definition must.
  const suggests = Boolean(suggest && tools.length);
  const definitions = tools.map(view => {
    const schema = actionSchemaForModel(view.action.input_schema);
    return {
      description: actionDescription(view),
      parameters: schema.type !== "object" ? { type: "object", properties: { input: schema }, required: ["input"] } : schema,
      effectKind: actionReads(view) ? "read" as const : "external_send" as const,
      timeoutMs: Math.min(timeoutMs, view.action.execution?.timeout_ms ?? timeoutMs),
    };
  });
  const scope = createHash("sha256").update(JSON.stringify({ timeoutMs, suggests, symbols, ...(queryGateway && { retry: true }), definitions, identities: tools.map(view => [view.provider.provider_id, view.capability_id]) })).digest("hex").slice(0, 24);
  const executors: Record<string, ToolRunner> = {};
  const effects = new Map<string, ReturnType<typeof actionEffect>>();
  const contributions = tools.map((view, index) => {
    const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const name = agentActionToolName(reference, scope);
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
  const names = contributions.map(item => item.registration.name);
  const writes = new Set(contributions.filter(item => item.registration.effectKind === "external_send" && item.registration.name.startsWith("molis-action-")).map(item => item.registration.name));
  // Every round's pack also carries its after-write check, answered only where the round provides the executor; never offered to the model.
  const check = afterWriteTool(scope);
  const pack: ScenarioPack = { id: "molis-actions-" + scope,
    source: { kind: "inline" }, needs: { hostCapabilities: [] },
    permissions: { tools: [...names, check.registration.name], network: [], paths: [] }, memory: { scope: "session", write: "deny" },
    roster: [{ role: "action-user", skills: [], writes: contributions.some(row => row.registration.effectKind !== "read") }],
    planning: { plannedBy: "action-user", planFirst: false }, config: {}, tools: [...contributions, check] };
  const prepareReview = async (origin: EffectOrigin | undefined, name: string, args: unknown) => {
    const view = tools.find(view => agentActionToolName({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, scope) === name);
    if (!view || !reviews || actionReads(view)) return;
    const input = view.action.input_schema.type === "object" ? args : (args as Record<string, unknown>).input;
    try { await reviews.prepare(origin, name, args, view, input, actions!.client); }
    catch (error) { throw actionClientFailure(view, error); }
  };
  return { pack, executors, names, scope, prepareReview, writes, effects };
}

/**
 * Project a round's action/gateway pack and live executors into ephemeral Session-scoped `DynamicTool`
 * entries so per-round tools never register in the process-global `PackRegistry` or `ToolCatalog`.
 */
export function packToDynamicTools(
  pack: ScenarioPack,
  executors: Readonly<Record<string, ToolRunner>>,
  parameterBranches?: PackParameterBranches,
): readonly DynamicTool[] {
  const result: DynamicTool[] = [];
  for (const tool of pack.tools ?? []) {
    const run = executors[tool.executor];
    if (!run) {
      // A round without checkers gives no after-write executor; that one tool is then simply absent.
      if (tool.afterWriteCheck === true) continue;
      throw new Error(`Missing executor "${tool.executor}" for dynamic tool "${tool.registration.name}"`);
    }
    const name = tool.registration.name;
    result.push({
      registration: tool.registration,
      run,
      ...(parameterBranches ? { parameterBranches: () => parameterBranches(name) } : {}),
      ...(tool.afterWriteCheck === true ? { afterWriteCheck: true as const } : {}),
    });
  }
  return result;
}

/** The round's suggest tool: names one of its own action tools, records the suggestion in its result, runs nothing. */
function suggestTool(actions: NonNullable<AgentFrozenRole["actions"]>, byName: ReadonlyMap<string, ActionView>, scope: string,
  executors: Record<string, ToolRunner>, feedback: GatewayFeedback, runSignal?: AbortSignal) {
  const name = SUGGEST_TOOL_PREFIX + scope;
  executors[name] = call => runActionTool(call, runSignal, async ({ signal }) => {
    const args = (call.args ?? {}) as Record<string, unknown>;
    const view = typeof args.action === "string" ? byName.get(args.action) : undefined;
    // Exactly the actions this round was given: a suggestion cannot reach for anything else (specs/ai-interaction-experience D25).
    if (!view) throw new ActionError("actions.forbidden", feedback("ownTools"));
    const current = await currentAction(actions.client, view, feedback);
    const reference = { capability_id: current.capability_id, provider_id: current.provider.provider_id };
    const input = capabilityInput(current, args.input);
    try { await actions.client.check?.(reference, input); }
    catch (error) { throw actionClientFailure(view, error); }
    signal.throwIfAborted();
    const offer: AgentRunOffer = { offer_id: randomUUID(), offered_at: new Date().toISOString(), ...offerWords(args, feedback), reference, input, action_digest: actionDigest(current) };
    const result = JSON.stringify({ offered: offer.offer_id, offer, note: GATEWAY_FEEDBACK.offered.body });
    // The record travels in this result (prologue-stream.ts reads it back): one the SDK would cut short is refused, never told "shown".
    if (Buffer.byteLength(result) > SUGGEST_RESULT_BYTES) throw new ActionError("actions.input_too_large", feedback("offerLimit", { limit: SUGGEST_RESULT_BYTES / 1024 }));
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
