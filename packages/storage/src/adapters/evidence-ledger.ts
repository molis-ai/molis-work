import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_EVIDENCE_COLLECT_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { withHomeDatabase, withHomeTransaction, type HomeTables } from "../home-database.js";
import type { EvidenceContentStore } from "./evidence-content.js";

/** Who holds a body: the partition and installation are the Host's, `holder_key` the plugin's (its object, e.g. a source or a material). */
export interface EvidenceHolder {
  readonly partition_id: string;
  readonly owner_install: string;
  readonly holder_key: string;
}

export interface EvidenceHoldRecord extends EvidenceHolder {
  readonly content_ref: string;
  readonly held_at: string;
}

/**
 * The platform's ledger of who holds which evidence body (specs/unified-partition-plugins §5, SLIM-05):
 * the bodies stay in the Home's content-addressed pool (`evidence-content.ts`, shared by every partition),
 * and the hold ledger lives in `home/home.db` (`EVIDENCE_HOME_TABLES`), recording each reference by
 * `(content_ref, partition_id, owner_install, holder_key)` so unreferenced bodies can be collected safely.
 * Collection requires `evidence:collect` (S-98) and deletes only bodies with zero remaining holds anywhere.
 */
export const EVIDENCE_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "packages/storage",
  schema: `
CREATE TABLE IF NOT EXISTS evidence_collection_pending (
  content_ref TEXT PRIMARY KEY NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence_holds (
  content_ref TEXT NOT NULL CHECK (length(content_ref) BETWEEN 1 AND 200),
  partition_id TEXT NOT NULL,
  owner_install TEXT NOT NULL,
  holder_key TEXT NOT NULL CHECK (length(holder_key) BETWEEN 1 AND 200),
  held_at TEXT NOT NULL,
  PRIMARY KEY (content_ref, partition_id, owner_install, holder_key)
);
CREATE INDEX IF NOT EXISTS evidence_holds_by_holder ON evidence_holds (partition_id, owner_install, holder_key);
CREATE INDEX IF NOT EXISTS evidence_holds_by_install ON evidence_holds (owner_install);
`,
};

const REF = /^molis-work-evidence\/sha256\/[0-9a-f]{64}$/u;

export function openEvidenceLedger(home: string, options: { now?: () => Date } = {}): EvidenceLedger {
  return new EvidenceLedger(home, options.now ?? (() => new Date()));
}

export class EvidenceLedger {
  constructor(private readonly home: string, private readonly now: () => Date) {}

  /** Records that `holder` holds each body; holding one twice is one hold. */
  hold(holder: EvidenceHolder, refs: readonly string[]): number {
    checkHolder(holder);
    const items = unique(refs);
    const at = this.now().toISOString();
    return withHomeTransaction(this.home, EVIDENCE_HOME_TABLES, db => {
      let added = 0;
      for (const ref of items) {
        added += Number(db.prepare("INSERT OR IGNORE INTO evidence_holds VALUES (?, ?, ?, ?, ?)")
          .run(ref, holder.partition_id, holder.owner_install, holder.holder_key, at).changes);
      }
      return added;
    });
  }

  /** Drops `holder`'s hold on each body; the bodies themselves stay until the platform collects them. */
  release(holder: EvidenceHolder, refs: readonly string[]): number {
    checkHolder(holder);
    const items = unique(refs);
    return withHomeTransaction(this.home, EVIDENCE_HOME_TABLES, db => {
      let released = 0;
      for (const ref of items) {
        released += Number(db.prepare("DELETE FROM evidence_holds WHERE content_ref = ? AND partition_id = ? AND owner_install = ? AND holder_key = ?")
          .run(ref, holder.partition_id, holder.owner_install, holder.holder_key).changes);
      }
      return released;
    });
  }

  /**
   * The platform's own clean-up when an installation goes without keeping its data, or a partition is deleted: drops those holds and deletes
   * each body that nobody holds any more. Failed deletes remain pending even when this installation has no more holds.
   */
  forgetAndCollect(content: Pick<EvidenceContentStore, "collect">, scope: { readonly install_id: string; readonly partition_id?: string } | { readonly partition_id: string }): { deleted: string[]; kept: string[] } {
    const [where, parameters] = "install_id" in scope ? installScope(scope.install_id, scope.partition_id) : ["partition_id = ?", [scope.partition_id]] as const;
    const released = withHomeTransaction(this.home, EVIDENCE_HOME_TABLES, db => {
      const refs = db.prepare(`SELECT DISTINCT content_ref FROM evidence_holds WHERE ${where}`).all(...parameters).map(row => String(row.content_ref));
      db.prepare(`DELETE FROM evidence_holds WHERE ${where}`).run(...parameters);
      queueCollection(db, refs);
      return refs;
    });
    return this.drain(content, released);
  }

  /** The holds of one body, for diagnostics and tests; a plugin is never given another's holds. */
  holdsOf(ref: string): EvidenceHoldRecord[] {
    return withHomeDatabase(this.home, EVIDENCE_HOME_TABLES, ({ reader }) =>
      reader.prepare("SELECT content_ref, partition_id, owner_install, holder_key, held_at FROM evidence_holds WHERE content_ref = ? ORDER BY partition_id, owner_install, holder_key")
        .all(ref).map(row => ({
          content_ref: String(row.content_ref),
          partition_id: String(row.partition_id),
          owner_install: String(row.owner_install),
          holder_key: String(row.holder_key),
          held_at: String(row.held_at),
        })));
  }

  isHeld(ref: string): boolean {
    return withHomeDatabase(this.home, EVIDENCE_HOME_TABLES, ({ reader }) => heldIn(reader, ref));
  }

  /**
   * Deletes the candidate bodies nobody holds. Only a caller carrying `evidence:collect` reaches it (S-98; from batch 109 Feed triggers its
   * collection here). Whoever triggers it, what is deleted is the ledger's decision: a body any partition or installation still holds is kept.
   */
  collect(caller: { readonly permissions: readonly string[] }, content: Pick<EvidenceContentStore, "collect">, candidates: Iterable<string>): { deleted: string[]; kept: string[] } {
    if (!caller.permissions.includes(PLUGIN_EVIDENCE_COLLECT_PERMISSION)) throw new ActionError("actions.forbidden", "Evidence collection requires platform permission", { text_key: "common.error.forbidden" });
    const refs = unique([...candidates]);
    withHomeTransaction(this.home, EVIDENCE_HOME_TABLES, db => queueCollection(db, refs));
    return this.drain(content, refs);
  }

  /**
   * Drops `holder`'s holds (on exactly `refs`, or every one it has when `refs` is `"all"`), then deletes each candidate body nobody holds
   * any more. Commit the candidates with the release, then recheck holds under the writer lock. A new holder sees the body kept or the
   * body gone (and writes it again), never one about to be deleted. Only a caller carrying `evidence:collect` reaches it (S-98).
   */
  releaseAndCollect(caller: { readonly permissions: readonly string[] }, content: Pick<EvidenceContentStore, "collect">, holder: EvidenceHolder,
    refs: readonly string[] | "all", candidates: readonly string[]): { released: number; deleted: string[]; kept: string[] } {
    if (!caller.permissions.includes(PLUGIN_EVIDENCE_COLLECT_PERMISSION)) throw new ActionError("actions.forbidden", "Evidence collection requires platform permission", { text_key: "common.error.forbidden" });
    checkHolder(holder);
    const bodies = unique(candidates);
    const named = refs === "all" ? null : unique(refs);
    const count = withHomeTransaction(this.home, EVIDENCE_HOME_TABLES, db => {
      let released = 0;
      if (named === null) {
        released = Number(db.prepare("DELETE FROM evidence_holds WHERE partition_id = ? AND owner_install = ? AND holder_key = ?")
          .run(holder.partition_id, holder.owner_install, holder.holder_key).changes);
      } else {
        for (const ref of named) {
          released += Number(db.prepare("DELETE FROM evidence_holds WHERE content_ref = ? AND partition_id = ? AND owner_install = ? AND holder_key = ?")
            .run(ref, holder.partition_id, holder.owner_install, holder.holder_key).changes);
        }
      }
      queueCollection(db, bodies);
      return released;
    });
    return { released: count, ...this.drain(content, bodies) };
  }

  // A busy file must not stop another partition from reclaiming its own bodies. Only report
  // failures of the current request, after committing acknowledgements of successful removals.
  private drain(content: Pick<EvidenceContentStore, "collect">, requested: readonly string[]): { deleted: string[]; kept: string[] } {
    const own = new Set(requested);
    const receipt = { deleted: [] as string[], kept: [] as string[] };
    const collectionFailures: unknown[] = [];
    withHomeTransaction(this.home, EVIDENCE_HOME_TABLES, db => {
      const pending = db.prepare("SELECT content_ref FROM evidence_collection_pending").all();
      const done = db.prepare("DELETE FROM evidence_collection_pending WHERE content_ref = ?");
      for (const row of pending) {
        const ref = String(row.content_ref);
        let result;
        try {
          result = content.collect({ candidates: [ref], isReferenced: candidate => heldIn(db, candidate) });
        } catch (error) {
          if (own.has(ref)) collectionFailures.push(error);
          continue;
        }
        done.run(ref);
        if (own.has(ref)) {
          if (result.deleted.includes(ref)) receipt.deleted.push(ref);
          if (result.kept.includes(ref)) receipt.kept.push(ref);
        }
      }
    });
    if (collectionFailures.length) throw collectionFailures[0];
    return receipt;
  }

  close(): void {
    // Each method borrows and releases `home.db` atomically via `withHomeDatabase` / `withHomeTransaction`.
  }
}

type HoldScope = readonly [where: string, parameters: readonly string[]];
const installScope = (installId: string, partitionId?: string): HoldScope => partitionId === undefined ? ["owner_install = ?", [installId]]
  : ["owner_install = ? AND partition_id = ?", [installId, partitionId]];

function queueCollection(db: { prepare(sql: string): { run(ref: string): unknown } }, refs: readonly string[]): void {
  const insert = db.prepare("INSERT OR IGNORE INTO evidence_collection_pending (content_ref) VALUES (?)");
  for (const ref of refs) insert.run(ref);
}

function heldIn(db: { prepare(sql: string): { get(...params: unknown[]): unknown } }, ref: string): boolean {
  return db.prepare("SELECT 1 AS held FROM evidence_holds WHERE content_ref = ? LIMIT 1").get(ref) !== undefined;
}
function checkHolder(holder: EvidenceHolder): void {
  if (!holder.partition_id || !holder.owner_install || typeof holder.holder_key !== "string" || holder.holder_key.length < 1 || holder.holder_key.length > 200) {
    throw new ActionError("actions.input_invalid", "Incomplete evidence holder", { text_key: "common.error.invalid" });
  }
}
function unique(refs: readonly string[]): string[] {
  const set = new Set(refs);
  for (const ref of set) if (!REF.test(ref)) throw new ActionError("actions.input_invalid", "Invalid evidence content reference", { text_key: "common.error.invalid" });
  return [...set];
}
