import { ActionError, RUN_MISSED_GRACE_MS, type ActionExecutionContext, type InferActionInput, type SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginDueChange, type PluginDueClient, type PluginDueDelivery, type PluginExecutionControl, type PluginNotificationClient, type PluginUnattendedClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { nextRecurrenceTimes, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { addsNothing, agreedKeys, agreementOf, beyond, usesOf, versionOf, type AbilityNow, type AutoNote, type AutoRecord } from "./auto.js";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { isDirectPerson, unattendedWorkId, type DirectPersonCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { objectSourcesOf } from "./catalog.js";
import { WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import type { ActionReach, Executor } from "./execute.js";
import { goesByItself, OPEN_RUN_STATES, type Workflow, type WorkflowRun } from "./run.js";
import type { StartedBy, WorkflowStart } from "./shape.js";
import type { WorkflowsStore, WorkflowsStores } from "./store.js";
import { flatSteps, type WorkflowStep } from "./steps.js";
import { abilityNow, assertRunnable, stepTitle } from "./uses.js";

/** What the platform gives a workflow that starts by itself. Without them (a test of something else) nothing does. */
export interface AutoPorts extends WorkflowsStores {
  readonly unattended?: PluginUnattendedClient;
  readonly due?: PluginDueClient;
  readonly notifications?: PluginNotificationClient;
}

/** A workflow as its page shows whether it starts by itself. None of it is there for one that has no start written down and never had. */
export interface AutoView {
  readonly on: boolean;
  /** Set while it was turned on and has since come to do more: what was added, and it does not start until the person has looked. Empty when what it was weighed by is only known again now. */
  readonly added?: readonly { readonly step_id?: string; readonly title: string }[];
  readonly next: string | null;
  readonly note?: AutoNote;
  /** The person took the permission back in Settings. */
  readonly taken?: true;
  /** What it watches changed again while the run is not over: it runs once more after it. */
  readonly owes?: true;
  /** A time that passed with this computer off, and no run since. */
  readonly missed?: string;
  /** When another computer of the person's last ran it by itself. */
  readonly elsewhere?: string;
  /** As it was when it was turned on, to go back to. */
  readonly was?: { readonly steps: readonly WorkflowStep[]; readonly start?: WorkflowStart };
}
/** What there is to say before it is turned on: things an earlier run left, and things that are there already and were never gone through. */
export interface AutoLook { readonly left: number; readonly old: number; /** A list that can only be read once an earlier step has run: its first run asks. */ readonly later: boolean; /** What the card is asked for, before `:<old>:<left>`, each `skip` or `do`. */ readonly request: string }

const KEY = "start:", WATCH = "watch:", OWED = "owed:";
const sameThing = (left: WorkflowStart["watch"], right: WorkflowStart["watch"]): boolean => !!left && !!right && left.owner === right.owner && left.kind === right.kind && left.id === right.id;
const RECHECK_MS = 2 * 60_000;
const id = { type: "string", minLength: 1, maxLength: 200 } as const, choice = { enum: ["skip", "do"] } as const;
export const autoSchemas = {
  look: object({ id }),
  review: TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA,
  open: object({ id, revision: { type: "integer", minimum: 1 }, title: { type: "string" }, version: id, uses: { type: "array", items: { type: "object" } }, old: choice, left: choice }),
  close: object({ id }),
  wake: object({ entry_key: { type: "string", minLength: 1 }, due_at: { type: "string", minLength: 1 }, change: object({ works: { type: "array", items: { type: "string" } }, led: { type: "array", items: { type: "string" } }, others: { type: "boolean" }, gone: { const: true } }, ["works", "led", "others"]) }, ["entry_key", "due_at"]),
  begin: object({ id, by: { type: "object" } }),
  carryOn: object({ id }),
} as const;

/** The two commands only a workflow itself runs, as the actions declare them. */
export interface OwnCommands { /** Turns it off, by the action's name. */ readonly close: string; readonly begin: Parameters<PluginUnattendedClient["run"]>[2]; readonly carryOn: Parameters<PluginUnattendedClient["run"]>[2] }

export interface AutoParts {
  readonly ports: AutoPorts;
  readonly commands: OwnCommands;
  readonly executor: Pick<Executor, "listNow" | "more">;
  /** The run as it really stands (one nothing carries on was cut off). */
  standing(store: WorkflowsStore, runId: string): WorkflowRun;
  /** Whether something of it is being done here just now. */
  isActive(runId: string): boolean;
  /** Runs `work`; a run it marks inside a write is not found cut off until it is through. */
  moves<T>(work: (mark: (runId: string) => void) => Promise<T>): Promise<T>;
  carryOn(run: WorkflowRun, rested?: () => Promise<void>): Promise<void>;
  /** Ends what a workflow had going by itself, once what the person pressed themselves in it is through. */
  ends(runId: string): Promise<void>;
  /** The two halves of stopping a run: what is written, and then letting go of what was carrying it on. */
  stopIn(store: WorkflowsStore, runId: string): { readonly working: readonly string[] };
  letGo(runId: string, working: readonly string[]): Promise<void>;
}

export function createAuto({ ports, commands, executor, standing, isActive, moves, carryOn, ends, stopIn, letGo }: AutoParts) {
  const now = () => new Date().toISOString();
  /** Whether it starts by itself now: the person's record here, nothing added since, and the platform's grant for that very version. */
  const isOn = (workflow: Workflow, record: AutoRecord | undefined): boolean =>
    !!record?.on && !!(workflow.start?.time || workflow.start?.watch) && addsNothing(record) && ports.unattended?.standing(workflow.workflow_id)?.version === record.version;
  const startsIn = (store: WorkflowsStore, workflowId: string): boolean => { const workflow = found(store, workflowId); return !!workflow && isOn(workflow, store.auto(workflowId)); };
  const nextOf = (workflow: Workflow): string | null => workflow.start?.time ? nextRecurrenceTimes(workflow.start.time, Date.now())[0]?.at ?? null : null;
  const found = (store: WorkflowsStore, workflowId: string): Workflow | undefined => { try { return store.get(workflowId); } catch { return undefined; } };

  /** What wakes it, in the platform's registry: the same once more changes nothing, and what it does not start for is taken out. */
  const registers = (workflowId: string, { time, watch }: WorkflowStart = {}): void => {
    if (time) ports.due?.repeat(KEY + workflowId, time); else ports.due?.cancel(KEY + workflowId);
    if (watch) ports.due?.watch(WATCH + workflowId, { subject: { plugin_uuid: watch.owner, kind: watch.kind, id: watch.id } }); else ports.due?.cancel(WATCH + workflowId);
  };

  /** Puts its next time in the platform's registry as it stands now, or takes it out, and gives back a grant that nothing stands for any more. */
  const keep = async (workflowId: string): Promise<void> => {
    const { workflow, record } = ports.read(store => ({ workflow: found(store, workflowId), record: store.auto(workflowId) }));
    const on = !!workflow && isOn(workflow, record);
    registers(workflowId, on ? workflow.start : undefined);
    if (!record?.on || !workflow) await ports.unattended?.withdraw(workflowId);
  };
  const note = (workflowId: string, said: AutoNote | undefined) => ports.write(store => {
    const record = store.auto(workflowId);
    if (!record) return;
    const { note: _note, ...rest } = record;
    store.setAuto(workflowId, { ...rest, ...(said ? { note: said } : {}) });
  });

  const missedOf = (workflowId: string, since: string): string | undefined => {
    let last: string | undefined;
    for (let cursor: string | null = null; ports.due;) {
      const page = ports.due.missed({ entry_key: KEY + workflowId, cursor });
      last = page.items.at(-1)?.due_at ?? last;
      if (!page.next_cursor) break;
      cursor = page.next_cursor;
    }
    return last && last > since ? last : undefined;
  };

  /** What it does more now than was agreed to, each with how that is said of its step. */
  const addedTo = (record: AutoRecord, workflow: Workflow, ability: AbilityNow) => {
    const now = agreementOf(workflow.steps, workflow.start, ability), left = beyond({ agreed: record.agreed, now: now.map(one => one.line) }), whatOf = (line: string) => JSON.stringify((JSON.parse(line) as unknown[]).slice(1)), times = (lines: readonly string[], what: string) => lines.filter(line => whatOf(line) === what).length;
    // Of steps that are the same, the last is the one that was added.
    return [...now].reverse().filter(({ line }) => { const at = left.indexOf(line); if (at >= 0) left.splice(at, 1); return at >= 0; }).reverse().map(({ line, step_id }) => ({ step_id, how: (step: string): string => {
      const [, , what, how, answer] = JSON.parse(line) as [unknown, string, string, string, string];
      if (what === "start") return how === "watch" ? uiText.text("workflows.auto.start-watch", { title: workflow.start!.watch!.title }) : uiText.text("workflows.auto.start-time");
      if (what === "goes-on") return uiText.text("workflows.auto.goes-on", { step, answer: answer === "yes" ? uiText.text("workflows.path.yes") : answer === "no" ? uiText.text("workflows.path.no") : answer });
      // As often as before, so it is not one more: what held it back is gone.
      return times(now.map(one => one.line), whatOf(line)) <= times(record.agreed, whatOf(line)) ? uiText.text("workflows.auto.freer", { step }) : step;
    } }));
  };

  const view = (workflow: Workflow, ability: AbilityNow): AutoView | null => ports.read(store => {
    const record = store.auto(workflow.workflow_id), on = isOn(workflow, record);
    if (!workflow.start && !record) return null;
    const stopped = !!record?.on && !addsNothing(record), added = stopped ? addedTo(record, workflow, ability) : [];
    const steps = new Map(flatSteps(workflow.steps).map(step => [step.step_id, step])), last = store.runsPage(workflow.workflow_id, { page_size: 1 }).items[0]?.created_at ?? "";
    const missed = on ? missedOf(workflow.workflow_id, last) : undefined, elsewhere = store.ranElsewhere(workflow.workflow_id);
    return { on, next: on ? nextOf(workflow) : null,
      ...(stopped ? { added: added.map(({ step_id, how }) => ({ ...(step_id ? { step_id } : {}), title: how(step_id ? stepTitle(steps.get(step_id)!) : "") })) } : {}),
      ...(record?.on && !stopped && !on && !ports.unattended?.standing(workflow.workflow_id) ? { taken: true as const } : {}),
      ...(record?.note ? { note: record.note } : {}), ...(on && record?.owes ? { owes: true as const } : {}), ...(missed ? { missed } : {}), ...(elsewhere ? { elsewhere } : {}), ...(record && !on ? { was: record.was } : {}) };
  });

  /** After an edit: the person's own is weighed, and what it was to go back to moves on with it while it stays on; anyone else's turns it off (decision 119). */
  const edited = (store: WorkflowsStore, workflowId: string, caller: DirectPersonCaller, keys: readonly string[], before: WorkflowStart | undefined): void => {
    const record = store.auto(workflowId);
    if (!record) return;
    const { owes, note: said, ...bare } = record, rest = { ...bare, ...(said ? { note: said } : {}) };
    if (isDirectPerson(caller)) {
      // With nothing left to start it, it is off, and a start written down later turns nothing on (decision 119).
      const { steps, start } = store.get(workflowId), asked = JSON.stringify(start) !== JSON.stringify(before), on = record.on && !!(start?.time || start?.watch);
      // What it was stopped for lay in how it started: with that changed, it is no longer so.
      const next = { ...bare, ...(said && !(asked && (said.kind === "gone" || said.kind === "loop")) ? { note: said } : {}), on, now: keys }, stays = on && addsNothing(next);
      store.setAuto(workflowId, { ...next, ...(stays ? { was: { steps, ...(start ? { start } : {}) } } : {}), ...(stays && owes && sameThing(start?.watch, before?.watch) ? { owes } : {}) });
      return;
    }
    store.setAuto(workflowId, { ...rest, now: keys, ...(record.on ? { on: false, note: { kind: "changed", by: caller.principal?.kind === "assistant" ? "assistant" : "tool", at: now() } } : {}) });
  };

  const agreedNow = async (reach: ActionReach, workflow: Workflow) => {
    const reads = workflow.steps.some(step => flatSteps([step]).some(one => one.type === "ai" && one.role)) ? (await reach.discover()).find(view => view.capability_id === characterRoleActions.content.capability_id) : undefined;
    const ability = await abilityNow(reach, workflow.steps), keys = agreedKeys(workflow.steps, workflow.start, ability), version = versionOf(keys);
    const uses = usesOf(workflow.steps, ability, { writes: instructions => instructions || uiText.text("workflows.step.ai"), reads: () => uiText.text("workflows.step.review"), ...(reads ? { role: { capability_id: reads.capability_id, provider_id: reads.provider.provider_id } } : {}) });
    return { ability, keys, version, uses };
  };
  /** The lists it goes through one by one, as they are now, each with what is known of its things. */
  const lists = async (control: PluginExecutionControl, reach: ActionReach, workflow: Workflow) => Promise.all(workflow.steps.flatMap(step => step.type === "each" && !step.all ? [executor.listNow(control, reach, workflow, step)] : []));

  const review = async (requestId: string, reach: ActionReach): Promise<TrustedReviewOffer> => {
    const [what, workflowId = "", revision, old, left] = requestId.split(":"), workflow = ports.read(store => store.get(workflowId));
    if (what !== "open" || String(workflow.revision) !== revision || !["skip", "do"].includes(old ?? "") || !["skip", "do"].includes(left ?? "")) throw workflowsErrors.conflict("The workflow changed", { key: "workflows.auto.error.changed" });
    const { time, watch } = workflow.start ?? {};
    if (!time && !watch) throw workflowsErrors.not_ready("Nothing says when it starts", { key: "workflows.auto.error.no-start" });
    // Anyone may have written it down; one whose owner does not say which object changed would never start.
    if (watch && !objectSourcesOf(await reach.discover()).some(source => source.owner === watch.owner && source.kinds.some(one => one.kind === watch.kind && one.tells)))
      throw workflowsErrors.not_ready("This object cannot be watched", { key: "workflows.auto.error.cannot-watch", args: { thing: watch.title || uiText.text("workflows.page.untitled") } });
    await assertRunnable(reach, workflow);
    const { version, uses } = await agreedNow(reach, workflow), round = `${revision}:${version}:${ports.read(store => store.auto(workflowId)?.round ?? 0)}`, title = workflow.title || uiText.text("workflows.flow.untitled");
    return {
      request: { summary: title, requirements: [], approver: { kind: "person" as const }, expires_at: null, choices: [{ id: "open", label: { key: "workflows.actions.auto-open.title" }, availability: { available: true as const }, accepts: [], returns: [] }] },
      target: { subject: { kind: "workflow", id: workflowId }, version: round }, round_id: round,
      commands: { open: { id: workflowId, revision: workflow.revision, title, version, uses, old, left } },
    };
  };

  const open = async (input: InferActionInput<typeof autoSchemas.open>, control: PluginExecutionControl, reach: ActionReach): Promise<{ on: true }> => {
    const workflow = ports.read(store => store.get(input.id)), { keys, version } = await agreedNow(reach, workflow);
    if (workflow.revision !== input.revision || version !== input.version) throw workflowsErrors.conflict("The workflow changed", { key: "workflows.auto.error.changed" });
    // What is there now is told from what comes later by having been there when the person turned it on.
    const read = await lists(control, reach, workflow);
    // One write: the person's press is good for one, and all of it stands or none.
    const left = await ports.write(store => {
      if (store.get(input.id).revision !== input.revision) throw workflowsErrors.conflict("The workflow changed", { key: "workflows.auto.error.changed" });
      for (const list of read) if (list) {
        const known = store.known(input.id, list.known_as), old = list.ids.filter(item => !known.has(item)), left = list.ids.filter(item => known.get(item) === false);
        if (input.old === "skip") store.know(input.id, list.known_as, old, true);
        if (input.left === "skip") store.know(input.id, list.known_as, left, true);
        store.setRange(input.id, list.known_as, list.range);
      }
      store.setAuto(input.id, { on: true, round: (store.auto(input.id)?.round ?? 0) + 1, version, agreed: keys, now: keys, was: { steps: workflow.steps, ...(workflow.start ? { start: workflow.start } : {}) } });
      // What an earlier turn left open is over: it does not come back to life with this one (C-09).
      return store.openRuns(input.id).filter(goesByItself).map(run => ({ run_id: run.run_id, ...stopIn(store, run.run_id) }));
    });
    for (const { run_id, working } of left) await letGo(run_id, working);
    // What was said to wait in one of those waits for nobody any more.
    if (left.length) await dealt(input.id);
    registers(input.id, workflow.start);
    // The platform writes its grant after this; should anything have looked in between, the times are put right again.
    watch();
    return { on: true };
  };

  /** Off, and what it was doing by itself stops with it; a run the person started goes on. */
  const close = async (workflowId: string): Promise<void> => {
    await ports.write(store => { const record = store.auto(workflowId); if (record) { const { note: _note, owes: _owes, ...rest } = record; store.setAuto(workflowId, { ...rest, on: false }); } });
    await keep(workflowId);
    await stopOwn(workflowId);
  };
  const stopOwn = async (workflowId: string): Promise<void> => { for (const run of ports.read(store => store.openRuns(workflowId))) if (goesByItself(run)) await ends(run.run_id); };

  // ── A time came ──

  const due = async ({ entry_key, due_at, change }: Pick<PluginDueDelivery, "entry_key" | "due_at" | "change">): Promise<void> => {
    if (entry_key === OVERVIEW_REFRESH_ENTRY_KEY) { await recheck(); return; }
    if (entry_key.startsWith(WATCH)) { await changed(entry_key.slice(WATCH.length), due_at, change ?? { works: [], led: [], others: true }); return; }
    if (entry_key.startsWith(OWED)) { await over(entry_key.slice(OWED.length)); return; }
    if (!entry_key.startsWith(KEY)) return;
    const workflowId = entry_key.slice(KEY.length), { workflow, record, busy } = ports.read(store => ({ workflow: found(store, workflowId), record: store.auto(workflowId), busy: store.openRuns(workflowId).length > 0 }));
    // Turned off, taken back or changed since: the time is let go, and so is the entry.
    if (!workflow || !isOn(workflow, record)) { await keep(workflowId); await stopOwn(workflowId); return; }
    if (busy) await note(workflowId, { kind: "busy", at: due_at });
    else await ports.unattended!.run(workflowId, record!.version, commands.begin, { id: workflowId, by: { kind: "time", at: due_at } });
  };

  /** The workflows whose runs led to this one, itself included. */
  const chainOf = (store: WorkflowsStore, runIds: readonly string[], seen = new Set<string>()): Map<string, WorkflowRun> => {
    const chain = new Map<string, WorkflowRun>();
    for (const runId of runIds) if (!seen.has(runId)) {
      seen.add(runId);
      let run: WorkflowRun;
      try { run = store.run(runId); } catch { continue; }
      chain.set(run.workflow_id, run);
      if (run.by?.kind === "change") for (const [id, before] of chainOf(store, run.by.from ?? [], seen)) if (!chain.has(id)) chain.set(id, before);
    }
    return chain;
  };
  /**
   * What it watches changed. What it changed itself is no reason to start again; what another workflow or another plugin changed is, unless this one
   * had set that off: then the two would go on for ever, and it stops here. Whoever else changed it meanwhile makes it an ordinary change.
   */
  const changed = async (workflowId: string, at: string, { works, led, others, gone }: PluginDueChange): Promise<void> => {
    const { workflow, record, busy, from, back } = ports.read(store => {
      const other = works.filter(runId => { try { return store.run(runId).workflow_id !== workflowId; } catch { return false; } }), chain = others ? new Map<string, WorkflowRun>() : chainOf(store, other);
      // Only another plugin stands between: it is not told which.
      const round = !others && chainOf(store, led).has(workflowId);
      return { workflow: found(store, workflowId), record: store.auto(workflowId), busy: store.openRuns(workflowId).length > 0, from: [...new Set([...other, ...led])], back: chain.has(workflowId) ? (({ workflow_id, title }) => ({ workflow_id, title }))([...chain.values()][0]!) : round ? {} : undefined };
    });
    if (!workflow || !isOn(workflow, record)) { await keep(workflowId); await stopOwn(workflowId); return; }
    if (gone) { await off(workflowId, { kind: "gone", at: now() }); return; }
    if (!others && !from.length) return;
    if (back) { await off(workflowId, { kind: "loop", at: now(), ...back }); return; }
    if (busy) {
      // One more run is owed for all of it: for whoever else changed it, or for every run that did.
      await ports.write(store => {
        const record = store.auto(workflowId), owed = record?.owes;
        if (record) store.setAuto(workflowId, { ...record, owes: { at, ...(others || owed && !owed.from ? {} : { from: [...new Set([...owed?.from ?? [], ...from])] }) } });
      });
      return;
    }
    await ports.unattended!.run(workflowId, record!.version, commands.begin, { id: workflowId, by: { kind: "change", at, ...(others ? {} : { from }) } });
  };
  /** Turned off by what happened, not by the person: it says why, and what it was doing by itself stops. */
  const off = async (workflowId: string, why: AutoNote): Promise<void> => {
    await ports.write(store => { const record = store.auto(workflowId); if (record) { const { owes: _owes, ...rest } = record; store.setAuto(workflowId, { ...rest, on: false, note: why }); } });
    await keep(workflowId);
    await stopOwn(workflowId);
    const title = ports.read(store => found(store, workflowId)?.title) || uiText.text("workflows.flow.untitled");
    await ports.notifications?.send({ channel_id: "off", key: `${workflowId}:off:${why.at}`, title: { key: "workflows.auto.notice.off", args: textArgs({ title }) },
      body: why.kind !== "loop" ? { key: "workflows.auto.notice.off-gone" } : why.workflow_id ? { key: "workflows.start.loop", args: textArgs({ title: why.title || uiText.text("workflows.flow.untitled") }) } : { key: "workflows.auto.notice.off-loop" }, open: { surface: WORKFLOWS_PLUGIN_ID, id: workflowId, title } });
  };
  /** Whether it was starting by itself and no longer does for a reason that is not the person's own switch: the list and its page say so. */
  const turnedOff = (workflowId: string): boolean => ports.read(store => { const record = store.auto(workflowId); return !!record && !startsIn(store, workflowId) && (record.on || !!record.note && record.note.kind !== "busy" && record.note.kind !== "cut"); });
  /** Whether the person was told that it turned itself off (`off`), and has not dealt with that. */
  const saidOff = (workflowId: string): boolean => ports.read(store => ["gone", "loop"].includes(store.auto(workflowId)?.note?.kind ?? ""));
  /** A run came to its end, whoever started it: a change that came meanwhile is taken up now. */
  const over = async (workflowId: string): Promise<void> => {
    const { workflow, record, busy } = ports.read(store => ({ workflow: found(store, workflowId), record: store.auto(workflowId), busy: store.openRuns(workflowId).length > 0 }));
    if (!record?.owes || busy || !workflow?.start?.watch || !isOn(workflow, record)) return;
    // While the person holds everything back it waits as anything else that starts by itself does, and is asked for again when that is over.
    const entry = ports.due?.register({ entry_key: OWED + workflowId, due_at: now(), work: true });
    if (entry?.held_until) return;
    ports.due?.cancel(OWED + workflowId);
    await ports.unattended!.run(workflowId, record.version, commands.begin, { id: workflowId, by: { kind: "owed" } });
  };

  /** Runs that were going on by themselves when this computer stopped: nobody else would hear of them. */
  const recheck = async (): Promise<void> => {
    let going = false;
    // Its times are taken out of the registry while the plugin is off, and another computer's change came with nobody here to act on it.
    for (const workflowId of ports.read(store => store.autos())) {
      await keep(workflowId);
      // Another computer's change may have stopped a run that was said to wait.
      if (!starts(workflowId)) { await stopOwn(workflowId); if (!saidOff(workflowId)) await dealt(workflowId); }
    }
    for (const run of ports.read(store => store.openRuns())) {
      if (!goesByItself(run)) continue;
      if (isActive(run.run_id)) { going = true; continue; }
      const stands = ports.read(store => standing(store, run.run_id));
      if (stands.state === run.state) {
        // The last thing it waited for was dealt with just as this computer stopped: nothing is left to look at, and it goes on.
        if (executor.more(run.run_id)) { going = true; await resume(run).catch(() => undefined); }
        continue;
      }
      await note(run.workflow_id, { kind: "cut", at: now() });
      await tell(stands, "cut");
    }
    for (const workflowId of ports.read(store => store.autos())) await over(workflowId).catch(() => undefined);
    if (going) watch();
  };
  /** The platform's reserved entry also comes after a long time off. */
  const watch = () => { ports.due?.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: new Date(Date.now() + Math.min(RECHECK_MS, RUN_MISSED_GRACE_MS)).toISOString() }); };

  /** The steps, and the things of a list, that stand still in a run until the person does something about them. */
  const waitsIn = (run: WorkflowRun): ReadonlySet<string> => ports.read(store => new Set(run.definition.flatMap(step => {
    const stands = run.steps.find(one => one.step_id === step.step_id);
    return [...(step.type === "each" ? store.standings(run.run_id, step.step_id).filter(item => ["waiting", "held", "checking"].includes(item.state)).map(item => `${step.step_id}\n${item.id}`) : []),
      ...flatSteps([step]).filter(one => step.type !== "each" && one.type !== "each").flatMap(one => ["waiting", "held", "failed", "checking"].includes(run.steps.find(at => at.step_id === one.step_id)?.state ?? "") ? [one.step_id] : []),
      ...(step.type === "each" && (stands?.asks !== undefined || stands?.state === "failed" || stands?.state === "held") ? [step.step_id] : [])];
  })));

  /** One notice each time a run that nobody is watching comes to stand still, with how much of it waits for the person. */
  const tell = async (run: WorkflowRun, why: "waits" | "cut"): Promise<void> => {
    if (!ports.notifications || why === "waits" && !OPEN_RUN_STATES.includes(run.state)) return;
    const name = run.title || uiText.text("workflows.flow.untitled"), args = textArgs({ title: name });
    // It counts until it is dealt with, and once however often the run came to stand still: what was said before goes as this is said.
    const before = why === "waits" && ports.notifications.settle({ id: run.workflow_id, key_prefix: `${run.run_id}:waits:` }).catch(() => undefined);
    await ports.notifications.send({ channel_id: why, ...(why === "waits" ? { waits: true } : {}), key: `${run.run_id}:${why}:${run.updated_at}`, title: { key: why === "cut" ? "workflows.auto.notice.cut" : "workflows.auto.notice.waits", args },
      body: { key: "workflows.auto.notice.count", args: textArgs({ count: waitsIn(run).size || 1 }) }, open: { surface: WORKFLOWS_PLUGIN_ID, id: run.workflow_id, title: name } });
    await before;
  };

  /** The person dealt with something of a workflow: what was said about it is over, unless a run of its own still waits for them. */
  const dealt = async (workflowId: string): Promise<void> => {
    if (ports.read(store => store.openRuns(workflowId)).some(run => goesByItself(run) && waitsIn(run).size > 0)) return;
    // What was done about it stands, also when taking down what was said does not work.
    await ports.notifications?.settle({ id: workflowId }).catch(() => undefined);
  };

  /** Only the work itself, as the platform's grant names it, may begin a run or carry one on as that work. */
  const assertItself = (caller: ActionExecutionContext, workflowId: string): AutoRecord => {
    const record = ports.read(store => store.auto(workflowId)), principal = caller.principal;
    if (principal?.kind !== "workflow" || principal.workflow_id !== unattendedWorkId(WORKFLOWS_PLUGIN_ID, workflowId) || caller.delegated_by !== undefined || !record?.on) throw new ActionError("actions.forbidden", "Only the workflow itself starts this way", { text_key: "common.error.forbidden" });
    return record;
  };
  const begin = async (input: { readonly id: string; readonly by: object }, caller: ActionExecutionContext): Promise<WorkflowRun> => {
    assertItself(caller, input.id);
    const asked = input.by as StartedBy | { readonly kind: "owed" };
    return moves(async mark => {
      const { run, isNew } = await ports.write(store => {
        // What is owed is what the record says, and it is over with this very write: when it came says nothing about whether it was taken up.
        const owed = store.auto(input.id)?.owes;
        if (asked.kind === "owed" && !owed) throw workflowsErrors.conflict("Nothing is owed any more", { key: "workflows.auto.error.changed" });
        const by: StartedBy = asked.kind === "owed" ? { kind: "change", ...owed! } : asked, before = asked.kind === "owed" ? undefined : store.startedFor(input.id, asked);
        if (before) return { run: before, isNew: false };
        // The person may have changed it since the time came.
        if (!startsIn(store, input.id)) throw workflowsErrors.conflict("It is not turned on as it stands", { key: "workflows.auto.error.changed" });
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
  const carriesOn = async (runId: string, caller: ActionExecutionContext): Promise<WorkflowRun> => {
    const run = ports.read(store => store.run(runId));
    assertItself(caller, run.workflow_id);
    if (!goesByItself(run)) throw new ActionError("actions.forbidden", "The person has taken this run up", { text_key: "common.error.forbidden" });
    watch();
    // They are at it now: only what comes to wait after this is news to them.
    const known = waitsIn(run);
    await carryOn(run, async () => { const stands = ports.read(store => standing(store, runId)); if ([...waitsIn(stands)].some(one => !known.has(one))) await tell(stands, "waits"); });
    return run;
  };

  const look = async (workflowId: string, control: PluginExecutionControl, reach: ActionReach): Promise<AutoLook> => {
    const workflow = ports.read(store => store.get(workflowId)), read = await lists(control, reach, workflow);
    const counts = ports.read(store => read.map(list => { if (!list) return { left: 0, old: 0 }; const known = store.known(workflowId, list.known_as); return { left: list.ids.filter(item => known.get(item) === false).length, old: list.ids.filter(item => !known.has(item)).length }; }));
    return { left: counts.reduce((sum, one) => sum + one.left, 0), old: counts.reduce((sum, one) => sum + one.old, 0), later: read.includes(null), request: ["open", workflowId, workflow.revision].join(":") };
  };

  /** What starts by itself here, or no longer does for a reason the person has not dealt with, for the one table of the project (`automatic.read`). */
  const running = (): SelfRunning[] => ports.read(store => store.autos()).flatMap(workflowId => {
    const { workflow, last, open } = ports.read(store => ({ workflow: found(store, workflowId), last: store.runsPage(workflowId, { page_size: 20 }).items.find(goesByItself), open: store.openRuns(workflowId).filter(goesByItself) }));
    if (!workflow?.start) return [];
    const { time, watch } = workflow.start, on = starts(workflowId), waits = open.some(run => waitsIn(run).size > 0) || turnedOff(workflowId);
    if (!time && !watch || !on && !waits) return [];
    const title = workflow.title || uiText.text("workflows.flow.untitled");
    return [{ id: workflowId, title, when: time ? { rule: time } : { watches: watch!.title || uiText.text("workflows.page.untitled") }, next_at: on ? nextOf(workflow) : null, state: waits ? "waiting" as const : "on" as const,
      ...(last && last.state !== "stopped" ? { last: { at: last.created_at, state: !OPEN_RUN_STATES.includes(last.state) ? "done" as const : waits ? "waiting" as const : "running" as const } } : {}),
      open: { kind: "item" as const, surface: WORKFLOWS_PLUGIN_ID, id: workflowId, title, label: uiText.text("workflows.directory.name") },
      ...(on ? { stop: { action: { capability_id: commands.close }, input: { id: workflowId } } } : {}) }];
  });

  /** Whether it starts by itself as it stands: what it began by itself may go on. */
  const starts = (workflowId: string): boolean => ports.read(store => startsIn(store, workflowId));

  return { dealt, view, running, starts, startsIn, turnedOff, edited, keep, look, review, open, close, stopOwn, due, recheck, over, begin, carriesOn, resume, agreedNow };
}
export type Auto = ReturnType<typeof createAuto>;
