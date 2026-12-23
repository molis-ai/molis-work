import { isWorkflowQueryRole, type ActionDelegationDeclaration, type ActionDelegationOperation, type ActionDelegationTarget, DUE_REMINDERS_INPUT_TYPE, DUE_REMINDERS_OUTPUT_TYPE, DUE_REMINDER_COLLECTION_SCHEMA, DUE_REMINDER_WINDOW_SCHEMA, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, WORK_EVENT_COLLECTION_SCHEMA, WORK_EVENT_WINDOW_SCHEMA, RUNS_OVERVIEW_INPUT_TYPE, RUNS_OVERVIEW_OUTPUT_TYPE, RUNS_OVERVIEW_SCHEMA, RUNS_WINDOW_SCHEMA, RUN_DECISION_INPUT_TYPE, RUN_DECISION_OUTPUT_TYPE, RUN_DECISION_SCHEMA, RUN_DECIDED_SCHEMA, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA, SUBJECT_OFFERS_INPUT_SCHEMA, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_SCHEMA, SUBJECT_OFFERS_OUTPUT_TYPE, WORKFLOW_CONTENT_OUTPUT_VERSIONS, WORKFLOW_CONTENT_SCHEMAS, WORKFLOW_CONTENT_VERSIONS, EFFECT_CLASSES, isIrreversible, protocolSchemaFits, validActionExecutionPolicy, validActionResultView, type EffectClass, type WorkflowContentStation } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord, canonicalJsonText } from "./json-value.js";
import { textRefProblems } from "./ui/text-lookup.js";
import { contextDeclarationProblems, composerSourceDeclarationProblems, directoryListDeclarationProblems, fileSourceDeclarationProblems, fragmentOfferDeclarationProblems, placementDeclarationProblems, placementRelationListProblems, placementRelationProblems, searchSourceDeclarationProblems } from "./source-declarations.js";
import { workExecutorDeclarationProblems } from "./service-declarations.js";

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const canonical = (value: unknown): value is string => typeof value === "string" && value === value.trim();

const uniqueStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text) && new Set(value).size === value.length;

const exactKeys = (value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));

const validWords = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.every(key => !Object.hasOwn(value, key) || textRefProblems(value[key], { literal: false }).length === 0);

function targetShape(value: unknown): value is ActionDelegationTarget {
  if (!isRecord(value) || !exactKeys(value, ["key", "title", "kind", "field"], ["default_value", "allowed_values", "title_text", "empty_title"])
    || ![value.key, value.title, value.kind, value.field].every(text) || !validWords(value, ["title_text", "empty_title"])) return false;
  if (Object.hasOwn(value, "default_value") && !canonical(value.default_value)) return false;
  if (Object.hasOwn(value, "allowed_values") && (!Array.isArray(value.allowed_values) || value.allowed_values.length === 0
    || !value.allowed_values.every(canonical) || new Set(value.allowed_values).size !== value.allowed_values.length)) return false;
  return !Object.hasOwn(value, "default_value") || value.allowed_values === undefined
    || Array.isArray(value.allowed_values) && value.allowed_values.includes(value.default_value);
}

function operationShape(value: unknown): value is ActionDelegationOperation {
  if (!isRecord(value) || !exactKeys(value, ["key", "title", "fields", "targets", "when"], ["title_text"]) || !text(value.key) || !text(value.title) || !validWords(value, ["title_text"])
    || !uniqueStrings(value.fields) || !uniqueStrings(value.targets) || !value.targets.length) return false;
  // Every effect field activates its operation; an omitted trigger must not hide a supplied effect field.
  return value.when === "always" || uniqueStrings(value.when) && value.when.length > 0
    && value.when.length === value.fields.length && value.when.every(field => Array.isArray(value.fields) && value.fields.includes(field));
}

function declarationShape(value: unknown): value is ActionDelegationDeclaration {
  return isRecord(value) && exactKeys(value, ["targets", "operations", "control_fields"])
    && Array.isArray(value.targets) && value.targets.length > 0 && value.targets.every(targetShape)
    && new Set(value.targets.map(target => target.key)).size === value.targets.length
    && Array.isArray(value.operations) && value.operations.length > 0 && value.operations.every(operationShape)
    && new Set(value.operations.map(operation => operation.key)).size === value.operations.length
    && uniqueStrings(value.control_fields);
}

function inputProperties(schema: unknown): Record<string, unknown> | undefined {
  if (!isRecord(schema) || schema.type !== "object" || schema.additionalProperties !== undefined || !isRecord(schema.properties)) return undefined;
  if (["$ref", "allOf", "anyOf", "oneOf", "if", "then", "else", "not", "patternProperties", "dependentSchemas", "dependentRequired"]
    .some(key => Object.hasOwn(schema, key))) return undefined;
  return schema.properties;
}

function targetFieldValid(target: ActionDelegationTarget, properties: Record<string, unknown>): boolean {
  if (!Object.hasOwn(properties, target.field)) return false;
  const field = properties[target.field];
  return isRecord(field) && field.type === "string" && !["$ref", "allOf", "anyOf", "oneOf", "if", "not"].some(key => Object.hasOwn(field, key));
}

function classifiedFields(declaration: ActionDelegationDeclaration, properties: Record<string, unknown>): boolean {
  const targetKeys = new Set(declaration.targets.map(target => target.key));
  const targetFields = new Set(declaration.targets.map(target => target.field));
  const usedTargets = new Set<string>(), effectFields = new Set<string>();
  for (const operation of declaration.operations) {
    for (const target of operation.targets) {
      if (!targetKeys.has(target)) return false;
      usedTargets.add(target);
    }
    for (const field of operation.fields) {
      if (!Object.hasOwn(properties, field) || effectFields.has(field)) return false;
      effectFields.add(field);
    }
  }
  if (usedTargets.size !== targetKeys.size) return false;
  for (const field of declaration.control_fields) {
    if (!Object.hasOwn(properties, field) || targetFields.has(field) || effectFields.has(field)) return false;
  }
  return Object.keys(properties).every(field => targetFields.has(field) || effectFields.has(field) || declaration.control_fields.includes(field));
}

/** Shared by authoring, Manifest installation, registration and actual-input extraction. */
export function actionDelegationDeclarationProblems(key: string, action: Record<string, unknown>): string[] {
  if (action.delegation === undefined || action.delegation === "confirmation-only") return [];
  if (!declarationShape(action.delegation)) return [`能力 ${key} 的 delegation 需要不重复的有限目标、操作和控制字段`];
  const properties = inputProperties(action.input_schema);
  if (!properties) return [`能力 ${key} 的 delegation 只接受封闭的顶层对象输入，不接受动态键或组合 schema`];
  if (!action.delegation.targets.every(target => targetFieldValid(target, properties))) return [`能力 ${key} 的 delegation 目标必须指向直接的 string 输入字段`];
  if (!classifiedFields(action.delegation, properties)) return [`能力 ${key} 的 delegation 必须覆盖全部输入字段，每个业务字段只归一个操作，控制字段不能选择目标`];
  return [];
}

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
  if (!Array.isArray(definitions)) return ["actions must be an array"];
  const seen = new Set<string>();
  return [...definitions.flatMap(raw => definitionProblems(raw, seen)), ...placementRelationListProblems(definitions)];
}

function definitionProblems(raw: unknown, seen: Set<string>): string[] {
  if (!isRecord(raw) || !isId(raw.capability_id)) return ["Action requires a valid capability_id"];
  const key = `${raw.capability_id}`;
  const problems = seen.has(key) ? [`Duplicate action: ${key}`] : [];
  seen.add(key);
  const action = raw.action;
  if (isRecord(action) && !EFFECT_CLASSES.some(effect => effect === action.effect)) {
    return [...problems, `Action ${key} must declare effect as one of: ${EFFECT_CLASSES.join(" | ")}`];
  }
  if (!isCompleteBody(action)) return [...problems, `Action ${key} has incomplete input, output, permission, or display metadata`];
  return [
    ...problems,
    ...referenceProblems(key, action),
    ...threadProtocolProblems(key, raw.operation, action),
    ...subjectProtocolProblems(key, raw.operation, action),
    ...offerChoiceProblems(key, action),
    ...homeProtocolProblems(key, raw.operation, action),
    ...backgroundJobProblems(key, raw.operation, action),
    ...jobReportProblems(key, raw.operation, action),
    ...trustedDecisionProblems(key, raw.operation, action),
    ...undoProblems(key, raw.operation, action),
    ...searchSourceDeclarationProblems(key, action, raw.operation, protocolSchemaFits),
    ...directoryListDeclarationProblems(key, action, raw.operation, protocolSchemaFits),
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
    return [`Action ${key} trusted_decision_row must declare table, id_column, and version_column`];
  }
  if (reader !== undefined && (action.requires_trusted_decision !== true || !isRecord(reader)
    || !isId(reader.capability_id) || Object.keys(reader).length !== 1)) {
    return [`Action ${key} trusted_decision_request must reference a capability_id of the same provider`];
  }
  const sends = action.trusted_send;
  if (sends !== undefined && (action.requires_trusted_decision !== true || !isRecord(sends) || !isOutputPath(sends.action) || !isOutputPath(sends.input))) {
    return [`Action ${key} trusted_send must give the input paths of the approved action and its input, on an action that requires a trusted decision`];
  }
  if (action.requires_trusted_decision !== true) return [];
  if (reader === undefined) return [`Action ${key} must declare trusted_decision_request for the pending request`];
  if (operation === "command" && action.scope === "project" && action.effect !== "read"
    && action.kind === "operation" && action.audiences.includes("user")
    && (action.delegation === undefined || action.delegation === "confirmation-only")) return [];
  return [`Action ${key} may only require a trusted decision on a user-callable project write command without automatic delegation`];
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
    || operation !== (source.role === "context" ? "query" : "command")) return [`Action ${key} thread_source requires project scope, user audience, and matching query/command operation`];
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
  if (a.owner_only !== undefined && a.owner_only !== true) return false;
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
    problems.push(`Action ${key} title_text must be a single-line text reference without args`);
  }
  if (a.description_text !== undefined && !validActionTextRef(a.description_text)) {
    problems.push(`Action ${key} description_text must be a single-line text reference without args`);
  }
  if (a.finds !== undefined && (a.finds !== true || a.effect !== "read")) problems.push(`Action ${key} finds may only be true, on an action whose effect is read`);
  const fields = isRecord(a.input_schema) && isRecord(a.input_schema.properties) ? Object.entries(a.input_schema.properties) : [];
  for (const [field, declared] of fields) {
    if (isRecord(declared) && declared.title_text !== undefined && !validActionTextRef(declared.title_text)) problems.push(`Action ${key} input ${field} title_text must be a single-line text reference without args`);
  }
  if (Array.isArray(a.fragment_offer_choices)) for (const choice of a.fragment_offer_choices) {
    if (!isRecord(choice)) continue; // The fragment declaration check reports malformed choices.
    for (const field of ["title_text", "hint_text"]) {
      if (choice[field] !== undefined && !validActionTextRef(choice[field])) problems.push(`Action ${key} fragment offer ${field} must be a single-line text reference without args`);
    }
  }
  if (a.result_scene !== undefined && (!isRecord(a.result_scene) || !isId(a.result_scene.scene_id) || !isVersion(a.result_scene.version) || !isText(a.result_scene.provider_id))) {
    problems.push(`Action ${key} result_scene reference is invalid`);
  }
  if (a.result_view !== undefined && !validActionResultView(a.result_view)) {
    problems.push(`Action ${key} result_view definition is invalid`);
  }
  if (a.execution !== undefined && !validActionExecutionPolicy(a.execution)) {
    problems.push(`Action ${key} execution policy is invalid`);
  }
  if (a.agent_session !== undefined && a.agent_session !== "arrangement") problems.push(`Action ${key} names no known agent_session`);
  if (a.required_scene !== undefined && (!isRecord(a.required_scene) || !isId(a.required_scene.scene_id) || !isVersion(a.required_scene.version))) {
    problems.push(`Action ${key} required_scene dependency is invalid`);
  }
  if (a.required_actions !== undefined && (!Array.isArray(a.required_actions)
    || a.required_actions.some(ref => !isRecord(ref) || !isId(ref.capability_id)
      || (ref.provider_id !== undefined && !isId(ref.provider_id))))) {
    problems.push(`Action ${key} required_actions dependency is invalid`);
  }
  if (a.required_roles !== undefined && (!Array.isArray(a.required_roles)
    || a.required_roles.some(role => !isRecord(role) || !isId(role.input_type) || !isId(role.output_type)))) {
    problems.push(`Action ${key} required_roles dependency is invalid`);
  }
  return problems;
}

// ---- protocols that fix an action's input and output ------------------------------------------------------------------------

function subjectProtocolProblems(key: string, operation: unknown, a: ActionBody): string[] {
  const problems: string[] = [];
  if (a.output_type === SUBJECT_STATE_TYPE) {
    if (operation !== "query" || a.scope !== "project" || a.kind !== "query" || !a.subject_kinds.length
      || a.input_type !== SUBJECT_REFERENCE_TYPE || !protocolSchemaFits(a.input_schema, SUBJECT_STATE_INPUT_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, SUBJECT_STATE_OUTPUT_SCHEMA, false)) {
      problems.push(`Action ${key} does not satisfy the subject state v1 input/output contract`);
    }
  } else if (a.output_type === SUBJECT_CONTEXT_TYPE || a.input_type === SUBJECT_REFERENCE_TYPE) {
    if (operation !== "query" || (a.scope !== "project" && a.scope !== "home") || a.kind !== "query" || !a.subject_kinds.length
      || a.input_type !== SUBJECT_REFERENCE_TYPE || a.output_type !== SUBJECT_CONTEXT_TYPE
      || !protocolSchemaFits(a.input_schema, SUBJECT_CONTEXT_INPUT_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, SUBJECT_CONTEXT_OUTPUT_SCHEMA, false)) {
      problems.push(`Action ${key} does not satisfy the subject context v1 input/output contract`);
    }
  }
  if (a.input_type === SUBJECT_OFFERS_INPUT_TYPE || a.output_type === SUBJECT_OFFERS_OUTPUT_TYPE) {
    if (operation !== "query" || a.kind !== "query" || a.scope !== "project" || !a.subject_kinds.length
      || a.input_type !== SUBJECT_OFFERS_INPUT_TYPE || a.output_type !== SUBJECT_OFFERS_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, SUBJECT_OFFERS_INPUT_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, SUBJECT_OFFERS_OUTPUT_SCHEMA, false)) {
      problems.push(`Action ${key} does not satisfy the subject offers v1 input/output contract`);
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
    return [`Action ${key} subject_offer_choices must declare unique ids, titles, and same-provider target actions`];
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
      problems.push(`Action ${key} work events query must satisfy the full contract`);
    }
  }
  if (a.recent_event_kinds !== undefined && (a.input_type !== WORK_EVENTS_INPUT_TYPE || a.output_type !== WORK_EVENTS_OUTPUT_TYPE
    || !isStrings(a.recent_event_kinds) || a.recent_event_kinds.some(kind => !kind.trim())
    || new Set(a.recent_event_kinds).size !== a.recent_event_kinds.length)) {
    problems.push(`Action ${key} recent_event_kinds must declare unique non-empty event kinds on a work events query`);
  }
  if (a.input_type === DUE_REMINDERS_INPUT_TYPE || a.output_type === DUE_REMINDERS_OUTPUT_TYPE) {
    if (operation !== "query" || a.kind !== "query" || a.scope !== "home"
      || a.input_type !== DUE_REMINDERS_INPUT_TYPE || a.output_type !== DUE_REMINDERS_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, DUE_REMINDER_WINDOW_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, DUE_REMINDER_COLLECTION_SCHEMA, false)) {
      problems.push(`Action ${key} due reminders query must use home scope and satisfy the full contract`);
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
      problems.push(`Action ${key} runs overview query must use home scope or be a project read-only query satisfying the full contract`);
    }
  }
  if (a.input_type === RUN_DECISION_INPUT_TYPE || a.output_type === RUN_DECISION_OUTPUT_TYPE) {
    if (operation !== "command" || a.kind !== "operation" || (a.scope !== "home" && a.scope !== "project")
      || a.input_type !== RUN_DECISION_INPUT_TYPE || a.output_type !== RUN_DECISION_OUTPUT_TYPE
      || !protocolSchemaFits(a.input_schema, RUN_DECISION_SCHEMA, true)
      || !protocolSchemaFits(a.output_schema, RUN_DECIDED_SCHEMA, false)) {
      problems.push(`Action ${key} run decision must be a command satisfying the full contract`);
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
    || !isOutputPath(job.id) || !isOutputPath(job.input) || !isOutputPath(job.state) || !states(job.done)
    // A job whose failures wait for the person has no failed end of its own, and says so with an empty list.
    || !(states(job.failed) || Array.isArray(job.failed) && !job.failed.length)) {
    return [`Action ${key} background_job must be a command declaring status query, id/input/state paths, and done/failed states`];
  }
  if (job.deadline_ms !== undefined && (typeof job.deadline_ms !== "number" || !Number.isSafeInteger(job.deadline_ms) || job.deadline_ms <= 0)) {
    return [`Action ${key} background_job.deadline_ms must be a positive integer in milliseconds`];
  }
  return [];
}

/** How a status query's answer reads to a person (`job_report`): paths into the query's own output, checked against its schema with the cross references. */
function jobReportProblems(key: string, operation: unknown, a: ActionBody): string[] {
  const report = a.job_report;
  if (report === undefined) return [];
  const problem = [`Action ${key} job_report must be on a query and give dot paths into its own output`];
  if (operation !== "query" || !isRecord(report) || !isOutputPath(report.state)) return problem;
  if (report.waiting !== undefined && (!Array.isArray(report.waiting) || !report.waiting.length || !report.waiting.every(state => isText(state)))) return problem;
  if (report.open !== undefined && (!isRecord(report.open) || !isId(report.open.surface))) return problem;
  const paths = [report.state, report.title, report.steps, isRecord(report.open) ? report.open.id : undefined].filter(path => path !== undefined);
  return paths.every(isOutputPath) ? [] : problem;
}

function undoProblems(key: string, operation: unknown, a: ActionBody): string[] {
  if (a.undo === undefined) return [];
  const undo = a.undo;
  const fields = isRecord(undo) && isRecord(undo.input) ? Object.entries(undo.input) : [];
  if (operation !== "command" || isIrreversible(a.effect as EffectClass) || !isRecord(undo) || !isId(undo.capability_id) || !fields.length
    || fields.some(([, value]) => !(isOutputPath(value) || (Array.isArray(value) && value.length === 1 && isOutputPath(value[0]))))) {
    return [`Action ${key} undo must be a reversible command declaring a same-provider undo capability_id and output paths for its input`];
  }
  return [];
}

// ---- workflow content stations, and the operation an action's kind implies -------------------------------------------------

function workflowContentProblems(key: string, operation: unknown, a: ActionBody): string[] {
  if (a.workflow_content === undefined) return [];
  const w = a.workflow_content;
  if (!isRecord(w) || !/^[a-z][a-z0-9-]{1,40}$/.test(String(w.id)) || !isText(w.title) || !isText(w.icon)
    || w.protocol !== 1 || !Object.hasOwn(WORKFLOW_CONTENT_VERSIONS, String(w.role)) || (w.receives !== undefined && (w.receives !== false || w.role === "receive"))) {
    return [`Action ${key} workflow_content declaration is invalid`];
  }
  const role = w.role as WorkflowContentStation["role"];
  const schemas = WORKFLOW_CONTENT_SCHEMAS[role];
  const current = WORKFLOW_CONTENT_VERSIONS[role];
  const inputOk = a.input_type === `molis.workflow.content.${role}.input.v${current}` && protocolSchemaFits(a.input_schema, schemas.input as Record<string, unknown>, true);
  const outputOk = a.output_type === `molis.workflow.content.${role}.output.v${WORKFLOW_CONTENT_OUTPUT_VERSIONS[role]}` && protocolSchemaFits(a.output_schema, schemas.output as Record<string, unknown>, false);
  const shapeOk = a.scope === "project" && a.audiences.includes("workflow") && operation === (isWorkflowQueryRole(role) ? "query" : "command");
  if (inputOk && outputOk && shapeOk) return [];
  const gap = shapeOk && outputOk ? "input" : shapeOk && inputOk ? "output" : "input/output";
  return [`Action ${key} does not satisfy workflow content protocol ${role} v${current} ${gap} contract`];
}

function operationKindProblems(key: string, operation: unknown, a: ActionBody): string[] {
  const problems: string[] = [];
  if (operation !== (a.kind === "query" || a.kind === "navigation" ? "query" : "command")) problems.push(`Action ${key} operation does not match kind`);
  // Decision 107 #26 (BL-command-with-read-effect): a command cannot claim effect: "read"; read-only actions must be declared as queries.
  if (operation === "command" && a.effect === "read") problems.push(`Action ${key} cannot declare command with effect "read" (read-only actions must be declared as query)`);
  return problems;
}

// ---- consumption scenes -----------------------------------------------------------------------------------------------------

function sceneListProblems(scenes: unknown): string[] {
  if (scenes === undefined) return [];
  if (!Array.isArray(scenes)) return ["action_scenes must be an array"];
  const seen = new Set<string>();
  const ruleKeys = new Set<string>();
  return scenes.flatMap(scene => sceneProblems(scene, seen, ruleKeys));
}

function sceneProblems(s: unknown, seen: Set<string>, ruleKeys: Set<string>): string[] {
  if (!isRecord(s) || !isId(s.scene_id) || !isVersion(s.version)) return ["Action scene requires a valid scene_id and version"];
  const problems = [...sceneContractProblems(s), ...defaultRuleProblems(s, ruleKeys)];
  const key = `${s.scene_id}@${s.version}`;
  if (seen.has(key)) problems.push(`Duplicate action scene: ${key}`);
  seen.add(key);
  if (!isCompleteScene(s)) problems.push(`Action scene ${key} has incomplete trigger, input/output, or permission definitions`);
  return problems;
}

/** What a scene declares about its events and recommendations, in the order those are checked. */
function sceneContractProblems(s: Record<string, unknown>): string[] {
  const problems: string[] = [];
  if (s.title_text !== undefined && !validActionTextRef(s.title_text)) problems.push(`Action scene ${s.scene_id} title_text must be a single-line text reference without args`);
  if (s.event_schema !== undefined && !isRecord(s.event_schema)) problems.push(`Action scene ${s.scene_id} event_schema is invalid`);
  if (s.recommendation_source !== undefined && (s.recommendation_source !== "subject-offers" || s.result_type !== "molis.behavior-recommendation.v1")) {
    problems.push(`Action scene ${s.scene_id} recommendation_source contract is invalid`);
  }
  if (s.recommendation_labels !== undefined) {
    const schema = s.result_schema as { properties?: { suggested_behavior_ids?: { items?: { enum?: unknown } } } } | undefined;
    const keys = schema?.properties?.suggested_behavior_ids?.items?.enum;
    if (!isRecord(s.recommendation_labels) || s.result_type !== "molis.behavior-recommendation.v1" || s.recommendation_source !== undefined || !Array.isArray(keys)
      || Object.entries(s.recommendation_labels).some(([label, value]) => !keys.includes(label) || !isText(value))) {
      problems.push(`Action scene ${s.scene_id} recommendation_labels must match options in result_schema`);
    }
  }
  if (s.recommendation_label_texts !== undefined) {
    const schema = s.result_schema as { properties?: { suggested_behavior_ids?: { items?: { enum?: unknown } } } } | undefined;
    const keys = schema?.properties?.suggested_behavior_ids?.items?.enum;
    if (!isRecord(s.recommendation_label_texts) || s.result_type !== "molis.behavior-recommendation.v1" || s.recommendation_source !== undefined || !Array.isArray(keys)
      || Object.entries(s.recommendation_label_texts).some(([label, value]) => !keys.includes(label) || !validActionTextRef(value))) {
      problems.push(`Scene ${String(s.scene_id)} recommendation_label_texts must match result enum options with parameterless single-line text refs`);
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
  const invalid = `Action scene ${s.scene_id} default_rule is invalid`;
  if (!isRecord(rule) || typeof rule.function_key !== "string" || !DEFAULT_RULE_KEY.test(rule.function_key) || !isText(rule.name) || rule.name.length > 80
    || (rule.name_text !== undefined && !validActionTextRef(rule.name_text))
    || (rule.description_text !== undefined && !validActionTextRef(rule.description_text))
    || !isText(rule.instructions) || rule.instructions.length > 4000 || !isStrings(rule.subject_kinds)
    || (rule.joins !== undefined && !isStrings(rule.joins)) || !Array.isArray(rule.options)
    || rule.options.length < 2 || rule.options.length > 20) return [invalid];
  const keys = rule.options.map(option => isRecord(option) && typeof option.key === "string" && DEFAULT_RULE_OPTION_KEY.test(option.key) && isText(option.description) && option.description.length <= 200 ? option.key : null);
  if (keys.includes(null) || new Set(keys).size !== keys.length) return [invalid];
  const problems: string[] = [];
  const labels = s.recommendation_labels;
  if (isRecord(labels) && keys.some(key => !(key as string in labels))) problems.push(`Action scene ${s.scene_id} default_rule options must be keys in recommendation_labels`);
  if (ruleKeys.has(rule.function_key)) problems.push(`Duplicate default_rule: ${rule.function_key}`);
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
