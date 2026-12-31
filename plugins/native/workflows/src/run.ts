import type { ActionMetadata, ActionResultPresentation, BackgroundJobStep, DeclaredUndo, EntityRef, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import { OPEN_RUN_STATES, type EachStep, type RunState, type StartedBy, type WorkflowStart, type WorkflowStep } from "./shape.js";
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
  /** The conversation that does this step's work (`AiStep.how`), by the id the platform follows it by, kept once it is open: a run cut off goes on following it and never opens a second one. */
  readonly conversation?: string;
  /** Where the person opens it. */
  readonly open?: NonNullable<PluginAgentWork["open"]>;
  /** Saved before an action that changes or sends something is called, removed once it answered: left behind, its outcome is not known. */
  readonly attempted_at?: string;
  /** It changed or sent something, or may have: what stands here is not begun again from nothing. */
  readonly changed?: true;
  /** What tells the things in the list it read apart, as its action declared it then (`result_items`). */
  readonly items_by?: NonNullable<ActionMetadata["result_items"]>;
  /** For an `EachStep`: how many things it was given, how many of them there were to do, and how many could not be told apart and were left. */
  readonly found?: { readonly total: number; readonly todo: number; readonly unknown?: number };
  /** For an `EachStep` the run is past, while one thing in it is done again: what the run stood at. It is over with that once nothing is done again any more. */
  readonly back?: RunState;
  /** It was a letter, and it went out. */
  readonly sent?: true;
  /** How often a send was shown here before this step began again: an older card never sends the new one. */
  readonly shown?: number;
  /** How often the person had this one thing done again: what is asked of others for it is then another request (`requestOf`). */
  readonly again?: number;
  /** For an `EachStep`: what the things it did are remembered under. An id counts within one account only. */
  readonly known_as?: string;
  /** For an `EachStep`: things that were there before it ever ran on them. The person says whether they are done too. */
  readonly asks?: number;
  /** What they said to that: do them, or count them as done. */
  readonly answer?: "all" | "none";
  /** Why it stands still, as words read in the page's language. */
  readonly problem?: OwnedTextRef;
  /** With `problem`: nothing went wrong, it is only the person's own to do (`recovery: "ask_person"`). Their press does it as them (C-11). */
  readonly press?: true;
  /** With `problem`: why, when the one that did the work said so. */
  readonly because?: OwnedTextRef;
  /** The model's answer was cut short or did not keep the asked shape; its words are kept whole. */
  readonly flags?: { readonly json_invalid?: true; readonly truncated?: true };
  readonly undo?: DeclaredUndo;
  readonly undo_sent_at?: string;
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
  /** Set when it started by itself. */
  readonly by?: StartedBy;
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
  readonly start?: WorkflowStart;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

const PASSED: readonly RunStep["state"][] = ["done", "skipped"];
const isOver = (state: RunState): boolean => !OPEN_RUN_STATES.includes(state);
/** What a run that was over stood at before one thing in it was done again; nothing when the run still has a way of its own to go. */
const stoodAt = (run: Pick<WorkflowRun, "steps">): RunState | undefined => { const back = run.steps.find(step => step.back)?.back; return back && isOver(back) ? back : undefined; };
/** The step the run stands at: the first that is not behind it. A step one thing of which is done again is behind it all the same. */
export const currentStep = (run: Pick<WorkflowRun, "steps">): number => run.steps.findIndex(step => !step.back && !PASSED.includes(step.state));
/** What a run may still come to, on any path not yet left aside, the steps inside one that is done for each thing with it. */
export const stepsAhead = (run: Pick<WorkflowRun, "steps" | "definition">): WorkflowStep[] =>
  run.steps.flatMap((step, index) => { const one = definitionAt(run, index); return PASSED.includes(step.state) ? [] : one.type === "each" ? flatSteps([one]) : [one]; });
/** Every step at which something can still happen: those one thing of which is done again, and the one the run stands at. */
export function openSteps(run: Pick<WorkflowRun, "steps">): number[] {
  const at = stoodAt(run) ? -1 : currentStep(run);
  return [...run.steps.flatMap((step, index) => step.back && !PASSED.includes(step.state) ? [index] : []), ...(at < 0 ? [] : [at])];
}
/** Of those, the one to go on with now, leaving alone what `aside` says is seen to elsewhere. */
export const stepToGoOn = (run: Pick<WorkflowRun, "steps">, aside: (stepId: string) => boolean = () => false): number => openSteps(run).find(at => standsAs(run.steps[at]!) === "running" && !aside(run.steps[at]!.step_id)) ?? -1;

export const resultsOf = (run: Pick<WorkflowRun, "steps" | "outer">): StepResults => id => run.steps.find(step => step.step_id === id)?.output
  ?? (run.outer && (id === run.outer.step.step_id ? { item: run.outer.item.value } : resultsOf(run.outer.run)(id)));
/** All the steps of the workflow, for a run or for one thing in it. */
export const wholeOf = (run: WorkflowRun): readonly WorkflowStep[] => (run.outer?.run ?? run).definition;

export function newRun(workflow: Pick<Workflow, "workflow_id" | "title" | "steps">, run_id: string, at: string, by?: StartedBy): WorkflowRun {
  return { run_id, workflow_id: workflow.workflow_id, title: workflow.title, state: "running", ...(by ? { by } : {}), definition: workflow.steps,
    steps: queued(workflow.steps), created_at: at, updated_at: at };
}
const queued = (steps: readonly WorkflowStep[]): RunStep[] => laneSteps(steps).map(step => ({ step_id: step.step_id, state: "queued" }));

export const newItem = (step: EachStep, item: Pick<RunItem, "id" | "title" | "value">, at: string): RunItem => ({ ...item, state: "queued", steps: queued(step.steps), updated_at: at });
/** One thing as a run: every rule for a run holds for it. */
export const runOf = (run: WorkflowRun, step: EachStep, item: RunItem): WorkflowRun =>
  ({ ...run, definition: step.steps, steps: item.steps, state: item.state === "queued" ? "running" : item.state === "skipped" ? "stopped" : item.state, updated_at: item.updated_at, outer: { run, step, item } });
/** As long as an id can be for the platform to keep and sync it: another plugin's can be an address. */
export const ITEM_ID_CHARACTERS = 2_000;
/** Nothing more is to come of it: done, ended by a judge step, or left out by the person. */
export const isSettled = (item: Pick<RunItem, "state">): boolean => item.state === "done" || item.state === "ended" || item.state === "skipped";
/** It is not done again by a later run: it came to its end, or something was already changed for it. */
export const countsAsDone = (item: Pick<RunItem, "state" | "steps">): boolean => isSettled(item) || item.steps.some(step => step.changed);
/** Left out by the person: the step it stood at is over with it, and what it had written stays. */
export const leftOut = (item: RunItem, at: string): RunItem => { const index = currentStep(item); return { ...item, state: "skipped", steps: item.steps.map((one, position) => position === index ? { ...one, state: "skipped", ended_at: at } : one) }; };
export const beganAgain = (step: EachStep, item: RunItem): RunItem => ({ ...item, state: "queued", steps: queued(step.steps).map((one, index) => {
  const shown = item.steps[index]?.send?.version ?? item.steps[index]?.shown;
  return { ...one, ...(shown === undefined ? {} : { shown }), again: (item.steps[index]?.again ?? 0) + 1 };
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

const standsAs = ({ state }: RunStep): RunState => state === "failed" ? "held" : state === "waiting" || state === "checking" || state === "held" ? state : "running";
/** What the run is in when its steps are these: it runs while one of them can go on, else the first it stands at says it, and past the last one it is over. */
function stateFrom(steps: readonly RunStep[]): RunState {
  const open = openSteps({ steps }).map(at => standsAs(steps[at]!));
  return open.includes("running") ? "running" : open[0] ?? stoodAt({ steps }) ?? "done";
}

/** The run came to its end with these steps. While one thing in it is still done again, it says so only once that is through. */
export function endsAs(run: WorkflowRun, state: RunState, steps: readonly RunStep[]): WorkflowRun {
  const again = steps.some(step => step.back), next = again ? steps.map(step => step.back ? { ...step, back: state } : step) : steps;
  return { ...run, steps: next, state: again ? stateFrom(next) : state };
}

/** One step changed; the run's own state follows from it. A run that is over is never revived by a step that answers late. */
export function withStep(run: WorkflowRun, index: number, change: Partial<RunStep> & Pick<RunStep, "state">, drop: readonly (keyof RunStep)[] = []): WorkflowRun {
  // `press` and `because` say something of the problem: they go with it.
  const gone: readonly (keyof RunStep)[] = "problem" in change || drop.includes("problem") ? [...drop, "press", "because"] : drop;
  // Completing a send (by receipt or by hand) removes its input. Keep the last card version
  // so redoing this item cannot reuse an earlier confirmation.
  const shown = gone.includes("send") ? run.steps[index]?.send?.version : undefined;
  const steps = run.steps.map((step, at) => at === index
    ? { ...Object.fromEntries(Object.entries(step).filter(([key]) => !gone.includes(key as keyof RunStep))), ...(shown === undefined ? {} : { shown }), ...change } as RunStep : step);
  return { ...run, steps, state: OPEN_RUN_STATES.includes(run.state) ? stateFrom(steps) : run.state };
}

/** A judge step let it go no further: that step has its answer, and the ones after it are not done. */
export function endedAt(run: WorkflowRun, index: number, verdict: Verdict, at: string): WorkflowRun {
  return endsAs(run, "ended", run.steps.map((step, i) => i === index ? { ...step, state: "done", ended_at: at, verdict, output: verdict } : i > index ? { ...step, state: "skipped" } : step));
}

/**
 * The run after one thing of this step was answered: it goes on at that step. If the run was stopped while the step was at it, what comes below is to
 * be done after it, once all is settled. If the step was behind it, only the one thing is done, beside whatever the run stands at (`doneAgain`).
 */
export function goesOn(run: WorkflowRun, stepId: string): WorkflowRun {
  const index = run.steps.findIndex(step => step.step_id === stepId), step = run.steps[index];
  if (!step) return run;
  const behind = step.state === "done", back = run.steps.find(one => one.back)?.back ?? run.state, cutShort = !behind && !step.back && isOver(back);
  const steps = run.steps.map((one, at): RunStep => at === index ? { ...one, state: "running", ...(behind ? { back } : {}) }
    : cutShort && at > index ? { step_id: one.step_id, state: "queued" } : cutShort && one.back ? { ...one, back: "running" } : one);
  return { ...run, steps, state: stateFrom(steps) };
}

/** What was done again in this step is through: the step is behind the run as before, and the run stands where it stands without it. */
export function doneAgain(run: WorkflowRun, index: number, output: unknown): WorkflowRun {
  const { back, problem: _problem, press: _press, because: _because, ...step } = run.steps[index]!, steps = run.steps.map((one, at): RunStep => at === index ? { ...step, state: "done", output } : one);
  return { ...run, steps, state: back && isOver(back) && !steps.some(one => one.back) ? back : stateFrom(steps) };
}

/** There was nothing to do: what comes after a step done for each thing is not done either. */
export const nothingToDo = (run: WorkflowRun, index: number, found: NonNullable<RunStep["found"]>, at: string): WorkflowRun => endsAs(run, "ended", run.steps.map((step, i) => i === index
  ? { step_id: step.step_id, state: "done", ...(step.started_at ? { started_at: step.started_at } : {}), ended_at: at, found, output: { done: 0, skipped: 0 } } : i > index ? { ...step, state: "skipped" } : step));

/** A judge step chose one of its paths: the steps of the others are not done, and the run goes on with those of this one. */
export function onPath(run: WorkflowRun, index: number, verdict: Verdict, at: string): WorkflowRun {
  const judge = definitionAt(run, index), aside = new Set(judge.type === "judge" ? (judge.paths ?? []).filter(path => path.path_id !== verdict.path).flatMap(path => flatSteps(path.steps)).map(step => step.step_id) : []);
  const next = withStep(run, index, { state: "done", ended_at: at, verdict, output: verdict }, ["problem"]);
  const steps = next.steps.map(step => aside.has(step.step_id) ? { ...step, state: "skipped" as const } : step);
  return { ...next, steps, state: stateFrom(steps) };
}

/**
 * The person stops it. What was sent off and not answered stays `checking`: stopping does not tell what happened. A send nobody nodded to
 * is not sent. A step one thing of which was done again is behind the run as before, and a run that was over then is over the same way.
 */
export function stoppedRun(run: WorkflowRun, at: string): WorkflowRun {
  if (isOver(run.state)) return run;
  // Only the one thing was left to do: the run itself had come to its end.
  return { ...run, state: stoodAt(run) ?? (currentStep(run) < 0 ? "done" : "stopped"), steps: run.steps.map(({ back, ...step }): RunStep => back ? { ...step, state: "done" } : PASSED.includes(step.state) ? step
    : step.attempted_at ? { ...step, state: "checking" } : { ...step, state: "skipped", ended_at: at }) };
}

/** Whether it is the workflow's own to go on with: nobody pressed for it, and the person has not taken it up since. */
export const goesByItself = ({ by }: Pick<WorkflowRun, "by">): boolean => !!by && !by.taken;

/** The Home closed, or the app quit, while it ran: a step that had called something that changes things is to be checked, any other is tried again. */
export function interruptedRun(run: WorkflowRun): WorkflowRun {
  if (isOver(run.state)) return run;
  // One that waited on a conversation is not followed any more either: trying again goes on following the same one.
  return openSteps(run).filter(at => standsAs(run.steps[at]!) === "running" || run.steps[at]!.state === "waiting" && run.steps[at]!.conversation).reduce((now, at) => withStep(now, at, run.steps[at]!.attempted_at ? { state: "checking" }
    : { state: "held", problem: { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.run.interrupted" } }), run);
}


const sameStep = (left: RunStep, right: RunStep) => JSON.stringify(left) === JSON.stringify(right);
/** `next` over what is stored now, both computed from `previous`: each keeps the steps it changed. None when the run was over meanwhile, or both changed one step. */
export function mergedRun(previous: WorkflowRun, next: WorkflowRun, stored: WorkflowRun): WorkflowRun | undefined {
  if (stored.state !== previous.state && (isOver(stored.state) || isOver(previous.state))) return undefined;
  const steps = next.steps.map((step, index) => { const was = previous.steps[index]!, now = stored.steps[index]!; return sameStep(now, was) ? step : sameStep(step, was) ? now : undefined; });
  if (!steps.every(step => step !== undefined)) return undefined;
  // That it is done, or stands at something, is read from the steps as they are now; that it ended or was stopped is not.
  return next.state === "ended" || next.state === "stopped" ? endsAs(stored, next.state, steps) : { ...stored, state: stateFrom(steps), steps };
}

/** The step a person's answer is for, refused when the run moved on meanwhile. */
export function stepToAnswer(run: WorkflowRun, stepId: string, states: readonly RunStep["state"][]): number {
  if (isOver(run.state)) throw workflowsErrors.invalid("Workflow run is over", { key: "workflows.error.run-ended" });
  const index = openSteps(run).find(at => run.steps[at]!.step_id === stepId);
  if (index === undefined || !states.includes(run.steps[index]!.state)) throw workflowsErrors.conflict("Workflow run moved on", { key: "workflows.error.run-changed" });
  return index;
}

/** A run as its status query shows it to whoever follows it (`background_job`): its steps by name, without what they handed on. */
export function jobSteps(run: WorkflowRun, titleOf: (step: WorkflowStep) => string): BackgroundJobStep[] {
  return run.steps.map((step, index) => ({ id: step.step_id, title: titleOf(definitionAt(run, index)), state: step.state }));
}
