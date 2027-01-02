import { createHash } from "node:crypto";
import type { SyncSubjectDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ReportedChange } from "@molis-ai/molis-work-service-scheduler";
import type { ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

/**
 * What became of an owner's things as records that another device wrote came in (120-4, S-partition-wake-scope): its rows are looked at just before and just after, as it says
 * which of them are which thing (`PluginSyncCollection.subjects`). Only whether they are the same is kept of them, and only as long as that takes.
 */
export type SyncedChange = Omit<ReportedChange, "subject"> & { readonly kind: string; readonly id: string };
type Stands = ReadonlyMap<string, { readonly kind: string; readonly id: string; readonly digest: string; readonly state?: string; readonly revision?: string }>;
type Row = Readonly<Record<string, unknown>>;

const quoted = (name: string) => `"${name}"`;
const word = (value: unknown): string | undefined => typeof value === "string" && value ? value : typeof value === "number" || typeof value === "bigint" ? String(value) : undefined;
/** What a record's key ends with, or the whole of a plain one: the id of the one thing it is, or what several are found by. */
function endOf(key: string): string | undefined {
  if (!key.startsWith("[")) return key;
  try { const last: unknown = (JSON.parse(key) as unknown[]).at(-1); return typeof last === "string" ? last : undefined; }
  catch { return undefined; }
}
function digestOf(rows: readonly Row[]): string {
  const hash = createHash("sha256");
  for (const row of rows) { hash.update("\n"); for (const value of Object.values(row)) { hash.update(value instanceof Uint8Array ? value : `${typeof value}:${String(value)}`); hash.update("\0"); } }
  return hash.digest("base64");
}
function rowsOf(db: ReplicaDatabase, { table, id, record = [id] }: SyncSubjectDeclaration, keys: readonly string[]): readonly Row[] {
  if (record === "all") return db.prepare(`SELECT * FROM ${quoted(table)}`).all() as Row[];
  const read = db.prepare(`SELECT * FROM ${quoted(table)} WHERE ${record.map(column => `${quoted(column)} = ?`).join(" OR ")}`);
  return [...new Set(keys.flatMap(key => endOf(key) ?? []))].flatMap(end => read.all(...record.map(() => end)) as Row[]);
}
function standsIn(db: ReplicaDatabase, subjects: readonly SyncSubjectDeclaration[], keys: readonly string[]): Stands {
  const found = new Map<string, { kind: string; id: string; digest: string; state?: string; revision?: string }>();
  for (const subject of keys.length ? subjects : []) {
    const parts = (subject.parts ?? []).map(({ table, of }) => db.prepare(`SELECT * FROM ${quoted(table)} WHERE ${quoted(of)} = ? ORDER BY rowid`));
    for (const row of rowsOf(db, subject, keys)) {
      const id = word(row[subject.id]), { kind } = subject, state = subject.state && word(row[subject.state]), revision = subject.revision && word(row[subject.revision]);
      if (id !== undefined) found.set(JSON.stringify([kind, id]), { kind, id, digest: digestOf([row, ...parts.flatMap(part => part.all(id) as Row[])]), ...(state ? { state } : {}), ...(revision ? { revision } : {}) });
    }
  }
  return found;
}
function becameOf(before: Stands, after: Stands): readonly SyncedChange[] {
  return [...[...after].flatMap(([key, { digest, ...now }]) => before.get(key)?.digest === digest ? [] : [{ ...now, ...(before.has(key) ? {} : { made: true }) }]),
    ...[...before].flatMap(([key, { kind, id }]) => after.has(key) ? [] : [{ kind, id, gone: true }])];
}

/** The same replica, which tells what became of these things each time something of another device's was taken in. It is there by then. */
export function tellingReplica<R extends SyncReplicaAdapter>(replica: R, db: ReplicaDatabase, subjects: readonly SyncSubjectDeclaration[], tell: (changes: readonly SyncedChange[]) => void): R {
  const takeIn = (keys: readonly string[], run: () => void): void => {
    const before = standsIn(db, subjects, keys);
    run();
    const changes = becameOf(before, standsIn(db, subjects, keys));
    if (changes.length) tell(changes);
  };
  return { ...replica,
    receive: (event, options) => takeIn([event.key], () => replica.receive(event, options)),
    resolve: (key, choice, revision, state) => takeIn([key], () => replica.resolve(key, choice, revision, state)),
    ...(replica.retryWaiting ? { retryWaiting: () => takeIn(replica.conflicts().flatMap(({ key, waiting }) => waiting ? [key] : []), () => replica.retryWaiting!()) } : {}),
    ...(replica.restoreRecovery ? { restoreRecovery: (id: string, choice: "local" | "remote", revision: number) => { const key = replica.inspectRecovery?.(id)?.key; takeIn(key === undefined ? [] : [key], () => replica.restoreRecovery!(id, choice, revision)); } } : {}) };
}
