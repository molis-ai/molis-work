import type { InvalidateTarget, InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { RefreshOwner } from "./shell-events.js";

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

  async read<T>(owner: SliceOwner, topic: InvalidateTopic, reader: AbortSignal, source: string, input: string,
    current: () => void, load: () => Promise<T>, late: () => boolean, notify: (revision?: string) => void, pickPending = false): Promise<T> {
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
        const cancelled = error instanceof Error
          && (error.name === "AbortError" || (error as { code?: unknown }).code === "actions.cancelled");
        if (!cancelled) throw error;
      }
      if (collection.get(previousKey) === previous) collection.delete(previousKey);
    }
    const entry: Slice = { source, awaitingPickup: false, invalidated: false, pending: Promise.resolve().then(async () => {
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
    }) };
    collection.set(key, entry);
    try { return await entry.pending as T; }
    catch (error) { if (collection.get(key) === entry) collection.delete(key); throw error; }
  }
}
