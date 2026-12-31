import type { ContentAdoptionInput, ContentAdoptionReadInput, ContentAdoptionRevertInput } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { activeUiLocale, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { characterRoleActions, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import {
  ActionError, bindActionHandler, validActionResultLinkRef, validActionResultSummaryRef, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionReference, type InferActionInput, type SearchEntriesPage,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { controlOf, OBJECTS_AT_ONCE, undoInput, workflowPublication, workflowsActions, type ItemView, type RunView, type WorkflowsActionPorts, type WorkflowUndo } from "./actions.js";
import { asksPerson, isAbility, judgeRulesOf, objectSourcesOf, offeredOf } from "./catalog.js";
import { createCarried, type CarriedWorkflow } from "./carried.js";
import { changedSince, movedOn, WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import { agreedKeys } from "./auto.js";
import type { ActionReach } from "./execute.js";
import { beganAgain, currentStep, endedAt, goesByItself, goesOn, isSettled, jobSteps, leftOut, OPEN_RUN_STATES, stepToAnswer, withStep, type RunStep, type Workflow, type WorkflowRun } from "./run.js";
import { createRuns } from "./runs.js";
import { bindWorkflowsPresentation } from "./presentation.js";
import { createWorkflowsSearchHandlers } from "./search.js";
import { choicePage, type WorkflowsStore } from "./store.js";
import { resultName } from "./shape.js";
import { stopEffects } from "./stop-effects.js";
import { definitionAt, flatSteps, parseStart, parseSteps, withFreshIds } from "./steps.js";
import { abilitiesNow, abilityNow, assertRunnable, gapsOf, namedBlanks, rolesNow, stepTitle, usedBy } from "./uses.js";
import { workflowUsages } from "./usages.js";

type Runs = ReturnType<typeof createRuns>;
type ActionInput<D> = D extends ActionDefinition<infer I, infer _O> ? I : never;
type UpdateInput = ActionInput<typeof workflowsActions.update>;
type AnswerInput = ActionInput<typeof workflowsActions.answer>;
type SendReviewInput = ActionInput<typeof workflowsActions.sendReview>;
type SendInput = ActionInput<typeof workflowsActions.send>;

/** What a conversation itself answered: nothing more comes of it. */
const WORK_ENDED: readonly string[] = ["workflows.work.gone", "workflows.work.failed"];

/** A frame gets the shared words only. Resolve approved platform words for the current reader without changing the stored run. */
function forReader(step: RunStep): RunStep {
  const view = step.presentation;
  if (!view || !activeUiLocale()) return step;
  const summary = validActionResultSummaryRef(view.summary_text) ? say.text(view.summary_text) : undefined;
  const link = view.link;
  const label = link && validActionResultLinkRef(link.label_text) ? say.text(link.label_text) : undefined;
  if (!summary && !label) return step;
  return { ...step, presentation: { ...view, ...(summary ? { summary } : {}), ...(link && label ? { link: { ...link, label } } : {}) } };
}

function buildRunView(ports: WorkflowsActionPorts, runs: Runs, stored: WorkflowRun, caller: ActionExecutionContext): RunView {
  const forPerson = caller.audience === "user";
  return ports.read(store => ({ run: { ...stored, steps: stored.steps.map(forReader) }, steps: jobSteps(stored, stepTitle), imported: store.isImported(stored.run_id),
    items: Object.fromEntries(stored.definition.flatMap(step => step.type !== "each" ? [] : [[step.step_id, store.items(stored.run_id, step.step_id).map((one): ItemView => {
      const small = runs.standingItem(store, stored, step, one), { id, title } = one, letter = one.steps.some(step => step.sent) ? "sent" as const : one.steps.some(step => step.send && step.state === "skipped") ? "left" as const : undefined;
      const line = { id, title, ...(letter ? { letter } : {}), ...(forPerson ? stopEffects(small.steps) : {}) }, state = one.state === "queued" || one.state === "skipped" ? one.state : small.state;
      return state === "waiting" || state === "checking" || state === "held" ? { ...line, state, steps: small.steps.map(forReader), whole: true } : { ...line, state, steps: small.steps.map(({ step_id, state }) => ({ step_id, state })) };
    })]])) }));
}

async function undoRunStep(ports: WorkflowsActionPorts, runs: Runs, input: InferActionInput<typeof undoInput>, caller: ActionExecutionContext): Promise<RunView> {
  const reach = ports.reach({ ...controlOf(caller), work: input.id });
  const find = (stored: WorkflowRun) => stored.steps.findIndex(step => step.step_id === input.step);
  const asked = ports.read(store => { store.assertOwnRun(input.id); return runs.placeOf(store, input); }), original = asked.steps[find(asked)], declared = original?.undo;
  if (!declared) throw workflowsErrors.invalid("Step has no undo command", { key: "workflows.error.undo-none" });
  if (!await reach.find(declared.reference)) throw workflowsErrors.unavailable("Step undo command is unavailable", { key: "workflows.error.undo-unavailable" });
  await reach.check(declared.reference as Required<ActionReference>, declared.input);
  // Marked before it is sent, so of two presses one sends; the mark stays when nobody said what came of it, and only `again` sends once more.
  const change = async (next: (step: RunStep) => RunStep) => {
    const saved = await ports.write(store => {
      const stored = runs.placeOf(store, input), index = find(stored), current = stored.steps[index];
      if (!current?.undo || current.again !== original.again) return movedOn();
      return store.mergeRun(stored, { ...stored, steps: stored.steps.map((step, at) => at === index ? next(step) : step) });
    });
    ports.moved(saved);
    return saved;
  };
  await change(step => {
    if (step.undone_at) throw workflowsErrors.conflict("Step was already undone", { key: "workflows.error.undo-none" });
    if (step.undo_sent_at && !input.again) throw workflowsErrors.uncertain("An earlier undo has no known outcome", { key: "workflows.error.undo-unconfirmed" });
    return { ...step, undo_sent_at: new Date().toISOString() };
  });
  await reach.invoke(declared.reference as Required<ActionReference>, declared.input);
  await change(({ undo_sent_at: _sent, ...step }) => ({ ...step, undone_at: new Date().toISOString() }));
  return buildRunView(ports, runs, ports.read(store => runs.standing(store, input.id)), caller);
}

async function updateWorkflow(ports: WorkflowsActionPorts, runs: Runs, input: UpdateInput, caller: ActionExecutionContext, reach: ActionReach, expected?: number): Promise<{ workflow: Workflow; previous?: Workflow; undo: WorkflowUndo }> {
  const definition = input.steps === undefined ? undefined : parseSteps(input.steps), start = input.start === undefined ? undefined : input.start && parseStart(input.start);
  for (;;) {
    const { before, record } = ports.read(store => ({ before: store.get(input.id), record: store.auto(input.id) })), steps = definition ?? before.steps;
    // Another name adds nothing, whatever can be asked about its steps just now.
    const keys = record && (definition || start !== undefined ? agreedKeys(steps, start === undefined ? before.start : start ?? undefined, await abilityNow(reach, steps)) : record.now);
    const answer = await ports.write(store => {
      const stood = store.get(input.id);
      if (expected !== undefined && stood.revision !== expected) throw changedSince();
      // Saved from elsewhere since it was weighed: what this makes of it is weighed again.
      if (keys ? stood.revision !== before.revision : store.auto(input.id) !== undefined) return undefined;
      const previous = input.revision === undefined ? undefined : stood;
      const saved = store.update(input.id, { ...(input.title === undefined ? {} : { title: input.title }), ...(definition ? { steps: definition } : {}), ...(start === undefined ? {} : { start }) });
      if (keys) runs.auto.edited(store, input.id, caller, keys, before.start);
      return { workflow: saved, ...(previous && input.revision !== previous.revision ? { previous } : {}),
        undo: { workflow_id: input.id, revision: saved.revision, before: { title: stood.title, steps: stood.steps, ...(stood.start ? { start: stood.start } : {}) } } };
    });
    // More to do than the person agreed to, or changed by someone else: what it was doing by itself stops with it.
    if (!answer) continue;
    if (keys) { await runs.auto.keep(input.id); if (!runs.auto.starts(input.id)) await runs.auto.stopOwn(input.id); }
    return answer;
  }
}

/** Takes one change to a workflow back. An edit goes back the way any edit goes in: what starts by itself is weighed again. */
async function restoreWorkflow(ports: WorkflowsActionPorts, runs: Runs, { workflow_id: id, revision, before, deleted }: WorkflowUndo, caller: ActionExecutionContext, reach: ActionReach): Promise<{ ok: true }> {
  if (before) {
    await updateWorkflow(ports, runs, { id, title: before.title, steps: before.steps as unknown as UpdateInput["steps"], start: before.start ?? null }, caller, reach, revision);
    return { ok: true };
  }
  await ports.write(store => {
    if (deleted) { store.restore(id, revision); return; }
    if (store.get(id).revision !== revision || store.auto(id) || store.runsPage(id, { page_size: 1 }).total) throw changedSince();
    store.delete(id);
  });
  await runs.auto.keep(id);
  return { ok: true };
}

async function answerRunStep(ports: WorkflowsActionPorts, runs: Runs, input: AnswerInput, caller: ActionExecutionContext): Promise<RunView> {
  const answerIn = (store: WorkflowsStore, stored: WorkflowRun): WorkflowRun => {
    const at = new Date().toISOString();
    if (input.answer === "skip" || input.answer === "redo") {
      const { run, step, item: one } = stored.outer ?? movedOn(), over = isSettled(one), stands = stored.steps[currentStep(stored)]?.state;
      // What may have been sent is looked into first, and what goes on just now is let be.
      if (input.answer === "redo" ? !over : over || !["waiting", "held", "failed"].includes(stands ?? "")) return movedOn();
      store.saveItem(run, step, one, input.answer === "redo" ? beganAgain(step, one) : leftOut({ ...one, steps: stored.steps }, at));
      return stored;
    }
    if (input.answer === "all" || input.answer === "none") {
      const index = stepToAnswer(stored, input.step, ["waiting"]);
      if (stored.steps[index]!.asks === undefined) return movedOn();
      return store.mergeRun(stored, withStep(stored, index, { state: "running", answer: input.answer }));
    }
    if (input.answer === "read") {
      const index = stepToAnswer(stored, input.step, ["waiting"]), asked = definitionAt(stored, index);
      // Seen: this answer had no way on, so it ends here, as it would have without stopping to show it.
      if (asked.type === "judge") return store.mergeRun(stored, endedAt(stored, index, stored.steps[index]!.verdict!, at));
      if (asked.type !== "review") return movedOn();
      return store.mergeRun(stored, withStep(stored, index, { state: "done", ended_at: at, ...(input.text === undefined ? {} : { output: { text: input.text } }) }));
    }
    // It is still being sent: what came of it is told by the send itself.
    if (runs.busy(input.id, stored.outer?.step.step_id ?? input.step, stored.outer?.item.id)) throw workflowsErrors.conflict("It is still being sent", { key: "workflows.error.still-sending" });
    const checked = input.answer === "done" ? stepToAnswer(stored, input.step, ["checking"]) : -1;
    if (checked >= 0) return store.mergeRun(stored, withStep(stored, checked, { ...(stored.steps[checked]!.send ? { sent: true as const } : {}), state: "done", ended_at: at, output: null }, ["attempted_at", "problem", "send"]));
    const index = stepToAnswer(stored, input.step, ["checking", "held", "failed"]), step = stored.steps[index]!;
    // A send is never repeated from here: it waits for the person's nod again, over what it would send.
    return store.mergeRun(stored, step.send ? withStep(stored, index, { state: "waiting", send: { ...step.send, version: step.send.version + 1 } }, ["attempted_at", "problem"])
      // Work that ended without an answer is handed over anew; work only lost from sight, or not to be read just then, is followed on.
      : withStep(stored, index, { state: "queued" }, ["attempted_at", "problem", "started_at", ...(step.problem && "key" in step.problem && WORK_ENDED.includes(step.problem.key) ? ["conversation", "open"] as const : [])]));
  };
  return runs.moves(async mark => {
    const { answered, on, left, working, theirs } = await ports.write(store => {
      store.assertOwnRun(input.id);
      // Off by now: what it had begun by itself is over, and what the person takes up of it is theirs from here on.
      const before = store.run(input.id), working = goesByItself(before) && !runs.auto.startsIn(store, before.workflow_id) ? runs.lapses(store, input.id) : undefined;
      if (working) store.takeUp(input.id);
      const stored = runs.placeOf(store, input), answered = answerIn(store, stored), run = store.run(input.id);
      // The run goes on with this one, whatever it stood at: it waited, was stopped, or was over. One that is being carried on takes it up by itself.
      const on = stored.outer && (working || !runs.busy(input.id)) ? store.saveRun(run, goesOn(runs.standing(store, input.id), stored.outer.step.step_id)) : undefined;
      mark(input.id);
      return { answered, on, working, theirs: goesByItself(run) && byPerson(stored, input), left: input.answer === "skip" ? stored.steps[currentStep(stored)]?.conversation : undefined };
    });
    if (working) await runs.lets(input.id, working);
    runs.executor.answered(input.id);
    // Left out, it needs no answer any more. A stop that does not reach the conversation changes nothing here.
    if (left) await ports.agents.stop(left).catch(() => undefined);
    if (theirs) await runs.doneByPerson(answered, input.step);
    else if (answered.outer ? on : answered.state === "running") await runs.goesOnAfter(on ?? answered);
    else ports.moved(answered);
    await runs.dealtWith(answered.workflow_id);
    return buildRunView(ports, runs, answered.outer ? ports.read(store => store.run(input.id)) : answered, caller);
  });
}

function buildSendReview(ports: WorkflowsActionPorts, runs: Runs, input: SendReviewInput): TrustedReviewOffer {
  return ports.read(store => {
    // The order in a run is fixed when its items are stored. A position fits the platform's request ID limit even when the original ID does not.
    const [runId = "", stepId = "", named, extra] = input.request_id.split(":");
    const position = Number(named);
    if (extra !== undefined || named !== undefined && (!Number.isSafeInteger(position) || position < 0 || named !== String(position))) return movedOn();
    store.assertOwnRun(runId);
    const stored = runs.placeOf(store, { id: runId, step: stepId }, named === undefined ? undefined : position);
    const index = stepToAnswer(stored, stepId, ["waiting"]), send = stored.steps[index]!.send, of = stored.outer ? { item: stored.outer.item.id } : {};
    if (!send) throw workflowsErrors.conflict("Workflow run moved on", { key: "workflows.error.run-changed" });
    const edited = input.draft?.input, content = edited && typeof edited === "object" && !Array.isArray(edited) ? edited as Record<string, unknown> : send.input;
    return {
      request: { summary: stepTitle(definitionAt(stored, index)), requirements: [], approver: { kind: "person" as const }, expires_at: null,
        choices: [{ id: "send", label: { key: "workflows.actions.runs-send.title" }, availability: { available: true as const }, accepts: [], returns: [] }] },
      target: { subject: { kind: "workflow_run", id: runId }, version: [stepId, named, send.version].filter(part => part !== undefined).join(":") },
      round_id: [stepId, named, send.version].filter(part => part !== undefined).join(":"),
      commands: { send: { id: runId, step: stepId, ...of, version: send.version, action: send.action, input: content } },
    };
  });
}

async function sendRunStep(ports: WorkflowsActionPorts, runs: Runs, input: SendInput, caller: ActionExecutionContext, reach: ActionReach): Promise<RunView> {
  const stored = ports.read(store => { store.assertOwnRun(input.id); return runs.placeOf(store, input); });
  const index = stepToAnswer(stored, input.step, ["waiting"]), send = stored.steps[index]!.send;
  if (!send || send.version !== input.version || send.action.capability_id !== input.action.capability_id || send.action.provider_id !== input.action.provider_id)
    throw workflowsErrors.conflict("What waits to be sent changed", { key: "workflows.error.run-changed" });
  const target = await reach.find(send.action);
  // What the action is now counts, not what it was when the step came to it: only a send goes out from here, never a deletion.
  if (!target?.availability.available || !isAbility(target) || !asksPerson(target)) throw workflowsErrors.unavailable("Sending action is unavailable", { key: "workflows.error.action-unavailable", args: { action: stepTitle(definitionAt(stored, index)) } });
  // The input is what the person read last, their own edits included; it is what goes out and what the run keeps.
  const agreed = { ...stored, steps: stored.steps.map((step, at) => at === index ? { ...step, send: { ...send, input: input.input } } : step) };
  // While it is on its way nobody is asked what became of it, and another window cannot send it again.
  // The rest goes on meanwhile: only this step, or this one thing, is taken.
  const of = [stored.run_id, stored.outer?.step.step_id ?? input.step, stored.outer?.item.id] as const;
  if (runs.busy(...of)) throw workflowsErrors.conflict("It is still being sent", { key: "workflows.error.still-sending" });
  const control = controlOf(caller), sending = runs.take(...of);
  let sent: WorkflowRun;
  try {
    sent = await runs.executor.perform({ ...control, signal: control.signal ? AbortSignal.any([control.signal, sending.signal]) : sending.signal }, ports.reach({ ...control, work: input.id }), agreed, index, target, input.input as Record<string, unknown>, stored);
    await ports.report(sent, index, sent.steps[index]!.state === "done" ? "succeeded" : "failed");
  }
  // Whoever asks from here on finds the run over, standing, or already carried on below: never as cut off.
  finally { sending.release(); ports.moved(stored); }
  runs.executor.answered(input.id);
  // The person's nod was for this one send.
  await runs.goesOnFrom(sent);
  await runs.dealtWith(sent.workflow_id);
  return buildRunView(ports, runs, ports.read(store => store.run(input.id)), caller);
}

export function createWorkflowsActionHandlers(projectId: string, ports: WorkflowsActionPorts): ActionHandlerBinding[] {
  const runs = createRuns(ports, { begin: workflowsActions.begin, carryOn: workflowsActions.carryOn, close: workflowsActions.autoClose.capability_id });
  const { auto, moves, standing, placeOf, lapsed, carryOn, halt, lapses, lets } = runs;
  const inScope = (caller: ActionExecutionContext) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Workflow requested for another project", { text_key: "common.error.forbidden" });
  };
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext, reach: ActionReach) => Promise<O>) => bindActionHandler(definition, async (input, caller) => {
    inScope(caller);
    return handle(input, caller, ports.reach(controlOf(caller)));
  });
  const view = (stored: WorkflowRun, caller: ActionExecutionContext) => buildRunView(ports, runs, stored, caller);
  const carried = createCarried({ read: ports.read, write: ports.write, titleOf: stepTitle });

  return [
    ...workflowPublication.bind(ports.fixedVersions, {
      snapshot: workflowId => ports.read(store => { const { title, steps: definition } = store.get(workflowId); return { title, steps: definition }; }),
      preview: ({ title, steps: definition }) => ({ media_type: "text/plain", text: [title, ...flatSteps(definition).map(stepTitle)].join("\n") }),
      save: (definition, _caller, copyId) => ports.write(store => {
        const made = store.create({ title: definition.title, steps: withFreshIds(parseSteps(definition.steps)) }, copyId);
        return { surface: WORKFLOWS_PLUGIN_ID, id: made.workflow_id, title: made.title };
      }),
    }),
    bind(workflowsActions.list, async input => ports.read(store => {
      const page = store.listPage(input);
      return { ...page, items: page.items.map(item => ({ ...item, ...(item.start ? { on: auto.starts(item.workflow_id), ...(auto.turnedOff(item.workflow_id) ? { turned_off: true as const } : {}) } : {}), ...(item.last_run ? { last_run: { ...item.last_run, state: standing(store, item.last_run.run_id).state } } : {}) })) };
    })),
    bind(workflowsActions.get, async (input, _caller, reach) => {
      const found = ports.read(store => store.get(input.id));
      return { workflow: found, gaps: gapsOf(found.steps, await usedBy(reach, found.steps)), ai_available: ports.textModel().available, auto: auto.view(found, await abilityNow(reach, found.steps)) };
    }),
    bind(workflowsActions.abilities, async (input, _caller, reach) => {
      const directory = await reach.discover();
      return { ...choicePage(await abilitiesNow(reach, directory, offeredOf(directory)), input, one => [one.group, one.title, one.action.provider_id, one.action.capability_id]), objects: objectSourcesOf(directory),
        // Someone who may not read the roles still sees everything else; an AI step then works as the Assistant.
        roles: await rolesNow(reach) };
    }),
    bind(workflowsActions.objects, async (input, _caller, reach) => {
      const source = await reach.find(input.source);
      if (!source?.action.search_source) throw workflowsErrors.unavailable("Object source is not available", { key: "workflows.step.action-unavailable" });
      const { entries, next_cursor } = await reach.invoke(input.source, { cursor: input.cursor ?? null, limit: OBJECTS_AT_ONCE }) as SearchEntriesPage;
      return { items: entries, next_cursor };
    }),
    bind(workflowsActions.judgments, async (input, _caller, reach) => choicePage(judgeRulesOf(await reach.discover()), input, one => [one.title, one.action.provider_id, one.action.capability_id])),
    bind(workflowsActions.create, async input => {
      const definition = parseSteps(input.steps ?? []);
      const workflow = await ports.write(store => store.create({ title: input.title ?? "", steps: definition, ...(input.start ? { start: parseStart(input.start) } : {}) }));
      return { workflow, undo: { workflow_id: workflow.workflow_id, revision: workflow.revision } };
    }),
    bind(workflowsActions.restore, ({ undo }, caller, reach) => restoreWorkflow(ports, runs, undo as unknown as WorkflowUndo, caller, reach)),
    bind(workflowsActions.update, (input, caller, reach) => updateWorkflow(ports, runs, input, caller, reach)),
    bind(workflowsActions.delete, async input => {
      const { revision, title } = await ports.write(store => { const { revision, title } = store.get(input.id); store.delete(input.id); return { revision, title }; });
      await auto.keep(input.id); await auto.stopOwn(input.id); await auto.dealt(input.id);
      return { ok: true as const, undo: { workflow_id: input.id, revision, deleted: true as const }, title };
    }),
    bind(workflowsActions.runs, async input => ports.read(store => {
      const page = store.runsPage(input.id, input);
      return { ...page, items: page.items.map(item => OPEN_RUN_STATES.includes(item.state) ? { ...item, state: standing(store, item.run_id).state } : item) };
    })),
    bind(workflowsActions.run, async (input, caller) => {
      const shown = view(ports.read(store => standing(store, input.id)), caller), have = new Set(input.have), { run } = shown;
      // A list that is gone through one by one is read again with every change of any of its things: it is sent once.
      const same = run.steps.flatMap((step, index) => definitionAt(run, index).type === "ability" && step.output !== undefined && have.has(resultName(step)) ? [step.step_id] : []);
      return same.length ? { ...shown, run: { ...run, steps: run.steps.map(step => { const { output: _output, ...rest } = step; return same.includes(step.step_id) ? rest : step; }) }, same } : shown;
    }),
    bind(workflowsActions.start, async (input, caller, reach) => {
      const found = ports.read(store => store.get(input.id));
      await assertRunnable(reach, found);
      return moves(async mark => {
        const { started, over } = await ports.write(store => {
          if (store.get(input.id).revision !== found.revision) {
            throw workflowsErrors.conflict("Workflow changed before the run started", { key: "workflows.error.definition-changed" });
          }
          // What was taken back in Settings still stands as if it went on: it holds nothing from the person's own run.
          const over = store.openRuns(input.id).filter(run => lapsed(store, run.run_id)).map(({ run_id }) => ({ run_id, working: lapses(store, run_id) })), started = store.beginRun(found);
          mark(started.run_id);
          return { started, over };
        });
        for (const { run_id, working } of over) await lets(run_id, working);
        await carryOn(started);
        return view(started, caller);
      });
    }),
    bind(workflowsActions.answer, (input, caller) => answerRunStep(ports, runs, input, caller)),
    bind(workflowsActions.item, async input => ports.read(store => {
      const stored = placeOf(store, input), one = stored.outer!.item;
      const item = one.state === "queued" || one.state === "skipped" ? one : { ...one, state: stored.state, steps: stored.steps };
      return { item: { ...item, steps: item.steps.map(forReader) } };
    })),
    bind(workflowsActions.sendReview, async input => buildSendReview(ports, runs, input)),
    bind(workflowsActions.send, (input, caller, reach) => sendRunStep(ports, runs, input, caller, reach)),
    bind(workflowsActions.stop, async (input, caller) => view(await halt(input.id), caller)),
    bind(workflowsActions.undoStep, (input, caller) => undoRunStep(ports, runs, input, caller)),
    bind(workflowsActions.autoLook, (input, caller, reach) => auto.look(input.id, controlOf(caller), reach)),
    bind(workflowsActions.autoReview, (input, _caller, reach) => auto.review(input.request_id, reach)),
    bind(workflowsActions.autoOpen, async (input, caller, reach) => { const was = auto.turnedOff(input.id), opened = await auto.open(input, controlOf(caller), reach); if (was) await auto.dealt(input.id); return opened; }),
    bindActionHandler(workflowsActions.autoRunning, () => ({ items: auto.running() })),
    bind(workflowsActions.autoClose, async input => { await auto.close(input.id); return { on: false as const }; }),
    bind(workflowsActions.autoWake, async (input, caller) => {
      if (caller.principal?.kind !== "plugin" || caller.principal.plugin_uuid !== WORKFLOWS_PLUGIN_ID) throw new ActionError("actions.forbidden", "Only Workflows takes its own times", { text_key: "common.error.forbidden" });
      await auto.due(input);
      return { taken: true as const };
    }),
    bind(workflowsActions.begin, async (input, caller) => view(await auto.begin(input, caller), caller)),
    bind(workflowsActions.carryOn, async (input, caller) => view(await auto.carriesOn(input.id, caller), caller)),
    bind(workflowsActions.carriedOffer, async (_input, _caller, reach) => carried.offer(await namedBlanks(reach))),
    bind(workflowsActions.carriedAdopt, async (input, _caller, reach) => carried.adopt(input as unknown as ContentAdoptionInput<CarriedWorkflow>, await namedBlanks(reach),
      // Whoever may not read the roles still gets the workflow; the steps that need one say so.
      () => reach.invoke(characterRoleActions.list, {}).then(found => found as CharacterRoleCatalog, () => null))),
    bind(workflowsActions.carriedRead, async (input, _caller, reach) => carried.read(input as unknown as ContentAdoptionReadInput<CarriedWorkflow>, await namedBlanks(reach))),
    bind(workflowsActions.carriedRevert, async input => carried.revert(input as unknown as ContentAdoptionRevertInput)),
    bind(workflowsActions.usages, async (input, _caller, reach) => ({ usages: await workflowUsages(input, ports.read(store => ({ workflows: store.list(), runs: store.openRuns() })), auto.starts, reach) })),
    ...createWorkflowsSearchHandlers(projectId, ports.read, standing),
    bindWorkflowsPresentation(ports.read, standing),
  ];
}

/**
 * Whether trying this step again in a run of the workflow's own is done as whoever presses, that step alone: work with tools (C-11), and what it was
 * refused for want of a person. Anything else goes on as the workflow.
 */
const byPerson = (stored: WorkflowRun, input: { readonly step: string; readonly answer: string }): boolean => {
  const step = flatSteps(stored.definition).find(one => one.step_id === input.step), stands = stored.steps.find(one => one.step_id === input.step);
  return input.answer === "again" && (step?.type === "ai" && step.how === "work" || !!stands?.press);
};
