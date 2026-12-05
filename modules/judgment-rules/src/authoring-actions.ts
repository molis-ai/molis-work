import { createActionDefinition, objectSchema, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_REFERENCE_SCHEMA, ACTION_SCENE_TARGETS_SCHEMA } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionExecutionContext, ActionDefinition, ActionHandlerBinding, ActionSchema, ActionSceneTarget, ActionSceneUsage } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord, JudgmentRuleDraftPatch, JudgmentRuleRecord, JudgmentRulePrimitive, JudgmentRuleAuthoringCatalog } from "@molis-ai/molis-work-contracts/modules/functions";
import type { FunctionsActionPorts, JudgmentRuleSaveCheck } from "./actions.js";
import { isReadyToEvaluate } from "./record-rules.js";
import { functionsErrors } from "./errors.js";
import { isDeepStrictEqual } from "node:util";

const text = { type: "string" };
const id = { type: "string", minLength: 1 };
const nullableText = { type: ["string", "null"] };
const primitive = { enum: ["choice", "noul", "score"] };
const strings = { type: "array", items: text };
const criteria = { oneOf: [
  { type: "array", items: text },
  { type: "array", minItems: 1, items: { type: "object", properties: { key: text, description: text }, required: ["key", "description"] } },
  { type: "object", properties: { true_description: text, false_description: text }, required: ["true_description", "false_description"] },
] };
const patchSchema = { type: "object", properties: {
  name: text, function_key: text, instructions: text, criteria, scene_id: nullableText,
  scene_version: { type: ["integer", "null"], minimum: 1 }, scene_provider_id: nullableText,
  subject_kinds: strings, scene_map: { type: "object", additionalProperties: text },
  action_map: { type: "object", additionalProperties: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "version", "provider_id"] } },
} };
const recordSchema = { type: "object", properties: {
  ...patchSchema.properties, id, primitive, model: text, config_hash: text,
  last_preview: { type: ["object", "null"] }, samples: { type: "array", items: { type: "object", properties: { id, label: text, input: text }, required: ["id", "label", "input"] } },
  created_at: text, updated_at: text,
}, required: ["id", "name", "function_key", "instructions", "criteria", "scene_id", "subject_kinds", "scene_map", "primitive", "model", "config_hash", "last_preview", "samples", "created_at", "updated_at"] };
const recordResult = { type: "object", properties: { function: recordSchema }, required: ["function"] };
/**
 * A rule's full content, as a delete returns it: creating from it saves the rule again under exactly that key (undo of a delete), checked
 * field by field like any save. The id, times and trial are new.
 */
const definitionSchema = { type: "object", properties: { ...patchSchema.properties, primitive, model: text },
  required: ["name", "function_key", "primitive", "model", "instructions", "criteria", "scene_id", "scene_version", "scene_provider_id", "subject_kinds", "scene_map", "action_map"] };
const samplesSchema = { type: "array", items: { type: "object", properties: { id, label: text, input: text }, required: ["id", "label", "input"] } };
type RuleId = { id: string };
type RecordResult = { function: JudgmentRuleRecord };
type Create = { primitive?: JudgmentRulePrimitive; name?: string; function_key?: string; definition?: Record<string, unknown>; samples?: unknown };

function define<I, O>(suffix: string, version: number, title: string, description: string, input_schema: ActionSchema, output_schema: ActionSchema, shape: ActionShape = "query", preview = false, plugin = false): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`functions.authoring.${suffix}`, shape, {
    // The person's rules are kept in the personal space: writing or reading them reaches a plugin enabled there and no other, ticked or not
    // (统筹 12-05 ruling 2; batch 113 P3).
    title, description, scope: "home", space: "personal", audiences: ["user", "agent", "workflow", "mcp", ...(plugin ? ["plugin" as const] : [])],
    permissions: preview ? ["functions:manage", "functions:invoke"] : ["functions:manage"], subject_kinds: [], input_schema, output_schema,
    ...(preview ? { scheduling: "concurrent" as const, execution: { cost: "metered" as const } } : {}),
  }, version);
}

export const functionAuthoringActions = {
  list: define<Record<string, never>, { functions: JudgmentRuleRecord[] }>("list", 1, "管理判断规则", "读取已保存的判断规则；需要规则管理权限。", objectSchema({}, []), { type: "object", properties: { functions: { type: "array", items: recordSchema } }, required: ["functions"] }, "query", false, true),
  get: define<{ id: string }, RecordResult>("get", 1, "读取判断定义", "按稳定记录 ID 读取判断定义、样本和最后试跑。", objectSchema({ id }, ["id"]), recordResult, "query", false, true),
  create: define<Create, RecordResult>("create", 1, "新建判断规则", "创建一条判断规则，保存即生效；不会自动绑定到任何用途。带 definition（可加 samples）时按其中的完整内容和 key 新建，用来撤销删除：用到这个 key 的位置随之接上；key 已被占用时拒绝。", objectSchema({ primitive, name: text, function_key: text, definition: definitionSchema, samples: samplesSchema }, []), recordResult, "local_write", false, true),
  update: define<RuleId & { patch: JudgmentRuleDraftPatch }, RecordResult>("update", 1, "保存判断规则", "修改判断规则，保存即生效，后保存的为准。", objectSchema({ id, patch: patchSchema }, ["id", "patch"]), recordResult, "local_write", false, true),
  preview: define<RuleId & { input: string }, RecordResult>("preview", 1, "试跑判断", "使用判断服务执行输入，结果对得上当前规则时留在规则上；不执行建议的业务操作。试跑可选，不是生效的前提。", objectSchema({ id, input: { type: "string", minLength: 1, maxLength: 8000 } }, ["id", "input"]), recordResult, "local_write", true, true),
  delete: define<RuleId, RecordResult>("delete", 1, "删除判断规则", "删除判断规则并返回它的完整内容，可用新建动作带这份内容按原 key 再存；在那之前，用到它的位置会显示这条规则已删除。", objectSchema({ id }, ["id"]), recordResult, "destructive"),
  addSample: define<RuleId & { input: string; label?: string }, RecordResult>("sample.add", 1, "添加试跑样本", "将输入保存到规则的样本列表。", objectSchema({ id, input: text, label: text }, ["id", "input"]), recordResult, "local_write"),
  // Removes one trial sample from the rule; another can be added again.
  removeSample: define<RuleId & { sample_id: string }, RecordResult>("sample.remove", 1, "移除试跑样本", "从判断规则的试跑样本里移除指定的一条，之后可以再添加。", objectSchema({ id, sample_id: id }, ["id", "sample_id"]), recordResult, "destructive"),
} as const;

/** Contextual reads are composed by the Host from the same authorized action and scene clients. */
export const functionContextActions = {
  history: define<Record<string, never>, { judgments: JudgmentRecord[] }>("history", 1, "判断调用记录", "读取当前项目或个人范围内保存的判断结果；不包含其他项目的历史。", objectSchema({}, []), { type: "object", properties: { judgments: { type: "array", items: { type: "object", required: ["judgment_id", "subject", "outcome"] } } }, required: ["judgments"] }),
  targets: define<{ id: string }, { targets: readonly ActionSceneTarget[] }>("targets", 1, "判断规则可配置位置", "读取消费方提供的真实配置位置、原绑定及修订号；不会创建规则或授予权限。", objectSchema({ id }, ["id"]), ACTION_SCENE_TARGETS_SCHEMA),
  configure: define<{ id: string; scene_id: string; scene_version: number; provider_id: string; binding_id: string; expected_revision: string | null; enabled: boolean }, { ok: true }>("configure", 1, "配置判断使用位置", "在消费方提供的位置启用、替换或停用当前规则；按原修订号写入，过期页面不能覆盖新配置。", objectSchema({
    id, scene_id: id, scene_version: { type: "integer", minimum: 1 }, provider_id: id, binding_id: id, expected_revision: nullableText, enabled: { type: "boolean" },
  }, ["id", "scene_id", "scene_version", "provider_id", "binding_id", "expected_revision", "enabled"]), { type: "object", properties: { ok: { const: true } }, required: ["ok"] }, "local_write"),
  catalog: define<Record<string, never>, { catalog: JudgmentRuleAuthoringCatalog }>("catalog", 1, "判断规则可用场景", "读取当前调用者范围内的用途、对象与结果选项；不可用项带原因，目录不授予执行权限。", objectSchema({}, []), {
    type: "object", properties: { catalog: { type: "object", properties: {
      subjects: { type: "array", items: { type: "object" } }, destinations: { type: "array", items: { type: "object" } }, options: { type: "array", items: { type: "object" } },
    }, required: ["subjects", "destinations", "options"] } }, required: ["catalog"],
  }),
  usages: define<{ id: string }, { usages: ActionSceneUsage[] }>("usages", 1, "判断规则实际使用位置", "读取当前范围由各用途保存的真实绑定与可用状态。", objectSchema({ id }, ["id"]), {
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
  if (isReadyToEvaluate(current) && !isReadyToEvaluate(next)) throw functionsErrors.would_become_incomplete("还没填完，先不保存，生效的仍是上次保存的内容");
};

/** Read again inside the write: another save that landed while this one was checked means this one was not checked as it would land. */
const stillChecked = (checked: JudgmentRuleRecord | undefined) => (current: JudgmentRuleRecord, next: JudgmentRuleRecord): void => {
  if (checked && !isDeepStrictEqual(checkedPart(checked), checkedPart(next))) throw functionsErrors.conflict("规则刚被别处改过，请刷新后再保存");
  keepsEvaluating(current, next);
};

export function functionAuthoringHandlers(ports: FunctionsActionPorts): ActionHandlerBinding[] {
  const bind = <I, O>(definition: ActionDefinition<I, O>, run: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding => ({
    ...definition, handle: (caller, value) => run(value as I, caller), ...(availability ? { availability } : {}),
  });
  const mayEdit = (id: string, caller: ActionExecutionContext) => {
    if (!ports.mayEdit(id, caller)) throw functionsErrors.edit_not_allowed("没有修改这条判断规则的许可，这次没有改动");
  };
  // A rule a plugin declared stays as declared for everyone (M3), so that is answered before who may change it.
  const mayChange = (id: string, caller: ActionExecutionContext) => {
    ports.read(service => service.requireOwn(id));
    mayEdit(id, caller);
  };
  return [
    bind(functionAuthoringActions.list, () => ports.read(service => ({ functions: service.list() }))),
    bind(functionAuthoringActions.get, args => ports.read(service => ({ function: service.get(args.id) }))),
    bind(functionAuthoringActions.create, async ({ definition, samples, ...fresh }, caller) => {
      if (definition === undefined) {
        if (samples !== undefined) throw functionsErrors.invalid("samples 只随 definition 一起带");
        return ports.read(service => ({ function: service.create(fresh) }));
      }
      if (Object.keys(fresh).length) throw functionsErrors.invalid("带 definition 时，名称、key 和类型都写在 definition 里");
      const next = ports.read(service => service.planCreateFrom({ definition, samples }));
      const checked = await ports.checkSave?.(null, next, caller);
      await caller.beforeEffect();
      return ports.read(service => ({ function: service.createFrom({ definition: { ...definition, ...pinned(checked) }, samples }) }));
    }),
    bind(functionAuthoringActions.update, async (args, caller) => {
      mayChange(args.id, caller);
      const { current, next } = ports.read(service => service.planUpdate(args.id, args.patch));
      if (next === current) return { function: current };
      keepsEvaluating(current, next);
      const checked = await ports.checkSave?.(current, next, caller);
      await caller.beforeEffect();
      return ports.read(service => ({ function: service.update(args.id, { ...args.patch, ...pinned(checked) }, stillChecked(checked && next)) }));
    }),
    bind(functionAuthoringActions.preview, (args, caller) => ports.run(async service => ({ function: await service.preview(args.id, args.input, caller.signal, caller.beforeEffect) })),
      () => ports.credentialAvailable() ? { available: true } : { available: false, code: "actions.connection_required", reason: "请先连接判断服务" }),
    bind(functionAuthoringActions.delete, (args, caller) => { mayChange(args.id, caller); return ports.read(service => ({ function: service.delete(args.id) })); }),
    bind(functionAuthoringActions.addSample, (args, caller) => { mayEdit(args.id, caller);
      return ports.read(service => ({ function: service.addSample(args.id, { input: args.input, label: args.label }) })); }),
    bind(functionAuthoringActions.removeSample, (args, caller) => { mayEdit(args.id, caller); return ports.read(service => ({ function: service.removeSample(args.id, args.sample_id) })); }),
  ];
}
