import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { EVALUATION_HOME_TABLES } from "@molis-ai/molis-work-service-evaluation";
import { OBSERVATION_HOLDS_HOME_TABLES, OBSERVATION_HOME_TABLES, type ObservationLayer, type observationKeys } from "@molis-ai/molis-work-service-observation";
import { registerHomeTables, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";

// The `observation` block's tables as the Host's list registers them (`apps/local-host/src/home-stores.ts`), for tests that build the
// layer or the evaluation service without the Host: a block opens only for registered tables.
for (const tables of [OBSERVATION_HOLDS_HOME_TABLES, OBSERVATION_HOME_TABLES, EVALUATION_HOME_TABLES]) registerHomeTables(tables);

/**
 * Synchronous work on the Home's `observation` block, borrowed through the layer as its own reads borrow it (113-4 ②): `undefined` when the
 * block cannot be opened. Typed by the layer's own signature, so a test whose layer reaches it untyped still reads typed records.
 */
export function observed<T>(layer: ObservationLayer,
  work: (db: DatabaseSync, keys: ReturnType<typeof observationKeys>) => HomeDatabaseResult<T>): { readonly value: T } | undefined {
  return layer.writer.withDatabase(work);
}

/** The last change of that object on record was made at each of these times instead, by whoever made it. For a Host that a test has only over its pages. */
export async function changedAt(home: string, id: string, hoursAgo: readonly number[]): Promise<void> {
  const db = new DatabaseSync(join(home, "observation", "observation.db"), { enableForeignKeyConstraints: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const last = db.prepare("SELECT * FROM records WHERE fact = 'action.call' AND subjects LIKE ? ORDER BY seq DESC LIMIT 1"), about = `%"id":${JSON.stringify(id)},"version"%`;
    let row = last.get(about);
    // What was just done is written a moment later.
    for (let tries = 0; !row && tries < 100; tries += 1) { await new Promise(done => setTimeout(done, 100)); row = last.get(about); }
    if (!row) throw new Error(`no change of ${id} is on record`);
    const { seq, ...fields } = row, names = Object.keys(fields), add = db.prepare(`INSERT INTO records (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`);
    db.prepare("DELETE FROM records WHERE subjects LIKE ?").run(`%"id":${JSON.stringify(id)}%`);
    for (const [index, hours] of hoursAgo.entries()) add.run(...Object.values({ ...fields, record_id: `${String(fields.record_id)}-${index}`, occurred_at: new Date(Date.now() - hours * 3_600_000).toISOString() }));
  } finally { db.close(); }
}

/** What was done in the last hour was done that many hours ago. */
export function doneAgo(layer: ObservationLayer, hours: number): void {
  layer.flush();
  observed(layer, db => {
    const rows = db.prepare("SELECT seq, occurred_at FROM records WHERE occurred_at > ?").all(new Date(Date.now() - 3_600_000).toISOString()) as { seq: number; occurred_at: string }[], move = db.prepare("UPDATE records SET occurred_at = ? WHERE seq = ?");
    for (const { seq, occurred_at } of rows) move.run(new Date(Date.parse(occurred_at) - hours * 3_600_000).toISOString(), seq);
    return undefined;
  });
}

/**
 * A test's own connection to the Home's `observation` block (`<Home>/observation/observation.db`), for looking at and seeding the file the
 * way a test reads any library on disk. The layer borrows the block per batch and per read (113-4 ②) and hands out no connection; this one
 * is the test's, opened once the layer has made the block and closed when the test ends.
 */
export function observationBlock(t: TestContext, home: string, layer: () => ObservationLayer): () => DatabaseSync {
  let db: DatabaseSync | undefined;
  t.after(() => { db?.close(); });
  return () => {
    if (db) return db;
    if (!observed(layer(), () => undefined)) throw new Error("the observation block cannot be opened");
    db = new DatabaseSync(join(home, "observation", "observation.db"));
    db.exec("PRAGMA busy_timeout = 5000;");
    return db;
  };
}

/** A test that seeds an evaluation hold by hand first makes the tables the first hold would: they exist only once the Home uses one (decision 78). */
export function withHoldTables(db: DatabaseSync): DatabaseSync {
  db.exec(OBSERVATION_HOLDS_HOME_TABLES.schema);
  return db;
}

/** How many holds match, none while the Home never made one. `where` is the test's own SQL condition. */
export function holdCount(db: DatabaseSync, where = "1"): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'evaluation_holds'").get()) return 0;
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM evaluation_holds WHERE ${where}`).get() as { n: number }).n);
}
