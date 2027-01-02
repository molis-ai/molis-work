import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginBackgroundClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createAuto, type AutoPorts, type OwnCommands } from "./auto-actions.js";
import { movedOn } from "./errors.js";
import { createExecutor, type ExecutionPorts } from "./execute.js";
import { currentStep, goesByItself, goesOn, interruptedRun, OPEN_RUN_STATES, runOf, stoppedItem, stoppedRun, type RunItem, type WorkflowRun } from "./run.js";
import type { WorkflowsStore } from "./store.js";
import { flatSteps, type EachStep } from "./steps.js";
import { stepTitle } from "./uses.js";

/** What carrying runs on needs of the platform. */
export interface RunPorts extends Omit<ExecutionPorts, "titleOf" | "sending">, Omit<AutoPorts, "read" | "write"> {
  readonly background: Pick<PluginBackgroundClient, "start">;
}

/**
 * The runs of one activation: which are being carried on here just now, how each really stands, and starting, going on with and stopping them, for
 * whoever pressed or as the workflow itself (`auto-actions.ts`). How one step after another is done is `execute.ts`; what a caller may ask for,
 * `actions.ts`.
 */
export function createRuns(ports: RunPorts, commands: OwnCommands) {
  /** Runs this activation is carrying on now, each with the way to stop it. A run saved as running that is not here was cut off. */
  const active = new Map<string, AbortController>();
  /** Runs the platform is just now asked to have carried on as their workflow. */
  const handed = new Set<string>();
  /** Runs just written as going on, until whatever carries them on has them: nobody finds one cut off in between. Marked inside the write itself. */
  const moving = new Map<string, number>();
  const moves = async <T>(work: (mark: (runId: string) => void) => Promise<T>): Promise<T> => {
    const marked: string[] = [];
    try { return await work(runId => { marked.push(runId); moving.set(runId, (moving.get(runId) ?? 0) + 1); }); }
    finally { for (const runId of marked) { const left = moving.get(runId)! - 1; if (left) moving.set(runId, left); else moving.delete(runId); } }
  };

  /** What is being carried on or sent here just now, as `active` names it. */
  const keyOf = (runId: string, stepId?: string, itemId?: string) => [runId, stepId, itemId].filter(part => part !== undefined).join("\n");
  /**
   * Whether a step of a run that goes by itself, or of one thing in it, was handed over on the person's own press and is not through. Only they can read
   * that conversation (C-11): once nothing follows it for them any more, it is left for their next press.
   */
  const leftToPerson = (runId: string, stepId: string, itemId?: string): boolean => ports.read(store => {
    const run = store.run(runId);
    if (!goesByItself(run) || !flatSteps(run.definition).some(step => step.type === "ai" && step.how === "work")) return false;
    const steps = itemId === undefined ? run.steps.filter(step => step.step_id === stepId) : store.item(runId, stepId, itemId).steps, at = steps[currentStep({ steps })];
    return !!at?.conversation && at.state !== "done";
  });
  const executor = createExecutor({ ...ports, titleOf: stepTitle, sending: (...one) => active.has(keyOf(...one)) || leftToPerson(...one) });

  /** Whether the person's own press is seeing to a step of this run just now: a letter on its way, work with tools. */
  const pressed = (runId: string): boolean => [...active.keys()].some(key => key.startsWith(runId + "\n"));
  /** Whether the step the run itself stands at is on its way out on the person's own press. */
  const beingSent = (run: WorkflowRun): boolean => run.steps.some(step => active.has(keyOf(run.run_id, step.step_id)));
  /** One that began by itself, and whose workflow no longer may: it is over, though nobody was here to write that down yet. */
  const lapsed = (store: WorkflowsStore, runId: string): boolean => { const run = store.run(runId); return goesByItself(run) && OPEN_RUN_STATES.includes(run.state) && !store.isImported(runId) && !auto.startsIn(store, run.workflow_id); };
  /** The run as it really stands: one that says it runs, with nothing carrying it on here, was interrupted. */
  const standing = (store: WorkflowsStore, runId: string): WorkflowRun => {
    const stored = store.run(runId);
    // While what the person pressed is under way it is shown as that, and can be stopped.
    if (lapsed(store, runId)) return pressed(runId) ? stored : stoppedRun(stored, stored.updated_at);
    return active.has(runId) || moving.has(runId) || beingSent(stored) || store.isImported(runId) ? stored : interruptedRun(stored);
  };
  /** The step done for each thing that this step is, or stands in. */
  const eachOf = (stored: WorkflowRun, stepId: string): EachStep => {
    const found = stored.definition.find((step): step is EachStep => step.type === "each" && (step.step_id === stepId || flatSteps(step.steps).some(inner => inner.step_id === stepId)));
    return found ?? movedOn();
  };
  const standingItem = (store: WorkflowsStore, stored: WorkflowRun, step: EachStep, one: RunItem): WorkflowRun => {
    const small = runOf(stored, step, lapsed(store, stored.run_id) && !active.has(keyOf(stored.run_id, step.step_id, one.id)) ? stoppedItem(runOf(stored, step, one)) : one);
    return one.state === "queued" || active.has(stored.run_id) || moving.has(stored.run_id) || active.has(keyOf(stored.run_id, step.step_id, one.id)) || store.isImported(stored.run_id) ? small : interruptedRun(small);
  };
  /** The run a step stands in: the whole, or the small one of the thing that is named. */
  const placeOf = (store: WorkflowsStore, input: { readonly id: string; readonly step: string; readonly item?: string }, position?: number): WorkflowRun => {
    const stored = standing(store, input.id);
    if (input.item === undefined && position === undefined) return stored;
    const step = eachOf(stored, input.step);
    const item = position === undefined ? input.item : store.standings(input.id, step.step_id)[position]?.id;
    return standingItem(store, stored, step, store.item(input.id, step.step_id, item ?? movedOn()));
  };
  /** Goes on in the background with this call's own authority. A run is carried on once at a time. */
  const carryOn = async (stored: WorkflowRun, rested?: () => Promise<void>): Promise<void> => {
    if (active.has(stored.run_id)) return;
    const controller = new AbortController();
    active.set(stored.run_id, controller);
    const over = () => { if (active.get(stored.run_id) === controller) active.delete(stored.run_id); };
    try {
      const execution = await ports.background.start(async control => {
        try {
          for (;;) {
            const run = await executor.advance(control, stored.run_id);
            // Something was answered after its last look: it is taken up before this ends, for no other call would.
            if (!executor.more(stored.run_id)) return run;
          }
        }
        // Said while this work may still speak: a run left as running with nothing carrying it on is shown as cut off from now on.
        finally {
          over();
          try { ports.moved(stored); } catch { /* the plugin is stopping, and its page with it */ }
          // A notice that is refused or lost, or a run owed that cannot begin, leaves this one as it is.
          await rested?.().catch(() => undefined);
          await auto.over(stored.workflow_id).catch(() => undefined);
        }
      }, { signal: controller.signal });
      void execution.result.then(over, over);
    } catch (error) { over(); throw error; }
  };

  /** The person dealt with something of a workflow: what was said about it is over, and where that ended the run, a change that came meanwhile is taken up. */
  const dealtWith = async (workflowId: string): Promise<void> => { await auto.dealt(workflowId); await auto.over(workflowId).catch(() => undefined); };
  /** Stops a run and whatever carries it on or is being sent from it. */
  const halt = async (runId: string): Promise<WorkflowRun> => {
    const { working, stopped } = await ports.write(store => stopIn(store, runId));
    await letGo(runId, working);
    ports.moved(stopped);
    await dealtWith(stopped.workflow_id);
    return stopped;
  };
  /** Ends what a workflow had going by itself. What the person pressed themselves comes to its own end first; the last of that ends the run. */
  const ends = async (runId: string): Promise<void> => { if (pressed(runId)) hush(runId); else await halt(runId); };
  /** The same inside a write, for a run that is over but not written so yet; what it answers goes to `lets` after it. */
  const lapses = (store: WorkflowsStore, runId: string): readonly string[] => {
    if (!pressed(runId)) return stopIn(store, runId).working;
    store.stopItems(store.run(runId), (...one) => active.has(keyOf(runId, ...one)));
    return [];
  };
  const lets = async (runId: string, working: readonly string[]): Promise<void> => { if (pressed(runId)) hush(runId); else await letGo(runId, working); };
  /** Writes that a run is over, and says which conversations were doing a step of it. */
  const stopIn = (store: WorkflowsStore, runId: string): { working: string[]; stopped: WorkflowRun } => {
    store.assertOwnRun(runId);
    const before = store.run(runId), places = [before, ...before.definition.flatMap(step => step.type === "each" ? store.items(runId, step.step_id).map(one => runOf(before, step, one)) : [])];
    return { working: OPEN_RUN_STATES.includes(before.state) ? places.filter(place => OPEN_RUN_STATES.includes(place.state)).flatMap(place => place.steps[currentStep(place)]?.conversation ?? []) : [], stopped: store.stopRun(runId) };
  };
  const cut = () => new ActionError("actions.cancelled", "Workflow run stopped", { text_key: "workflows.error.run-cancelled" });
  /** What carries the run on writes nothing more, however long what it called takes to answer: what is picked out from here on is carried on anew. */
  const hush = (runId: string): void => { active.get(runId)?.abort(cut()); active.delete(runId); };
  const letGo = async (runId: string, working: readonly string[]): Promise<void> => {
    for (const [key, going] of active) if (key.startsWith(runId + "\n")) going.abort(cut());
    hush(runId);
    // The role doing a step stops with the run. Its conversation stays, and a stop that does not reach it leaves the run stopped all the same.
    for (const work of working) await ports.agents.stop(work).catch(() => undefined);
  };
  const auto = createAuto({ ports, commands, executor, standing, isActive: runId => active.has(runId) || moving.has(runId) || pressed(runId), moves, carryOn, ends, stopIn, letGo });
  /** Turned off, or its permission taken back: nothing more is done (C-09). */
  const isLapsed = (runId: string): boolean => ports.read(store => lapsed(store, runId));
  /** Goes on after the person dealt with something: a run that is the workflow's own as the workflow, while that is on, any other as the person. */
  const goesOnAfter = async (run: WorkflowRun): Promise<void> => {
    // Whatever carries it on, or is about to, takes this up as well.
    if (active.has(run.run_id) || handed.has(run.run_id)) { ports.moved(run); return; }
    // Decided at once: nobody may read the run in between and find it cut off.
    if (!goesByItself(run)) { await carryOn(run); return; }
    if (isLapsed(run.run_id)) { await ends(run.run_id); return; }
    handed.add(run.run_id);
    try { await auto.resume(run); }
    catch (error) { ports.moved(run); throw error; }
    finally { handed.delete(run.run_id); }
  };
  /** Once one step was done by the person's own press while the rest was let be: what comes after it goes on, and so does what was answered meanwhile. */
  const goesOnFrom = ({ run_id, outer }: WorkflowRun): Promise<void> => moves(async mark => {
    if (isLapsed(run_id)) { await ends(run_id); return; }
    if (outer) {
      // Stopped while this was on its way: it stays so (C-09).
      const on = await ports.write(store => {
        const run = store.run(run_id);
        if (active.has(run_id) || !OPEN_RUN_STATES.includes(run.state) || lapsed(store, run_id)) return undefined;
        const saved = store.saveRun(run, goesOn(standing(store, run_id), outer.step.step_id));
        mark(run_id);
        return saved;
      });
      if (on) await goesOnAfter(on);
    }
    if (executor.more(run_id)) { mark(run_id); await goesOnAfter(ports.read(store => store.run(run_id))); }
  });
  /**
   * Work with tools in a run that began by itself, or a step refused with nobody there, is done for whoever presses, as them (C-11), and that step alone: what comes after it, and what
   * else the run has to do meanwhile, is the workflow's.
   */
  const doneByPerson = async (place: WorkflowRun, stepId: string): Promise<void> => {
    const { run_id, outer } = place, key = keyOf(run_id, outer?.step.step_id ?? stepId, outer?.item.id), own = new AbortController();
    active.set(key, own);
    const over = () => { if (active.get(key) === own) active.delete(key); };
    try {
      const execution = await ports.background.start(async control => {
        try { await executor.pressed(control, run_id, stepId, outer && { step: outer.step, id: outer.item.id }); }
        finally {
          over();
          try { ports.moved(place); } catch { /* the plugin is stopping, and its page with it */ }
          executor.answered(run_id);
          if (!own.signal.aborted) {
            await goesOnFrom(place).catch(() => undefined);
            // Nothing came after it: the run is over with it.
            await auto.over(place.workflow_id).catch(() => undefined);
          }
        }
      }, { signal: own.signal });
      void execution.result.then(over, over);
    } catch (error) { over(); throw error; }
    if (outer) await goesOnFrom(place);
  };

  return { auto, executor, moves, standing, standingItem, placeOf, lapsed, carryOn, dealtWith, halt, lapses, lets, goesOnAfter, goesOnFrom, doneByPerson,
    /** Whether a run, a step of it or one thing in that is being seen to here just now. */
    busy: (...of: Parameters<typeof keyOf>): boolean => active.has(keyOf(...of)),
    /** Takes a step, or one thing in it, for as long as the person's press sees to it: nobody is asked meanwhile what became of it, and stopping the run ends it. */
    take: (...of: Parameters<typeof keyOf>): { readonly signal: AbortSignal; release(): void } => { const own = new AbortController(), key = keyOf(...of); active.set(key, own); return { signal: own.signal, release: () => { active.delete(key); } }; } };
}
