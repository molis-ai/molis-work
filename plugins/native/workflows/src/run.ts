import type { ActionResultPresentation, BackgroundJobStep, DeclaredUndo, EntityRef, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import { OPEN_RUN_STATES, type EachStep, type RunState, type WorkflowStep } from "./shape.js";
import type { StepResults } from "./steps.js";
import { definitionAt, flatSteps, laneSteps } from "./tree.js";

/** One run of a workflow: where each step stands and what it handed on. Pure rules; the store saves what these return. */

export { OPEN_RUN_STATES, RUN_STATES, type RunState } from "./shape.js";

/** What a judge step decided. `path` is the way it took, when it has several. */
export interface Verdict { readonly passed: boolean; readonly choice?: string; readonly needs_review?: true; readonly path?: string }

/** What waits for the person before it leaves this computer: the exact action and input. `version` changes with every edit, so a nod is for what was read. */
export interface PendingSend { readonly action: ExactActionReference; readonly input: Readonly<Record<string, unknown>>; readonly version: number }

export interface RunStep {
  readonly step_id: string;
  readonly state: BackgroundJobStep["state"];
  readonly started_at?: string;
  readonly ended_at?: string;
  /** What later steps read from it. */
  readonly output?: unknown;
  readonly presentation?: ActionResultPresentation;
  /** The object it made or changed, for opening it. */
  readonly subject?: EntityRef;
  readonly verdict?: Verdict;
  readonly send?: PendingSend;
  /** The conversation that does this step's work (`AiStep.how`), kept once it is open: a run cut off goes on following it and never opens a second one. */
  readonly conversation?: string;
  /** Saved before an action that changes or sends something is called, removed once it answered: left behind, its outcome is not known. */
  readonly attempted_at?: string;
  /** It changed or sent something, or may have: what stands here is not begun again from nothing. */
  readonly changed?: true;
  /** What tells the things in the list it read apart, as its action declared it then (`result_items`). */
  readonly items_by?: { readonly list: string; readonly id: string; readonly title?: string };
  /** For an `EachStep`: how many things it was given, how many of them there were to do, and how many could not be told apart and were left. */
  readonly found?: { readonly total: number; readonly todo: number; readonly unknown?: number };
  /** For an `EachStep` one thing of which is done again: what the run stood at, for it to stand at again. */
  readonly back?: RunState;
  /** How often a send was shown here before this step began again: an older card never sends the new one. */
  readonly shown?: number;
  /** For an `EachStep`: what the things it did are remembered under. An id counts within one account only. */
  readonly known_as?: string;
  /** For an `EachStep`: things that were there before it ever ran on them. The person says whether they are done too. */
  readonly asks?: number;
  /** What they said to that: do them, or count them as done. */
  readonly answer?: "all" | "none";
  /** Why it stands still, as words read in the page's language. */
  readonly problem?: OwnedTextRef;
  /** The model's answer was cut short or did not keep the asked shape; its words are kept whole. */
  readonly flags?: { readonly json_invalid?: true; readonly truncated?: true };
  readonly undo?: DeclaredUndo;
  readonly undo_sent_at?: string;
  readonly undo_problem?: OwnedTextRef;
  readonly undone_at?: string;
}

/**
 * One thing an `EachStep` is done for: a small run of that step's own steps. `skipped`: the person left it out. `stopped`: the run was stopped before
 * anything was changed for it, so it is done from the start next time.
 */
export interface RunItem {
  readonly id: string;
  readonly title: string;
  readonly value: unknown;
  readonly state: "queued" | "skipped" | RunState;
  readonly steps: readonly RunStep[];
  /** Changes with every save, like that of a run. */
  readonly updated_at: string;
}

export interface WorkflowRun {
  /** Set while this is the small run of one thing (`RunItem`): the run it belongs to and the step it is done for. */
  readonly outer?: { readonly run: WorkflowRun; readonly step: EachStep; readonly item: RunItem };
  readonly run_id: string;
  readonly workflow_id: string;
  readonly title: string;
  readonly state: RunState;
  /** The steps as they were when it started; later edits to the workflow do not rewrite it. */
  readonly definition: readonly WorkflowStep[];
  /** One for every step it goes through, those inside paths too, in the order of `laneSteps`. */
  readonly steps: readonly RunStep[];
  readonly created_at: string;
  /** Changes with every save; a write computed from an older one is refused. */
  readonly updated_at: string;
}

export interface Workflow {
  readonly workflow_id: string;
  readonly title: string;
  readonly steps: readonly WorkflowStep[];
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const PASSED: readonly RunStep["state"][] = ["done", "skipped"];
/** The step the run stands at: the first that is not behind it. */
export const currentStep = (run: Pick<WorkflowRun, "steps">): number => run.steps.findIndex(step => !PASSED.includes(step.state));
export const resultsOf = (run: Pick<WorkflowRun, "steps" | "outer">): StepResults => id => run.steps.find(step => step.step_id === id)?.output
  ?? (run.outer && (id === run.outer.step.step_id ? { item: run.outer.item.value } : resultsOf(run.outer.run)(id)));
/** All the steps of the workflow, for a run or for one thing in it. */
export const wholeOf = (run: WorkflowRun): readonly WorkflowStep[] => (run.outer?.run ?? run).definition;

export function newRun(workflow: Pick<Workflow, "workflow_id" | "title" | "steps">, run_id: string, at: string): WorkflowRun {
  return { run_id, workflow_id: workflow.workflow_id, title: workflow.title, state: "running", definition: workflow.steps,
    steps: queued(workflow.steps), created_at: at, updated_at: at };
}
const queued = (steps: readonly WorkflowStep[]): RunStep[] => laneSteps(steps).map(step => ({ step_id: step.step_id, state: "queued" }));

export const newItem = (step: EachStep, item: Pick<RunItem, "id" | "title" | "value">, at: string): RunItem => ({ ...item, state: "queued", steps: queued(step.steps), updated_at: at });
/** One thing as a run: every rule for a run holds for it. */
export const runOf = (run: WorkflowRun, step: EachStep, item: RunItem): WorkflowRun =>
  ({ ...run, definition: step.steps, steps: item.steps, state: item.state === "queued" ? "running" : item.state === "skipped" ? "stopped" : item.state, updated_at: item.updated_at, outer: { run, step, item } });
/** Nothing more is to come of it: done, ended by a judge step, or left out by the person. */
export const isSettled = (item: Pick<RunItem, "state">): boolean => item.state === "done" || item.state === "ended" || item.state === "skipped";
/** It is not done again by a later run: it came to its end, or something was already changed for it. */
export const countsAsDone = (item: Pick<RunItem, "state" | "steps">): boolean => isSettled(item) || item.steps.some(step => step.changed);
export const beganAgain = (step: EachStep, item: RunItem): RunItem => ({ ...item, state: "queued", steps: queued(step.steps).map((one, index) => {
  const shown = item.steps[index]?.send?.version ?? item.steps[index]?.shown;
  return shown === undefined ? one : { ...one, shown };
}) });

/** One thing when its run is stopped: what is on its way is to be checked, what was half done says so, and what changed nothing begins again next time. */
export function stoppedItem(run: WorkflowRun): RunItem {
  const { step, item } = run.outer!;
  if (item.state !== "queued" && !OPEN_RUN_STATES.includes(run.state)) return item;
  const index = currentStep(run), at = run.steps[index];
  if (at?.attempted_at) return { ...item, state: "checking", steps: withStep(run, index, { state: "checking" }).steps };
  if (!run.steps.some(one => one.changed)) return { ...beganAgain(step, item), state: "stopped" };
  return { ...item, state: "held", steps: withStep(run, index, { state: "held", problem: { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.each.half" } }).steps };
}

/** The concurrency token a write leaves: `at`, or one millisecond past the token it was computed from when the clock did not move on. */
export function nextUpdatedAt(previous: string, at: string = new Date().toISOString()): string {
  const before = Date.parse(previous);
  return !Number.isFinite(before) || Date.parse(at) > before ? at : new Date(before + 1).toISOString();
}

/** What the run is in when its steps are these: the step it stands at says it, and past the last one it is done. */
function stateFrom(steps: readonly RunStep[]): RunState {
  const at = steps[steps.findIndex(step => !PASSED.includes(step.state))];
  if (!at) return "done";
  if (at.state === "failed") return "held";
  return at.state === "waiting" || at.state === "checking" || at.state === "held" ? at.state : "running";
}

/** One step changed; the run's own state follows from it. A run that is over is never revived by a step that answers late. */
export function withStep(run: WorkflowRun, index: number, change: Partial<RunStep> & Pick<RunStep, "state">, drop: readonly (keyof RunStep)[] = []): WorkflowRun {
  const steps = run.steps.map((step, at) => at === index
    ? { ...Object.fromEntries(Object.entries(step).filter(([key]) => !drop.includes(key as keyof RunStep))), ...change } as RunStep : step);
  return { ...run, steps, state: OPEN_RUN_STATES.includes(run.state) ? stateFrom(steps) : run.state };
}

/** A judge step let it go no further: that step has its answer, and the ones after it are not done. */
export function endedAt(run: WorkflowRun, index: number, verdict: Verdict, at: string): WorkflowRun {
  return { ...run, state: "ended", steps: run.steps.map((step, i) => i === index ? { ...step, state: "done", ended_at: at, verdict, output: verdict }
    : i > index ? { ...step, state: "skipped" } : step) };
}

/**
 * The run after one thing of this step was answered: it goes on at that step. If the run was stopped while the step was at it, what comes below is to
 * be done after it, once all is settled. If the step was behind it, only the one thing is done, and the run then stands where it stood.
 */
export function goesOn(run: WorkflowRun, stepId: string): WorkflowRun {
  const index = run.steps.findIndex(step => step.step_id === stepId), step = run.steps[index];
  if (!step) return run;
  const behind = step.state === "done", cutShort = !behind && !step.back && !OPEN_RUN_STATES.includes(run.state);
  return { ...run, state: "running", steps: run.steps.map((one, at) => at === index ? { ...one, state: "running", ...(behind ? { back: run.state } : {}) }
    : cutShort && at > index ? { step_id: one.step_id, state: "queued" } : one) };
}

/** There was nothing to do: what comes after a step done for each thing is not done either. */
export const nothingToDo = (run: WorkflowRun, index: number, found: NonNullable<RunStep["found"]>, at: string): WorkflowRun => ({ ...run, state: "ended", steps: run.steps.map((step, i) => i === index
  ? { step_id: step.step_id, state: "done", ...(step.started_at ? { started_at: step.started_at } : {}), ended_at: at, found, output: { done: 0, skipped: 0 } } : i > index ? { ...step, state: "skipped" } : step) });

/** A judge step chose one of its paths: the steps of the others are not done, and the run goes on with those of this one. */
export function onPath(run: WorkflowRun, index: number, verdict: Verdict, at: string): WorkflowRun {
  const judge = definitionAt(run, index), aside = new Set(judge.type === "judge" ? (judge.paths ?? []).filter(path => path.path_id !== verdict.path).flatMap(path => flatSteps(path.steps)).map(step => step.step_id) : []);
  const next = withStep(run, index, { state: "done", ended_at: at, verdict, output: verdict }, ["problem"]);
  const steps = next.steps.map(step => aside.has(step.step_id) ? { ...step, state: "skipped" as const } : step);
  return { ...next, steps, state: stateFrom(steps) };
}

/**
 * The person stops it. What was sent off and not answered stays `checking`: stopping does not tell what happened. A send nobody nodded to
 * is not sent.
 */
export function stoppedRun(run: WorkflowRun, at: string): WorkflowRun {
  if (!OPEN_RUN_STATES.includes(run.state)) return run;
  return { ...run, state: "stopped", steps: run.steps.map(step => PASSED.includes(step.state) ? step : step.attempted_at ? { ...step, state: "checking" } : { ...step, state: "skipped", ended_at: at }) };
}

/** The Home closed, or the app quit, while it ran: a step that had called something that changes things is to be checked, any other is tried again. */
export function interruptedRun(run: WorkflowRun): WorkflowRun {
  const index = currentStep(run), step = run.steps[index];
  // One that waited on a conversation is not followed any more either: trying again goes on following the same one.
  if (!step || run.state !== "running" && !(run.state === "waiting" && step.conversation)) return run;
  return step.attempted_at ? withStep(run, index, { state: "checking" })
    : withStep(run, index, { state: "held", problem: { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.run.interrupted" } });
}


const sameStep = (left: RunStep, right: RunStep) => JSON.stringify(left) === JSON.stringify(right);
/** `next` over what is stored now, both computed from `previous`: each keeps the steps it changed. None when the run went another way, or both changed one step. */
export function mergedRun(previous: WorkflowRun, next: WorkflowRun, stored: WorkflowRun): WorkflowRun | undefined {
  if (stored.state !== previous.state) return undefined;
  const steps = next.steps.map((step, index) => { const was = previous.steps[index]!, now = stored.steps[index]!; return sameStep(now, was) ? step : sameStep(step, was) ? now : undefined; });
  return steps.every(step => step !== undefined) ? { ...stored, state: next.state, steps } : undefined;
}

/** The step a person's answer is for, refused when the run moved on meanwhile. */
export function stepToAnswer(run: WorkflowRun, stepId: string, states: readonly RunStep["state"][]): number {
  const index = currentStep(run), step = run.steps[index];
  if (!OPEN_RUN_STATES.includes(run.state)) throw workflowsErrors.invalid("Workflow run is over", { key: "workflows.error.run-ended" });
  if (!step || step.step_id !== stepId || !states.includes(step.state)) throw workflowsErrors.conflict("Workflow run moved on", { key: "workflows.error.run-changed" });
  return index;
}

/** A run as its status query shows it to whoever follows it (`background_job`): its steps by name, without what they handed on. */
export function jobSteps(run: WorkflowRun, titleOf: (step: WorkflowStep) => string): BackgroundJobStep[] {
  return run.steps.map((step, index) => ({ id: step.step_id, title: titleOf(definitionAt(run, index)), state: step.state }));
}
