import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import {
  ACTION_USAGES_OUTPUT_TYPE, actionFieldLabel, DUE_REMINDERS_INPUT_TYPE, FRAGMENT_OFFERS_OUTPUT_TYPE,
  isArtifactCompareAction, isArtifactLinkSubjectsAction, isArtifactPreviewAction, isArtifactReferrersAction, isIrreversible, isSubjectReader, JUDGMENT_SLOTS_OUTPUT_TYPE, SELF_RUNNING_OUTPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE,
  type ActionSchema, type ActionView, type EffectClass, type ExactActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { PluginAgentRole } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PRESENTATION_OVERVIEW_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/platform/presentation";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { refusalReason, WORKFLOWS_PLUGIN_ID } from "./errors.js";
import { isStepValue, namesOnly, type AbilityStep, type AiStep, type ValueType } from "./shape.js";

/** What a workflow can be made of, read from the caller's own action directory: what a plugin opens to workflows is here, whoever made it. */

export { OWN_VALUES, type ValueType } from "./shape.js";

/** One blank of an ability. */
export interface AbilityField {
  readonly name: string;
  readonly title: string;
  readonly type: ValueType;
  readonly required: boolean;
  readonly choices?: readonly (string | number | boolean)[];
  /** This blank is the object the ability acts on: picking the object fills it. */
  readonly subject?: true;
  /** As `HandedValue`. */
  readonly unnamed?: true;
}
/** Something a step hands on, for a later blank to take. */
export interface HandedValue { readonly path: string; readonly title: string; readonly type: ValueType; /** An id, or something its owner gave no name a person would know (`title` is then what the field is called inside): offered last. */ readonly unnamed?: true; /** One of a few words its owner's code knows (`draft`): to compare with, and not for a person to read. */ readonly coded?: true }

export interface Ability {
  readonly action: ExactActionReference;
  readonly title: string;
  readonly description: string;
  /** The provider's name, and who owns the objects it acts on (`EntityRef.owner`). */
  readonly group: string;
  /** The picture its provider goes by, where it has one. */
  readonly icon?: string;
  readonly owner: string;
  readonly effect: EffectClass;
  /** Set only when the provider declares usage charges. Absence makes no promise about cost. */
  readonly metered?: true;
  readonly subject_kinds: readonly string[];
  readonly fields: readonly AbilityField[];
  readonly gives: readonly HandedValue[];
  /** The lists among them a step can be done for each thing of: what one thing holds (`item.…`), and whether the action tells its things apart (`result_items`). */
  readonly lists: readonly { readonly path: string; readonly known: boolean; /** Where in one thing its name is, when the action says so. */ readonly title?: string; readonly gives: readonly HandedValue[] }[];
  /** Where a person looks for it: a plugin of this project, a service they connect an account of, or the platform itself. */
  readonly from: "plugin" | "service" | "platform";
  /** The service whose account it uses, and whether the person has yet to connect one. */
  readonly service?: string;
  readonly unconnected?: true;
  readonly available: boolean;
  readonly reason?: string;
}

/** Objects a person can pick, by the plugin that lists them for the platform's search. */
export interface ObjectSource { readonly action: ExactActionReference; readonly owner: string; readonly group: string; readonly kinds: readonly { readonly kind: string; readonly title: string; readonly glyph?: string; /** Its owner says which one an action changed, so a workflow can start for that. */ readonly tells?: true }[] }

type Schema = { readonly type?: unknown; readonly properties?: Record<string, Schema>; readonly items?: Schema; readonly required?: unknown; readonly enum?: readonly unknown[];
  readonly const?: unknown; readonly title?: string; readonly description?: string; readonly anyOf?: readonly Schema[]; readonly oneOf?: readonly Schema[]; readonly allOf?: readonly Schema[] };

/** A schema past its wrappers: the branch that is not null, and an `allOf` read as one. */
function plain(schema: Schema | undefined): Schema {
  if (!schema) return {};
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches && !schema.properties) return { ...plain(branches.find(branch => branch.type !== "null")), ...(schema.title ? { title: schema.title } : {}) };
  return schema.allOf ? schema.allOf.map(plain).reduce((all, one) => ({
    ...all, ...one, properties: { ...all.properties, ...one.properties },
    required: [...(Array.isArray(all.required) ? all.required : []), ...(Array.isArray(one.required) ? one.required : [])],
  }), schema) : schema;
}

function typeOf(schema: Schema): ValueType {
  const type = Array.isArray(schema.type) ? schema.type.find(item => item !== "null") : schema.type;
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "boolean";
  if (type === "array") return "list";
  return type === "object" || schema.properties ? "object" : "text";
}

const label = (name: string, schema: Schema) => cutCharacters(actionFieldLabel(name, { ...(schema.title ? { title: schema.title } : {}), ...(schema.description ? { description: schema.description } : {}) },
  key => tryUiText(key) ?? undefined), 60);
/** Nothing its owner, or the platform's words for the usual fields, says of it but what it is called inside. */
const bare = (name: string, schema: Schema) => !schema.title && label(name, schema) === name;

function fieldsOf(view: ActionView): AbilityField[] {
  const schema = plain(view.action.input_schema as Schema), required = Array.isArray(schema.required) ? schema.required : [];
  // Undeclared, an action on one kind of object names it `id` (`ActionMetadata.input_subject`).
  const subject = view.action.input_subject?.id ?? (view.action.subject_kinds.length === 1 ? "id" : undefined);
  // A receiver takes the delivery's own identity (`workflow_content`); the run gives it, so it is not a blank for the person.
  const given = view.action.workflow_content?.role === "receive" ? ["request_id"] : [];
  return Object.entries(schema.properties ?? {}).filter(([name]) => !given.includes(name)).map(([name, raw]) => {
    const field = plain(raw), choices = field.enum?.filter((item): item is string | number | boolean => ["string", "number", "boolean"].includes(typeof item));
    return { name, title: label(name, field), ...(bare(name, field) ? { unnamed: true as const } : {}), type: typeOf(field), required: required.includes(name), ...(choices?.length ? { choices } : {}), ...(name === subject ? { subject: true as const } : {}) };
  });
}

const DEPTH = 3;
/** The values inside a result, by path: each named part, and for a list of records the same part of every one (`rows[].email`). */
function handedOn(schema: Schema | undefined, path = "", titles: readonly string[] = [], inBare = false): HandedValue[] {
  const here = plain(schema);
  if (titles.length > DEPTH) return [];
  return Object.entries(here.properties ?? {}).flatMap(([name, raw]) => {
    const part = plain(raw), at = path ? `${path}.${name}` : name, title = [...titles, label(name, part)], type = typeOf(part);
    const unnamed = inBare || bare(name, part) || namesOnly(name), own: HandedValue = { path: at, title: title.join(" · "), type, ...(unnamed ? { unnamed } : {}), ...(type === "text" && part.enum ? { coded: true as const } : {}) };
    if (type === "object") return part.properties ? handedOn(part, at, title, unnamed) : [own];
    return type === "list" && plain(part.items).properties ? [own, ...handedOn(part.items, `${at}[]`, title, unnamed).map(inner => ({ ...inner, type: "list" as const }))] : [own];
  });
}

/** The lists of records in what an action answers, with what one record holds. */
function listsOf(view: ActionView): Ability["lists"] {
  const found = (schema: Schema | undefined, path: string, depth = 0): Ability["lists"] => depth > DEPTH ? [] : Object.entries(plain(schema).properties ?? {}).flatMap(([name, raw]) => {
    const part = plain(raw), at = path ? `${path}.${name}` : name, type = typeOf(part);
    return type === "object" ? found(part, at, depth + 1) : type !== "list" ? [] : [{ path: at, known: view.action.result_items?.list === at, ...(view.action.result_items?.list === at && view.action.result_items.title ? { title: `item.${view.action.result_items.title}` } : {}), gives: plain(part.items).properties ? handedOn(part.items, "item") : [] }];
  });
  return found(view.action.output_schema as Schema | undefined, "");
}

/** Whose object it is, wherever it is installed: the plugin's own identity, or the system provider's. */
export const ownerOf = (view: Pick<ActionView, "provider">): string => view.provider.plugin_id ?? view.provider.provider_id;

/**
 * Whether an action can be a step. The directory decides: it is open to workflows, and it does or reads something for a person. Not a step: a
 * judgment (a judge step names those), opening a page, a listing the platform itself reads (search, files, the composer's menu), Workflows' own
 * actions, and a deletion (the person's decision of 2026-12-21).
 */
export function isAbility(view: ActionView): boolean {
  const { action } = view;
  return action.audiences.includes("workflow") && action.kind !== "judgment" && action.kind !== "navigation" && action.effect !== "destructive" && !action.deletes
    && !action.search_source && !action.file_source && !action.composer_source && !action.requires_trusted_decision && ownerOf(view) !== WORKFLOWS_PLUGIN_ID;
}

/** What answers the platform rather than a person: it reads an object for a page, offers what to do with a selection, or feeds a list of the platform's own. */
const PLATFORM_ANSWERS: readonly unknown[] = [FRAGMENT_OFFERS_OUTPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE, ACTION_USAGES_OUTPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, PRESENTATION_OVERVIEW_OUTPUT_TYPE, JUDGMENT_SLOTS_OUTPUT_TYPE, SELF_RUNNING_OUTPUT_TYPE];
const answersPlatform = ({ action }: ActionView): boolean => PLATFORM_ANSWERS.includes(action.output_type) || action.input_type === DUE_REMINDERS_INPUT_TYPE || isSubjectReader(action)
  || isArtifactPreviewAction(action) || isArtifactCompareAction(action) || isArtifactReferrersAction(action) || isArtifactLinkSubjectsAction(action);

/**
 * The abilities worth showing to someone choosing a step. Every ability can be a step; left out here, by what they declare, are those that answer the
 * platform, take back another command, or list what a person picks by name, and those only the owning plugin's page is for.
 */
export function offeredOf(directory: readonly ActionView[]): ActionView[] {
  const takesBack = new Set(directory.flatMap(({ provider, action }) => action.undo ? [`${provider.provider_id}\0${action.undo.capability_id}`] : []));
  return directory.filter(view => isAbility(view) && !answersPlatform(view) && view.action.workflow_content?.role !== "list" && !view.action.owner_only
    && !takesBack.has(`${view.provider.provider_id}\0${view.capability_id}`));
}

/**
 * A send is always asked at its own step. Until then two answers say no more than that: a workflow does not send by itself, and a page's plugin may
 * not send for the person. Their nod is a call of its own (`workflows.runs.send`), judged again then.
 */
export const asksPerson = (view: Pick<ActionView, "action">): boolean => view.action.effect === "external_send";
const WAITS_FOR_NOD: readonly string[] = ["actions.person_required", "actions.plugin_permission"];
export function unavailableReason(view: ActionView): string | undefined {
  if (view.availability.available || asksPerson(view) && WAITS_FOR_NOD.includes(view.availability.code)) return undefined;
  return refusalReason(view.availability, "workflows.step.action-unavailable");
}

export function abilityOf(view: ActionView): Ability {
  const reason = unavailableReason(view), job = view.action.background_job;
  return { action: actionReferenceOf(view), title: view.action.title, description: view.action.description, group: view.provider.title, ...(view.provider.icon ? { icon: view.provider.icon } : {}), owner: ownerOf(view), effect: view.action.effect,
    ...(view.action.execution?.cost === "metered" ? { metered: true } : {}),
    subject_kinds: view.action.subject_kinds, fields: fieldsOf(view), gives: job ? [] : handedOn(view.action.output_schema as Schema | undefined), lists: listsOf(view),
    from: view.action.account ? "service" : view.provider.kind === "system" ? "platform" : "plugin", ...(view.action.account ? { service: view.action.account.service_id } : {}),
    available: reason === undefined, ...(reason === undefined ? {} : { reason }) };
}

/** Abilities of a service nobody has connected yet cannot run, and say so where they are chosen. */
export const withAccounts = (abilities: readonly Ability[], connected: ReadonlySet<string>, reason: string): Ability[] =>
  abilities.map(one => one.service !== undefined && !connected.has(one.service) ? { ...one, available: false, unconnected: true as const, reason } : one);

/** Every ability of the directory. One that starts background work hands on what its status query answers once it is done, so that query's result is listed. */
export function abilitiesOf(directory: readonly ActionView[], views: readonly ActionView[] = directory.filter(isAbility)): Ability[] {
  return views.map(view => {
    const job = view.action.background_job;
    const status = job && directory.find(row => row.capability_id === job.status.capability_id && row.provider.provider_id === view.provider.provider_id);
    return { ...abilityOf(view), ...(status ? { gives: handedOn(status.action.output_schema as Schema | undefined) } : {}) };
  });
}

export function objectSourcesOf(directory: readonly ActionView[]): ObjectSource[] {
  return directory.flatMap(view => view.action.search_source && ownerOf(view) !== WORKFLOWS_PLUGIN_ID && view.availability.available
    ? [{ action: actionReferenceOf(view), owner: ownerOf(view), group: view.provider.title, kinds: view.action.search_source.kinds.map(({ kind, title, glyph, watchable }) => ({ kind, title, ...(glyph ? { glyph } : {}), ...(watchable && view.provider.kind === "plugin" ? { tells: true as const } : {}) })) }] : []);
}

/** A published rule a judge step can decide by, with the answers it can give. */
export interface JudgeRule { readonly action: ExactActionReference; readonly title: string; readonly description: string; readonly choices: readonly string[]; readonly metered?: true; readonly available: boolean; readonly reason?: string }

export function judgeRulesOf(directory: readonly ActionView[]): JudgeRule[] {
  return directory.flatMap(view => {
    if (view.action.kind !== "judgment" || view.operation !== "command" || !view.action.audiences.includes("workflow")) return [];
    const data = (view.action.output_schema?.properties as Record<string, Schema> | undefined)?.data;
    const choices = data?.properties?.choice?.enum?.filter((value): value is string => typeof value === "string") ?? [];
    if (!choices.length) return [];
    const { availability } = view;
    return [{ action: actionReferenceOf(view), title: view.action.title, description: view.action.description, choices, available: availability.available,
      ...(view.action.execution?.cost === "metered" ? { metered: true as const } : {}),
      ...(availability.available ? {} : { reason: refusalReason(availability, "workflows.ready.rule-unavailable") }) }];
  });
}

/** Whom an AI step can be given to, by how it is done: writing is lent a role's way of working, work is done by whoever takes it (`services.agents.roles`). */
export type StepRoles = Readonly<Record<AiStep["how"], readonly PluginAgentRole[]>>;
/** The roles whose way of working can be lent: the project's, those its plugins bring, and the person's own that are not in it. */
export function lent({ members, plugin_roles, originals }: CharacterRoleCatalog): PluginAgentRole[] {
  const here = new Set(members.map(({ role }) => role.current.original.character_id));
  return [...members.map(({ role, title, availability }) => ({ role: { kind: "project" as const, member_id: role.current.member_id }, title, available: availability.available })),
    ...plugin_roles.map(({ ref, title, plugin_title, availability }) => ({ role: ref, title, plugin: plugin_title, available: availability.available })),
    ...originals.filter(({ ref }) => !here.has(ref.character_id)).map(({ ref, title, availability }) => ({ role: ref, title, available: availability.available }))];
}
/** Whether the role a step was given can still be given it. */
export const offers = (roles: StepRoles, { how, role }: AiStep): boolean => {
  const ref = role?.ref;
  return !ref || ref.kind === "assistant" || roles[how].some(one => one.available && one.role.kind !== "assistant" && characterRefKey(one.role) === characterRefKey(ref));
};

export type StepGap =
  | { readonly why: "gone" | "account" | "off"; readonly reason?: string }
  | { readonly why: "blank"; readonly field: string; readonly title: string }
  | { readonly why: "kind"; readonly field: string; readonly title: string };

/** What an ability step still lacks against the action as it is now: gone or off, a blank to fill, a fixed value of another type. */
export function abilityGap(step: AbilityStep, ability: Ability | undefined): StepGap | undefined {
  if (!ability) return { why: "gone" };
  if (ability.unconnected) return { why: "account" };
  if (!ability.available) return { why: "off", ...(ability.reason ? { reason: ability.reason } : {}) };
  for (const field of ability.fields) {
    const source = Object.hasOwn(step.input, field.name) ? step.input[field.name] : undefined, fixed = source && !isStepValue(source) && "value" in source ? source.value : undefined;
    if (field.required && (!source || fixed === "" || fixed === null)) return { why: "blank", field: field.name, title: field.title };
    if (fixed === undefined || fixed === null) continue;
    const type = Array.isArray(fixed) ? "list" : typeof fixed === "object" ? "object" : typeof fixed === "string" ? "text" : typeof fixed;
    if (type !== field.type || field.choices && !field.choices.includes(fixed as string)) return { why: "kind", field: field.name, title: field.title };
  }
  const extra = Object.keys(step.input).find(name => !ability.fields.some(field => field.name === name));
  return extra ? { why: "kind", field: extra, title: extra } : undefined;
}

export { isIrreversible, type ActionSchema };
