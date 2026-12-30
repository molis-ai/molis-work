import { PRESENTATION_ATTENTION_STATES, PRESENTATION_BLOCK_GIVES, PRESENTATION_BLOCK_INPUT_SCHEMA, PRESENTATION_BLOCK_LOOKS, PRESENTATION_BLOCK_OUTPUT_SCHEMAS,
  PRESENTATION_BLOCK_OUTPUT_TYPES, PRESENTATION_FIELD_ROLES, PRESENTATION_FORM_KINDS, PRESENTATION_OVERVIEW_INPUT_SCHEMA,
  PRESENTATION_OVERVIEW_OUTPUT_SCHEMA, PRESENTATION_OVERVIEW_OUTPUT_TYPE, PRESENTATION_VALUES_INPUT_SCHEMA, PRESENTATION_VALUES_INPUT_TYPE,
  PRESENTATION_VALUES_OUTPUT_SCHEMA, PRESENTATION_VALUES_OUTPUT_TYPE, SURFACE_SLOT_KINDS, type PresentationBlockGives } from "@molis-ai/molis-work-contracts/platform/presentation";
import { STATE_RING_FAMILIES, type TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { WORK_ITEM_PARTS, isItemPartAction, parseItemPartReference, type WorkItemDate, type WorkItemPart } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "./json-value.js";
import { textRefProblems, tryOwnedTextRef } from "./ui/text-lookup.js";
import { draftTextOwner, type TextOwner } from "./ui/text-lookup.js";

// The one check of a Manifest's `presentation` (specs/shared-sources-and-surfaces §5, §7): `parsePluginManifest` runs it at install for
// every plugin alike, and an author runs the same function on its own Manifest (SSC-06, IUI-01, IUI-22). Each problem names the part by
// its path, so a refused install says which item is wrong. A word a person reads (`label`, `note`) is checked by `wordProblems`.

/** What the directory says of one action reference: it is there, it is not, or this check cannot tell (another provider's action). */
export type PresentationCatalogAnswer = "present" | "absent" | "unknown";
export type PresentationCatalog = (capabilityId: string) => PresentationCatalogAnswer;

/**
 * A catalog over a list of action definitions. `parsePluginManifest` passes this Manifest's own: a reference to one of its own actions has to
 * match one it declares, and one to another provider is 「不知道」 and passes; the install-time check against the whole directory is
 * the composition service's (batch 15 S-1). `complete` says the list is the whole directory, so whatever is not in it is absent.
 */
export function presentationCatalog(actions: unknown, complete = false): PresentationCatalog {
  const known = new Set<string>();
  for (const action of Array.isArray(actions) ? actions : []) {
    if (isRecord(action) && typeof action.capability_id === "string") known.add(action.capability_id);
  }
  return capabilityId => known.has(capabilityId) ? "present" : complete ? "absent" : "unknown";
}

const FIELD_KEY = /^[a-z][a-z0-9_]*$/u;
const ACTION_REF = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u;
const ROLES: ReadonlySet<string> = new Set(PRESENTATION_FIELD_ROLES);
const RING_STATES: ReadonlySet<string> = new Set(STATE_RING_FAMILIES.flatMap(family => [...family.states]));
const ATTENTION: ReadonlySet<string> = new Set(PRESENTATION_ATTENTION_STATES);
const SLOTS: ReadonlySet<string> = new Set(SURFACE_SLOT_KINDS);

const member = (set: ReadonlySet<string>, value: unknown): value is string => typeof value === "string" && set.has(value);
const metadataOf = (action: Record<string, unknown>) => isRecord(action.action) ? action.action : {};
const isFieldKey = (value: unknown): value is string => typeof value === "string" && FIELD_KEY.test(value);

function extraKeys(value: Record<string, unknown>, allowed: readonly string[], at: string): string[] {
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  return extra.length > 0 ? [`${at} does not accept these fields: ${extra.join(", ")}`] : [];
}

/** A word a person reads, written in a declaration, has to be a text reference; `wordProblems` checks what it says. */
function textProblems(value: unknown, at: string): string[] {
  return isRecord(value) ? [] : [`${at} must be a text reference`];
}

interface ObjectContext {
  readonly kinds: ReadonlySet<string>;
  readonly valued: ReadonlySet<string>;
  readonly seen: Set<string>;
  readonly catalog: PresentationCatalog;
  readonly actions: readonly Record<string, unknown>[];
}

/**
 * The problems of a Manifest's `presentation`, empty when it has none or it is right. `catalog` answers for each action an object names;
 * left out, it is this Manifest's own actions. The overview action and the `start` it offers are always this Manifest's own (SSC-18).
 */
export function validatePresentationDeclaration(manifest: { readonly presentation?: unknown; readonly actions?: unknown; readonly plugin_uuid?: unknown; readonly ui?: unknown },
  catalog: PresentationCatalog = presentationCatalog(manifest.actions)): string[] {
  // The declaration's own words are checked against the prefix its Manifest declares, whether or not its plugin has been taken in yet.
  return presentationProblems(manifest, catalog, draftTextOwner(manifest));
}

function presentationProblems(manifest: { readonly presentation?: unknown; readonly actions?: unknown; readonly plugin_uuid?: unknown; readonly ui?: unknown },
  catalog: PresentationCatalog, owner: TextOwner | null): string[] {
  const declaration = manifest.presentation;
  if (declaration === undefined) return [];
  if (!isRecord(declaration)) return ["presentation must be an object"];
  const actions = Array.isArray(manifest.actions) ? manifest.actions.filter(isRecord) : [];
  const problems = [...extraKeys(declaration, ["objects", "overview", "blocks"], "presentation"), ...valuesActionProblems(actions)];
  if (!Array.isArray(declaration.objects)) {
    problems.push(`presentation.objects must be an array`);
  } else {
    const context: ObjectContext = { kinds: declaredKinds(actions), valued: valuedKinds(actions), seen: new Set(), catalog, actions };
    declaration.objects.forEach((object, index) => problems.push(...objectProblems(object, `presentation.objects[${index}]`, context)));
  }
  if (declaration.overview !== undefined) problems.push(...overviewProblems(declaration.overview, actions, manifest.ui));
  if (declaration.blocks !== undefined) problems.push(...blocksProblems(declaration.blocks, actions, declaredKinds(actions)));
  return [...problems, ...wordProblems(declaration, owner)];
}

/**
 * The words a declaration writes (`label`, `note`), with the text tools of `/ui` (a-section §2.3, §2.4): never a `literal`, so no word of
 * the interface is written past translation, and a key under this plugin's own prefix or `common.`, so a plugin cannot show its words as
 * another owner's. One that is not a text reference at all is reported where it is written. That prefix is checked against the Manifest's
 * `plugin_id`: a declaration that writes words without one is refused saying so, never passed silently.
 */
function wordProblems(declaration: Record<string, unknown>, owner: TextOwner | null): string[] {
  const words: Array<readonly [string, Record<string, unknown>]> = [];
  (Array.isArray(declaration.objects) ? declaration.objects : []).forEach((object, index) => {
    (isRecord(object) && Array.isArray(object.fields) ? object.fields : []).forEach((field, at) => {
      if (isRecord(field) && isRecord(field.label)) words.push([`presentation.objects[${index}].fields[${at}].label`, field.label]);
    });
    const map = isRecord(object) && isRecord(object.status) && isRecord(object.status.map) ? object.status.map : {};
    for (const [state, mapping] of Object.entries(map)) {
      if (isRecord(mapping) && isRecord(mapping.label)) words.push([`presentation.objects[${index}].status.map.${state}.label`, mapping.label]);
    }
    (isRecord(object) && Array.isArray(object.actions) ? object.actions : []).forEach((action, at) => {
      if (isRecord(action) && isRecord(action.unavailable) && isRecord(action.unavailable.reason)) {
        words.push([`presentation.objects[${index}].actions[${at}].unavailable.reason`, action.unavailable.reason]);
      }
    });
  });
  if (isRecord(declaration.overview) && isRecord(declaration.overview.note)) words.push(["presentation.overview.note", declaration.overview.note]);
  (Array.isArray(declaration.blocks) ? declaration.blocks : []).forEach((block, index) => {
    if (isRecord(block) && isRecord(block.title)) words.push([`presentation.blocks[${index}].title`, block.title]);
  });
  return words.flatMap(([at, ref]) => {
    const problems = textRefProblems(ref, { literal: false });
    if (problems.length > 0) return problems.map(problem => `${at}: ${problem}`);
    if (owner === null) return [`${at}: plugin_uuid is missing, so the text prefix cannot be checked`];
    return tryOwnedTextRef(ref as TextRef, owner) === null ? [`The key of ${at} must use this plugin's own text prefix or the platform's shared common.`] : [];
  });
}

const BLOCK_TYPES: ReadonlySet<unknown> = new Set(Object.values(PRESENTATION_BLOCK_OUTPUT_TYPES));
const isValuesAction = (metadata: Record<string, unknown>) => metadata.input_type === PRESENTATION_VALUES_INPUT_TYPE && metadata.output_type === PRESENTATION_VALUES_OUTPUT_TYPE;

/** The object kinds this plugin already declares, by a search source or an action's subjects. A values or block action does not count: it would let a declaration bring its own type. */
function declaredKinds(actions: readonly Record<string, unknown>[]): ReadonlySet<string> {
  const kinds = new Set<string>();
  for (const metadata of actions.map(metadataOf).filter(metadata => !isValuesAction(metadata) && !BLOCK_TYPES.has(metadata.output_type))) {
    for (const kind of Array.isArray(metadata.subject_kinds) ? metadata.subject_kinds : []) if (typeof kind === "string") kinds.add(kind);
    const source = isRecord(metadata.search_source) && Array.isArray(metadata.search_source.kinds) ? metadata.search_source.kinds : [];
    for (const entry of source) if (isRecord(entry) && typeof entry.kind === "string") kinds.add(entry.kind);
  }
  return kinds;
}

/** The kinds this plugin's values actions answer for: the owner gives the values each time it is asked, so a declared object needs one. */
function valuedKinds(actions: readonly Record<string, unknown>[]): ReadonlySet<string> {
  const subjects = actions.map(metadataOf).filter(isValuesAction).flatMap(metadata => Array.isArray(metadata.subject_kinds) ? metadata.subject_kinds : []);
  return new Set(subjects.filter((kind): kind is string => typeof kind === "string"));
}

/** The caller supplies the protocol inputs. A reader may describe extra fields, but cannot require more inputs or omit a promised output. */
function readerSchemaFits(schema: unknown, protocol: { properties: Readonly<Record<string, { type?: unknown }>>; required?: readonly string[] },
  direction: "input" | "output"): boolean {
  if (!isRecord(schema) || schema.type !== "object") return false;
  const keys = protocol.required ?? [];
  const required = schema.required ?? [];
  if (!Array.isArray(required)) return false;
  if (direction === "input" && required.some(key => !keys.includes(key))) return false;
  const properties = schema.properties;
  return keys.every(key => {
    const field = isRecord(properties) ? properties[key] : undefined;
    if (!isRecord(field) || (direction === "output" && !required.includes(key))) return false;
    const type = protocol.properties[key].type;
    // A directory or installed manifest holds its own copy of the nullable cursor schema.
    if (Array.isArray(type)) {
      const declared = field.type;
      return Array.isArray(declared) && type.every(member => declared.includes(member))
        && (direction === "input" || declared.every(member => type.includes(member)));
    }
    return field.type === type || (Array.isArray(field.type) && field.type.includes(type) && (direction === "input" || field.type.length === 1));
  });
}

/** Values reads take subjects and fields and promise an items array. */
export function isPresentationValuesReader(action: unknown): boolean {
  if (!isRecord(action)) return false;
  const metadata = metadataOf(action);
  return isAutomaticPresentationRead(action, metadata) && isValuesAction(metadata)
    && readerSchemaFits(metadata.input_schema, PRESENTATION_VALUES_INPUT_SCHEMA, "input")
    && readerSchemaFits(metadata.output_schema, PRESENTATION_VALUES_OUTPUT_SCHEMA, "output");
}

function isAutomaticPresentationRead(action: Record<string, unknown>, metadata: Record<string, unknown>): boolean {
  return action.operation === "query" && metadata.kind === "query" && metadata.effect === "read" && metadata.external === undefined
    && Array.isArray(metadata.permissions) && !metadata.permissions.includes("model:invoke")
    && isRecord(metadata.execution) && metadata.execution.cost === "none";
}

/** The same overview protocol check at declaration time and before composition reads a directory action. */
export function isPresentationOverviewReader(action: unknown): boolean {
  if (!isRecord(action)) return false;
  const metadata = metadataOf(action);
  return isAutomaticPresentationRead(action, metadata) && metadata.output_type === PRESENTATION_OVERVIEW_OUTPUT_TYPE
    && readerSchemaFits(metadata.input_schema, PRESENTATION_OVERVIEW_INPUT_SCHEMA, "input")
    && readerSchemaFits(metadata.output_schema, PRESENTATION_OVERVIEW_OUTPUT_SCHEMA, "output");
}

/** The same block protocol check at declaration time and before the composition service reads a directory action. */
export function isPresentationBlockReader(action: unknown, gives: PresentationBlockGives, of?: string): boolean {
  if (!isRecord(action)) return false;
  const metadata = metadataOf(action), kinds = Array.isArray(metadata.subject_kinds) ? metadata.subject_kinds : [];
  const given = of === undefined ? [] : ["subject"], input = metadata.input_schema;
  // Pages of a project ask for it, for the person looking: one that answers neither would be installed and never seen.
  return isAutomaticPresentationRead(action, metadata) && metadata.output_type === PRESENTATION_BLOCK_OUTPUT_TYPES[gives]
    && metadata.scope === "project" && Array.isArray(metadata.audiences) && metadata.audiences.includes("user")
    && (of === undefined ? kinds.length === 0 : kinds.length === 1 && kinds[0] === of)
    // A block about an object says so in its schema: whoever calls it without one is told what is missing, not that something was not found.
    && isRecord(input) && given.every(key => Array.isArray(input.required) && input.required.includes(key))
    && readerSchemaFits(input, { ...PRESENTATION_BLOCK_INPUT_SCHEMA, required: given }, "input")
    && readerSchemaFits(metadata.output_schema, PRESENTATION_BLOCK_OUTPUT_SCHEMAS[gives], "output");
}

function valuesActionProblems(actions: readonly Record<string, unknown>[]): string[] {
  return actions.filter(action => isValuesAction(metadataOf(action)) && !isPresentationValuesReader(action))
    .map(action => `Values action ${String(action.capability_id)} must follow the read contract of definePresentationValuesAction: take subjects and fields, return items, and not call a model, send anything out or charge`);
}

function objectProblems(object: unknown, at: string, context: ObjectContext): string[] {
  if (!isRecord(object)) return [`${at} must be an object`];
  const problems = extraKeys(object, ["kind", "fields", "status", "forms", "actions", "text", "item"], at);
  const kind = object.kind;
  if (!member(context.kinds, kind)) problems.push(`${at}.kind must be an object kind already declared by this plugin's search sources or actions`);
  else if (context.seen.has(kind)) problems.push(`${at}.kind ${kind} is declared twice`);
  else if (!context.valued.has(kind)) problems.push(`${at}.kind ${kind} has no values action: declare a read action that lists this kind of object with definePresentationValuesAction`);
  if (typeof kind === "string") context.seen.add(kind);
  const fields = declaredFields(object.fields, `${at}.fields`, problems);
  const states = statusStates(object.status, `${at}.status`, fields, problems);
  if (!isRecord(object.forms)) problems.push(`${at}.forms must be an object`);
  else problems.push(...formProblems(object.forms, `${at}.forms`, fields));
  problems.push(...objectActionProblems(object.actions, `${at}.actions`, { fields, states, catalog: context.catalog }));
  if (object.text !== undefined) {
    if (!isRecord(object.text)) problems.push(`${at}.text must be an object`);
    else problems.push(...extraKeys(object.text, ["lines"], `${at}.text`), ...keyListProblems(object.text.lines, `${at}.text.lines`, fields));
  }
  if (object.item !== undefined) problems.push(...itemSourceProblems(object.item, `${at}.item`, typeof kind === "string" ? kind : "", context.actions));
  return problems;
}

/**
 * An item source (specs/work-mainline/contract-design.md §4): each part names one of this Manifest's own actions, for this kind, with
 * exactly the shape `platform/work-items` gives it, so the mainline service can call any source alike and none offers another's kind.
 */
function itemSourceProblems(value: unknown, at: string, kind: string, actions: readonly Record<string, unknown>[]): string[] {
  if (!isRecord(value)) return [`${at} must be an object`];
  const problems = extraKeys(value, [...Object.keys(WORK_ITEM_PARTS), "date"], at), date = value.date === "optional" || value.date === "required" ? value.date : undefined;
  if (value.date !== undefined && (!date || value.create === undefined)) problems.push(`${at}.date must be optional or required, and be written together with create`);
  for (const part of Object.keys(WORK_ITEM_PARTS) as WorkItemPart[]) {
    if (value[part] === undefined) continue;
    const ref = parseItemPartReference(value[part]), path = `${at}.${part}`;
    const action = ref && actions.find(candidate => candidate.capability_id === ref.capability_id);
    if (!ref) problems.push(`${path} must be a valid capability_id`);
    else if (!action) problems.push(`${path} must be an action this plugin declares`);
    else if (!isItemPart(action, part, kind, date)) problems.push(`${path} must be defined with the platform/work-items definers (${part}) and have ${kind} as its object kind`);
  }
  return problems;
}

/** The part's operation and schemas, exactly as the platform gives them, for this kind (the same check the mainline service runs). */
export function isItemPart(action: unknown, part: WorkItemPart, kind: string, date?: WorkItemDate): boolean {
  return isRecord(action) && isItemPartAction({ operation: action.operation, action: metadataOf(action) as never }, part, kind, date);
}

/** The declared fields by key, with their role. A field whose key is wrong is reported and left out, so it is not reported again where it is used. */
function declaredFields(value: unknown, at: string, problems: string[]): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(`${at} needs at least one field`);
    return fields;
  }
  value.forEach((field, index) => {
    const path = `${at}[${index}]`;
    if (!isRecord(field)) { problems.push(`${path} must be an object`); return; }
    problems.push(...extraKeys(field, ["key", "role", "label"], path));
    if (!member(ROLES, field.role)) problems.push(`${path}.role is not a platform field role`);
    if (field.label !== undefined) problems.push(...textProblems(field.label, `${path}.label`));
    if (!isFieldKey(field.key)) problems.push(`${path}.key must start with a lowercase letter and use only a-z, 0-9 and _`);
    else if (fields.has(field.key)) problems.push(`${path}.key ${field.key} is repeated`);
    else fields.set(field.key, String(field.role));
  });
  return fields;
}

/** The plugin's own states the status map names; `when.status` may name only these. The status field is one whose role is `status`. */
function statusStates(value: unknown, at: string, fields: ReadonlyMap<string, string>, problems: string[]): ReadonlySet<string> {
  if (value === undefined) return new Set();
  if (!isRecord(value)) { problems.push(`${at} must be an object`); return new Set(); }
  problems.push(...extraKeys(value, ["field", "map"], at));
  if (typeof value.field !== "string" || fields.get(value.field) !== "status") problems.push(`${at}.field must be a field of this object whose role is status`);
  const entries = isRecord(value.map) ? Object.entries(value.map) : [];
  if (entries.length === 0) problems.push(`${at}.map needs at least one state`);
  for (const [state, mapping] of entries) {
    const path = `${at}.map.${state}`;
    if (state.length === 0) problems.push(`State names in ${at}.map cannot be empty`);
    if (!isRecord(mapping)) { problems.push(`${path} must be an object`); continue; }
    problems.push(...extraKeys(mapping, ["ring", "attention", "label"], path));
    if (!member(RING_STATES, mapping.ring)) problems.push(`${path}.ring is not a state ring state`);
    if (mapping.attention !== undefined && !member(ATTENTION, mapping.attention)) problems.push(`${path}.attention is not a platform attention mark`);
    if (mapping.label !== undefined) problems.push(...textProblems(mapping.label, `${path}.label`));
  }
  return new Set(entries.map(([state]) => state));
}

function formProblems(forms: Record<string, unknown>, at: string, fields: ReadonlyMap<string, string>): string[] {
  const problems = extraKeys(forms, PRESENTATION_FORM_KINDS, at);
  for (const kind of PRESENTATION_FORM_KINDS) {
    const form = forms[kind];
    if (form === undefined) continue;
    if (!isRecord(form)) problems.push(`${at}.${kind} must be an object`);
    else problems.push(...extraKeys(form, ["fields"], `${at}.${kind}`), ...keyListProblems(form.fields, `${at}.${kind}.fields`, fields));
  }
  return problems;
}

/** A list of this object's field keys, each declared and listed once. */
function keyListProblems(value: unknown, at: string, fields: ReadonlyMap<string, string>): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`${at} must list at least one field key`];
  const undeclared = value.filter(key => typeof key !== "string" || !fields.has(key)).map(String);
  return [...(undeclared.length > 0 ? [`${at} lists undeclared fields: ${undeclared.join(", ")}`] : []), ...(new Set(value).size < value.length ? [`${at} has repeated fields`] : [])];
}

interface ActionContext { readonly fields: ReadonlyMap<string, string>; readonly states: ReadonlySet<string>; readonly catalog: PresentationCatalog }

function objectActionProblems(value: unknown, at: string, context: ActionContext): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [`${at} must be an array`];
  const refs = new Set<unknown>();
  return value.flatMap((action, index) => {
    const path = `${at}[${index}]`;
    if (!isRecord(action)) return [`${path} must be an object`];
    const problems = [...extraKeys(action, ["ref", "primary", "when", "input_from", "unavailable"], path), ...refProblems(action.ref, `${path}.ref`, context.catalog)];
    if (refs.has(action.ref)) problems.push(`${path}.ref is repeated`);
    refs.add(action.ref);
    if (action.primary !== undefined && typeof action.primary !== "boolean") problems.push(`${path}.primary must be true or false`);
    return [...problems, ...whenProblems(action.when, `${path}.when`, context.states), ...inputFromProblems(action.input_from, `${path}.input_from`, context.fields),
      ...unavailableProblems(action, value, `${path}.unavailable`, context.states)];
  });
}

function refProblems(value: unknown, at: string, catalog: PresentationCatalog): string[] {
  if (typeof value !== "string" || !ACTION_REF.test(value)) return [`${at} must be a valid capability_id`];
  return catalog(value) === "absent" ? [`${at} ${String(value)} is not in the action directory`] : [];
}

function whenProblems(value: unknown, at: string, states: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return [`${at} must be an object`];
  const problems = extraKeys(value, ["status", "slots"], at);
  const listed = (list: unknown, allowed: ReadonlySet<string>) => Array.isArray(list) && list.length > 0 && list.every(entry => member(allowed, entry));
  if (value.status !== undefined && !listed(value.status, states)) problems.push(`${at}.status can only list states in this object's status.map`);
  if (value.slots !== undefined && !listed(value.slots, SLOTS)) problems.push(`${at}.slots can only list platform slots`);
  return problems;
}

function unavailableProblems(action: Record<string, unknown>, actions: readonly unknown[], at: string, states: ReadonlySet<string>): string[] {
  const notice = action.unavailable;
  if (notice === undefined) return [];
  if (!isRecord(notice)) return [`${at} must be an object`];
  const problems = [...extraKeys(notice, ["when", "reason", "next"], at), ...textProblems(notice.reason, `${at}.reason`)];
  const when = notice.when;
  if (!isRecord(when)) problems.push(`${at}.when must be an object`);
  else {
    problems.push(...extraKeys(when, ["status", "codes"], `${at}.when`));
    if (when.status === undefined && when.codes === undefined) problems.push(`${at}.when must list states or unavailable reason codes`);
    if (when.status !== undefined && (!Array.isArray(when.status) || !when.status.length || !when.status.every(status => member(states, status)))) {
      problems.push(`${at}.when.status can only list states in this object's status.map`);
    }
    if (when.codes !== undefined && (!Array.isArray(when.codes) || !when.codes.length || !when.codes.every(code => typeof code === "string" && code.trim().length > 0))) {
      problems.push(`${at}.when.codes must list non-empty unavailable reason codes`);
    }
  }
  if (notice.next !== undefined && (typeof notice.next !== "string" || notice.next === action.ref
    || !actions.some(candidate => isRecord(candidate) && candidate.ref === notice.next))) problems.push(`${at}.next must refer to another action declared by this object`);
  return problems;
}

/** Input key → field key. The input keys are the target action's: its input schema checks them when the person acts. */
function inputFromProblems(value: unknown, at: string, fields: ReadonlyMap<string, string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || Object.keys(value).length === 0) return [`${at} must be an object of "input key → field key"`];
  return Object.entries(value).flatMap(([input, field]) => input.length > 0 && typeof field === "string" && fields.has(field) ? [] : [`${at}.${input} must point to a field declared by this object`]);
}

const ownAction = (actions: readonly Record<string, unknown>[], capabilityId: unknown) =>
  actions.find(action => typeof capabilityId === "string" && action.capability_id === capabilityId);

/** The overview names a free read declared by this Manifest (SSC-18). */
function overviewProblems(value: unknown, actions: readonly Record<string, unknown>[], ui: unknown): string[] {
  const at = "presentation.overview";
  if (!isRecord(value)) return [`${at} must be an object`];
  const problems = [...extraKeys(value, ["capability_id", "note", "start"], at)];
  const action = ownAction(actions, value.capability_id);
  if (!action) problems.push(`${at} must point to one of this Manifest's own actions (capability_id must match)`);
  else if (!isPresentationOverviewReader(action)) {
    problems.push(`Action ${String(value.capability_id)} that ${at} points to must follow the read contract of definePresentationOverviewAction: accept empty input, return summary, items, next_cursor and start, and not call a model, send anything out or charge`);
  }
  if (value.note !== undefined) problems.push(...textProblems(value.note, `${at}.note`));
  return [...problems, ...startProblems(value.start, `${at}.start`, actions, ui)];
}

/**
 * Where the person may start from: each one of this Manifest's own actions with an `intake.start`, listed once (SSC-18, install
 * half; contract-design §2.4). A form to open is the intake's `start.open`, checked here against this Manifest's stage views.
 */
function startProblems(value: unknown, at: string, actions: readonly Record<string, unknown>[], ui: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0) return [`${at} must list at least one entry`];
  const seen = new Set<string>();
  return value.flatMap((entry, index) => {
    const path = `${at}[${index}]`;
    if (!isRecord(entry) || extraKeys(entry, ["capability_id"], path).length > 0 || !ownAction(actions, entry.capability_id)) {
      return [`${path} must be one of this Manifest's own actions (capability_id must match)`];
    }
    const key = String(entry.capability_id);
    if (seen.has(key)) return [`${path} is repeated`];
    seen.add(key);
    const target = actions.find(action => action.capability_id === entry.capability_id);
    const body = target && isRecord(target.action) ? target.action : undefined;
    const start = body && isRecord(body.intake) && isRecord(body.intake.start) ? body.intake.start : undefined;
    if (!start) return [`The action ${path} points to must have a start for the create entry (intake.start)`];
    return start.open === undefined ? [] : startFormProblems(start.open, `${path}: intake.start.open`, ui);
  });
}

function startFormProblems(value: unknown, at: string, ui: unknown): string[] {
  const named = (id: unknown) => typeof id === "string" && id.trim().length > 0;
  if (!isRecord(value) || extraKeys(value, ["view_id", "panel"], at).length
    || !named(value.view_id) || !named(value.panel)) {
    return [`${at} only accepts non-empty view_id and panel`];
  }
  const views = isRecord(ui) && Array.isArray(ui.views) ? ui.views : [];
  return views.some(view => isRecord(view) && view.slot === "stage" && view.view_id === value.view_id) ? [] : [`${at}.view_id must point to a stage view of this Manifest`];
}

const BLOCK_ID = /^[a-z][a-z0-9-]*$/u;
const GIVES: ReadonlySet<string> = new Set(PRESENTATION_BLOCK_GIVES);
const isGives = (value: unknown): value is PresentationBlockGives => member(GIVES, value);

/** Each block names a free read of this Manifest that gives exactly what the block says, and an object kind the plugin already has. */
function blocksProblems(value: unknown, actions: readonly Record<string, unknown>[], kinds: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) return ["presentation.blocks must be an array"];
  const seen = new Set<unknown>();
  return value.flatMap((block, index) => {
    const at = `presentation.blocks[${index}]`;
    if (!isRecord(block)) return [`${at} must be an object`];
    const problems = [...extraKeys(block, ["id", "title", "gives", "capability_id", "of", "look"], at), ...textProblems(block.title, `${at}.title`)];
    if (typeof block.id !== "string" || !BLOCK_ID.test(block.id)) problems.push(`${at}.id must start with a lowercase letter and use only a-z, 0-9 and -`);
    else if (seen.has(block.id)) problems.push(`${at}.id ${block.id} is repeated`);
    seen.add(block.id);
    const of = block.of;
    if (of !== undefined && !member(kinds, of)) problems.push(`${at}.of must be an object kind already declared by this plugin's search sources or actions`);
    if (!isGives(block.gives)) return [...problems, `${at}.gives must be one of ${PRESENTATION_BLOCK_GIVES.join(", ")}`];
    const looks: readonly string[] = PRESENTATION_BLOCK_LOOKS[block.gives];
    if (block.look !== undefined && (typeof block.look !== "string" || !looks.includes(block.look))) problems.push(`${at}.look must be one of ${looks.join(", ")} for ${block.gives}`);
    const action = ownAction(actions, block.capability_id);
    if (!action) problems.push(`${at} must point to one of this Manifest's own actions (capability_id must match)`);
    else if (!isPresentationBlockReader(action, block.gives, typeof of === "string" ? of : undefined)) {
      problems.push(`Action ${String(block.capability_id)} that ${at} points to must follow the read contract of definePresentationBlockAction for ${block.gives}${of === undefined ? "" : ` about ${String(of)}`}: take ${of === undefined ? "nothing it requires" : "a required subject"} and an optional choice, and not call a model, send anything out or charge`);
    }
    return problems;
  });
}
