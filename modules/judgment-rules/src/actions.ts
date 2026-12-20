import { SCORE_LEVEL_SCHEMA } from "@molis-ai/molis-work-contracts/modules/functions";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineConnectorUsagesAction } from "@molis-ai/molis-work-contracts/services/connector-host";
import { ACTION_REFERENCE_SCHEMA, bindActionHandler, type ActionSchema, type InferActionInput, type ActionDefinition, type ActionProviderRegistration, type ActionCallContext, type ActionReference, type ActionSceneReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_MCP_DESTINATION_ID, FUNCTIONS_PROVIDER_ID, RULE_FUNCTION_PREFIX, ruleFunctionKey, type JudgmentRuleRecord, JudgmentRuleSummary, JudgmentRuleDescribe, JudgmentRuleInvokeResult } from "@molis-ai/molis-work-contracts/modules/functions";
import { primitive, text } from "./action-schema.js";
import type { FunctionsService } from "./service.js";
import { functionAuthoringActions, functionAuthoringHandlers } from "./authoring-actions.js";

export { FUNCTIONS_PROVIDER_ID, ruleFunctionKey };

const empty = { type: "object", properties: {} } as const;
const summary = { type: "object", properties: { function_key: text, name: text, primitive, model: text },
  required: ["function_key", "name", "primitive", "model"] };
const resultSchema = { type: "object", properties: {
  suggested_behavior_ids: { type: "array", items: text },
  recommended_actions: { type: "array", items: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } },
  status: { enum: ["ok", "needs_review"] }, function_key: text, model: text, config_hash: text, primitive,
  data: { type: "object", properties: { choice: { type: ["string", "null"] }, noul: { type: "number" }, score: { type: "number" }, legend: { type: "array", items: SCORE_LEVEL_SCHEMA } } },
  probabilities: { type: "object", additionalProperties: { type: "number" } }, confidence: { type: ["number", "null"] },
}, required: ["suggested_behavior_ids", "status", "function_key", "model", "config_hash", "primitive", "data", "probabilities", "confidence"] };

/** Which of the person's rules use the judgment connection, for the connection card on the settings page: the personal space's (C-11). */
const personOnly = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, space: "personal" } });

const define = <O>() => <const S extends ActionSchema>(id: string, title: string, description: string, input: S, output: ActionSchema, judgment = false) => {
  return createActionDefinition<InferActionInput<S>, O>(id, judgment ? "local_write" : "query", {
    title, description, kind: judgment ? "judgment" : "query", scope: "home", audiences: ["user", "agent", "workflow", "mcp"],
    // The person's rules, kept in the personal space: reading their names, models and wording reaches a plugin enabled there and no other
    // (C-11). Running a published rule reaches any, with `functions:invoke`, so Feed and Inbox judge their entries as before.
    ...(judgment ? {} : { space: "personal" as const }),
    permissions: judgment ? ["functions:invoke"] : [], subject_kinds: [], input_schema: input, output_schema: output,
    ...(judgment ? { scheduling: "concurrent" as const, execution: { cost: "metered" as const } } : {}),
  });
};

export const functionsActions = {
  connectionUsages: personOnly(defineConnectorUsagesAction("functions.connection.usages", "判断规则使用的连接", [], "home")),
  list: define<{ functions: JudgmentRuleSummary[] }>()("functions.list", "判断规则", "List saved decision rules with stable identities. Each is available to call immediately after saving.", empty,
    { type: "object", properties: { functions: { type: "array", items: summary } }, required: ["functions"] }),
  describe: define<{ function: JudgmentRuleDescribe }>()("functions.describe", "查看判断合同", "Read the selected decision rule's required inputs and decision criteria.", {
    type: "object", properties: { function_key: { type: "string", minLength: 1 } }, required: ["function_key"],
  }, { type: "object", properties: { function: { ...summary, properties: { ...summary.properties, instructions: text,
    input: { type: "object", properties: { content: { const: "string" } }, required: ["content"] }, criteria: { oneOf: [{ type: "array" }, { type: "object" }] } },
    required: [...summary.required, "instructions", "input", "criteria"] } }, required: ["function"] }),
  invoke: define<JudgmentRuleInvokeResult>()("functions.invoke", "调用判断规则", "Evaluate the rule and save a decision record. needs_review requires human judgment. A result never authorizes a business operation.", {
    type: "object", properties: { function_key: { type: "string", minLength: 1 }, input: { type: "string", minLength: 1 } },
    required: ["function_key", "input"],
  }, resultSchema, true),
} as const;

/** The callable action of a rule, by its key: every saved rule has one (D-16); its action version is always 1. */
export const RULE_ACTION_VERSION = 1;

/** Stable identity for a rule's callable action; callers do not need its complete action definition. */
export function ruleFunctionReference(record: Pick<JudgmentRuleRecord, "function_key">): ActionReference {
  return { capability_id: `${RULE_FUNCTION_PREFIX}${record.function_key}`, provider_id: provider.provider_id };
}

const ruleInput = { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] } as const;
export function ruleFunctionAction(record: JudgmentRuleRecord): ActionDefinition<InferActionInput<typeof ruleInput>, JudgmentRuleInvokeResult> {
  const reference = ruleFunctionReference(record);
  const value = record.primitive === "choice"
    ? { choice: { enum: [...(record.criteria as readonly { key: string }[]).map(item => item.key), null] } }
    : record.primitive === "noul" ? { noul: { type: "number" } }
      : { score: { type: "number" }, legend: { type: "array", items: SCORE_LEVEL_SCHEMA } };
  const definition = define<JudgmentRuleInvokeResult>()(reference.capability_id, record.name || record.function_key,
    record.instructions, ruleInput,
    { ...resultSchema, properties: { ...resultSchema.properties, function_key: { const: record.function_key },
      primitive: { const: record.primitive }, data: { type: "object", properties: value, required: Object.keys(value) } } }, true);
  const recommendations = record.scene_id !== AGENT_MCP_DESTINATION_ID && (!!record.scene_id || Object.keys(record.scene_map ?? {}).length > 0);
  const choices = record.primitive === "choice" ? (record.criteria as readonly { key: string }[]).map(item => record.scene_map[item.key] ?? item.key)
    : Object.values(record.scene_map ?? {});
  return { ...definition, action: { ...definition.action, subject_kinds: [...record.subject_kinds],
    ...(Object.keys(record.action_map ?? {}).length ? { required_actions: Object.values(record.action_map!) } : {}),
    ...(record.scene_id && record.scene_version && record.scene_provider_id ? { result_scene: { scene_id: record.scene_id, version: record.scene_version, provider_id: record.scene_provider_id } } : {}),
    output_type: recommendations ? "molis.behavior-recommendation.v1" : "molis.judgment.v1",
    ...(recommendations && choices.length ? { output_schema: { ...definition.action.output_schema,
      properties: { ...(definition.action.output_schema!.properties as Record<string, unknown>),
        suggested_behavior_ids: { type: "array", items: { enum: [...new Set(choices)] } } } } } : {}),
  } };

}

/** What `checkSave` found: the scene to pin the rule to, when it named one not yet pinned. */
export interface JudgmentRuleSaveCheck {
  readonly scene?: ActionSceneReference;
}

export interface FunctionsActionPorts {
  credentialAvailable(): boolean;
  /** A fresh Host snapshot shared by every row of one connection-usage query. */
  connectionStatus?(): { connection_id: string | null; available: boolean };
  validateRecommendations?(record: JudgmentRuleRecord, caller: ActionCallContext): Promise<void>;
  /**
   * Run before a rule is saved, on the rule as stored (`null` for a new one) and as it would be saved; refuses by throwing. What
   * publishing checked moved here with D-16: the scene a rule names exists, the caller may see it and it is not ambiguous, and the
   * answer pins that scene's version and provider. A rule that evaluates now and keeps evaluating is also checked against the bindings
   * in the caller's own space that use it; other spaces are not searched, and their users show the reason code if it no longer fits.
   */
  checkSave?(current: JudgmentRuleRecord | null, next: JudgmentRuleRecord, caller: ActionCallContext): Promise<JudgmentRuleSaveCheck>;
  /**
   * Whether this caller may change or delete the saved rule `id` (its content or samples). Answered by the Host's one permission
   * service (`asset:edit:judgment-rule:<id>`), never decided here: the person may, anyone else only on a grant. A rule is created
   * under `functions:manage` alone; trying a rule out changes nothing in it and is not asked. The answer is a check the request holds
   * until its write: it is false from the moment the permission is withdrawn, and granting it again serves only a new request (C-09).
   */
  holdEdit(id: string, caller: ActionCallContext): () => boolean;
  read<T>(operation: (service: FunctionsService) => T): T;
  run<T>(operation: (service: FunctionsService) => Promise<T>): Promise<T>;
}
const provider = { provider_id: FUNCTIONS_PROVIDER_ID, title: "Judgment rules", kind: "system" as const };
const credentialAvailability = (ports: Pick<FunctionsActionPorts, "credentialAvailable">) => ports.credentialAvailable()
  ? { available: true as const } : { available: false as const, code: "actions.connection_required", reason: "Judgment service connection required", text_key: "common.error.connection-required" };

export function functionsActionProvider(ports: FunctionsActionPorts): ActionProviderRegistration {
  return { provider, definitions: [...Object.values(functionsActions), ...Object.values(functionAuthoringActions)], handlers: [
    ...functionAuthoringHandlers(ports),
    bindActionHandler(functionsActions.connectionUsages, (input, caller) => {
      const connection = ports.connectionStatus?.();
      if (!connection || connection.connection_id !== input.connection_id) return { usages: [] };
      return { usages: ports.read(service => service.summaries(caller.project_id ?? undefined)).map(record => ({ usage_id: record.function_key, title: record.name,
        detail: tryUiText("workbench.judgment-rules.usage-model-detail", { model: record.model }) ?? `Judgment model: ${record.model}`, enabled: connection.available,
        actions: [{ action: ruleFunctionReference(record), input: {} }] })) };
    }),
    bindActionHandler(functionsActions.list, (_input, caller) => ports.read(service => ({ functions: service.summaries(caller.project_id ?? undefined) }))),
    bindActionHandler(functionsActions.describe, (input, caller) => ports.read(service => ({ function: service.describe(input.function_key, caller.project_id ?? undefined) }))),
    bindActionHandler(functionsActions.invoke, (args, caller) => {
      return ports.run(service => service.invoke(args.function_key, args.input, { project_id: caller.project_id ?? undefined,
        signal: caller.signal, record_history: !caller.scene_binding,
        before_evaluate: record => ports.validateRecommendations?.(record, caller),
        before_result: async record => { await ports.validateRecommendations?.(record, caller);
          await caller.beforeEffect(); } }));
    }, { availability: () => credentialAvailability(ports) }),
  ] };
}

export function ruleFunctionProvider(record: JudgmentRuleRecord, ports: Pick<FunctionsActionPorts, "credentialAvailable" | "run" | "validateRecommendations">): ActionProviderRegistration {
  const definition = ruleFunctionAction(record);
  return { provider, definitions: [definition], handlers: [
    bindActionHandler(definition, (input, caller) => ports.run(service => service.invoke(record.function_key, input.content,
      { config_hash: record.config_hash, project_id: caller.project_id ?? undefined, signal: caller.signal,
        record_history: !caller.scene_binding, before_evaluate: current => ports.validateRecommendations?.(current, caller),
        before_result: async current => { await ports.validateRecommendations?.(current, caller);
          await caller.beforeEffect(); } })),
      { availability: () => credentialAvailability(ports) }),
  ] };
}
