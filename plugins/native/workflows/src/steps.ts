import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseCharacterChoiceRef } from "@molis-ai/molis-work-contracts/modules/character-refs";
import { isTimeZone, recurrenceProblem } from "@molis-ai/molis-work-plugin-sdk";
import { workflowsErrors } from "./errors.js";
import { asText, isStepValue, record, valueAt, TEST_ANSWERS, TEST_OPERATORS, type AbilityStep, type AiStep, type EachStep, type JsonValue, type JudgePath, type JudgeStep, type StepValue, type TestOperator, type ValueSource, type WorkflowStart, type WorkflowStep } from "./shape.js";
import { flatSteps, listsAround, stepsBefore } from "./tree.js";

/** The rules of a workflow's steps: reading a value, comparing it, and reading a saved or received workflow. No storage, network or other plugin. */

export * from "./shape.js";
export * from "./tree.js";

/** Every earlier result a step reads, in the order it names them. */
export function valuesOf(step: WorkflowStep): readonly StepValue[] {
  if (step.type !== "ability") return step.uses;
  return Object.values(step.input).flatMap(source => isStepValue(source) ? [source] : "text" in source ? source.text.filter(isStepValue) : []);
}

/**
 * What stands behind a result a step reads: the step that hands it on is gone, now comes after it, or stands apart on a path that may not be
 * taken. The editor says so under the step, and a run does not start on it.
 */
export function brokenValue(steps: readonly WorkflowStep[], step: WorkflowStep): { readonly value: StepValue; readonly why: "gone" | "later" | "apart" } | undefined {
  const before = stepsBefore(steps, step.step_id) ?? [], around = listsAround(steps, step.step_id);
  for (const value of valuesOf(step)) {
    const from = before.find(one => one.step_id === value.step);
    // The thing at hand is only there inside, and how many went which way only after.
    if (from?.type === "each" && around.includes(from.steps) !== /^item(?:\.|$)/u.test(value.path)) return { value, why: "apart" };
    if (from) continue;
    // Moving it up helps only where both stand in one list, or the reader stands inside a later part of that list.
    return { value, why: !flatSteps(steps).some(one => one.step_id === value.step) ? "gone" : around.some(list => list.some(one => one.step_id === value.step)) ? "later" : "apart" };
  }
  return undefined;
}

// ── Reading a value ──

export type StepResults = (step: string) => unknown;

export function readValue(value: StepValue, results: StepResults): unknown { return valueAt(results(value.step), value.path); }

/** One blank, filled. A blank that wants words gets words; any other keeps the value's own type, which the action's own schema then checks. */
export function fillValue(source: ValueSource, results: StepResults, wantsText: boolean): unknown {
  if ("text" in source) return source.text.map(part => typeof part === "string" ? part : asText(readValue(part, results))).join("");
  const value = isStepValue(source) ? readValue(source, results) : source.value;
  return wantsText && value !== undefined && value !== null ? asText(value) : value;
}

type Comparison = NonNullable<JudgeStep["test"]>;
const numberOfValue = (value: unknown) => typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN;

/** A comparison the editor has not finished must not silently become a comparison with zero or an empty string. */
export function comparisonGap(test: Comparison): "number" | "text" | undefined {
  if (test.operator === "empty" || test.operator === "not_empty") return;
  if (test.operator === "at_least" || test.operator === "at_most") return Number.isFinite(numberOfValue(test.than)) ? undefined : "number";
  return String(test.than ?? "").trim() ? undefined : "text";
}

/** The plain comparison of a judge step on the first thing it reads. Numbers compare as numbers, everything else as words. */
export function passesTest(test: NonNullable<JudgeStep["test"]>, value: unknown): boolean {
  const empty = value === undefined || value === null || value === "" || Array.isArray(value) && !value.length || record(value) && !Object.keys(value).length;
  if (test.operator === "empty") return empty;
  if (test.operator === "not_empty") return !empty;
  if (comparisonGap(test)) return false;
  const than = test.than;
  if (test.operator === "contains") return Array.isArray(value) ? value.some(item => asText(item) === String(than)) : asText(value).includes(String(than));
  if (test.operator === "equals") return asText(value) === String(than);
  // How many there are is what a list is compared by.
  const left = Array.isArray(value) ? value.length : numberOfValue(value), right = numberOfValue(than);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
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
  return "value" in raw && isJson(raw.value) ? { value: raw.value, ...(words(raw.label) ? { label: words(raw.label) } : {}) } : refuse("Malformed value source");
}

/** When a workflow is to start by itself, from input. A rule that can never come round is refused like any other shape that is not one. */
export function parseStart(raw: unknown): WorkflowStart {
  if (!record(raw)) return refuse("Malformed start");
  const watch = parseWatch(raw.watch);
  if (raw.time === undefined || raw.time === null) return watch;
  const time = raw.time as NonNullable<WorkflowStart["time"]>;
  if (!record(raw.time) || !record(raw.time.rule) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(words(raw.time.time)) || recurrenceProblem(time.rule, time.start) || time.time_zone !== null && !isTimeZone(time.time_zone)) return refuse("Repeat rule cannot be used");
  return { time: { rule: time.rule, start: time.start, time: time.time, time_zone: time.time_zone }, ...watch };
}
function parseWatch(raw: unknown): Pick<WorkflowStart, "watch"> {
  if (raw === undefined || raw === null) return {};
  if (!record(raw) || ![raw.owner, raw.kind, raw.id].every(part => words(part).trim())) return refuse("Malformed watched object");
  return { watch: { owner: words(raw.owner), kind: words(raw.kind), id: words(raw.id), title: words(raw.title) } };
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

function parseRole(raw: Record<string, unknown>): NonNullable<AiStep["role"]> {
  const title = words(raw.title);
  if ((raw.ref === undefined || raw.ref === null) && title.trim()) return { title };
  const ref = record(raw.ref) ? raw.ref : {};
  if (ref.kind === "assistant") return { ref: { kind: "assistant" }, title };
  return { ref: parseCharacterChoiceRef(ref) ?? refuse("Malformed role"), title };
}

const PART_ID = /^part_[a-z0-9]{1,24}$/;
const parsePart = (raw: unknown) => record(raw) && PART_ID.test(words(raw.id)) && words(raw.title).trim() ? { id: raw.id as string, title: words(raw.title).trim() } : refuse("Malformed part of a step");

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
  if (value.type === "ai") {
    if (value.how !== undefined && value.how !== "write" && value.how !== "work") return refuse("Unknown AI execution mode");
    if (value.role != null && !record(value.role)) return refuse("Malformed role");
    const role = record(value.role) ? parseRole(value.role) : undefined, parts = Array.isArray(value.parts) ? value.parts.map(parsePart) : [];
    if (new Set(parts.map(part => part.id)).size !== parts.length) return refuse("Parts of a step repeat");
    return { step_id, type: "ai", how: value.how === "work" ? "work" : "write", instructions: words(value.instructions), uses, ...(role ? { role } : {}), ...(parts.length ? { parts } : {}) };
  }
  if (value.type === "each") return parseEach(step_id, uses, value);
  if (value.type === "review") return { step_id, type: "review", uses };
  if (value.type !== "judge") return refuse("Unknown step type");
  const rule = record(value.rule) ? { ...parseReference(value.rule), title: words(value.rule.title) } : undefined, test = parseTest(value.test);
  if (rule && test) return refuse("A judge step decides by a rule or by a comparison");
  const pass = answersIn(value.pass), paths = value.paths === undefined || value.paths === null ? undefined : parsePaths(value.paths, !!test);
  if (paths && pass.length) return refuse("A judge step lets answers through or gives each its path, not both");
  if (!paths && value.otherwise === "show") return refuse("Only a judge step with paths can stop to show an answer");
  return { step_id, type: "judge", uses, ...(rule ? { rule, ...(paths ? {} : { pass }) } : {}), ...(test ? { test } : {}), ...(paths ? { paths } : {}), ...(value.otherwise === "show" ? { otherwise: "show" as const } : {}) };
}

function parseEach(step_id: string, uses: readonly StepValue[], value: Record<string, unknown>): EachStep {
  if (uses.length > 1) return refuse("A step done for each thing goes through one list");
  if (value.steps !== undefined && !Array.isArray(value.steps)) return refuse("Malformed step done for each thing");
  return { step_id, type: "each", uses, ...(value.all === true ? { all: true as const } : {}), steps: ((value.steps ?? []) as unknown[]).map(parseStep) };
}

const answersIn = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((answer): answer is string => typeof answer === "string" && !!answer))] : [];
/** The ways on from a judge step. An answer takes one of them; one whose answers are not chosen yet is kept, and only running asks for them. */
function parsePaths(value: unknown, compares: boolean): JudgePath[] {
  if (!Array.isArray(value) || !value.length) return refuse("The paths of a judge step must be a list with at least one path");
  const paths = value.map((raw): JudgePath => record(raw) && (raw.steps === undefined || Array.isArray(raw.steps))
    ? { path_id: STEP_ID.test(words(raw.path_id)) ? raw.path_id as string : crypto.randomUUID(), when: answersIn(raw.when), steps: (raw.steps ?? []).map(parseStep) } : refuse("Malformed path of a judge step"));
  const answers = paths.flatMap(path => path.when);
  if (new Set(answers).size !== answers.length) return refuse("An answer takes one path");
  if (compares && answers.some(answer => !(TEST_ANSWERS as readonly string[]).includes(answer))) return refuse("A comparison answers yes or no");
  return paths;
}

export function parseSteps(value: unknown): WorkflowStep[] {
  const steps = Array.isArray(value) ? value.map(parseStep) : refuse("Workflow steps must be a list");
  const all = flatSteps(steps), ids = [...all.map(step => step.step_id), ...all.flatMap(step => step.type === "judge" ? (step.paths ?? []).map(path => path.path_id) : [])];
  if (new Set(ids).size !== ids.length) refuse("Step identities repeat");
  if (all.some(step => step.type === "each" && !steps.includes(step))) refuse("A step done for each thing stands in the workflow's own list, not inside another step");
  return steps;
}

/** The steps under ids of their own (a copy, a published version opened again), every result still read from the step it was read from. */
export function withFreshIds(steps: readonly WorkflowStep[], fresh_id: () => string = () => crypto.randomUUID()): WorkflowStep[] {
  const ids = new Map(flatSteps(steps).map(step => [step.step_id, fresh_id()]));
  const value = (one: StepValue): StepValue => ({ ...one, step: ids.get(one.step) ?? one.step });
  const source = (one: ValueSource): ValueSource => isStepValue(one) ? value(one) : "text" in one ? { text: one.text.map(part => typeof part === "string" ? part : value(part)) } : one;
  const fresh = (list: readonly WorkflowStep[]): WorkflowStep[] => list.map(step => {
    const step_id = ids.get(step.step_id)!;
    if (step.type === "ability") return { ...step, step_id, input: Object.fromEntries(Object.entries(step.input).map(([name, one]) => [name, source(one)])) };
    const uses = step.uses.map(value);
    if (step.type === "each") return { ...step, step_id, uses, steps: fresh(step.steps) };
    return step.type === "judge" && step.paths ? { ...step, step_id, uses, paths: step.paths.map(path => ({ ...path, path_id: fresh_id(), steps: fresh(path.steps) })) } : { ...step, step_id, uses };
  });
  return fresh(steps);
}
