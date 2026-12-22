import { randomUUID } from "node:crypto";
import type { ActionSchema, IntakeNeed } from "@molis-ai/molis-work-contracts/platform/actions";
import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ContextualDraft, ContextualDraftField } from "@molis-ai/molis-work-contracts/services/contextual";
import { assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutCharacters, cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { screenModelMaterial } from "@molis-ai/molis-work-service-agent-host";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { CONTEXTUAL_DRAFT } from "../agent-definitions/system-prompts.js";
import { hostTextGeneration, type HostTextRequestOptions } from "../host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage } from "../host-complete-text.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

/**
 * Drafting a creation entry's input (quick-create §5, context-program §6): the destination's own input schema is the form,
 * the passage or sentence is the material, and a structured model request fills the text and date fields. Its only tool reads
 * the caller's on-demand materials. Drafting writes no record. Nothing here can lose the person's words: whatever a model does, the draft
 * keeps them, and a model that is absent or failing only means the draft is what needs no model. Nor does it lose the model's
 * answer once it came back (decision 70): a value the destination's schema does not take is kept in its field and named for
 * the person to fix, never dropped with the rest.
 */

/** What a draft is made from, and for which creation entry. Plain data: building it reads nothing and writes nothing. */
export interface DraftTarget {
  readonly intake_id: string;
  readonly item_kind: string;
  /** The destination's name and the button's words, as declared. */
  readonly title: string;
  readonly verb: string;
  readonly describe: string;
  readonly examples: readonly string[];
  /** The top-level field of the input that takes the person's words, when there is one. */
  readonly material_field?: string;
  /** What the entry declares it needs first, in the page's language. */
  readonly needs?: readonly IntakeNeed[];
  readonly input_schema: ActionSchema;
}

export interface DraftMaterial {
  /** The passage or the sentence, exactly as given. */
  readonly text: string;
  /** Where the passage came from; absent for a sentence written on the plugin's own page. */
  readonly source?: {
    readonly kind: string;
    readonly title?: string;
    readonly heading_path?: readonly string[];
    readonly before?: string;
    readonly after?: string;
    /** The title of the object the passage's object belongs to (`SurfaceFocus.belongs_to`). */
    readonly belongs_to?: string;
  };
  /** A sentence the person added to the passage. */
  readonly said?: string;
}

export interface DraftScreen {
  (text: string): { readonly text: string; readonly notes: readonly string[] };
}

export interface Fillable {
  /** The fields a model may fill, as the destination's own schema describes them. */
  readonly shapes: Readonly<Record<string, Record<string, unknown>>>;
  readonly names: readonly string[];
  /** The same fields in the plain form a structured request takes: constraints that only the real schema checks are left out. */
  readonly request: Record<string, unknown>;
}

export interface DraftModel {
  (prompt: string, options: Required<Pick<HostTextRequestOptions, "system" | "structured" | "onContextOverflow">>
    & { readonly timeoutMs: "until-cancelled"; readonly maxOutputTokens: "model-window"; readonly signal: AbortSignal }):
  Promise<{ readonly structured?: unknown; readonly value?: string; readonly configuredModel?: string }>;
}

export interface DraftPorts {
  /** Absent when no text model is configured. */
  readonly generate?: DraftModel;
  /** The drafting instruction as the person left it (设置 › 提示词), read when a model is actually asked. */
  instruction(data: string, signal: AbortSignal): { system: string; beforeDispatch?: HostTextRequestOptions["beforeDispatch"] };
  readonly screen: DraftScreen;
  /** The person's date, `YYYY-MM-DD`: “下周三前” means something only against it. */
  today(): string;
}

export interface DraftInput {
  readonly target: DraftTarget;
  readonly material: DraftMaterial;
  /** Names this draft's request; the creation that follows is idempotent on it. */
  readonly request_id: string;
  /** What the provider computed from the passage without a model (its `prepare`): used as it is unless the person added a sentence. */
  readonly prepared?: { readonly input: Readonly<Record<string, unknown>>; readonly summary?: string; readonly editable?: readonly string[] };
  /** The person asked for their own words as they are: no model is asked. */
  readonly as_written?: boolean;
  /** The provider's own reading is on the page already: a model now reads the passage for what the entry declares it needs. */
  readonly complete?: boolean;
}

/**
 * How much of the neighbourhood goes to a model: only as far as it helps. The passage and the person's sentence go whole
 * (decision 91), as readable materials when they exceed the model's window.
 */
const LIMITS = { title: 200, heading: 120, side: 300, headings: 6 } as const;
/** `id`, `project_id`, `item_ids`: a reference is looked up, never invented. */
const REFERENCE = /(^|_)ids?$/u;
/** Set by the Host from the call, or by the one who creates; never by what a passage says. */
const CONTROL = new Set(["request_id", "idempotency_key", "expected_version", "expected_revision"]);

/** Text, or text-or-nothing (`anyOf` with `null`), without a fixed set of values. */
function textual(shape: unknown): shape is Record<string, unknown> {
  if (!isRecord(shape) || "enum" in shape || "const" in shape || "oneOf" in shape) return false;
  if (Array.isArray(shape.anyOf)) {
    const rest = shape.anyOf.filter(branch => !(isRecord(branch) && branch.type === "null"));
    return rest.length === 1 && shape.anyOf.length === 2 && textual(rest[0]);
  }
  return shape.type === "string";
}

const textList = (shape: unknown): shape is Record<string, unknown> => isRecord(shape) && shape.type === "array" && textual(shape.items);
const fillableShape = (shape: unknown) => textual(shape) || textList(shape);

/** The text a plain field takes: the inner branch when it is text-or-nothing. */
function innerText(shape: Record<string, unknown>): Record<string, unknown> {
  return Array.isArray(shape.anyOf) ? (shape.anyOf.find(branch => !(isRecord(branch) && branch.type === "null")) as Record<string, unknown>) : shape;
}

function requestShape(shape: Record<string, unknown>): Record<string, unknown> {
  const describe = (inner: Record<string, unknown>, own: Record<string, unknown>) => {
    const note = [own.description, inner.description, inner.format].filter((part): part is string => typeof part === "string" && part.trim().length > 0)[0];
    return note ? { description: note } : {};
  };
  if (textList(shape)) {
    const item = innerText(shape.items as Record<string, unknown>);
    return { type: "array", items: { type: "string", ...(typeof item.maxLength === "number" ? { maxLength: item.maxLength } : {}) },
      ...(typeof shape.maxItems === "number" ? { maxItems: shape.maxItems } : {}), ...describe(item, shape) };
  }
  const inner = innerText(shape);
  return { type: "string", ...(typeof inner.maxLength === "number" ? { maxLength: inner.maxLength } : {}), ...describe(inner, shape) };
}

/** What the destination's input lets a draft fill; `skip` names fields filled another way (the material field). */
export function fillableFields(schema: ActionSchema, skip: readonly string[] = []): Fillable {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const names = Object.keys(properties).filter(name => !CONTROL.has(name) && !REFERENCE.test(name) && !skip.includes(name) && fillableShape(properties[name]));
  const shapes = Object.fromEntries(names.map(name => [name, properties[name] as Record<string, unknown>]));
  return { shapes, names, request: { type: "object", properties: Object.fromEntries(names.map(name => [name, requestShape(shapes[name]!)])) } };
}

/** The required fields of the destination's input. */
export const requiredFields = (schema: ActionSchema): string[] => (Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === "string") : []);

/**
 * The material field holds the person's words when it is text or a list of text, always whole (decision 91): a passage longer
 * than the field takes is never cut to fit, the draft names the field for the person to decide (`draftIntake`). Anything shaped
 * differently (a list of source objects) is the provider's own `prepare` to build, not something to guess.
 */
export function materialValue(schema: ActionSchema, field: string | undefined, text: string): unknown {
  const shape = field && isRecord(schema.properties) ? schema.properties[field] : undefined;
  if (textual(shape)) return text;
  if (textList(shape)) return [text];
  return undefined;
}

/**
 * The data a drafting model reads (S-13): every part of it is material, screened for secrets and instruction-shaped text, the
 * neighbourhood cut to a bound, and sent as one JSON object after the registered instruction, never inside it. What screening removed or marked is
 * returned as notes, so the person's receipt can say so.
 */
export function draftData(target: DraftTarget, fields: Readonly<Record<string, unknown>>, material: DraftMaterial, today: string, screen: DraftScreen) {
  const notes = new Set<string>();
  // C-02 (S-13): secrets become placeholders on the outgoing copy only; the draft keeps the original (`kept`).
  const screened = (text: string): string => {
    const result = screen(text);
    for (const note of result.notes) notes.add(note);
    return result.text;
  };
  const clean = (text: string, max: number): string => cutHead(screened(text), max);
  const source = material.source;
  const where = source ? {
    kind: source.kind,
    ...(source.title ? { title: clean(source.title, LIMITS.title) } : {}),
    ...(source.heading_path?.length ? { heading_path: source.heading_path.slice(-LIMITS.headings).map(heading => clean(heading, LIMITS.heading)) } : {}),
    ...(source.before ? { before: clean(source.before, LIMITS.side) } : {}),
    ...(source.after ? { after: clean(source.after, LIMITS.side) } : {}),
    ...(source.belongs_to ? { belongs_to: clean(source.belongs_to, LIMITS.title) } : {}),
  } : undefined;
  const text = screened(material.text), said = material.said ? screened(material.said) : undefined;
  const boundary = "DRAFT_" + randomUUID();
  const data = {
    today,
    destination: { intake_id: target.intake_id, item_kind: target.item_kind, description: target.describe, examples: target.examples },
    fields,
    material: text,
    ...(where ? { source: where } : {}),
    ...(said === undefined ? {} : { addition: said }),
  };
  const onContextOverflow = () => {
    const text_materials: AgentOnDemandTextMaterial[] = [];
    const reference = (material_id: string, title: string, original: string) => {
      text_materials.push({ material_id, title, text: original, delivery: "on-demand" });
      return { material_id };
    };
    const prompt = fencedMaterials({ ...data,
      material: reference("draft-material", "Selected material", text),
      ...(said === undefined ? {} : { addition: reference("draft-addition", "Additional request", said) }),
    }, boundary);
    return { prompt, text_materials };
  };
  return { data: fencedMaterials(data, boundary), notes: [...notes], onContextOverflow };
}

type DraftOutcome = Pick<ContextualDraft, "input" | "basis" | "missing" | "editable" | "form" | "kept" | "notes"> & Partial<Pick<ContextualDraft, "summary" | "said" | "fallback" | "model">>;

/** Whether the destination's own schema takes this one field's value as it is. */
const fitsField = (shape: unknown, name: string, value: unknown): boolean => compileActionSchema({ type: "object", properties: { [name]: shape } })({ [name]: value });

const present = (value: unknown): boolean => value !== undefined && value !== null && !(typeof value === "string" && !value.trim()) && !(Array.isArray(value) && value.length === 0);

/** What needs no model: the provider's computed input, else the material placed in its field, and the request's name. */
function baseInput(input: DraftInput): Record<string, unknown> {
  const { target, material } = input;
  const base: Record<string, unknown> = { ...(input.prepared?.input ?? {}) };
  const properties = isRecord(target.input_schema.properties) ? target.input_schema.properties : {};
  // A prepare offer owns the whole input. It can carry the passage in a structured field instead of the plain text field.
  if (!input.prepared && target.material_field) {
    const value = materialValue(target.input_schema, target.material_field, material.text);
    if (value !== undefined) base[target.material_field] = value;
  }
  const shape = properties.request_id;
  if (isRecord(shape) && !present(base.request_id)) {
    // The schema's maxLength counts characters (the kernel's Ajv counts code points), so cut in whole characters and never past that many.
    const max = typeof shape.maxLength === "number" ? Math.min(160, shape.maxLength) : 160;
    base.request_id = cutCharacters(input.request_id, max);
  }
  return base;
}

/**
 * The fillable fields a model returned, each as it gave it (trimmed). `unfit` names those the destination's own schema does not take
 * as they are: they stay in the draft, not repaired and not dropped, for the person to fix (decision 70).
 */
function returnedFields(returned: Record<string, unknown>, fields: Fillable): { values: Record<string, unknown>; unfit: string[] } {
  const values: Record<string, unknown> = {}, unfit: string[] = [];
  for (const name of fields.names) {
    const raw = returned[name];
    const value = typeof raw === "string" ? raw.trim() : Array.isArray(raw) ? raw.map(item => typeof item === "string" ? item.trim() : item).filter(present) : raw;
    if (!present(value)) continue;
    values[name] = value;
    if (!fitsField(fields.shapes[name], name, value)) unfit.push(name);
  }
  return { values, unfit };
}

/**
 * The answer as the model gave it. One that fits the schema fills its fields; one that does not (out of format or cut off) is kept
 * whole in the first fillable field the provider left empty, named for the person to look at. Nothing is dug out of its text (decision Q7).
 */
function keptAnswer(result: { readonly structured?: unknown; readonly value?: string }, fields: Fillable, base: Record<string, unknown>): { values: Record<string, unknown>; unfit: string[] } {
  if (result.structured !== undefined) return isRecord(result.structured) ? returnedFields(result.structured, fields) : { values: {}, unfit: [] };
  const text = result.value?.trim() ?? "";
  const field = fields.names.find(name => !present(base[name]));
  if (!text || !field) return { values: {}, unfit: [] };
  return { values: { [field]: fields.shapes[field]!.type === "array" ? [text] : text }, unfit: [field] };
}

type Filled = { readonly values: Record<string, unknown>; readonly unfit: readonly string[]; readonly notes: string[]; readonly model?: string } | { readonly failed: NonNullable<ContextualDraft["fallback"]>["reason"]; readonly notes: string[] };

type Asked = { readonly returned: { readonly structured?: unknown; readonly value?: string }; readonly notes: string[]; readonly model?: string } | { readonly failed: NonNullable<ContextualDraft["fallback"]>["reason"]; readonly notes: string[] };

/** One structured request about the material, answered in the shape `request` describes. */
async function askModel(input: DraftInput, request: Record<string, unknown>, ports: DraftPorts, signal: AbortSignal): Promise<Asked> {
  if (!ports.generate) return { failed: "unconfigured", notes: [] };
  const { data, notes, onContextOverflow } = draftData(input.target, request, input.material, ports.today(), ports.screen);
  try {
    // No drafting clock and no drafting number on the reply (SUP-06): the wait ends when the model answers or the person moves on
    // (the signal), and the reply may be as long as the selected model's window allows.
    const result = await ports.generate(data, { ...ports.instruction(data, signal), timeoutMs: "until-cancelled", maxOutputTokens: "model-window",
      structured: { name: "intake_draft", schema: request as never }, onContextOverflow, signal });
    return { returned: result, notes, ...(result.configuredModel ? { model: result.configuredModel } : {}) };
  } catch (error) {
    // The person moved on: nobody waits for this draft, and nothing is returned for it.
    if (signal.aborted) throw error;
    return { failed: "failed", notes };
  }
}

async function fillByModel(input: DraftInput, fields: Fillable, ports: DraftPorts, signal: AbortSignal): Promise<Filled> {
  const asked = await askModel(input, fields.request, ports, signal);
  if ("failed" in asked) return asked;
  const { values, unfit } = keptAnswer(asked.returned, fields, baseInput(input));
  return Object.keys(values).length ? { values, unfit, notes: asked.notes, ...(asked.model ? { model: asked.model } : {}) } : { failed: "invalid", notes: asked.notes };
}

/** What the card says when a model was wanted and not used: the passage is kept either way, and so is a provider's own result. */
const FALLBACK_KEYS = {
  unconfigured: ["workbench.drafting.fallback.unconfigured", "workbench.drafting.fallback.unconfigured-prepared"],
  failed: ["workbench.drafting.fallback.failed", "workbench.drafting.fallback.failed-prepared"],
  invalid: ["workbench.drafting.fallback.invalid", "workbench.drafting.fallback.invalid-prepared"],
} as const;
const fallbackOf = (reason: keyof typeof FALLBACK_KEYS, prepared: boolean) => ({ reason, message: readWorkbenchText(FALLBACK_KEYS[reason][prepared ? 1 : 0]) });

function summaryOf(input: DraftInput, values: Record<string, unknown>, fields: Fillable): string {
  const first = fields.names.map(name => values[name]).find((value): value is string => typeof value === "string" && value.trim().length > 0);
  if (!first) return input.target.verb;
  const text = first.length > 40 ? `${cutHead(first, 39)}…` : first;
  return readWorkbenchText("workbench.drafting.summary", undefined, textArgs({ verb: input.target.verb, text }));
}

/**
 * The draft for one creation entry. A provider's `prepare` is used as it is, with no model, unless the person added a sentence;
 * otherwise a model fills the text and date fields the schema allows. The result is always a draft the person can read and
 * change: a field nobody could fill, one the model filled with a value the destination does not take, or the material field
 * holding a passage longer than it takes, is named in `missing`, and nothing is asked back.
 */
export async function draftIntake(input: DraftInput, ports: DraftPorts, signal: AbortSignal): Promise<DraftOutcome> {
  const { target, material } = input;
  const every = fillableFields(target.input_schema, target.material_field ? [target.material_field] : []);
  const needs = input.complete && input.prepared && !material.said ? target.needs?.map(need => need.field) : undefined;
  const fields = needs ? only(every, needs) : every;
  const base = baseInput(input);
  if (input.as_written) nameByFirstLine(input, base);
  const asked = !input.as_written && (!input.prepared || input.complete || Boolean(material.said)) && fields.names.length > 0;
  const filled = asked ? await fillByModel(input, fields, ports, signal) : undefined;
  return finish(input, fields, base, filled);
}

/**
 * Several Items from one passage (`multiple`): a model lists them, each in the entry's own fields. Without a model, or when the person
 * wants their words as they are, each `part` (a selected block, a line) becomes one, prepared by the provider where it can be.
 */
export async function draftSeveral(input: DraftInput, parts: readonly Pick<DraftInput, "material" | "prepared">[], ports: DraftPorts, signal: AbortSignal): Promise<DraftOutcome[]> {
  const { target } = input, every = fillableFields(target.input_schema);
  // The model fills only what the page shows of each one: what the entry requires (or, when that is no words, where its words go) and
  // what it declares it needs. Nothing is written unseen.
  const mustGive = requiredFields(target.input_schema).filter(name => every.names.includes(name));
  const lead = mustGive.some(name => !isDate(every.shapes[name]!)) ? mustGive : [...mustGive, target.material_field && every.names.includes(target.material_field) ? target.material_field : every.names[0] ?? ""];
  const fields = only(every, [...lead, ...(target.needs ?? []).map(need => need.field)]);
  const named = (index: number) => ({ ...input, request_id: `${input.request_id}:${index + 1}`, prepared: unnamed(input.prepared) });
  const required = requiredFields(target.input_schema).filter(name => fields.names.includes(name));
  const request = { type: "object", required: ["items"], properties: { items: { type: "array",
    description: "One entry per separate thing in the material, in its order. Do not merge or repeat them.", items: { ...fields.request, ...(required.length ? { required } : {}) } } } };
  const asked = input.as_written ? undefined : await askModel(input, request, ports, signal);
  const listed = asked && "returned" in asked && isRecord(asked.returned.structured) && Array.isArray(asked.returned.structured.items) ? asked.returned.structured.items.filter(isRecord) : [];
  // One the model left blank is no thing at all; with nothing else listed, the person's own words stand.
  const items = listed.map(item => returnedFields(item, fields)).filter(filled => Object.keys(filled.values).length);
  if (asked && items.length) {
    const model = "model" in asked ? asked.model : undefined;
    return items.map((filled, index) => {
      // What belongs to the whole passage (its source) stays on each; the words are the model's own for that one thing.
      const base = Object.fromEntries(Object.entries(baseInput(named(index))).filter(([name]) => !every.names.includes(name)));
      return finish({ ...named(index), prepared: undefined }, fields, base, { ...filled, notes: asked.notes, ...(model ? { model } : {}) });
    });
  }
  const reason = asked && ("failed" in asked ? asked.failed : "invalid"), notes = asked?.notes ?? [];
  return Promise.all(parts.map(async (part, index) => {
    const outcome = await draftIntake({ ...named(index), material: part.material, prepared: unnamed(part.prepared), as_written: true }, ports, signal);
    return reason ? { ...outcome, notes, fallback: fallbackOf(reason, Boolean(part.prepared)) } : outcome;
  }));
}

/** A provider's reading without the request it was asked under: each of several is a request of its own, or the owner would make one and give it back again. */
function unnamed(prepared: DraftInput["prepared"]): DraftInput["prepared"] {
  if (!prepared) return undefined;
  const { request_id: _request, ...input } = prepared.input;
  return { ...prepared, input };
}

function only(fields: Fillable, names: readonly string[]): Fillable {
  const kept = fields.names.filter(name => names.includes(name));
  const pick = <T>(from: Readonly<Record<string, T>>) => Object.fromEntries(kept.map(name => [name, from[name]!]));
  return { names: kept, shapes: pick(fields.shapes), request: { ...fields.request, properties: pick(fields.request.properties as Record<string, unknown>) } };
}

/** Made from the person's own words with no model: the first line names it when the entry requires one text field nothing filled. */
function nameByFirstLine(input: DraftInput, base: Record<string, unknown>): void {
  const properties = isRecord(input.target.input_schema.properties) ? input.target.input_schema.properties : {};
  const open = requiredFields(input.target.input_schema).filter(name => !present(base[name]) && !CONTROL.has(name) && !REFERENCE.test(name) && textual(properties[name]));
  const line = input.material.text.split("\n").map(part => part.trim()).find(Boolean);
  if (open.length === 1 && line) base[open[0]!] = line;
}

const isDate = (shape: Record<string, unknown>): boolean => innerText(shape).format === "date";

/**
 * What the page shows of a draft: the words that name it first, then each declared need, then whatever else is missing. A field the
 * platform has no words for (a missing one its owner did not declare) shows the schema's own title.
 */
function draftForm(target: DraftTarget, input: Readonly<Record<string, unknown>>, missing: readonly string[], editable: readonly string[]): ContextualDraftField[] {
  const properties = isRecord(target.input_schema.properties) ? target.input_schema.properties : {};
  const needs = new Map((target.needs ?? []).map(need => [need.field, need]));
  const plain = Object.keys(properties).filter(name => textual(properties[name]) && !CONTROL.has(name) && !REFERENCE.test(name));
  // What a provider prepared holds the words where it put them (a title and a body): the field it fills comes before the one a plain passage goes to.
  const worded = plain.filter(name => !isDate(properties[name] as Record<string, unknown>));
  const first = requiredFields(target.input_schema).find(name => worded.includes(name)) ?? editable.find(name => worded.includes(name) && present(input[name]))
    ?? (target.material_field && worded.includes(target.material_field) ? target.material_field : worded[0] ?? plain[0]);
  const required = new Set(requiredFields(target.input_schema));
  return [...new Set([...(first ? [first] : []), ...needs.keys(), ...missing])].filter(name => !CONTROL.has(name)).map((field): ContextualDraftField => {
    const need = needs.get(field), shape = isRecord(properties[field]) ? properties[field] : {}, value = input[field];
    return { field, label: need?.title ?? (typeof shape.title === "string" ? shape.title : field),
      kind: need?.item_kind ? "object" : textual(shape) && isDate(shape) ? "date" : field === target.material_field ? "text" : "line",
      value: typeof value === "string" ? value : "", state: missing.includes(field) ? "missing" : present(value) ? "ready" : "blank",
      ...(required.has(field) ? { required: true as const } : {}),
      ...(need?.blank ? { blank: need.blank } : {}), ...(need?.item_kind ? { item_kind: need.item_kind } : {}) };
  });
}

/** The draft of what the provider, the Host and the model filled, with what is still to be given or fixed named. */
function finish(input: DraftInput, fields: Fillable, base: Readonly<Record<string, unknown>>, filled: Filled | undefined): DraftOutcome {
  const { target, material } = input;
  const values = filled && "values" in filled ? filled.values : {};
  const merged: Record<string, unknown> = { ...base, ...values };
  const fallback = filled && "failed" in filled ? fallbackOf(filled.failed, Boolean(input.prepared)) : undefined;
  // What the person still has to give or fix before it is created: required fields nobody filled, and the model's values the
  // destination does not take as they are. Those are kept and named, so the draft goes to a card and is never created as it stands.
  const toFix = new Set(filled && "unfit" in filled ? filled.unfit : []);
  // The passage the Host placed is whole (decision 91): longer than its field takes, it is named for the person to shorten or move, never cut.
  const placed = !input.prepared && target.material_field && target.material_field in base ? target.material_field : undefined;
  if (placed && isRecord(target.input_schema.properties) && !fitsField(target.input_schema.properties[placed], placed, base[placed])) toFix.add(placed);
  if (Object.keys(values).length && !toFix.size && !requiredFields(target.input_schema).some(name => !present(merged[name]))) {
    // The fields fit one by one but not together (a rule across fields): every field the model filled is the person's to check.
    try { assertActionInput(target.input_schema, merged); }
    catch { for (const name of Object.keys(values)) toFix.add(name); }
  }
  const missing = [...new Set([...requiredFields(target.input_schema).filter(name => !present(merged[name])), ...toFix])];
  const modelWorked = Object.keys(values).length > 0 && !fallback;
  const basis: ContextualDraft["basis"] = modelWorked ? "model" : input.prepared ? "prepared" : "rules";
  const editable = [...new Set([...(input.prepared?.editable ?? []), ...fields.names])];
  return { input: merged, basis, missing, editable, form: draftForm(target, merged, missing, editable), kept: material.text, notes: filled?.notes ?? [],
    summary: modelWorked || !input.prepared?.summary ? summaryOf(input, merged, fields) : input.prepared.summary,
    ...(material.said ? { said: material.said } : {}), ...(fallback ? { fallback } : {}), ...(modelWorked && filled && "model" in filled && filled.model ? { model: filled.model } : {}) };
}

const CALLER = "contextual.draft";
/** The person's date as `YYYY-MM-DD`, in their own time zone. */
const localDate = (): string => formatLocalDate(new Date());

/**
 * What drafting uses in this Home: its configured text model, the drafting instruction as the person left it (设置 › 提示词), and the
 * same screening as every other material that reaches a model. Without a Home there is no model and the drafts are what needs none,
 * so a test or a bare process never reaches for the real Home's connection.
 */
export function draftPorts(home: string | undefined): DraftPorts {
  const generate = home ? hostTextGeneration({ homeDirectory: home }) : undefined;
  return { ...(generate ? { generate } : {}), instruction: (data, signal) => {
    if (!home) throw new Error("drafting with a model needs a Home");
    const onReceipt = observeHostTextUsage(home, hostTextOrigin(), CONTEXTUAL_DRAFT.prompt_id);
    return promptRequest(materialPrompt(home, CONTEXTUAL_DRAFT, data, CALLER), { signal, ...(onReceipt ? { onReceipt } : {}) });
  }, screen: screenModelMaterial, today: localDate };
}
