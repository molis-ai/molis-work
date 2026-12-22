import type { EntityRef, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { workflowsErrors } from "./errors.js";

/** What a workflow is made of: steps in order, each one a thing to do. Pure data rules, no storage, network or other plugin. */

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** A value an earlier step handed on: `path` is a dot path in that step's result, `name[]` going through a list; empty, the whole result. */
export interface StepValue { readonly step: string; readonly path: string }
/** Where one blank of a step is filled from: a fixed value, an earlier step's result, or words with results written in between. */
export type ValueSource = { readonly value: JsonValue } | StepValue | { readonly text: readonly (string | StepValue)[] };

interface StepBase { readonly step_id: string }
/** Something a plugin can do: any action it opens to workflows. `subject` is the object the person picked, for showing and opening it. */
export interface AbilityStep extends StepBase {
  readonly type: "ability";
  readonly action: ExactActionReference;
  /** The action's and its provider's names when it was picked, shown while the plugin is off or gone. */
  readonly title: string;
  readonly group: string;
  readonly subject?: EntityRef & { readonly title: string };
  readonly input: Readonly<Record<string, ValueSource>>;
}
/** Written by the model from what earlier steps handed on. Its result is `{ title, text }`. */
export interface AiStep extends StepBase { readonly type: "ai"; readonly instructions: string; readonly uses: readonly StepValue[] }
export const TEST_OPERATORS = ["empty", "not_empty", "equals", "contains", "at_least", "at_most"] as const;
export type TestOperator = (typeof TEST_OPERATORS)[number];
/** Decides whether the run goes on: by a published judgment rule and the answers that let it through, or by a plain comparison. */
export interface JudgeStep extends StepBase {
  readonly type: "judge";
  readonly uses: readonly StepValue[];
  readonly rule?: ExactActionReference & { readonly title: string };
  readonly pass?: readonly string[];
  readonly test?: { readonly operator: TestOperator; readonly than?: string | number };
}
/** Stops for the person to read, and change, what a step wrote. Its result is `{ text }`, as the person left it. */
export interface ReviewStep extends StepBase { readonly type: "review"; readonly uses: readonly StepValue[] }
export type WorkflowStep = AbilityStep | AiStep | JudgeStep | ReviewStep;

export const isStepValue = (source: ValueSource | string): source is StepValue => typeof source === "object" && "step" in source;

/** Every earlier result a step reads, in the order it names them. */
export function valuesOf(step: WorkflowStep): readonly StepValue[] {
  if (step.type !== "ability") return step.uses;
  return Object.values(step.input).flatMap(source => isStepValue(source) ? [source] : "text" in source ? source.text.filter(isStepValue) : []);
}

/**
 * What stands behind a result a step reads: the step that hands it on is gone, or now comes after it. The editor says so under the step, and
 * a run does not start on it.
 */
export function brokenValue(steps: readonly WorkflowStep[], index: number): { readonly value: StepValue; readonly why: "gone" | "later" } | undefined {
  for (const value of valuesOf(steps[index]!)) {
    const at = steps.findIndex(step => step.step_id === value.step);
    if (at < 0) return { value, why: "gone" };
    if (at >= index) return { value, why: "later" };
  }
  return undefined;
}

// ── Reading a value ──

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The value at a path of a step's result; `undefined` when the result has none there. `rows[].email` is the `email` of every row that has one. */
export function valueAt(result: unknown, path: string): unknown {
  if (!path) return result;
  const [head, ...rest] = path.split(".");
  const list = head!.endsWith("[]"), name = list ? head!.slice(0, -2) : head!;
  const found = name === "" ? result : record(result) && Object.hasOwn(result, name) ? result[name] : undefined;
  if (!list) return rest.length ? valueAt(found, rest.join(".")) : found;
  if (!Array.isArray(found)) return undefined;
  return rest.length ? found.map(item => valueAt(item, rest.join("."))).filter(item => item !== undefined && item !== null) : found;
}

/** A value as words, where words are wanted: a list of plain values reads as one line of them, anything with parts as its JSON. */
export function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every(item => !record(item) && !Array.isArray(item))) return value.map(asText).filter(Boolean).join(", ");
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

export type StepResults = (step: string) => unknown;

export function readValue(value: StepValue, results: StepResults): unknown { return valueAt(results(value.step), value.path); }

/** One blank, filled. A blank that wants words gets words; any other keeps the value's own type, which the action's own schema then checks. */
export function fillValue(source: ValueSource, results: StepResults, wantsText: boolean): unknown {
  if ("text" in source) return source.text.map(part => typeof part === "string" ? part : asText(readValue(part, results))).join("");
  const value = isStepValue(source) ? readValue(source, results) : source.value;
  return wantsText && value !== undefined && value !== null ? asText(value) : value;
}

/** The plain comparison of a judge step on the first thing it reads. Numbers compare as numbers, everything else as words. */
export function passesTest(test: NonNullable<JudgeStep["test"]>, value: unknown): boolean {
  const empty = value === undefined || value === null || value === "" || Array.isArray(value) && !value.length || record(value) && !Object.keys(value).length;
  if (test.operator === "empty") return empty;
  if (test.operator === "not_empty") return !empty;
  const than = test.than ?? "";
  if (test.operator === "contains") return Array.isArray(value) ? value.some(item => asText(item) === String(than)) : asText(value).includes(String(than));
  if (test.operator === "equals") return asText(value) === String(than);
  // How many there are is what a list is compared by.
  const left = Array.isArray(value) ? value.length : typeof value === "number" ? value : asText(value).trim() ? Number(value) : NaN, right = Number(than);
  if (Number.isNaN(left) || Number.isNaN(right)) return false;
  return test.operator === "at_least" ? left >= right : left <= right;
}

// ── Reading a saved or received workflow ──

const refuse = (message: string): never => { throw workflowsErrors.invalid(message, { key: "common.error.invalid" }); };
const words = (value: unknown): string => typeof value === "string" ? value : "";
const STEP_ID = /^[A-Za-z0-9-]{8,64}$/;
const PATH = /^$|^(?:[^.[\]]+(?:\[\])?|\[\])(?:\.[^.[\]]+(?:\[\])?)*$/;

function parseStepValue(raw: Record<string, unknown>): StepValue {
  if (!STEP_ID.test(words(raw.step)) || typeof raw.path !== "string" || !PATH.test(raw.path)) refuse("Malformed step value");
  return { step: raw.step as string, path: raw.path as string };
}

const isJson = (value: unknown): value is JsonValue => value === null || ["string", "boolean"].includes(typeof value) || typeof value === "number" && Number.isFinite(value)
  || Array.isArray(value) && value.every(isJson) || record(value) && Object.values(value).every(isJson);

function parseSource(raw: unknown): ValueSource {
  if (!record(raw)) return refuse("Malformed value source");
  if ("step" in raw) return parseStepValue(raw);
  if (Array.isArray(raw.text)) return { text: raw.text.map(part => typeof part === "string" ? part : record(part) ? parseStepValue(part) : refuse("Malformed text part")) };
  return "value" in raw && isJson(raw.value) ? { value: raw.value } : refuse("Malformed value source");
}

function parseReference(raw: unknown): ExactActionReference {
  if (!record(raw) || !words(raw.capability_id).trim() || !words(raw.provider_id).trim()) return refuse("Malformed action reference");
  return { capability_id: raw.capability_id as string, provider_id: raw.provider_id as string };
}

function parseSubject(raw: unknown): AbilityStep["subject"] {
  if (raw === undefined || raw === null) return undefined;
  if (!record(raw) || ![raw.owner, raw.kind, raw.id].every(part => words(part).trim())) return refuse("Malformed object reference");
  return { owner: raw.owner as string, kind: raw.kind as string, id: raw.id as string, title: words(raw.title) };
}

function parseTest(raw: unknown): JudgeStep["test"] {
  if (raw === undefined || raw === null) return undefined;
  if (!record(raw) || !TEST_OPERATORS.includes(raw.operator as TestOperator)) return refuse("Unknown comparison");
  return { operator: raw.operator as TestOperator, ...(["string", "number"].includes(typeof raw.than) ? { than: raw.than as string | number } : {}) };
}

/**
 * One step from input. Its shape is refused when it is not one; what is still unfinished (no instructions yet, a blank not filled, a result
 * whose step moved) is kept: a draft saves as it is, and only running it asks for the rest.
 */
export function parseStep(value: unknown): WorkflowStep {
  if (!record(value)) return refuse("Malformed step");
  const step_id = STEP_ID.test(words(value.step_id)) ? value.step_id as string : crypto.randomUUID();
  if (value.type === "ability") {
    if (!record(value.input)) return refuse("Malformed step input");
    const action = parseReference(value.action), subject = parseSubject(value.subject);
    return { step_id, type: "ability", action, title: words(value.title).trim() || action.capability_id, group: words(value.group).trim(), ...(subject ? { subject } : {}),
      input: Object.fromEntries(Object.entries(value.input).map(([name, source]) => [name, parseSource(source)])) };
  }
  const uses = Array.isArray(value.uses) ? value.uses.map(use => record(use) ? parseStepValue(use) : refuse("Malformed step value")) : [];
  if (value.type === "ai") return { step_id, type: "ai", instructions: words(value.instructions), uses };
  if (value.type === "review") return { step_id, type: "review", uses };
  if (value.type !== "judge") return refuse("Unknown step type");
  const rule = record(value.rule) ? { ...parseReference(value.rule), title: words(value.rule.title) } : undefined, test = parseTest(value.test);
  if (rule && test) return refuse("A judge step decides by a rule or by a comparison");
  const pass = Array.isArray(value.pass) ? [...new Set(value.pass.filter((choice): choice is string => typeof choice === "string" && !!choice))] : [];
  return { step_id, type: "judge", uses, ...(rule ? { rule, pass } : {}), ...(test ? { test } : {}) };
}

export function parseSteps(value: unknown): WorkflowStep[] {
  const steps = Array.isArray(value) ? value.map(parseStep) : refuse("Workflow steps must be a list");
  if (new Set(steps.map(step => step.step_id)).size !== steps.length) refuse("Step identities repeat");
  return steps;
}

/** The steps under ids of their own (a copy, a published version opened again), every result still read from the step it was read from. */
export function withFreshIds(steps: readonly WorkflowStep[]): WorkflowStep[] {
  const ids = new Map(steps.map(step => [step.step_id, crypto.randomUUID() as string]));
  const value = (one: StepValue): StepValue => ({ ...one, step: ids.get(one.step) ?? one.step });
  const source = (one: ValueSource): ValueSource => isStepValue(one) ? value(one) : "text" in one ? { text: one.text.map(part => typeof part === "string" ? part : value(part)) } : one;
  return steps.map(step => step.type === "ability"
    ? { ...step, step_id: ids.get(step.step_id)!, input: Object.fromEntries(Object.entries(step.input).map(([name, one]) => [name, source(one)])) }
    : { ...step, step_id: ids.get(step.step_id)!, uses: step.uses.map(value) });
}
