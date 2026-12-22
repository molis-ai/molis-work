import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { actionFieldLabel, isIrreversible, type ActionSchema, type ActionView, type EffectClass, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { refusalReason, WORKFLOWS_PLUGIN_ID } from "./errors.js";
import { isStepValue, type AbilityStep, type WorkflowStep } from "./steps.js";

/** What a workflow can be made of, read from the caller's own action directory: what a plugin opens to workflows is here, whoever made it. */

export type ValueType = "text" | "number" | "boolean" | "list" | "object";

/** One blank of an ability. */
export interface AbilityField {
  readonly name: string;
  readonly title: string;
  readonly type: ValueType;
  readonly required: boolean;
  readonly choices?: readonly (string | number | boolean)[];
  /** This blank is the object the ability acts on: picking the object fills it. */
  readonly subject?: true;
}
/** Something a step hands on, for a later blank to take. */
export interface HandedValue { readonly path: string; readonly title: string; readonly type: ValueType }

export interface Ability {
  readonly action: ExactActionReference;
  readonly title: string;
  readonly description: string;
  /** The provider's name, and who owns the objects it acts on (`EntityRef.owner`). */
  readonly group: string;
  readonly owner: string;
  readonly effect: EffectClass;
  readonly subject_kinds: readonly string[];
  readonly fields: readonly AbilityField[];
  readonly gives: readonly HandedValue[];
  readonly available: boolean;
  readonly reason?: string;
}

/** Objects a person can pick, by the plugin that lists them for the platform's search. */
export interface ObjectSource { readonly action: ExactActionReference; readonly owner: string; readonly group: string; readonly kinds: readonly { readonly kind: string; readonly title: string }[] }

type Schema = { readonly type?: unknown; readonly properties?: Record<string, Schema>; readonly items?: Schema; readonly required?: unknown; readonly enum?: readonly unknown[];
  readonly const?: unknown; readonly title?: string; readonly description?: string; readonly anyOf?: readonly Schema[]; readonly oneOf?: readonly Schema[]; readonly allOf?: readonly Schema[] };

/** A schema past its wrappers: the branch that is not null, and an `allOf` read as one. */
function plain(schema: Schema | undefined): Schema {
  if (!schema) return {};
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches && !schema.properties) return { ...plain(branches.find(branch => branch.type !== "null")), ...(schema.title ? { title: schema.title } : {}) };
  return schema.allOf ? schema.allOf.map(plain).reduce((all, one) => ({ ...all, ...one, properties: { ...all.properties, ...one.properties } }), schema) : schema;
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

function fieldsOf(view: ActionView): AbilityField[] {
  const schema = plain(view.action.input_schema as Schema), required = Array.isArray(schema.required) ? schema.required : [];
  const subject = view.action.input_subject?.id;
  // A receiver takes the delivery's own identity (`workflow_content`); the run gives it, so it is not a blank for the person.
  const given = view.action.workflow_content?.role === "receive" ? ["request_id"] : [];
  return Object.entries(schema.properties ?? {}).filter(([name]) => !given.includes(name)).map(([name, raw]) => {
    const field = plain(raw), choices = field.enum?.filter((item): item is string | number | boolean => ["string", "number", "boolean"].includes(typeof item));
    return { name, title: label(name, field), type: typeOf(field), required: required.includes(name), ...(choices?.length ? { choices } : {}), ...(name === subject ? { subject: true as const } : {}) };
  });
}

const DEPTH = 3;
/** The values inside a result, by path: each named part, and for a list of records the same part of every one (`rows[].email`). */
function handedOn(schema: Schema | undefined, path = "", titles: readonly string[] = []): HandedValue[] {
  const here = plain(schema);
  if (titles.length > DEPTH) return [];
  return Object.entries(here.properties ?? {}).flatMap(([name, raw]) => {
    const part = plain(raw), at = path ? `${path}.${name}` : name, title = [...titles, label(name, part)], type = typeOf(part);
    const own: HandedValue = { path: at, title: title.join(" · "), type };
    if (type === "object") return part.properties ? handedOn(part, at, title) : [own];
    return type === "list" && plain(part.items).properties ? [own, ...handedOn(part.items, `${at}[]`, title).map(inner => ({ ...inner, type: "list" as const }))] : [own];
  });
}

const reference = (view: ActionView): ExactActionReference => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
/** Whose object it is, wherever it is installed: the plugin's own identity, or the system provider's. */
export const ownerOf = (view: Pick<ActionView, "provider">): string => view.provider.plugin_id ?? view.provider.provider_id;

/**
 * Whether an action can be a step. The directory decides: it is open to workflows, and it does or reads something for a person. Not a step: a
 * judgment (a judge step names those), opening a page, a listing the platform itself reads (search, files, the composer's menu), Workflows' own
 * actions, and a deletion (the person's decision of 2026-12-21).
 */
export function isAbility(view: ActionView): boolean {
  const { action } = view;
  return action.audiences.includes("workflow") && action.kind !== "judgment" && action.kind !== "navigation" && action.effect !== "destructive"
    && !action.search_source && !action.file_source && !action.composer_source && !action.requires_trusted_decision && ownerOf(view) !== WORKFLOWS_PLUGIN_ID;
}

/** A send is always asked at its own step, so what only says "a workflow does not send by itself" does not make it unavailable. */
export const asksPerson = (view: Pick<ActionView, "action">): boolean => view.action.effect === "external_send";
export function unavailableReason(view: ActionView): string | undefined {
  if (view.availability.available || asksPerson(view) && view.availability.code === "actions.person_required") return undefined;
  return refusalReason(view.availability, "workflows.step.action-unavailable");
}

export function abilityOf(view: ActionView): Ability {
  const reason = unavailableReason(view), job = view.action.background_job;
  return { action: reference(view), title: view.action.title, description: view.action.description, group: view.provider.title, owner: ownerOf(view), effect: view.action.effect,
    subject_kinds: view.action.subject_kinds, fields: fieldsOf(view), gives: job ? [] : handedOn(view.action.output_schema as Schema | undefined),
    available: reason === undefined, ...(reason === undefined ? {} : { reason }) };
}

/** Every ability of the directory. One that starts background work hands on what its status query answers once it is done, so that query's result is listed. */
export function abilitiesOf(directory: readonly ActionView[]): Ability[] {
  return directory.filter(isAbility).map(view => {
    const job = view.action.background_job;
    const status = job && directory.find(row => row.capability_id === job.status.capability_id && row.provider.provider_id === view.provider.provider_id);
    return { ...abilityOf(view), ...(status ? { gives: handedOn(status.action.output_schema as Schema | undefined) } : {}) };
  });
}

export function objectSourcesOf(directory: readonly ActionView[]): ObjectSource[] {
  return directory.flatMap(view => view.action.search_source && ownerOf(view) !== WORKFLOWS_PLUGIN_ID && view.availability.available
    ? [{ action: reference(view), owner: ownerOf(view), group: view.provider.title, kinds: view.action.search_source.kinds.map(({ kind, title }) => ({ kind, title })) }] : []);
}

/** A published rule a judge step can decide by, with the answers it can give. */
export interface JudgeRule { readonly action: ExactActionReference; readonly title: string; readonly description: string; readonly choices: readonly string[]; readonly available: boolean; readonly reason?: string }

export function judgeRulesOf(directory: readonly ActionView[]): JudgeRule[] {
  return directory.flatMap(view => {
    if (view.action.kind !== "judgment" || view.operation !== "command" || !view.action.audiences.includes("workflow")) return [];
    const data = (view.action.output_schema?.properties as Record<string, Schema> | undefined)?.data;
    const choices = data?.properties?.choice?.enum?.filter((value): value is string => typeof value === "string") ?? [];
    if (!choices.length) return [];
    const { availability } = view;
    return [{ action: reference(view), title: view.action.title, description: view.action.description, choices, available: availability.available,
      ...(availability.available ? {} : { reason: refusalReason(availability, "workflows.ready.rule-unavailable") }) }];
  });
}

/** What an AI, review or judge step hands on. */
export const OWN_VALUES: Record<Exclude<WorkflowStep["type"], "ability">, readonly { readonly path: string; readonly key: string; readonly type: ValueType }[]> = {
  ai: [{ path: "title", key: "workflows.value.title", type: "text" }, { path: "text", key: "workflows.value.text", type: "text" }],
  review: [{ path: "text", key: "workflows.value.text", type: "text" }],
  judge: [{ path: "choice", key: "workflows.value.choice", type: "text" }],
};

export type StepGap =
  | { readonly why: "gone" | "off"; readonly reason?: string }
  | { readonly why: "blank"; readonly field: string; readonly title: string }
  | { readonly why: "kind"; readonly field: string; readonly title: string };

/** What an ability step still lacks against the action as it is now: gone or off, a blank to fill, a fixed value of another type. */
export function abilityGap(step: AbilityStep, ability: Ability | undefined): StepGap | undefined {
  if (!ability) return { why: "gone" };
  if (!ability.available) return { why: "off", ...(ability.reason ? { reason: ability.reason } : {}) };
  for (const field of ability.fields) {
    const source = step.input[field.name], fixed = source && !isStepValue(source) && "value" in source ? source.value : undefined;
    if (field.required && (!source || fixed === "" || fixed === null)) return { why: "blank", field: field.name, title: field.title };
    if (fixed === undefined || fixed === null) continue;
    const type = Array.isArray(fixed) ? "list" : typeof fixed === "object" ? "object" : typeof fixed === "string" ? "text" : typeof fixed;
    if (type !== field.type || field.choices && !field.choices.includes(fixed as string)) return { why: "kind", field: field.name, title: field.title };
  }
  const extra = Object.keys(step.input).find(name => !ability.fields.some(field => field.name === name));
  return extra ? { why: "kind", field: extra, title: extra } : undefined;
}

export { isIrreversible, type ActionSchema };
