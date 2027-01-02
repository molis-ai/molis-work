import { stringItems } from "@molis-ai/molis-work-contracts/platform/json";
import { EFFECT_CLASSES, isActionId as isId, undoesHere, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import { canonicalJsonText, isNonBlankText as isText, isRecord } from "./json-value.js";
import { isOutputPath } from "./action-declarations.js";
import { readerKinds } from "./source-declarations.js";
import { workExecutorSetProblems } from "./service-declarations.js";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, TRUSTED_REVIEW_OWNER_INPUT_SCHEMA } from "@molis-ai/molis-work-contracts/services/project-approvals";

// Where a dotted path, or a field name, is found in an action's input or output schema. The cross-reference checks
// (`action-cross-references.ts`) ask this when a declaration points into a schema: an undo input read from the command's output,
// a job id, a status field, a result object. Only what a schema says outright counts, so a plugin that points into an open object
// (`{ "type": "object" }`) has to describe the field first. Not exported from the package.
//
// Read: `properties`; the branches `allOf`, `anyOf` and `oneOf` (a name found in any branch counts); and a `$ref` that points inside
// the same schema (`#`, `#/definitions/…`, `#/$defs/…`). Nothing else: `patternProperties`, `additionalProperties`, `if`/`then`,
// and a `$ref` to another document are not followed.

type Schema = Record<string, unknown>;

/** A schema that applies at one level of a value, and whether it applies to every value (not just to one branch of an `anyOf`). */
interface Level { readonly schema: Schema; readonly always: boolean }

const BRANCHES = ["allOf", "anyOf", "oneOf"] as const;

/** Whether `path` (names joined by dots) leads to a property the schema declares. A missing schema declares nothing. */
export function schemaPathExists(schema: unknown, path: string): boolean {
  return isSchema(schema) && path.length > 0 && reaches(schema, schema, path.split("."));
}

/** The names a schema declares at its top level, and the ones it requires of every value (`anyOf`/`oneOf` require nothing). */
export function schemaFields(schema: unknown): { properties: string[]; required: string[] } {
  const levels = isSchema(schema) ? [...levelsOf(schema, schema, new Map(), true)] : [];
  return {
    properties: [...new Set(levels.flatMap(level => isSchema(level.schema.properties) ? Object.keys(level.schema.properties) : []))],
    required: [...new Set(levels.filter(level => level.always).flatMap(level => stringItems(level.schema.required)))],
  };
}

/** Whether `path` leads to a text or a number (or nothing) in one item of the list at `list`. */
export function listItemValueExists(schema: unknown, list: string, path: string): boolean {
  const levels = (found: unknown) => isSchema(schema) && isSchema(found) ? [...levelsOf(schema, found, new Map(), true)].map(level => level.schema) : [];
  const types = (level: Schema) => level.type !== undefined ? [level.type].flat() : Array.isArray(level.enum) ? level.enum.map(value => value === null ? "null" : typeof value) : "const" in level ? [typeof level.const] : level.properties ? ["object"] : [];
  const single = (found: unknown) => {
    const all = levels(found).flatMap(types);
    return all.some(type => type !== "null") && all.every(type => ["string", "number", "integer", "null"].includes(String(type)));
  };
  return isSchema(schema) && reaches(schema, schema, list.split("."), found => levels(found).some(level => isSchema(level.items) && reaches(schema, level.items, path.split("."), single)));
}

/** `holds` asks something of what the path leads to. */
function reaches(root: Schema, schema: Schema, segments: readonly string[], holds: (found: unknown) => boolean = () => true): boolean {
  const [name, ...rest] = segments;
  return [...levelsOf(root, schema, new Map(), true)].some(({ schema: level }) => {
    if (!isSchema(level.properties) || !Object.hasOwn(level.properties, name!)) return false;
    const next = level.properties[name!];
    return rest.length === 0 ? holds(next) : isSchema(next) && reaches(root, next, rest, holds);
  });
}

/** The schema and every schema it stands for at the same level: what its `$ref` leads to and its branches. */
function* levelsOf(root: Schema, schema: Schema, seen: Map<Schema, boolean>, always: boolean): Generator<Level> {
  // A reference first met through an optional branch can later be mandatory in an allOf.
  if (seen.has(schema) && (!always || seen.get(schema))) return;
  seen.set(schema, always);
  yield { schema, always };
  const target = typeof schema.$ref === "string" ? internalRef(root, schema.$ref) : undefined;
  if (target) yield* levelsOf(root, target, seen, always);
  for (const branch of BRANCHES) {
    const members = Array.isArray(schema[branch]) ? schema[branch] as unknown[] : [];
    for (const member of members) if (isSchema(member)) yield* levelsOf(root, member, seen, always && branch === "allOf");
  }
}

/** The schema a `$ref` such as `#/definitions/note` names inside `root`, or nothing when it names anything else. */
function internalRef(root: Schema, ref: string): Schema | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = root;
  for (const part of ref.slice(2).split("/")) {
    const name = decodePointer(part);
    if (!isSchema(node) || !Object.hasOwn(node, name)) return undefined;
    node = node[name];
  }
  return isSchema(node) ? node : undefined;
}

function decodePointer(part: string): string {
  try { return decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~"); }
  catch { return part; }
}

function isSchema(value: unknown): value is Schema {
  return isRecord(value);
}

// The checks a group of action declarations gets as a whole: the actions one declaration points at (the undo command, the job's
// status query, the targets of fragment and subject options) must be declared in the same group, as the kind of action the
// pointer needs, in the same scope, and the places it names inside an input or an output must be in the schema. A "group" is one
// Manifest's `actions`, or the `definitions` of one `registerProvider` call. The kernel additionally checks a background status
// pointer against an already registered real query of the same provider, project and scope, to allow per-operation replacement;
// this function never invents such a target. Other cross-registration pointers are not found. A reference across providers is
// `required_actions`, checked when someone calls. Who may use a target (audiences, permissions, effect) is also for that moment.
//
// This is a separate pass from `inspectActionDeclarations`, which reads one definition at a time. A definition or a reference that
// is incomplete (`inspectActionDeclarations` reports that) is skipped, never reported twice. Problems come in the order of the
// definitions, then undo, background job, fragment options, subject options, result object, composer source kinds, job report, list items; the work
// executor's set of roles comes last, once for the group. The one thing read here that the shape
// check does not read at all is `result_subject`, so a value of it that is not an object is reported here.

/** A definition complete enough to be pointed at or to point: its identity, its operation, and its action body. */
interface Declared {
  readonly key: string;
  readonly operation: unknown;
  readonly action: Record<string, unknown>;
}

type DeclaredGroup = ReadonlyMap<string, Declared>;

type Pointer = Record<string, unknown> & { readonly capability_id: string };

/** One option of a fragment or subject query, read far enough to say which action it points at. */
interface Option { readonly offerId: string; readonly ref: string; readonly target: Declared | undefined; readonly subjectKinds: unknown }

/** Every cross-reference problem in a group of action declarations, or none. Anything that is not a list of definitions has none. */
export function inspectActionCrossReferences(definitions: unknown): string[] {
  const group = declaredGroup(definitions);
  const readable = readerKinds(definitions);
  return [...[...group.values()].flatMap(source => [
    ...undoProblems(source, group),
    ...changeViewProblems(source, group),
    ...backgroundJobProblems(source, group),
    ...fragmentTargetProblems(source, group),
    ...subjectTargetProblems(source, group),
    ...inputSubjectProblems(source),
    ...resultSubjectProblems(source),
    ...composerKindProblems(source, readable),
    ...trustedReviewReaderProblems(source, group),
    ...jobReportPathProblems(source),
    ...resultItemsPathProblems(source),
    ...readsProjectProblems(source),
  ]), ...workExecutorSetProblems([...group.values()])];
}

function trustedReviewReaderProblems(source: Declared, group: DeclaredGroup): string[] {
  const ref = source.action.trusted_decision_request, sends = source.action.trusted_send, grants = source.action.trusted_grant;
  if (isRecord(sends) && ![sends.action, sends.input].every(path => typeof path === "string" && schemaPathExists(source.action.input_schema, path))) {
    return [`Action ${source.key}: the position of the action or input for the delivery approved by the person's consent is not in this action's input contract`];
  }
  if (isRecord(grants) && ![grants.id, grants.title, grants.version, grants.uses].every(path => typeof path === "string" && schemaPathExists(source.action.input_schema, path))) {
    return [`Action ${source.key}: the position of the id, name, version or needed actions of the run approved by the person's consent is not in this action's input contract`];
  }
  if (!isRecord(ref) || !isPointer(ref)) return [];
  const reader = group.get(referenceText(ref)), audiences = reader?.action.audiences;
  if (reader?.operation === "query" && reader.action.scope === "project" && Array.isArray(audiences) && audiences.includes("user")
    && [TRUSTED_REVIEW_OWNER_INPUT_SCHEMA, TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA].some(schema =>
      canonicalJsonText(reader.action.input_schema) === canonicalJsonText(schema))) return [];
  return [`Action ${source.key}: the trusted decision query must come from the original provider, read the project by request_id and be open to the local user`];
}

function declaredGroup(definitions: unknown): DeclaredGroup {
  const group = new Map<string, Declared>();
  for (const raw of Array.isArray(definitions) ? definitions : []) {
    if (!isRecord(raw) || !isId(raw.capability_id) || !isRecord(raw.action)) continue;
    const key = `${raw.capability_id}`;
    if (!group.has(key)) group.set(key, { key, operation: raw.operation, action: raw.action });
  }
  return group;
}

// ---- undo -------------------------------------------------------------------------------------------------------------------

function undoProblems(source: Declared, group: DeclaredGroup): string[] {
  const undo = source.action.undo;
  if (source.operation !== "command" || !isRecord(undo) || !isPointer(undo) || !isRecord(undo.input)) return [];
  const fields = Object.entries(undo.input).map(([field, value]) => ({ field, path: outputPath(value) }));
  if (!fields.length || fields.some(({ path }) => path === undefined)) return [];
  const ref = referenceText(undo);
  const target = group.get(ref);
  const problems: string[] = [];
  if (!target) problems.push(`Action ${source.key}: undo command ${ref} is not declared by the same provider`);
  else if (target === source) problems.push(`Action ${source.key}: the undo command cannot be the action itself`);
  else {
    if (target.operation !== "command" || target.action.scope !== source.action.scope) problems.push(`Action ${source.key}: undo command ${ref} is not a command of the same scope`);
    if (typeof target.action.effect === "string" && EFFECT_CLASSES.includes(target.action.effect as EffectClass) && !undoesHere(target)) {
      problems.push(`Action ${source.key}: undo command ${ref} must only make a local change`);
    }
    problems.push(...undoInputProblems(source, target, fields.map(({ field }) => field)));
  }
  for (const { path } of fields) {
    if (!schemaPathExists(source.action.output_schema, path!)) problems.push(`Action ${source.key}: undo input position ${path} is not in the contract of this output`);
  }
  return problems;
}

/** What reads a change back is another query of the same registration and scope, it is filled whole, and the paths are in this output. */
function changeViewProblems(source: Declared, group: DeclaredGroup): string[] {
  const shown = source.action.change_view;
  if (source.operation !== "command" || !isRecord(shown) || !isPointer(shown) || !isRecord(shown.input)) return [];
  const ref = referenceText(shown), target = group.get(ref), inputs = target && schemaFields(target.action.input_schema), filled = Object.keys(shown.input);
  const paths = [...Object.values(shown.input), ...(shown.places === undefined ? [] : [shown.places])].filter(path => typeof path === "string");
  return [
    ...(!target || target.operation !== "query" || target.action.scope !== source.action.scope ? [`Action ${source.key} change_view ${ref} is not a query of the same provider and scope`] : []),
    ...(inputs && (filled.some(field => !inputs.properties.includes(field)) || inputs.required.some(field => !filled.includes(field))) ? [`Action ${source.key} change_view does not fill the input of ${ref}`] : []),
    ...paths.filter(path => !schemaPathExists(source.action.output_schema, path)).map(path => `Action ${source.key} change_view path ${path} is not in its output`),
  ];
}

/** Each field the undo fills is an input of the undo command, and each input the undo command needs is filled. */
function undoInputProblems(source: Declared, target: Declared, filled: readonly string[]): string[] {
  const inputs = schemaFields(target.action.input_schema);
  return [
    ...filled.filter(field => !inputs.properties.includes(field)).map(field => `Action ${source.key}: undo input field ${field} is not an input of ${target.key}`),
    ...inputs.required.filter(field => !filled.includes(field)).map(field => `Action ${source.key}: the undo input is missing required input ${field} of ${target.key}`),
  ];
}

/** The output path an undo input names: `"spark.id"`, or `["spark.id"]` for a value wrapped in a list. Nothing for any other shape. */
function outputPath(value: unknown): string | undefined {
  const path = Array.isArray(value) && value.length === 1 ? value[0] : value;
  return isOutputPath(path) ? path as string : undefined;
}

// ---- background jobs --------------------------------------------------------------------------------------------------------

function backgroundJobProblems(source: Declared, group: DeclaredGroup): string[] {
  const job = source.action.background_job;
  if (source.operation !== "command" || !isRecord(job) || !isRecord(job.status) || !isPointer(job.status)) return [];
  const { id, input, state } = job;
  if (!isOutputPath(id) || !isOutputPath(input) || !isOutputPath(state)) return [];
  const ref = referenceText(job.status);
  const target = group.get(ref);
  const problems: string[] = [];
  if (!target || target.operation !== "query" || target.action.scope !== source.action.scope) {
    problems.push(`Action ${source.key}: background task status query ${ref} is not declared by the same provider, or is not a query of the same scope`);
  }
  if (!schemaPathExists(source.action.output_schema, id as string)) problems.push(`Action ${source.key}: task id position ${id} is not in the contract of this output`);
  if (target && !schemaPathExists(target.action.input_schema, input as string)) problems.push(`Action ${source.key}: status query input position ${input} is not in the input contract of ${ref}`);
  if (target && !schemaPathExists(target.action.output_schema, state as string)) problems.push(`Action ${source.key}: state position ${state} is not in the output contract of ${ref}`);
  return problems;
}

/** A status query reads its own answer to a person through these paths (`job_report`), so each is in its output. */
function jobReportPathProblems(source: Declared): string[] {
  const report = source.action.job_report;
  if (!isRecord(report)) return [];
  const paths = [report.state, report.title, report.steps, isRecord(report.open) ? report.open.id : undefined].filter(isOutputPath) as string[];
  return paths.filter(path => !schemaPathExists(source.action.output_schema, path)).map(path => `Action ${source.key}: task description position ${path} is not in the contract of this output`);
}

/** Reading through the project (`reads_project`) is said or left out. */
const readsProjectProblems = ({ key, action: { reads_project: reads } }: Declared): string[] =>
  reads === undefined || reads === true ? [] : [`Action ${key}: reading other content in the project (reads_project) must be true, or be left out when it reads none`];

/** The list a query answers with (`result_items`) is in its output, and the id and title are in the items of that list. */
function resultItemsPathProblems(source: Declared): string[] {
  const items = source.action.result_items;
  if (!isRecord(items) || !isOutputPath(items.list)) return [];
  if (!schemaPathExists(source.action.output_schema, items.list as string)) return [`Action ${source.key}: list position ${items.list} is not in the contract of this output`];
  return [items.id, items.title].flat().filter(path => isOutputPath(path) && !listItemValueExists(source.action.output_schema, items.list as string, path as string))
    .map(path => `Action ${source.key}: each item of list ${items.list} must declare ${path}`)
    .concat(items.words === undefined || schemaPathExists(source.action.input_schema, String(items.words)) ? [] : [`Action ${source.key}: the search words ${items.words} are not in the contract of this input`])
    .concat(items.next === undefined || schemaPathExists(source.action.input_schema, String(items.next)) && schemaPathExists(source.action.output_schema, "next_cursor") ? [] : [`Action ${source.key}: the paging input ${items.next} or the output next_cursor is not declared`]);
}

// ---- the actions fragment and subject options point at ----------------------------------------------------------------------

function fragmentTargetProblems(source: Declared, group: DeclaredGroup): string[] {
  return optionsOf(source, group, "fragment_offer_choices").flatMap(({ offerId, ref, target }) =>
    target?.action.scope === source.action.scope ? [] : [`Action ${source.key}: target action ${ref} of fragment offer ${offerId} is not declared by the same provider, or has a different scope`]);
}

/** Each option's target is in the group and in the source's scope, and handles the subject kinds the option is offered for. */
function subjectTargetProblems(source: Declared, group: DeclaredGroup): string[] {
  return optionsOf(source, group, "subject_offer_choices").flatMap(({ offerId, ref, target, subjectKinds }) => {
    const prefix = `Action ${source.key}: target action ${ref} of subject offer ${offerId}`;
    if (!target || target.action.scope !== source.action.scope) return [`${prefix} is not declared by the same provider, or has a different scope`];
    const offered = offeredKinds(subjectKinds, source.action.subject_kinds);
    return offered === undefined || handlesKinds(target, offered) ? [] : [`${prefix} does not support the declared subject kinds`];
  });
}

function optionsOf(source: Declared, group: DeclaredGroup, field: string): Option[] {
  const choices = source.action[field];
  return (Array.isArray(choices) ? choices : []).flatMap((choice: unknown) => {
    if (!isRecord(choice) || !isText(choice.offer_id) || !isRecord(choice.action) || !isPointer(choice.action)) return [];
    const ref = referenceText(choice.action);
    return [{ offerId: choice.offer_id, ref, target: group.get(ref), subjectKinds: choice.subject_kinds }];
  });
}

/** The kinds an option is offered for: its query's, or its own when they are some of the query's. Nothing when they are not a list the shape check accepts. */
function offeredKinds(own: unknown, queryKinds: unknown): readonly string[] | undefined {
  if (!Array.isArray(queryKinds) || !queryKinds.every(isText)) return undefined;
  if (own === undefined) return queryKinds;
  return Array.isArray(own) && own.length > 0 && own.every(kind => queryKinds.includes(kind)) ? own : undefined;
}

/** A target that names no subject kinds handles any; otherwise it handles each kind the option is offered for. */
function handlesKinds(target: Declared, offered: readonly string[]): boolean {
  const handled = target.action.subject_kinds;
  return !Array.isArray(handled) || handled.length === 0 || offered.every(kind => handled.includes(kind));
}

// ---- the input & result object ----------------------------------------------------------------------------------------------

/**
 * The places `input_subject` names (the target object's id, and its expected_revision when written) are in the input the action declares.
 * Declared at all, it is an object: the shape check does not read it, so invalid shapes are reported here alongside `result_subject`.
 */
function inputSubjectProblems(source: Declared): string[] {
  const { input_subject: declared, removes_subject: removes } = source.action;
  if (removes !== undefined && (removes !== true || source.operation !== "command" || (source.action.subject_kinds as readonly string[] | undefined)?.length !== 1 || !declared && !schemaPathExists(source.action.input_schema, "id"))) {
    return [`Action ${source.key}: an action that says it removes the object in its input (removes_subject) must be a command, involve only one kind of object, and let the input identify which one`];
  }
  if (declared === undefined || declared === null) return [];
  if (!isRecord(declared)) return [`Action ${source.key}: the input subject declaration must be an object giving the input path of id (and optionally expected_revision)`];
  const positions = declared.expected_revision === undefined ? [declared.id] : [declared.id, declared.expected_revision];
  return positions.flatMap(position => {
    if (typeof position !== "string") return [`Action ${source.key}: input subject positions must be written as paths in the input`];
    return schemaPathExists(source.action.input_schema, position) ? [] : [`Action ${source.key}: input subject position ${position} is not in the input contract`];
  });
}

/**
 * The places `result_subject` names (the object's id, and its revision and state when written) are in the output the action declares. Declared
 * at all, it is an object: the shape check does not read it, and a string would stop the Assistant after the change was made.
 */
function resultSubjectProblems(source: Declared): string[] {
  const declared = source.action.result_subject;
  if (declared === undefined || declared === null || declared === false) return [];
  if (!isRecord(declared)) return [`Action ${source.key}: the result subject declaration must be an object giving the output path of id (and optionally revision and state)`];
  if (declared.kind !== undefined && (!isText(declared.kind) || !Array.isArray(source.action.subject_kinds) || !source.action.subject_kinds.includes(declared.kind))) {
    return [`Action ${source.key}: result subject kind must be one of the action's subject_kinds`];
  }
  if (declared.made !== undefined && declared.made !== true && !isRecord(declared.made)) return [`Action ${source.key}: result subject made must be true, { unless } or left out`];
  const positions = [declared.id, ...[declared.revision, declared.state].filter(position => position !== undefined), ...(isRecord(declared.made) ? [declared.made.unless] : [])];
  return positions.flatMap(position => {
    if (typeof position !== "string") return [`Action ${source.key}: result subject positions must be written as paths in the output`];
    return schemaPathExists(source.action.output_schema, position) ? [] : [`Action ${source.key}: result subject position ${position} is not in the output contract`];
  });
}

// ---- composer sources ---------------------------------------------------------------------------------------------------------

/**
 * Every kind a composer source picks is one this provider reads back (S-composer-source-call): the target reads a pick again through
 * its owner's reader at send time, so a source cannot hand out another plugin's objects under its own name. The same reader test as
 * the kinds the Manifest owns (`readerKinds`).
 */
function composerKindProblems(source: Declared, readable: ReadonlySet<string>): string[] {
  if (source.action.composer_source === undefined) return [];
  const kinds = Array.isArray(source.action.subject_kinds) ? source.action.subject_kinds.filter(isText) : [];
  return kinds.filter(kind => !readable.has(kind)).map(kind => `Action ${source.key}: composer source kind ${kind} is not a kind that has an object reader from the same provider`);
}

// ---- small guards -----------------------------------------------------------------------------------------------------------

function isPointer(value: Record<string, unknown>): value is Pointer { return isId(value.capability_id); }

function referenceText(pointer: Pointer): string { return `${pointer.capability_id}`; }
