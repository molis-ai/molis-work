/**
 * A derived index: rows the Host reads out of their owners' libraries after a commit and keeps in a Home store of its own, so a reader does
 * not open every library. It is never a second copy of a fact: it can be dropped at any time and read again from the owners, it has no
 * version or format marker of its own (an index whose layout changed is simply dropped and rebuilt), and only the Host writes it. Whatever
 * goes wrong with it leaves the owners' writes as they were: an owner it could not read is only missing from it for a while.
 *
 * Every read of an owner first asks where that owner stands (installed, enabled, not revoked): one known to be gone is forgotten, never
 * read (C-09), whether the read follows a commit or is part of a rebuild. One whose standing cannot be told right now (a read error, a
 * refused store) is a failed read, never a forgotten owner. The floor: a derived index never deletes anyone else's fact. `forget` drops
 * only the rows the index itself holds; the owner's own records (its library, what it registered with a service) are never touched.
 */
export interface DerivedIndexRegistration<Owner> {
  /** Names the index in what a rebuild reports. */
  readonly name: string;
  /** Drops everything the index holds; every owner is unread until it is read again. */
  clear(): void;
  /** The owners to read in a rebuild, as they stand when it starts. */
  owners(): readonly Owner[] | Promise<readonly Owner[]>;
  /**
   * Where `owner` stands now, asked right before each read: `current` is read, `gone` (known to be uninstalled, disabled or revoked) is
   * forgotten, `unknown` (its standing could not be read) is a failed read and keeps what the index holds. A throw counts as `unknown`.
   */
  standing(owner: Owner): DerivedOwnerStanding;
  /** Reads `owner` and replaces what the index holds of it; false or a throw: not read now, read again later. */
  derive(owner: Owner): boolean;
  /** Drops what the index itself holds of an owner that is gone; never the owner's own records or anything another store holds. */
  forget(owner: Owner): void;
}

export type DerivedOwnerStanding = "current" | "gone" | "unknown";

export type DerivedOwnerOutcome = "derived" | "failed" | "forgotten";

/** Reads one owner into the index, or forgets it when it is known to be gone. Never throws: the index is the only thing that can lag. */
export function deriveOwner<Owner>(registration: DerivedIndexRegistration<Owner>, owner: Owner): DerivedOwnerOutcome {
  try {
    const standing = registration.standing(owner);
    if (standing === "gone") {
      registration.forget(owner);
      return "forgotten";
    }
    if (standing !== "current") return "failed";
    return registration.derive(owner) ? "derived" : "failed";
  } catch {
    return "failed";
  }
}

export interface DerivedIndexRebuildStats {
  readonly name: string;
  readonly owners: number;
  readonly derived: number;
  readonly failed: number;
  readonly forgotten: number;
  /** Wall time from the start to the last owner read, turns spent waiting included. */
  readonly ms: number;
  /** Stopped before every owner was read (the Host closed). */
  readonly stopped: boolean;
  /** Clearing or listing the owners failed: the index is left to the reads after commits. */
  readonly error?: unknown;
}

export interface DerivedIndexRebuild {
  /** Settles once every owner was visited, the rebuild was stopped, or clearing or listing failed; never rejects. */
  readonly done: Promise<DerivedIndexRebuildStats>;
  /** Whether the rebuild has not finished yet. */
  running(): boolean;
  /**
   * Reads no further owner; settles with `done`, after the listing of the owners when one is under way (it may borrow a store the caller is
   * about to close).
   */
  stop(): Promise<DerivedIndexRebuildStats>;
}

/**
 * Drops the index and reads every owner again, one owner per event-loop turn (`setImmediate`) and starting on a turn of its own, so the
 * Host keeps answering while it runs. The turns keep the process alive while it runs (an unreferenced turn would wait for the next
 * unrelated I/O in an idle Host); `stop()` ends them when the Host closes. A reader meanwhile sees the owners not read yet as not read
 * (the index's own "still being read" answer), never an empty result passed off as complete.
 */
export function rebuildDerivedIndex<Owner>(registration: DerivedIndexRegistration<Owner>): DerivedIndexRebuild {
  const started = performance.now();
  let stopped = false, finished = false, listing = false, turn: NodeJS.Immediate | undefined, settle!: (stats: DerivedIndexRebuildStats) => void;
  const counts = { owners: 0, derived: 0, failed: 0, forgotten: 0 };
  const done = new Promise<DerivedIndexRebuildStats>(resolve => { settle = resolve; });
  const finish = (error?: unknown) => {
    if (finished) return;
    finished = true;
    settle({ name: registration.name, ...counts, ms: Math.round(performance.now() - started), stopped, ...(error === undefined ? {} : { error }) });
  };
  const next = (queue: readonly Owner[], at: number) => {
    if (stopped || at >= queue.length) {
      finish();
      return;
    }
    turn = setImmediate(() => {
      turn = undefined;
      if (stopped) {
        finish();
        return;
      }
      counts[deriveOwner(registration, queue[at]!)]++;
      next(queue, at + 1);
    });
  };
  // Even dropping the index waits for a turn of its own: the caller (the Host getting ready) returns first.
  turn = setImmediate(() => {
    turn = undefined;
    if (stopped) {
      finish();
      return;
    }
    listing = true;
    void (async () => {
      registration.clear();
      const owners = await registration.owners();
      counts.owners = owners.length;
      next(owners, 0);
    })().catch(finish).finally(() => { listing = false; });
  });
  return {
    done,
    running: () => !finished,
    stop() {
      stopped = true;
      if (turn) {
        clearImmediate(turn);
        turn = undefined;
      }
      // A listing under way finishes the rebuild itself once it returns (`next` sees `stopped`).
      if (!listing) finish();
      return done;
    },
  };
}
