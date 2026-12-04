import { createActionDefinition, objectSchema, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_REFERENCE_SCHEMA, ACTION_SCENE_TARGETS_SCHEMA } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionExecutionContext, ActionDefinition, ActionHandlerBinding, ActionSchema, ActionSceneTarget, ActionSceneUsage } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord, JudgmentRuleDraftPatch, JudgmentRuleRecord, JudgmentRulePrimitive, JudgmentRuleAuthoringCatalog } from "@molis-ai/molis-work-contracts/modules/functions";
import type { FunctionsActionPorts } from "./actions.js";
import { functionsErrors } from "./errors.js";
import type { RuleCaller } from "./store.js";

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
 * A deleted rule saved back (undo): its definition as the delete returned it, and optionally its samples. Only the caller who deleted it,
 * in the same project, while the id is free; checked field by field like any save.
 */
const definitionSchema = { type: "object", properties: {
  ...patchSchema.properties, primitive, model: text, created_at: text,
  samples: { type: "array", items: { type: "object", properties: { id, label: text, input: text }, required: ["id", "label", "input"] } },
}, required: ["name", "function_key", "primitive", "model", "instructions", "criteria", "scene_id", "scene_version", "scene_provider_id", "subject_kinds", "scene_map", "action_map", "created_at"] };
type RuleId = { id: string };
type RecordResult = { function: JudgmentRuleRecord };
type Update = RuleId & ({ patch: JudgmentRuleDraftPatch; definition?: never } | { definition: Record<string, unknown> & { samples?: unknown }; patch?: never });

function define<I, O>(suffix: string, version: number, title: string, description: string, input_schema: ActionSchema, output_schema: ActionSchema, shape: ActionShape = "query", preview = false, plugin = false): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`functions.authoring.${suffix}`, shape, {
    title, description, scope: "home", audiences: ["user", "agent", "workflow", "mcp", ...(plugin ? ["plugin" as const] : [])],
    permissions: preview ? ["functions:manage", "functions:invoke"] : ["functions:manage"], subject_kinds: [], input_schema, output_schema,
    ...(preview ? { scheduling: "concurrent" as const, execution: { cost: "metered" as const } } : {}),
  }, version);
}

export const functionAuthoringActions = {
  list: define<Record<string, never>, { functions: JudgmentRuleRecord[] }>("list", 1, "管理判断规则", "读取已保存的判断规则；需要规则管理权限。", objectSchema({}, []), { type: "object", properties: { functions: { type: "array", items: recordSchema } }, required: ["functions"] }, "query", false, true),
  get: define<{ id: string }, RecordResult>("get", 1, "读取判断定义", "按稳定记录 ID 读取判断定义、样本和最后试跑。", objectSchema({ id }, ["id"]), recordResult, "query", false, true),
  create: define<{ primitive?: JudgmentRulePrimitive; name?: string; function_key?: string }, RecordResult>("create", 1, "新建判断规则", "创建一条判断规则，保存即生效；不会自动绑定到任何用途。", objectSchema({ primitive, name: text, function_key: text }, []), recordResult, "local_write", false, true),
  update: define<Update, RecordResult>("update", 1, "保存判断规则", "修改判断规则，保存即生效，后保存的为准。带 definition 而不带 patch 时，把本人刚在本项目删除的那条规则按原 ID 存回（撤销删除）。", {
    type: "object", properties: { id, patch: patchSchema, definition: definitionSchema }, required: ["id"],
  }, recordResult, "local_write", false, true),
  preview: define<RuleId & { input: string }, RecordResult>("preview", 1, "试跑判断", "使用判断服务执行输入，结果对得上当前规则时留在规则上；不执行建议的业务操作。试跑可选，不是生效的前提。", objectSchema({ id, input: { type: "string", minLength: 1, maxLength: 8000 } }, ["id", "input"]), recordResult, "local_write", true, true),
  delete: define<RuleId, RecordResult>("delete", 1, "删除判断规则", "删除判断规则并返回它的完整内容，本人可在本项目用保存动作按原 ID 存回；用到它的位置会显示这条规则已删除。", objectSchema({ id }, ["id"]), recordResult, "destructive"),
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

/** Who is deleting or saving back, from the call itself (never the input): the person or client, and the project it runs in. */
const ruleCaller = (caller: ActionExecutionContext): RuleCaller => ({ actor_id: caller.actor_id, project_id: caller.project_id ?? null });

export function functionAuthoringHandlers(ports: FunctionsActionPorts): ActionHandlerBinding[] {
  const bind = <I, O>(definition: ActionDefinition<I, O>, run: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding => ({
    ...definition, handle: (caller, value) => run(value as I, caller), ...(availability ? { availability } : {}),
  });
  return [
    bind(functionAuthoringActions.list, () => ports.read(service => ({ functions: service.list() }))),
    bind(functionAuthoringActions.get, args => ports.read(service => ({ function: service.get(args.id) }))),
    bind(functionAuthoringActions.create, args => ports.read(service => ({ function: service.create(args) }))),
    bind(functionAuthoringActions.update, (args, caller) => ports.read(service => {
      if (!args.definition === !args.patch) throw functionsErrors.invalid("保存时带 patch；撤销删除时只带 definition");
      if (!args.definition) return { function: service.update(args.id, args.patch) };
      const { samples, ...definition } = args.definition;
      return { function: service.restore(args.id, { definition, samples }, ruleCaller(caller)) };
    })),
    bind(functionAuthoringActions.preview, (args, caller) => ports.run(async service => ({ function: await service.preview(args.id, args.input, caller.signal, caller.beforeEffect) })),
      () => ports.credentialAvailable() ? { available: true } : { available: false, code: "actions.connection_required", reason: "请先连接判断服务" }),
    bind(functionAuthoringActions.delete, (args, caller) => ports.read(service => ({ function: service.delete(args.id, ruleCaller(caller)) }))),
    bind(functionAuthoringActions.addSample, args => ports.read(service => ({ function: service.addSample(args.id, { input: args.input, label: args.label }) }))),
    bind(functionAuthoringActions.removeSample, args => ports.read(service => ({ function: service.removeSample(args.id, args.sample_id) }))),
  ];
}
