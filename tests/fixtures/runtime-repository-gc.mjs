import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import { PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";

// The Host keeps one repository per connection, keyed by the connection (`plugin-install-records`). Once that connection is closed and
// nothing else holds it, the connection, its repository and the rows it read go: a prepared statement kept by the repository would hold
// the connection, so the cache entry would never be released.
const cache = new WeakMap();
const closed = (() => {
  const db = new DatabaseSync(":memory:");
  db.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
  const repository = new SqlitePluginRuntimeRepository(db);
  cache.set(db, repository);
  repository.save({ install_id: "install-1", plugin_id: "plugin-1", state: "running", grants: [] });
  assert.equal(repository.list().length, 1);
  assert.equal(repository.get("install-1")?.plugin_id, "plugin-1");
  db.close();
  return new WeakRef(db);
})();
// Looked at only after collecting: `deref()` keeps its target for the rest of the turn.
for (let round = 0; round < 5; round += 1) {
  globalThis.gc();
  await nextTurn();
}
assert.equal(closed.deref(), undefined, "a closed connection is released even while its repository is cached by it");
