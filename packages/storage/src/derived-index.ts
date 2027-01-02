import type { LibraryTransactionHooks } from "./partition-library.js";

/** What deriving one owner did: read and replaced, or failed (what the index held of it stays, and it stays stale). */
export type DerivedResult = "derived" | "failed" | "pending";

/**
 * How one derived index reads its owners. The index is a cache of facts each owner keeps in its own library: it only ever reads them.
 * Every owner handed to the scheduler is one its caller knows stands now (it is writing, or the caller just resolved it); one known to have
 * left (disabled, uninstalled, its partition deleted) is the caller's to clear and to `drop`. The scheduler never looks either up itself.
 */
export interface DerivedIndexRegistration<Owner> {
  key(owner: Owner): string;
  /** Whether the index holds nothing current of the owner: never derived, or marked since. */
  stale(owner: Owner): boolean;
  /** Writes the owner's mark where the index keeps it; runs inside the owner's transaction, right before its `COMMIT`. */
  mark(owner: Owner): void;
  /** Reads the owner and replaces what the index holds of it; false when it cannot be read now. */
  derive(owner: Owner): boolean | Generator<void, boolean>;
}

export interface DerivedIndexOptions {
  /** How long an owner that failed to derive is not tried again by a read (`refresh`); a change or `retry` tries it at once. */
  readonly retryAfterMs?: number;
  readonly now?: () => number;
  /** Told once a backlog is empty: how many owners it derived and how many failed. */
  readonly drained?: (derived: number, failed: number) => void;
}

export interface DerivedIndex<Owner> {
  /**
   * Joins the owner's write transaction: its mark goes in before the `COMMIT` and the owner is derived after it. Called on every write;
   * the hooks keep one copy of each, and a rolled-back savepoint drops what it registered. Nothing here fails the owner's write.
   */
  join(hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">, owner: Owner): void;
  /** Derives one owner now. */
  derive(owner: Owner): DerivedResult;
  /** The outcome of already scheduled work, including all its pages. */
  settled(owner: Owner): Promise<DerivedResult>;
  /**
   * For a reader: the stale ones among `owners`. One, with no backlog, is derived now; more go to the backlog, derived one per turn of the
   * event loop. `pending` are those not derived yet, `unavailable` those that failed (now or within `retryAfterMs`).
   */
  refresh(owners: readonly Owner[]): { readonly pending: Owner[]; readonly unavailable: Owner[] };
  /** Forgets the failures of the owners `match` picks, so the next read tries them at once. */
  retry(match: (owner: Owner) => boolean): void;
  /**
   * The owners `match` picks left (disabled, uninstalled, their partition deleted): the scheduler forgets them, queued ones included, so a
   * backlog does not read them back in. Clearing what the index holds of them is the caller's.
   */
  drop(match: (owner: Owner) => boolean): void;
  close(): void;
}

/**
 * A derived index's one scheduler (113 item 20): marks before the owner's commit, derives after it, and on a read derives what is stale,
 * one owner inline or a backlog one per turn. A mark that fails does not stop the owner's write; the owner is then read as stale by this
 * process, and its later writes do not wait on the index again until it is derived. Lock order: the owner's write lock is held while the
 * mark is written to the index, never the reverse.
 */
export function derivedIndex<Owner>(registration: DerivedIndexRegistration<Owner>, options: DerivedIndexOptions = {}): DerivedIndex<Owner> {
  const now = options.now ?? Date.now, retryAfter = options.retryAfterMs ?? 30_000;
  // Marked in the index and not derived since: a write does not mark it again.
  const marked = new Set<string>();
  // The mark could not be written: stale in this process whatever the index says.
  const suspect = new Map<string, Owner>();
  const failed = new Map<string, { readonly owner: Owner; readonly at: number }>();
  const joined = new Map<string, { owner: Owner; readonly mark: () => void; readonly derive: () => void }>();
  const backlog = new Map<string, Owner>();
  let turn: NodeJS.Immediate | undefined, markRetry: NodeJS.Immediate | undefined, derivedCount = 0, failedCount = 0;

  const scheduleSuspectMarks = () => {
    if (markRetry || !suspect.size) return;
    markRetry = setImmediate(() => {
      markRetry = undefined;
      for (const [key, owner] of [...suspect]) {
        try {
          registration.mark(owner);
          suspect.delete(key);
          marked.add(key);
        } catch {
          // Remains suspect in memory for the next refresh or retry.
        }
      }
    });
    markRetry.unref();
  };

  const stale = (key: string, owner: Owner) => {
    if (suspect.has(key)) return true;
    try { return registration.stale(owner); } catch { return true; }
  };
  type Job = { owner: Owner; steps: Generator<void, boolean> };
  const jobs = new Map<string, Job>();
  // A reader can already be waiting before the first page starts. One promise covers the queue and every page.
  const waiting = new Map<string, { done: Promise<DerivedResult>; finish(result: DerivedResult): void }>();
  const finish = (key: string, outcome: DerivedResult) => {
    waiting.get(key)?.finish(outcome);
    waiting.delete(key);
  };
  const cancel = (key: string) => {
    const job = jobs.get(key);
    if (job) {
      jobs.delete(key);
      backlog.delete(key);
      try {
        job.steps.return(false);
      } catch {
        // Cancelling a stale generator must never fail or roll back the owner's write transaction.
      } finally {
        finish(key, "failed");
      }
    }
  };
  const derive = (owner: Owner): DerivedResult => {
    const key = registration.key(owner);
    // An immediate read (a reminder or a committed write) also consumes a queued refresh.
    const queued = backlog.delete(key), job = jobs.get(key);
    let read = false;
    try {
      const work = job?.steps ?? registration.derive(owner);
      if (typeof work === "boolean") read = work;
      else {
        const next = work.next();
        if (!next.done) {
          if (!job) jobs.set(key, { owner, steps: work });
          backlog.set(key, owner);
          if (!turn) drainOne(); else turn.ref();
          return "pending";
        }
        read = next.value;
      }
    } catch { /* failed below */ }
    jobs.delete(key);
    finish(key, read ? "derived" : "failed");
    if (queued) {
      if (read) derivedCount++;
      else failedCount++;
    }
    if (!read) {
      if (suspect.has(key)) scheduleSuspectMarks();
      failed.set(key, { owner, at: now() });
      return "failed";
    }
    failed.delete(key);
    suspect.delete(key);
    marked.delete(key);
    return "derived";
  };
  const drainOne = () => {
    turn = setImmediate(() => {
      const next = backlog.entries().next();
      if (!next.done) {
        const [key, owner] = next.value;
        if (jobs.has(key) || stale(key, owner)) derive(owner);
        else {
          backlog.delete(key);
          failed.delete(key);
          finish(key, "derived");
        }
      }
      turn = undefined;
      if (backlog.size) drainOne();
      else {
        const counts = [derivedCount, failedCount] as const;
        derivedCount = failedCount = 0;
        options.drained?.(...counts);
      }
    });
    if (!jobs.size && !waiting.size) turn.unref();
  };

  return {
    join(hooks, owner) {
      const key = registration.key(owner);
      let entry = joined.get(key);
      if (!entry) {
        const made = {
          owner,
          mark: () => {
            try { cancel(key); } catch { /* never roll back the owner's write */ }
            failed.delete(key);
            // Already marked, or known stale here after a mark that did not go in: the write does not wait on the index again.
            if (marked.has(key) || suspect.has(key)) return;
            try {
              registration.mark(made.owner);
              marked.add(key);
            } catch {
              suspect.set(key, made.owner);
              scheduleSuspectMarks();
            }
          },
          derive: () => { derive(made.owner); },
        };
        joined.set(key, made);
        entry = made;
      }
      entry.owner = owner;
      hooks.beforeCommit(entry.mark, true);
      hooks.afterCommit(entry.derive, true);
    },
    derive: owner => jobs.has(registration.key(owner)) ? "pending" : derive(owner),
    settled(owner) {
      const key = registration.key(owner);
      if (!backlog.has(key)) return Promise.resolve(failed.has(key) ? "failed" : "derived");
      turn?.ref();
      const current = waiting.get(key);
      if (current) return current.done;
      let finish!: (result: DerivedResult) => void;
      const done = new Promise<DerivedResult>(resolve => { finish = resolve; });
      waiting.set(key, { done, finish });
      return done;
    },
    refresh(owners) {
      const unavailable: Owner[] = [], due: Owner[] = [];
      for (const owner of owners) {
        const key = registration.key(owner);
        if (!stale(key, owner)) continue;
        const failure = failed.get(key);
        if (failure && now() < failure.at + retryAfter) unavailable.push(owner);
        else due.push(owner);
      }
      if (due.length === 1 && !turn) {
        const result = derive(due[0]!);
        if (result === "pending") return { pending: due, unavailable };
        if (result === "failed") unavailable.push(due[0]!);
        return { pending: [], unavailable };
      }
      for (const owner of due) backlog.set(registration.key(owner), owner);
      if (backlog.size && !turn) drainOne();
      return { pending: due, unavailable };
    },
    retry(match) {
      for (const [key, job] of jobs) if (match(job.owner)) cancel(key);
      for (const [key, { owner }] of failed) if (match(owner)) failed.delete(key);
    },
    drop(match) {
      for (const [key, job] of jobs) if (match(job.owner)) cancel(key);
      for (const [key, { owner }] of failed) if (match(owner)) failed.delete(key);
      for (const [key, owner] of [...backlog, ...suspect]) {
        if (!match(owner)) continue;
        backlog.delete(key);
        finish(key, "failed");
        suspect.delete(key);
      }
      for (const [key, { owner }] of joined) {
        if (!match(owner)) continue;
        marked.delete(key);
        joined.delete(key);
      }
    },
    close() {
      if (turn) clearImmediate(turn);
      turn = undefined;
      if (markRetry) clearImmediate(markRetry);
      markRetry = undefined;
      for (const key of jobs.keys()) cancel(key);
      for (const key of waiting.keys()) finish(key, "failed");
      for (const held of [backlog, failed, suspect, joined, marked]) held.clear();
    },
  };
}
