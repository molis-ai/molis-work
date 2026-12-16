import { addSampleInput, createInput, id, nullableText, patchSchema, primitive, samplesSchema, text } from "./action-schema.js";
import { createActionDefinition, objectSchema, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_SCENE_TARGETS_SCHEMA, bindActionHandler, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionExecutionContext, InferActionInput, ActionHandlerBinding, ActionSchema, ActionSceneTarget, ActionSceneUsage } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord, JudgmentRuleRecord, JudgmentRuleAuthoringCatalog } from "@molis-ai/molis-work-contracts/modules/functions";
import type { FunctionsActionPorts, JudgmentRuleSaveCheck } from "./actions.js";
import { isReadyToEvaluate } from "./record-rules.js";
import { functionsErrors } from "./errors.js";
import { isDeepStrictEqual } from "node:util";

const recordSchema = { type: "object", properties: {
  ...patchSchema.properties, id, primitive, model: text, config_hash: text,
  last_preview: { type: ["object", "null"] }, samples: samplesSchema,
  created_at: text, updated_at: text,
}, required: ["id", "name", "function_key", "instructions", "criteria", "scene_id", "subject_kinds", "scene_map", "primitive", "model", "config_hash", "last_preview", "samples", "created_at", "updated_at"] };
const recordResult = { type: "object", properties: { function: recordSchema }, required: ["function"] };
type RecordResult = { function: JudgmentRuleRecord };

const define = <O>() => <const S extends ActionSchema>(suffix: string, title: string, description: string, input_schema: S, output_schema: ActionSchema, shape: ActionShape = "query", preview = false, plugin = false) => {
  return createActionDefinition<InferActionInput<S>, O>(`functions.authoring.${suffix}`, shape, {
    // The person's rules are kept in the personal space: writing or reading them reaches a plugin enabled there and no other, ticked or not
    // (统筹 12-05 ruling 2; batch 113 P3).
    title, description, scope: "home", space: "personal", audiences: ["user", "agent", "workflow", "mcp", ...(plugin ? ["plugin" as const] : [])],
    permissions: preview ? ["functions:manage", "functions:invoke"] : ["functions:manage"], subject_kinds: [], input_schema, output_schema,
    ...(preview ? { scheduling: "concurrent" as const, execution: { cost: "metered" as const } } : {}),
  });
};

export const functionAuthoringActions = {
  list: define<{ functions: JudgmentRuleRecord[] }>()("list", "管理判断规则", "List saved decision rules. Rule management permission is required.", objectSchema({}, []), { type: "object", properties: { functions: { type: "array", items: recordSchema } }, required: ["functions"] }, "query", false, true),
  get: define<RecordResult>()("get", "读取判断定义", "Read a decision rule by stable record ID with its definition, samples and last test result.", objectSchema({ id }, ["id"]), recordResult, "query", false, true),
  create: define<RecordResult>()("create", "新建判断规则", "Save a rule, effective immediately without automatic binding. To undo deletion supply the full definition with its original key and optional samples. Existing references reconnect. Refuse a key already in use.", createInput, recordResult, "local_write", false, true),
  update: define<RecordResult>()("update", "保存判断规则", "Update the decision rule. Saving takes effect immediately and the latest save wins.", objectSchema({ id, patch: patchSchema }, ["id", "patch"]), recordResult, "local_write", false, true),
  preview: define<RecordResult>()("preview", "试跑判断", "Run the decision service on this input. Keep the result with the rule if it still matches its current version. Do not execute recommended business actions. Testing is optional and does not activate the rule.", objectSchema({ id, input: { type: "string", minLength: 1 } }, ["id", "input"]), recordResult, "local_write", true, true),
  delete: define<RecordResult>()("delete", "删除判断规则", "Delete the rule and return its complete definition. Its uses show it as deleted until recreated with the original key through the creation action.", objectSchema({ id }, ["id"]), recordResult, "destructive"),
  addSample: define<RecordResult>()("sample.add", "添加试跑样本", "Save this input as a sample for the selected decision rule.", addSampleInput, recordResult, "local_write"),
  // Removes one trial sample from the rule; another can be added again.
  removeSample: define<RecordResult>()("sample.remove", "移除试跑样本", "Remove the specified sample from the rule's test inputs. It can be added again.", objectSchema({ id, sample_id: id }, ["id", "sample_id"]), recordResult, "destructive"),
} as const;

/** Contextual reads are composed by the Host from the same authorized action and scene clients. */
export const functionContextActions = {
  history: define<{ judgments: JudgmentRecord[] }>()("history", "判断调用记录", "Read saved decision results in the current project or personal scope. Exclude history from other projects.", objectSchema({}, []), { type: "object", properties: { judgments: { type: "array", items: { type: "object", required: ["judgment_id", "subject", "outcome"] } } }, required: ["judgments"] }),
  targets: define<{ targets: readonly ActionSceneTarget[] }>()("targets", "判断规则可配置位置", "Read actual targets exposed by consumers with their existing bindings and revision numbers. Do not create rules or grant permissions.", objectSchema({ id }, ["id"]), ACTION_SCENE_TARGETS_SCHEMA),
  configure: define<{ ok: true }>()("configure", "配置判断使用位置", "Enable, replace or disable a rule at a configuration target exposed by its consumer. The latest local write wins.", objectSchema({
    id, scene_id: id, scene_version: { type: "integer", minimum: 1 }, provider_id: id, binding_id: id, expected_revision: nullableText, enabled: { type: "boolean" },
  }, ["id", "scene_id", "scene_version", "provider_id", "binding_id", "enabled"]), { type: "object", properties: { ok: { const: true } }, required: ["ok"] }, "local_write"),
  catalog: define<{ catalog: JudgmentRuleAuthoringCatalog }>()("catalog", "判断规则可用场景", "List available purposes, objects and result options within the caller's current scope. Include reasons for unavailable options. Listing grants no execution rights.", objectSchema({}, []), {
    type: "object", properties: { catalog: { type: "object", properties: {
      subjects: { type: "array", items: { type: "object" } }, destinations: { type: "array", items: { type: "object" } }, options: { type: "array", items: { type: "object" } },
    }, required: ["subjects", "destinations", "options"] } }, required: ["catalog"],
  }),
  usages: define<{ usages: ActionSceneUsage[] }>()("usages", "判断规则实际使用位置", "List actual rule bindings and their availability as stored by consumers in this scope.", objectSchema({ id }, ["id"]), {
    type: "object", properties: { usages: { type: "array", items: { type: "object", properties: { scene_id: id }, required: ["scene_id"] } } }, required: ["usages"],
  }),
} as const;

/** The scene fields a save pins, when `checkSave` resolved the scene the rule names. */
const pinned = (checked: JudgmentRuleSaveCheck | undefined) => checked?.scene
  ? { scene_id: checked.scene.scene_id, scene_version: checked.scene.version, scene_provider_id: checked.scene.provider_id } : {};

/** What `checkSave` judged: a save whose result differs here was not the one checked. */
const checkedPart = (record: JudgmentRuleRecord) => [record.scene_id, record.criteria, record.scene_map, record.subject_kinds, isReadyToEvaluate(record)];

/**
 * A rule that can evaluate now is not saved as one that cannot: the last saved content stays in effect, wherever the rule is used and
 * whichever space the save comes from, so no binding has to be looked up. A rule that could not evaluate before saves as it is; to stop
 * a rule, the person deletes it.
 */
const keepsEvaluating = (current: JudgmentRuleRecord, next: JudgmentRuleRecord): void => {
  if (isReadyToEvaluate(current) && !isReadyToEvaluate(next)) throw functionsErrors.would_become_incomplete("Edit would leave an active rule incomplete", { key: "common.error.invalid" });
};

/** Read again inside the write: another save that landed while this one was checked means this one was not checked as it would land. */
const stillChecked = (checked: JudgmentRuleRecord | undefined) => (current: JudgmentRuleRecord, next: JudgmentRuleRecord): void => {
  if (checked && !isDeepStrictEqual(checkedPart(checked), checkedPart(next))) throw functionsErrors.conflict("Rule changed during validation", { key: "common.error.conflict" });
  keepsEvaluating(current, next);
};

export function functionAuthoringHandlers(ports: FunctionsActionPorts): ActionHandlerBinding[] {
  /** Refuses a caller who may not edit this rule; the check it returns is asked again by a handler that waits before it writes. */
  const mayEdit = (id: string, caller: ActionExecutionContext) => {
    const held = ports.holdEdit(id, caller);
    const assertHeld = () => { if (!held()) throw functionsErrors.edit_not_allowed("Caller may not edit this rule", { key: "common.error.forbidden" }); };
    assertHeld();
    return assertHeld;
  };
  // A rule a plugin declared stays as declared for everyone (M3), so that is answered before who may change it.
  const mayChange = (id: string, caller: ActionExecutionContext) => {
    ports.read(service => service.requireOwn(id));
    return mayEdit(id, caller);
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
      const { current, next } = ports.read(service => service.planUpdate(args.id, args.patch));
      if (next === current) return { function: current };
      keepsEvaluating(current, next);
      const checked = await ports.checkSave?.(current, next, caller);
      await caller.beforeEffect();
      const unchanged = stillChecked(checked && next);
      return ports.read(service => ({ function: service.update(args.id, { ...args.patch, ...pinned(checked) }, (stored, saved) => {
        // Inside the write, after everything that waits (C-09): this call is still current, and so is the permission it was let in on.
        caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.(), "Final authorization check must be synchronous");
        assertMayEdit();
        unchanged(stored, saved);
      }) }));
    }),
    bindActionHandler(functionAuthoringActions.preview, (args, caller) => ports.run(async service => ({ function: await service.preview(args.id, args.input, caller.signal, caller.beforeEffect, caller.project_id ?? undefined) })),
      { availability: () => ports.credentialAvailable() ? { available: true } : { available: false, code: "actions.connection_required", reason: "Judgment service connection required", text_key: "common.error.connection-required" } }),
    bindActionHandler(functionAuthoringActions.delete, (args, caller) => { mayChange(args.id, caller); return ports.read(service => ({ function: service.delete(args.id) })); }),
    bindActionHandler(functionAuthoringActions.addSample, (args, caller) => { mayEdit(args.id, caller);
      return ports.read(service => ({ function: service.addSample(args.id, { input: args.input, label: args.label }, caller.project_id ?? undefined) })); }),
    bindActionHandler(functionAuthoringActions.removeSample, (args, caller) => { mayEdit(args.id, caller); return ports.read(service => ({ function: service.removeSample(args.id, args.sample_id, caller.project_id ?? undefined) })); }),
  ];
}
