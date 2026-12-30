import { canonicalJsonText, isRecord } from "./json-value.js";
import { DELIVERED_MATERIAL_KINDS, FRAGMENT_OFFERS_INPUT_TYPE, WORKFLOW_CONTENT_SCHEMAS, ITEM_ATTACH_POSITIONS, isArtifactContinueAction, isIrreversible, isSubjectReader, type ActionMetadata, type DeliveredMaterialKind, FILE_CONTENT_INPUT_SCHEMA, FILE_CONTENT_INPUT_TYPE, FILE_CONTENT_OUTPUT_SCHEMA, FILE_CONTENT_OUTPUT_TYPE, FILE_ENTRIES_INPUT_SCHEMA, FILE_ENTRIES_INPUT_TYPE, FILE_ENTRIES_OUTPUT_SCHEMA, FILE_ENTRIES_OUTPUT_TYPE, FRAGMENT_GRANULARITIES, FRAGMENT_INTENTS, FRAGMENT_OFFERS_INPUT_SCHEMA, FRAGMENT_OFFERS_OUTPUT_SCHEMA, FRAGMENT_OFFERS_OUTPUT_TYPE, FRAGMENT_ROLES, PLACEMENT_COPY_INPUT_TYPE, PLACEMENT_COPY_INPUT_SCHEMA, PLACEMENT_COPY_OUTPUT_TYPE, PLACEMENT_MOVE_INPUT_SCHEMA, PLACEMENT_MOVE_INPUT_TYPE, PLACEMENT_MOVE_OUTPUT_TYPE, PLACEMENT_RESULT_SCHEMA, SEARCH_SURFACE_SCHEMA, SEARCH_ENTRIES_INPUT_SCHEMA, SEARCH_ENTRIES_INPUT_TYPE, SEARCH_ENTRIES_OUTPUT_SCHEMA, SEARCH_ENTRIES_OUTPUT_TYPE, PLACEMENT_RELATION_ROLES, isFileContentSource, isFileEntriesSource, isObjectCopier, isObjectMover, isSearchEntriesSource, type FileSourceKind, type FragmentOfferChoice, type PlacementRelationRole, type SearchSourceKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, ONBOARDING_DOCUMENTS_INPUT_SCHEMA, ONBOARDING_DOCUMENTS_RESULT_SCHEMA, ONBOARDING_DRAFT_GET_INPUT_SCHEMA, ONBOARDING_DRAFT_GET_RESULT_SCHEMA, ONBOARDING_DRAFT_INPUT_SCHEMA, ONBOARDING_DRAFT_KEEP_INPUT_SCHEMA, ONBOARDING_DRAFT_KEEP_RESULT_SCHEMA, ONBOARDING_DRAFT_RESULT_SCHEMA, ONBOARDING_TAKE_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { SURFACE_PLACES } from "@molis-ai/molis-work-contracts/services/contextual";
import { PLUGIN_ICON_NAMES } from "./ui/html.js";
import { COMPOSER_PICK_INPUT_SCHEMA, COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_SCHEMA, COMPOSER_PICK_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/platform/composer";
import { DIRECTORY_LIST_INPUT_SCHEMA, DIRECTORY_LIST_INPUT_TYPE, DIRECTORY_LIST_OUTPUT_SCHEMA, DIRECTORY_LIST_OUTPUT_TYPE, isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";

// The checks for what a plugin declares about being put things into (context-program §3.3, §3.4, §4): creation entries
// (`intake`), appends (`attach`), the places an offer applies in (`places`) and the object kinds a right-panel cell shows
// (`ui.views[].objects`). Two layers, as for the other declarations: `contextDeclarationProblems` reads one action by itself
// when it registers, `inspectContextDeclarations` reads the whole Manifest for what refers across actions and views. Both
// return every problem and never throw, and both append to the older checks, so the order an author reads does not change.

const ID_PATTERN = /^[a-z][a-z0-9_.-]*$/u;

const PLACES: ReadonlySet<string> = new Set(SURFACE_PLACES);

const POSITIONS: ReadonlySet<string> = new Set(ITEM_ATTACH_POSITIONS);

const nonEmptyText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const words = (value: unknown, max: number): value is string => nonEmptyText(value) && value.length <= max;

const ownId = (value: unknown): value is string => nonEmptyText(value) && ID_PATTERN.test(value);

const reference = (value: unknown): value is { capability_id: string } => isRecord(value) && words(value.capability_id, 200)
  && Object.keys(value).length === 1;

/** `places`, when declared, is a non-empty set of the places that exist. */
function placesValid(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length > 0 && value.every(place => typeof place === "string" && PLACES.has(place)) && new Set(value).size === value.length);
}

function inputFields(action: Record<string, unknown>): Record<string, unknown> {
  const properties = isRecord(action.input_schema) ? action.input_schema.properties : undefined;
  return isRecord(properties) ? properties : {};
}

/** The part both declarations share: its words, the field that takes the selected text, and which places it applies in. */
function destinationValid(value: Record<string, unknown>): boolean {
  const key = (ref: unknown) => ref === undefined || (isRecord(ref) && words(ref.key, 200));
  return nonEmptyText(value.title) && nonEmptyText(value.verb) && key(value.verb_text) && nonEmptyText(value.describe)
    && (value.material_field === undefined || typeof value.material_field === "string")
    && (value.prepare === undefined || reference(value.prepare)) && placesValid(value.places);
}

/** A destination writes: a command that can be taken back or confirmed, never one that cannot be undone. */
function writes(operation: unknown, action: Record<string, unknown>): boolean {
  return operation === "command" && !isIrreversible(action.effect as ActionMetadata["effect"]);
}

/** Key order aside, the same JSON: a delivered intake's input and output are exactly the platform's. */
const same = (left: unknown, right: unknown): boolean => canonicalJsonText(left) === canonicalJsonText(right);

/**
 * What the platform delivers, the action that takes it (contract-design §2.1, §2.5): its exact input and output, its operation, where it
 * runs and who may call it. `drafts` names two more actions (`get`, `keep`), checked across the Manifest in `inspectContextDeclarations`.
 */
export const DELIVERED_INTAKE_SHAPES: Readonly<Record<DeliveredMaterialKind, { readonly input: unknown; readonly output: unknown; readonly scope: "project"; readonly audiences?: readonly string[] }>> = {
  handoff: { input: WORKFLOW_CONTENT_SCHEMAS.receive.input, output: WORKFLOW_CONTENT_SCHEMAS.receive.output, scope: "project" },
  code_root: { input: ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, output: ONBOARDING_TAKE_RESULT_SCHEMA, scope: "project", audiences: ["user"] },
  documents: { input: ONBOARDING_DOCUMENTS_INPUT_SCHEMA, output: ONBOARDING_DOCUMENTS_RESULT_SCHEMA, scope: "project", audiences: ["user"] },
  drafts: { input: ONBOARDING_DRAFT_INPUT_SCHEMA, output: ONBOARDING_DRAFT_RESULT_SCHEMA, scope: "project", audiences: ["user"] },
};

/** The two parts a `drafts` intake names, each an action of the same Manifest in this shape, run in a partition as the take is. */
export const DRAFT_PART_SHAPES = {
  get: { operation: "query", input: ONBOARDING_DRAFT_GET_INPUT_SCHEMA, output: ONBOARDING_DRAFT_GET_RESULT_SCHEMA },
  keep: { operation: "command", input: ONBOARDING_DRAFT_KEEP_INPUT_SCHEMA, output: ONBOARDING_DRAFT_KEEP_RESULT_SCHEMA },
} as const;

const DELIVERED: ReadonlySet<string> = new Set(DELIVERED_MATERIAL_KINDS);

/** Delivered kinds the platform gives to one action of a plugin: every station has its own `handoff`, so that one is not counted. */
const ONE_PER_MANIFEST: ReadonlySet<string> = new Set(DELIVERED_MATERIAL_KINDS.filter(kind => kind !== "handoff"));

const PERSON_ONLY_FIELDS = ["title", "title_text", "verb", "verb_text", "describe", "examples", "start", "material_field", "prepare", "places", "effect", "multiple", "needs"] as const;

const isArtifactMaterial = (material: unknown) => isRecord(material) && material.kind === "artifact"
  && Object.keys(material).every(field => ["kind", "artifact_types", "file"].includes(field))
  && Array.isArray(material.artifact_types) && material.artifact_types.length > 0 && material.artifact_types.length <= 20
  && material.artifact_types.every(type => isRecord(type) && words(type.artifact_type_id, 200) && Number.isSafeInteger(type.schema_version) && Number(type.schema_version) > 0 && Object.keys(type).length === 2)
  && (material.file === undefined || (isRecord(material.file) && Array.isArray(material.file.extensions) && material.file.extensions.every(extension => typeof extension === "string" && /^\.[a-z0-9]{1,16}$/u.test(extension))
    && (material.file.stored_text === undefined || typeof material.file.stored_text === "boolean") && Object.keys(material.file).every(field => field === "extensions" || field === "stored_text")));

/** A file: what letting go here does, in words the wheel shows, and the query that computes the input from it. */
const isFileMaterial = (material: unknown) => isRecord(material) && material.kind === "file" && nonEmptyText(material.hint) && reference(material.prepare)
  && (material.hint_text === undefined || (isRecord(material.hint_text) && words(material.hint_text.key, 200)))
  && (material.name_only === undefined || material.name_only === true)
  && Object.keys(material).every(field => ["kind", "hint", "hint_text", "prepare", "name_only"].includes(field));

/** The queries an entry computes its input with: its own for a passage, and the one its file material names. */
function prepareQueries(declared: unknown): { readonly at: string; readonly capability_id: unknown }[] {
  if (!isRecord(declared)) return [];
  const file = Array.isArray(declared.accepts) ? (declared.accepts as unknown[]).find(material => isRecord(material) && material.kind === "file") : undefined;
  return [["prepare", declared.prepare], ["accepts file prepare", isRecord(file) ? file.prepare : undefined]].flatMap(([at, query]) => reference(query) ? [{ at: at as string, capability_id: query.capability_id }] : []);
}

const isDraftsMaterial = (material: Record<string, unknown>) => Object.keys(material).every(field => ["kind", "get", "keep"].includes(field)) && reference(material.get) && reference(material.keep);

/** `start`, when declared: a name and a hint (each with an optional language key), an icon and a form to open. */
function startValid(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value) || Object.keys(value).some(field => !["title", "title_text", "hint", "hint_text", "icon", "open"].includes(field))) return false;
  const key = (ref: unknown) => ref === undefined || (isRecord(ref) && words(ref.key, 200));
  const open = value.open;
  return nonEmptyText(value.title) && nonEmptyText(value.hint) && key(value.title_text) && key(value.hint_text)
    && (value.icon === undefined || words(value.icon, 80))
    && (open === undefined || (isRecord(open) && words(open.view_id, 120) && words(open.panel, 120) && Object.keys(open).length === 2));
}

const NEED_FIELDS: readonly string[] = ["field", "title", "title_text", "blank", "blank_text", "item_kind"];

/** `needs`: each names an input field once, in a person's words; one the schema does not require says what leaving it out means. */
function needProblems(key: string, action: Record<string, unknown>, needs: unknown): string[] {
  if (needs === undefined) return [];
  if (!Array.isArray(needs) || needs.length === 0) return [`Action ${key} intake.needs must be a non-empty list, or omitted`];
  const fields = inputFields(action), required = isRecord(action.input_schema) && Array.isArray(action.input_schema.required) ? action.input_schema.required : [];
  const text = (ref: unknown) => ref === undefined || (isRecord(ref) && words(ref.key, 200));
  const problems: string[] = [], seen = new Set<unknown>();
  for (const need of needs as unknown[]) {
    const value = isRecord(need) ? need : {}, name = String(value.field ?? "");
    if (!isRecord(need) || Object.keys(need).some(field => !NEED_FIELDS.includes(field)) || !nonEmptyText(value.field) || !nonEmptyText(value.title) || !text(value.title_text)
      || !text(value.blank_text) || (value.blank !== undefined && !nonEmptyText(value.blank)) || (value.item_kind !== undefined && !words(value.item_kind, 80))) {
      problems.push(`Action ${key} intake.needs entry ${name} is invalid: requires field and title, with optional title_text, blank, blank_text and item_kind`);
      continue;
    }
    if (seen.has(value.field)) problems.push(`Action ${key} intake.needs names ${name} more than once`);
    seen.add(value.field);
    if (!(name in fields)) problems.push(`Action ${key} intake.needs ${name} must be a top-level field of input_schema`);
    else if (required.includes(value.field) === (value.blank !== undefined)) {
      problems.push(value.blank === undefined ? `Action ${key} intake.needs ${name} is not required by input_schema: blank must say what leaving it out means`
        : `Action ${key} intake.needs ${name} is required by input_schema and must not declare blank`);
    }
  }
  return problems;
}

function intakeProblems(key: string, operation: unknown, action: Record<string, unknown>): string[] {
  const intake = action.intake;
  if (intake === undefined) return [];
  if (!isRecord(intake)) return [`Action ${key} intake declaration is invalid: requires stable id, item_kind, title, verb, describe, and examples`];
  const accepts = intake.accepts;
  if (accepts !== undefined && !Array.isArray(accepts)) return [`Action ${key} intake.accepts must be an array of material kinds`];
  const kinds = Array.isArray(accepts) ? accepts.map(material => isRecord(material) && typeof material.kind === "string" ? material.kind : "") : ["text"];
  const delivered = kinds.filter(kind => DELIVERED.has(kind));
  if (delivered.length && delivered.length !== kinds.length) return [`Action ${key} intake.accepts may only accept user-supplied materials or platform-delivered materials, not both`];
  return delivered.length ? deliveredIntakeProblems(key, operation, action, intake) : personIntakeProblems(key, operation, action, intake, kinds);
}

/** An intake a person picks: its words, and what it takes from their hands. */
function personIntakeProblems(key: string, operation: unknown, action: Record<string, unknown>, value: Record<string, unknown>, kinds: readonly string[]): string[] {
  const examples = Array.isArray(value.examples) ? value.examples : [];
  const accepts = Array.isArray(value.accepts) ? value.accepts : [{ kind: "text" }];
  const text = kinds.includes("text");
  const valid = destinationValid(value) && ownId(value.intake_id) && words(value.item_kind, 80) && Array.isArray(value.examples)
    && examples.length >= (text ? 1 : 0) && examples.every(example => nonEmptyText(example))
    && (value.effect === undefined || value.effect === "creates" || value.effect === "proposes")
    && (value.multiple === undefined || typeof value.multiple === "boolean") && startValid(value.start);
  const problems = valid ? [] : [`Action ${key} intake declaration is invalid: requires stable id, item_kind, title, verb, describe, and at least one example (optional when text is not accepted), and start must have title and hint`];
  if (!writes(operation, action)) problems.push(`Action ${key} intake must be declared on a reversible command (not query or destructive)`);
  if (typeof value.material_field === "string" && !(value.material_field in inputFields(action))) problems.push(`Action ${key} intake.material_field must be a top-level field of input_schema`);
  problems.push(...needProblems(key, action, value.needs));
  if (new Set(kinds).size !== kinds.length || accepts.some(material => !(isText(material) || isFileMaterial(material) || isArtifactMaterial(material)))) {
    problems.push(`Action ${key} intake may only accept selected text, files or artifacts (omit accepts, [], [{ kind: "text" }, { kind: "file", hint, hint_text?, prepare, name_only? }] or either alone, or [{ kind: "artifact", artifact_types, file? }]); use placement_relation to attach objects`);
  }
  // A dropped file is made into an Item at once, with no card in between: the person can take it back.
  if (kinds.includes("file") && (action.undo === undefined || value.effect === "proposes")) {
    problems.push(`Action ${key} intake accepting files requires an undo on the action, and must not be effect "proposes"`);
  }
  if (kinds.includes("artifact")) {
    if (kinds.length !== 1) problems.push(`Action ${key} artifact-continue intake may only accept artifacts`);
    if (value.material_field !== undefined || value.prepare !== undefined) problems.push(`Action ${key} artifact-continue intake must not declare material_field or prepare`);
    if (!isArtifactContinueAction(action as { input_type?: string; output_type?: string })) problems.push(`Action ${key} accepts artifacts but does not match defineArtifactContinueAction`);
  }
  if (!text && (value.material_field !== undefined || value.prepare !== undefined || value.places !== undefined)) problems.push(`Action ${key} intake does not accept text and must not declare material_field, prepare, or places`);
  return problems;
}

/**
 * An intake the platform delivers to: no words of its own (no person picks it from a bar), one material, and the action is exactly the
 * platform's for that material, in the scope and for the audience the platform calls it with.
 */
function deliveredIntakeProblems(key: string, operation: unknown, action: Record<string, unknown>, value: Record<string, unknown>): string[] {
  const accepts = value.accepts as unknown[];
  if (accepts.length !== 1) return [`Action ${key} platform-delivered intake may only accept one material kind`];
  const material = accepts[0] as Record<string, unknown>, kind = material.kind as DeliveredMaterialKind, shape = DELIVERED_INTAKE_SHAPES[kind];
  const problems: string[] = [];
  if (!ownId(value.intake_id) || !words(value.item_kind, 80)) problems.push(`Action ${key} intake requires a stable intake_id and item_kind`);
  const words_ = PERSON_ONLY_FIELDS.filter(field => value[field] !== undefined);
  if (words_.length) problems.push(`Action ${key} platform-delivered ${kind} intake must not declare user-facing fields: ${words_.join(", ")}`);
  if (Object.keys(value).some(field => !["intake_id", "item_kind", "accepts", ...PERSON_ONLY_FIELDS].includes(field))) problems.push(`Action ${key} intake has unknown fields`);
  if (kind === "drafts" ? !isDraftsMaterial(material) : Object.keys(material).length !== 1) problems.push(`Action ${key} intake material ${kind} is invalid${kind === "drafts" ? ": requires get and keep actions" : ""}`);
  const audiences = Array.isArray(action.audiences) ? action.audiences as unknown[] : [];
  if (operation !== "command" || action.scope !== shape.scope || (shape.audiences && (audiences.length !== shape.audiences.length || shape.audiences.some(audience => !audiences.includes(audience))))
    || (kind === "handoff" && !(isRecord(action.workflow_content) && action.workflow_content.role === "receive"))) {
    problems.push(`Action ${key} accepting ${kind} must be a project-scoped command${shape.audiences ? ` with audiences ${shape.audiences.join(", ")}` : ""}${kind === "handoff" ? " and workflow_content.role receive" : ""}`);
  }
  if (!same(action.input_schema, shape.input) || !same(action.output_schema, shape.output)) problems.push(`Action ${key} accepting ${kind} must match the platform input and output schemas`);
  return problems;
}

function attachProblems(key: string, operation: unknown, action: Record<string, unknown>): string[] {
  const attach = action.attach;
  if (attach === undefined) return [];
  const value = isRecord(attach) ? attach : {};
  const positions = value.positions;
  const positionsValid = positions === undefined || (Array.isArray(positions) && positions.length > 0 && positions.every(position => typeof position === "string" && POSITIONS.has(position)) && new Set(positions).size === positions.length);
  const valid = isRecord(attach) && destinationValid(value) && ownId(value.attach_id) && words(value.item_kind, 80) && positionsValid;
  const findable = !isRecord(attach) || attach.find === undefined || (attach.find === true && "id" in inputFields(action) && typeof value.material_field === "string"
    && !(isRecord(action.input_schema) && Array.isArray(action.input_schema.required) && action.input_schema.required.some(field => field !== "id" && field !== value.material_field)));
  const accepts = value.accepts, material = Array.isArray(accepts) && accepts.length === 1 && isRecord(accepts[0]) && Object.keys(accepts[0]).length === 1 ? accepts[0].kind : undefined;
  const problems = valid ? [] : [`Action ${key} attach declaration is invalid: requires stable id, item_kind, title, verb, and describe; positions must be cursor, selection, or end`];
  if (!findable) problems.push(`Action ${key} attach.find must be true, with a material_field, and an input_schema that requires at most id and that field`);
  if (accepts !== undefined && material !== "text" && material !== "object") problems.push(`Action ${key} attach.accepts must name one material: [{ kind: "text" }] or [{ kind: "object" }]`);
  if (material === "object") {
    const field = typeof value.material_field === "string" ? inputFields(action)[value.material_field] : undefined, parts = isRecord(field) && isRecord(field.properties) ? field.properties : {};
    if (!["kind", "id", "title"].every(part => part in parts)) problems.push(`Action ${key} attach accepting an object requires a material_field whose schema has kind, id and title`);
    if (value.find !== undefined) problems.push(`Action ${key} attach.find puts words into a found object; an attach accepting an object must not declare it`);
  }
  if (!writes(operation, action)) problems.push(`Action ${key} attach must be declared on a reversible command (not query or destructive)`);
  if (isRecord(attach) && typeof value.material_field === "string" && !(value.material_field in inputFields(action))) problems.push(`Action ${key} attach.material_field must be a top-level field of input_schema`);
  // A cursor or a selection is a position in the document the person was looking at: the write names that version, so a document
  // changed since is not written at the old position (the owner decides where it goes instead, e.g. Pages puts it at the end).
  if (positionsValid && Array.isArray(positions) && (positions.includes("cursor") || positions.includes("selection")) && !("expected_version" in inputFields(action))) {
    problems.push(`Action ${key} attach targeting cursor or selection must declare expected_version in input_schema`);
  }
  return problems;
}

const isText = (material: unknown) => isRecord(material) && material.kind === "text" && Object.keys(material).length === 1;

/** The places an offer's choices apply in. */
function choicePlaceProblems(key: string, action: Record<string, unknown>): string[] {
  const choices = [action.subject_offer_choices, action.fragment_offer_choices].flatMap(list => Array.isArray(list) ? list : []);
  return choices.some(choice => isRecord(choice) && !placesValid(choice.places)) ? [`Action ${key} offer places are invalid: must be unique values from main, side, assistant`] : [];
}

/** What one action says about being put things into, read by itself. */
export function contextDeclarationProblems(key: string, operation: unknown, action: Record<string, unknown>): string[] {
  return [...intakeProblems(key, operation, action), ...attachProblems(key, operation, action), ...choicePlaceProblems(key, action)];
}

/** The kinds a group of definitions reads objects of: each has a reader among them. Entries that are not shaped like actions read as none. */
export function readerKinds(definitions: unknown): ReadonlySet<string> {
  const kinds = new Set<string>();
  for (const definition of Array.isArray(definitions) ? definitions as unknown[] : []) {
    if (!isRecord(definition) || !isRecord(definition.action) || !isSubjectReader(definition.action) || !Array.isArray(definition.action.subject_kinds)) continue;
    for (const kind of definition.action.subject_kinds) if (typeof kind === "string") kinds.add(kind);
  }
  return kinds;
}

/**
 * A `drafts` intake's `get` and `keep`: actions of the same Manifest in the platform's shape, run in a partition like the take (batch 108).
 * Onboarding drafts in the personal space and, once the project is made, the platform moves each batch there (`placement.move` of the
 * intake's `item_kind`) before reading and keeping it.
 */
function draftPartProblems(key: string, intake: unknown, definitions: readonly unknown[]): string[] {
  const material = isRecord(intake) && Array.isArray(intake.accepts) && intake.accepts.length === 1 && isRecord(intake.accepts[0]) && intake.accepts[0].kind === "drafts" ? intake.accepts[0] : undefined;
  if (!material) return [];
  const problems: string[] = [];
  for (const part of ["get", "keep"] as const) {
    const ref = material[part], shape = DRAFT_PART_SHAPES[part];
    const target = reference(ref) ? definitions.find(definition => isRecord(definition) && definition.capability_id === ref.capability_id) as Record<string, unknown> | undefined : undefined;
    const body = target && isRecord(target.action) ? target.action : undefined;
    if (!body || target!.operation !== shape.operation || body.scope !== "project" || !same(body.input_schema, shape.input) || !same(body.output_schema, shape.output)) {
      problems.push(`Action ${key} draft ${part} must be a project-scoped ${shape.operation} matching the platform draft ${part} schemas`);
    }
  }
  return problems;
}

/** Declarations that refer to other declarations of the same Manifest: unique ids, a `prepare` that exists, kinds it owns. */
export function inspectContextDeclarations(manifest: Pick<PluginManifest, "actions"> & { readonly ui: Pick<PluginManifest["ui"], "views"> }): string[] {
  const problems: string[] = [];
  const definitions = Array.isArray(manifest.actions) ? manifest.actions : [];
  const kinds = readerKinds(manifest.actions);
  const seen = { intake: new Set<string>(), attach: new Set<string>() }, delivered = new Map<string, string[]>();
  for (const definition of definitions) {
    if (!isRecord(definition) || !isRecord(definition.action)) continue;
    const key = `${definition.capability_id}`, action: Record<string, unknown> = definition.action;
    for (const [name, id, declared] of [["intake", "intake_id", action.intake], ["attach", "attach_id", action.attach]] as const) {
      if (!isRecord(declared)) continue;
      const set = id === "intake_id" ? seen.intake : seen.attach, own = declared[id];
      if (typeof own === "string") {
        if (set.has(own)) problems.push(`Duplicate ${name} id: ${own}`);
        set.add(own);
      }
      for (const { at, capability_id } of prepareQueries(declared)) if (!definitions.some(target => isRecord(target) && target.capability_id === capability_id
        && target.operation === "query" && isRecord(target.action) && target.action.input_type === FRAGMENT_OFFERS_INPUT_TYPE)) {
        problems.push(`Action ${key} ${name}.${at} ${String(capability_id)} is not a fragment offers query declared by this plugin (defineFragmentOffersAction)`);
      }
    }
    // An offers query with no choices of its own shows nothing on the bar: it exists only as some entry's `prepare`.
    if (Array.isArray(action.fragment_offer_choices) && !action.fragment_offer_choices.length && !definitions.some(source => isRecord(source) && isRecord(source.action)
      && [source.action.intake, source.action.attach].some(declared => prepareQueries(declared).some(query => query.capability_id === definition.capability_id)))) {
      problems.push(`Action ${key} has no fragment offer choices and is not referenced as prepare by any intake or attach`);
    }
    problems.push(...draftPartProblems(key, action.intake, definitions));
    if (isRecord(action.intake) && Array.isArray(action.intake.accepts)) for (const material of action.intake.accepts) {
      if (isRecord(material) && typeof material.kind === "string" && ONE_PER_MANIFEST.has(material.kind)) delivered.set(material.kind, [...delivered.get(material.kind) ?? [], key]);
    }
    const attach = action.attach;
    if (isRecord(attach) && typeof attach.item_kind === "string" && !kinds.has(attach.item_kind)) {
      problems.push(`Action ${key} attach.item_kind ${attach.item_kind} is not owned by this plugin (missing subject reader)`);
    }
  }
  for (const view of Array.isArray(manifest.ui.views) ? manifest.ui.views : []) {
    if (!isRecord(view) || view.objects === undefined) continue;
    if (view.slot !== "side") problems.push(`View ${view.view_id} objects may only be declared on side views`);
    else if (!Array.isArray(view.objects) || view.objects.length === 0 || view.objects.length > 8 || view.objects.some(kind => !words(kind, 80)) || new Set(view.objects).size !== view.objects.length) {
      problems.push(`View ${view.view_id} objects is invalid: expected 1 to 8 unique object kinds`);
    } else for (const kind of view.objects) if (!kinds.has(kind)) problems.push(`View ${view.view_id} object kind ${kind} has no subject reader`);
  }
  // The platform hands a code folder, onboarding's documents or its drafts to one action of a plugin; a second would never be called.
  for (const [kind, keys] of delivered) if (keys.length > 1) problems.push(`Plugin declares ${keys.length} actions accepting platform-delivered ${kind} (${keys.join(", ")}); only one is allowed`);
  return problems;
}

// The checks a Manifest's action declarations get for the protocols the system reads a plugin's actions through: search
// sources, the workbench directory, composer sources, fragment offers, file sources and placement. `inspectActionDeclarations` is the one caller, and each returns its
// problems, never throws. The protocol definitions (types, schemas, `define…`, `bind…`, `is…`) stay in the contracts package; the
// checks moved here from the same files (W3-03), and they are not part of the SDK's public exports.

type SchemaFits = (actual: unknown, expected: Record<string, unknown>, input: boolean) => boolean;

export function searchSourceDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const problems: string[] = [];
  const entries = isSearchEntriesSource(action as { input_type?: string; output_type?: string });
  const mentions = [SEARCH_ENTRIES_INPUT_TYPE, SEARCH_ENTRIES_OUTPUT_TYPE]
    .some(type => action.input_type === type || action.output_type === type);
  if (!mentions && action.search_source === undefined) return problems;
  const kinds = (action.search_source as { kinds?: unknown } | undefined)?.kinds;
  const subjectKinds = Array.isArray(action.subject_kinds) ? action.subject_kinds as unknown[] : [];
  const kindsValid = Array.isArray(kinds) && kinds.length > 0 && kinds.every(entry => !!entry && typeof entry === "object"
    && typeof (entry as SearchSourceKind).kind === "string" && subjectKinds.includes((entry as SearchSourceKind).kind)
    && typeof (entry as SearchSourceKind).title === "string" && (entry as SearchSourceKind).title.trim().length > 0
    && typeof (entry as SearchSourceKind).surface === "string" && new RegExp(SEARCH_SURFACE_SCHEMA.pattern, "u").test((entry as SearchSourceKind).surface)
    && ((entry as SearchSourceKind).glyph === undefined || (PLUGIN_ICON_NAMES as readonly string[]).includes((entry as SearchSourceKind).glyph!))
    && ((entry as SearchSourceKind).watchable === undefined || (entry as SearchSourceKind).watchable === true))
    && new Set(kinds.map(entry => (entry as SearchSourceKind).kind)).size === kinds.length && kinds.length === subjectKinds.length;
  const schemas = entries ? [SEARCH_ENTRIES_INPUT_SCHEMA, SEARCH_ENTRIES_OUTPUT_SCHEMA] : null;
  // The index is built as the local person; a source closed to `user` could never be indexed.
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  if (!schemas || operation !== "query" || action.kind !== "query" || typeof action.scope !== "string" || !["home", "project"].includes(action.scope) || !kindsValid || !openToUser
    || !fits(action.input_schema, schemas[0] as Record<string, unknown>, true) || !fits(action.output_schema, schemas[1] as Record<string, unknown>, false)) {
    problems.push(`Action ${key} does not satisfy search source protocol v1: it needs canonical input and output, query kind, openness to the local user and an open location for the matching object kind (the icon must come from the platform icon set)`);
  }
  return problems;
}

/** A plugin's rows in the workbench directory (`defineDirectoryListAction`): the person's own read, with the platform's types and schemas. */
export function directoryListDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  if (action.input_type !== DIRECTORY_LIST_INPUT_TYPE && action.output_type !== DIRECTORY_LIST_OUTPUT_TYPE) return [];
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  return isDirectoryListSource(action as { input_type?: string; output_type?: string }) && operation === "query" && action.kind === "query" && action.effect === "read" && openToUser
    && typeof action.scope === "string" && ["home", "project"].includes(action.scope)
    && fits(action.input_schema, DIRECTORY_LIST_INPUT_SCHEMA as unknown as Record<string, unknown>, true) && fits(action.output_schema, DIRECTORY_LIST_OUTPUT_SCHEMA as Record<string, unknown>, false)
    ? [] : [`Action ${key} does not satisfy directory protocol v1: it needs the input and output given by the platform, and must be a read-only query open to the local user`];
}

const COMPOSER_LAYERS: readonly unknown[] = ["ai", "plain"];

const COMPOSER_SOURCE_FIELDS: readonly string[] = ["title", "title_text", "layers"];

const distinctList = (value: unknown, valid: (entry: unknown) => boolean): value is unknown[] =>
  Array.isArray(value) && value.length > 0 && value.every(valid) && new Set(value).size === value.length;

/**
 * A source in the unified input's `+` menu (S-composer-source-call). The pick schemas are compared whole: a provider that widened its
 * input under the same type name could be handed what the composer holds (the draft, the receiver, other attachments). Whether each
 * kind is one this provider reads back is a cross-reference (`action-cross-references.ts`).
 */
export function composerSourceDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, canonical: (value: unknown) => string): string[] {
  const declared = action.composer_source;
  const mentions = [COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_TYPE].some(type => action.input_type === type || action.output_type === type);
  if (!mentions && declared === undefined) return [];
  // The kinds it picks are the action's own `subject_kinds`: the declaration does not write them a second time.
  const picksKinds = Array.isArray(action.subject_kinds) && action.subject_kinds.length > 0;
  const shaped = isRecord(declared) && Object.keys(declared).every(field => COMPOSER_SOURCE_FIELDS.includes(field))
    && typeof declared.title === "string" && declared.title.trim().length > 0 && picksKinds
    && (declared.title_text === undefined || isRecord(declared.title_text) && typeof declared.title_text.key === "string" && Object.keys(declared.title_text).length === 1)
    && distinctList(declared.layers, layer => COMPOSER_LAYERS.includes(layer));
  // The composer lists sources as the person, and a source only reads.
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  if (!shaped || operation !== "query" || action.kind !== "query" || action.effect !== "read" || typeof action.scope !== "string" || !["home", "project"].includes(action.scope) || !openToUser
    || action.input_type !== COMPOSER_PICK_INPUT_TYPE || action.output_type !== COMPOSER_PICK_OUTPUT_TYPE
    // Exact, not read for meaning (S-composer-source-call ①): a source schema one character away from the platform's (a draft field,
    // a longer query, more items) would let a source receive or return more than the composer hands over, so it is refused.
    || canonical(action.input_schema) !== canonical(COMPOSER_PICK_INPUT_SCHEMA) || canonical(action.output_schema) !== canonical(COMPOSER_PICK_OUTPUT_SCHEMA)) {
    return [`Action ${key} does not satisfy composer source protocol v1: it needs the input and output given by the platform, a read-only query open to the local user, the action's own object kind, and a name and layer (ai, plain)`];
  }
  return [];
}

const INTENT_IDS: ReadonlySet<string> = new Set(FRAGMENT_INTENTS.map(intent => intent.id));

const APPLIES: ReadonlySet<string> = new Set(["result", "replace", "insert_after", "record"]);

/** Registration-time checks, in the style of the other declaration checks in `action-declarations.ts`. */
export function fragmentOfferDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const metadata = action as {
    readonly kind?: string; readonly scope?: string; readonly subject_kinds?: readonly string[];
    readonly input_type?: string; readonly output_type?: string; readonly input_schema?: unknown; readonly output_schema?: unknown;
    readonly fragment_offer_choices?: readonly FragmentOfferChoice[];
  };
  const problems: string[] = [];
  const declares = metadata.input_type === FRAGMENT_OFFERS_INPUT_TYPE || metadata.output_type === FRAGMENT_OFFERS_OUTPUT_TYPE || metadata.fragment_offer_choices !== undefined;
  if (!declares) return problems;
  // A platform provider (search, say) lives at home scope and serves every project; a plugin's offers are per project.
  if (operation !== "query" || metadata.kind !== "query" || (metadata.scope !== "project" && metadata.scope !== "home") || !metadata.subject_kinds?.length
    || metadata.input_type !== FRAGMENT_OFFERS_INPUT_TYPE || metadata.output_type !== FRAGMENT_OFFERS_OUTPUT_TYPE
    || !fits(metadata.input_schema, FRAGMENT_OFFERS_INPUT_SCHEMA as Record<string, unknown>, true) || !fits(metadata.output_schema, FRAGMENT_OFFERS_OUTPUT_SCHEMA as Record<string, unknown>, false)) {
    problems.push(`Action ${key} does not satisfy the input and output contract of fragment action protocol v1`);
  }
  const choices = metadata.fragment_offer_choices;
  const valid = (choice: FragmentOfferChoice) => typeof choice === "object" && choice !== null
    && typeof choice.offer_id === "string" && /^[a-z][a-z0-9_.-]{0,47}$/.test(choice.offer_id)
    && typeof choice.title === "string" && choice.title.trim().length > 0 && choice.title.length <= 40
    && typeof choice.hint === "string" && choice.hint.trim().length > 0 && choice.hint.length <= 160
    && INTENT_IDS.has(choice.intent) && APPLIES.has(choice.apply)
    && typeof choice.action === "object" && choice.action !== null && typeof choice.action.capability_id === "string" && choice.action.capability_id.length > 0
    && (choice.action as { provider_id?: unknown }).provider_id === undefined
    && (choice.granularities === undefined || (Array.isArray(choice.granularities) && choice.granularities.length > 0 && choice.granularities.every(item => (FRAGMENT_GRANULARITIES as readonly string[]).includes(item))))
    && (choice.roles === undefined || (Array.isArray(choice.roles) && choice.roles.length > 0 && choice.roles.every(item => (FRAGMENT_ROLES as readonly string[]).includes(item))))
    && (choice.belongs_to === undefined || (Array.isArray(choice.belongs_to) && choice.belongs_to.length > 0
      && choice.belongs_to.every(item => typeof item === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(item))));
  // No choices: the query only prepares a creation entry's input (its `prepare`), checked against the Manifest in context-declarations.ts.
  if (!Array.isArray(choices) || choices.some(choice => !valid(choice)) || new Set(choices.map(choice => choice.offer_id)).size !== choices.length) {
    problems.push(`Action ${key}: fragment offer choices must have a unique id, a name, an intent, a description and a target action version of this provider`);
  }
  return problems;
}

export function fileSourceDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const entries = isFileEntriesSource(action as { input_type?: string; output_type?: string });
  const content = isFileContentSource(action as { input_type?: string; output_type?: string });
  const mentions = [FILE_ENTRIES_INPUT_TYPE, FILE_ENTRIES_OUTPUT_TYPE, FILE_CONTENT_INPUT_TYPE, FILE_CONTENT_OUTPUT_TYPE]
    .some(type => action.input_type === type || action.output_type === type);
  if (!mentions && action.file_source === undefined) return [];
  const declared = action.file_source as { kinds?: unknown; role?: unknown } | undefined;
  const kinds = declared?.kinds;
  const subjectKinds = Array.isArray(action.subject_kinds) ? action.subject_kinds as unknown[] : [];
  const kindsValid = Array.isArray(kinds) && kinds.length > 0 && kinds.every(entry => !!entry && typeof entry === "object"
    && typeof (entry as FileSourceKind).kind === "string" && subjectKinds.includes((entry as FileSourceKind).kind)
    && typeof (entry as FileSourceKind).title === "string" && (entry as FileSourceKind).title.trim().length > 0
    && typeof (entry as FileSourceKind).surface === "string" && /^(?:[a-zA-Z0-9_-]{1,64}|system\.[a-z][a-z0-9-]{0,56})$/u.test((entry as FileSourceKind).surface))
    && new Set(kinds.map(entry => (entry as FileSourceKind).kind)).size === kinds.length && kinds.length === subjectKinds.length;
  const schemas = entries ? [FILE_ENTRIES_INPUT_SCHEMA, FILE_ENTRIES_OUTPUT_SCHEMA] : content ? [FILE_CONTENT_INPUT_SCHEMA, FILE_CONTENT_OUTPUT_SCHEMA] : null;
  const role = entries ? "entries" : content ? "content" : null;
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  if (!schemas || declared?.role !== role || operation !== "query" || action.kind !== "query" || typeof action.scope !== "string" || !["home", "project"].includes(action.scope)
    || !kindsValid || !openToUser || !fits(action.input_schema, schemas[0] as Record<string, unknown>, true) || !fits(action.output_schema, schemas[1] as Record<string, unknown>, false)) {
    return [`Action ${key} does not satisfy file source protocol v1: it needs canonical input and output, query kind, openness to the local user, a declaration matching the role and an open location for the matching file kind`];
  }
  return [];
}

export function placementDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: SchemaFits): string[] {
  const mover = isObjectMover(action as { input_type?: string; output_type?: string });
  const copier = isObjectCopier(action as { input_type?: string; output_type?: string });
  const mentions = [PLACEMENT_MOVE_INPUT_TYPE, PLACEMENT_MOVE_OUTPUT_TYPE, PLACEMENT_COPY_INPUT_TYPE, PLACEMENT_COPY_OUTPUT_TYPE]
    .some(type => action.input_type === type || action.output_type === type);
  if (!mentions) return [];
  const schema = mover ? PLACEMENT_MOVE_INPUT_SCHEMA : copier ? PLACEMENT_COPY_INPUT_SCHEMA : null;
  const audiences = Array.isArray(action.audiences) ? action.audiences as unknown[] : [];
  const kinds = Array.isArray(action.subject_kinds) ? action.subject_kinds as unknown[] : [];
  // Placed objects live in partitions only (the personal space is the "personal" partition), so both carry parts are project-scoped.
  const scoped = action.scope === "project";
  if (!schema || operation !== "command" || action.kind !== "operation" || !scoped || kinds.length === 0
    || audiences.length !== 1 || audiences[0] !== "user"
    || !fits(action.input_schema, schema as Record<string, unknown>, true) || !fits(action.output_schema, PLACEMENT_RESULT_SCHEMA as Record<string, unknown>, false)) {
    return [`Action ${key} does not satisfy placement protocol v1: it needs canonical input and output, project scope, operations open only to the local user, and an object kind`];
  }
  return [];
}

// ---- the relations placement keeps for the person (PG-032) -------------------------------------------------------------------

const RELATION_NAME = /^[a-z][a-z0-9_]{1,30}$/;

/** What each part of a relation does to the world: reading parts are queries, the others commands. */
const RELATION_OPERATION: Record<PlacementRelationRole, "query" | "command"> = { list: "query", candidates: "query", bind: "command", release: "command", create: "command" };

const hasText = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0 && value.length <= 120;

export function placementRelationProblems(key: string, action: Record<string, unknown>, operation: unknown): string[] {
  const declared = action.placement_relation;
  if (declared === undefined) return [];
  const role = isRecord(declared) ? declared.role : undefined;
  const known = (PLACEMENT_RELATION_ROLES as readonly unknown[]).includes(role);
  const target = isRecord(declared) ? declared.target : undefined;
  const nounText = isRecord(target) ? target.noun_text : undefined;
  const targetOk = role === "list" ? isRecord(target) && hasText(target.kind) && hasText(target.noun)
    && (nounText === undefined || (isRecord(nounText) && typeof nounText.key === "string" && nounText.key.length > 0 && nounText.key.length <= 200))
    && (target.open_view === undefined || (typeof target.open_view === "string" && /^[a-z][a-z0-9-]{0,63}$/u.test(target.open_view))) : target === undefined;
  const audiences = Array.isArray(action.audiences) ? action.audiences as unknown[] : [];
  if (!isRecord(declared) || typeof declared.relation !== "string" || !RELATION_NAME.test(declared.relation) || !known || !targetOk
    || operation !== RELATION_OPERATION[role as PlacementRelationRole] || action.scope !== "project" || !audiences.includes("user")) {
    return [`Action ${key}: invalid placement relation declaration: it needs a lowercase relation name, a role (${PLACEMENT_RELATION_ROLES.join(", ")}), project scope, openness to the local user, and a query/command matching the role; only the list role takes target (the other side's object kind and display noun)`];
  }
  return [];
}

/** Across one Manifest: a relation's part is played by one action, and every relation has its `list` part, which names what the other end is. */
export function placementRelationListProblems(definitions: readonly unknown[]): string[] {
  const parts = new Map<string, Set<string>>();
  const problems: string[] = [];
  for (const definition of definitions) {
    const action = isRecord(definition) && isRecord(definition.action) ? definition.action : undefined;
    const declared = action?.placement_relation;
    if (!isRecord(declared) || typeof declared.relation !== "string" || !RELATION_NAME.test(declared.relation) || !(PLACEMENT_RELATION_ROLES as readonly unknown[]).includes(declared.role)) continue;
    const roles = parts.get(String(declared.relation)) ?? new Set<string>();
    if (roles.has(String(declared.role))) problems.push(`Role ${String(declared.role)} of placement relation ${String(declared.relation)} is declared by two actions`);
    roles.add(String(declared.role));
    parts.set(String(declared.relation), roles);
  }
  for (const [relation, roles] of parts) if (!roles.has("list")) problems.push(`Placement relation ${relation} has no list role, which states what kind of object the other side is`);
  return problems;
}
