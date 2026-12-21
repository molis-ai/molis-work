import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { ContextualDraft } from "@molis-ai/molis-work-contracts/services/contextual";
import { assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";
import type { HostTextRequestOptions } from "../host-complete-text.js";
import { draftData, type DraftMaterial, type DraftScreen, type DraftTarget } from "./draft-data.js";
import { cutCharacters, cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { fillableFields, materialValue, requiredFields, type Fillable } from "./fields.js";

/**
 * Drafting a creation entry's input (quick-create §5, context-program §6): the destination's own input schema is the form,
 * the passage or sentence is the material, and a structured model request fills the text and date fields. Its only tool reads
 * the caller's on-demand materials. Drafting writes no record. Nothing here can lose the person's words: whatever a model does, the draft
 * keeps them, and a model that is absent or failing only means the draft is what needs no model. Nor does it lose the model's
 * answer once it came back (decision 70): a value the destination's schema does not take is kept in its field and named for
 * the person to fix, never dropped with the rest.
 */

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
}

type DraftOutcome = Pick<ContextualDraft, "input" | "basis" | "missing" | "editable" | "kept" | "notes"> & Partial<Pick<ContextualDraft, "summary" | "said" | "fallback" | "model">>;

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

async function fillByModel(input: DraftInput, fields: Fillable, ports: DraftPorts, signal: AbortSignal): Promise<Filled> {
  if (!ports.generate) return { failed: "unconfigured", notes: [] };
  const { data, notes, onContextOverflow } = draftData(input.target, fields.request, input.material, ports.today(), ports.screen);
  let returned: { readonly structured?: unknown; readonly value?: string } | undefined, model: string | undefined;
  try {
    // No drafting clock and no drafting number on the reply (SUP-06): the wait ends when the model answers or the person moves on
    // (the signal), and the reply may be as long as the selected model's window allows.
    const result = await ports.generate(data, { ...ports.instruction(data, signal), timeoutMs: "until-cancelled", maxOutputTokens: "model-window",
      structured: { name: "intake_draft", schema: fields.request as never }, onContextOverflow, signal });
    returned = result; model = result.configuredModel;
  } catch (error) {
    // The person moved on: nobody waits for this draft, and nothing is returned for it.
    if (signal.aborted) throw error;
    return { failed: "failed", notes };
  }
  const { values, unfit } = keptAnswer(returned ?? {}, fields, baseInput(input));
  return Object.keys(values).length ? { values, unfit, notes, ...(model ? { model } : {}) } : { failed: "invalid", notes };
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
  const fields = fillableFields(target.input_schema, target.material_field ? [target.material_field] : []);
  const base = baseInput(input);
  const asked = (!input.prepared || Boolean(material.said)) && fields.names.length > 0;
  const filled = asked ? await fillByModel(input, fields, ports, signal) : undefined;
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
  return { input: merged, basis, missing, editable, kept: material.text, notes: filled?.notes ?? [],
    summary: modelWorked || !input.prepared?.summary ? summaryOf(input, merged, fields) : input.prepared.summary,
    ...(material.said ? { said: material.said } : {}), ...(fallback ? { fallback } : {}), ...(modelWorked && filled && "model" in filled && filled.model ? { model: filled.model } : {}) };
}
