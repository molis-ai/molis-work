import { isDeepStrictEqual } from "node:util";
import { createActionDefinition, objectSchema, withResultItems, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineConnectorUsagesAction } from "@molis-ai/molis-work-contracts/services/connector-host";
import {
  ACTION_REFERENCE_SCHEMA, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionMetadata,
  type ActionProviderRegistration, type ActionSchema, type ExactActionReference, type InferActionInput, type JudgmentUseReference, assertCallerCurrent
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  AGENT_MCP_DESTINATION_ID, FUNCTIONS_PROVIDER_ID, RULE_FUNCTION_PREFIX, SCORE_LEVEL_SCHEMA, ruleFunctionKey,
  type JudgmentRecord, type JudgmentRulePlace, type JudgmentRuleAuthoringCatalog, type JudgmentRuleDescribe,
  type JudgmentRuleInvokeResult, type JudgmentRuleRecord, type JudgmentRuleSummary,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { functionsErrors } from "./keys.js";
import { addSampleInput, beforeSchema, createInput, id, isReadyToEvaluate, patchSchema, primitive, removedSample, ruleBefore, samplesSchema, text, type JudgmentRuleDraftPatch, type RuleBefore } from "./records.js";
import type { FunctionsService, NamesakeRules } from "./service.js";
import type { ReplacementChange } from "./store.js";

export { FUNCTIONS_PROVIDER_ID, ruleFunctionKey };

const empty = { type: "object", properties: {} } as const;
const summary = { type: "object", properties: { function_key: text, name: text, primitive },
  required: ["function_key", "name", "primitive"] };
const resultSchema = { type: "object", properties: {
  suggested_behavior_ids: { type: "array", items: text },
  recommended_actions: { type: "array", items: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } },
  status: { enum: ["ok", "needs_review"] }, function_key: text, model: text, config_hash: text, primitive,
  data: { type: "object", properties: { choice: { type: ["string", "null"] }, holds: { type: "boolean" }, probability: { type: "number" }, score: { type: "number" }, legend: { type: "array", items: SCORE_LEVEL_SCHEMA } } },
  probabilities: { type: "object", additionalProperties: { type: "number" } }, confidence: { type: ["number", "null"] },
}, required: ["suggested_behavior_ids", "status", "function_key", "model", "config_hash", "primitive", "data", "probabilities", "confidence"] };
const recordSchema = { type: "object", properties: {
  ...patchSchema.properties, id, primitive, config_hash: text,
  last_preview: { type: ["object", "null"] }, samples: samplesSchema,
  created_at: text, updated_at: text,
}, required: ["id", "name", "function_key", "instructions", "criteria", "use_id", "subject_kinds", "option_map", "primitive", "config_hash", "last_preview", "samples", "created_at", "updated_at"] };
const recordResult = { type: "object", properties: { function: recordSchema }, required: ["function"] };
type RecordResult = { function: JudgmentRuleRecord };

/** Which of the person's rules use the judgment connection, for the connection card on the settings page: the personal space's (C-11). */
const personOnly = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, space: "personal" } });

const definePublic = <O>() => <const S extends ActionSchema>(actionId: string, title: string, description: string, input: S, output: ActionSchema, judgment = false) =>
  createActionDefinition<InferActionInput<S>, O>(actionId, judgment ? "local_write" : "query", {
    title, description, kind: judgment ? "judgment" : "query", scope: "home", audiences: ["user", "agent", "workflow", "mcp"],
    // The person's rules, kept in the personal space: reading their names and wording reaches a plugin enabled there and no other
    // (C-11). Running a published rule reaches any, with `functions:invoke`, so Feed and Inbox judge their entries as before.
    ...(judgment ? {} : { space: "personal" as const }),
    permissions: judgment ? ["functions:invoke"] : [], subject_kinds: [], input_schema: input, output_schema: output,
    ...(judgment ? { nothing_to_undo: true as const, scheduling: "concurrent" as const, execution: { cost: "metered" as const } } : {}),
  });

const defineAuthoring = <O>() => <const S extends ActionSchema>(suffix: string, title: string, description: string, input_schema: S, output_schema: ActionSchema, shape: ActionShape = "query", preview = false, plugin = false,
  more: Partial<Pick<ActionMetadata, "audiences" | "plugin" | "undo">> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`functions.authoring.${suffix}`, shape, {
    // The person's rules are kept in the personal space: writing or reading them reaches a plugin enabled there and no other, ticked or not
    // (统筹 12-05 ruling 2; batch 113 P3).
    title, description, scope: "home", space: "personal", audiences: ["user", "agent", "workflow", "mcp", ...(plugin ? ["plugin" as const] : [])],
    permissions: preview ? ["functions:manage", "functions:invoke"] : ["functions:manage"], subject_kinds: [], input_schema, output_schema,
    ...(preview ? { nothing_to_undo: true as const, scheduling: "concurrent" as const, execution: { cost: "metered" as const } } : {}), ...more,
  });
/** Taking something out of the person's rules stays out of reach of a workflow and of plugins (D-16), though it can be taken back. */
const agentsOnly = { audiences: ["user", "agent", "mcp"], plugin: false } as const;

export const functionsActions = {
  connectionUsages: personOnly(defineConnectorUsagesAction("functions.connection.usages", "判断规则使用的连接", [], "home")),
  list: withResultItems(definePublic<{ functions: JudgmentRuleSummary[] }>()("functions.list", "判断规则", "List saved decision rules with stable identities. Each is available to call immediately after saving.", empty,
    { type: "object", properties: { functions: { type: "array", items: summary } }, required: ["functions"] }), { list: "functions", id: "function_key", title: "name" }),
  describe: definePublic<{ function: JudgmentRuleDescribe }>()("functions.describe", "查看判断合同", "Read the selected decision rule's required inputs and decision criteria.", {
    type: "object", properties: { function_key: { type: "string", minLength: 1 } }, required: ["function_key"],
  }, { type: "object", properties: { function: { ...summary, properties: { ...summary.properties, instructions: text,
    input: { type: "object", properties: { content: { const: "string" } }, required: ["content"] }, criteria: { oneOf: [{ type: "array" }, { type: "object" }] } },
    required: [...summary.required, "instructions", "input", "criteria"] } }, required: ["function"] }),
  invoke: definePublic<JudgmentRuleInvokeResult>()("functions.invoke", "调用判断规则", "Evaluate the rule and save a decision record. needs_review requires human judgment. A result never authorizes a business operation.", {
    type: "object", properties: { function_key: { type: "string", minLength: 1 }, input: { type: "string", minLength: 1 } },
    required: ["function_key", "input"],
  }, resultSchema, true),
} as const;

export const functionAuthoringActions = {
  list: withResultItems(defineAuthoring<{ functions: JudgmentRuleRecord[] }>()("list", "管理判断规则", "List saved decision rules. Rule management permission is required.", objectSchema({}, []), { type: "object", properties: { functions: { type: "array", items: recordSchema } }, required: ["functions"] }, "query", false, true), { list: "functions", id: "id", title: "name" }),
  get: defineAuthoring<RecordResult>()("get", "读取判断定义", "Read a decision rule by stable record ID with its definition, samples and last test result.", objectSchema({ id }, ["id"]), recordResult, "query", false, true),
  create: defineAuthoring<RecordResult>()("create", "新建判断规则", "Save a rule, effective immediately without automatic binding. To undo deletion supply the full definition with its original key and optional samples. Existing references reconnect. Refuse a key already in use.", createInput, recordResult, "local_write", false, true,
    { undo: { capability_id: "functions.authoring.delete", input: { id: "function.id", updated_at: "function.updated_at", samples: "function.samples" } } }),
  update: defineAuthoring<RecordResult & { before?: RuleBefore }>()("update", "保存判断规则", "Update the decision rule. Saving takes effect immediately and the latest save wins. Only when reusing a preview, supply its updated_at as reuse_preview_at to leave a changed rule alone.",
    objectSchema({ id, patch: patchSchema, reuse_preview_at: text }, ["id", "patch"]),
    { type: "object", properties: { function: recordSchema, before: beforeSchema }, required: ["function"] }, "local_write", false, true,
    { undo: { capability_id: "functions.authoring.restore", input: { id: "function.id", updated_at: "function.updated_at", before: "before" } } }),
  restore: defineAuthoring<RecordResult>()("restore", "撤销规则修改", "Undo one save of a rule with the updated_at and before that save returned. Refused if the rule was saved again since.", objectSchema({ id, updated_at: id, before: beforeSchema }), recordResult, "local_write", false, false, agentsOnly),
  preview: defineAuthoring<RecordResult>()("preview", "试跑判断", "Run the decision service on this input. Supply the rule's updated_at as expected_updated_at to stop before the model call if the rule has changed. Keep the result only if it still matches the rule. Do not execute recommended business actions. Testing is optional and does not activate the rule.",
    objectSchema({ id, input: { type: "string", minLength: 1 }, expected_updated_at: text }, ["id", "input"]), recordResult, "local_write", true, true),
  delete: defineAuthoring<RecordResult>()("delete", "删除判断规则", "Delete the rule and return its complete definition. Its uses show it as deleted until it is created again from that definition under the original key, which takes the deletion back. To undo a creation, pass the updated_at and samples it returned: a rule changed since is kept.", objectSchema({ id, updated_at: id, samples: samplesSchema }, ["id"]), recordResult, "local_write", false, false,
    { ...agentsOnly, undo: { capability_id: "functions.authoring.create", input: { definition: "function", samples: "function.samples" } } }),
  addSample: defineAuthoring<RecordResult & { sample_id: string }>()("sample.add", "添加试跑样本", "Save an input and optional label as a sample. To undo removal pass the complete sample instead.", addSampleInput,
    { type: "object", properties: { function: recordSchema, sample_id: id }, required: ["function", "sample_id"] }, "local_write", false, false,
    { undo: { capability_id: "functions.authoring.sample.remove", input: { id: "function.id", sample_id: "sample_id" } } }),
  removeSample: defineAuthoring<RecordResult & { removed: { input: string; label: string } }>()("sample.remove", "移除试跑样本", "Remove the specified sample from the rule's test inputs. It can be added again.", objectSchema({ id, sample_id: id }, ["id", "sample_id"]),
    { type: "object", properties: { function: recordSchema, removed: removedSample }, required: ["function", "removed"] }, "local_write", false, false,
    { ...agentsOnly, undo: { capability_id: "functions.authoring.sample.add", input: { id: "function.id", sample: "removed" } } }),
} as const;

const namesakes = { type: "object", properties: { rules: { type: "array", items: { type: "object", properties: { function_key: id, name: text, own_id: id, choice: { enum: ["undecided", "declared", "own"] } }, required: ["function_key", "name", "own_id", "choice"] } } }, required: ["rules"] } as const;
const namesakeChoice = { own_key: id, in_use: { type: "boolean" } } as const;
const namesakeChange = objectSchema({ function_key: id, ...namesakeChoice, before: { anyOf: [{ type: "null" }, objectSchema(namesakeChoice)] } });
/** A plugin's rule and one of the person's own with its name: which of the two is used, everywhere at once. */
export const functionNamesakeActions = {
  list: defineAuthoring<{ rules: NamesakeRules[] }>()("namesakes", "同名的判断规则", "List plugin rules that share a name with one of the person's own rules, and which of the two is used. Only rules that can stand in for each other are listed.", objectSchema({}, []), namesakes),
  choose: defineAuthoring<{ rules: NamesakeRules[]; change: ReplacementChange }>()("namesakes.choose", "同名规则用哪一条", "Use the person's own rule wherever the plugin's rule of the same name is used, or go back to the plugin's. Places that use the rule stay as they are.", objectSchema({ function_key: id, own_id: id, use_own: { type: "boolean" } }, ["function_key", "own_id", "use_own"]),
    { ...namesakes, properties: { ...namesakes.properties, change: namesakeChange }, required: ["rules", "change"] }, "local_write", false, false,
    { audiences: ["user", "agent"], plugin: false, undo: { capability_id: "functions.authoring.namesakes.restore", input: { change: "change" } } }),
  restore: defineAuthoring<{ rules: NamesakeRules[] }>()("namesakes.restore", "撤销同名规则的选择", "Undo one choice between rules of the same name with the change it returned. Refused if another choice was made since.", objectSchema({ change: namesakeChange }), namesakes, "local_write", false, false,
    { audiences: ["user", "agent"], plugin: false }),
} as const;

/** Contextual reads are composed by the Host from the same authorized action client. */
export const functionContextActions = {
  history: defineAuthoring<{ judgments: JudgmentRecord[] }>()("history", "判断调用记录", "Read saved decision results in the current project or personal scope. Exclude history from other projects.", objectSchema({}, []), { type: "object", properties: { judgments: { type: "array", items: { type: "object", required: ["judgment_id", "subject", "outcome"] } } }, required: ["judgments"] }),
  places: defineAuthoring<{ places: readonly JudgmentRulePlace[] }>()("places", "判断规则用在哪", "Read the places the rule can be used in this scope, as their owners list them, with what is used there now. Do not create rules or grant permissions.", objectSchema({ id }, ["id"]), {
    type: "object", properties: { places: { type: "array", items: { type: "object", properties: { use_id: id, provider_id: id, slot_id: id, title: text, state: { enum: ["on", "off", "other", "none"] } }, required: ["use_id", "provider_id", "slot_id", "title", "state"] } } }, required: ["places"],
  }),
  configure: defineAuthoring<{ ok: true }>()("configure", "配置判断使用位置", "Use a rule at one of the places its owner lists, replacing the rule used there, or stop using it. The latest local write wins.", objectSchema({
    id, use_id: id, provider_id: id, slot_id: id, enabled: { type: "boolean" },
  }, ["id", "use_id", "provider_id", "slot_id", "enabled"]), { type: "object", properties: { ok: { const: true } }, required: ["ok"] }, "local_write"),
  catalog: defineAuthoring<{ catalog: JudgmentRuleAuthoringCatalog }>()("catalog", "判断规则能用在哪", "List available purposes, objects and result options within the caller's current scope. Include reasons for unavailable options. Listing grants no execution rights.", objectSchema({}, []), {
    type: "object", properties: { catalog: { type: "object", properties: {
      subjects: { type: "array", items: { type: "object" } }, destinations: { type: "array", items: { type: "object" } }, options: { type: "array", items: { type: "object" } },
    }, required: ["subjects", "destinations", "options"] } }, required: ["catalog"],
  }),
} as const;

const provider = { provider_id: FUNCTIONS_PROVIDER_ID, title: "Judgment rules", kind: "system" as const };

/** Stable identity for a rule's callable action; callers do not need its complete action definition. */
export function ruleFunctionReference(record: Pick<JudgmentRuleRecord, "function_key">): ExactActionReference {
  return { capability_id: `${RULE_FUNCTION_PREFIX}${record.function_key}`, provider_id: provider.provider_id };
}

const ruleInput = { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] } as const;
export function ruleFunctionAction(record: JudgmentRuleRecord): ActionDefinition<InferActionInput<typeof ruleInput>, JudgmentRuleInvokeResult> {
  const reference = ruleFunctionReference(record);
  const value = record.primitive === "choice"
    ? { choice: { enum: [...(record.criteria as readonly { key: string }[]).map(item => item.key), null] } }
    : record.primitive === "noul" ? { holds: { type: "boolean" } }
      : { score: { type: "number" }, legend: { type: "array", items: SCORE_LEVEL_SCHEMA } };
  const definition = definePublic<JudgmentRuleInvokeResult>()(reference.capability_id, record.name || record.function_key,
    record.instructions, ruleInput,
    { ...resultSchema, properties: { ...resultSchema.properties, function_key: { const: record.function_key },
      primitive: { const: record.primitive }, data: { type: "object", properties: { ...value, ...(record.primitive === "noul" ? { probability: { type: "number" } } : {}) }, required: Object.keys(value) } } }, true);
  const recommendations = record.use_id !== AGENT_MCP_DESTINATION_ID && (!!record.use_id || Object.keys(record.option_map ?? {}).length > 0);
  const choices = record.primitive === "choice" ? (record.criteria as readonly { key: string }[]).map(item => Object.hasOwn(record.option_map, item.key) ? record.option_map[item.key]! : item.key)
    : Object.values(record.option_map ?? {});
  return { ...definition, action: { ...definition.action, subject_kinds: [...record.subject_kinds],
    ...(Object.keys(record.action_map ?? {}).length ? { required_actions: Object.values(record.action_map!) } : {}),
    ...(record.use_id && record.use_owner && record.declared_by === null ? { result_use: { use_id: record.use_id, owner: record.use_owner } } : {}),
    output_type: recommendations ? "molis.behavior-recommendation.v1" : "molis.judgment.v1",
    ...(recommendations && choices.length ? { output_schema: { ...definition.action.output_schema,
      properties: { ...(definition.action.output_schema!.properties as Record<string, unknown>),
        suggested_behavior_ids: { type: "array", items: { enum: [...new Set(choices)] } } } } } : {}),
  } };
}

/** What `checkSave` found: whose use the rule is written for, when it named one without saying. */
export interface JudgmentRuleSaveCheck {
  readonly use?: JudgmentUseReference;
}

export interface FunctionsActionPorts {
  /** Whether there is a model to judge with now. */
  modelAvailable(): boolean;
  /** A fresh Host snapshot shared by every row of one connection-usage query. */
  connectionStatus?(): { connection_id: string | null; available: boolean };
  validateRecommendations?(record: JudgmentRuleRecord, caller: ActionCallContext): Promise<void>;
  /**
   * Run before a rule is saved, on the rule as stored (`null` for a new one) and as it would be saved; refuses by throwing. What
   * publishing checked moved here with D-16: the use a rule names exists, the caller may see it and it is not ambiguous, and the
   * answer says whose use it is. A rule that evaluates now and keeps evaluating is also checked against the places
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

const modelAvailability = (ports: Pick<FunctionsActionPorts, "modelAvailable">) => ports.modelAvailable()
  ? { available: true as const } : { available: false as const, code: "actions.model_required", reason: "No model to judge with", text_key: "common.error.model-required" };

/** Whose use a save names, when `checkSave` found it. */
const pinned = (checked: JudgmentRuleSaveCheck | undefined) => checked?.use ? { use_id: checked.use.use_id, use_owner: checked.use.owner } : {};

/** What `checkSave` judged: a save whose result differs here was not the one checked. */
const checkedPart = (record: JudgmentRuleRecord) => [record.use_id, record.use_owner, record.criteria, record.option_map, record.action_map, record.subject_kinds, isReadyToEvaluate(record)];

/**
 * A rule that can evaluate now is not saved as one that cannot: the last saved content stays in effect, wherever the rule is used and
 * whichever space the save comes from, so no place has to be looked up. A rule that could not evaluate before saves as it is; to stop
 * a rule, the person deletes it.
 */
const keepsEvaluating = (current: JudgmentRuleRecord, next: JudgmentRuleRecord): void => {
  if (isReadyToEvaluate(current) && !isReadyToEvaluate(next)) throw functionsErrors.would_become_incomplete("Edit would leave an active rule incomplete", { key: "common.error.invalid" });
};

/** Read again inside the write: another save that landed while this one was checked means this one was not checked as it would land. */
const stillAsChecked = (checked: JudgmentRuleRecord | undefined, next: JudgmentRuleRecord): void => {
  if (checked && !isDeepStrictEqual(checkedPart(checked), checkedPart(next))) throw functionsErrors.conflict("Rule changed during validation", { key: "common.error.conflict" });
};

function invokeRule(ports: Pick<FunctionsActionPorts, "run" | "validateRecommendations">, functionKey: string, input: string, caller: ActionExecutionContext, configHash?: string) {
  return ports.run(service => service.invoke(functionKey, input, {
    ...(configHash !== undefined ? { config_hash: configHash } : {}),
    project_id: caller.project_id ?? undefined, signal: caller.signal, record_history: !caller.judgment_use, require_current: !!caller.judgment_use,
    before_evaluate: record => ports.validateRecommendations?.(record, caller),
    before_result: async record => {
      await ports.validateRecommendations?.(record, caller); await caller.beforeEffect();
    },
  }));
}

function functionAuthoringHandlers(ports: FunctionsActionPorts): ActionHandlerBinding[] {
  /** Refuses a caller who may not edit this rule; the check it returns is asked again by a handler that waits before it writes. */
  const mayEdit = (ruleId: string, caller: ActionExecutionContext) => {
    const held = ports.holdEdit(ruleId, caller);
    const assertHeld = () => { if (!held()) throw functionsErrors.edit_not_allowed("Caller may not edit this rule", { key: "common.error.forbidden" }); };
    assertHeld();
    return assertHeld;
  };
  // A rule a plugin declared stays as declared for everyone (M3), so that is answered before who may change it.
  const mayChange = (ruleId: string, caller: ActionExecutionContext) => {
    ports.read(service => service.requireOwn(ruleId));
    return mayEdit(ruleId, caller);
  };
  return [
    bindActionHandler(functionAuthoringActions.list, (_input, caller) => ports.read(service => ({ functions: service.list(caller.project_id ?? undefined) }))),
    bindActionHandler(functionAuthoringActions.get, (args, caller) => ports.read(service => ({ function: service.get(args.id, caller.project_id ?? undefined) }))),
    bindActionHandler(functionAuthoringActions.create, async (input, caller) => {
      if (!("definition" in input)) return ports.read(service => ({ function: service.create(input) }));
      const { definition, samples } = input;
      const next = ports.read(service => service.planCreateFrom({ definition, samples }));
      const checked = await ports.checkSave?.(null, next, caller);
      await caller.beforeEffect();
      return ports.read(service => ({ function: service.createFrom({ definition: { ...definition, ...pinned(checked) }, samples }) }));
    }),
    bindActionHandler(functionAuthoringActions.update, async (args, caller) => {
      const assertMayEdit = mayChange(args.id, caller);
      const checkPreview = (record: JudgmentRuleRecord) => {
        if (args.reuse_preview_at !== undefined && record.updated_at !== args.reuse_preview_at) {
          throw functionsErrors.version_conflict("Previewed rule changed before reuse", { key: "common.error.conflict" });
        }
      };
      const { current, next } = ports.read(service => service.planUpdate(args.id, args.patch));
      checkPreview(current);
      if (next === current) return { function: current };
      keepsEvaluating(current, next);
      const checked = await ports.checkSave?.(current, next, caller);
      await caller.beforeEffect();
      let before: RuleBefore | undefined;
      const record = ports.read(service => service.update(args.id, { ...args.patch, ...pinned(checked) }, (stored, saved) => {
        // Inside the write, after everything that waits (C-09): this call is still current, and so is the permission it was let in on.
        assertCallerCurrent(caller);
        assertMayEdit();
        checkPreview(stored);
        stillAsChecked(checked && { ...next, ...pinned(checked) }, saved);
        if (checked && (service.breaksStandIn(saved) || (checked.use && (stored.use_owner !== current.use_owner || stored.use_id !== current.use_id)))) {
          throw functionsErrors.conflict("Rule binding changed during validation", { key: "common.error.conflict" });
        }
        keepsEvaluating(stored, saved);
        before = ruleBefore(stored);
      }));
      return { function: record, ...(before ? { before } : {}) };
    }),
    // What a save replaced comes back even where it could not evaluate yet, unlike an edit (`keepsEvaluating`): nothing else was in effect before.
    bindActionHandler(functionAuthoringActions.restore, async (args, caller) => {
      const assertMayEdit = mayChange(args.id, caller), before = args.before as JudgmentRuleDraftPatch;
      const unchanged = (stored: JudgmentRuleRecord) => {
        if (stored.updated_at !== args.updated_at) throw functionsErrors.conflict("Rule saved again after the save being undone", { key: "common.error.conflict" });
      };
      const { current, next } = ports.read(service => service.planUpdate(args.id, before));
      unchanged(current);
      const checked = await ports.checkSave?.(current, next, caller);
      await caller.beforeEffect();
      return { function: ports.read(service => service.update(args.id, { ...before, ...pinned(checked) }, (stored, saved) => {
        assertCallerCurrent(caller);
        assertMayEdit();
        unchanged(stored);
        stillAsChecked(checked && { ...next, ...pinned(checked) }, saved);
      })) };
    }),
    bindActionHandler(functionAuthoringActions.preview, (args, caller) => ports.run(async service => ({ function: await service.preview(args.id, args.input, {
      expected_updated_at: args.expected_updated_at, signal: caller.signal, before_save: caller.beforeEffect, project_id: caller.project_id ?? undefined,
    }) })),
      { availability: () => modelAvailability(ports) }),
    bindActionHandler(functionAuthoringActions.delete, (args, caller) => { mayChange(args.id, caller); return ports.read(service => ({ function: service.delete(args.id, args.updated_at === undefined ? undefined : { updated_at: args.updated_at, samples: args.samples ?? [] }) })); }),
    bindActionHandler(functionNamesakeActions.list, () => ports.read(service => ({ rules: service.namesakes() }))),
    bindActionHandler(functionNamesakeActions.choose, (args, caller) => { mayEdit(args.own_id, caller);
      return ports.read(service => { const change = service.chooseNamesake(args.function_key, args.own_id, args.use_own); return { rules: service.namesakes(), change }; }); }),
    bindActionHandler(functionNamesakeActions.restore, ({ change }, caller) => ports.read(service => {
      const own = service.getByKey(change.own_key);
      if (!own) throw functionsErrors.not_found("Function not found", { key: "common.error.not-found" });
      mayEdit(own.id, caller);
      service.restoreNamesake(change);
      return { rules: service.namesakes() };
    })),
    bindActionHandler(functionAuthoringActions.addSample, (args, caller) => { mayEdit(args.id, caller);
      return ports.read(service => { const record = service.addSample(args.id, "sample" in args ? args.sample : args, caller.project_id ?? undefined); return { function: record, sample_id: record.samples.at(-1)!.id }; }); }),
    bindActionHandler(functionAuthoringActions.removeSample, (args, caller) => { mayEdit(args.id, caller); return ports.read(service => {
      const sample = service.get(args.id).samples.find(item => item.id === args.sample_id), record = service.removeSample(args.id, args.sample_id, caller.project_id ?? undefined);
      return { function: record, removed: { input: sample!.input, label: sample!.label } };
    }); }),
  ];
}

export function functionsActionProvider(ports: FunctionsActionPorts): ActionProviderRegistration {
  return { provider, definitions: [...Object.values(functionsActions), ...Object.values(functionAuthoringActions), ...Object.values(functionNamesakeActions)], handlers: [
    ...functionAuthoringHandlers(ports),
    bindActionHandler(functionsActions.connectionUsages, (input, caller) => {
      const connection = ports.connectionStatus?.();
      if (!connection || connection.connection_id !== input.connection_id) return { usages: [] };
      return { usages: ports.read(service => service.summaries(caller.project_id ?? undefined)).map(record => ({ usage_id: record.function_key, title: record.name,
        detail: tryUiText("workbench.provider.judgment-rules") ?? "Judgment rules", enabled: connection.available,
        actions: [{ action: ruleFunctionReference(record), input: {} }] })) };
    }),
    bindActionHandler(functionsActions.list, (_input, caller) => ports.read(service => ({ functions: service.summaries(caller.project_id ?? undefined) }))),
    bindActionHandler(functionsActions.describe, (input, caller) => ports.read(service => ({ function: service.describe(input.function_key, caller.project_id ?? undefined) }))),
    bindActionHandler(functionsActions.invoke, (args, caller) => invokeRule(ports, args.function_key, args.input, caller),
      { availability: () => modelAvailability(ports) }),
  ] };
}

export function ruleFunctionProvider(record: JudgmentRuleRecord, ports: Pick<FunctionsActionPorts, "modelAvailable" | "run" | "validateRecommendations">): ActionProviderRegistration {
  const definition = ruleFunctionAction(record);
  return { provider, definitions: [definition], handlers: [
    bindActionHandler(definition, (input, caller) => invokeRule(ports, record.function_key, input.content, caller, record.config_hash),
      { availability: () => modelAvailability(ports) }),
  ] };
}
