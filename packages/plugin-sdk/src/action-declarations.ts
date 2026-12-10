import { canonicalJsonText, isRecord } from "./json-value.js";
import {
  DUE_REMINDERS_INPUT_TYPE, DUE_REMINDERS_OUTPUT_TYPE, DUE_REMINDER_COLLECTION_SCHEMA, DUE_REMINDER_WINDOW_SCHEMA,
  WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, WORK_EVENT_COLLECTION_SCHEMA, WORK_EVENT_WINDOW_SCHEMA,
  RUNS_OVERVIEW_INPUT_TYPE, RUNS_OVERVIEW_OUTPUT_TYPE, RUNS_OVERVIEW_SCHEMA, RUNS_WINDOW_SCHEMA,
  RUN_DECISION_INPUT_TYPE, RUN_DECISION_OUTPUT_TYPE, RUN_DECISION_SCHEMA, RUN_DECIDED_SCHEMA,
  SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA,
  SUBJECT_OFFERS_INPUT_SCHEMA, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_SCHEMA, SUBJECT_OFFERS_OUTPUT_TYPE,
  WORKFLOW_CONTENT_OUTPUT_VERSIONS, WORKFLOW_CONTENT_SCHEMAS, WORKFLOW_CONTENT_VERSIONS, EFFECT_CLASSES, isIrreversible, validActionExecutionPolicy, validActionResultView, type EffectClass,
  type WorkflowContentStation,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { contextDeclarationProblems } from "./context-declarations.js";
import {
  composerSourceDeclarationProblems, fileSourceDeclarationProblems, fragmentOfferDeclarationProblems, placementDeclarationProblems, placementRelationListProblems,
  placementRelationProblems, searchSourceDeclarationProblems,
} from "./source-declarations.js";
import { workExecutorDeclarationProblems } from "./work-executor-declarations.js";
import { actionDelegationDeclarationProblems } from "./action-delegation-declarations.js";
import { textRefProblems } from "./ui/text-ref.js";

// The shape checks for a Manifest's `actions` and `action_scenes`, made when a Manifest is parsed, when a plugin registers its
// actions with the Kernel, and when an author calls `defineAction`. Moved here from the contracts package (W3-03): they run code,
// so they live with the other Manifest rules in the SDK. They return every problem, in the order the checks run, so an author sees
// the whole contract at once; that order and the wording are part of what an author reads.

/** Cheap manifest shape validation; the execution owner compiles JSON Schemas. */
export function inspectActionDeclarations(definitions: unknown, scenes: unknown): string[] {
  return [...definitionListProblems(definitions), ...sceneListProblems(scenes)];
}

function definitionListProblems(definitions: unknown): string[] {
  if (definitions === undefined) return [];
  if (!Array.isArray(definitions)) return ["actions 必须是数组"];
  const seen = new Set<string>();
  return [...definitions.flatMap(raw => definitionProblems(raw, seen)), ...placementRelationListProblems(definitions)];
}

function definitionProblems(raw: unknown, seen: Set<string>): string[] {
  if (!isRecord(raw) || !isId(raw.capability_id)) return ["能力需要有效身份"];
  const key = `${raw.capability_id}`;
  const problems = seen.has(key) ? [`能力重复：${key}`] : [];
  seen.add(key);
  const action = raw.action;
  if (isRecord(action) && !EFFECT_CLASSES.some(effect => effect === action.effect)) {
    return [...problems, `能力 ${key} 要写明 effect：${EFFECT_CLASSES.join(" | ")} 之一（读、改本机数据、起进程、发出 Home、删了找不回）`];
  }
  if (!isCompleteBody(action)) return [...problems, `能力 ${key} 的输入输出、权限或展示定义不完整`];
  return [
    ...problems,
    ...referenceProblems(key, action),
    ...threadProtocolProblems(key, raw.operation, action),
    ...subjectProtocolProblems(key, raw.operation, action),
    ...offerChoiceProblems(key, action),
    ...homeProtocolProblems(key, raw.operation, action),
    ...backgroundJobProblems(key, raw.operation, action),
    ...trustedDecisionProblems(key, raw.operation, action),
    ...undoProblems(key, raw.operation, action),
    ...searchSourceDeclarationProblems(key, action, raw.operation, protocolSchemaFits),
    ...composerSourceDeclarationProblems(key, action, raw.operation, canonicalSchema),
    ...fragmentOfferDeclarationProblems(key, action, raw.operation, protocolSchemaFits),
    ...fileSourceDeclarationProblems(key, action, raw.operation, protocolSchemaFits),
    ...placementDeclarationProblems(key, action, raw.operation, protocolSchemaFits),
    ...placementRelationProblems(key, action, raw.operation),
    ...workExecutorDeclarationProblems(key, action, raw.operation, protocolSchemaFits),
    ...workflowContentProblems(key, raw.operation, action),
    ...operationKindProblems(key, raw.operation, action),
    ...contextDeclarationProblems(key, raw.operation, action),
    ...actionDelegationDeclarationProblems(key, action),
  ];
}

function trustedDecisionProblems(key: string, operation: unknown, action: ActionBody): string[] {
  const reader = action.trusted_decision_request, row = action.trusted_decision_row;
  if (row !== undefined && (action.requires_trusted_decision !== true || !validTrustedReviewRow(row))) {
    return [`能力 ${key} 的隔离审批必须声明原对象的表、身份列和版本列`];
  }
  if (reader !== undefined && (action.requires_trusted_decision !== true || !isRecord(reader)
    || !isId(reader.capability_id) || Object.keys(reader).length !== 1)) {
    return [`能力 ${key} 的可信决定查询需引用同一提供方的具体能力`];
  }
  if (action.requires_trusted_decision !== true) return [];
  if (reader === undefined) return [`能力 ${key} 需要声明待审请求的原提供方查询`];
  if (operation === "command" && action.scope === "project" && action.effect !== "read"
    && action.kind === "operation" && action.audiences.includes("user")
    && (action.delegation === undefined || action.delegation === "confirmation-only")) return [];
  return [`能力 ${key} 只可为本人能使用的项目写入命令要求可信决定，不能同时声明自动委托`];
}

export function validTrustedReviewRow(value: unknown): boolean {
  const name = (candidate: unknown) => typeof candidate === "string" && /^[a-zA-Z_][a-zA-Z_0-9]{0,127}$/.test(candidate);
  return isRecord(value) && Object.keys(value).length === 3 && name(value.table)
    && name(value.id_column) && name(value.version_column) && value.id_column !== value.version_column;
}

function threadProtocolProblems(key: string, operation: unknown, action: ActionBody): string[] {
  const source = action.thread_source;
  if (source === undefined) return [];
  if (!isRecord(source) || !["context", "reply"].includes(String(source.role)) || !isText(source.subject_kind)
    || !action.subject_kinds.includes(String(source.subject_kind)) || action.scope !== "project"
    || action.audiences.length !== 1 || action.audiences[0] !== "user"
    || operation !== (source.role === "context" ? "query" : "command")) return [`能力 ${key} 的评论协议需要项目范围、user audience 和匹配的查询/命令`];
  return [];
}

// ---- the action body --------------------------------------------------------------------------------------------------------

/** An action body that passed `isCompleteBody`: the fields every later check reads without testing them again. */
type ActionBody = Record<string, unknown> & { subject_kinds: string[]; audiences: string[] };

const ACTION_KINDS = ["query", "judgment", "operation", "navigation"];
const ACTION_SCOPES = ["home", "project"];
const ACTION_AUDIENCES = ["user", "agent", "workflow", "mcp", "plugin"];
/** `ActionMetadata.effect`: every definition writes one (113 W1-d); nothing is inferred from the id. */

function isCompleteBody(a: unknown): a is ActionBody {
  if (!isRecord(a) || !isText(a.title) || !isText(a.description)) return false;
  if (!ACTION_KINDS.includes(String(a.kind)) || !ACTION_SCOPES.includes(String(a.scope))) return false;
  if ((a.scheduling !== undefined && a.scheduling !== "concurrent") || (a.authorship !== undefined && a.authorship !== "session")) return false;
  if (!isStrings(a.permissions) || !isStrings(a.subject_kinds) || !isStrings(a.audiences) || a.audiences.length === 0) return false;
  if (a.explicit_plugin_permissions !== undefined && !isStrings(a.explicit_plugin_permissions)) return false;
  if (!a.audiences.every(audience => ACTION_AUDIENCES.includes(audience))) return false;
  if (a.external !== undefined && a.external !== true) return false;
  if (a.draft !== undefined && a.draft !== true) return false;
  if (a.requires_trusted_decision !== undefined && a.requires_trusted_decision !== true) return false;
  if (a.plugin !== undefined && a.plugin !== false) return false;
  if (a.space !== undefined && a.space !== "personal" && a.space !== "home") return false;
  return isRecord(a.input_schema) && (a.output_schema === undefined || isRecord(a.output_schema));
}

// ---- references to other scenes, views and actions --------------------------------------------------------------------------

function validActionTextRef(value: unknown): boolean {
  if (textRefProblems(value).length > 0) return false;
  const ref = value as Record<string, unknown>;
  if ("literal" in ref && typeof ref.literal === "string") {
    return ref.literal.trim() !== "" && ref.literal === ref.literal.trim() && !/[\u0000-\u001f\u007f]/u.test(ref.literal);
  }
  return ref.args === undefined && ref.fallback === undefined;
}

function referenceProblems(key: string, a: ActionBody): string[] {
  const problems: string[] = [];
  if (a.title_text !== undefined && !validActionTextRef(a.title_text)) {
    problems.push(`能力 ${key} 的 title_text 必须是无参一行文字引用`);
  }
  if (a.description_text !== undefined && !validActionTextRef(a.description_text)) {
    problems.push(`能力 ${key} 的 description_text 必须是无参一行文字引用`);
  }
  if (a.result_scene !== undefined && (!isRecord(a.result_scene) || !isId(a.result_scene.scene_id) || !isVersion(a.result_scene.version) || !isText(a.result_scene.provider_id))) {
    problems.push(`能力 ${key} 的结果场景引用无效`);
  }
  if (a.result_view !== undefined && !validActionResultView(a.result_view)) {
    problems.push(`能力 ${key} 的结果展示定义无效`);
  }
  if (a.execution !== undefined && !validActionExecutionPolicy(a.execution)) {
    problems.push(`能力 ${key} 的执行策略无效`);
  }
  if (a.required_scene !== undefined && (!isRecord(a.required_scene) || !isId(a.required_scene.scene_id) || !isVersion(a.required_scene.version))) {
    problems.push(`能力 ${key} 的消费场景依赖无效`);
  }
  if (a.required_actions !== undefined && (!Array.isArray(a.required_actions)
    || a.required_actions.some(ref => !isRecord(ref) || !isId(ref.capability_id)
      || (ref.provider_id !== undefined && !isId(ref.provider_id))))) {
    problems.push(`能力 ${key} 的能力依赖无效`);
  }
  if (a.required_roles !== undefined && (!Array.isArray(a.required_roles)
    || a.required_roles.some(role => !isRecord(role) || !isId(role.input_type) || !isId(role.output_type)))) {
    problems.push(`能力 ${key} 的角色依赖无效`);
  }
  return problems;
}

// ---- protocols that fix an action's input and output ------------------------------------------------------------------------

// A reader accepts every protocol argument and guarantees the common result fields. Owners may describe more fields or annotations.
function subjectSchemaFits(actual: unknown, expected: Record<string, unknown>, input: boolean): boolean {
  if (!isRecord(actual)) return false;
  if (expected.const !== undefined && actual.const !== expected.const) return false;
  if (Array.isArray(expected.enum)) {
    if (!Array.isArray(actual.enum)) return false;
    const expectedSet = new Set(expected.enum);
    const actualSet = new Set(actual.enum);
    if (input ? !expected.enum.every(v => actualSet.has(v)) : !actual.enum.every(v => expectedSet.has(v))) return false;
  }
  if (expected.type !== undefined) {
    const declared = Array.isArray(actual.type) ? actual.type : [actual.type];
    const types = Array.isArray(expected.type) ? expected.type : [expected.type];
    if (!declared.length || !(input ? types.every(type => declared.includes(type)) : declared.every(type => types.includes(type)))) return false;
  }
  if (isRecord(expected.items) && !subjectSchemaFits(actual.items, expected.items, input)) return false;
  if (!isRecord(expected.properties)) return true;
  const properties = actual.properties;
  if (!isRecord(properties)) return false;
  const required = Array.isArray(expected.required) ? expected.required : [];
  const guaranteed = Array.isArray(actual.required) ? actual.required : [];
  if (input ? guaranteed.some(key => !required.includes(key)) : required.some(key => !guaranteed.includes(key))) return false;
  return Object.entries(expected.properties).every(([key, field]) => isRecord(field)
    && (!input && !required.includes(key) && !(key in properties) || subjectSchemaFits(properties[key], field, input)));
}

/** Structural protocol schema check: tolerates added descriptions/annotations and omitted optional `output_schema`. */
export function protocolSchemaFits(actual: unknown, expected: Record<string, unknown>, input: boolean): boolean {
  if (!input && actual === undefined) return true;
  return subjectSchemaFits(actual, expected, input);
}

function subjectProtocolProblems(key: string, operation: unknown, a: ActionBody): string[] {
  const problems: string[] = [];
  if (a.output_type === SUBJECT_STATE_TYPE) {
    if (operation !== "query" || a.scope !== "project" || a.kind !== "query" || !a.subject_kinds.length
      || a.input_type !== SUBJECT_REFERENCE_TYPE || canonicalSchema(a.input_schema) !== canonicalSchema(SUBJECT_STATE_INPUT_SCHEMA)
      || canonicalSchema(a.output_schema) !== canonicalSchema(SUBJECT_STATE_OUTPUT_SCHEMA)) {
      problems.push(`能力 ${key} 没有兑现对象状态协议 v1 的输入输出合同`);
    }
  } else if (a.output_type === SUBJECT_CONTEXT_TYPE || a.input_type === SUBJECT_REFERENCE_TYPE) {
    if (operation !== "query" || (a.scope !== "project" && a.scope !== "home") || a.kind !== "query" || !a.subject_kinds.length
      || a.input_type !== SUBJECT_REFERENCE_TYPE || a.output_type !== SUBJECT_CONTEXT_TYPE
      || !protocolSchemaFits(a.input_schema, SUBJECT_CONTEXT_INPUT_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, SUBJECT_CONTEXT_OUTPUT_SCHEMA, false)) {
      problems.push(`能力 ${key} 没有兑现对象上下文协议 v1 的输入输出合同`);
    }
  }
  if (a.input_type === SUBJECT_OFFERS_INPUT_TYPE || a.output_type === SUBJECT_OFFERS_OUTPUT_TYPE) {
    if (operation !== "query" || a.kind !== "query" || a.scope !== "project" || !a.subject_kinds.length
      || a.input_type !== SUBJECT_OFFERS_INPUT_TYPE || a.output_type !== SUBJECT_OFFERS_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, SUBJECT_OFFERS_INPUT_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, SUBJECT_OFFERS_OUTPUT_SCHEMA, false)) {
      problems.push(`能力 ${key} 没有兑现事项动作协议 v1 的输入输出合同`);
    }
  }
  return problems;
}

function offerChoiceProblems(key: string, a: ActionBody): string[] {
  if (a.subject_offer_choices === undefined) return [];
  const choices = a.subject_offer_choices;
  const subjectKinds = a.subject_kinds;
  if (a.input_type !== SUBJECT_OFFERS_INPUT_TYPE || a.output_type !== SUBJECT_OFFERS_OUTPUT_TYPE || !Array.isArray(choices)
    || choices.some(choice => !isRecord(choice) || !isId(choice.offer_id) || !isText(choice.title)
      || !isRecord(choice.action) || !isId(choice.action.capability_id) || choice.action.provider_id !== undefined
      || (choice.subject_kinds !== undefined && (!Array.isArray(choice.subject_kinds) || !choice.subject_kinds.length
        || choice.subject_kinds.some(kind => !subjectKinds.includes(kind)) || new Set(choice.subject_kinds).size !== choice.subject_kinds.length)))
    || new Set(choices.map(choice => choice.offer_id)).size !== choices.length) {
    return [`能力 ${key} 的事项推荐选项必须有唯一标识、名称及本提供方的目标动作版本`];
  }
  return [];
}

function homeProtocolProblems(key: string, operation: unknown, a: ActionBody): string[] {
  const problems: string[] = [];
  if (a.input_type === WORK_EVENTS_INPUT_TYPE || a.output_type === WORK_EVENTS_OUTPUT_TYPE) {
    if (operation !== "query" || a.kind !== "query" || a.scope !== "project" || !a.subject_kinds.length
      || a.input_type !== WORK_EVENTS_INPUT_TYPE || a.output_type !== WORK_EVENTS_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, WORK_EVENT_WINDOW_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, WORK_EVENT_COLLECTION_SCHEMA, false)) {
      problems.push(`${key} 首页事件查询必须使用完整规范合同`);
    }
  }
  if (a.recent_event_kinds !== undefined && (a.input_type !== WORK_EVENTS_INPUT_TYPE || a.output_type !== WORK_EVENTS_OUTPUT_TYPE
    || !isStrings(a.recent_event_kinds) || a.recent_event_kinds.some(kind => !kind.trim())
    || new Set(a.recent_event_kinds).size !== a.recent_event_kinds.length)) {
    problems.push(`${key} recent_event_kinds 只能在工作事件查询上声明不重复的非空事件类型`);
  }
  if (a.input_type === DUE_REMINDERS_INPUT_TYPE || a.output_type === DUE_REMINDERS_OUTPUT_TYPE) {
    if (operation !== "query" || a.kind !== "query" || a.scope !== "home"
      || a.input_type !== DUE_REMINDERS_INPUT_TYPE || a.output_type !== DUE_REMINDERS_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, DUE_REMINDER_WINDOW_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, DUE_REMINDER_COLLECTION_SCHEMA, false)) {
      problems.push(`${key} 到期提醒查询必须是 Home 范围、使用完整规范合同`);
    }
  }
  problems.push(...runsProtocolProblems(key, operation, a));
  return problems;
}

// The menu-bar panel's runs (scheduled-runs.ts): an owner's list is a Home or project read-only query, its decision a command, each in the
// one contract. A project owner's runs reach the Home through its overview rows (`scheduled_run`, V17), not through this query.
function runsProtocolProblems(key: string, operation: unknown, a: ActionBody): string[] {
  const problems: string[] = [];
  if (a.input_type === RUNS_OVERVIEW_INPUT_TYPE || a.output_type === RUNS_OVERVIEW_OUTPUT_TYPE) {
    if (operation !== "query" || a.kind !== "query" || (a.scope !== "home" && !(a.scope === "project" && readOnlyProblems(a) === null))
      || a.input_type !== RUNS_OVERVIEW_INPUT_TYPE || a.output_type !== RUNS_OVERVIEW_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, RUNS_WINDOW_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, RUNS_OVERVIEW_SCHEMA, false)) {
      problems.push(`${key} 运行概况查询必须是 Home 范围，或项目范围的只读查询，并使用完整规范合同`);
    }
  }
  if (a.input_type === RUN_DECISION_INPUT_TYPE || a.output_type === RUN_DECISION_OUTPUT_TYPE) {
    if (operation !== "command" || a.kind !== "operation" || (a.scope !== "home" && a.scope !== "project")
      || a.input_type !== RUN_DECISION_INPUT_TYPE || a.output_type !== RUN_DECISION_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, RUN_DECISION_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, RUN_DECIDED_SCHEMA, false)) {
      problems.push(`${key} 错过的事的处理必须是命令、使用完整规范合同`);
    }
  }
  return problems;
}

// ---- read by the platform's own panels in a project -------------------------------------------------------------------------

/** Null when the action only reads: a query that calls no model and costs nothing; otherwise why not. */
function readOnlyProblems(a: ActionBody): string | null {
  if (a.kind !== "query" || a.effect !== "read" || (a.permissions as string[]).includes("model:invoke")
    || (isRecord(a.execution) && a.execution.cost === "metered") || !isText(a.output_type)) return "not read-only";
  return null;
}

/**
 * Whether a project's own panels (the background-task panel, the line's missed runs) may call this provider as they read: a project
 * query that only reads, calls no model and costs nothing. The Host asks before each call, so a registration that skipped the
 * Manifest check is still not called. The Home's lists across partitions read the overview instead (V17).
 */
export function isProjectReadQuery(definition: { readonly operation: string; readonly action: object }): boolean {
  const action = definition.action as Record<string, unknown>;
  return isCompleteBody(action) && definition.operation === "query" && action.scope === "project" && readOnlyProblems(action as ActionBody) === null;
}

// ---- background jobs and undo -----------------------------------------------------------------------------------------------

/** A dotted path into an action's output, such as `document.id`. */
export function isOutputPath(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(value);
}

function backgroundJobProblems(key: string, operation: unknown, a: ActionBody): string[] {
  if (a.background_job === undefined) return [];
  const job = a.background_job;
  const states = (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(item => typeof item === "string" && item.length > 0);
  if (operation !== "command" || !isRecord(job) || !isRecord(job.status) || !isId(job.status.capability_id)
    || !isOutputPath(job.id) || !isOutputPath(job.input) || !isOutputPath(job.state) || !states(job.done) || !states(job.failed)) {
    return [`能力 ${key} 的后台任务声明必须是命令，并写明状态查询、任务标识与状态的位置和结束状态`];
  }
  return [];
}

function undoProblems(key: string, operation: unknown, a: ActionBody): string[] {
  if (a.undo === undefined) return [];
  const undo = a.undo;
  const fields = isRecord(undo) && isRecord(undo.input) ? Object.entries(undo.input) : [];
  if (operation !== "command" || isIrreversible(a.effect as EffectClass) || !isRecord(undo) || !isId(undo.capability_id) || !fields.length
    || fields.some(([, value]) => !(isOutputPath(value) || (Array.isArray(value) && value.length === 1 && isOutputPath(value[0]))))) {
    return [`能力 ${key} 的撤销声明必须是可撤回的命令，并写明同一提供方的撤销命令与其输入在本次输出里的位置`];
  }
  return [];
}

// ---- workflow content stations, and the operation an action's kind implies -------------------------------------------------

function workflowContentProblems(key: string, operation: unknown, a: ActionBody): string[] {
  if (a.workflow_content === undefined) return [];
  const w = a.workflow_content;
  if (!isRecord(w) || !/^[a-z][a-z0-9-]{1,40}$/.test(String(w.id)) || !isText(w.title) || !isText(w.icon)
    || w.protocol !== 1 || !["list", "read", "receive", "create"].includes(String(w.role)) || (w.receives !== undefined && (w.receives !== false || w.role === "receive"))) {
    return [`能力 ${key} 的工作流内容合同无效`];
  }
  const role = w.role as WorkflowContentStation["role"];
  const schemas = WORKFLOW_CONTENT_SCHEMAS[role];
  const current = WORKFLOW_CONTENT_VERSIONS[role];
  const inputOk = a.input_type === `molis.workflow.content.${role}.input.v${current}` && protocolSchemaFits(a.input_schema, schemas.input as Record<string, unknown>, true);
  const outputOk = a.output_type === `molis.workflow.content.${role}.output.v${WORKFLOW_CONTENT_OUTPUT_VERSIONS[role]}` && protocolSchemaFits(a.output_schema, schemas.output as Record<string, unknown>, false);
  const shapeOk = a.scope === "project" && a.audiences.includes("workflow") && operation === (role === "list" || role === "read" ? "query" : "command");
  if (inputOk && outputOk && shapeOk) return [];
  const gap = shapeOk && outputOk ? "输入" : shapeOk && inputOk ? "输出" : "输入输出";
  return [`能力 ${key} 没有兑现工作流内容协议 ${role} v${current} 的${gap}合同`];
}

function operationKindProblems(key: string, operation: unknown, a: ActionBody): string[] {
  if (operation !== (a.kind === "query" || a.kind === "navigation" ? "query" : "command")) return [`能力 ${key} 的 operation 与 kind 不一致`];
  return [];
}

// ---- consumption scenes -----------------------------------------------------------------------------------------------------

function sceneListProblems(scenes: unknown): string[] {
  if (scenes === undefined) return [];
  if (!Array.isArray(scenes)) return ["action_scenes 必须是数组"];
  const seen = new Set<string>();
  const ruleKeys = new Set<string>();
  return scenes.flatMap(scene => sceneProblems(scene, seen, ruleKeys));
}

function sceneProblems(s: unknown, seen: Set<string>, ruleKeys: Set<string>): string[] {
  if (!isRecord(s) || !isId(s.scene_id) || !isVersion(s.version)) return ["消费场景需要有效身份和版本"];
  const problems = [...sceneContractProblems(s), ...defaultRuleProblems(s, ruleKeys)];
  const key = `${s.scene_id}@${s.version}`;
  if (seen.has(key)) problems.push(`消费场景重复：${key}`);
  seen.add(key);
  if (!isCompleteScene(s)) problems.push(`消费场景 ${key} 的触发、输入输出或权限定义不完整`);
  return problems;
}

/** What a scene declares about its events and recommendations, in the order those are checked. */
function sceneContractProblems(s: Record<string, unknown>): string[] {
  const problems: string[] = [];
  if (s.event_schema !== undefined && !isRecord(s.event_schema)) problems.push(`消费场景 ${s.scene_id} 的事件合同无效`);
  if (s.recommendation_source !== undefined && (s.recommendation_source !== "subject-offers" || s.result_type !== "molis.behavior-recommendation.v1")) {
    problems.push(`消费场景 ${s.scene_id} 的推荐来源合同无效`);
  }
  if (s.recommendation_labels !== undefined) {
    const schema = s.result_schema as { properties?: { suggested_behavior_ids?: { items?: { enum?: unknown } } } } | undefined;
    const keys = schema?.properties?.suggested_behavior_ids?.items?.enum;
    if (!isRecord(s.recommendation_labels) || s.result_type !== "molis.behavior-recommendation.v1" || s.recommendation_source !== undefined || !Array.isArray(keys)
      || Object.entries(s.recommendation_labels).some(([label, value]) => !keys.includes(label) || !isText(value))) {
      problems.push(`消费场景 ${s.scene_id} 的推荐名称必须对应结果合同中的选项`);
    }
  }
  return problems;
}

const DEFAULT_RULE_KEY = /^[a-z][a-z0-9_]{1,63}$/;
const DEFAULT_RULE_OPTION_KEY = /^[a-z][a-z0-9_.]{0,63}$/;

/** The rule a scene ships for itself: a finite choice with its own words, whose options are recommendations the scene can name. */
function defaultRuleProblems(s: Record<string, unknown>, ruleKeys: Set<string>): string[] {
  const rule = s.default_rule;
  if (rule === undefined) return [];
  const invalid = `消费场景 ${s.scene_id} 的默认规则无效`;
  if (!isRecord(rule) || typeof rule.function_key !== "string" || !DEFAULT_RULE_KEY.test(rule.function_key) || !isText(rule.name) || rule.name.length > 80
    || !isText(rule.instructions) || rule.instructions.length > 4000 || !isStrings(rule.subject_kinds)
    || (rule.joins !== undefined && !isStrings(rule.joins)) || !Array.isArray(rule.options)
    || rule.options.length < 2 || rule.options.length > 20) return [invalid];
  const keys = rule.options.map(option => isRecord(option) && typeof option.key === "string" && DEFAULT_RULE_OPTION_KEY.test(option.key) && isText(option.description) && option.description.length <= 200 ? option.key : null);
  if (keys.includes(null) || new Set(keys).size !== keys.length) return [invalid];
  const problems: string[] = [];
  const labels = s.recommendation_labels;
  if (isRecord(labels) && keys.some(key => !(key as string in labels))) problems.push(`消费场景 ${s.scene_id} 的默认规则选项必须是它的推荐名称`);
  if (ruleKeys.has(rule.function_key)) problems.push(`默认规则重复：${rule.function_key}`);
  ruleKeys.add(rule.function_key);
  return problems;
}

function isCompleteScene(s: Record<string, unknown>): boolean {
  if (!isText(s.title) || !isText(s.description) || !isText(s.trigger) || !ACTION_SCOPES.includes(String(s.scope))) return false;
  if (!isStrings(s.permissions) || (s.configuration_permissions !== undefined && !isStrings(s.configuration_permissions))) return false;
  return isStrings(s.subject_kinds) && isRecord(s.input_schema) && isRecord(s.result_schema);
}

// ---- small guards -----------------------------------------------------------------------------------------------------------

/** The same schema written with its keys in another order is the same schema. */
function canonicalSchema(value: unknown): string {
  return canonicalJsonText(value)!;
}

export function isText(v: unknown): v is string { return typeof v === "string" && v.trim().length > 0; }
export function isId(v: unknown): v is string { return isText(v) && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(v); }
export function isVersion(v: unknown): v is number { return typeof v === "number" && Number.isSafeInteger(v) && v > 0; }
function isStrings(v: unknown): v is string[] { return Array.isArray(v) && v.every(isText); }
