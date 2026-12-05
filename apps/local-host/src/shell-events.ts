import { LOCAL_WEB_BODY_BYTES } from "./web-http.js";
import { AggregateSlices } from "./aggregate-slices.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isInvalidateTopic, mergeInvalidateTargets, type ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";

type Invalidation = Extract<ShellEventFrame, { kind: "invalidate" }>;
type Word = Omit<Invalidation, "seq"> | { kind: "attention" | "directory"; partition_id: string | null };
type PendingChange = { target: InvalidateTarget; onlyIfChanged: boolean };
type Listener = (frame: ShellEventFrame) => void;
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
      return { topics: topics && [...topics], subjects: subjects && frameSubjects(subjects, budget), revision };
    }
  }
  throw new ActionError("actions.input_invalid", "刷新目标无效");
}

/** One Home's transport history. Oversize subject lists invalidate the entire matching topic. */
export class ShellEvents {
  readonly slices = new AggregateSlices();
  private readonly history: { frame: ShellEventFrame; owner?: WeakRef<RefreshOwner> }[] = [];
  private readonly listeners = new Set<Listener>();
  private readonly pending = new Map<RefreshOwner, Map<string | undefined, PendingChange>>();
  private readonly revisions = new WeakMap<RefreshOwner, Map<InvalidateTopic, string>>();
  private seq = 0;
  private scheduled = false;

  listen(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  subscribe(after: number | undefined, listener: Listener): () => void {
    if (after === undefined) listener({ kind: "attention", partition_id: null, seq: this.seq });
    else if (!Number.isSafeInteger(after) || after < (this.history[0]?.frame.seq ?? 1) - 1 || after > this.seq) {
      listener({ kind: "reset", seq: this.seq });
    } else for (const { frame, owner } of this.history) {
      if (frame.seq > after && (!owner || owner.deref()?.current())) listener(frame);
    }
    return this.listen(listener);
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
  late(owner: RefreshOwner, topic: InvalidateTopic, revision?: string): void {
    if (owner.current()) this.queue(owner, { topics: [topic], revision });
  }

  private queue(owner: RefreshOwner, target: InvalidateTarget, origin?: string, onlyIfChanged = false): void {
    const byPage = this.pending.get(owner) ?? new Map<string | undefined, PendingChange>();
    const previous = byPage.get(origin);
    if (previous) {
      target = mergeInvalidateTargets(previous.target, target);
      if (target.subjects) target = { ...target, subjects: frameSubjects(target.subjects) };
    }
    byPage.set(origin, { target, onlyIfChanged: onlyIfChanged && (previous?.onlyIfChanged ?? true) });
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
      for (const [origin_page, { target, onlyIfChanged }] of changes) {
        if (!owner.current()) break;
        const { subjects, revision } = target;
        const topics = (target.topics ?? ["self"]).filter(topic => !onlyIfChanged || revision === undefined || revisions.get(topic) !== revision);
        if (!topics.length) continue;
        this.publish({ kind: "invalidate", partition_id: owner.partition_id, plugin_uuid: owner.plugin_uuid, topics,
          ...(subjects ? { subjects } : {}), ...(revision === undefined ? {} : { revision }), ...(origin_page ? { origin_page } : {}) }, owner);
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

  private publish(word: Word, owner?: RefreshOwner): void {
    const frame = { ...word, seq: ++this.seq };
    this.history.push({ frame, ...(owner ? { owner: new WeakRef(owner) } : {}) });
    if (this.history.length > 256) this.history.shift();
    for (const listener of this.listeners) {
      if (owner && !owner.current()) break;
      try { listener(frame); } catch { /* A disconnected reader cannot interrupt the others. */ }
    }
  }
}
