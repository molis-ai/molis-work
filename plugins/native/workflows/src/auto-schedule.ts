import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import type { InferActionInput, SelfRunning } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson, type DirectPersonCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDueClient, PluginExecutionControl, PluginNotificationClient, PluginUnattendedClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { nextRecurrenceTimes, objectSchema as object, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiIntlLocale, activeUiLocale, format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { addsNothing, agreedKeys, agreementOf, beyond, usesOf, versionOf, type AbilityNow, type AutoNote, type AutoRecord } from "./auto.js";
import { objectSourcesOf } from "./catalog.js";
import { asCodedError, WORKFLOWS_PLUGIN_ID, workflowsErrors } from "./errors.js";
import type { ActionReach, Executor } from "./execute.js";
import { goesByItself, OPEN_RUN_STATES, type Workflow, type WorkflowRun } from "./run.js";
import type { WorkflowStart } from "./shape.js";
import { flatSteps, type WorkflowStep } from "./steps.js";
import type { WorkflowsStore, WorkflowsStores } from "./store.js";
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
export interface AutoLook {
  readonly left: number;
  readonly old: number;
  /** A list that can only be read once an earlier step has run: its first run asks. */
  readonly later: boolean;
  /** What the card is asked for, before `:<old>:<left>`, each `skip` or `do`. */
  readonly request: string;
}

export const KEY = "start:";
export const WATCH = "watch:";
export const OWED = "owed:";
export const RECHECK_MS = 2 * 60_000;

const sameThing = (left: WorkflowStart["watch"], right: WorkflowStart["watch"]): boolean => !!left && !!right && left.owner === right.owner && left.kind === right.kind && left.id === right.id;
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

export interface AutoRegistrationDeps {
  readonly parts: AutoParts;
  stopOwn(workflowId: string): Promise<void>;
  dealt(workflowId: string): Promise<void>;
  watch(): void;
}

export const nowIso = () => new Date().toISOString();
function existing<T>(read: () => T): T | undefined {
  try { return read(); }
  catch (error) {
    if (asCodedError(error)?.code === "workflows.not_found") return undefined;
    throw error;
  }
}
export const foundWorkflow = (store: WorkflowsStore, workflowId: string) => existing(() => store.get(workflowId));
export const foundRun = (store: WorkflowsStore, runId: string) => existing(() => store.run(runId));
export const nextRunAt = (workflow: Workflow): string | null => workflow.start?.time ? nextRecurrenceTimes(workflow.start.time, Date.now())[0]?.at ?? null : null;

/** Whether it starts by itself now: the person's record here, nothing added since, and the platform's grant for that very version. */
export const isAutoOn = (ports: AutoPorts, workflow: Workflow, record: AutoRecord | undefined): boolean =>
  !!record?.on && !!(workflow.start?.time || workflow.start?.watch) && addsNothing(record) && ports.unattended?.standing(workflow.workflow_id)?.version === record.version;

export const startsAutoIn = (ports: AutoPorts, store: WorkflowsStore, workflowId: string): boolean => {
  const workflow = foundWorkflow(store, workflowId);
  return !!workflow && isAutoOn(ports, workflow, store.auto(workflowId));
};

/** The steps, and the things of a list, that stand still in a run until the person does something about them. */
export const waitsInRun = (ports: AutoPorts, run: WorkflowRun): ReadonlySet<string> => ports.read(store => new Set(run.definition.flatMap(step => {
  const stands = run.steps.find(one => one.step_id === step.step_id);
  return [...(step.type === "each" ? store.standings(run.run_id, step.step_id).filter(item => ["waiting", "held", "checking"].includes(item.state)).map(item => `${step.step_id}\n${item.id}`) : []),
    ...flatSteps([step]).filter(one => step.type !== "each" && one.type !== "each").flatMap(one => ["waiting", "held", "failed", "checking"].includes(run.steps.find(at => at.step_id === one.step_id)?.state ?? "") ? [one.step_id] : []),
    ...(step.type === "each" && (stands?.asks !== undefined || stands?.state === "failed" || stands?.state === "held") ? [step.step_id] : [])];
})));

/** The workflows whose runs led to this one, itself included. */
export const chainOfRuns = (store: WorkflowsStore, runIds: readonly string[], seen = new Set<string>()): Map<string, WorkflowRun> => {
  const chain = new Map<string, WorkflowRun>();
  for (const runId of runIds) if (!seen.has(runId)) {
    seen.add(runId);
    const run = foundRun(store, runId);
    if (!run) continue;
    chain.set(run.workflow_id, run);
    if (run.by?.kind === "change") for (const [id, before] of chainOfRuns(store, run.by.from ?? [], seen)) if (!chain.has(id)) chain.set(id, before);
  }
  return chain;
};

function missedSince(ports: AutoPorts, workflowId: string, since: string): string | undefined {
  let last: string | undefined;
  for (let cursor: string | null = null; ports.due;) {
    const page = ports.due.missed({ entry_key: KEY + workflowId, cursor });
    last = page.items.at(-1)?.due_at ?? last;
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return last && last > since ? last : undefined;
}

/** What it does more now than was agreed to, each with how that is said of its step. */
function addedToAgreement(record: AutoRecord, workflow: Workflow, ability: AbilityNow) {
  const now = agreementOf(workflow.steps, workflow.start, ability), left = beyond({ agreed: record.agreed, now: now.map(one => one.line) }), whatOf = (line: string) => JSON.stringify((JSON.parse(line) as unknown[]).slice(1)), times = (lines: readonly string[], what: string) => lines.filter(line => whatOf(line) === what).length;
  // Of steps that are the same, the last is the one that was added.
  return [...now].reverse().filter(({ line }) => { const at = left.indexOf(line); if (at >= 0) left.splice(at, 1); return at >= 0; }).reverse().map(({ line, step_id }) => ({ step_id, how: (step: string): string => {
    const [, , what, how, answer] = JSON.parse(line) as [unknown, string, string, string, string];
    if (what === "start") return how === "watch" ? uiText.text("workflows.auto.start-watch", { title: workflow.start!.watch!.title }) : uiText.text("workflows.auto.start-time");
    if (what === "goes-on") return uiText.text("workflows.auto.goes-on", { step, answer: answer === "yes" ? uiText.text("workflows.path.yes") : answer === "no" ? uiText.text("workflows.path.no") : answer });
    // As often as before, so it is not one more: what held it back is gone.
    return times(now.map(one => one.line), whatOf(line)) <= times(record.agreed, whatOf(line)) ? uiText.text("workflows.auto.freer", { step }) : step;
  } }));
}

async function agreedNowFor(reach: ActionReach, workflow: Workflow) {
  const reads = workflow.steps.some(step => flatSteps([step]).some(one => one.type === "ai" && one.role)) ? (await reach.discover()).find(view => view.capability_id === characterRoleActions.content.capability_id) : undefined;
  const ability = await abilityNow(reach, workflow.steps), keys = agreedKeys(workflow.steps, workflow.start, ability), version = versionOf(keys);
  const uses = usesOf(workflow.steps, ability, { writes: instructions => instructions || uiText.text("workflows.step.ai"), reads: () => uiText.text("workflows.step.review"), list: items => activeUiLocale() ? format.list.text(items) : new Intl.ListFormat(activeUiIntlLocale()).format(items), ...(reads ? { role: actionReferenceOf(reads) } : {}) });
  return { ability, keys, version, uses };
}

/** What wakes it, in the platform's registry: the same once more changes nothing, and what it does not start for is taken out. */
function registerTriggers(ports: AutoPorts, workflowId: string, { time, watch }: WorkflowStart = {}): void {
  if (time) ports.due?.repeat(KEY + workflowId, time); else ports.due?.cancel(KEY + workflowId);
  if (watch) ports.due?.watch(WATCH + workflowId, { subject: { plugin_uuid: watch.owner, kind: watch.kind, id: watch.id } }); else ports.due?.cancel(WATCH + workflowId);
}

/** Schedule/trigger registration, grant review, opening/closing, edit weighing, and automatic-work views. */
export function createAutoRegistration({ parts, stopOwn, dealt, watch }: AutoRegistrationDeps) {
  const { ports, commands, executor, stopIn, letGo } = parts;
  const startsIn = (store: WorkflowsStore, workflowId: string): boolean => startsAutoIn(ports, store, workflowId);
  const starts = (workflowId: string): boolean => ports.read(store => startsIn(store, workflowId));
  const lists = async (control: PluginExecutionControl, reach: ActionReach, workflow: Workflow) =>
    Promise.all(workflow.steps.flatMap(step => step.type === "each" && !step.all ? [executor.listNow(control, reach, workflow, step)] : []));

  /** Puts its next time in the platform's registry as it stands now, or takes it out, and gives back a grant that nothing stands for any more. */
  const keep = async (workflowId: string): Promise<void> => {
    const { workflow, record } = ports.read(store => ({ workflow: foundWorkflow(store, workflowId), record: store.auto(workflowId) }));
    const on = !!workflow && isAutoOn(ports, workflow, record);
    registerTriggers(ports, workflowId, on ? workflow.start : undefined);
    if (!record?.on || !workflow) await ports.unattended?.withdraw(workflowId);
  };

  const note = (workflowId: string, said: AutoNote | undefined) => ports.write(store => {
    const record = store.auto(workflowId);
    if (!record) return;
    const { note: _note, ...rest } = record;
    store.setAuto(workflowId, { ...rest, ...(said ? { note: said } : {}) });
  });

  const view = (workflow: Workflow, ability: AbilityNow): AutoView | null => ports.read(store => {
    const record = store.auto(workflow.workflow_id), on = isAutoOn(ports, workflow, record);
    if (!workflow.start && !record) return null;
    const stopped = !!record?.on && !addsNothing(record), added = stopped ? addedToAgreement(record, workflow, ability) : [];
    const steps = new Map(flatSteps(workflow.steps).map(step => [step.step_id, step])), last = store.lastAutomaticRun(workflow.workflow_id)?.created_at ?? "";
    const missed = on ? missedSince(ports, workflow.workflow_id, last) : undefined, elsewhere = store.ranElsewhere(workflow.workflow_id);
    return { on, next: on ? nextRunAt(workflow) : null,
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
    store.setAuto(workflowId, { ...rest, now: keys, ...(record.on ? { on: false, note: { kind: "changed", by: caller.principal?.kind === "assistant" ? "assistant" : "tool", at: nowIso() } } : {}) });
  };

  const review = async (requestId: string, reach: ActionReach): Promise<TrustedReviewOffer> => {
    const [what, workflowId = "", revision, old, left] = requestId.split(":"), workflow = ports.read(store => store.get(workflowId));
    if (what !== "open" || String(workflow.revision) !== revision || !["skip", "do"].includes(old ?? "") || !["skip", "do"].includes(left ?? "")) throw workflowsErrors.conflict("The workflow changed", { key: "workflows.auto.error.changed" });
    const { time, watch } = workflow.start ?? {};
    if (!time && !watch) throw workflowsErrors.not_ready("Nothing says when it starts", { key: "workflows.auto.error.no-start" });
    // Anyone may have written it down; one whose owner does not say which object changed would never start.
    if (watch && !objectSourcesOf(await reach.discover()).some(source => source.owner === watch.owner && source.kinds.some(one => one.kind === watch.kind && one.tells)))
      throw workflowsErrors.not_ready("This object cannot be watched", { key: "workflows.auto.error.cannot-watch", args: { thing: watch.title || uiText.text("workflows.page.untitled") } });
    await assertRunnable(reach, workflow);
    const { version, uses } = await agreedNowFor(reach, workflow), round = `${revision}:${version}:${ports.read(store => store.auto(workflowId)?.round ?? 0)}`, title = workflow.title || uiText.text("workflows.flow.untitled");
    return {
      request: { summary: title, requirements: [], approver: { kind: "person" as const }, expires_at: null, choices: [{ id: "open", label: { key: "workflows.actions.auto-open.title" }, availability: { available: true as const }, accepts: [], returns: [] }] },
      target: { subject: { kind: "workflow", id: workflowId }, version: round }, round_id: round,
      commands: { open: { id: workflowId, revision: workflow.revision, title, version, uses, old, left } },
    };
  };

  const open = async (input: InferActionInput<typeof autoSchemas.open>, control: PluginExecutionControl, reach: ActionReach): Promise<{ on: true }> => {
    const workflow = ports.read(store => store.get(input.id)), { keys, version } = await agreedNowFor(reach, workflow);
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
    registerTriggers(ports, input.id, workflow.start);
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

  /** Whether it was starting by itself and no longer does for a reason that is not the person's own switch: the list and its page say so. */
  const turnedOff = (workflowId: string): boolean => ports.read(store => { const record = store.auto(workflowId); return !!record && !startsIn(store, workflowId) && (record.on || !!record.note && record.note.kind !== "busy" && record.note.kind !== "cut"); });
  /** Whether the person was told that it turned itself off (`off`), and has not dealt with that. */
  const saidOff = (workflowId: string): boolean => ports.read(store => ["gone", "loop"].includes(store.auto(workflowId)?.note?.kind ?? ""));

  const look = async (workflowId: string, control: PluginExecutionControl, reach: ActionReach): Promise<AutoLook> => {
    const workflow = ports.read(store => store.get(workflowId)), read = await lists(control, reach, workflow);
    const counts = ports.read(store => read.map(list => { if (!list) return { left: 0, old: 0 }; const known = store.known(workflowId, list.known_as); return { left: list.ids.filter(item => known.get(item) === false).length, old: list.ids.filter(item => !known.has(item)).length }; }));
    return { left: counts.reduce((sum, one) => sum + one.left, 0), old: counts.reduce((sum, one) => sum + one.old, 0), later: read.includes(null), request: ["open", workflowId, workflow.revision].join(":") };
  };

  /** What starts by itself here, or no longer does for a reason the person has not dealt with, for the one table of the project (`automatic.read`). */
  const running = (): SelfRunning[] => ports.read(store => store.autos()).flatMap(workflowId => {
    const { workflow, last, open } = ports.read(store => ({ workflow: foundWorkflow(store, workflowId), last: store.lastAutomaticRun(workflowId), open: store.openRuns(workflowId).filter(goesByItself) }));
    if (!workflow?.start) return [];
    const { time, watch } = workflow.start, on = starts(workflowId), waits = open.some(run => waitsInRun(ports, run).size > 0) || turnedOff(workflowId);
    if (!time && !watch || !on && !waits) return [];
    const title = workflow.title || uiText.text("workflows.flow.untitled");
    return [{ id: workflowId, title, when: time ? { rule: time } : { watches: watch!.title || uiText.text("workflows.page.untitled") }, next_at: on ? nextRunAt(workflow) : null, state: waits ? "waiting" as const : "on" as const,
      ...(last && last.state !== "stopped" ? { last: { at: last.created_at, state: !OPEN_RUN_STATES.includes(last.state) ? "done" as const : waits ? "waiting" as const : "running" as const } } : {}),
      open: { kind: "item" as const, surface: WORKFLOWS_PLUGIN_ID, id: workflowId, title, label: uiText.text("workflows.directory.name") },
      ...(on ? { stop: { action: { capability_id: commands.close }, input: { id: workflowId } } } : {}) }];
  });

  return { keep, note, view, edited, agreedNow: agreedNowFor, look, review, open, close, running, turnedOff, saidOff, starts, startsIn };
}
