import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, InvalidateTopic, PluginRefreshInput } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isInvalidateTopic, mergeInvalidateTargets, type PlatformShellTopic, type ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { UiTransferHint } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";
import { LOCAL_JSON_CONTROL_BYTES } from "./native-plugin-http.js";
import type { PageActionRequest } from "./plugin-actions-client.js";

type Invalidation = Extract<ShellEventFrame, { kind: "invalidate" }>;
type Change = Omit<Invalidation, "seq">;
type Word = Change | Omit<Extract<ShellEventFrame, { kind: "home_recent" }>, "seq"> | { kind: "attention" | "directory"; partition_id: string | null } | { kind: "platform"; partition_id: string | null; topic: PlatformShellTopic };
type PendingChange = { target: InvalidateTarget; origin?: string; onlyIfChanged: boolean };
/** A change as its owner raised it, before batching and the subject proof: for in-process caches, which disclose nothing. */
export type RaisedChange = { readonly owner: RefreshOwner; readonly topics: readonly InvalidateTopic[]; readonly revision?: string };
type RetainedFrame = { frame: ShellEventFrame; owner?: WeakRef<RefreshOwner>; reader?: WeakRef<AbortSignal> };
export type CheckSubjects = (frame: Change, signal: AbortSignal) => Promise<NonNullable<InvalidateTarget["subjects"]>>;
export interface RefreshOwner {
  readonly plugin_uuid: string;
  readonly partition_id: string | null;
  readonly provider_id: string;
  readonly lifetime?: AbortController;
  current(): boolean;
}

interface Slice {
  source: string;
  pending: Promise<unknown>;
  revision?: string;
  awaitingPickup: boolean;
  invalidated: boolean;
}
type SliceOwner = Pick<RefreshOwner, "current">;
type Collection = Map<string, Slice>;

/** Each owner is one activation in one partition. Reader, projection and input distinguish differently authorized answers. */
export class AggregateSlices {
  private readonly owners = new WeakMap<SliceOwner, Map<InvalidateTopic, Map<AbortSignal, Collection>>>();

  matches(owner: RefreshOwner, topic: InvalidateTopic, revision: string): boolean {
    const readers = this.owners.get(owner)?.get(topic);
    if (!readers) return false;
    let seen = false;
    for (const collection of readers.values()) for (const entry of collection.values()) {
      if (entry.revision !== revision) return false;
      seen = true;
    }
    return seen;
  }

  recheck(owner: RefreshOwner, topic: InvalidateTopic, reader: AbortSignal): void {
    const collection = this.owners.get(owner)?.get(topic)?.get(reader);
    if (collection) for (const [key, entry] of collection) if (entry.revision !== undefined) { entry.invalidated = true; collection.delete(key); }
  }

  invalidate(owner: RefreshOwner, target: InvalidateTarget): void {
    const topics = this.owners.get(owner);
    for (const topic of target.topics ?? ["self"]) {
      const readers = topics?.get(topic);
      if (!readers) continue;
      for (const collection of readers.values()) for (const [key, entry] of collection) {
        if (target.revision === undefined || entry.revision !== target.revision) { entry.invalidated = true; collection.delete(key); }
      }
    }
  }

  private collection(owner: SliceOwner, topic: InvalidateTopic, reader: AbortSignal): Collection {
    const topics = this.owners.get(owner) ?? new Map<InvalidateTopic, Map<AbortSignal, Collection>>();
    this.owners.set(owner, topics);
    const readers = topics.get(topic) ?? new Map<AbortSignal, Collection>();
    topics.set(topic, readers);
    let collection = readers.get(reader);
    if (!collection) {
      collection = new Map();
      readers.set(reader, collection);
      reader.addEventListener("abort", () => readers.delete(reader), { once: true });
    }
    return collection;
  }

  async read<T>(
    owner: SliceOwner,
    topic: InvalidateTopic,
    reader: AbortSignal,
    source: string,
    input: string,
    current: () => void,
    load: () => Promise<T>,
    late: () => boolean,
    notify: (revision?: string) => void,
    pickPending = false,
  ): Promise<T> {
    const check = () => {
      reader.throwIfAborted();
      current();
      if (!owner.current()) throw new DOMException("Source stopped", "AbortError");
    };
    check();
    const collection = this.collection(owner, topic, reader), key = JSON.stringify([source, input]);
    // Recent advances its clock on refresh. The same page may first need the previous window's still pending or unclaimed answer.
    const previousKey = pickPending ? [...collection].find(([, entry]) => entry.source === source
      && (entry.awaitingPickup || entry.revision === undefined))?.[0] ?? key : key;
    const previous = collection.get(previousKey);
    if (previous) {
      try {
        const value = await previous.pending as T;
        check();
        if (!previous.invalidated) {
          if (previous.awaitingPickup && !late()) {
            previous.awaitingPickup = false;
            if (previous.revision === undefined && collection.get(previousKey) === previous) collection.delete(previousKey);
          }
          return value;
        }
      } catch (error) {
        // An earlier HTTP request on the same page session may have been cancelled or superseded while THIS request is still live.
        // Re-verify THIS caller's authority/signal/owner first, then fall through to run a fresh load.
        check();
        const cancelled = isAbortError(error)
          || errorCode(error) === "actions.cancelled";
        if (!cancelled) throw error;
      }
      if (collection.get(previousKey) === previous) collection.delete(previousKey);
    }
    const entry: Slice = {
      source,
      awaitingPickup: false,
      invalidated: false,
      pending: Promise.resolve().then(async () => {
        check();
        const value = await load();
        check();
        if (collection.get(key) !== entry) throw new DOMException("Slice was superseded", "AbortError");
        entry.revision = value && typeof value === "object" && "revision" in value && typeof value.revision === "string" ? value.revision : undefined;
        if (late()) {
          entry.awaitingPickup = true;
          notify(entry.revision);
        } else if (entry.revision === undefined) collection.delete(key);
        // A changed time window replaces an older completed projection. Concurrent reads and unclaimed late answers keep their own input.
        for (const [otherKey, other] of collection) if (otherKey !== key && other.source === source && other.revision !== undefined && !other.awaitingPickup) collection.delete(otherKey);
        return value;
      }),
    };
    collection.set(key, entry);
    try { return await entry.pending as T; }
    catch (error) {
      const own = collection.get(key) === entry;
      if (own) collection.delete(key);
      // The page still says this is being read. It reads again once, without a display budget, and hears why it failed.
      if (own && !reader.aborted && owner.current() && late()) notify();
      throw error;
    }
  }
}

// topics, revision and subjects together use at most 16 KiB of serialized UTF-8 per retained frame
// (4 MiB across 256 frames, excluding the fixed transport envelope and JS object overhead).
const METADATA_BYTES = 16 * 1024;
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function boundedTarget(topics: readonly InvalidateTopic[], revision?: string, subjects?: InvalidateTarget["subjects"]): InvalidateTarget {
  // A set of long view names is split at publication; a revision too large to retain is a whole-topic change.
  const emptyTopics = jsonBytes({ topics: [] });
  let bytes = emptyTopics;
  for (const [index, topic] of topics.entries()) {
    bytes += jsonBytes(topic) + Number(index > 0);
    if (bytes > METADATA_BYTES) return { topics };
  }
  if (revision !== undefined) {
    if (revision.length > METADATA_BYTES || (bytes += jsonBytes(revision) + ',"revision":'.length) > METADATA_BYTES) return { topics };
  }
  const whole = { topics, ...(revision === undefined ? {} : { revision }) };
  if (!subjects?.length) return whole;
  bytes += ',"subjects":[]'.length;
  const kept = [];
  for (const { kind, id } of subjects) {
    if (kind.length + id.length > METADATA_BYTES - bytes) return whole;
    const subject = { kind, id };
    bytes += jsonBytes(subject) + Number(kept.length > 0);
    if (bytes > METADATA_BYTES) return whole;
    kept.push(subject);
  }
  return { ...whole, subjects: kept };
}

function* topicBatches(topics: readonly InvalidateTopic[]) {
  let batch: InvalidateTopic[] = [], bytes = jsonBytes({ topics: [] });
  for (const topic of topics) {
    // A single unrepresentable view name refreshes this installation’s own views.
    const size = jsonBytes(topic);
    if (bytes + size + Number(batch.length > 0) > METADATA_BYTES && batch.length) {
      yield batch;
      batch = []; bytes = jsonBytes({ topics: [] });
    }
    bytes += size + Number(batch.length > 0);
    batch.push(topic);
  }
  if (batch.length) yield batch;
}

export function invalidationTarget(input: unknown): InvalidateTarget {
  if (input === undefined) return {};
  if (input && typeof input === "object" && !Array.isArray(input)) {
    if ("plugin_uuid" in input || "partition_id" in input) throw new ActionError("actions.forbidden", "Refresh scope is determined by the plugin grant", { text_key: "common.error.forbidden" });
    const { topics, subjects, revision, reason } = input as Record<string, unknown>;
    if ((topics === undefined || Array.isArray(topics) && topics.every(isInvalidateTopic))
      && (subjects === undefined || Array.isArray(subjects) && subjects.every(s => s && typeof s.kind === "string" && typeof s.id === "string"))
      && (revision === undefined || typeof revision === "string") && (reason === undefined || typeof reason === "string")) {
      if (reason !== undefined && (reason.length > LOCAL_JSON_CONTROL_BYTES || jsonBytes({ reason }) > LOCAL_JSON_CONTROL_BYTES)) {
        throw new ActionError("actions.input_too_large", "Refresh request exceeds limit", { kind: "too_large", text_key: "common.error.too-large" });
      }
      const unique = new Set<InvalidateTopic>();
      let whole = false;
      for (const topic of topics ?? ["self"]) {
        if (topic.length > METADATA_BYTES || jsonBytes({ topics: [topic] }) > METADATA_BYTES) { unique.add("self"); whole = true; }
        else unique.add(topic);
      }
      return whole ? { topics: [...unique] } : boundedTarget([...unique], revision, subjects);
    }
  }
  throw new ActionError("actions.input_invalid", "Invalid refresh target", { text_key: "common.error.invalid" });
}

/** One Home's transport history. Oversize subject lists invalidate the entire matching topic. */
export class ShellEvents {
  readonly slices = new AggregateSlices();
  private startup = randomUUID();
  get epoch(): string { return this.startup; }
  get cursor(): string { return this.epoch + ":" + this.seq; }
  private subjectReader?: CheckSubjects;
  private readonly raisedListeners = new Set<(change: RaisedChange) => void>();
  private readonly history: RetainedFrame[] = [];
  private readonly listeners = new Set<(entry: RetainedFrame) => void>();
  private readonly pending = new Map<RefreshOwner, Map<string, PendingChange>>();
  private readonly revisions = new WeakMap<RefreshOwner, Map<InvalidateTopic, string>>();
  private readonly inFlight = new Set<{ readonly partition_id: string | null; readonly done: Promise<void> }>();
  private seq = 0;
  /** The newest frame that left the replay window: a page that stopped before it missed something. */
  private forgotten = 0;
  private flushTimer?: ReturnType<typeof setImmediate>;
  private readonly lifetime = new AbortController();

  close(): void {
    if (this.flushTimer !== undefined) { clearImmediate(this.flushTimer); this.flushTimer = undefined; }
    this.lifetime.abort();
    this.pending.clear(); this.inFlight.clear(); this.history.length = 0;
    this.listeners.clear(); this.raisedListeners.clear();
  }

  bindSubjectReader(read: CheckSubjects): () => void {
    if (this.flushTimer !== undefined) { clearImmediate(this.flushTimer); this.flushTimer = undefined; }
    this.startup = randomUUID();
    this.seq = 0; this.forgotten = 0; this.pending.clear(); this.inFlight.clear(); this.history.length = 0;
    const lifetime = new AbortController();
    // The proof belongs to this Home's person, independently of the request or page which published the change.
    const bound = AsyncLocalStorage.bind((frame: Change, signal: AbortSignal) => read(frame, AbortSignal.any([signal, lifetime.signal])));
    this.subjectReader = bound;
    return () => { lifetime.abort(); if (this.subjectReader === bound) this.subjectReader = undefined; };
  }

  /**
   * Flush queued invalidations and wait for already-started subject proofs in `partitionId` (plus Home-wide ones)
   * before capturing a server-rendered document's cursor. Because SSR reads live state after this settles, changes
   * already committed before the request cannot allocate a sequence after SSR and spuriously replay on open, while
   * any mutation that arrives afterward still allocates a higher sequence and replays normally.
   */
  async settledCursor(partitionId?: string | null): Promise<string> {
    if (this.flushTimer !== undefined) this.flush();
    const pending = [...this.inFlight]
      .filter(entry => partitionId === undefined || entry.partition_id === null || entry.partition_id === partitionId)
      .map(entry => entry.done);
    if (pending.length) await Promise.allSettled(pending);
    return this.cursor;
  }

  /**
   * Hears each change when its owner raises it, synchronously and before the shell's batching and subject proof, so an
   * in-process index (search) is current for the next read after the command that changed it returned.
   */
  raised(listener: (change: RaisedChange) => void): () => void {
    if (this.lifetime.signal.aborted) return () => {};
    this.raisedListeners.add(listener);
    return () => { this.raisedListeners.delete(listener); };
  }

  subscribe(after: string | undefined, listener: (frame: ShellEventFrame, current: () => boolean, id: string) => void, session?: AbortSignal, end?: () => void): () => void {
    if (this.lifetime.signal.aborted) { end?.(); return () => {}; }
    if (end) this.lifetime.signal.addEventListener("abort", end, { once: true });
    const receive = ({ frame, owner, reader }: RetainedFrame) => {
      const current = () => !session?.aborted && (!owner || owner.deref()?.current() === true)
        && (!reader || (session !== undefined && reader.deref() === session));
      if (current()) listener(frame, current, this.epoch + ":" + frame.seq);
    };
    if (after === undefined) receive({ frame: { kind: "attention", partition_id: null, seq: this.seq } });
    else {
      const [epoch, serial] = after.split(":");
      const seq = Number(serial);
      if (epoch !== this.epoch || after !== this.epoch + ":" + seq || !Number.isSafeInteger(seq)
        || seq < this.forgotten || seq > this.seq) receive({ frame: { kind: "reset", seq: this.seq } });
      else for (const entry of this.history) if (entry.frame.seq > seq) receive(entry);
    }
    this.listeners.add(receive);
    return () => { this.listeners.delete(receive); if (end) this.lifetime.signal.removeEventListener("abort", end); };
  }

  directory(partition_id: string | null): void { this.publish({ kind: "directory", partition_id }); }
  attention(partition_id: string | null): void { this.publish({ kind: "attention", partition_id }); }
  /** Platform state changed (appearance, sync status, a connection authorization): every page of this Home rereads its own; one project's, only that project's. */
  platform(topic: PlatformShellTopic, partition_id: string | null = null): void { this.publish({ kind: "platform", partition_id, topic }); }

  /** Something moved between two plugins of this partition, for the pages open now (display only; see `UiTransferHint`). */
  transferHint(partition_id: string, hint: UiTransferHint): void {
    // Ephemeral display hints are never replayed, so they must not advance `seq` / `settledCursor()`:
    // a follower rendered after a hint keeps the same replay cursor as the leader and avoids a spurious reset.
    if (this.lifetime.signal.aborted) return;
    this.deliver({ kind: "transfer_hint", partition_id, hint, seq: this.seq });
  }

  invalidate(owner: RefreshOwner, input?: unknown, origin?: string, onlyIfChanged = false): void {
    let target = invalidationTarget(input);
    if (this.lifetime.signal.aborted || !owner.current() || target.topics?.length === 0) return;
    const revision = target.revision;
    if (onlyIfChanged && revision !== undefined) {
      const topics = (target.topics ?? ["self"]).filter(topic => !this.slices.matches(owner, topic, revision));
      if (!topics.length) return;
      target = { ...target, topics };
    }
    this.slices.invalidate(owner, target);
    this.raise(owner, target.topics ?? ["self"], target.revision);
    this.queue(owner, target, origin, onlyIfChanged);
  }

  /** The original read finished after its display budget. Preserve its one-time handoff until the shell picks it up. */
  late(owner: RefreshOwner, topic: InvalidateTopic, reader: AbortSignal, partition: string | null, revision?: string): void {
    if (reader.aborted || !owner.current()) return;
    this.raise(owner, [topic], revision);
    // This is the completion of one reader's request. Never coalesce it with a public invalidation.
    this.publish({
      kind: "invalidate",
      partition_id: owner.partition_id,
      plugin_uuid: owner.plugin_uuid,
      topics: [topic],
      reader_partition_id: partition,
      ...invalidationTarget({ topics: [topic], revision }),
    }, owner, reader);
  }

  lateSystemRecent(provider: string, partition: string, session: AbortSignal, reader: string): void {
    this.publish({ kind: "home_recent", recent_reader: reader, provider_id: provider, partition_id: partition }, undefined, session);
  }

  private raise(owner: RefreshOwner, topics: readonly InvalidateTopic[], revision?: string): void {
    const change: RaisedChange = { owner, topics, ...(revision === undefined ? {} : { revision }) };
    for (const listener of this.raisedListeners) {
      try { listener(change); } catch { /* Other caches still hear the change. */ }
    }
  }

  private queue(owner: RefreshOwner, target: InvalidateTarget, origin?: string, onlyIfChanged = false): void {
    const byPage = this.pending.get(owner) ?? new Map<string, PendingChange>();
    // An independently requested whole-topic change cannot broaden another call's object scope.
    const key = JSON.stringify([origin, !!target.subjects]);
    const previous = byPage.get(key);
    if (previous) {
      target = mergeInvalidateTargets(previous.target, target);
      target = boundedTarget(target.topics ?? ["self"], target.revision, target.subjects);
    }
    byPage.set(key, { target, origin, onlyIfChanged: onlyIfChanged && (previous?.onlyIfChanged ?? true) });
    this.pending.set(owner, byPage);
    if (this.flushTimer === undefined) {
      this.flushTimer = setImmediate(() => this.flush());
    }
  }

  private flush(): void {
    if (this.flushTimer !== undefined) { clearImmediate(this.flushTimer); this.flushTimer = undefined; }
    const pending = [...this.pending];
    this.pending.clear();
    for (const [owner, changes] of pending) {
      const revisions = this.revisions.get(owner) ?? new Map<InvalidateTopic, string>();
      for (const { origin: origin_page, target, onlyIfChanged } of changes.values()) {
        if (!owner.current()) break;
        const { subjects, revision } = target;
        const topics = (target.topics ?? ["self"]).filter(topic => !onlyIfChanged || revision === undefined || revisions.get(topic) !== revision);
        if (!topics.length) continue;
        for (const batch of topicBatches(topics)) {
          this.publish({
            kind: "invalidate",
            partition_id: owner.partition_id,
            plugin_uuid: owner.plugin_uuid,
            topics: batch,
            ...boundedTarget(batch, revision, subjects),
            ...(origin_page ? { origin_page } : {}),
          }, owner);
        }
      }
      // Commit revisions after every origin was delivered. One origin must still hear a peer's change at the same revision.
      if (owner.current()) {
        for (const { target } of changes.values()) for (const topic of target.topics ?? ["self"]) {
          if (target.revision === undefined) revisions.delete(topic); else revisions.set(topic, target.revision);
        }
        this.revisions.set(owner, revisions);
      }
    }
  }

  private publish(word: Word, owner?: RefreshOwner, reader?: AbortSignal): void {
    const current = () => !this.lifetime.signal.aborted && (!owner || owner.current()) && !reader?.aborted;
    const commit = (first: Word, wholeTopic?: Change) => {
      if (!current()) return;
      const seq = ++this.seq;
      this.deliver({ ...first, seq }, owner, reader);
      if (wholeTopic && current()) this.deliver({ ...wholeTopic, seq: ++this.seq }, owner, reader);
    };
    if (word.kind !== "invalidate" || !word.subjects?.length) { commit(word); return; }

    const { subjects, ...wholeTopic } = word;
    const read = this.subjectReader;
    if (!read || !owner) { commit(wholeTopic); return; }
    const signal = owner.lifetime ? AbortSignal.any([this.lifetime.signal, owner.lifetime.signal]) : this.lifetime.signal;
    // Allocate each sequence only after the proof settles so independent ready frames can still pass it.
    const publishChecked = async () => {
      let readable: NonNullable<InvalidateTarget["subjects"]>;
      try { readable = await read(word, signal); }
      catch { readable = []; }
      if (signal.aborted || this.subjectReader !== read) return;
      if (!readable.length) commit(wholeTopic);
      else commit({ ...wholeTopic, subjects: readable }, readable.length < subjects.length ? wholeTopic : undefined);
    };
    const entry = { partition_id: word.partition_id, done: Promise.resolve() };
    entry.done = publishChecked().finally(() => { this.inFlight.delete(entry); });
    this.inFlight.add(entry);
  }

  private deliver(frame: ShellEventFrame, owner?: RefreshOwner, reader?: AbortSignal): void {
    const entry = { frame, owner: owner && new WeakRef(owner), reader: reader && new WeakRef(reader) };
    // A hint pictures a move as it happens: a page that comes back later is never shown it, and it takes no place in the replay window.
    if (frame.kind !== "transfer_hint") {
      // A platform word says only that its topic may have changed: of several a page missed, the last says it all, and the window stays for the rest.
      const earlier = frame.kind === "platform" ? this.history.findIndex(({ frame: one }) => one.kind === "platform" && one.topic === frame.topic && one.partition_id === frame.partition_id) : -1;
      if (earlier >= 0) this.history.splice(earlier, 1);
      this.history.push(entry);
      if (this.history.length > 256) this.forgotten = this.history.shift()!.frame.seq;
    }
    for (const listener of this.listeners) {
      try { listener(entry); } catch { /* A disconnected reader cannot interrupt the others. */ }
    }
  }
}

type RefreshCall = {
  request: PageActionRequest;
  input: PluginRefreshInput;
  invoke(request: PageActionRequest): Promise<unknown>;
  resolve(value: unknown): void;
  reject(error: unknown): void;
};
const runningRefreshes = new WeakMap<AbortSignal, Map<string, RefreshCall[]>>();

/** At most one active invocation and one merged follow-up per installation, partition and topic set. */
export async function runRefreshAction(lifetime: AbortSignal, request: PageActionRequest, invoke: RefreshCall["invoke"]): Promise<unknown> {
  const input = request.input as PluginRefreshInput | undefined;
  if (!input || !["manual", "event", "interval", "focus", "visible"].includes(input.trigger) || !Array.isArray(input.topics)) {
    throw new ActionError("actions.input_invalid", "Invalid refresh request", { text_key: "common.error.invalid" });
  }
  invalidationTarget(input);
  const signal = AbortSignal.any([lifetime, request.signal]);
  signal.throwIfAborted();
  const key = JSON.stringify([request.reference.capability_id, request.reference.provider_id, request.project_id, Boolean(request.origin_page), Boolean(request.person), [...new Set(input.topics)].sort()]);
  const slots = runningRefreshes.get(lifetime) ?? new Map<string, RefreshCall[]>();
  runningRefreshes.set(lifetime, slots);
  const value = await new Promise<unknown>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    const doneResolve = (result: unknown) => { signal.removeEventListener("abort", onAbort); resolve(result); };
    const doneReject = (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); };
    signal.addEventListener("abort", onAbort, { once: true });
    const call: RefreshCall = { input, request: { ...request, signal }, invoke, resolve: doneResolve, reject: doneReject };
    const pending = slots.get(key);
    if (pending) { pending.push(call); return; }
    const queue: RefreshCall[] = []; slots.set(key, queue);
    void (async () => {
      let group = [call];
      try {
        while (group.length) {
          await dispatchRefreshGroup(group);
          group = queue.splice(0);
        }
      } finally { slots.delete(key); }
    })();
  });
  signal.throwIfAborted();
  await request.beforeEffect();
  signal.throwIfAborted();
  request.assertCurrent();
  return value;
}

/** Merge authorized callers just before dispatch, and check their contribution again before each effect and result. */
async function dispatchRefreshGroup(group: RefreshCall[]): Promise<void> {
  // Ref-counted cancellation: abort the shared refresh only when every remaining caller in the batch aborts.
  const shared = new AbortController();
  const unbind: Array<() => void> = [];
  const live = new Set(group);
  const exclude = (entry: RefreshCall, error: unknown) => {
    live.delete(entry);
    entry.reject(error);
    if (!live.size) shared.abort(error);
  };
  for (const entry of group) {
    const onAbort = () => exclude(entry, entry.request.signal.reason);
    if (entry.request.signal.aborted) onAbort();
    else {
      entry.request.signal.addEventListener("abort", onAbort, { once: true });
      unbind.push(() => entry.request.signal.removeEventListener("abort", onAbort));
    }
  }
  try {
    let dispatched: PluginRefreshInput | undefined;
    let contributors: RefreshCall[] | undefined;
    let personOwner: RefreshCall | undefined;
    const currentInput = () => {
      for (const entry of live) {
        try { entry.request.signal.throwIfAborted(); entry.request.assertCurrent(); }
        catch (error) { exclude(entry, error); }
      }
      if (personOwner && !live.has(personOwner)) throw new ActionError("actions.forbidden", "Refresh caller grant revoked", { text_key: "common.error.forbidden" });
      if (!live.size) throw shared.signal.reason ?? new ActionError("actions.forbidden", "Refresh caller grant revoked", { text_key: "common.error.forbidden" });
      const merged = [...live].map(entry => entry.input).reduce((a, b) => {
        const { subjects } = mergeInvalidateTargets(a, b);
        return { trigger: b.trigger, topics: b.topics, ...(subjects ? { subjects } : {}) };
      });
      // Once the action has taken its input, a guard cannot narrow that copy. Refuse a stale effect.
      if (dispatched && !isDeepStrictEqual(dispatched, merged)) {
        throw new ActionError("actions.forbidden", "Refresh scope changed", { text_key: "common.error.forbidden" });
      }
      return merged;
    };
    const sharedBeforeEffect = async () => {
      for (const entry of live) {
        try { await entry.request.beforeEffect(); }
        catch (error) { exclude(entry, error); }
      }
      currentInput();
    };
    await sharedBeforeEffect();
    const next = [...live].at(-1)!;
    const output = await next.invoke({
      ...next.request,
      signal: shared.signal,
      beforeEffect: sharedBeforeEffect,
      assertCurrent: () => { currentInput(); },
      beforeBackgroundEffect: async () => {
        for (const entry of contributors ?? live) await entry.request.beforeBackgroundEffect();
      },
      ...(next.request.person ? {
        person: async () => {
          currentInput();
          personOwner = [...live].at(-1)!;
          if (!personOwner.request.person) throw new ActionError("actions.forbidden", "Refresh caller identity expired", { text_key: "common.error.forbidden" });
          return personOwner.request.person();
        },
      } : {}),
      get origin_page() { currentInput(); return (personOwner ?? [...live].at(-1)!).request.origin_page; },
      get input() {
        const merged = currentInput();
        contributors ??= [...live];
        return dispatched ??= merged;
      },
    });
    await sharedBeforeEffect();
    for (const entry of live) entry.resolve(output);
  } catch (error) {
    for (const entry of live) entry.reject(error);
  } finally {
    for (const off of unbind) off();
  }
}
