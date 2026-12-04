import type { LibraryTransactionHooks } from "./library-commit.js";

/** Whether an owner still stands: `gone` only when that is known; a read that cannot tell is `unknown`. */
export type DerivedStanding = "current" | "gone" | "unknown";

/** What deriving one owner did: read and replaced, forgotten because it is gone, or failed (what the index held of it stays). */
export type DerivedResult = "derived" | "forgotten" | "failed";

/**
 * How one derived index reads its owners. The index is a cache of facts each owner keeps in its own library: it only ever reads them,
 * and what it clears is only what it derived itself.
 */
export interface DerivedIndexRegistration<Owner> {
  key(owner: Owner): string;
  /** Whether the index holds nothing current of the owner: never derived, or marked since. */
  stale(owner: Owner): boolean;
  /** Writes the owner's mark where the index keeps it; runs inside the owner's transaction, right before its `COMMIT`. */
  mark(owner: Owner): void;
  standing(owner: Owner): DerivedStanding;
  /** Reads the owner and replaces what the index holds of it; false when it cannot be read now. */
  derive(owner: Owner): boolean;
  /** Clears what the index derived of an owner that is gone, and nothing else. */
  forget(owner: Owner): void;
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
  /** Derives one owner now, after asking whether it still stands. */
  derive(owner: Owner): DerivedResult;
  /**
   * For a reader: the stale ones among `owners`. One, with no backlog, is derived now; more go to the backlog, derived one per turn of the
   * event loop. `pending` are those not derived yet, `unavailable` those that failed (now or within `retryAfterMs`).
   */
  refresh(owners: readonly Owner[]): { readonly pending: Owner[]; readonly unavailable: Owner[] };
  /** Forgets the failures of the owners `match` picks, so the next read tries them at once. */
  retry(match: (owner: Owner) => boolean): void;
  /**
   * The owners `match` picks left (disabled, uninstalled): the scheduler forgets them, queued ones included, so a backlog does not read
   * them back in. Clearing what the index holds of them is the caller's.
   */
  drop(match: (owner: Owner) => boolean): void;
  close(): void;
}

/**
 * A derived index's one scheduler (113 item 20): marks before the owner's commit, derives after it, and on a read derives what is stale,
 * one owner inline or a backlog one per turn. A mark that fails does not stop the owner's write; the owner is then read as stale by this
 * process. Lock order: the owner's write lock is held while the mark is written to the index, never the reverse.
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
  let turn: NodeJS.Immediate | undefined, derivedCount = 0, failedCount = 0;

  const stale = (key: string, owner: Owner) => {
    if (suspect.has(key)) return true;
    try { return registration.stale(owner); } catch { return true; }
  };
  const derive = (owner: Owner): DerivedResult => {
    const key = registration.key(owner);
    let standing: DerivedStanding;
    try { standing = registration.standing(owner); } catch { standing = "unknown"; }
    try {
      if (standing === "gone") registration.forget(owner);
      else if (standing === "unknown" || !registration.derive(owner)) {
        failed.set(key, { owner, at: now() });
        return "failed";
      }
    } catch {
      failed.set(key, { owner, at: now() });
      return "failed";
    }
    failed.delete(key);
    suspect.delete(key);
    marked.delete(key);
    return standing === "gone" ? "forgotten" : "derived";
  };
  const drainOne = () => {
    turn = setImmediate(() => {
      turn = undefined;
      // `drop` may have emptied the backlog since this turn was scheduled.
      const next = backlog.entries().next();
      if (!next.done) {
        const [key, owner] = next.value;
        backlog.delete(key);
        if (stale(key, owner)) {
          if (derive(owner) === "failed") failedCount++;
          else derivedCount++;
        }
      }
      if (backlog.size) drainOne();
      else {
        const counts = [derivedCount, failedCount] as const;
        derivedCount = failedCount = 0;
        options.drained?.(...counts);
      }
    });
    turn.unref();
  };

  return {
    join(hooks, owner) {
      const key = registration.key(owner);
      let entry = joined.get(key);
      if (!entry) {
        const made = {
          owner,
          mark: () => {
            failed.delete(key);
            if (marked.has(key)) return;
            try {
              registration.mark(made.owner);
              marked.add(key);
            } catch { suspect.set(key, made.owner); }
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
    derive,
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
        if (derive(due[0]!) === "failed") unavailable.push(due[0]!);
        return { pending: [], unavailable };
      }
      for (const owner of due) backlog.set(registration.key(owner), owner);
      if (backlog.size && !turn) drainOne();
      return { pending: due, unavailable };
    },
    retry(match) {
      for (const [key, { owner }] of failed) if (match(owner)) failed.delete(key);
    },
    drop(match) {
      for (const [key, { owner }] of failed) if (match(owner)) failed.delete(key);
      for (const [key, owner] of [...backlog, ...suspect]) {
        if (!match(owner)) continue;
        backlog.delete(key);
        suspect.delete(key);
      }
      for (const [key, { owner }] of joined) if (match(owner)) marked.delete(key);
    },
    close() {
      if (turn) clearImmediate(turn);
      turn = undefined;
      backlog.clear();
    },
  };
}
