import { STATE_RING_FAMILIES, type StateRingState } from "../platform/ui-core-types.js";
import { actionSubjectKey, type ActionSubject, type WorkEventWindow } from "../platform/actions.js";
import { compareCodeUnits } from "../platform/json.js";
import type { BackgroundTaskRow, BackgroundTasksReadResult, Mainline, WorkLineEvent } from "./mainline.js";
import type { NotificationPutOff } from "./notifications.js";

/** A cited project on the personal work line. Page clients need only the kind, not the service's action schemas. */
export const PROJECT_KIND = "project";

const DAY_MS = 86_400_000;
/** The stretch of time a project's line covers: every reader asks for the same one, so what one of them shows the others find. */
export const workLineWindow = (now = Date.now()): WorkEventWindow => ({ from: new Date(now - 30 * DAY_MS).toISOString(), to: new Date(now + 14 * DAY_MS).toISOString(), now: new Date(now).toISOString() });

// Shared by the service and partial refreshes in the browser without loading the service's action schemas.
export const WORK_LINE_UNDER_WAY_STATES = STATE_RING_FAMILIES.filter(family => ["running", "waiting", "syncing", "retrying"].includes(family.key)).flatMap(family => [...family.states]);

/** What a state asks of the person: an answer, or a look because it went wrong or its result has to be checked. */
export const WORK_LINE_ASKING: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["answer", "approval", "reauth"]);
export const WORK_LINE_FAILED: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["failed", "blocked", "unavailable", "quarantined"]);
export const WORK_LINE_TO_CHECK: ReadonlySet<StateRingState> = /* @__PURE__ */ new Set(["verify", "conflict", "partial", "disconnected"]);

/**
 * Whether it has stopped until the person does something: it asks (an answer, an approval, a sign-in), it went wrong, or it does not know how it ended.
 * With `taskStopped` this is the one rule behind every number of what waits for the person: at the head of the line, beside a project's name, on a
 * matter, for the Assistant. An event counts where its owner also still wants it looked at (`needs_attention`): a failure of last week that was
 * seen is history. What is only worth a look (a day that came, a message) is shown and not counted (user, 2026-12-24).
 */
export const stoppedForPerson = (state: StateRingState | undefined): boolean => state !== undefined && (WORK_LINE_ASKING.has(state) || state === "failed" || state === "verify" || state === "interrupted");

/** Whether a task has: its owner says that it waits, it asks, or it was cut off and somebody has to look. One that ended badly says so itself where it waits. */
export const taskStopped = ({ waiting, state }: Pick<BackgroundTaskRow, "waiting" | "state">): boolean => waiting || state !== "failed" && stoppedForPerson(state);

type Told = Pick<BackgroundTaskRow, "subject" | "waiting" | "state" | "carried_in"> & { readonly commands: readonly { readonly role?: string }[] };

/**
 * What a plugin does for whoever handed it over is told once: by the row that says it is `carried_in` an object of that plugin's. While that row stands, the
 * object's own row and what it has under way are left out, but for what the row does not say: something it is not known to ask yet, and a command of the
 * object's own that can be stopped. What ends all of it with its last tab (`end`) is no command of its own. Every reader of a whole table runs this; a part read of one source is put into the table as it came first.
 */
export function toldOnce<Task extends Told, Event extends Pick<WorkLineEvent, "subject" | "wing" | "line_state" | "needs_attention">>({ tasks, events }: { readonly tasks: readonly Task[]; readonly events: readonly Event[] }): { tasks: Task[]; events: Event[] } {
  const by = new Map(tasks.flatMap(task => task.carried_in && actionSubjectKey(task.carried_in) !== actionSubjectKey(task.subject) ? [[actionSubjectKey(task.carried_in), task] as const] : []));
  if (!by.size) return { tasks: [...tasks], events: [...events] };
  const said = (subject: ActionSubject, asks: boolean, own: boolean) => { const teller = by.get(actionSubjectKey(subject)); return teller !== undefined && (asks ? taskStopped(teller) : !own); };
  const kept = tasks.filter(task => !said(task.subject, taskStopped(task), task.commands.some(({ role }) => role !== "end"))), apart = new Set(kept.map(task => actionSubjectKey(task.subject)));
  return { tasks: kept, events: events.filter(event => event.wing === "done" || apart.has(actionSubjectKey(event.subject))
    || !said(event.subject, event.needs_attention || event.line_state !== undefined && WORK_LINE_ASKING.has(event.line_state), false)) };
}

/** Task rows indexed by the exact object they serve, including tasks reported by a different provider. */
export function workLineTasksBySubject(table: BackgroundTasksReadResult): Map<string, BackgroundTaskRow[]> {
  const bySubject = new Map<string, BackgroundTaskRow[]>();
  for (const task of table.tasks) for (const served of task.serves) {
    const key = actionSubjectKey(served);
    const rows = bySubject.get(key) ?? [];
    rows.push(task);
    bySubject.set(key, rows);
  }
  return bySubject;
}

/** Project one event against its subject's tasks in the current table. */
export function placedWorkLineEvent(event: WorkLineEvent, bySubject: ReadonlyMap<string, BackgroundTaskRow[]>, underway: readonly string[]): WorkLineEvent {
  if (event.suggestion) return event;
  // What was settled on the way is behind now, whatever its subject is doing: the subject's own event says that.
  const tasks = event.along_the_way ? [] : bySubject.get(actionSubjectKey(event.subject)) ?? [];
  const stopped = tasks.filter(taskStopped), waiting = stopped.length, going = tasks.filter(task => !taskStopped(task) && underway.includes(task.state)), running = going.length;
  const wing = { occurred: "done", active: "now", today: "next" } as const;
  const { line_state: _prior, ...source } = event;
  // What it asks the person still stands while something else of it is under way; a failure is being seen to.
  const state = waiting ? stopped.some(task => task.waiting) ? "answer" : stopped[0]!.state : event.state && WORK_LINE_ASKING.has(event.state) ? event.state
    // With nothing of it at work, it only waits.
    : running ? going.every(task => task.state === "waiting") ? "waiting" : "running" : event.state;
  return { ...source, wing: waiting || running ? "now" : wing[event.placement], ...(state ? { line_state: state } : {}),
    waiting: waiting > 0 || event.needs_attention && stoppedForPerson(state), tasks: { running, waiting, refs: tasks.map(task => task.subject) } };
}

/** Keep a partial line in the same order as a complete read. */
export function rankWorkLineEvents(events: WorkLineEvent[]): WorkLineEvent[] {
  const ahead = (event: WorkLineEvent) => event.scheduled_at ?? event.occurred_at;
  const order: Record<WorkLineEvent["wing"], (a: WorkLineEvent, b: WorkLineEvent) => number> = {
    done: (a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at),
    now: (a, b) => Number(b.waiting) - Number(a.waiting) || Number(b.needs_attention) - Number(a.needs_attention) || Date.parse(b.occurred_at) - Date.parse(a.occurred_at),
    next: (a, b) => Date.parse(ahead(a)) - Date.parse(ahead(b)),
  };
  for (const wing of ["done", "now", "next"] as const) {
    events.filter(event => event.wing === wing).sort((a, b) => Number(!!b.suggestion) - Number(!!a.suggestion) || order[wing](a, b) || compareCodeUnits(a.id, b.id)).forEach((event, rank) => { event.rank = rank; });
  }
  const WINGS = ["done", "now", "next"];
  return events.sort((a, b) => WINGS.indexOf(a.wing) - WINGS.indexOf(b.wing) || a.rank - b.rank);
}

/** What a task as it is read asks the person, as far as their putting it off goes. */
export type WaitingTask = Pick<BackgroundTaskRow, "subject" | "updated_at" | "asks"> & { readonly decisions: readonly { readonly id: string }[] };
/** Its questions and approvals, by id. Who may read what an approval proposes has it among the decisions, and everybody is told that it is open: here they are one. */
export const waitingAsks = ({ decisions, asks = [] }: Pick<WaitingTask, "decisions" | "asks">): string[] => [...new Set([...decisions.map(one => one.id), ...asks])].sort();

/** How the mark of what tasks ask begins. */
export const WAITING_ASKED = "asked:";
/**
 * How something that waits stands, so that what was put off comes back once it stands otherwise: what the tasks behind it ask, the same
 * whether it is shown as an event or as a task; for one that waits without naming a question, when it last moved. With no task behind it, it
 * is what its owner says of it (`said`).
 */
export function waitingMark(behind: readonly WaitingTask[], said: readonly string[] = []): string {
  if (!behind.length) return JSON.stringify(said);
  const stands = behind.map(task => { const asks = waitingAsks(task); return [task.subject.id, ...asks.length ? asks : [task.updated_at ?? ""]]; });
  return WAITING_ASKED + JSON.stringify(stands.sort(([a = ""], [b = ""]) => a < b ? -1 : 1));
}
/** The mark of an event nothing asks behind. */
export const eventSaid = (event: Pick<WorkLineEvent, "state" | "summary">): string[] => [event.state ?? "", event.summary];

/**
 * Why a step stands where it does. Only what was read: `asked` and `stuck` name who stopped for the person or failed, the dated ones the day their owner
 * gave, `planned` where it is one they mean to do it on and nothing is late for having passed it. `turn`: the matter the person put before this one (`after`) is done; `of` is what the step says of itself, when anything of the matter waits.
 * `waited`: another matter (`by`) waits for this one and nobody is on it, so only the person can say that it is done, or go on with it.
 */
export type WorkPathReason =
  | { code: "chosen" }
  | { code: "turn"; after: string; of?: OwnReason }
  | { code: "waited"; by: string }
  | OwnReason;
/** What a step says of itself, whatever the person put it before or behind. */
type OwnReason =
  | { code: "asked"; who: string; since: string }
  | { code: "stuck"; who: string; since: string }
  | { code: "overdue" | "due"; at: string; planned?: true }
  | { code: "arrived"; since: string };
/** One thing the line of matters shows, with everything behind it. */
export interface WorkPathStep {
  /** The subject's own key: the same across reads. */
  key: string;
  subject: ActionSubject;
  title: string;
  /** The one open matter it is in, when it is in exactly one. */
  item_id?: string;
  event?: WorkLineEvent;
  /** The tasks that ask the person about it. */
  asks: BackgroundTaskRow[];
}
export interface WorkPathNow extends WorkPathStep { reason: WorkPathReason }
/**
 * What comes to the person by itself: on its day, when it was put off until, when whoever does it is through, or when the matter they put before it
 * (`first`) is done. `paused` stopped half way and goes on when they say so.
 */
export interface WorkPathAhead extends WorkPathStep {
  way: { code: "dated"; at: string } | { code: "put_off"; at: string | null } | { code: "running"; who: string } | { code: "paused"; since: string } | WorkPathAfter;
  /** What it is for them once the time `way` gives has come; none for a day that is only a time, which then goes by. */
  then?: WorkPathReason | WorkPathAfter;
}
interface WorkPathAfter { code: "after"; first: string }
/** The person's matters as one line: `now` is what they can do, the first of them what stands before them; after it there is nothing for them. */
export interface WorkPath {
  /** What is behind now, the latest first. */
  done: WorkLineEvent[];
  now: WorkPathNow[];
  ahead: WorkPathAhead[];
  /** Open matters nothing on this line belongs to, in the person's own order. */
  idle: string[];
  /** What was left open (`WorkEvent.left_open`) and is in no matter, the latest first. In one it is the matter that rests. */
  resting: WorkPathStep[];
}
export interface WorkPathInput {
  events: readonly WorkLineEvent[];
  tasks: readonly BackgroundTaskRow[];
  mainline: Pick<Mainline, "groups" | "first" | "orders">;
  /** What a matter is called, for one that comes up with nothing of it on the line. */
  nameOf?(item: string): string | undefined;
  /** The one open matter a subject is in. */
  itemOf(subject: ActionSubject): string | undefined;
  /** Open matters their own plugin calls done: they are never idle. */
  finished?: readonly string[];
  /** Kinds whose owner can mark one done from here: a day of theirs is something to do, any other day is only a time. */
  completes: ReadonlySet<string>;
  putOffs: readonly Pick<NotificationPutOff, "object_id" | "mark" | "until">[];
  now: string;
  /** The person's local day of a moment; a value that is a day already stays as it is. */
  dayOf(at: string): string;
}

/** The person's orders as they stand: the later matter by the one it waits for (`waits`), and by the one that is done and made it its turn (`turns`). */
export function ordersNow({ groups, orders }: Pick<Mainline, "groups" | "orders">): { waits: Map<string, string>; turns: Map<string, string> } {
  const open = new Set(groups.flatMap(group => group.items.map(({ item_id }) => item_id))), waits = new Map<string, string>(), turns = new Map<string, string>();
  for (const { first, then, first_done } of orders) if (open.has(then)) (open.has(first) && !first_done ? waits : turns).set(then, first);
  for (const then of waits.keys()) turns.delete(then);
  return { waits, turns };
}

const RANK = { chosen: 0, turn: 1, asked: 2, stuck: 3, overdue: 4, due: 4, arrived: 5, waited: 6 } as const;
const apart = (a: number, b: number) => a === b ? 0 : a < b ? -1 : 1;
const since = (reason: WorkPathReason): number => reason.code === "turn" ? reason.of ? since(reason.of) : 0 : reason.code === "chosen" || reason.code === "waited" ? 0 : Date.parse("at" in reason ? reason.at : reason.since);
const comes = (way: WorkPathAhead["way"]): number => !("at" in way) || way.at === null ? Infinity : Date.parse(way.at);
/** Which of two things for the person comes first by why each stands there, whichever project it is in; 0 where that does not tell. */
export const reasonOrder = (a: WorkPathReason, b: WorkPathReason): number => RANK[a.code] - RANK[b.code] || apart(since(a), since(b));
/** Which of two things that come by themselves comes first: by its day, then what has none. */
export const wayOrder = (a: WorkPathAhead["way"], b: WorkPathAhead["way"]): number => apart(comes(a), comes(b));
/** Puts `more` into a line that is in order: what the line has keeps its place among itself. */
export function mergeInOrder<Step>(line: readonly Step[], more: readonly Step[], before: (a: Step, b: Step) => number): Step[] {
  const all = [...line];
  for (const one of [...more].sort(before)) { const at = all.findIndex(other => before(one, other) < 0); all.splice(at < 0 ? all.length : at, 0, one); }
  return all;
}

/**
 * The order of the line of matters (specs/work-mainline §4.1). Facts alone put one step before another: what the person chose, whose turn it is by
 * an order they gave, who stopped for them and since when, the day it is due, then the order they gave their matters. Nothing here weighs which
 * matter is more important. What waits for another matter stands ahead until that is done, unless they choose it. The page runs it on what it has
 * already read and the service for the Assistant, so both say the same.
 */
export function workPathOf({ mainline, itemOf, nameOf, finished = [], completes, putOffs, now, dayOf, ...line }: WorkPathInput): WorkPath {
  const { events, tasks } = toldOnce(line);
  const today = dayOf(now);
  const asking = taskStopped, wrong = (state?: StateRingState) => !!state && (WORK_LINE_FAILED.has(state) || WORK_LINE_TO_CHECK.has(state));
  const underWay = (task: BackgroundTaskRow) => WORK_LINE_UNDER_WAY_STATES.includes(task.state);
  const about = (subject: ActionSubject) => tasks.filter(task => [task.subject, ...task.serves].some(one => actionSubjectKey(one) === actionSubjectKey(subject)));
  const order = new Map(mainline.groups.flatMap(group => group.items).map((entry, at) => [entry.item_id, at]));
  const behind = events.filter(event => event.wing === "done" && !event.suggestion).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
  const rests = (event: WorkLineEvent) => event.left_open === true && itemOf(event.subject) === undefined;
  const path: WorkPath = { done: behind.filter(event => !rests(event)), now: [], ahead: [], idle: [],
    resting: behind.filter(rests).map(event => ({ key: actionSubjectKey(event.subject), subject: event.subject, title: event.title, event, asks: [] })) };
  const { waits, turns } = ordersNow(mainline), waited = new Map<string, string>();
  // Of a chain only its head is waited for, also where it had its own turn: what is behind another one itself is not the person's to go on with yet.
  for (const [then, first] of waits) if (!waits.has(first) && !waited.has(first)) waited.set(first, then);
  const ordered = (item: string | undefined): item is string => item !== undefined && (waits.has(item) || turns.has(item) || waited.has(item));
  type Said = OwnReason | Extract<WorkPathReason, { code: "waited" }>;
  /** What something for the person is by the orders they gave: now, and why, or behind another matter. */
  const stands = (step: WorkPathStep, reason?: Said): WorkPathReason | WorkPathAfter | undefined => {
    const item = step.item_id ?? "", first = waits.get(item), after = turns.get(item);
    return mainline.first && actionSubjectKey(mainline.first) === step.key ? { code: "chosen" } : first !== undefined ? { code: "after", first }
      : after !== undefined ? { code: "turn", after, ...(reason && reason.code !== "waited" ? { of: reason } : {}) } : reason;
  };
  /** Something for the person: put off, behind another matter, or now. */
  const theirs = (step: WorkPathStep, reason?: Said) => {
    const mark = waitingMark(step.asks, step.event && eventSaid(step.event)), off = putOffs.find(one => one.object_id === step.subject.id && one.mark === mark), then = stands(step, reason);
    if (off) path.ahead.push({ ...step, way: { code: "put_off", at: Number.isNaN(Date.parse(off.until)) ? null : off.until }, ...(then ? { then } : {}) });
    else if (then?.code === "after") path.ahead.push({ ...step, way: then });
    else if (then) path.now.push({ ...step, reason: then });
  };
  const seen = new Set<string>();
  const put = (subject: ActionSubject, title: string, behind: readonly BackgroundTaskRow[], event?: WorkLineEvent) => {
    const key = actionSubjectKey(subject);
    if (seen.has(key)) return;
    const asks = behind.filter(asking), failed = behind.find(task => wrong(task.state)), running = behind.find(task => !asking(task) && underWay(task)), at = event?.scheduled_at;
    const item = [subject, ...behind.flatMap(task => [task.subject, ...task.serves, ...(task.carried_in ? [task.carried_in] : [])])].map(itemOf).find(id => id !== undefined);
    const step: WorkPathStep = { key, subject, title, ...(item === undefined ? {} : { item_id: item }), ...(event ? { event } : {}), asks };
    const first = asks[0], day = at === undefined ? undefined : dayOf(at), todo = completes.has(subject.kind), planned = event?.planned ? { planned: true as const } : {};
    const reason: OwnReason | undefined = first ? { code: "asked", who: first.executor.label, since: first.updated_at }
      : failed ? { code: "stuck", who: failed.executor.label, since: failed.updated_at }
      : event && wrong(event.line_state) ? { code: "stuck", who: event.origin.title, since: event.occurred_at }
      : running ? undefined
      : at !== undefined && day !== undefined && todo && day <= today ? { code: day < today && !event?.planned ? "overdue" : "due", at, ...planned }
      : event?.needs_attention || event?.line_state && WORK_LINE_ASKING.has(event.line_state) ? { code: "arrived", since: event.occurred_at } : undefined;
    if (reason) theirs(step, reason);
    else if (running) path.ahead.push({ ...step, way: { code: "running", who: running.executor.label } });
    else if (at !== undefined && day !== undefined && (at.length === day.length ? day >= today : Date.parse(at) >= Date.parse(now))) path.ahead.push({ ...step, way: { code: "dated", at }, ...(todo ? { then: stands(step, { code: "due", at, ...planned })! } : {}) });
    // Stopped half way it goes on only when they say so: in an order somebody waits for that, or it is its turn.
    else if (event?.line_state === "paused" && ordered(item)) theirs(step, waited.has(item) ? { code: "waited", by: waited.get(item)! } : undefined);
    else if (event?.line_state === "paused") path.ahead.push({ ...step, way: { code: "paused", since: event.occurred_at } });
    else return;
    seen.add(key);
  };
  for (const event of events) if (event.wing !== "done" && !event.suggestion) put(event.subject, event.title, about(event.subject), event);
  // What is behind now does not stand for a task that still asks: something settled in a conversation is about the same subject as the conversation.
  const onLine = new Set(events.filter(event => event.wing !== "done" && !event.suggestion).map(event => actionSubjectKey(event.subject)));
  for (const task of tasks) if (!task.serves.some(served => onLine.has(actionSubjectKey(served)))) put(task.subject, task.title, [task]);

  // A matter in an order with nothing of it here goes by its name: it is said to wait, it is its turn, or another one waits for it and nobody is on it.
  // A day of its own changes none of the last two. What is under way comes by itself. What they passed over until something changes does not: with
  // another one waiting for it, nobody would ever ask about it again.
  const steps = [...path.now, ...path.ahead], named = new Set<string>();
  const comesUp = (step: WorkPathNow | WorkPathAhead, id: string) => !("way" in step) || (step.way.code === "put_off" ? step.way.at !== null || !waited.has(id) : step.way.code !== "dated");
  const byName = (id: string, reason?: Extract<WorkPathReason, { code: "waited" }>) => {
    if (steps.some(step => step.item_id === id && (waits.has(id) || comesUp(step, id))) || named.has(id)) return;
    named.add(id);
    const subject = { kind: "work_item", id };
    theirs({ key: actionSubjectKey(subject), subject, title: nameOf?.(id) ?? "", item_id: id, asks: [] }, reason);
  };
  for (const id of [...waits.keys(), ...turns.keys()]) byName(id);
  for (const [first, then] of waited) byName(first, { code: "waited", by: then });

  const place = (step: WorkPathStep) => step.item_id === undefined ? Infinity : order.get(step.item_id) ?? Infinity;
  // What only came is in the order they gave their matters before the day it came.
  path.now.sort((a, b) => (a.reason.code === "arrived" && b.reason.code === "arrived" ? apart(place(a), place(b)) : 0) || reasonOrder(a.reason, b.reason) || apart(place(a), place(b)) || (a.key < b.key ? -1 : 1));
  path.ahead.sort((a, b) => wayOrder(a.way, b.way) || apart(place(a), place(b)) || (a.key < b.key ? -1 : 1));
  const met = new Set([...finished, ...[...path.now, ...path.ahead].map(step => step.item_id)]);
  path.idle = [...order.keys()].filter(id => !met.has(id));
  return path;
}
