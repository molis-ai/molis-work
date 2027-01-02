import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { AgentExecutionStep } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { codingErrors } from "./words.js";

// What a plan is, what the person may change of it, and what of it a round runs. Shared by the server, the page and the sync checks.

export interface CodingPlanOption { label: string; detail?: string }

/** Something only the person can settle, kept under the step it decides. */
export interface CodingPlanQuestion {
  /** `ask-N`. */
  id: string;
  text: string;
  why?: string;
  options: CodingPlanOption[];
  /** The option (by position) the AI would take. Absent: it would not choose for the person, and the plan stops there to ask. */
  recommended?: number;
  /** An option by position, or the person's own words. Absent: they have not said. */
  answer?: { option: number } | { words: string };
}

/** Where a step touches the code. Only the place is kept: what stands there is read when it is shown, and never leaves the computer with the plan. */
export interface CodingPlanCode {
  path: string;
  /** Lines counted from 1, both included. Absent: the whole file, or one that is still to be written. */
  from?: number;
  to?: number;
  /** Roughly what would stand there instead, as the AI sketched it; empty text takes the lines out. */
  instead?: string;
  /** Of those lines as they were when the plan was written: another digest now says the code has changed since. */
  digest?: string;
}

export interface CodingPlanStep {
  /** `step-N`: a name, not a position. It stays with the step however the plan is changed, and no other step of the plan gets it. */
  id: string;
  title: string;
  acceptance?: string;
  /** The earlier steps it waits for. Absent: the one before it; empty: none. */
  after?: string[];
  code?: CodingPlanCode[];
  questions?: CodingPlanQuestion[];
  /** The person left it out. */
  skipped?: true;
  /** The person added it. */
  by?: "person";
  /** The person changed its words or its place. */
  edited?: true;
  /** What the person wrote beside it and the AI has not answered yet. */
  note?: string;
  /** What the last revision made of it. */
  revised?: { added?: true; was?: { title?: string; acceptance?: string }; note?: string; reply?: string };
}

export interface CodingPlanContent {
  title: string;
  summary?: string;
  steps: CodingPlanStep[];
  /** Steps the last revision took out, by what they said. */
  removed?: string[];
  /** The highest step and question numbers given so far, so that none is given twice. */
  given: { step: number; ask: number };
}

const invalid = () => codingErrors.invalid("Invalid plan", { key: "common.error.invalid" });
const words = (value: unknown): string => { if (typeof value !== "string" || !value.trim()) throw invalid(); return value.trim(); };
const maybe = (value: unknown): string | undefined => value === undefined || value === null ? undefined : typeof value === "string" ? value.trim() || undefined : (() => { throw invalid(); })();
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const list = (value: unknown): unknown[] => { if (value === undefined || value === null) return []; if (!Array.isArray(value)) throw invalid(); return value; };
const entry = (value: unknown): Record<string, unknown> => { if (!isRecord(value)) throw invalid(); return value as Record<string, unknown>; };
const numbered = (kind: "step" | "ask", value: unknown, given: number): string => {
  const at = typeof value === "string" ? new RegExp(`^${kind}-([1-9]\\d*)$`, "u").exec(value)?.[1] : undefined;
  if (!at || Number(at) > given) throw invalid();
  return value as string;
};

const readOptions = (value: unknown): CodingPlanOption[] => list(value).map(one => { const it = entry(one), detail = maybe(it.detail); return { label: words(it.label), ...(detail ? { detail } : {}) }; });
const readAnswer = (value: unknown, options: number): CodingPlanQuestion["answer"] => {
  if (value === undefined || value === null) return undefined;
  const { option, words: own } = entry(value);
  if (count(option) && option < options) return { option };
  return { words: words(own) };
};

/** A plan as it is kept or came from another device: every field read anew, so nothing else travels with it. */
export function parseCodingPlan(value: unknown): CodingPlanContent {
  const plan = entry(value), given = entry(plan.given);
  if (!count(given.step) || !count(given.ask)) throw invalid();
  const seen = new Set<string>(), asked = new Set<string>();
  const steps = list(plan.steps).map((one): CodingPlanStep => {
    const it = entry(one), id = numbered("step", it.id, given.step as number);
    if (seen.has(id)) throw invalid();
    const acceptance = maybe(it.acceptance), note = maybe(it.note);
    const after = it.after === undefined ? undefined : list(it.after).map(dep => { if (typeof dep !== "string" || !seen.has(dep)) throw invalid(); return dep; });
    const code = list(it.code).map((item): CodingPlanCode => {
      const at = entry(item), ranged = count(at.from) && count(at.to) && at.from > 0 && at.to >= at.from;
      if (at.instead !== undefined && typeof at.instead !== "string" || at.digest !== undefined && typeof at.digest !== "string") throw invalid();
      return { path: words(at.path), ...(ranged ? { from: at.from as number, to: at.to as number } : {}), ...(at.instead === undefined ? {} : { instead: at.instead as string }), ...(at.digest === undefined ? {} : { digest: at.digest as string }) };
    });
    const questions = list(it.questions).map((item): CodingPlanQuestion => {
      const ask = entry(item), name = numbered("ask", ask.id, given.ask as number), options = readOptions(ask.options), why = maybe(ask.why), answer = readAnswer(ask.answer, options.length);
      if (asked.has(name) || ask.recommended !== undefined && !(count(ask.recommended) && ask.recommended < options.length)) throw invalid();
      asked.add(name);
      return { id: name, text: words(ask.text), ...(why ? { why } : {}), options, ...(ask.recommended === undefined ? {} : { recommended: ask.recommended as number }), ...(answer ? { answer } : {}) };
    });
    const revised = it.revised === undefined ? undefined : entry(it.revised), was = revised?.was === undefined ? undefined : entry(revised.was);
    seen.add(id);
    return { id, title: words(it.title), ...(acceptance ? { acceptance } : {}), ...(after ? { after } : {}), ...(code.length ? { code } : {}), ...(questions.length ? { questions } : {}),
      ...(it.skipped === true ? { skipped: true as const } : {}), ...(it.by === "person" ? { by: "person" as const } : {}), ...(it.edited === true ? { edited: true as const } : {}), ...(note ? { note } : {}),
      ...(revised ? { revised: { ...(revised.added === true ? { added: true as const } : {}), ...(was ? { was: { ...(maybe(was.title) ? { title: maybe(was.title)! } : {}), ...(maybe(was.acceptance) ? { acceptance: maybe(was.acceptance)! } : {}) } } : {}),
        ...(maybe(revised.note) ? { note: maybe(revised.note)! } : {}), ...(maybe(revised.reply) ? { reply: maybe(revised.reply)! } : {}) } } : {}) };
  });
  if (!steps.length) throw invalid();
  const summary = maybe(plan.summary), removed = list(plan.removed).map(words);
  return { title: words(plan.title), ...(summary ? { summary } : {}), steps, ...(removed.length ? { removed } : {}), given: { step: given.step as number, ask: given.ask as number } };
}

// ── What the planner hands in ──

const text = { type: "string" } as const, line = { type: "integer", minimum: 1 } as const;
/** The planner submits these arguments with its role's result tool: positions here, names once the plan is taken in (`proposedPlan`). */
export const plannerResultSchema: NonNullable<AgentRoleDeclaration["result_schema"]> = {
  type: "object", additionalProperties: false, required: ["title", "summary", "steps"],
  properties: {
    title: text, summary: text,
    steps: { type: "array", minItems: 1, items: {
      type: "object", additionalProperties: false, required: ["title"],
      properties: {
        id: text, title: text, acceptance: text, after: { type: "array", items: line }, reply: text,
        code: { type: "array", items: { type: "object", additionalProperties: false, required: ["path"], properties: { path: text, from: line, to: line, instead: text } } },
        // Worded as the tool that asks the person is: a model that knows the one writes the other the same way.
        questions: { type: "array", items: { type: "object", additionalProperties: false, required: ["prompt"], properties: {
          id: text, prompt: text, why: text,
          options: { type: "array", items: { type: "object", additionalProperties: false, required: ["label"], properties: { label: text, description: text, recommended: { type: "boolean" } } } } } } },
      },
    } },
  },
};

type PlanSubmission = { phase: string; frozen: { role_id: string }; submitted_result?: Record<string, unknown> };

/** An answer the person gave still stands where its question was kept and the option they chose is still offered. */
const keptAnswer = (before: CodingPlanQuestion | undefined, options: readonly CodingPlanOption[]): CodingPlanQuestion["answer"] => {
  const said = before?.answer;
  if (!said || "words" in said) return said;
  const option = options.findIndex(({ label }) => label === before!.options[said.option]?.label);
  return option < 0 ? undefined : { option };
};

/**
 * The plan a planning round handed in, its steps and questions named. Revising `current`, a step that says which one it was keeps that name,
 * with what the person settled on it. A reference that cannot hold (a later step, a line range turned round, two options recommended at once) is left out:
 * the step then waits for the one before it, and the question is the person's to answer.
 */
export function proposedPlan(run: PlanSubmission, current?: CodingPlanContent): CodingPlanContent | undefined {
  if (run.phase !== "completed" || run.frozen.role_id !== "planner" || !Array.isArray(run.submitted_result?.steps)) return undefined;
  const plan = run.submitted_result!, given = { ...(current?.given ?? { step: 0, ask: 0 }) };
  const before = new Map(current?.steps.map(step => [step.id, step])), asked = new Map(current?.steps.flatMap(step => step.questions ?? []).map(question => [question.id, question]));
  const take = <T>(held: Map<string, T>, id: unknown): [string, T] | undefined => {
    const found = typeof id === "string" ? held.get(id) : undefined;
    if (!found) return undefined;
    held.delete(id as string);
    return [id as string, found];
  };
  const names: string[] = [];
  const steps = (plan.steps as unknown[]).map((one, index): CodingPlanStep => {
    const it = entry(one), kept = take(before, it.id), was = kept?.[1], id = kept?.[0] ?? `step-${++given.step}`, title = words(it.title), acceptance = maybe(it.acceptance), reply = maybe(it.reply);
    const after = Array.isArray(it.after) && it.after.every(n => Number.isSafeInteger(n) && n >= 1 && n <= index) ? [...new Set(it.after as number[])].sort((a, b) => a - b).map(n => names[n - 1]!) : undefined;
    const code = list(it.code).map((item): CodingPlanCode => {
      const at = entry(item), from = at.from as number, to = at.to === undefined ? from : at.to as number;
      return { path: words(at.path), ...(count(from) && count(to) && from > 0 && to >= from ? { from, to } : {}), ...(typeof at.instead === "string" ? { instead: at.instead } : {}) };
    });
    const questions = list(it.questions).map((item): CodingPlanQuestion => {
      const ask = entry(item), same = take(asked, ask.id), offers = list(ask.options).map(entry), options = offers.map(({ label, description }) => ({ label: words(label), ...(maybe(description) ? { detail: maybe(description)! } : {}) }));
      // One is recommended, or none: two would leave it open which of them is taken where nobody chooses.
      const why = maybe(ask.why), answer = keptAnswer(same?.[1], options), best = offers.flatMap(({ recommended }, at) => recommended === true ? [at] : []);
      return { id: same?.[0] ?? `ask-${++given.ask}`, text: words(ask.prompt), ...(why ? { why } : {}), options, ...(best.length === 1 ? { recommended: best[0]! } : {}), ...(answer ? { answer } : {}) };
    });
    names.push(id);
    const reworded = was && { ...(was.title === title ? {} : { title: was.title }), ...(was.acceptance === acceptance || !was.acceptance ? {} : { acceptance: was.acceptance }) };
    const changed = Boolean(was && (was.title !== title || was.acceptance !== acceptance));
    const revised = { ...(current && !was ? { added: true as const } : {}), ...(changed ? { was: reworded! } : {}), ...(was?.note ? { note: was.note } : {}), ...(reply ? { reply } : {}) };
    return { id, title, ...(acceptance ? { acceptance } : {}), ...(after ? { after } : {}), ...(code.length ? { code } : {}), ...(questions.length ? { questions } : {}),
      ...(was?.skipped ? { skipped: true as const } : {}), ...(was?.by ? { by: was.by } : {}), ...(was?.edited && !changed ? { edited: true as const } : {}), ...(Object.keys(revised).length ? { revised } : {}) };
  });
  if (!steps.length) throw invalid();
  const summary = maybe(plan.summary), removed = [...before.values()].map(step => step.title);
  return { title: words(plan.title), ...(summary ? { summary } : {}), steps, ...(removed.length ? { removed } : {}), given };
}

/** Whether a round handed in a plan that can be taken in. */
export function hasProposal(run: PlanSubmission): boolean {
  try { return proposedPlan(run) !== undefined; } catch { return false; }
}

// ── What the person changes, before it runs ──

export type CodingPlanChange =
  | { kind: "skip"; step: string; skipped: boolean }
  | { kind: "title" | "acceptance" | "note"; step: string; text: string }
  /** One place up or down. A moved step waits for the one it now follows. */
  | { kind: "move"; step: string; by: -1 | 1 }
  | { kind: "add"; title: string }
  /** `null`: they take it back. */
  | { kind: "answer"; question: string; answer: { option: number } | { words: string } | null };

/** The plan with one change of the person's, or a refusal when what it is about is not in the plan. */
export function changePlan(content: CodingPlanContent, change: CodingPlanChange): CodingPlanContent {
  const plan = structuredClone(content), gone = () => codingErrors.invalid("Step is not in this plan", { key: "coding.plan.step-gone" });
  if (change.kind === "add") {
    plan.steps.push({ id: `step-${++plan.given.step}`, title: words(change.title), by: "person" });
    return plan;
  }
  if (change.kind === "answer") {
    const question = plan.steps.flatMap(step => step.questions ?? []).find(({ id }) => id === change.question);
    if (!question) throw gone();
    const answer = readAnswer(change.answer, question.options.length);
    if (answer) question.answer = answer; else delete question.answer;
    return plan;
  }
  const at = plan.steps.findIndex(({ id }) => id === change.step), step = plan.steps[at];
  if (!step) throw gone();
  switch (change.kind) {
    case "skip": if (change.skipped) step.skipped = true; else delete step.skipped; break;
    case "title": { const title = words(change.text); if (title !== step.title) { step.title = title; step.edited = true; } break; }
    case "acceptance": {
      const acceptance = maybe(change.text);
      if (acceptance === step.acceptance) break;
      if (acceptance) step.acceptance = acceptance; else delete step.acceptance;
      step.edited = true;
      break;
    }
    case "note": { const note = maybe(change.text); if (note) step.note = note; else delete step.note; break; }
    case "move": {
      const other = plan.steps[at + change.by];
      if (!other) break;
      plan.steps[at] = other; plan.steps[at + change.by] = step;
      delete step.after; step.edited = true;
      const before = new Set<string>();
      for (const one of plan.steps) { if (one.after?.some(id => !before.has(id))) delete one.after; before.add(one.id); }
      break;
    }
    default: throw invalid();
  }
  return plan;
}

// ── What of it a round runs ──

export const liveSteps = (content: CodingPlanContent): CodingPlanStep[] => content.steps.filter(step => !step.skipped);

/** What holds for a question: what the person said, else what the AI would take; none while it is left to them. */
export function settledAnswer(question: CodingPlanQuestion): { text: string; detail?: string; by: "person" | "recommendation" } | undefined {
  const { answer, recommended, options } = question;
  if (answer && "words" in answer) return { text: answer.words, by: "person" };
  const option = options[answer ? answer.option : recommended ?? -1];
  return option && { text: option.label, ...(option.detail ? { detail: option.detail } : {}), by: answer ? "person" : "recommendation" };
}
/** The questions of the steps that will run which only the person can answer: a round stops there. */
export const openQuestions = (content: CodingPlanContent): CodingPlanQuestion[] => liveSteps(content).flatMap(step => step.questions ?? []).filter(question => !settledAnswer(question));

/**
 * The steps a plan runs as. One left out is not among them, and what waited for it waits for what it waited for. A question nobody has settled
 * stands as a step of the person's before the one it decides: open to them from the start, so that the work stops only if it gets there first.
 */
export function executionSteps(content: CodingPlanContent): AgentExecutionStep[] {
  const stands = new Map<string, string[]>();
  let last: string | undefined;
  return content.steps.flatMap((step): AgentExecutionStep[] => {
    const waits = [...new Set((step.after ?? (last ? [last] : [])).flatMap(id => stands.get(id) ?? []))];
    last = step.id;
    stands.set(step.id, step.skipped ? waits : [step.id]);
    if (step.skipped) return [];
    const asks = (step.questions ?? []).filter(question => !settledAnswer(question));
    return [...asks.map(question => ({ id: question.id, title: question.text, depends_on: [], held_by: "person" as const })),
      { id: step.id, title: step.title, ...(step.acceptance ? { acceptance: step.acceptance } : {}), depends_on: [...waits, ...asks.map(({ id }) => id)] }];
  });
}

const places = (step: CodingPlanStep) => step.code?.length ? { code: step.code.map(({ path, from, to, instead }) => ({ path, ...(from ? { from, to } : {}), ...(instead === undefined ? {} : { sketch: instead }) })) } : {};

const offered = ({ options, recommended }: CodingPlanQuestion) => options.map(({ label, detail }, at) => ({ label, ...(detail ? { description: detail } : {}), ...(recommended === at ? { recommended: true } : {}) }));

/** The plan as the round that runs it reads it: what is to be done, and what was settled, by whom. */
export function planToRun(content: CodingPlanContent) {
  const left = content.steps.filter(step => step.skipped).map(step => step.title);
  return { title: content.title, ...(content.summary ? { summary: content.summary } : {}),
    steps: liveSteps(content).map(step => {
      const decided = (step.questions ?? []).map(question => { const answer = settledAnswer(question); return answer ? { question: question.text, answer } : { question: question.text, left_to_person: question.id, ...(question.options.length ? { options: offered(question) } : {}) }; });
      return { id: step.id, title: step.title, ...(step.acceptance ? { acceptance: step.acceptance } : {}), ...places(step), ...(decided.length ? { decided } : {}), ...(step.note ? { person_note: step.note } : {}) };
    }),
    ...(left.length ? { left_out_by_person: left } : {}) };
}

/** The plan as the round that revises it reads it: what the person changed and wrote, by the names it is to keep. */
export function planToRevise(content: CodingPlanContent) {
  return { title: content.title, ...(content.summary ? { summary: content.summary } : {}),
    steps: content.steps.map(step => ({ id: step.id, title: step.title, ...(step.acceptance ? { acceptance: step.acceptance } : {}), ...(step.after ? { after: step.after } : {}), ...places(step),
      ...(step.questions?.length ? { questions: step.questions.map(({ id, text: prompt, why, options, answer, ...rest }) => ({ id, prompt, ...(why ? { why } : {}), options: offered({ id, text: prompt, options, ...rest }),
        ...(answer ? { person_answer: "words" in answer ? answer.words : options[answer.option]!.label } : {}) })) } : {}),
      ...(step.by ? { added_by_person: true } : {}), ...(step.edited ? { changed_by_person: true } : {}), ...(step.skipped ? { left_out_by_person: true } : {}), ...(step.note ? { person_note: step.note } : {}) })) };
}
