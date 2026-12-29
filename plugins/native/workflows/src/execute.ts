import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, actionDotPathValue } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { abilityOf } from "./catalog.js";
import { asCodedError, workflowsErrors } from "./errors.js";
import {
  assertReady,
  createStepRunner,
  inputOf,
  now,
  problemOf,
  wholeList,
  type ActionReach,
  type ExecutionPorts,
  type Moved,
} from "./execute-steps.js";
import { currentStep, doneAgain, endsAs, goesOn, isSettled, ITEM_ID_CHARACTERS, newItem, nothingToDo, OPEN_RUN_STATES, openSteps, resultsOf, runOf, stepToGoOn, wholeOf, withStep, type RunItem, type RunStep, type Workflow, type WorkflowRun } from "./run.js";
import { asText, definitionAt, itemIdOf, readValue, type EachStep, type WorkflowStep } from "./steps.js";
import type { WorkflowsStore } from "./store.js";

export { assertReady, inputOf, problemOf, type ActionReach, type ExecutionPorts } from "./execute-steps.js";

/**
 * Carries a run on: one step after another, until it is over or only the person can move it. Every step is called with the authority of whoever
 * started the run, checked again each time; nothing here runs as the plugin itself.
 */

/** The run, or one thing in it, as it is stored. */
type Stored = (store: WorkflowsStore) => WorkflowRun;

/** What stopped a step, and whether it only waits for the person: whoever refused it says so (`recovery`), and its words are not read for that. */
const stoppedBy = (error: unknown): Pick<RunStep, "problem" | "press" | "because"> => {
  const coded = asCodedError(error), because = error instanceof ActionError ? error.details?.because as OwnedTextRef | undefined : undefined;
  return { problem: problemOf(error), ...(coded?.recovery === "ask_person" ? { press: true as const } : {}), ...(because ? { because } : {}) };
};

/**
 * Before anything is written for a run: it is still going. A stop is written first and tells whoever carries the run on after that, so what was
 * ready to be written in between is let go here (C-09).
 */
function goingOn(store: WorkflowsStore, control: PluginExecutionControl, runId: string): void {
  control.signal?.throwIfAborted();
  if (!OPEN_RUN_STATES.includes(store.run(runId).state)) throw workflowsErrors.conflict("Workflow run is over", { key: "workflows.error.run-changed" });
}

function finishStep(run: WorkflowRun, index: number, result: Partial<RunStep>): WorkflowRun {
  return withStep(run, index, { ...result, ...(run.steps[index]!.send ? { sent: true as const } : {}), state: "done", ended_at: now() }, ["attempted_at", "problem", "send"]);
}

/** What a step done for each thing hands on: how many went which way. */
const counts = (items: readonly Pick<RunItem, "state">[]) => { const settled = items.filter(isSettled), skipped = settled.filter(item => item.state === "skipped").length; return { done: settled.length - skipped, skipped }; };

/** A list, thing by thing: what tells them apart, and how many could not be told. */
const thingsOf = (list: readonly unknown[], by: RunStep["items_by"]): { readonly found: Map<string, Pick<RunItem, "id" | "title" | "value">>; readonly unknown: number } => {
  const found = new Map<string, Pick<RunItem, "id" | "title" | "value">>();
  let unknown = 0;
  list.forEach((value: unknown, at) => {
    const id = by ? itemIdOf(by.id, value) : String(at + 1);
    // Without an id, or with one that another has or that is no id at all, nothing could say later whether it was done.
    if (!id || exceedsCharacters(id, ITEM_ID_CHARACTERS) || found.has(id)) { unknown++; return; }
    found.set(id, { id, title: asText(by?.title ? actionDotPathValue(value, by.title) : typeof value === "object" ? "" : value), value });
  });
  return { found, unknown };
};

/** Which list this is, for asking once about each, and under what name its things are remembered: an id counts within one account. */
const listNamed = (definition: readonly WorkflowStep[], step: EachStep): { readonly range: string; readonly known_as: string } => {
  const use = step.uses[0]!, from = definition.find(one => one.step_id === use.step), account = from?.type === "ability" ? from.input.account : undefined;
  return { range: from?.type === "ability" ? JSON.stringify([from.action, from.input]) : use.step, known_as: account && "value" in account && typeof account.value === "string" ? `${step.step_id}@${account.value}` : step.step_id };
};

/** The list a step goes through as it is now, before any run: null when an earlier step has to run first, nothing when its things are never told apart. */
async function listNowStep(control: PluginExecutionControl, reach: ActionReach, workflow: Pick<Workflow, "steps">, step: EachStep): Promise<{ readonly ids: readonly string[]; readonly range: string; readonly known_as: string } | null | undefined> {
  const use = step.uses[0]!, from = workflow.steps.find(one => one.step_id === use.step);
  if (from?.type !== "ability" || Object.values(from.input).some(source => !("value" in source))) return null;
  const view = await reach.find(from.action), by = view?.action.result_items;
  if (!view || view.action.effect !== "read") return null;
  if (by?.list !== use.path) return undefined;
  const input = inputOf(from, abilityOf(view), { steps: [] }), first = await reach.invoke(actionReferenceOf(view), input);
  const list = actionDotPathValue(await wholeList(control, reach, view, input, first, by.list), by.list);
  return { ids: Array.isArray(list) ? [...thingsOf(list, by).found.keys()] : [], ...listNamed(workflow.steps, step) };
}

/** The things a step is to be done for, saved with it; or why it goes no further: none is left to do, or the person says first what becomes of those that were there before. */
async function gatherEachItems(ports: ExecutionPorts, control: PluginExecutionControl, run: WorkflowRun, index: number, step: EachStep): Promise<Moved> {
  const use = step.uses[0]!, list = readValue(use, resultsOf(run)), declared = run.steps.find(one => one.step_id === use.step)?.items_by, by = declared?.list === use.path ? declared : undefined;
  if (!Array.isArray(list)) throw workflowsErrors.not_ready("Nothing to go through", { key: "workflows.ready.no-list" });
  const { found, unknown } = thingsOf(list, by), { range, known_as } = listNamed(run.definition, step), all = step.all || !by, said = run.steps[index]!.answer;
  if (unknown && !found.size) throw workflowsErrors.not_ready("Nothing in the list can be told apart", { key: "workflows.each.no-ids" });
  const counted = (todo: number) => ({ total: list.length, todo, ...(unknown ? { unknown } : {}) });
  const next = await ports.write((store: WorkflowsStore) => {
    goingOn(store, control, run.run_id);
    const known = store.known(run.workflow_id, known_as), taken = all ? new Set<string>() : store.takenElsewhere(run, step.step_id, known_as), open = [...found.values()].filter(item => all || !known.get(item.id) && !taken.has(item.id));
    // What was there before this list was ever gone through; what an earlier run left is gone on with, without asking.
    const old = all ? [] : open.filter(item => !known.has(item.id)).map(item => item.id);
    if (!said && old.length && !store.knowsRange(run.workflow_id, known_as, range)) return store.mergeRun(run, withStep(run, index, { state: "waiting", asks: old.length, found: counted(open.length) }, ["problem"]));
    if (!all) store.setRange(run.workflow_id, known_as, range);
    if (said === "none") store.know(run.workflow_id, known_as, old, true);
    const todo = said === "none" ? open.filter(item => !old.includes(item.id)) : open;
    if (!todo.length) return store.mergeRun(run, nothingToDo(run, index, counted(0), now()));
    // Things without an id are only counted: that count says nothing about the next list.
    if (by) store.know(run.workflow_id, known_as, todo.map(item => item.id), false);
    store.addItems(run, step, todo.map(item => newItem(step, item, now())));
    return store.mergeRun(run, withStep(run, index, { state: "running", ...(by ? { known_as } : {}), found: counted(todo.length) }, ["problem", "asks", "answer"]));
  });
  ports.moved(next);
  return { run: next, go: next.state === "running" };
}

/** The step a run can go on at by itself. */
function goesTo(ports: ExecutionPorts, run: WorkflowRun): number {
  return stepToGoOn(run, stepId => !run.outer && !!ports.sending?.(run.run_id, stepId));
}

/** A step done for each thing that can go on though the run does not say so: one in it was answered, or it only waited for things that are all settled now. */
function readyEachStep(ports: ExecutionPorts, store: WorkflowsStore, runId: string): string | undefined {
  const run = store.run(runId), open = new Set(openSteps(run).map(at => run.steps[at]!.step_id));
  return run.definition.find(step => {
    const stands = step.type === "each" ? run.steps.find(one => one.step_id === step.step_id)! : undefined;
    if (!stands || stands.state === "failed") return false;
    const items = store.standings(runId, step.step_id), free = items.filter(item => !ports.sending?.(runId, step.step_id, item.id));
    return free.some(item => item.state === "queued" || item.state === "running")
      || OPEN_RUN_STATES.includes(run.state) && open.has(step.step_id) && stands.state === "waiting" && items.length > 0 && free.length === items.length && items.every(item => isSettled(item) || item.state === "stopped");
  })?.step_id;
}

/** What waits for the person in a conversation: they go on there, not here. */
function waitingTalks(ports: ExecutionPorts, store: WorkflowsStore, runId: string): WorkflowRun[] {
  const run = store.run(runId);
  return (OPEN_RUN_STATES.includes(run.state) ? openSteps(run) : []).flatMap(at => {
    const step = definitionAt(run, at);
    return step.type === "each" ? store.items(runId, step.step_id).filter(one => one.state === "waiting").map(one => runOf(run, step, one)) : [run];
  })
    // One whose work the person started themselves is seen to by their press.
    .filter(({ outer, steps }) => {
      const stands = steps[currentStep({ steps })];
      return stands?.state === "waiting" && stands.conversation && !ports.sending?.(runId, outer?.step.step_id ?? stands.step_id, outer?.item.id);
    });
}

export function createExecutor(ports: ExecutionPorts) {
  /** One saved change of a run. A stop that came first is kept, and so is what was done meanwhile to a step this change leaves alone (one taken back). */
  const save = async (control: PluginExecutionControl, run: WorkflowRun, next: WorkflowRun, check?: () => void): Promise<WorkflowRun> => {
    const saved = await ports.write((store: WorkflowsStore) => { goingOn(store, control, run.run_id); check?.(); return store.mergeRun(run, next); });
    ports.moved(saved);
    return saved;
  };
  /** One change worked out from what is stored at that very moment, for what only the one who carries the run on changes. */
  const update = async (control: PluginExecutionControl, stored: Stored, change: (run: WorkflowRun) => WorkflowRun): Promise<WorkflowRun> => {
    const saved = await ports.write((store: WorkflowsStore) => { const run = stored(store); goingOn(store, control, run.run_id); return store.mergeRun(run, change(run)); });
    ports.moved(saved);
    return saved;
  };
  const runner = createStepRunner({ ports, save, finish: finishStep });

  /** Goes through the things one after another. One that waits for the person, or could not be done, does not keep the next one back. */
  const each = async (control: PluginExecutionControl, reach: ActionReach, given: WorkflowRun, index: number, step: EachStep): Promise<Moved> => {
    let run = given;
    if (!run.steps[index]!.found || run.steps[index]!.asks !== undefined) { const begun = await gatherEachItems(ports, control, run, index, step); if (!begun.go) return begun; run = begun.run; }
    const { run_id } = run, standings = () => ports.read((store: WorkflowsStore) => store.standings(run_id, step.step_id));
    // Only this changes the step, but the person may end the run, or have one more thing done again, at any moment.
    const change = (next: (run: WorkflowRun) => WorkflowRun) => update(control, store => store.run(run_id), next);
    for (;;) {
      control.signal?.throwIfAborted();
      const next = standings().find(item => (item.state === "queued" || item.state === "running") && !ports.sending?.(run_id, step.step_id, item.id));
      if (!next) break;
      if (run.steps[index]!.state !== "running") run = await change(now => withStep(now, index, { state: "running" }, ["problem"]));
      await follow(control, reach, store => runOf(store.run(run_id), step, store.item(run_id, step.step_id, next.id)));
    }
    const ended = standings(), ended_at = now();
    if (ended.some(item => !isSettled(item) && item.state !== "stopped")) return { run: await change(now => withStep(now, index, { state: "waiting" }, ["problem"])), go: false };
    if (run.steps[index]!.back) return { run: await change(now => doneAgain(now, index, counts(ended))), go: false };
    // It was stopped before, and only what the person picked out went on: the rest is for the next run, and so is what comes after.
    if (ended.some(item => item.state === "stopped")) return { run: await change(now => endsAs(now, "stopped", now.steps.map((one, place) => place === index ? { ...one, state: "skipped", ended_at } : place > index && one.state === "queued" ? { ...one, state: "skipped" } : one))), go: false };
    return { run: await change(now => finishStep(now, index, { output: counts(ended) })), go: true };
  };

  const runStep = (control: PluginExecutionControl, reach: ActionReach, run: WorkflowRun, index: number): Promise<Moved> => {
    const at = definitionAt(run, index);
    if (at.type === "ability") return runner.runAbility(control, reach, run, index, at);
    assertReady(wholeOf(run), at);
    if (at.type === "each") return each(control, reach, run, index, at);
    return at.type === "ai" ? runner.runAi(control, reach, run, index, at) : at.type === "judge" ? runner.runJudge(control, reach, run, index, at) : runner.runReview(control, run, index, at);
  };

  /** Goes on from where a run, or one thing in it, stands. Returns with it waiting, over, or held with the reason on its step. */
  async function follow(control: PluginExecutionControl, reach: ActionReach, stored: Stored, only?: string): Promise<WorkflowRun> {
    for (;;) {
      control.signal?.throwIfAborted();
      const found = ports.read(stored);
      if (found.state !== "running") return found;
      const index = only === undefined ? goesTo(ports, found) : currentStep(found), stands = found.steps[index];
      if (only !== undefined && stands?.step_id !== only) return found;
      if (!stands) {
        if (openSteps(found).length) return found;
        return update(control, stored, run => ({ ...run, state: "done" }));
      }
      if (stands.attempted_at) { await update(control, stored, run => withStep(run, index, { state: "checking" })); continue; }
      const run = stands.state === "queued" ? await update(control, stored, run => withStep(run, index, { state: "running", started_at: now() })) : found;
      try {
        const moved = await runStep(control, reach, run, index);
        await ports.report(moved.run, index, moved.run.state === "ended" ? "refused" : "succeeded");
        if (!moved.go && moved.run.state !== "running") return moved.run;
      } catch (error) {
        if (control.signal?.aborted) throw error;
        const failed = await update(control, stored, run => OPEN_RUN_STATES.includes(run.state) ? withStep(run, index, { state: "failed", ...stoppedBy(error) }, ["attempted_at"]) : run);
        await ports.report(failed, index, "failed");
        if (failed.state !== "running") return failed;
      }
    }
  }

  /** Until one of these conversations no longer waits for the person, or something of this run is answered meanwhile. */
  const waits = new Map<string, () => void>();
  const untilHeard = async (runId: string, conversations: readonly string[], signal?: AbortSignal): Promise<void> => {
    let answered = () => {};
    const answer = new Promise<void>(resolve => { answered = resolve; }), over = new AbortController(), either = signal ? AbortSignal.any([signal, over.signal]) : over.signal;
    waits.set(runId, answered);
    // What cannot be read here is asked for once more by its own step, which then says what is wrong with it.
    try { await Promise.race([answer, ...conversations.map(id => ports.agents.read(id, { after: "waiting", signal: either }).then(() => undefined, () => { signal?.throwIfAborted(); }))]); }
    finally { over.abort(); if (waits.get(runId) === answered) waits.delete(runId); }
  };
  /** Whether the conversation this place waits in has moved on; the step then takes up what came of it. */
  const heard = async (control: PluginExecutionControl, stored: Stored, conversation: string): Promise<void> => {
    const state = await ports.agents.read(conversation).then(work => work.state, () => undefined);
    if (state === "waiting") return;
    await update(control, stored, place => { const at = currentStep(place), stands = place.steps[at]; return stands?.state === "waiting" && stands.conversation === conversation ? withStep(place, at, { state: "running" }) : place; });
  };
  /** Does just this step of a run, or of one thing in it, to its end: work with tools, for the person who pressed. */
  const pressed = async (control: PluginExecutionControl, runId: string, stepId: string, item?: { readonly step: EachStep; readonly id: string }): Promise<void> => {
    const reach = { ...ports.reach({ ...control, work: runId }), person: true as const }, stored: Stored = store => { const run = store.run(runId); return item ? runOf(run, item.step, store.item(runId, item.step.step_id, item.id)) : run; };
    for (;;) {
      const place = await follow(control, reach, stored, stepId), stands = place.steps[currentStep(place)];
      if (stands?.step_id !== stepId || stands.state !== "waiting" || !stands.conversation) return;
      await untilHeard(`${runId} ${stepId}`, [stands.conversation], control.signal);
      await heard(control, stored, stands.conversation);
    }
  };
  /** Carries a run on until nothing in it can go on without the person. */
  const advance = async (control: PluginExecutionControl, runId: string): Promise<WorkflowRun> => {
    const reach = ports.reach({ ...control, work: runId });
    for (;;) {
      const run = await follow(control, reach, store => store.run(runId));
      if (ports.read((store: WorkflowsStore) => readyEachStep(ports, store, runId))) {
        await ports.write((store: WorkflowsStore) => { control.signal?.throwIfAborted(); const at = readyEachStep(ports, store, runId), stored = store.run(runId); return at === undefined ? stored : store.saveRun(stored, goesOn(stored, at)); });
        continue;
      }
      const waiting = ports.read((store: WorkflowsStore) => waitingTalks(ports, store, runId));
      if (!waiting.length) return run;
      await untilHeard(runId, waiting.map(({ steps }) => steps[currentStep({ steps })]!.conversation!), control.signal);
      for (const { outer, steps } of waiting) {
        const stored: Stored = store => { const now = store.run(runId); return outer ? runOf(now, outer.step, store.item(runId, outer.step.step_id, outer.item.id)) : now; };
        await heard(control, stored, steps[currentStep({ steps })]!.conversation!);
      }
    }
  };

  return {
    save, perform: runner.perform, finish: finishStep, advance, pressed, listNow: listNowStep,
    answered: (runId: string) => waits.get(runId)?.(),
    more: (runId: string): boolean => ports.read((store: WorkflowsStore) => {
      const run = store.run(runId);
      return run.state === "running" && goesTo(ports, run) >= 0 || readyEachStep(ports, store, runId) !== undefined;
    }),
  };
}
export type Executor = ReturnType<typeof createExecutor>;
