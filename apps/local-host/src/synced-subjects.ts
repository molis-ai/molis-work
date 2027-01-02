import { createHash } from "node:crypto";
import type { ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { PluginSyncCollection, SyncSubjectDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncEvent, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ReportedChange } from "@molis-ai/molis-work-service-scheduler";
import { forwardConflictPages, type ReplicaDatabase, type SqliteReplica } from "@molis-ai/molis-work-sync-journal";

/**
 * What became of an owner's things as records that another device wrote came in (120-4, S-partition-wake-scope): its rows are looked at just before and just after, as it says
 * which of them are which thing (`PluginSyncCollection.subjects`). Only whether they are the same is kept of them, and only as long as that takes.
 */
export type SyncedChange = Omit<ReportedChange, "subject"> & { readonly kind: string; readonly id: string };
type Told = Pick<PluginSyncCollection, "subjects" | "sections" | "aggregates"> & { /** Whose they are. */ readonly plugin_uuid?: string };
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
/** The columns of a table that go from device to device, where the collection names them: what each device counts for itself is no change of anything. */
function carried({ sections, aggregates = [] }: Told, table: string): ReadonlySet<string> | undefined {
  for (const { tables, sequenceFields } of sections?.business ?? []) { const found = tables.find(({ name }) => name === table); if (found) return new Set(found.columns.filter(column => !sequenceFields.includes(column))); }
  const found = aggregates.find(one => one.table === table) ?? aggregates.flatMap(({ children }) => children).find(one => one.table === table);
  return found && new Set(found.columns);
}
function digestOf(row: Row, columns: ReadonlySet<string> | undefined): string {
  const hash = createHash("sha256");
  for (const [column, value] of Object.entries(row)) if (!columns || columns.has(column)) { hash.update(`${column}:${typeof value}:`); hash.update(value instanceof Uint8Array ? value : String(value)); hash.update("\0"); }
  return hash.digest("base64");
}
function isGone(row: Row, { column, is, at }: NonNullable<SyncSubjectDeclaration["gone"]>): boolean {
  let value = row[column];
  if (at !== undefined) {
    try { value = at.slice(1).split("/").reduce<unknown>((now, name) => (now as Row | null | undefined)?.[name.replaceAll("~1", "/").replaceAll("~0", "~")], JSON.parse(String(value))); }
    catch { return false; }
  }
  return is ? is.includes(String(value)) : value !== null && value !== undefined;
}
function rowsOf(db: ReplicaDatabase, { table, id, record = [id] }: SyncSubjectDeclaration, keys: readonly string[]): readonly Row[] {
  if (record === "all") return db.prepare(`SELECT * FROM ${quoted(table)}`).all() as Row[];
  const read = db.prepare(`SELECT * FROM ${quoted(table)} WHERE ${record.map(column => `${quoted(column)} = ?`).join(" OR ")}`);
  return [...new Set(keys.flatMap(key => endOf(key) ?? []))].flatMap(end => read.all(...record.map(() => end)) as Row[]);
}
function grouped(rows: Iterable<readonly [string | undefined, Row]>): ReadonlyMap<string | undefined, readonly Row[]> {
  const found = new Map<string | undefined, Row[]>();
  for (const [name, row] of rows) { const of = found.get(name); if (of) of.push(row); else found.set(name, [row]); }
  return found;
}
/** The rows of a table by what names them in one of its columns. Where one record is all there is, they are read once and not for each. */
function byName(db: ReplicaDatabase, table: string, of: string, all: boolean): (id: string) => readonly Row[] {
  if (!all) { const read = db.prepare(`SELECT * FROM ${quoted(table)} WHERE ${quoted(of)} = ?`); return id => read.all(id) as Row[]; }
  const rows = grouped((db.prepare(`SELECT * FROM ${quoted(table)}`).all() as Row[]).map(row => [word(row[of]), row]));
  return id => rows.get(id) ?? [];
}
/** The links of the plugin's things in the ledger that the collection carries beside its own tables (`relation-edges`), by each end: what one is given and what it hands over. */
function linksOf(db: ReplicaDatabase, { sections, plugin_uuid }: Told): (kind: string, id: string) => readonly Row[] {
  if (!sections?.platform.includes("relation-edges")) return () => [];
  const found = grouped((db.prepare("SELECT edge_key, revision, relation_type, source_json, target_json, state FROM context_edges").all() as Row[]).flatMap(row => [row.source_json, row.target_json].flatMap(end => {
    const { module, plugin_id, object_type, id } = JSON.parse(String(end)) as ObjectRef;
    return module === "plugins" && plugin_id === plugin_uuid ? [[JSON.stringify([object_type, id]), row] as const] : [];
  })));
  return (kind, id) => found.get(JSON.stringify([kind, id])) ?? [];
}
function standsIn(db: ReplicaDatabase, told: Told, keys: readonly string[]): Stands {
  const found = new Map<string, { kind: string; id: string; digest: string; state?: string; revision?: string }>();
  if (!keys.length) return found;
  const links = linksOf(db, told);
  for (const subject of told.subjects ?? []) {
    const { kind, state: stands } = subject, all = subject.record === "all", own = carried(told, subject.table), elsewhere = typeof stands === "object" ? byName(db, stands.table, stands.of, all) : undefined;
    const parts = (subject.parts ?? []).map(({ table, of }) => ({ read: byName(db, table, of, all), columns: carried(told, table) }));
    for (const row of rowsOf(db, subject, keys)) {
      const id = word(row[subject.id]);
      if (id === undefined || subject.gone && isGone(row, subject.gone)) continue;
      const state = word(typeof stands === "string" ? row[stands] : stands && elsewhere?.(id)[0]?.[stands.column]), revision = subject.revision && word(row[subject.revision]);
      // In no order of their own: where its parts stand in their table says nothing of it.
      const digest = [state, digestOf(row, own), ...parts.map(({ read, columns }) => read(id).map(part => digestOf(part, columns)).sort()), links(kind, id).map(link => digestOf(link, undefined)).sort()].join(";");
      found.set(JSON.stringify([kind, id]), { kind, id, digest, ...(state ? { state } : {}), ...(revision ? { revision } : {}) });
    }
  }
  return found;
}
function becameOf(before: Stands, after: Stands): readonly SyncedChange[] {
  return [...[...after].flatMap(([key, { digest, ...now }]) => before.get(key)?.digest === digest ? [] : [{ ...now, ...(before.has(key) ? {} : { made: true }) }]),
    ...[...before].flatMap(([key, { kind, id }]) => after.has(key) ? [] : [{ kind, id, gone: true }])];
}

/** The same replica, which tells what became of these things each time something of another device's was taken in. It is there by then. */
export function tellingReplica<R extends SyncReplicaAdapter & Partial<Pick<SqliteReplica, "inspectReceive">>>(replica: R, db: ReplicaDatabase, told: Told, tell: (changes: readonly SyncedChange[]) => void): R {
  const takeIn = (keys: readonly string[], run: () => void): void => {
    const before = standsIn(db, told, keys);
    run();
    const changes = becameOf(before, standsIn(db, told, keys));
    if (changes.length) tell(changes);
  };
  /** Most of what comes is this device's own, or known: nothing is read for that. */
  const taken = (event: SyncEvent, options: Parameters<R["receive"]>[1]) => { const how = replica.inspectReceive?.(event, options); return how === undefined || how === "apply" || how === "conflict"; };
  return forwardConflictPages(replica, { ...replica,
    receive: (event, options) => { if (taken(event, options)) takeIn([event.key], () => replica.receive(event, options)); else replica.receive(event, options); },
    resolve: (key, choice, revision, state) => takeIn([key], () => replica.resolve(key, choice, revision, state)),
    ...(replica.retryWaiting ? { retryWaiting: () => takeIn(replica.conflicts().flatMap(({ key, waiting }) => waiting ? [key] : []), () => replica.retryWaiting!()) } : {}),
    ...(replica.restoreRecovery ? { restoreRecovery: (id: string, choice: "local" | "remote", revision: number) => { const key = replica.inspectRecovery?.(id)?.key; takeIn(key === undefined ? [] : [key], () => replica.restoreRecovery!(id, choice, revision)); } } : {}) });
}
