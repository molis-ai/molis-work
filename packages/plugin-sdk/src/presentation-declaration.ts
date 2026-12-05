import { PRESENTATION_ATTENTION_STATES, PRESENTATION_FIELD_ROLES, PRESENTATION_FORM_KINDS, PRESENTATION_LIMITS, PRESENTATION_OVERVIEW_INPUT_SCHEMA,
  PRESENTATION_OVERVIEW_OUTPUT_SCHEMA, PRESENTATION_OVERVIEW_OUTPUT_TYPE, PRESENTATION_VALUES_INPUT_SCHEMA, PRESENTATION_VALUES_INPUT_TYPE,
  PRESENTATION_VALUES_OUTPUT_SCHEMA, PRESENTATION_VALUES_OUTPUT_TYPE, SURFACE_SLOT_KINDS } from "@molis-ai/molis-work-contracts/platform/presentation";
import { STATE_RING_FAMILIES, type TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { WORK_ITEM_PARTS, isItemPartAction, parseItemPartReference, type WorkItemPart } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "./json-value.js";
import { textRefProblems, tryOwnedTextRef } from "./ui/text-ref.js";
import { draftTextOwner, type TextOwner } from "./ui/text-owner.js";

// The one check of a Manifest's `presentation` (specs/shared-sources-and-surfaces §5, §7): `parsePluginManifest` runs it at install for
// every plugin alike, and an author runs the same function on its own Manifest (SSC-06, IUI-01, IUI-22). Each problem names the part by
// its path, so a refused install says which item is wrong. A word a person reads (`label`, `note`) is checked by `wordProblems`.

/** What the directory says of one action reference: it is there, it is not, or this check cannot tell (another provider's action). */
export type PresentationCatalogAnswer = "present" | "absent" | "unknown";
export type PresentationCatalog = (capabilityId: string, version: number) => PresentationCatalogAnswer;

/**
 * A catalog over a list of action definitions. `parsePluginManifest` passes this Manifest's own: a reference to one of its own actions has to
 * name a version it declares, and one to another provider is 「不知道」 and passes; the install-time check against the whole directory is
 * the composition service's (batch 15 S-1). `complete` says the list is the whole directory, so whatever is not in it is absent.
 */
export function presentationCatalog(actions: unknown, complete = false): PresentationCatalog {
  const versions = new Map<string, Set<unknown>>();
  for (const action of Array.isArray(actions) ? actions : []) {
    if (isRecord(action) && typeof action.capability_id === "string") versions.set(action.capability_id, (versions.get(action.capability_id) ?? new Set()).add(action.version));
  }
  return (capabilityId, version) => versions.get(capabilityId)?.has(version) ? "present" : complete || versions.has(capabilityId) ? "absent" : "unknown";
}

const FIELD_KEY = /^[a-z][a-z0-9_]*$/u;
const ACTION_REF = /^([^@\s]+)@([1-9]\d*)$/u;
const ROLES: ReadonlySet<string> = new Set(PRESENTATION_FIELD_ROLES);
const RING_STATES: ReadonlySet<string> = new Set(STATE_RING_FAMILIES.flatMap(family => [...family.states]));
const ATTENTION: ReadonlySet<string> = new Set(PRESENTATION_ATTENTION_STATES);
const SLOTS: ReadonlySet<string> = new Set(SURFACE_SLOT_KINDS);

const member = (set: ReadonlySet<string>, value: unknown): value is string => typeof value === "string" && set.has(value);
const metadataOf = (action: Record<string, unknown>) => isRecord(action.action) ? action.action : {};
const isFieldKey = (value: unknown): value is string => typeof value === "string" && value.length <= PRESENTATION_LIMITS.field_key && FIELD_KEY.test(value);

function extraKeys(value: Record<string, unknown>, allowed: readonly string[], at: string): string[] {
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  return extra.length > 0 ? [`${at} 不认这些字段：${extra.join("、")}`] : [];
}

/** A word a person reads, written in a declaration, has to be a text reference; `wordProblems` checks what it says. */
function textProblems(value: unknown, at: string): string[] {
  return isRecord(value) ? [] : [`${at} 必须是文字引用`];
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
  if (!isRecord(declaration)) return ["presentation 必须是对象"];
  const actions = Array.isArray(manifest.actions) ? manifest.actions.filter(isRecord) : [];
  const problems = [...extraKeys(declaration, ["objects", "overview"], "presentation"), ...valuesActionProblems(actions)];
  if (!Array.isArray(declaration.objects) || declaration.objects.length > PRESENTATION_LIMITS.objects) {
    problems.push(`presentation.objects 必须是数组，至多 ${PRESENTATION_LIMITS.objects} 个对象`);
  } else {
    const context: ObjectContext = { kinds: declaredKinds(actions), valued: valuedKinds(actions), seen: new Set(), catalog, actions };
    declaration.objects.forEach((object, index) => problems.push(...objectProblems(object, `presentation.objects[${index}]`, context)));
  }
  if (declaration.overview !== undefined) problems.push(...overviewProblems(declaration.overview, actions, manifest.ui));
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
    (isRecord(object) && Array.isArray(object.actions) ? object.actions : []).forEach((action, at) => {
      if (isRecord(action) && isRecord(action.unavailable) && isRecord(action.unavailable.reason)) {
        words.push([`presentation.objects[${index}].actions[${at}].unavailable.reason`, action.unavailable.reason]);
      }
    });
  });
  if (isRecord(declaration.overview) && isRecord(declaration.overview.note)) words.push(["presentation.overview.note", declaration.overview.note]);
  return words.flatMap(([at, ref]) => {
    const problems = textRefProblems(ref, { literal: false });
    if (problems.length > 0) return problems.map(problem => `${at}：${problem}`);
    if (owner === null) return [`${at}：plugin_uuid 缺失，无法核对文字前缀`];
    return tryOwnedTextRef(ref as TextRef, owner) === null ? [`${at} 的键要用本插件自己的文字前缀，或平台共有的 common.`] : [];
  });
}

const isValuesAction = (metadata: Record<string, unknown>) => metadata.input_type === PRESENTATION_VALUES_INPUT_TYPE && metadata.output_type === PRESENTATION_VALUES_OUTPUT_TYPE;

/** The object kinds this plugin already declares, by a search source or an action's subjects. A values action does not count: it would let a declaration bring its own type. */
function declaredKinds(actions: readonly Record<string, unknown>[]): ReadonlySet<string> {
  const kinds = new Set<string>();
  for (const metadata of actions.map(metadataOf).filter(metadata => !isValuesAction(metadata))) {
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

function valuesActionProblems(actions: readonly Record<string, unknown>[]): string[] {
  return actions.filter(action => isValuesAction(metadataOf(action)) && !isPresentationValuesReader(action))
    .map(action => `给值的动作 ${String(action.capability_id)} 要符合 definePresentationValuesAction 的读取合同，接收 subjects 和 fields，返回 items，不调用模型、不外发或计费`);
}

function objectProblems(object: unknown, at: string, context: ObjectContext): string[] {
  if (!isRecord(object)) return [`${at} 必须是对象`];
  const problems = extraKeys(object, ["kind", "fields", "status", "forms", "actions", "text", "item"], at);
  const kind = object.kind;
  if (!member(context.kinds, kind)) problems.push(`${at}.kind 要是本插件的搜索来源或动作已经声明的对象种类`);
  else if (context.seen.has(kind)) problems.push(`${at}.kind ${kind} 重复声明`);
  else if (!context.valued.has(kind)) problems.push(`${at}.kind ${kind} 没有给值的动作：用 definePresentationValuesAction 声明一个列出这种对象的读取动作`);
  if (typeof kind === "string") context.seen.add(kind);
  const fields = declaredFields(object.fields, `${at}.fields`, problems);
  const states = statusStates(object.status, `${at}.status`, fields, problems);
  if (!isRecord(object.forms)) problems.push(`${at}.forms 必须是对象`);
  else problems.push(...formProblems(object.forms, `${at}.forms`, fields));
  problems.push(...objectActionProblems(object.actions, `${at}.actions`, { fields, states, catalog: context.catalog }));
  if (object.text !== undefined) {
    if (!isRecord(object.text)) problems.push(`${at}.text 必须是对象`);
    else problems.push(...extraKeys(object.text, ["lines"], `${at}.text`), ...keyListProblems(object.text.lines, `${at}.text.lines`, fields, PRESENTATION_LIMITS.text_lines));
  }
  if (object.item !== undefined) problems.push(...itemSourceProblems(object.item, `${at}.item`, typeof kind === "string" ? kind : "", context.actions));
  return problems;
}

/**
 * An item source (specs/work-mainline/contract-design.md §4): each part names one of this Manifest's own actions, for this kind, with
 * exactly the shape `platform/work-items` gives it, so the mainline service can call any source alike and none offers another's kind.
 */
function itemSourceProblems(value: unknown, at: string, kind: string, actions: readonly Record<string, unknown>[]): string[] {
  if (!isRecord(value)) return [`${at} 必须是对象`];
  const problems = extraKeys(value, Object.keys(WORK_ITEM_PARTS), at);
  for (const part of Object.keys(WORK_ITEM_PARTS) as WorkItemPart[]) {
    if (value[part] === undefined) continue;
    const ref = parseItemPartReference(value[part]), path = `${at}.${part}`;
    const action = ref && actions.find(candidate => candidate.capability_id === ref.capability_id && candidate.version === ref.version);
    if (!ref) problems.push(`${path} 要写成 capability_id@version`);
    else if (!action) problems.push(`${path} 要是本插件自己声明的动作`);
    else if (!isItemPart(action, part, kind)) problems.push(`${path} 要用 platform/work-items 的定义器定义（${part}），并以 ${kind} 为对象种类`);
  }
  return problems;
}

/** The part's operation and schemas, exactly as the platform gives them, for this kind (the same check the mainline service runs). */
export function isItemPart(action: unknown, part: WorkItemPart, kind: string): boolean {
  return isRecord(action) && isItemPartAction({ operation: action.operation, action: metadataOf(action) as never }, part, kind);
}

/** The declared fields by key, with their role. A field whose key is wrong is reported and left out, so it is not reported again where it is used. */
function declaredFields(value: unknown, at: string, problems: string[]): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  if (!Array.isArray(value) || value.length === 0 || value.length > PRESENTATION_LIMITS.fields) {
    problems.push(`${at} 要写 1 到 ${PRESENTATION_LIMITS.fields} 个字段`);
    return fields;
  }
  value.forEach((field, index) => {
    const path = `${at}[${index}]`;
    if (!isRecord(field)) { problems.push(`${path} 必须是对象`); return; }
    problems.push(...extraKeys(field, ["key", "role", "label"], path));
    if (!member(ROLES, field.role)) problems.push(`${path}.role 不是平台的字段角色`);
    if (field.label !== undefined) problems.push(...textProblems(field.label, `${path}.label`));
    if (!isFieldKey(field.key)) problems.push(`${path}.key 要以小写字母开头，只用 a-z、0-9 和 _，至多 ${PRESENTATION_LIMITS.field_key} 个字符`);
    else if (fields.has(field.key)) problems.push(`${path}.key ${field.key} 重复`);
    else fields.set(field.key, String(field.role));
  });
  return fields;
}

/** The plugin's own states the status map names; `when.status` may name only these. The status field is one whose role is `status`. */
function statusStates(value: unknown, at: string, fields: ReadonlyMap<string, string>, problems: string[]): ReadonlySet<string> {
  if (value === undefined) return new Set();
  if (!isRecord(value)) { problems.push(`${at} 必须是对象`); return new Set(); }
  problems.push(...extraKeys(value, ["field", "map"], at));
  if (typeof value.field !== "string" || fields.get(value.field) !== "status") problems.push(`${at}.field 要是本对象一个角色为 status 的字段`);
  const entries = isRecord(value.map) ? Object.entries(value.map) : [];
  if (entries.length === 0 || entries.length > PRESENTATION_LIMITS.status_values) problems.push(`${at}.map 要写 1 到 ${PRESENTATION_LIMITS.status_values} 个状态`);
  for (const [state, mapping] of entries) {
    const path = `${at}.map.${state}`;
    if (state.length === 0 || state.length > PRESENTATION_LIMITS.field_key) problems.push(`${at}.map 的状态名要写 1 到 ${PRESENTATION_LIMITS.field_key} 个字符`);
    if (!isRecord(mapping)) { problems.push(`${path} 必须是对象`); continue; }
    problems.push(...extraKeys(mapping, ["ring", "attention"], path));
    if (!member(RING_STATES, mapping.ring)) problems.push(`${path}.ring 不是状态环的状态`);
    if (mapping.attention !== undefined && !member(ATTENTION, mapping.attention)) problems.push(`${path}.attention 不是平台的提醒标记`);
  }
  return new Set(entries.map(([state]) => state));
}

function formProblems(forms: Record<string, unknown>, at: string, fields: ReadonlyMap<string, string>): string[] {
  const problems = extraKeys(forms, PRESENTATION_FORM_KINDS, at);
  for (const kind of PRESENTATION_FORM_KINDS) {
    const form = forms[kind];
    if (form === undefined) continue;
    if (!isRecord(form)) problems.push(`${at}.${kind} 必须是对象`);
    else problems.push(...extraKeys(form, ["fields"], `${at}.${kind}`), ...keyListProblems(form.fields, `${at}.${kind}.fields`, fields, PRESENTATION_LIMITS.fields));
  }
  return problems;
}

/** A list of this object's field keys, each declared and listed once. */
function keyListProblems(value: unknown, at: string, fields: ReadonlyMap<string, string>, max: number): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return [`${at} 要列 1 到 ${max} 个字段键`];
  const undeclared = value.filter(key => typeof key !== "string" || !fields.has(key)).map(String);
  return [...(undeclared.length > 0 ? [`${at} 列了没有声明的字段：${undeclared.join("、")}`] : []), ...(new Set(value).size < value.length ? [`${at} 有重复的字段`] : [])];
}

interface ActionContext { readonly fields: ReadonlyMap<string, string>; readonly states: ReadonlySet<string>; readonly catalog: PresentationCatalog }

function objectActionProblems(value: unknown, at: string, context: ActionContext): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > PRESENTATION_LIMITS.actions) return [`${at} 必须是数组，至多 ${PRESENTATION_LIMITS.actions} 个动作`];
  const refs = new Set<unknown>();
  return value.flatMap((action, index) => {
    const path = `${at}[${index}]`;
    if (!isRecord(action)) return [`${path} 必须是对象`];
    const problems = [...extraKeys(action, ["ref", "primary", "when", "input_from", "unavailable"], path), ...refProblems(action.ref, `${path}.ref`, context.catalog)];
    if (refs.has(action.ref)) problems.push(`${path}.ref 重复`);
    refs.add(action.ref);
    if (action.primary !== undefined && typeof action.primary !== "boolean") problems.push(`${path}.primary 必须是 true 或 false`);
    return [...problems, ...whenProblems(action.when, `${path}.when`, context.states), ...inputFromProblems(action.input_from, `${path}.input_from`, context.fields),
      ...unavailableProblems(action, value, `${path}.unavailable`, context.states)];
  });
}

function refProblems(value: unknown, at: string, catalog: PresentationCatalog): string[] {
  const match = typeof value === "string" && value.length <= PRESENTATION_LIMITS.action_ref ? ACTION_REF.exec(value) : null;
  if (!match) return [`${at} 要写成 capability_id@version`];
  return catalog(match[1], Number(match[2])) === "absent" ? [`${at} ${String(value)} 不在动作目录里（本插件的动作要写声明过的版本）`] : [];
}

function whenProblems(value: unknown, at: string, states: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return [`${at} 必须是对象`];
  const problems = extraKeys(value, ["status", "slots"], at);
  const listed = (list: unknown, allowed: ReadonlySet<string>) => Array.isArray(list) && list.length > 0 && list.every(entry => member(allowed, entry));
  if (value.status !== undefined && !listed(value.status, states)) problems.push(`${at}.status 只能列本对象 status.map 里的状态`);
  if (value.slots !== undefined && !listed(value.slots, SLOTS)) problems.push(`${at}.slots 只能列平台的位置`);
  return problems;
}

function unavailableProblems(action: Record<string, unknown>, actions: readonly unknown[], at: string, states: ReadonlySet<string>): string[] {
  const notice = action.unavailable;
  if (notice === undefined) return [];
  if (!isRecord(notice)) return [`${at} 必须是对象`];
  const problems = [...extraKeys(notice, ["when", "reason", "next"], at), ...textProblems(notice.reason, `${at}.reason`)];
  const when = notice.when;
  if (!isRecord(when)) problems.push(`${at}.when 必须是对象`);
  else {
    problems.push(...extraKeys(when, ["status", "codes"], `${at}.when`));
    if (when.status === undefined && when.codes === undefined) problems.push(`${at}.when 要列出状态或不可用原因码`);
    if (when.status !== undefined && (!Array.isArray(when.status) || !when.status.length || !when.status.every(status => member(states, status)))) {
      problems.push(`${at}.when.status 只能列本对象 status.map 里的状态`);
    }
    if (when.codes !== undefined && (!Array.isArray(when.codes) || !when.codes.length || !when.codes.every(code => typeof code === "string" && code.trim().length > 0))) {
      problems.push(`${at}.when.codes 要列非空的不可用原因码`);
    }
  }
  if (notice.next !== undefined && (typeof notice.next !== "string" || notice.next === action.ref
    || !actions.some(candidate => isRecord(candidate) && candidate.ref === notice.next))) problems.push(`${at}.next 必须引用本对象声明的另一个动作`);
  return problems;
}

/** Input key → field key. The input keys are the target action's: its input schema checks them when the person acts. */
function inputFromProblems(value: unknown, at: string, fields: ReadonlyMap<string, string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || Object.keys(value).length === 0) return [`${at} 要写成「输入键 → 字段键」的对象`];
  return Object.entries(value).flatMap(([input, field]) => input.length > 0 && typeof field === "string" && fields.has(field) ? [] : [`${at}.${input} 要指向本对象声明的字段`]);
}

const ownAction = (actions: readonly Record<string, unknown>[], capabilityId: unknown, version: unknown) =>
  actions.find(action => typeof capabilityId === "string" && action.capability_id === capabilityId && action.version === version);

/** The overview names a free read declared by this Manifest (SSC-18). */
function overviewProblems(value: unknown, actions: readonly Record<string, unknown>[], ui: unknown): string[] {
  const at = "presentation.overview";
  if (!isRecord(value)) return [`${at} 必须是对象`];
  const problems = [...extraKeys(value, ["capability_id", "version", "note", "start"], at)];
  const action = ownAction(actions, value.capability_id, value.version);
  if (!action) problems.push(`${at} 要指向本 Manifest 自己的一个动作（capability_id 和 version 都要对上）`);
  else if (!isPresentationOverviewReader(action)) {
    problems.push(`${at} 指向的动作 ${String(value.capability_id)} 要符合 definePresentationOverviewAction 的读取合同，接受空输入，返回 summary、subjects 和 start，不调用模型、不外发或计费`);
  }
  if (value.note !== undefined) problems.push(...textProblems(value.note, `${at}.note`));
  return [...problems, ...startProblems(value.start, `${at}.start`, actions, ui)];
}

/**
 * Where the person may start from: at most 3, each one of this Manifest's own actions with an `intake.start`, listed once (SSC-18, install
 * half; contract-design §2.4). A form to open is the intake's `start.open`, checked here against this Manifest's stage views.
 */
function startProblems(value: unknown, at: string, actions: readonly Record<string, unknown>[], ui: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > PRESENTATION_LIMITS.overview_start) return [`${at} 要列 1 到 ${PRESENTATION_LIMITS.overview_start} 个入口`];
  const seen = new Set<string>();
  return value.flatMap((entry, index) => {
    const path = `${at}[${index}]`;
    if (!isRecord(entry) || extraKeys(entry, ["capability_id", "version"], path).length > 0 || !ownAction(actions, entry.capability_id, entry.version)) {
      return [`${path} 要是本 Manifest 自己的一个动作（capability_id 和 version 都要对上）`];
    }
    const key = `${String(entry.capability_id)}@${String(entry.version)}`;
    if (seen.has(key)) return [`${path} 重复`];
    seen.add(key);
    const target = actions.find(action => action.capability_id === entry.capability_id && action.version === entry.version);
    const body = target && isRecord(target.action) ? target.action : undefined;
    const start = body && isRecord(body.intake) && isRecord(body.intake.start) ? body.intake.start : undefined;
    if (!start) return [`${path} 指向的动作要有创建入口的起点（intake.start）`];
    return start.open === undefined ? [] : startFormProblems(start.open, `${path} 的 intake.start.open`, ui);
  });
}

function startFormProblems(value: unknown, at: string, ui: unknown): string[] {
  const bounded = (id: unknown, max: number) => typeof id === "string" && id.trim().length > 0 && id.length <= max;
  if (!isRecord(value) || extraKeys(value, ["view_id", "panel"], at).length
    || !bounded(value.view_id, PRESENTATION_LIMITS.start_view_id) || !bounded(value.panel, PRESENTATION_LIMITS.start_panel)) {
    return [`${at} 只接受有界的 view_id 和 panel`];
  }
  const views = isRecord(ui) && Array.isArray(ui.views) ? ui.views : [];
  return views.some(view => isRecord(view) && view.slot === "stage" && view.view_id === value.view_id) ? [] : [`${at}.view_id 要指向本 Manifest 的 stage 视图`];
}
