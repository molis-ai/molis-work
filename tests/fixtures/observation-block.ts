import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { EVALUATION_HOME_TABLES } from "@molis-ai/molis-work-service-evaluation";
import { OBSERVATION_HOME_TABLES, type ObservationLayer, type observationKeys } from "@molis-ai/molis-work-service-observation";
import { registerHomeTables, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";

// The `observation` block's tables as the Host's list registers them (`apps/local-host/src/home-stores.ts`), for tests that build the
// layer or the evaluation service without the Host: a block opens only for registered tables.
for (const tables of [OBSERVATION_HOME_TABLES, EVALUATION_HOME_TABLES]) registerHomeTables(tables);

/**
 * Synchronous work on the Home's `observation` block, borrowed through the layer as its own reads borrow it (113-4 ②): `undefined` when the
 * block cannot be opened. Typed by the layer's own signature, so a test whose layer reaches it untyped still reads typed records.
 */
export function observed<T>(layer: ObservationLayer,
  work: (db: DatabaseSync, keys: ReturnType<typeof observationKeys>) => HomeDatabaseResult<T>): { readonly value: T } | undefined {
  return layer.writer.withDatabase(work);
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
