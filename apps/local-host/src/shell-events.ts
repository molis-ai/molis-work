import { LOCAL_WEB_BODY_BYTES } from "./web-http.js";
import { AggregateSlices } from "./aggregate-slices.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isInvalidateTopic, mergeInvalidateTargets, type ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";

type Invalidation = Extract<ShellEventFrame, { kind: "invalidate" }>;
type Word = Omit<Invalidation, "seq"> | { kind: "attention" | "directory"; partition_id: string | null };
type PendingChange = { target: InvalidateTarget; origin?: string; scoped: boolean; onlyIfChanged: boolean };
type Listener = (frame: ShellEventFrame) => void;
type RetainedFrame = { frame: ShellEventFrame; owner?: WeakRef<RefreshOwner>; reader?: WeakRef<AbortSignal> };
export interface RefreshOwner {
  readonly plugin_uuid: string;
  readonly partition_id: string | null;
  readonly provider_id: string;
  current(): boolean;
}

// At most 4 MiB of serialized subject metadata across the 256 retained frames.
const SUBJECT_BYTES = 16 * 1024;
function frameSubjects(subjects: NonNullable<InvalidateTarget["subjects"]>, budget = SUBJECT_BYTES): InvalidateTarget["subjects"] {
  const result = [];
  let bytes = 2; // JSON array brackets
  if (budget < bytes) return undefined;
  for (const { kind, id } of subjects) {
    if (kind.length + id.length > budget - bytes) return undefined;
    const subject = { kind, id };
    bytes += Buffer.byteLength(JSON.stringify(subject)) + (result.length ? 1 : 0);
    if (bytes > budget) return undefined;
    result.push(subject);
  }
  return result;
}

/** The service port has no HTTP body reader. Bound the same wire metadata before copying it into a queued notification. */
function subjectBudget(topics?: readonly string[], revision?: string, reason?: string): number {
  let minimum = (topics?.length ?? 0) + (revision?.length ?? 0) + (reason?.length ?? 0);
  for (const topic of topics ?? []) {
    minimum += topic.length;
    if (minimum > LOCAL_WEB_BODY_BYTES) break;
  }
  // Check a lower bound before serializing escaped strings, so even an oversize in-process call has bounded allocations.
  const bytes = minimum > LOCAL_WEB_BODY_BYTES ? minimum : Buffer.byteLength(JSON.stringify({ topics, revision, reason }));
  if (bytes > LOCAL_WEB_BODY_BYTES) throw new ActionError("actions.input_too_large", "请求内容过大", { kind: "too_large" });
  const propertyBytes = bytes === 2 ? '"subjects":'.length : ',"subjects":'.length;
  return Math.min(SUBJECT_BYTES, LOCAL_WEB_BODY_BYTES - bytes - propertyBytes);
}

export function invalidationTarget(input: unknown): InvalidateTarget {
  if (input === undefined) return {};
  if (input && typeof input === "object" && !Array.isArray(input)) {
    if ("plugin_uuid" in input || "partition_id" in input) throw new ActionError("actions.forbidden", "刷新范围由当前插件授权决定");
    const { topics, subjects, revision, reason } = input as Record<string, unknown>;
    if ((topics === undefined || Array.isArray(topics) && topics.every(isInvalidateTopic))
      && (subjects === undefined || Array.isArray(subjects) && subjects.every(s => s && typeof s.kind === "string" && typeof s.id === "string"))
      && (revision === undefined || typeof revision === "string") && (reason === undefined || typeof reason === "string")) {
      const budget = subjectBudget(topics, revision, reason);
      return { topics: topics && [...topics], ...(subjects === undefined ? {} : { subjects: frameSubjects(subjects, budget) }), revision };
    }
  }
  throw new ActionError("actions.input_invalid", "刷新目标无效");
}

/** One Home's transport history. Oversize subject lists invalidate the entire matching topic. */
export class ShellEvents {
  readonly slices = new AggregateSlices();
  private readonly history: RetainedFrame[] = [];
  private readonly local = new Set<Listener>();
  private readonly listeners = new Set<(entry: RetainedFrame) => void>();
  private readonly pending = new Map<RefreshOwner, Map<string, PendingChange>>();
  private readonly revisions = new WeakMap<RefreshOwner, Map<InvalidateTopic, string>>();
  private seq = 0;
  private scheduled = false;

  listen(listener: Listener): () => void {
    this.local.add(listener);
    return () => { this.local.delete(listener); };
  }
  subscribe(after: number | undefined, listener: (frame: ShellEventFrame, current: () => boolean) => void, session?: AbortSignal): () => void {
    const receive = ({ frame, owner, reader }: RetainedFrame) => {
      const current = () => !session?.aborted && (!owner || owner.deref()?.current() === true)
        && (!reader || (session !== undefined && reader.deref() === session));
      if (current()) listener(frame, current);
    };
    if (after === undefined) receive({ frame: { kind: "attention", partition_id: null, seq: this.seq } });
    else if (!Number.isSafeInteger(after) || after < (this.history[0]?.frame.seq ?? 1) - 1 || after > this.seq) {
      receive({ frame: { kind: "reset", seq: this.seq } });
    } else for (const entry of this.history) {
      if (entry.frame.seq > after) receive(entry);
    }
    this.listeners.add(receive);
    return () => { this.listeners.delete(receive); };
  }
  directory(partition_id: string | null): void { this.publish({ kind: "directory", partition_id }); }
  attention(partition_id: string | null): void { this.publish({ kind: "attention", partition_id }); }

  invalidate(owner: RefreshOwner, input?: unknown, origin?: string, onlyIfChanged = false): void {
    let target = invalidationTarget(input);
    if (!owner.current() || target.topics?.length === 0) return;
    const revision = target.revision;
    if (onlyIfChanged && revision !== undefined) {
      const topics = (target.topics ?? ["self"]).filter(topic => !this.slices.matches(owner, topic, revision));
      if (!topics.length) return;
      target = { ...target, topics };
    }
    this.slices.invalidate(owner, target);
    this.queue(owner, target, origin, onlyIfChanged);
  }

  /** The original read finished after its display budget. Preserve its one-time handoff until the shell picks it up. */
  late(owner: RefreshOwner, topic: InvalidateTopic, reader: AbortSignal, partition: string | null, revision?: string): void {
    if (reader.aborted || !owner.current()) return;
    // This is the completion of one reader's request. Never coalesce it with a public invalidation.
    this.publish({ kind: "invalidate", partition_id: owner.partition_id, plugin_uuid: owner.plugin_uuid, topics: [topic],
      ...(partition === owner.partition_id ? {} : { reader_partition_id: partition }), ...(revision === undefined ? {} : { revision }) }, owner, reader);
  }

  private queue(owner: RefreshOwner, target: InvalidateTarget, origin?: string, onlyIfChanged = false): void {
    const byPage = this.pending.get(owner) ?? new Map<string, PendingChange>();
    // An independently requested whole-topic change cannot broaden another call's object scope.
    const scoped = "subjects" in target, key = JSON.stringify([origin, scoped]);
    const previous = byPage.get(key);
    if (previous) {
      target = mergeInvalidateTargets(previous.target, target);
      if (target.subjects) target = { ...target, subjects: frameSubjects(target.subjects) };
    }
    byPage.set(key, { target, origin, scoped, onlyIfChanged: onlyIfChanged && (previous?.onlyIfChanged ?? true) });
    this.pending.set(owner, byPage);
    if (!this.scheduled) {
      this.scheduled = true;
      setImmediate(() => this.flush());
    }
  }

  private flush(): void {
    this.scheduled = false;
    const pending = [...this.pending];
    this.pending.clear();
    for (const [owner, changes] of pending) {
      const revisions = this.revisions.get(owner) ?? new Map<InvalidateTopic, string>();
      for (const { origin: origin_page, target, onlyIfChanged, scoped } of changes.values()) {
        if (!owner.current()) break;
        const { subjects, revision } = target;
        const topics = (target.topics ?? ["self"]).filter(topic => !onlyIfChanged || revision === undefined || revisions.get(topic) !== revision);
        if (!topics.length) continue;
        this.publish({ kind: "invalidate", partition_id: owner.partition_id, plugin_uuid: owner.plugin_uuid, topics,
          ...(subjects ? { subjects } : {}), ...(revision === undefined ? {} : { revision }), ...(origin_page ? { origin_page } : {}) }, owner, undefined, scoped && !subjects?.length);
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

  private publish(word: Word, owner?: RefreshOwner, reader?: AbortSignal, localOnly = false): void {
    const frame = { ...word, seq: ++this.seq };
    for (const listener of this.local) {
      if (reader?.aborted || owner && !owner.current()) return;
      try { listener(frame); } catch { /* Each internal consumer is independent. */ }
    }
    // A broad cache invalidation is safe inside the Host. Without identities a connection cannot prove a scoped read.
    if (localOnly) return;
    const entry = { frame, owner: owner && new WeakRef(owner), reader: reader && new WeakRef(reader) };
    this.history.push(entry);
    if (this.history.length > 256) this.history.shift();
    for (const listener of this.listeners) {
      if (reader?.aborted || owner && !owner.current()) break;
      try { listener(entry); } catch { /* A disconnected reader cannot interrupt the others. */ }
    }
  }
}
