import { ActionError, RUN_MISSED_GRACE_MS, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { unattendedWorkId } from "@molis-ai/molis-work-contracts/platform/permissions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDueChange, type PluginDueDelivery } from "@molis-ai/molis-work-contracts/platform/plugin";
import { t as uiText, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AutoNote, AutoRecord } from "./auto.js";
import {
  chainOfRuns,
  createAutoRegistration,
  foundRun,
  foundWorkflow,
  isAutoOn,
  KEY,
  nowIso,
  OWED,
  RECHECK_MS,
  startsAutoIn,
  waitsInRun,
  WATCH,
  type AutoParts,
  type AutoPorts,
} from "./auto-schedule.js";
import { WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import { goesByItself, OPEN_RUN_STATES, type WorkflowRun } from "./run.js";
import type { StartedBy } from "./shape.js";

export { autoSchemas, type AutoLook, type AutoParts, type AutoPorts, type AutoView, type OwnCommands } from "./auto-schedule.js";

/** One notice each time a run that nobody is watching comes to stand still, with how much of it waits for the person. */
async function notifyWaitingOrCut(ports: AutoPorts, run: WorkflowRun, why: "waits" | "cut"): Promise<void> {
  if (!ports.notifications || why === "waits" && !OPEN_RUN_STATES.includes(run.state)) return;
  const name = run.title || uiText.text("workflows.flow.untitled"), args = textArgs({ title: name });
  // It counts until it is dealt with, and once however often the run came to stand still: what was said before goes as this is said.
  const before = why === "waits" && ports.notifications.settle({ id: run.workflow_id, key_prefix: `${run.run_id}:waits:` }).catch(() => undefined);
  await ports.notifications.send({ channel_id: why, ...(why === "waits" ? { waits: true } : {}), key: `${run.run_id}:${why}:${run.updated_at}`, title: { key: why === "cut" ? "workflows.auto.notice.cut" : "workflows.auto.notice.waits", args },
    body: { key: "workflows.auto.notice.count", args: textArgs({ count: waitsInRun(ports, run).size || 1 }) }, open: { surface: WORKFLOWS_PLUGIN_ID, id: run.workflow_id, title: name } });
  await before;
}

/** The person dealt with something of a workflow: what was said about it is over, unless a run of its own still waits for them. */
async function settleDealtNotices(ports: AutoPorts, workflowId: string): Promise<void> {
  if (ports.read(store => store.openRuns(workflowId)).some(run => goesByItself(run) && waitsInRun(ports, run).size > 0)) return;
  // What was done about it stands, also when taking down what was said does not work.
  await ports.notifications?.settle({ id: workflowId }).catch(() => undefined);
}

/** Only the work itself, as the platform's grant names it, may begin a run or carry one on as that work. */
function assertItself(ports: AutoPorts, caller: ActionExecutionContext, workflowId: string): AutoRecord {
  const record = ports.read(store => store.auto(workflowId)), principal = caller.principal;
  if (principal?.kind !== "workflow" || principal.workflow_id !== unattendedWorkId(WORKFLOWS_PLUGIN_ID, workflowId) || caller.delegated_by !== undefined || !record?.on) throw new ActionError("actions.forbidden", "Only the workflow itself starts this way", { text_key: "common.error.forbidden" });
  return record;
}

interface RunControlContext {
  readonly parts: AutoParts;
  keep(workflowId: string): Promise<void>;
  note(workflowId: string, said: AutoNote | undefined): Promise<void>;
  starts(workflowId: string): boolean;
  saidOff(workflowId: string): boolean;
  stopOwn(workflowId: string): Promise<void>;
  dealt(workflowId: string): Promise<void>;
  watch(): void;
  tell(run: WorkflowRun, why: "waits" | "cut"): Promise<void>;
  resume(run: WorkflowRun): Promise<void>;
}

/** Turned off by what happened, not by the person: it says why, and what it was doing by itself stops. */
async function turnOffForCause(ctx: RunControlContext, workflowId: string, why: AutoNote): Promise<void> {
  const { ports } = ctx.parts;
  await ports.write(store => { const record = store.auto(workflowId); if (record) { const { owes: _owes, ...rest } = record; store.setAuto(workflowId, { ...rest, on: false, note: why }); } });
  await ctx.keep(workflowId);
  await ctx.stopOwn(workflowId);
  const title = ports.read(store => foundWorkflow(store, workflowId)?.title) || uiText.text("workflows.flow.untitled");
  await ports.notifications?.send({ channel_id: "off", key: `${workflowId}:off:${why.at}`, title: { key: "workflows.auto.notice.off", args: textArgs({ title }) },
    body: why.kind !== "loop" ? { key: "workflows.auto.notice.off-gone" } : why.workflow_id ? { key: "workflows.start.loop", args: textArgs({ title: why.title || uiText.text("workflows.flow.untitled") }) } : { key: "workflows.auto.notice.off-loop" }, open: { surface: WORKFLOWS_PLUGIN_ID, id: workflowId, title } });
}

/**
 * What it watches changed. What it changed itself is no reason to start again; what another workflow or another plugin changed is, unless this one
 * had set that off: then the two would go on for ever, and it stops here. Whoever else changed it meanwhile makes it an ordinary change.
 */
async function handleWatchedChange(ctx: RunControlContext, workflowId: string, at: string, { works, led, others, gone }: PluginDueChange): Promise<void> {
  const { ports, commands } = ctx.parts;
  const { workflow, record, busy, from, back } = ports.read(store => {
    const other = works.filter(runId => { const run = foundRun(store, runId); return !!run && run.workflow_id !== workflowId; }), chain = others ? new Map<string, WorkflowRun>() : chainOfRuns(store, other);
    // Only another plugin stands between: it is not told which.
    const round = !others && chainOfRuns(store, led).has(workflowId);
    return { workflow: foundWorkflow(store, workflowId), record: store.auto(workflowId), busy: store.openRuns(workflowId).length > 0, from: [...new Set([...other, ...led])], back: chain.has(workflowId) ? (({ workflow_id, title }) => ({ workflow_id, title }))([...chain.values()][0]!) : round ? {} : undefined };
  });
  if (!workflow || !isAutoOn(ports, workflow, record)) { await ctx.keep(workflowId); await ctx.stopOwn(workflowId); return; }
  if (gone) { await turnOffForCause(ctx, workflowId, { kind: "gone", at: nowIso() }); return; }
  if (!others && !from.length) return;
  if (back) { await turnOffForCause(ctx, workflowId, { kind: "loop", at: nowIso(), ...back }); return; }
  if (busy) {
    // One more run is owed for all of it: for whoever else changed it, or for every run that did.
    await ports.write(store => {
      const record = store.auto(workflowId), owed = record?.owes;
      if (record) store.setAuto(workflowId, { ...record, owes: { at, ...(others || owed && !owed.from ? {} : { from: [...new Set([...owed?.from ?? [], ...from])] }) } });
    });
    return;
  }
  await ports.unattended!.run(workflowId, record!.version, commands.begin, { id: workflowId, by: { kind: "change", at, ...(others ? {} : { from }) } });
}

/** A run came to its end, whoever started it: a change that came meanwhile is taken up now. */
async function handleOwedRun(ctx: RunControlContext, workflowId: string): Promise<void> {
  const { ports, commands } = ctx.parts;
  const { workflow, record, busy } = ports.read(store => ({ workflow: foundWorkflow(store, workflowId), record: store.auto(workflowId), busy: store.openRuns(workflowId).length > 0 }));
  if (!record?.owes || busy || !workflow?.start?.watch || !isAutoOn(ports, workflow, record)) return;
  // While the person holds everything back it waits as anything else that starts by itself does, and is asked for again when that is over.
  const entry = ports.due?.register({ entry_key: OWED + workflowId, due_at: nowIso(), work: true });
  if (entry?.held_until) return;
  ports.due?.cancel(OWED + workflowId);
  await ports.unattended!.run(workflowId, record.version, commands.begin, { id: workflowId, by: { kind: "owed" } });
}

/** Runs that were going on by themselves when this computer stopped: nobody else would hear of them. */
async function recheckUnattendedRuns(ctx: RunControlContext): Promise<void> {
  const { ports, executor, standing, isActive } = ctx.parts;
  let going = false;
  // Its times are taken out of the registry while the plugin is off, and another computer's change came with nobody here to act on it.
  for (const workflowId of ports.read(store => store.autos())) {
    await ctx.keep(workflowId);
    // Another computer's change may have stopped a run that was said to wait.
    if (!ctx.starts(workflowId)) { await ctx.stopOwn(workflowId); if (!ctx.saidOff(workflowId)) await ctx.dealt(workflowId); }
  }
  for (const run of ports.read(store => store.openRuns())) {
    if (!goesByItself(run)) continue;
    if (isActive(run.run_id)) { going = true; continue; }
    const stands = ports.read(store => standing(store, run.run_id));
    if (stands.state === run.state) {
      // The last thing it waited for was dealt with just as this computer stopped: nothing is left to look at, and it goes on.
      if (executor.more(run.run_id)) { going = true; await ctx.resume(run).catch(() => undefined); }
      continue;
    }
    await ctx.note(run.workflow_id, { kind: "cut", at: nowIso() });
    await ctx.tell(stands, "cut");
  }
  for (const workflowId of ports.read(store => store.autos())) await handleOwedRun(ctx, workflowId).catch(() => undefined);
  if (going) ctx.watch();
}

async function handleDueDelivery(ctx: RunControlContext, { entry_key, due_at, change }: Pick<PluginDueDelivery, "entry_key" | "due_at" | "change">): Promise<void> {
  const { ports, commands } = ctx.parts;
  if (entry_key === OVERVIEW_REFRESH_ENTRY_KEY) { await recheckUnattendedRuns(ctx); return; }
  if (entry_key.startsWith(WATCH)) { await handleWatchedChange(ctx, entry_key.slice(WATCH.length), due_at, change ?? { works: [], led: [], others: true }); return; }
  if (entry_key.startsWith(OWED)) { await handleOwedRun(ctx, entry_key.slice(OWED.length)); return; }
  if (!entry_key.startsWith(KEY)) return;
  const workflowId = entry_key.slice(KEY.length), { workflow, record, busy } = ports.read(store => ({ workflow: foundWorkflow(store, workflowId), record: store.auto(workflowId), busy: store.openRuns(workflowId).length > 0 }));
  // Turned off, taken back or changed since: the time is let go, and so is the entry.
  if (!workflow || !isAutoOn(ports, workflow, record)) { await ctx.keep(workflowId); await ctx.stopOwn(workflowId); return; }
  if (busy) await ctx.note(workflowId, { kind: "busy", at: due_at });
  else await ports.unattended!.run(workflowId, record!.version, commands.begin, { id: workflowId, by: { kind: "time", at: due_at } });
}

export function createAuto(parts: AutoParts) {
  const { ports, commands, standing, moves, carryOn, ends } = parts;
  const stopOwn = async (workflowId: string): Promise<void> => { for (const run of ports.read(store => store.openRuns(workflowId))) if (goesByItself(run)) await ends(run.run_id); };
  /** The platform's reserved entry also comes after a long time off. */
  const watch = () => { ports.due?.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: new Date(Date.now() + Math.min(RECHECK_MS, RUN_MISSED_GRACE_MS)).toISOString() }); };
  const tell = (run: WorkflowRun, why: "waits" | "cut") => notifyWaitingOrCut(ports, run, why);
  const dealt = (workflowId: string) => settleDealtNotices(ports, workflowId);
  const registration = createAutoRegistration({ parts, stopOwn, dealt, watch });

  /**
   * What goes on after the person answered or sent something in a run that started by itself does so as the workflow, for as long as it is on, not as
   * the person: their nod was for that one thing (S-irreversible-callers).
   */
  const resume = async (run: WorkflowRun): Promise<void> => {
    const { version } = ports.read(store => store.auto(run.workflow_id))!;
    // Should the platform refuse, somebody still comes to find it cut off, and says so.
    watch();
    await ports.unattended!.run(run.workflow_id, version, commands.carryOn, { id: run.run_id });
  };

  const ctx: RunControlContext = {
    parts, keep: registration.keep, note: registration.note, starts: registration.starts, saidOff: registration.saidOff,
    stopOwn, dealt, watch, tell, resume,
  };

  const begin = async (input: { readonly id: string; readonly by: object }, caller: ActionExecutionContext): Promise<WorkflowRun> => {
    assertItself(ports, caller, input.id);
    const asked = input.by as StartedBy | { readonly kind: "owed" };
    return moves(async mark => {
      const { run, isNew } = await ports.write(store => {
        // What is owed is what the record says, and it is over with this very write: when it came says nothing about whether it was taken up.
        const owed = store.auto(input.id)?.owes;
        if (asked.kind === "owed" && !owed) throw workflowsErrors.conflict("Nothing is owed any more", { key: "workflows.auto.error.changed" });
        const by: StartedBy = asked.kind === "owed" ? { kind: "change", ...owed! } : asked, before = asked.kind === "owed" ? undefined : store.startedFor(input.id, asked);
        if (before) return { run: before, isNew: false };
        // The person may have changed it since the time came.
        if (!startsAutoIn(ports, store, input.id)) throw workflowsErrors.conflict("It is not turned on as it stands", { key: "workflows.auto.error.changed" });
        if (store.openRuns(input.id).length) throw workflowsErrors.conflict("The last run is not over", { key: "workflows.auto.error.busy" });
        const { note: _note, owes: _owes, ...record } = store.auto(input.id)!, run = store.beginRun(store.get(input.id), by);
        store.setAuto(input.id, record);
        mark(run.run_id);
        return { run, isNew: true };
      });
      if (isNew) { watch(); await carryOn(run, async () => tell(ports.read(store => standing(store, run.run_id)), "waits")); }
      return run;
    });
  };

  const carriesOn = async (runId: string, caller: ActionExecutionContext): Promise<WorkflowRun> => {
    const run = ports.read(store => store.run(runId));
    assertItself(ports, caller, run.workflow_id);
    if (!goesByItself(run)) throw new ActionError("actions.forbidden", "The person has taken this run up", { text_key: "common.error.forbidden" });
    watch();
    // They are at it now: only what comes to wait after this is news to them.
    const known = waitsInRun(ports, run);
    await carryOn(run, async () => { const stands = ports.read(store => standing(store, runId)); if ([...waitsInRun(ports, stands)].some(one => !known.has(one))) await tell(stands, "waits"); });
    return run;
  };

  return {
    dealt, view: registration.view, running: registration.running, starts: registration.starts, startsIn: registration.startsIn,
    turnedOff: registration.turnedOff, edited: registration.edited, keep: registration.keep, look: registration.look,
    review: registration.review, open: registration.open, close: registration.close, stopOwn,
    due: (delivery: Pick<PluginDueDelivery, "entry_key" | "due_at" | "change">) => handleDueDelivery(ctx, delivery),
    recheck: () => recheckUnattendedRuns(ctx),
    over: (workflowId: string) => handleOwedRun(ctx, workflowId),
    begin, carriesOn, resume, agreedNow: registration.agreedNow,
  };
}
export type Auto = ReturnType<typeof createAuto>;
