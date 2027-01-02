import type { AssistantArrival, AssistantWaitedChange, AssistantWaitedObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { ActionError, type ActionView, type ActionSubjectContext, findSubjectReaders, isSubjectReader, parseServiceSubjectId, platformErrorKind, SERVICE_REFUSAL_KEYS, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { DueEntryRecord, DueExpiredRecord, DueSubscription, ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { PluginDueEntry } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import type { AgentJudgment } from "@molis-ai/molis-work-service-agent-host";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { ARRIVED, ARRIVED_CANNOT_TELL, ARRIVED_NONE } from "./assistant-agent.js";
import { assistantErrors, serviceErrors, whenThere } from "./assistant-errors.js";
import { lookAtThing, type LookReads, readThing } from "./assistant-proactive-looks.js";
import { workPartition } from "./assistant-service-shared.js";
import { actionKey } from "./change-undos.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { type Heard, hearOf, type HearsFrom, type ServiceKind, type ServiceMessages, unsettled } from "./assistant-waited-messages.js";
import { PRESENT, type Standing, UNKNOWN, type WaitedThing } from "./assistant-waited-things.js";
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
/** What a service told of and refuses to show is asked for again after this long, later each time, and at least once a day; nothing is let go of. */
const UNSHOWN_MS = 60 * 60_000, UNSHOWN_MOST_MS = 24 * 3_600_000;
/** Watches whose changes are handed over at about the same time are looked at together. */
const GATHER_MS = 1_000;
/** What one judgment is given; the rest goes into the next one. */
const AT_ONCE = 20;
/** How many that were not it are kept for the person to look through. */
const DECLINED_KEPT = 50;
/** So long the person may still have it wait again for what they just gave up (`putBack`), as it stood. */
const LAID_DOWN_MS = 10 * 60_000;
const MODEL_AGAIN_MS = 60_000;
const AGAIN = "again:", AFTER_PAUSE = "after-pause:";

type Subject = ObjectChange["subject"];
/**
 * `refused`: a model would not be asked about it alone in an earlier look, `itself` where something else was judged for the same watch then. It is asked about after
 * all the others, once more: one bad answer is no reason to leave it to the person. `unshown`: the service told of it and does not show it to the account, so that it is not
 * looked at until that was granted what it lacks; or from when on it is asked for again, where only the service knows whether it would show it, and `times` how often it did not.
 * `title`: what it was called as it was read, for the person while nobody can tell whether it is the one.
 */
type Came = ObjectChange & { readonly refused?: "once" | "itself"; readonly unshown?: true | string; readonly times?: number; readonly title?: string };
export interface ChangeWaitObject { readonly subject: Subject; readonly title?: string; readonly what: ObjectChange["what"]; readonly state?: string; readonly at: string }
/** Why what changed has not been looked at yet: no text model is set up, the call did not succeed, or it cannot be read now. `cut_off`: nothing is heard of it until the person sees to the account. */
export type ChangeWaitProblem = "no_model" | "failed" | "unreadable" | "cut_off";

/** One thing a conversation waits for. */
export interface ChangeWait {
  readonly change_id: string;
  readonly work_id: string;
  readonly created_at: string;
  /** What has to be there, in the words of the round that waits: all it is judged by. */
  readonly waits_for: string;
  /** From when on what is new counts, where that is a time: since the round that waits began. Not where the version it read is older than that, nor for what the platform looks at itself where nothing tells what it read. */
  readonly waiting_since?: string;
  readonly to: DueSubscription["to"];
  /** What the one object is called, where it is one. */
  readonly title?: string;
  /** The owner's words for where the one object stands that end the wait, without a model. */
  readonly states?: readonly string[];
  /**
   * Nobody reports its changes, so the platform looks at it while it is waited for (`lookAfter`): how it stood as the wait began, or as it was last told to have changed
   * where what is in it is waited for. No version: that it changed since the wait began to count is known already. `untold`: where it stood could not be told then. `own`: that version is what
   * the conversation wrote itself, which is no news to it, whoever else tells of it; but what somebody else made of it before is, as long as it is not handed over yet (`told`).
   */
  readonly stood?: { readonly absent?: true; readonly revision?: string; readonly untold?: true; readonly own?: true; readonly told?: true };
  /** It is of an outside service: what the platform asks that for it (S-97), and how far it has heard. */
  readonly from?: HearsFrom;
  /** From when what was told of that counts as told: since the wait began, or since something told of it was let go of as it did not last. */
  readonly told_since?: string;
  /** It was not there as the wait began: that it goes away again is no end of it. */
  readonly yet_to_come?: true;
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
  /** `gone`: the one object was deleted, and will not come. `picked`: the person said that this is it. */
  readonly answer?: { readonly outcome: "arrived" | "gone"; readonly at: string; readonly object: ChangeWaitObject; readonly picked?: true };
}
/** What a round was told is here (`StoredRound.arrived`): which object it is, as the change register had it. */
export interface StoredArrival { readonly change_id: string; readonly subject: Subject; readonly title?: string; readonly what: AssistantArrival["what"]; readonly state?: string; readonly at: string; readonly picked?: true }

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
      const next = make(now), shown = ({ answer, problem, declined, from, pending }: ChangeWait) => JSON.stringify([answer, problem, declined, from?.stands?.state, from?.cut_off, problem ? pending.length : 0]);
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
    /** Tells the platform's register what became of a thing that nobody else reports, once for all that wait for it `since` then. */
    report(partitionId: string, change: { readonly subject: Subject; readonly gone?: true; readonly made?: true; readonly state?: string; readonly revision?: string; readonly since?: string }): void;
    attach(owner: { due(entry: DueEntryRecord): Promise<void>; missed(entries: readonly DueExpiredRecord[]): void }): () => void;
  };
  /** The project's own objects, as the person has them: which kinds tell of their changes. */
  kinds(work: StoredWork): Promise<readonly ActionView[]>;
  /** What can be waited for that no plugin lists. */
  readonly things: readonly WaitedThing[];
  /** What of outside services can be. */
  readonly services?: ServiceMessages;
  /** The person has to see to that account of a service for what it waits for, which they are told once (`service`); or that is over. */
  cutOff(work: StoredWork, connection_id: string, service: string | undefined): void;
  /** Whether the project is open and that plugin runs there just now: neither is started to look at something of it. */
  awake(work: StoredWork, plugin_uuid: string): boolean;
  /** Runs as work of the Host's own: for no request or call that happened to set it going, and not in the language of its page. */
  apart<T>(run: () => Promise<T>): Promise<T>;
  /** Reads without it counting as use of the project: a look each minute does not keep it awake. */
  quietly<T>(read: () => Promise<T>): Promise<T>;
  /** What the conversation wrote to files itself since then, with all it handed out: the digest of each file as it was left. */
  wrote(work: StoredWork, since: string): Promise<ReadonlySet<string>>;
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
   * person has `taken-back`, or which the conversation may not know of any more (`out-of-reach`), and they are told. Answers which of these were in one.
   */
  end(work: StoredWork, changeIds: ReadonlySet<string>, why: "deleted" | "taken-back" | "out-of-reach"): Promise<ReadonlySet<string>>;
  /** Has the work asked about once more whether it may go on from what is here. */
  goOn(work: StoredWork): void;
  /** How long changes that come together are gathered. */
  readonly gather_ms?: number;
}

export interface WatchInput { readonly waits_for: string; readonly kind?: string; readonly id?: string; readonly account?: string; readonly plugin_id?: string; readonly states?: readonly string[]; readonly revision?: string }

const keyOf = ({ plugin_uuid, kind, id }: Subject) => JSON.stringify([plugin_uuid, kind, id]);
/** The same change of the same object: changed once more, it is another. */
const same = (one: ObjectChange) => (other: ObjectChange): boolean => one.at === other.at && keyOf(one.subject) === keyOf(other.subject);
const objectOf = ({ subject, what, state, at }: ObjectChange, title?: string): ChangeWaitObject => ({ subject, ...(title ? { title } : {}), what, ...(state === undefined ? {} : { state }), at });
const nameOf = ({ capability_id, provider }: ActionView): string => actionKey({ capability_id, provider_id: provider.provider_id });
const isOne = (to: DueSubscription["to"]): to is Extract<DueSubscription["to"], object> & { readonly id: string } => to !== "project" && to.id !== undefined;
/** Each object once, as it last changed; one that is new since it was last looked at stays new. */
const kindOf = (kinds: readonly ServiceKind[], { plugin_uuid, kind }: { readonly plugin_uuid: string; readonly kind?: string }): ServiceKind | undefined => kinds.find(one => one.plugin_uuid === plugin_uuid && one.kind === kind);
const merged = (pending: readonly Came[], more: readonly ObjectChange[]): Came[] => {
  const all = new Map<string, Came>(pending.map(one => [keyOf(one.subject), one]));
  for (const one of more) {
    const key = keyOf(one.subject), before = all.get(key);
    all.delete(key);
    all.set(key, { ...one, ...(before?.what === "made" && one.what === "changed" ? { what: "made" as const } : {}), ...(before ? { more: true as const } : {}) });
  }
  return [...all.values()];
};

type Thing = { readonly key: string; readonly change: Came; readonly context: Pick<ActionSubjectContext, "title" | "content"> & { readonly no_text?: true } };
/** What one judgment is asked: of each wait which of its things it is, if any, and all of these things as material (S-13). */
export function arrivalAsk(waits: readonly { readonly waits_for: string; readonly waiting_since?: string | undefined; /** One object is waited for until it is so. */ readonly becomes: boolean; readonly among: readonly string[] }[], things: readonly Thing[]) {
  return {
    questions: Object.fromEntries(waits.map(({ waits_for, waiting_since, becomes, among }, at) => [`w${at + 1}`, { instructions: `${ARRIVED.body}\n${JSON.stringify({ waits_for, ...(waiting_since ? { waiting_since } : {}), ...(becomes ? { becomes } : {}), among })}`,
      options: { ...Object.fromEntries(among.map(key => [key, key])), none: ARRIVED_NONE.body, cannot_tell: ARRIVED_CANNOT_TELL.body } }])),
    material: JSON.stringify(Object.fromEntries(things.map(({ key, change, context }) => [key, { kind: change.subject.kind, happened: change.what === "made" ? "appeared" : "changed", at: change.at, ...(change.state ? { state: change.state } : {}), title: context.title, ...(context.no_text ? { no_text: true } : { text: context.content }) }]))),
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
  const queue = createKeyedQueue(), presses = createKeyedQueue(), gathering = new Map<string, ReturnType<typeof setTimeout>>(), stopped = new AbortController(), hearing = new Map<string, AbortController>();
  const serviceKinds = () => ports.services?.kinds() ?? [], serviceKind = (subject: Parameters<typeof kindOf>[1]) => kindOf(serviceKinds(), subject);
  /** What is read with one account of an outside service is read one after the other: some take few requests at once, and refuse the rest. `queued`: that may be a while later. */
  const asking_with = createKeyedQueue(), inTurn = <T>(subject: Subject, read: (queued: boolean) => Promise<T>): Promise<T> => { const account = serviceKind(subject) && parseServiceSubjectId(subject.id)?.account; return account ? asking_with.run(account, () => read(true)) : read(false); };
  const failures = repeatingFailure("assistant", "change_wait_not_looked_at"), by_itself = AsyncLocalStorage.snapshot();
  /** One object as the person is told of it: what it is called, and how they see it. */
  const named = ({ subject, title, at }: Pick<ChangeWaitObject, "subject" | "title" | "at">, kinds: readonly ServiceKind[]): AssistantWaitedObject => { const { kind, id } = subject, thing = thingOf(kind), opens = thing ? thing.opens : "read", icon = kindOf(kinds, subject)?.icon; return { kind, id, ...(title ? { title } : {}), ...(icon ? { icon } : {}), at, ...(opens ? { opens } : {}) }; };
  /** Where it stands in its service's own word; none where that has no word for it. */
  const stateWord = (of: ServiceKind | undefined, state: string | undefined): { readonly stands?: string } => { const stands = state === undefined ? undefined : of?.state_word?.(state); return stands === undefined ? {} : { stands }; };
  /** What the person gave up just now, by its wait, for as long as they may have it back; gone with this Host, and with any permission taken back meanwhile (S-27). */
  const laid_down = new Map<string, { readonly until: number; readonly ones: readonly { readonly wait: ChangeWait; readonly rests_on: readonly string[] }[] }>();
  /** What the person is having back just now: no step waits for it yet, and it is not let go of for that. */
  const coming_back = new Map<string, object>();
  /** When what came was last looked at only because a model is set up again, by its conversation. */
  const with_model = new Map<string, number>();
  const later = (ms: number) => new Date(now().getTime() + ms).toISOString();
  const workOf = (workId: string) => whenThere(() => store.get(ports.actorId, workId));

  /** Which kinds tell of each of their objects that is made, changed or deleted here. */
  const watchable = (views: readonly ActionView[]) => views.flatMap(view => (view.action.search_source?.kinds ?? []).filter(kind => kind.watchable)
    .map(({ kind, title }) => ({ plugin_uuid: view.provider.plugin_id ?? view.provider.provider_id, owner: view.provider.title, kind, title })));

  /** That wait hears with its account again, or is over: what they were told of that is, too, once it is so of them all. */
  const heardAgain = (work: StoredWork, { change_id, from }: ChangeWait): void => {
    if (from?.cut_off && !records.of(work.work_id).some(one => one.change_id !== change_id && one.from?.cut_off && one.from.connection_id === from.connection_id)) ports.cutOff(work, from.connection_id, undefined);
  };
  const notCut = ({ cut_off: _cut_off, ...from }: HearsFrom): HearsFrom => from;
  /** The person has to see to the account it hears with: told once for all that hear with it. */
  const cutOff = (work: StoredWork, { change_id, from }: ChangeWait, { service }: ServiceKind, cut_off: NonNullable<HearsFrom["cut_off"]>): void => {
    const told = records.of(work.work_id).some(one => one.from?.cut_off && one.from.connection_id === from!.connection_id);
    records.change(change_id, row => ({ ...row, problem: "cut_off", from: { ...row.from!, cut_off } }));
    if (!told) ports.cutOff(work, from!.connection_id, service);
  };
  const letGo = (work: StoredWork, wait: ChangeWait): void => {
    const partition = workPartition(work);
    heardAgain(work, wait);
    for (const key of [wait.change_id, `${AGAIN}${wait.change_id}`]) due.cancel(partition, key);
    ports.rests_on.drop(wait.change_id);
    records.drop(wait);
    // Nobody waits for it any more: what the service is being asked for it is broken off (C-09).
    hearing.get(wait.change_id)?.abort();
  };
  const answered = (wait: ChangeWait, partition: string, outcome: "arrived" | "gone", object: ChangeWaitObject, picked?: true): void => {
    records.change(wait.change_id, ({ problem: _problem, again_at: _again, tries: _tries, ...row }) => ({ ...row, pending: [], answer: { outcome, at: now().toISOString(), object, ...(picked ? { picked } : {}) } }));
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
      const reply = await judgment({ ...arrivalAsk(asking.map(wait => ({ waits_for: wait.waits_for, waiting_since: wait.waiting_since, becomes: isOne(wait.to), among: mine(wait).map(({ key }) => key) })), things), signal: stopped.signal,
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

  /**
   * Whether it stands otherwise than that wait has it, so that it is news to it. Where it is waited for to come somewhere, only once it is there: what it does before
   * then is nobody's concern.
   */
  const moved = ({ stood, states }: ChangeWait, { absent, state, revision }: Standing): boolean => absent ? !stood?.absent
    : (!states || state === undefined || states.includes(state)) && (!!stood?.absent || revision !== stood?.revision);
  /** What this conversation, or what it handed out, left there itself. */
  const itsOwn = async (work: StoredWork, since: string, stands: Standing): Promise<boolean> => {
    const wrote = stands.digest && await ports.wrote(work, since), digest = wrote?.size ? await stands.digest!() : undefined;
    return digest !== undefined && wrote!.has(digest);
  };
  /** What was told of it did not last, and nothing has come: told once more where it comes again. */
  const letPass = (wait: ChangeWait): void => { looked(wait, wait.pending); records.change(wait.change_id, row => ({ ...row, told_since: now().toISOString() })); };

  /** What was told last of the one object it waits for, by whoever did that: its own wait does not hear of what the conversation did. */
  const standsNow = (wait: ChangeWait, partition: string) => isOne(wait.to) ? due.last(partition, { plugin_uuid: wait.to.plugin_uuid, kind: wait.to.kind, id: wait.to.id }, wait.work_id) : undefined;

  /** What can be told without a model: the one object is gone, or stands where it is waited for. `there`: as it was just looked at. Answers what is left to be judged. */
  function plain(wait: ChangeWait, partition: string, there?: Standing): ChangeWait | undefined {
    const heard = isOne(wait.to) ? wait.pending.at(-1) : undefined;
    if (!heard) return wait;
    // Where it stands by now, also where this conversation put it there itself meanwhile.
    const last: ObjectChange = there ? { subject: heard.subject, what: there.absent ? "gone" : heard.what === "made" ? "made" : "changed", ...(there.state === undefined ? {} : { state: there.state }), at: heard.at } : standsNow(wait, partition) ?? heard;
    // Gone again before it was taken up, or told of for another conversation that has waited longer: nothing has come.
    if (there && (there.absent ? wait.yet_to_come : wait.states && thingOf(there.subject.kind) && !moved(wait, there))) { letPass(wait); return undefined; }
    if (last.what === "gone") { answered(wait, partition, "gone", objectOf(last, wait.title)); return undefined; }
    if (!wait.states?.length || last.state === undefined) return wait;
    if (wait.states.includes(last.state)) answered(wait, partition, "arrived", objectOf(last, wait.title));
    else looked(wait, wait.pending, [objectOf(last, wait.title)]);
    return undefined;
  }

  /** The service told of it, and does not show it to this account. */
  const hides = async (work: StoredWork, subject: Subject): Promise<boolean> => {
    const of = serviceKind(subject), account = parseServiceSubjectId(subject.id)?.account;
    if (!of?.private_scopes || !account || ports.keptFromAi(work, subject)) return false;
    return await shown(work, of, account).then(() => false, (error: unknown) => (error as { code?: unknown }).code === "service.scope_required");
  };

  /** What an object says now, as `lookAtThing`; `refused`: the service refuses it to this account. That may be so of one message (a group that the account's app is not in) where all else is shown. */
  const thingNow = (reads: LookReads, views: readonly ActionView[], partition: string, subject: Subject): Promise<Awaited<ReturnType<typeof lookAtThing>> | "refused"> =>
    lookAtThing(reads, views, partition, subject, stopped.signal, subject.plugin_uuid, serviceKind(subject) ? true : undefined).catch((error: unknown) => {
      const { code } = error as { code?: unknown };
      if (code === "service.forbidden" || code === "service.scope_required") return "refused";
      if (typeof code === "string" && code.startsWith("service.")) return undefined;
      throw error;
    });

  async function look(workId: string): Promise<void> {
    const kept = records.of(workId);
    if (!kept.length || stopped.signal.aborted) return;
    const work = workOf(workId);
    // A work that is gone took its rows along; one put away or stopped has none of its waits left.
    if (!work) return;
    const partition = workPartition(work), paused = ports.paused(work), came = !paused && kept.some(({ answer, pending, from }) => !answer && pending.length && !unsettled(from)) ? await access(work) : undefined;
    const { open, waiting, under_way } = await ports.standing(work), at = now().toISOString(), due_now: ChangeWait[] = [], own_end = new Map<string, ObjectChange>(), taken_back = new Set<string>(), out_of_reach = new Set<string>();
    for (const wait of kept) {
      // The round that began it may still come to wait for it, and the one that goes on from it is told of it.
      if (!open.has(wait.change_id)) { if (!under_way && !coming_back.has(wait.change_id)) letGo(work, wait); continue; }
      if (!waiting.has(wait.change_id) || wait.answer) continue;
      // Giving it again does not bring the wait back.
      if (!(isOne(wait.to) && thingOf(wait.to.kind)?.unread) && !ports.rests_on.of(wait.change_id).length) { taken_back.add(wait.change_id); continue; }
      // One the conversation deleted itself never comes, and nobody has to tell it so, unless it waits for something else along with it.
      const now_stands = wait.stood ? undefined : standsNow(wait, partition);
      if (now_stands?.what === "gone" && now_stands.own) { own_end.set(wait.change_id, now_stands); continue; }
      if (wait.pending.every(one => one.unshown)) continue;
      // An entry of a work's own is held back until the pause is over, and falls due then.
      if (paused) { remind(wait, partition, at); continue; }
      if (!came) continue;
      // Taken up once the service was asked again (`hear`).
      if (unsettled(wait.from)) continue;
      // Where the one object stands is told only to who may read it.
      if (isOne(wait.to) && ports.keptFromAi(work, wait.to)) { out_of_reach.add(wait.change_id); continue; }
      if (isOne(wait.to) && !came.may(wait.to, wait)) { if (wait.again_at && wait.again_at > at) remind(wait, partition, wait.again_at); else again(wait, partition, "unreadable"); continue; }
      // Asked once more where it stands: whether the conversation may know of it is settled by that, and another one may have it otherwise.
      const there = wait.stood && isOne(wait.to) ? await standsThere(work, wait.to, !wait.states).catch(() => undefined) : undefined;
      if (there === "out-of-reach") { out_of_reach.add(wait.change_id); continue; }
      if (wait.stood && !there) { again(wait, partition, "unreadable"); continue; }
      // Told for another conversation that waits for it: this one wrote it itself, and nobody else did anything to it before.
      if (there && !there.absent && !wait.states && wait.pending.every(({ more, revision }) => !more && revision === there.revision) && await itsOwn(work, wait.created_at, there)) { letPass(wait); continue; }
      const left = plain(wait, partition, there);
      if (left?.again_at && left.again_at > at) remind(left, partition, left.again_at);
      else if (left) due_now.push(left);
    }
    if (own_end.size) {
      const over = await ports.end(work, new Set(own_end.keys()), "deleted");
      for (const wait of kept) { const gone = own_end.get(wait.change_id); if (gone && !over.has(wait.change_id)) answered(wait, partition, "gone", objectOf(gone, wait.title)); }
    }
    if (taken_back.size) await ports.end(work, taken_back, "taken-back");
    if (out_of_reach.size) await ports.end(work, out_of_reach, "out-of-reach");
    if (!due_now.length) return;
    const ids = new Set(due_now.map(({ change_id }) => change_id)), left = () => records.of(workId).filter(wait => ids.has(wait.change_id) && !wait.answer);
    const changes = [...new Map(due_now.flatMap(({ pending }) => pending).filter(one => !one.unshown).map(one => [`${keyOf(one.subject)} ${one.at}`, one])).values()].sort((a, b) => Number(!!a.refused) - Number(!!b.refused) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), so_far: SoFar = { worked: new Set(), told: new Set(), alone: new Map() };
    /** What the service does not show to the account. */
    const hidden: ObjectChange[] = [], withheld: ObjectChange[] = [];
    /** Nothing at all could be asked about for it: that is how the model is set up, or its own words, and not the things. */
    const failed = ({ change_id }: ChangeWait) => so_far.alone.has(change_id) && !so_far.worked.has(change_id);
    /** What is left of these is looked at later. After a "no" nothing is asked for a while, whatever else there is still to look at. */
    const later_on = (problem?: ChangeWaitProblem) => {
      for (const wait of left()) {
        const told = so_far.told.has(wait.change_id), why = (wait.pending.some(one => !one.unshown) ? problem : undefined) ?? (so_far.alone.has(wait.change_id) && wait.pending.some(({ refused }) => refused) ? "failed" : wait.pending.some(one => !one.unshown && changes.some(same(one))) ? "unreadable" : undefined);
        if (told || why) again(wait, partition, why, told ? NOT_AGAIN_MS : undefined);
        else records.change(wait.change_id, ({ problem, tries: _tries, ...row }) => ({ ...row, ...(problem === "cut_off" ? { problem } : {}) }));
      }
    };
    try {
      const judgment = ports.judge(work);
      for (let from = 0; from < changes.length; from += AT_ONCE) {
        const batch = changes.slice(from, from + AT_ONCE).filter(change => (judgment || change.title === undefined) && left().some(wait => wait.pending.some(same(change))));
        if (!batch.length) continue;
        const { reads, views, unreadable, readsOf } = await access(work), things: Thing[] = [], gone: ObjectChange[] = [], nobodys: ObjectChange[] = [];
        for (const [index, { change, context }] of (await Promise.all(batch.map(async change => ({ change, context: change.what === "gone" || ports.keptFromAi(work, change.subject) ? "gone" as const
          : reads && await inTurn(change.subject, async queued => {
            // Given up meanwhile: no more is asked of the service for it (C-09).
            const still = queued ? (await ports.standing(work)).waiting : undefined;
            return left().some(wait => (!still || still.has(wait.change_id)) && wait.pending.some(same(change)) && readsOf(change.subject, wait).length) && await thingNow(reads, views, partition, change.subject);
          }) })))).entries()) {
          if (context === "refused") withheld.push(change);
          else if (context === "gone" && change.what !== "gone" && await hides(work, change.subject)) hidden.push(change);
          else if (context === "gone") gone.push(change);
          else if (context === "no-text") things.push({ key: `t${from + index + 1}`, change, context: { title: left().find(wait => wait.pending.some(same(change)))?.title ?? "", content: "", no_text: true } });
          else if (context) things.push({ key: `t${from + index + 1}`, change, context });
          else if (unreadable(change.subject)) nobodys.push(change);
        }
        for (const wait of left()) {
          const one = wait.from && wait.pending.find(one => hidden.some(same(one)) || withheld.some(same(one)));
          if (!one) continue;
          records.change(wait.change_id, row => ({ ...row, pending: row.pending.map(one => {
            if (hidden.some(same(one))) return { ...one, unshown: true };
            if (!withheld.some(same(one))) return one;
            const times = (one.times ?? 0) + 1;
            return { ...one, unshown: later(Math.min(UNSHOWN_MS * 2 ** (times - 1), UNSHOWN_MOST_MS)), times };
          }) }));
          cutOff(work, wait, serviceKind(one.subject)!, "thing");
        }
        // What was deleted since, or is kept from AI, is nothing that came; nor, where anything in the project may be it, what nobody here can read.
        // Nor what the wait does not read, though somebody does.
        for (const wait of left()) {
          const not_its = batch.filter(({ subject }) => !unreadable(subject) && !readsOf(subject, wait).length), nothing = [...gone, ...wait.to === "project" ? [...nobodys, ...not_its] : []];
          if (nothing.length) looked(wait, nothing);
        }
        // Nobody may be able to tell of them: the person then has them by name.
        for (const wait of left()) if (wait.pending.some(one => one.title === undefined && things.some(({ change }) => same(change)(one)))) records.change(wait.change_id, row => ({ ...row, pending: row.pending.map(one => { const title = things.find(({ change }) => same(change)(one))?.context.title; return title ? { ...one, title } : one; }) }));
        // What the wait rests on reads none of its kind just now, though something else does (its plugin reads it by another name since): it is not asked about.
        if (things.length && judgment) await judge(work, judgment, left().map(wait => ({ ...wait, pending: changes.filter(one => wait.pending.some(same(one)) && readsOf(one.subject, wait).length) })), things, so_far);
      }
      for (const id of ids) {
        const wait = records.get(id);
        if (wait?.from?.cut_off !== "thing" || wait.pending.some(one => one.unshown)) continue;
        heardAgain(work, wait);
        records.change(id, ({ problem: _problem, ...row }) => ({ ...row, from: notCut(row.from!) }));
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
      later_on(judgment ? undefined : "no_model");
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
      // Often asked for in a call that is over by then, such as the person's stop of a reply, whose authority would refuse all that is done here.
      void by_itself(() => ports.apart(() => queue.run(workId, () => look(workId)))).catch(error => {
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
    // What is told of only while somebody waits for it is nothing that came for who waits for anything in the project; nor what came with another account.
    const changes = [...change?.changes ?? [], ...unknown].filter(({ subject, revision }) => isOne(wait.to) ? !(wait.stood?.own && !wait.stood.told && revision !== undefined && revision === wait.stood.revision) : (wait.from ? parseServiceSubjectId(subject.id)?.account === wait.from.connection_id : !thingOf(subject.kind) && !serviceKind(subject)))
      // One that was had back hears once more of what came shortly before it was given up: what was looked at of that is settled.
      .filter(one => !wait.declined.some(({ subject, at }) => at === one.at && keyOf(subject) === keyOf(one.subject)));
    if (changes.length || change && wait.stood?.told) records.change(wait.change_id, ({ stood, ...row }) => { const { told: _told, ...now_stood } = stood ?? {}; return { ...row, ...(stood ? { stood: change ? now_stood : stood } : {}), pending: merged(row.pending, changes) }; });
    soon(wait.work_id);
  };

  /**
   * How one thing stands that the platform looks at itself, as far as this conversation may know. A file, a task and another tool's session are looked at where they are
   * kept: no project is opened for that and no plugin started.
   */
  async function standsThere(work: StoredWork, subject: Subject, to_read: boolean): Promise<Standing | "out-of-reach" | undefined> {
    if (ports.keptFromAi(work, subject)) return "out-of-reach";
    const thing = thingOf(subject.kind);
    if (thing) {
      try { return await thing.stands(work, subject.id, { plugin_id: subject.plugin_uuid, to_read }); }
      catch (error) {
        const why = error instanceof ActionError ? error.kind ?? platformErrorKind(error.code) : undefined;
        if (why === "forbidden" || why === "not_found") return "out-of-reach";
        throw error;
      }
    }
    if (!ports.awake(work, subject.plugin_uuid)) return undefined;
    return ports.quietly(async () => {
      const { reads, views } = await access(work), found = reads && await readThing(reads, views, workPartition(work), subject, stopped.signal, subject.plugin_uuid);
      return !found ? undefined : found === "gone" ? { subject, title: "", absent: true as const } : { subject, title: found.title, revision: found.revision };
    });
  }

  /** Looks once at each thing that is waited for and that nobody reports, and tells the register what became of it. `only`: of that thing, or of what that work waits for. */
  async function lookAfter({ signal, subject, work_id }: { readonly signal?: AbortSignal; readonly subject?: Subject; readonly work_id?: string } = {}): Promise<void> {
    for (let wait of records.all()) {
      const { to, change_id } = wait;
      if (signal?.aborted || stopped.signal.aborted) return;
      if (!wait.stood || wait.answer || !isOne(to) || subject && keyOf(subject) !== keyOf(to) || work_id !== undefined && wait.work_id !== work_id) continue;
      const work = workOf(wait.work_id);
      if (!work || ports.paused(work)) continue;
      try {
        // What it was to be read with was taken back: that it is over is told from there (`look`).
        if (!thingOf(to.kind)?.unread && !ports.rests_on.of(change_id).length) continue;
        const stands = await standsThere(work, to, !wait.states);
        if (stands === "out-of-reach") { await ports.end(work, new Set([change_id]), stands); continue; }
        if (!stands) { if (thingOf(to.kind)) records.change(change_id, row => ({ ...row, problem: "unreadable" })); continue; }
        if (wait.problem === "unreadable" && !wait.pending.length) records.change(change_id, ({ problem: _problem, ...row }) => row);
        // Now it can be told: at work, the next time it comes there is the one that is waited for, whatever was said before.
        if (wait.stood.untold && stands.state !== UNKNOWN) {
          const { untold: _untold, ...stood } = wait.stood;
          wait = { ...wait, stood: stands.state === thingOf(to.kind)?.again ? {} : stood };
          records.change(change_id, row => ({ ...row, stood: wait.stood! }));
        }
        if (!moved(wait, stands)) continue;
        const now_stood: ChangeWait["stood"] = stands.absent ? { absent: true } : stands.revision === undefined ? {} : { revision: stands.revision };
        const tells = stands.absent ? !wait.yet_to_come : wait.states || !await itsOwn(work, wait.created_at, stands);
        if (tells) due.report(workPartition(work), { subject: stands.subject, since: wait.told_since ?? wait.created_at,
          ...(stands.absent ? { gone: true } : { ...(wait.stood!.absent ? { made: true } : {}), ...(stands.state === undefined ? {} : { state: stands.state }), ...(stands.revision === undefined ? {} : { revision: stands.revision }) }) });
        if (!wait.states) records.change(change_id, row => ({ ...row, stood: { ...now_stood, ...(tells ? { told: true } : { own: true, ...(row.stood?.told ? { told: true } : {}) }) }, ...(tells ? {} : { told_since: now().toISOString() }) }));
      } catch (error) {
        if (stopped.signal.aborted) return;
        // It stands as it did, as far as anybody knows: the next look tells.
        failures.failed(wait.work_id, error);
        records.change(change_id, row => ({ ...row, problem: "unreadable" }));
      }
    }
  }

  /** Tells the register what the service said became of its things, for who waits in that project. */
  const tell = (work: StoredWork, { plugin_uuid, kind }: ServiceKind, { from: { connection_id }, messages }: Heard): void => {
    for (const { id, what, state, revision } of messages) due.report(workPartition(work), { subject: { plugin_uuid, kind, id: serviceSubjectId(connection_id, id) }, revision, ...(what === "gone" ? { gone: true } : what ? { made: true } : {}), ...(state === undefined ? {} : { state }) });
  };
  async function hear(wait: ChangeWait, signal: AbortSignal | undefined): Promise<void> {
    const { change_id, from, to } = wait, work = workOf(wait.work_id);
    // Held back by the person, or what it was to be read with was taken back: the service is not asked.
    if (!from || to === "project" || !work || ports.paused(work) || !ports.rests_on.of(change_id).length) return;
    const over = new AbortController(), asking = AbortSignal.any([over.signal, stopped.signal, ...(signal ? [signal] : [])]);
    const of = serviceKind(to), later = () => records.change(change_id, row => ({ ...row, problem: row.from?.cut_off ? "cut_off" : "unreadable" }));
    // Its plugin is gone, or says nothing of that kind any more.
    if (!of) { later(); return; }
    hearing.set(change_id, over);
    try {
      const heard = await hearOf(ports.services!, work, of, from, change_id, now, asking);
      // Taken back or held back meanwhile: nothing of it is told, and what is still waited for is heard from there the next time.
      if (!records.get(change_id) || ports.paused(work) || !ports.rests_on.of(change_id).length) return;
      // That it is not there for this account may be all the service says of what it does not show to it: it is asked from there again once it was granted what it lacks.
      const gone = heard.messages.find(({ what }) => what === "gone"), kept_back = !!gone && await hides(work, { plugin_uuid: of.plugin_uuid, kind: of.kind, id: serviceSubjectId(from.connection_id, gone.id) });
      if (asking.aborted) return;
      tell(work, of, kept_back ? { ...heard, messages: heard.messages.filter(({ what }) => what !== "gone") } : heard);
      if (kept_back) { if (records.get(change_id)?.from?.cut_off !== "thing") cutOff(work, records.get(change_id) ?? wait, of, "thing"); return; }
      // A look may have found meanwhile that something is not shown: that stays said.
      records.change(change_id, row => ({ ...row, from: { ...notCut(heard.from), ...(row.from?.cut_off ? { cut_off: row.from.cut_off } : {}) } }));
      const { from: now_from, pending } = records.get(change_id)!, unshown = pending.filter(one => one.unshown);
      if (heard.failed === "needs_auth") cutOff(work, wait, of, "account");
      else if (heard.failed === "network" || heard.failed === "provider" || heard.failed === "configuration") later();
      else if (!heard.failed && now_from!.cut_off && (now_from!.cut_off === "account" || !pending.some(one => one.unshown || one.times))) {
        heardAgain(work, records.get(change_id)!);
        records.change(change_id, ({ problem, ...row }) => ({ ...row, from: notCut(row.from!), ...(problem && problem !== "cut_off" && (problem !== "unreadable" || row.pending.length) ? { problem } : {}) }));
      }
      else if (!heard.failed && !now_from!.cut_off) records.change(change_id, ({ problem, ...row }) => ({ ...row, ...(problem && (problem !== "unreadable" || row.pending.length) ? { problem } : {}) }));
      if (unsettled(from) && !unsettled(now_from) && pending.length) soon(work.work_id);
      // What was not shown to the account may be now: it is looked at again at once.
      const still = await Promise.all(unshown.map(async one => typeof one.unshown === "string" && one.unshown > now().toISOString() || await hides(work, one.subject))), shown_now = unshown.filter((_one, n) => !still[n]);
      if (shown_now.length) {
        // Asked for once more on the chance, it waits its turn after a "no" like all else.
        const granted = shown_now.some(({ unshown }) => unshown === true);
        records.change(change_id, ({ again_at, ...row }) => ({ ...row, ...(again_at && !granted ? { again_at } : {}), pending: row.pending.map(one => { const { unshown: _unshown, ...came } = one; return shown_now.some(same(one)) ? came : one; }) }));
        soon(work.work_id);
      } else if (unshown.length && !records.get(change_id)!.from!.cut_off) cutOff(work, wait, of, "thing");
      failures.worked(change_id);
    } catch (error) {
      if (asking.aborted) return;
      const { code, kind } = error as { code?: unknown; kind?: unknown };
      // It was signed in anew, or let go of, while the service was asked: the next time tells.
      if (code === "connector.source_pull.connection_changed" || code === "connector.request.changed") return;
      if (typeof code === "string" && code.startsWith("service.")) { cutOff(work, wait, of, "account"); return; }
      // This conversation is to use another account now.
      if (kind === "forbidden") { await ports.end(work, new Set([change_id]), "out-of-reach"); return; }
      failures.failed(change_id, error);
      later();
    } finally { hearing.delete(change_id); }
  }
  /** Asks the outside services what is new of what is waited for there, each account on its own, and not at all where nothing is. */
  async function hearServices({ signal }: { readonly signal?: AbortSignal } = {}): Promise<void> {
    const accounts = new Map<string, ChangeWait[]>();
    for (const wait of records.all()) if (wait.from && !wait.answer) accounts.set(wait.from.connection_id, [...accounts.get(wait.from.connection_id) ?? [], wait]);
    await Promise.all([...accounts.values()].map(async waits => { for (const wait of waits) if (!signal?.aborted && !stopped.signal.aborted) await hear(wait, signal); }));
  }

  /** Which of these the round was given, by name. */
  const readBy = (some: readonly ActionView[], given: readonly string[]): readonly string[] => some.map(nameOf).filter(name => given.includes(name));
  /**
   * What a watch is for. `rests_on`: what the round reads it with; none where nobody reads it beside its own `stands`. `stood`: nobody reports it, and that is how the round
   * has it. `moved_on`: it is another version than the round read. `unseen`: the round did not say which it read, and nothing tells whether it changed since. `heard`: what
   * the service said as it was asked first.
   */
  interface Watched { readonly rests_on?: readonly string[]; readonly to?: DueSubscription["to"]; readonly stands?: Standing; readonly until?: readonly string[]; readonly stood?: ChangeWait["stood"]; readonly moved_on?: boolean; readonly unseen?: boolean; readonly heard?: readonly [ServiceKind, Heard] }
  const unreadHere = (kind: string) => assistantErrors.invalid(`The Assistant cannot read ${kind} here`, { key: "workbench.assistant.error.watch-unread", args: { kind } });
  const stateNone = (title: string, states: readonly string[]) => assistantErrors.invalid(`${title} has no such state`, { key: "workbench.assistant.error.watch-state", args: { title, state: listArg([...states]) } });
  const whichOne = (kind: string) => assistantErrors.invalid(`A watch for ${kind} needs its id`, { key: "workbench.assistant.error.watch-which", args: { kind } });
  const whose = (kind: string, owners: readonly string[]) => assistantErrors.invalid(`Several plugins have the kind ${kind}`, { key: "workbench.assistant.error.watch-whose", args: { kind, kinds: listArg([...new Set(owners)].sort()) } });
  const noneHere = () => assistantErrors.not_found("There is no such object to wait for", { key: "common.error.not-found" });

  async function thingToWatch(work: StoredWork, thing: WaitedThing, { kind, id, plugin_id, states, revision }: WatchInput & { readonly kind: string }, given: readonly string[], began: string): Promise<Watched> {
    if (id === undefined) throw whichOne(kind);
    const folder = store.rounds(work.work_id, 1).at(-1)?.folder?.workspace_id;
    const stands = await thing.stands(work, id, { ...(plugin_id === undefined ? {} : { plugin_id }), asked: folder === undefined ? {} : { folder } });
    if (!stands) throw noneHere();
    if (!thing.ends && states?.some(one => one !== PRESENT)) throw stateNone(stands.title, [PRESENT]);
    const { reads, views, may } = await access(work), rests_on = thing.unread ? undefined : readBy(findSubjectReaders(views, kind, { plugin_id: stands.subject.plugin_uuid }), given);
    if (!may(stands.subject) || rests_on && !rests_on.length) throw unreadHere(kind);
    /** What is in it counts, and it is another by now than the round has it: it was read as another version, or changed since the round began by somebody else. */
    const otherwise = async () => {
      if (revision === undefined) return stands.changed_at !== undefined && stands.changed_at >= began && !await itsOwn(work, began, stands);
      const read = await readThing(reads!, views, workPartition(work), stands.subject, undefined, stands.subject.plugin_uuid);
      return !!read && read !== "gone" && read.revision !== revision;
    };
    /** Of a count the round may have less. */
    const count = thing.again && /^\d+$/u.test(revision ?? "") && Number(revision) < Number(stands.revision) ? revision : stands.revision;
    return { ...(rests_on ? { rests_on } : {}), stands, ...(thing.ends ? { until: thing.ends } : states ? { until: states } : {}),
      stood: stands.absent ? { absent: true } : thing.again && stands.state === thing.again || !thing.ends && await otherwise() ? {} : { ...(count === undefined ? {} : { revision: count }), ...(thing.again && stands.state === UNKNOWN ? { untold: true as const } : {}) } };
  }

  /** Refused where that account lacks what it takes to be shown what is not open to everybody: the service only says that there is none. */
  const shown = async (work: StoredWork, of: ServiceKind, account: string): Promise<void> => {
    if (of.private_scopes) await ports.services!.account(work, { ...of, use: { ...of.use, scopes: [...of.use.scopes ?? [], ...of.private_scopes] } }, account);
  };
  /** One thing of an outside service, or whatever of its kind the account is told of from when the round began. */
  async function messagesToWatch(work: StoredWork, of: ServiceKind, { id, account, states, revision }: WatchInput, given: readonly string[], began: string, change_id: string, signal: AbortSignal | undefined): Promise<Watched> {
    const { plugin_uuid, integration_id, kind, target } = of, { reads, views, may } = await access(work), readers = findSubjectReaders(views, kind, { plugin_id: plugin_uuid }), rests_on = readBy(readers, given);
    if (!readBy(readers.filter(view => view.availability.available), given).length) throw unreadHere(kind);
    if (id === undefined && target) throw whichOne(kind);
    const named = id === undefined ? undefined : parseServiceSubjectId(id), name = named?.name ?? id;
    if (named && account !== undefined && account !== named.account) throw noneHere();
    const connection_id = await ports.services!.account(work, of, named?.account ?? account), subject = name === undefined ? undefined : { plugin_uuid, kind, id: serviceSubjectId(connection_id, name) };
    if (states && !states.every(one => of.states?.includes(one))) throw stateNone(name ?? kind, of.states ?? []);
    // The service before the thing itself: what comes between the two is heard of next time.
    const heard = await hearOf(ports.services!, work, of, { integration_id, connection_id, ...(target ? { target: name! } : {}), cursor: null, first: true, since: began, began }, change_id, now, AbortSignal.any([stopped.signal, ...(signal ? [signal] : [])])), { failed } = heard;
    // Its plugin did not ask for it: that is no name of such a thing, as its reader says too, or the request was not let out.
    if (failed === "configuration" && subject && may(subject) && await readThing(reads!, views, workPartition(work), subject, undefined, plugin_uuid).catch(() => undefined) === "gone") throw noneHere();
    // The account may be as good as ever and only not be shown this one: what reads it says so.
    if (failed === "needs_auth" && subject && may(subject)) await readThing(reads!, views, workPartition(work), subject, undefined, plugin_uuid, true);
    // Nobody is left to wait for what is not heard of.
    if (failed) throw failed === "needs_auth" ? serviceErrors.reauth_required("The account has to be connected again", { key: SERVICE_REFUSAL_KEYS.reauth_required }) : failed === "rate_limited" ? serviceErrors.rate_limited("The service takes no more requests now", { key: SERVICE_REFUSAL_KEYS.rate_limited }) : serviceErrors.upstream("The service cannot be asked now", { key: SERVICE_REFUSAL_KEYS.upstream });
    const there = subject && may(subject) ? await readThing(reads!, views, workPartition(work), subject, undefined, plugin_uuid) : undefined, found = there === "gone" ? undefined : there;
    if (subject && !found) {
      // It may be there for an account that was granted more: that is asked for then, as for any call that needs it.
      if (there === "gone") await shown(work, of, connection_id);
      throw noneHere();
    }
    if (!subject || !found) return { rests_on, to: { plugin_uuid, kind }, heard: [of, heard] };
    // What the round read as it stands now is not news to it.
    const read = revision !== undefined && found.revision === revision;
    return { rests_on, stands: { subject, title: found.title, revision: found.revision, ...(heard.from.stands ? { state: heard.from.stands.state } : {}) }, moved_on: revision !== undefined && !read && !states, heard: [of, read ? { ...heard, messages: [] } : heard] };
  }

  async function objectToWatch(work: StoredWork, { kind, id, plugin_id, revision }: WatchInput & { readonly kind: string }, given: readonly string[]): Promise<Watched> {
    const partition = workPartition(work), kinds = watchable(await ports.kinds(work)), { reads, views, may } = await access(work);
    const told = kinds.filter(one => one.kind === kind && (plugin_id === undefined || one.plugin_uuid === plugin_id));
    // One object of a plugin that does not say what changes is looked at by the platform, as long as somebody can read it. Of an outside service only what it declares is waited for (S-97).
    const owners = told.length || id === undefined ? told : findSubjectReaders(views, kind, plugin_id === undefined ? undefined : { plugin_id }).filter(({ action }) => !action.account).map(({ provider }) => ({ plugin_uuid: provider.plugin_id ?? provider.provider_id, owner: provider.title, kind }));
    if (owners.length > 1) throw whose(kind, owners.map(one => `${one.owner} (${one.plugin_uuid})`));
    if (!owners.length) throw assistantErrors.invalid(`Nobody tells of the kind ${kind}`, { key: "workbench.assistant.error.watch-kind", args: { kind, kinds: listArg([...new Set([...kinds.map(one => `${one.title} (${one.kind})`), ...[...things, ...serviceKinds()].map(one => one.kind)])].sort()) } });
    const { plugin_uuid } = owners[0]!, readers = findSubjectReaders(views, kind, { plugin_id: plugin_uuid }), rests_on = readBy(readers, given);
    if (!readBy(readers.filter(view => view.availability.available), given).length) throw unreadHere(kind);
    if (id === undefined) return { rests_on, to: { plugin_uuid, kind } };
    const subject = { plugin_uuid, kind, id }, found = may(subject) ? await readThing(reads!, views, partition, { kind, id }, undefined, plugin_uuid) : undefined;
    if (!found || found === "gone") throw noneHere();
    const last = told.length ? due.last(partition, subject, work.work_id) : undefined;
    return { rests_on, stands: { subject, title: found.title, revision: found.revision, ...(last && last.what !== "gone" && last.state !== undefined ? { state: last.state } : {}) },
      ...(told.length ? { moved_on: revision !== undefined && found.revision !== revision } : { stood: { revision: revision ?? found.revision }, unseen: revision === undefined }) };
  }

  return {
    /** Begins to watch, from when the round began: what came in since is looked at like what comes later. Refused for what cannot be watched, so that nobody waits for what will never be told. */
    async watch(work: StoredWork, input: WatchInput, beforeEffect: () => Promise<void>, signal?: AbortSignal): Promise<{ change_id: string }> {
      const partition = workPartition(work), change_id = randomUUID(), { waits_for, kind, id, plugin_id, states, revision } = input;
      if (!waits_for.trim() || (id ?? plugin_id) !== undefined && kind === undefined || (states ?? revision) !== undefined && id === undefined) throw assistantErrors.invalid("A watch needs what it is for, and a kind for one object", { key: "common.error.invalid" });
      const before = now().toISOString(), began = store.rounds(work.work_id, 1).at(-1)?.started_at ?? before, given = await ports.given(work), thing = thingOf(kind), service = thing || kind === undefined ? [] : serviceKinds().filter(one => one.kind === kind && (plugin_id === undefined || one.plugin_uuid === plugin_id));
      const { stands, stood, ...watched }: Watched = kind === undefined ? { rests_on: readBy((await access(work)).views.filter(({ action }) => isSubjectReader(action) && !action.account), given) }
        : service.length > 1 ? (() => { throw whose(kind, service.map(one => one.plugin_uuid)); })() : await (thing ? thingToWatch(work, thing, { ...input, kind }, given, began) : service.length === 1 ? messagesToWatch(work, service[0]!, input, given, began, change_id, signal) : objectToWatch(work, { ...input, kind }, given));
      const { rests_on, moved_on, unseen, heard, until = states } = watched, to: DueSubscription["to"] = stands?.subject ?? watched.to ?? "project";
      // It would be waited for to come to stand there once more.
      if (until && !thing?.again && stands && !stands.absent && until.includes(stands.state ?? "")) throw assistantErrors.invalid("It stands there already", { key: "workbench.assistant.error.watch-there", args: { title: stands.title } });
      if (rests_on && !rests_on.length) throw assistantErrors.scope("The Assistant can read nothing of this project", { key: "common.error.forbidden" });
      await beforeEffect();
      // Another conversation may have it otherwise: that is told first, and this one hears only of what comes after.
      if (stood) await lookAfter({ subject: stands!.subject });
      if (heard) tell(work, ...heard);
      records.add({ change_id, work_id: work.work_id, created_at: now().toISOString(), waits_for, ...(moved_on || unseen || stood && revision !== undefined ? {} : { waiting_since: began }), to, ...(stands ? { title: stands.title } : {}), ...(until?.length ? { states: [...until] } : {}), ...(stood ? { stood } : {}), ...(heard ? { from: heard[1].from } : {}), ...(stands?.absent ? { yet_to_come: true } : {}),
        given, pending: unseen ? [{ subject: stands!.subject, what: "changed", at: before }] : [], declined: [] });
      for (const name of rests_on ?? []) ports.rests_on.keep(change_id, work, name);
      // From when the round began; from the version it read where there is another by now; and where that is the one, from just before it was looked at here.
      const since: DueSubscription["since"] = stood ? undefined : stands && revision !== undefined ? moved_on ? { revision } : { at: before } : { at: began };
      due.subscribe(partition, change_id, { to, ...(since ? { since } : {}), not_of: work.work_id, ...QUIET });
      return { change_id };
    },

    lookAfter,
    hearServices,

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
    /** The same as the round keeps it for the person, without what an earlier round was told (`before`). */
    arrived: (work: StoredWork, before: ReadonlySet<string>): StoredArrival[] => records.of(work.work_id).flatMap(({ change_id, to, answer }) => answer && !before.has(change_id) ? [{ change_id, subject: answer.object.subject, ...(answer.object.title ? { title: answer.object.title } : {}),
      what: answer.outcome === "gone" ? "gone" : isOne(to) ? "changed" : "came", ...(answer.object.state ? { state: answer.object.state } : {}), at: answer.object.at, ...(answer.picked ? { picked: true } : {}) }] : []),
    /** And as they read it. */
    arrivals(kept: readonly StoredArrival[]): AssistantArrival[] {
      const kinds = serviceKinds();
      // Two waits may have been for the same thing: it came once.
      return kept.filter((one, at) => kept.findIndex(({ subject, at: when }) => when === one.at && keyOf(subject) === keyOf(one.subject)) === at).map(one => ({ ...named(one, kinds), what: one.what, ...stateWord(kindOf(kinds, one.subject), one.state), ...(one.picked ? { picked: true } : {}) }));
    },

    /** What it waited for is here and the person holds back what runs by itself: asked about once more when that is over. */
    afterPause(work: StoredWork): void { due.register(workPartition(work), { entry_key: `${AFTER_PAUSE}${work.work_id}`, due_at: now().toISOString(), work: true }); },

    /** Its waits may stand otherwise: a round of it is over, or the person or the round gave one up. */
    soon,

    /** What came of one of them so far, for the person who has the conversation open: what was looked at, what nobody could look at, and where the thing stands by its service's own word. */
    shown(change_id: string): AssistantWaitedChange | undefined {
      const wait = records.get(change_id);
      if (!wait) return undefined;
      const { declined, pending, problem, from, to, title, answer } = wait, kinds = serviceKinds(), of = to === "project" ? undefined : kindOf(kinds, to);
      return { change_id, since: wait.created_at, looked: declined.map(one => ({ ...named(one, kinds), ...(one.unsure ? { unsure: true } : {}) })), came: pending.filter(one => !one.unshown).map(one => named(one, kinds)), ...(answer?.outcome === "arrived" ? { here: named(answer.object, kinds) } : {}),
        ...(problem ? { problem } : {}), ...(from?.cut_off ? { cut_off: from.cut_off } : {}), ...(of ? { service: of.service } : {}), ...(title ? { title } : {}), ...(isOne(to) ? stateWord(of, from?.stands?.state) : {}) };
    },
    /** Which of the things it waited for that is, for one the person was shown: what was looked at, or what is here. */
    told: (work: StoredWork, kind: string, id: string): Subject | undefined => [...records.of(work.work_id).flatMap(({ declined, pending, answer }) => [...declined, ...pending, ...(answer ? [answer.object] : [])]), ...store.rounds(work.work_id).flatMap(({ arrived }) => arrived ?? [])]
      .find(({ subject }) => subject.kind === kind && subject.id === id)?.subject,

    /** The person says that one that was looked at is what it waits for: it is here. Refused for one that is not among those, or where the wait is over. */
    pick(work: StoredWork, change_id: string, { kind, id, at }: { readonly kind: string; readonly id: string; readonly at: string }): void {
      const wait = records.get(change_id), shown = wait?.work_id === work.work_id && !wait.answer ? [...wait.declined, ...wait.pending.map(one => objectOf(one, one.title))] : [], one: ChangeWait["declined"][number] | undefined = shown.filter(({ subject, at: when }) => subject.kind === kind && subject.id === id && when === at).at(-1);
      if (!wait || !one) throw assistantErrors.not_found("Nothing of that kind was looked at for this wait", { key: "workbench.assistant.error.wait-gone" });
      const { unsure: _unsure, ...object } = one;
      answered(wait, workPartition(work), "arrived", object, true);
    },

    /** What the person does about the waits of a conversation, one after the other. It is not in turn with the looks: one of these may be asking a model, and a press waits for none. */
    press: <T>(work_id: string, act: () => Promise<T>): Promise<T> => presses.run(work_id, act),
    /** Whether all of these are still to come. One that has come is not waited for once more. */
    toCome: (work: StoredWork, changeIds: readonly string[]): boolean => changeIds.length > 0 && changeIds.every(id => { const wait = records.get(id); return wait?.work_id === work.work_id && !wait.answer; }),
    /** The person gives a wait up: how it stood is kept for a while, before it is let go of. */
    layDown(wait_id: string, changeIds: readonly string[]): void {
      for (const [id, { until }] of laid_down) if (until < now().getTime()) laid_down.delete(id);
      laid_down.set(wait_id, { until: now().getTime() + LAID_DOWN_MS, ones: changeIds.flatMap(id => { const wait = records.get(id); return wait && !wait.answer ? [{ wait, rests_on: [...ports.rests_on.of(id)] }] : []; }) });
    },
    /** It was not given up after all. */
    pickUp(wait_id: string): void { laid_down.delete(wait_id); },
    /**
     * They want it back: it waits for the same from where it was, and what came meanwhile counts. `stand` has the runtime wait for it. Answers whether all of it is there to be waited for; without
     * that, or where it cannot be laid down again, what was kept of it stays for as long as it would have.
     */
    async putBack(work: StoredWork, wait_id: string, changeIds: readonly string[] | undefined, stand: () => Promise<void>): Promise<boolean> {
      const kept = laid_down.get(wait_id), ids = changeIds ?? kept?.ones.map(({ wait }) => wait.change_id) ?? [], turn = {};
      for (const id of ids) coming_back.set(id, turn);
      try {
        if (kept && kept.until >= now().getTime()) for (const { wait, rests_on } of kept.ones) {
          if (records.get(wait.change_id) || wait.work_id !== work.work_id) continue;
          records.add(wait);
          for (const name of rests_on) ports.rests_on.keep(wait.change_id, work, name);
          // What came may have been waiting for things to quieten down as it was given up, and was told to nobody yet.
          const began = [wait.waiting_since, wait.created_at].flatMap(at => at ?? []).sort()[0]!, untold = new Date(kept.until - LAID_DOWN_MS - QUIET.most_ms).toISOString();
          due.subscribe(workPartition(work), wait.change_id, { to: wait.to, since: { at: began > untold ? began : untold }, not_of: wait.work_id, ...QUIET });
        }
        if (!ids.length || !ids.every(id => { const wait = records.get(id); return !!wait && wait.work_id === work.work_id && !wait.answer && (ports.rests_on.of(id).length > 0 || isOne(wait.to) && !!thingOf(wait.to.kind)?.unread); })) return false;
        await stand();
        laid_down.delete(wait_id);
        return true;
      } finally {
        // A look that is under way has read what is waited for before this was: the next one reads it anew.
        void queue.run(work.work_id, () => { for (const id of ids) if (coming_back.get(id) === turn) coming_back.delete(id); });
        soon(work.work_id);
      }
    },
    /**
     * The person looks at a conversation that could tell nothing for want of a model: where one is set up since, what came is looked at now and not when its turn comes. At most once a minute,
     * for a model that is there may still not do.
     */
    lookWithModel(work: StoredWork): void {
      const at = now().getTime(), stuck = records.of(work.work_id).filter(({ problem, answer }) => problem === "no_model" && !answer);
      if (!stuck.length || at - (with_model.get(work.work_id) ?? 0) < MODEL_AGAIN_MS || !ports.judge(work)) return;
      with_model.set(work.work_id, at);
      for (const { change_id } of stuck) records.change(change_id, ({ again_at: _again, tries: _tries, ...row }) => row);
      soon(work.work_id);
    },
    /** A permission was taken back: a wait that was given up is not had back past that, whatever it rested on. */
    forgetLaidDown(): void { laid_down.clear(); },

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

