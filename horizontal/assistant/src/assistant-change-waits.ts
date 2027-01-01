import { randomUUID } from "node:crypto";
import { ActionError, type ActionView, type ActionSubjectContext, findSubjectReaders, isSubjectReader } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { DueEntryRecord, DueExpiredRecord, DueSubscription, ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { PluginDueEntry } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import type { AgentJudgment } from "@molis-ai/molis-work-service-agent-host";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { ARRIVED, ARRIVED_CANNOT_TELL, ARRIVED_NONE } from "./assistant-agent.js";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { type LookReads, readThing } from "./assistant-proactive-looks.js";
import { workPartition } from "./assistant-service-shared.js";
import { actionKey } from "./change-undos.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { Standing, WaitedThing } from "./assistant-waited-things.js";
import type { WaitCheckRecords } from "./assistant-wait-rights.js";
import { type AssistantUsageLedger, CALL_USE, callUsage } from "./assistant-usage-ledger.js";

/**
 * What the Assistant's conversations wait for that is to appear or change (120-4, decision 153). A round says what it needs (`watch`) and lets its step
 * wait for that with board-wait; the step's wait is what counts, and a watch without one is let go of. The platform's change register hands over what
 * changed; here it is told whether that is it: by the state its owner reports, or by one short judgment of what the Assistant may read. The runtime's look
 * only reads the answer kept here (`molis.change-arrived@1`, S-27), and the conversation goes on from its wait as from any other.
 */
/** A while after the last change, and at most so long after the first while it goes on changing: what is being written is looked at once it is written. */
const QUIET = { quiet_ms: 2 * 60_000, most_ms: 30 * 60_000 } as const;
/** After "not this one" nothing more is asked of a model for it this long; what comes meanwhile is looked at together then. */
const NOT_AGAIN_MS = 30 * 60_000;
/** What could not be judged or read is tried again after this long, later each time it fails again and at least once an hour; nothing is let go of. */
const TRY_AGAIN_MS = 10 * 60_000, TRY_AGAIN_MOST_MS = 60 * 60_000;
/** Watches whose changes are handed over at about the same time are looked at together. */
const GATHER_MS = 1_000;
/** What one judgment is given; the rest goes into the next one. */
const AT_ONCE = 20;
/** How many that were not it are kept for the person to look through. */
const DECLINED_KEPT = 50;
const AGAIN = "again:", AFTER_PAUSE = "after-pause:";

type Subject = ObjectChange["subject"];
/**
 * `refused`: a model would not be asked about it alone in an earlier look, `itself` where something else was judged for the same watch then. It is asked about after
 * all the others, once more: one bad answer is no reason to leave it to the person.
 */
type Came = ObjectChange & { readonly refused?: "once" | "itself" };
export interface ChangeWaitObject { readonly subject: Subject; readonly title?: string; readonly what: ObjectChange["what"]; readonly state?: string; readonly at: string }
/** Why what changed has not been looked at yet: no text model is set up, the call did not succeed, or it cannot be read now. */
export type ChangeWaitProblem = "no_model" | "failed" | "unreadable";

/** One thing a conversation waits for. */
export interface ChangeWait {
  readonly change_id: string;
  readonly work_id: string;
  readonly created_at: string;
  /** What has to be there, in the words of the round that waits: all it is judged by. */
  readonly waits_for: string;
  readonly to: DueSubscription["to"];
  /** What the one object is called, where it is one. */
  readonly title?: string;
  /** The owner's words for where the one object stands that end the wait, without a model. */
  readonly states?: readonly string[];
  /** Nobody reports its changes: the platform looks at it while it is waited for (`lookAfter`). */
  readonly looked_after?: true;
  /** What the round that waits could do (`assistant-given.ts`): the one that goes on from it can do nothing else, whatever was let since. */
  readonly given: readonly string[];
  /** What changed and has not been looked at. */
  readonly pending: readonly Came[];
  /** Nothing is asked of a model for it before then. */
  readonly again_at?: string;
  /** How often in a row it could not be looked at. */
  readonly tries?: number;
  readonly problem?: ChangeWaitProblem;
  /** What was looked at and was not it, latest last. `unsure`: what decides was missing, or no model would look at it. */
  readonly declined: readonly (ChangeWaitObject & { readonly unsure?: true })[];
  /** `gone`: the one object was deleted, and will not come. */
  readonly answer?: { readonly outcome: "arrived" | "gone"; readonly at: string; readonly object: ChangeWaitObject };
}

type Database = ReturnType<typeof openHomeSqliteDatabase>;
export type ChangeWaitRecords = ReturnType<typeof createChangeWaitRecords>;
/** The rows of `assistant_change_waits`, read and written only here. */
export function createChangeWaitRecords(db: Database, changed: (workId: string) => void) {
  const read = (row: Record<string, unknown> | undefined): ChangeWait | undefined => row && JSON.parse(String(row.body)) as ChangeWait;
  const get = (change_id: string) => read(db.prepare("SELECT body FROM assistant_change_waits WHERE change_id=?").get(change_id) as Record<string, unknown> | undefined);
  const rows = (where: string, ...values: string[]) => (db.prepare(`SELECT body FROM assistant_change_waits ${where} ORDER BY rowid`).all(...values) as Record<string, unknown>[]).map(row => read(row)!);
  return {
    get,
    of: (workId: string) => rows("WHERE work_id=?", workId),
    all: () => rows(""),
    add(wait: ChangeWait): void {
      db.prepare("INSERT INTO assistant_change_waits(change_id,work_id,body) VALUES (?,?,?)").run(wait.change_id, wait.work_id, JSON.stringify(wait));
      changed(wait.work_id);
    },
    /** As it stands now, whatever was read of it before: a change may have come in while a judgment was out. Who shows the work hears of it where that says something else of the wait. */
    change(change_id: string, make: (now: ChangeWait) => ChangeWait): void {
      const now = get(change_id);
      if (!now) return;
      const next = make(now), shown = ({ answer, problem, declined }: ChangeWait) => JSON.stringify([answer, problem, declined]);
      db.prepare("UPDATE assistant_change_waits SET body=? WHERE change_id=?").run(JSON.stringify(next), change_id);
      if (shown(next) !== shown(now)) changed(now.work_id);
    },
    drop(wait: ChangeWait): void {
      if (Number(db.prepare("DELETE FROM assistant_change_waits WHERE change_id=?").run(wait.change_id).changes)) changed(wait.work_id);
    },
  };
}

export interface ChangeWaitsPorts {
  readonly actorId: string;
  readonly store: Pick<AssistantStore, "get" | "rounds"> & { readonly changeWaits: ChangeWaitRecords; readonly usage: Pick<AssistantUsageLedger, "record"> };
  readonly now: () => Date;
  /** This owner's entries in the platform's due registry (`platformDueEntries`). */
  readonly due: {
    subscribe(partitionId: string, entryKey: string, subscription: DueSubscription): void;
    register(partitionId: string, entry: PluginDueEntry): string;
    cancel(partitionId: string, entryKey: string): void;
    /** What was told last of one object there, whoever did that; `own`: that piece of this owner's work did. */
    last(partitionId: string, subject: Subject, own: string): (ObjectChange & { readonly own?: true }) | undefined;
    /** Tells the platform's register how a thing stands that nobody else reports; told again as it was, it is no change. */
    report(partitionId: string, change: { readonly subject: Subject; readonly gone?: true; readonly made?: true; readonly state?: string; readonly revision?: string }): void;
    attach(owner: { due(entry: DueEntryRecord): Promise<void>; missed(entries: readonly DueExpiredRecord[]): void }): () => void;
  };
  /** The project's own objects, as the person has them: which kinds tell of their changes. */
  kinds(work: StoredWork): Promise<readonly ActionView[]>;
  /** What can be waited for that no plugin lists. */
  readonly things: readonly WaitedThing[];
  /** Whether that plugin runs there just now: one that does not changes nothing, and is not started to be looked at. */
  awake(work: StoredWork, plugin_uuid: string): boolean;
  /** What the round under way may do at most, by the names of `assistant-given.ts`. */
  given(work: StoredWork): Promise<readonly string[]>;
  /** The Assistant's own reads there, with what it may read now; none when it may read nothing. */
  reads(work: StoredWork): Promise<LookReads | undefined>;
  keptFromAi(work: StoredWork, subject: Subject): boolean;
  /**
   * The watches a step of the conversation has a wait for that is not taken up yet, which of these it is still waiting for, and whether a round of it is under
   * way that may come to wait for one. Throws when it cannot be told now.
   */
  standing(work: StoredWork): Promise<{ readonly open: ReadonlySet<string>; readonly waiting: ReadonlySet<string>; readonly under_way: boolean }>;
  /** The person's default text model, for one short judgment; `actions.model_required` where none is set up. None: nothing can be judged here. */
  judge(work: StoredWork): AgentJudgment | undefined;
  /** Whether the person holds back all that runs by itself where the work is: nothing is judged meanwhile. */
  paused(work: StoredWork): boolean;
  /** What a wait reads such things with, by its id: struck for good once the person refuses it (`createWaitRights`). Nothing is left: the wait is over. */
  readonly rests_on: Pick<WaitCheckRecords, "keep" | "of" | "drop">;
  /**
   * Ends waits of the work, and nothing goes on from them: those for nothing but these, `deleted` by the conversation itself; or any with one of these, whose reading the
   * person has `taken-back`, and they are told. Answers which of these were in one.
   */
  end(work: StoredWork, changeIds: ReadonlySet<string>, why: "deleted" | "taken-back"): Promise<ReadonlySet<string>>;
  /** Has the work asked about once more whether it may go on from what is here. */
  goOn(work: StoredWork): void;
  /** How long changes that come together are gathered. */
  readonly gather_ms?: number;
}

export interface WatchInput { readonly waits_for: string; readonly kind?: string; readonly id?: string; readonly plugin_id?: string; readonly states?: readonly string[]; readonly revision?: string }

const keyOf = ({ plugin_uuid, kind, id }: Subject) => JSON.stringify([plugin_uuid, kind, id]);
/** The same change of the same object: changed once more, it is another. */
const same = (one: ObjectChange) => (other: ObjectChange): boolean => one.at === other.at && keyOf(one.subject) === keyOf(other.subject);
const objectOf = ({ subject, what, state, at }: ObjectChange, title?: string): ChangeWaitObject => ({ subject, ...(title ? { title } : {}), what, ...(state === undefined ? {} : { state }), at });
const nameOf = ({ capability_id, provider }: ActionView): string => actionKey({ capability_id, provider_id: provider.provider_id });
const isOne = (to: DueSubscription["to"]): to is Extract<DueSubscription["to"], object> & { readonly id: string } => to !== "project" && to.id !== undefined;
/** Each object once, as it last changed; one that is new since it was last looked at stays new. */
const merged = (pending: readonly Came[], more: readonly ObjectChange[]): Came[] => {
  const all = new Map<string, Came>(pending.map(one => [keyOf(one.subject), one]));
  for (const one of more) {
    const key = keyOf(one.subject), before = all.get(key);
    all.delete(key);
    all.set(key, before?.what === "made" && one.what === "changed" ? { ...one, what: "made" } : one);
  }
  return [...all.values()];
};

type Thing = { readonly key: string; readonly change: Came; readonly context: Pick<ActionSubjectContext, "title" | "content"> };
/** What one judgment is asked: of each wait which of its things it is, if any, and all of these things as material (S-13). */
export function arrivalAsk(waits: readonly { readonly waits_for: string; /** One object is waited for until it is so. */ readonly becomes: boolean; readonly among: readonly string[] }[], things: readonly Thing[]) {
  return {
    questions: Object.fromEntries(waits.map(({ waits_for, becomes, among }, at) => [`w${at + 1}`, { instructions: `${ARRIVED.body}\n${JSON.stringify({ waits_for, ...(becomes ? { becomes } : {}), among })}`,
      options: { ...Object.fromEntries(among.map(key => [key, key])), none: ARRIVED_NONE.body, cannot_tell: ARRIVED_CANNOT_TELL.body } }])),
    material: JSON.stringify(Object.fromEntries(things.map(({ key, change, context }) => [key, { kind: change.subject.kind, happened: change.what === "made" ? "appeared" : "changed", at: change.at, ...(change.state ? { state: change.state } : {}), title: context.title, text: context.content }]))),
  };
}

/**
 * The model would not take, or gave no usable answer to, what it was asked about: fewer things may fare better. On Molis credits any request that is refused is told
 * as `vision_unsupported`, and there is no picture in this one.
 */
const REFUSED_AS_ASKED: ReadonlySet<string> = new Set(["model_provider.content_refused", "model_provider.context_overflow", "model_provider.output_truncated", "model_provider.request_refused",
  "model_provider.response_invalid", "model_provider.vision_unsupported", "actions.output_invalid", "agent.inference.empty", "MODEL_STRUCTURED_INVALID"]);
/** So many things refused one by one, and none that was judged: it is not these things, and no more is asked for that watch in this look. */
const REFUSED_ALONE = 2;
/** What one look has come to, by watch: which a model has answered for, and told that something was not it, and what it would not be asked about even alone. */
interface SoFar { readonly worked: Set<string>; readonly told: Set<string>; readonly alone: Map<string, Thing[]>; failure?: unknown }

export type ChangeWaits = ReturnType<typeof createChangeWaits>;
export function createChangeWaits(ports: ChangeWaitsPorts) {
  const { store: { changeWaits: records }, store, due, now, things } = ports, thingOf = (kind: string | undefined) => things.find(one => one.kind === kind);
  const queue = createKeyedQueue(), gathering = new Map<string, ReturnType<typeof setTimeout>>(), stopped = new AbortController();
  const failures = repeatingFailure("assistant", "change_wait_not_looked_at");
  const later = (ms: number) => new Date(now().getTime() + ms).toISOString();
  const workOf = (workId: string) => whenThere(() => store.get(ports.actorId, workId));

  /** Which kinds tell of each of their objects that is made, changed or deleted here. */
  const watchable = (views: readonly ActionView[]) => views.flatMap(view => (view.action.search_source?.kinds ?? []).filter(kind => kind.watchable)
    .map(({ kind, title }) => ({ plugin_uuid: view.provider.plugin_id ?? view.provider.provider_id, owner: view.provider.title, kind, title })));

  const letGo = (wait: ChangeWait, partition: string): void => {
    for (const key of [wait.change_id, `${AGAIN}${wait.change_id}`]) due.cancel(partition, key);
    ports.rests_on.drop(wait.change_id);
    records.drop(wait);
  };
  const answered = (wait: ChangeWait, partition: string, outcome: "arrived" | "gone", object: ChangeWaitObject): void => {
    records.change(wait.change_id, ({ problem: _problem, again_at: _again, tries: _tries, ...row }) => ({ ...row, pending: [], answer: { outcome, at: now().toISOString(), object } }));
    for (const key of [wait.change_id, `${AGAIN}${wait.change_id}`]) due.cancel(partition, key);
  };
  const remind = (wait: ChangeWait, partition: string, at: string): void => { due.register(partition, { entry_key: `${AGAIN}${wait.change_id}`, due_at: at, work: true }); };
  /** What is left of it, and what comes meanwhile, is looked at then. `problem`: why it could not be looked at now, which is tried again sooner. Held back while the person pauses what runs by itself (`work`). */
  const again = (wait: ChangeWait, partition: string, problem?: ChangeWaitProblem, ms?: number): void => {
    const tries = problem ? (records.get(wait.change_id)?.tries ?? 0) + 1 : 0, again_at = later(ms ?? (problem ? Math.min(TRY_AGAIN_MS * 2 ** (tries - 1), TRY_AGAIN_MOST_MS) : NOT_AGAIN_MS));
    records.change(wait.change_id, ({ problem: _before, tries: _tries, ...row }) => ({ ...row, again_at, ...(problem ? { problem, tries } : {}) }));
    if (records.get(wait.change_id)?.pending.length) remind(wait, partition, again_at);
  };
  /** Looked at, as it was then: one that changed once more since is still to be looked at. */
  const looked = (wait: ChangeWait, seen: readonly ObjectChange[], declined: ChangeWait["declined"] = []): void => records.change(wait.change_id, row => ({ ...row,
    pending: row.pending.filter(one => !seen.some(same(one))), declined: [...row.declined, ...declined].slice(-DECLINED_KEPT) }));

  /** What the Assistant may read there now. */
  async function access(work: StoredWork) {
    const reads = await ports.reads(work), views = await reads?.discover() ?? [], readers = ({ plugin_uuid, kind }: Subject) => findSubjectReaders(views, kind, { plugin_id: plugin_uuid });
    /** Read by what that wait rests on, whatever else may be read by now. */
    const readsOf = (subject: Subject, wait?: ChangeWait) => { const own = wait && ports.rests_on.of(wait.change_id); return own ? readers(subject).filter(view => own.includes(nameOf(view))) : readers(subject); };
    return { reads, views, readsOf, /** Nobody here reads things of its kind at all. */ unreadable: (subject: Subject) => !!reads && !readers(subject).length,
      may: (subject: Subject, wait?: ChangeWait) => !ports.keptFromAi(work, subject) && (!!thingOf(subject.kind)?.unread || readsOf(subject, wait).some(view => view.availability.available)) };
  }

  /** What may be read and what is still waited for, as it stands now. */
  const now_so = async (work: StoredWork) => { stopped.signal.throwIfAborted(); const { may } = await access(work), { waiting } = await ports.standing(work); return { may, waiting }; };

  /**
   * One judgment of up to so many things, for all these watches at once: which thing each has come with, and of the rest that they were not it. Where the model would
   * not be asked, each watch is asked about alone and then its things in halves, so that neither its words nor one thing nobody can judge keeps back any of the others.
   */
  async function judge(work: StoredWork, judgment: AgentJudgment, waits: readonly ChangeWait[], of: readonly Thing[], so_far: SoFar): Promise<void> {
    const mine = (wait: ChangeWait) => of.filter(({ change }) => wait.pending.includes(change)), over = ({ change_id }: ChangeWait) => !so_far.worked.has(change_id) && (so_far.alone.get(change_id)?.length ?? 0) >= REFUSED_ALONE;
    const asking = waits.filter(wait => mine(wait).length && !over(wait) && !records.get(wait.change_id)?.answer), things = of.filter(({ change }) => asking.some(({ pending }) => pending.includes(change))), [first] = asking;
    if (!first) return;
    let answers: Readonly<Record<string, string>>;
    try {
      const reply = await judgment({ ...arrivalAsk(asking.map(wait => ({ waits_for: wait.waits_for, becomes: isOne(wait.to), among: mine(wait).map(({ key }) => key) })), things), signal: stopped.signal,
        // What was given up or may not be read any more meanwhile is not asked about (C-09), nor anything while the person holds back what runs by itself.
        beforeDispatch: async () => {
          const { may, waiting } = await now_so(work);
          if (ports.paused(work) || !asking.every(({ change_id }) => waiting.has(change_id)) || !asking.every(wait => mine(wait).every(({ change }) => may(change.subject, wait)))) throw assistantErrors.action_revoked("What is waited for or what may be read changed meanwhile", { key: "common.error.forbidden" });
        },
        onReceipt: receipt => store.usage.record(ports.actorId, { work_id: work.work_id, run_id: `${CALL_USE}${receipt.run_ref.id}`, ended_at: now().toISOString(), ...callUsage(receipt.usage) }) });
      if (!reply.answers) throw new ActionError("actions.output_invalid", `The judgment gave no usable answer: ${reply.kept}`, { text_key: "common.error.upstream" });
      answers = reply.answers;
    } catch (error) {
      if (stopped.signal.aborted || !REFUSED_AS_ASKED.has((error as { code: string }).code)) throw error;
      so_far.failure = error;
      const half = Math.ceil(things.length / 2);
      if (asking.length > 1) for (const wait of asking) await judge(work, judgment, [wait], mine(wait), so_far);
      else if (things.length > 1) for (const part of [things.slice(0, half), things.slice(half)]) await judge(work, judgment, asking, part, so_far);
      else so_far.alone.set(first.change_id, [...so_far.alone.get(first.change_id) ?? [], ...things]);
      return;
    }
    // Nothing is kept for a wait that was given up, or of a thing that may not be read any more, while the model was asked (C-09): such a thing is looked at once it may be.
    const { may, waiting } = await now_so(work);
    for (const [at, wait] of asking.entries()) {
      so_far.worked.add(wait.change_id);
      if (!waiting.has(wait.change_id)) { soon(work.work_id); continue; }
      const said = answers[`w${at + 1}`], found = mine(wait).find(({ key }) => key === said);
      if (found) { if (may(found.change.subject, wait)) answered(wait, workPartition(work), "arrived", objectOf(found.change, found.context.title)); continue; }
      so_far.told.add(wait.change_id);
      setAside(wait, mine(wait).filter(({ change }) => may(change.subject, wait)), said !== "none");
    }
  }
  /** Looked at and not what it waits for, or `unsure` whether it is: kept for the person to look through. */
  const setAside = (wait: ChangeWait, things: readonly Thing[], unsure: boolean): void => looked(wait, things.map(({ change }) => change), things.map(({ change, context }) => ({ ...objectOf(change, context.title), ...(unsure ? { unsure: true as const } : {}) })));

  /** What was told last of the one object it waits for, by whoever did that: its own wait does not hear of what the conversation did. */
  const standsNow = (wait: ChangeWait, partition: string) => isOne(wait.to) ? due.last(partition, { plugin_uuid: wait.to.plugin_uuid, kind: wait.to.kind, id: wait.to.id }, wait.work_id) : undefined;

  /** What can be told without a model: the one object is gone, or stands where it is waited for. Answers what is left to be judged. */
  function plain(wait: ChangeWait, partition: string): ChangeWait | undefined {
    const heard = isOne(wait.to) ? wait.pending.at(-1) : undefined;
    if (!heard) return wait;
    // Where it stands by now, also where this conversation put it there itself meanwhile.
    const last = standsNow(wait, partition) ?? heard;
    if (last.what === "gone") { answered(wait, partition, "gone", objectOf(last, wait.title)); return undefined; }
    if (!wait.states?.length || last.state === undefined) return wait;
    if (wait.states.includes(last.state)) answered(wait, partition, "arrived", objectOf(last, wait.title));
    else looked(wait, wait.pending, [objectOf(last, wait.title)]);
    return undefined;
  }

  async function look(workId: string): Promise<void> {
    const kept = records.of(workId);
    if (!kept.length || stopped.signal.aborted) return;
    const work = workOf(workId);
    // A work that is gone took its rows along; one put away or stopped has none of its waits left.
    if (!work) return;
    const partition = workPartition(work), paused = ports.paused(work), came = !paused && kept.some(({ answer, pending }) => !answer && pending.length) ? await access(work) : undefined;
    const { open, waiting, under_way } = await ports.standing(work), at = now().toISOString(), due_now: ChangeWait[] = [], own_end = new Map<string, ObjectChange>(), taken_back = new Set<string>();
    for (const wait of kept) {
      // The round that began it may still come to wait for it, and the one that goes on from it is told of it.
      if (!open.has(wait.change_id)) { if (!under_way) letGo(wait, partition); continue; }
      if (!waiting.has(wait.change_id) || wait.answer) continue;
      // Giving it again does not bring the wait back.
      if (!(isOne(wait.to) && thingOf(wait.to.kind)?.unread) && !ports.rests_on.of(wait.change_id).length) { taken_back.add(wait.change_id); continue; }
      // One the conversation deleted itself never comes, and nobody has to tell it so, unless it waits for something else along with it.
      const now_stands = standsNow(wait, partition);
      if (now_stands?.what === "gone" && now_stands.own) { own_end.set(wait.change_id, now_stands); continue; }
      if (!wait.pending.length) continue;
      // An entry of a work's own is held back until the pause is over, and falls due then.
      if (paused) { remind(wait, partition, at); continue; }
      if (!came) continue;
      // Where the one object stands is told only to who may read it.
      if (isOne(wait.to) && !came.may(wait.to, wait)) { if (wait.again_at && wait.again_at > at) remind(wait, partition, wait.again_at); else again(wait, partition, "unreadable"); continue; }
      const left = plain(wait, partition);
      if (left?.again_at && left.again_at > at) remind(left, partition, left.again_at);
      else if (left) due_now.push(left);
    }
    if (own_end.size) {
      const over = await ports.end(work, new Set(own_end.keys()), "deleted");
      for (const wait of kept) { const gone = own_end.get(wait.change_id); if (gone && !over.has(wait.change_id)) answered(wait, partition, "gone", objectOf(gone, wait.title)); }
    }
    if (taken_back.size) await ports.end(work, taken_back, "taken-back");
    if (!due_now.length) return;
    const ids = new Set(due_now.map(({ change_id }) => change_id)), left = () => records.of(workId).filter(wait => ids.has(wait.change_id) && !wait.answer);
    const changes = [...new Map(due_now.flatMap(({ pending }) => pending).map(one => [`${keyOf(one.subject)} ${one.at}`, one])).values()].sort((a, b) => Number(!!a.refused) - Number(!!b.refused) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), so_far: SoFar = { worked: new Set(), told: new Set(), alone: new Map() };
    /** Nothing at all could be asked about for it: that is how the model is set up, or its own words, and not the things. */
    const failed = ({ change_id }: ChangeWait) => so_far.alone.has(change_id) && !so_far.worked.has(change_id);
    /** What is left of these is looked at later. After a "no" nothing is asked for a while, whatever else there is still to look at. */
    const later_on = (problem?: ChangeWaitProblem) => {
      for (const wait of left()) {
        const told = so_far.told.has(wait.change_id), why = problem ?? (so_far.alone.has(wait.change_id) && wait.pending.some(({ refused }) => refused) ? "failed" : wait.pending.some(one => changes.some(same(one))) ? "unreadable" : undefined);
        if (told || why) again(wait, partition, why, told ? NOT_AGAIN_MS : undefined);
        else records.change(wait.change_id, ({ problem: _problem, tries: _tries, ...row }) => row);
      }
    };
    try {
      const judgment = ports.judge(work);
      if (!judgment) { later_on("no_model"); return; }
      for (let from = 0; from < changes.length; from += AT_ONCE) {
        const batch = changes.slice(from, from + AT_ONCE).filter(change => left().some(wait => wait.pending.some(same(change))));
        if (!batch.length) continue;
        const { reads, views, unreadable, readsOf } = await access(work), things: Thing[] = [], gone: ObjectChange[] = [], nobodys: ObjectChange[] = [];
        for (const [index, { change, context }] of (await Promise.all(batch.map(async change => ({ change, context: change.what === "gone" || ports.keptFromAi(work, change.subject) ? "gone" as const
          : reads && left().some(wait => wait.pending.some(same(change)) && readsOf(change.subject, wait).length) && await readThing(reads, views, partition, change.subject, stopped.signal, change.subject.plugin_uuid) })))).entries()) {
          if (context === "gone") gone.push(change);
          else if (context) things.push({ key: `t${from + index + 1}`, change, context });
          else if (unreadable(change.subject)) nobodys.push(change);
        }
        // What was deleted since, or is kept from AI, is nothing that came; nor, where anything in the project may be it, what nobody here can read.
        // Nor what the wait does not read, though somebody does.
        for (const wait of left()) {
          const not_its = batch.filter(({ subject }) => !unreadable(subject) && !readsOf(subject, wait).length), nothing = [...gone, ...wait.to === "project" ? [...nobodys, ...not_its] : []];
          if (nothing.length) looked(wait, nothing);
        }
        // What the wait rests on reads none of its kind just now, though something else does (its plugin reads it by another name since): it is not asked about.
        if (things.length) await judge(work, judgment, left().map(wait => ({ ...wait, pending: changes.filter(one => wait.pending.some(same(one)) && readsOf(one.subject, wait).length) })), things, so_far);
      }
      if (so_far.alone.size) {
        const { may, waiting } = await now_so(work);
        for (const wait of left()) {
          const alone = (so_far.alone.get(wait.change_id) ?? []).filter(({ change }) => waiting.has(wait.change_id) && may(change.subject, wait));
          // Refused once more, and then or now something else was judged for it: it is the thing that cannot be asked about, and it is left to the person.
          const worked = so_far.worked.has(wait.change_id), again = alone.filter(({ change }) => { const before = wait.pending.find(same(change))?.refused; return before && (worked || before === "itself"); });
          if (again.length) setAside(wait, again, true);
          records.change(wait.change_id, row => ({ ...row, pending: row.pending.map(one => alone.some(({ change }) => same(change)(one)) ? { ...one, refused: worked ? "itself" as const : "once" as const } : one) }));
        }
      }
      if (left().some(failed)) failures.failed(workId, so_far.failure); else failures.worked(workId);
      later_on();
    } catch (error) {
      if (stopped.signal.aborted) return;
      // Given up or taken back meanwhile: looked at anew as it stands now.
      const { code } = error as { code?: unknown };
      if (code === "assistant.action_revoked") { soon(workId); return; }
      // None is set up: that is for the person, and no failure.
      if (code === "actions.model_required") { later_on("no_model"); return; }
      failures.failed(workId, error);
      later_on("failed");
    }
  }

  /** Looks at what a conversation waits for, a moment from now and one at a time. What it is told of before then is looked at along. */
  function soon(workId: string): void {
    if (stopped.signal.aborted || gathering.has(workId)) return;
    const timer = setTimeout(() => {
      gathering.delete(workId);
      void queue.run(workId, () => look(workId)).catch(error => {
        if (stopped.signal.aborted) return;
        failures.failed(workId, error);
        // Whether it still waits could not be told just now: what changed is kept, and looked at later.
        const work = workOf(workId);
        if (work) for (const wait of records.of(workId)) if (!wait.answer && (wait.pending.length || !ports.rests_on.of(wait.change_id).length)) remind(wait, workPartition(work), later(TRY_AGAIN_MS));
      });
    }, ports.gather_ms ?? GATHER_MS);
    timer.unref();
    gathering.set(workId, timer);
  }

  const pauseOver = (entry_key: string): void => {
    const work = workOf(entry_key.slice(AFTER_PAUSE.length));
    if (work) ports.goOn(work);
  };
  const onDue = async ({ entry_key, partition_id, change }: DueEntryRecord): Promise<void> => {
    if (entry_key.startsWith(AFTER_PAUSE)) { pauseOver(entry_key); return; }
    const wait = records.get(entry_key.startsWith(AGAIN) ? entry_key.slice(AGAIN.length) : entry_key);
    if (!wait || wait.answer) { due.cancel(partition_id, entry_key); return; }
    // The register does not reach back to the version that was read: the object is looked at as it stands now.
    const unknown: ObjectChange[] = change?.missing && !change.changes?.length && isOne(wait.to) ? [{ subject: wait.to, what: "changed", at: now().toISOString() }] : [];
    const changes = [...change?.changes ?? [], ...unknown];
    if (changes.length) records.change(wait.change_id, row => ({ ...row, pending: merged(row.pending, changes) }));
    soon(wait.work_id);
  };

  /** Tells the register of a thing nobody else reports. One that is not there is told of only where it was. `news`: it came to be there just now. */
  const tell = (partition: string, { subject, absent, state, revision }: Standing, news = true): void => {
    const last = due.last(partition, subject, "");
    if (!absent) due.report(partition, { subject, ...(last || !news ? {} : { made: true }), ...(state === undefined ? {} : { state }), ...(revision === undefined ? {} : { revision }) });
    else if (last && last.what !== "gone") due.report(partition, { subject, gone: true });
  };
  /** How one thing that nobody reports stands now, as far as this conversation may read it. */
  async function standsThere(work: StoredWork, subject: Subject, wait: ChangeWait): Promise<Standing | undefined> {
    const thing = thingOf(subject.kind);
    if (!thing && !ports.awake(work, subject.plugin_uuid)) return undefined;
    const { reads, views, may } = await access(work);
    if (!reads || !may(subject, wait)) return undefined;
    if (thing) return thing.stands(work, subject.id, subject.plugin_uuid);
    const found = await readThing(reads, views, workPartition(work), subject, stopped.signal, subject.plugin_uuid);
    return !found ? undefined : found === "gone" ? { subject, title: "", absent: true } : { subject, title: found.title, revision: found.revision };
  }

  /** Which of these the round was given, by name. */
  const readBy = (some: readonly ActionView[], given: readonly string[]): readonly string[] => some.map(nameOf).filter(name => given.includes(name));
  /** What a watch is for. `rests_on`: what the round reads it with; none where nobody reads it beside its own `stands`. `told`: others report it. `moved_on`: it is another version than the round read. */
  interface Watched { readonly rests_on?: readonly string[]; readonly to?: DueSubscription["to"]; readonly stands?: Standing; readonly until?: readonly string[]; readonly again?: true; readonly looked_after?: true; readonly told?: true; readonly moved_on?: boolean }
  const unreadHere = (kind: string) => assistantErrors.invalid(`The Assistant cannot read ${kind} here`, { key: "workbench.assistant.error.watch-unread", args: { kind } });
  const noneHere = () => assistantErrors.not_found("There is no such object to wait for", { key: "common.error.not-found" });

  async function thingToWatch(work: StoredWork, thing: WaitedThing, { id, plugin_id, revision }: WatchInput, given: readonly string[]): Promise<Watched> {
    if (id === undefined) throw assistantErrors.invalid(`A watch for ${thing.kind} needs its id`, { key: "workbench.assistant.error.watch-which", args: { kind: thing.title } });
    const stands = await thing.stands(work, id, plugin_id), { reads, views, may } = await access(work);
    if (!stands) throw noneHere();
    const rests_on = thing.unread ? undefined : readBy(findSubjectReaders(views, thing.kind, { plugin_id: stands.subject.plugin_uuid }), given);
    if (!may(stands.subject) || rests_on && !rests_on.length) throw unreadHere(thing.kind);
    const read = revision === undefined || stands.absent || thing.unread ? undefined : await readThing(reads!, views, workPartition(work), stands.subject, undefined, stands.subject.plugin_uuid);
    return { ...(rests_on ? { rests_on } : {}), stands, moved_on: !!read && read !== "gone" && read.revision !== revision, ...(thing.until ? { until: thing.until } : {}), ...(thing.again ? { again: true } : {}), ...(thing.looked_after ? { looked_after: true } : { told: true }) };
  }

  async function objectToWatch(work: StoredWork, { kind, id, plugin_id, revision }: WatchInput & { readonly kind: string }, given: readonly string[]): Promise<Watched> {
    const partition = workPartition(work), kinds = watchable(await ports.kinds(work)), { reads, views, may } = await access(work);
    const told = kinds.filter(one => one.kind === kind && (plugin_id === undefined || one.plugin_uuid === plugin_id));
    // One object of a plugin that does not say what changes is looked at by the platform, as long as somebody can read it.
    const owners = told.length || id === undefined ? told : findSubjectReaders(views, kind, plugin_id === undefined ? undefined : { plugin_id }).map(({ provider }) => ({ plugin_uuid: provider.plugin_id ?? provider.provider_id, owner: provider.title, kind }));
    if (owners.length !== 1) throw assistantErrors.invalid(`${owners.length ? "Several plugins have" : "Nobody tells of"} the kind ${kind}`, { key: owners.length ? "workbench.assistant.error.watch-whose" : "workbench.assistant.error.watch-kind",
      args: { kind, kinds: listArg([...new Set(owners.length ? owners.map(one => `${one.owner} (${one.plugin_uuid})`) : [...kinds, ...things].map(one => `${one.title} (${one.kind})`))].sort()) } });
    const { plugin_uuid } = owners[0]!, looked_after = told.length ? {} : { looked_after: true as const };
    const readers = findSubjectReaders(views, kind, { plugin_id: plugin_uuid }), rests_on = readBy(readers, given);
    if (!readBy(readers.filter(view => view.availability.available), given).length) throw unreadHere(kind);
    if (id === undefined) return { rests_on, to: { plugin_uuid, kind } };
    const subject = { plugin_uuid, kind, id }, found = may(subject) ? await readThing(reads!, views, partition, { kind, id }, undefined, plugin_uuid) : undefined;
    if (!found || found === "gone") throw noneHere();
    const last = due.last(partition, subject, work.work_id);
    return { rests_on, stands: { subject, title: found.title, revision: found.revision, ...(last && last.what !== "gone" && last.state !== undefined ? { state: last.state } : {}) }, moved_on: revision !== undefined && found.revision !== revision, ...looked_after };
  }

  return {
    /** Begins to watch, from when the round began: what came in since is looked at like what comes later. Refused for what cannot be watched, so that nobody waits for what will never be told. */
    async watch(work: StoredWork, input: WatchInput, beforeEffect: () => Promise<void>): Promise<{ change_id: string }> {
      const partition = workPartition(work), { waits_for, kind, id, plugin_id, states, revision } = input;
      if (!waits_for.trim() || (id ?? plugin_id) !== undefined && kind === undefined || (states ?? revision) !== undefined && id === undefined) throw assistantErrors.invalid("A watch needs what it is for, and a kind for one object", { key: "common.error.invalid" });
      const before = now().toISOString(), given = await ports.given(work);
      const watched = kind === undefined ? undefined : await (thingOf(kind) ? thingToWatch(work, thingOf(kind)!, input, given) : objectToWatch(work, { ...input, kind }, given));
      const until = states ?? watched?.until, stands = watched?.stands, rests_on = watched ? watched.rests_on : readBy((await access(work)).views.filter(({ action }) => isSubjectReader(action)), given);
      // It would be waited for to come to stand there once more.
      if (until && !watched?.again && stands && !stands.absent && until.includes(stands.state ?? "")) throw assistantErrors.invalid("It stands there already", { key: "workbench.assistant.error.watch-there", args: { title: stands.title } });
      if (rests_on && !rests_on.length) throw assistantErrors.scope("The Assistant can read nothing of this project", { key: "common.error.forbidden" });
      await beforeEffect();
      let since: DueSubscription["since"] = { at: store.rounds(work.work_id, 1).at(-1)?.started_at ?? before };
      if (stands) {
        // As it was read: only what happens from here on is news. Another version by now: what happened since that one, also before this round began.
        since = watched.moved_on ? { revision: revision! } : undefined;
        // Nobody else told how it stands, or nobody did so far: that is no news. One that is told of by its owner may have been told of since it was looked at.
        if (watched.looked_after || watched.told && !due.last(partition, stands.subject, work.work_id)) tell(partition, stands, false);
        else if (watched.told) since ??= { at: before };
      }
      const change_id = randomUUID(), to: DueSubscription["to"] = stands?.subject ?? watched?.to ?? "project";
      records.add({ change_id, work_id: work.work_id, created_at: now().toISOString(), waits_for, to, ...(stands ? { title: stands.title } : {}), ...(until?.length ? { states: [...until] } : {}), ...(watched?.looked_after ? { looked_after: true } : {}), given, pending: [], declined: [] });
      for (const name of rests_on ?? []) ports.rests_on.keep(change_id, work, name);
      due.subscribe(partition, change_id, { to, ...(since ? { since } : {}), not_of: work.work_id, ...QUIET });
      return { change_id };
    },

    /** Looks once at each thing that is waited for and that nobody reports, and tells the register how it stands. */
    async lookAfter(signal?: AbortSignal): Promise<void> {
      for (const wait of records.all()) {
        const work = wait.looked_after && !wait.answer ? workOf(wait.work_id) : undefined, { to } = wait;
        if (signal?.aborted || stopped.signal.aborted) return;
        if (!work || !isOne(to) || ports.paused(work)) continue;
        // Where it could not be looked at just now it stands as it did: the next look tells.
        const stands = await standsThere(work, to, wait).catch(error => { if (!stopped.signal.aborted) failures.failed(wait.work_id, error); return undefined; });
        if (stands) tell(workPartition(work), stands);
      }
    },

    /** What a round that goes on from these may do at most: what every round that began one of them could. */
    givenTo: (changeIds: readonly string[]): ReadonlySet<string> => changeIds.map(id => new Set(records.get(id)?.given)).reduce((both, one) => new Set([...both].filter(key => one.has(key)))),

    /** What has come of what this conversation waits for, for the round that begins: which object it is, and never what is in it. */
    arrivedMaterial(work: StoredWork): AgentTextMaterial | undefined {
      const here = records.of(work.work_id).flatMap(({ waits_for, answer }) => {
        if (!answer) return [];
        const { subject: { kind, id }, title, state, at } = answer.object, of = { waited_for: waits_for, outcome: answer.outcome === "arrived" ? "here" : "deleted", at };
        return [ports.keptFromAi(work, answer.object.subject) ? { ...of, kept_from_ai: true } : { ...of, kind, id, ...(title ? { title } : {}), ...(state ? { state } : {}) }];
      });
      return here.length ? { material_id: "waits-here", title: "What came of what this conversation waited for", text: JSON.stringify(here) } : undefined;
    },

    /** What it waited for is here and the person holds back what runs by itself: asked about once more when that is over. */
    afterPause(work: StoredWork): void { due.register(workPartition(work), { entry_key: `${AFTER_PAUSE}${work.work_id}`, due_at: now().toISOString(), work: true }); },

    /** Its waits may stand otherwise: a round of it is over, or the person or the round gave one up. */
    soon,

    /** Takes up what was left when the Host stopped. */
    attach(): () => void {
      // What was due while the computer slept is not late for anybody here: it is done now.
      const off = due.attach({ due: onDue, missed: entries => { for (const { entry_key } of entries) {
        const wait = records.get(entry_key.replace(AGAIN, ""));
        if (entry_key.startsWith(AFTER_PAUSE)) pauseOver(entry_key); else if (wait) soon(wait.work_id);
      } } });
      for (const wait of records.all()) {
        const work = workOf(wait.work_id);
        if (!work) { ports.rests_on.drop(wait.change_id); records.drop(wait); continue; }
        // Said again as it is, which changes nothing where the register still has it.
        if (!wait.answer) due.subscribe(workPartition(work), wait.change_id, { to: wait.to, since: { at: wait.created_at }, not_of: wait.work_id, ...QUIET });
        soon(wait.work_id);
      }
      return off;
    },
    close(): void { stopped.abort(); for (const timer of gathering.values()) clearTimeout(timer); gathering.clear(); },
  };
}

