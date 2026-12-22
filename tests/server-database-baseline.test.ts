import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { describeSqliteSchema } from "@molis-ai/molis-work-storage";
import { createLocalCollabService, SERVER_DATABASE_BASELINE } from "@molis-ai/molis-work-module-local-collab";

// The server database (identity, transport and IM) uses idempotent CREATE TABLE IF NOT EXISTS at baseline 1 (Decision 70 / SLIM-05).
test("RAC-2376 RAC-2380 the current server database starts at 1 and reopens idempotently preserving identity and user_version", () => {
  const directory = mkdtempSync(join(tmpdir(), "server-database-baseline-"));
  try {
    createLocalCollabService({ directory }).close();
    const path = join(directory, "server.sqlite");
    let identityBefore = "";
    const created = new DatabaseSync(path);
    try {
      assert.equal(SERVER_DATABASE_BASELINE.version, 1);
      assert.equal((created.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SERVER_DATABASE_BASELINE.version);
      const expected = new DatabaseSync(":memory:"); expected.exec(SERVER_DATABASE_BASELINE.schema);
      try { assert.deepEqual(describeSqliteSchema(created), describeSqliteSchema(expected)); } finally { expected.close(); }
      const identityRow = created.prepare("SELECT cookie_suffix FROM mw_server_identity").get() as { cookie_suffix: string } | undefined;
      assert.ok(identityRow?.cookie_suffix);
      identityBefore = identityRow.cookie_suffix;
      assert.equal(created.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
      assert.deepEqual(created.prepare("PRAGMA foreign_key_check").all(), []);
      created.exec(`PRAGMA user_version = ${SERVER_DATABASE_BASELINE.version + 1}; PRAGMA journal_mode = DELETE`);
    } finally { created.close(); }
    createLocalCollabService({ directory }).close();
    const reopened = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal((reopened.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SERVER_DATABASE_BASELINE.version + 1);
      assert.equal((reopened.prepare("SELECT cookie_suffix FROM mw_server_identity").get() as { cookie_suffix: string }).cookie_suffix, identityBefore);
    } finally { reopened.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

for (const fault of ["DROP TABLE mw_members", "CREATE TABLE unexpected (id TEXT)"]) {
  test(`RAC-2380 SLIM-05: createLocalCollabService applies idempotent CREATE TABLE IF NOT EXISTS cleanly after: ${fault}`, () => {
    const directory = mkdtempSync(join(tmpdir(), "server-current-shape-")), file = join(directory, "server.sqlite");
    try {
      const db = new DatabaseSync(file);
      db.exec(SERVER_DATABASE_BASELINE.schema);
      db.exec("PRAGMA user_version = 1"); db.exec(fault); db.close();
      createLocalCollabService({ directory }).close();
      const reopened = new DatabaseSync(file, { readOnly: true });
      try {
        assert.equal((reopened.prepare("SELECT count(*) AS n FROM mw_server_identity").get() as { n: number } | undefined)?.n, 1);
        assert.ok("mw_members" in describeSqliteSchema(reopened).tables);
      } finally { reopened.close(); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}
test("RAC-2380 a preexisting empty server file initializes the complete current baseline", () => {
  const directory = mkdtempSync(join(tmpdir(), "server-existing-empty-")), file = join(directory, "server.sqlite");
  try {
    writeFileSync(file, "");
    createLocalCollabService({ directory }).close();
    let identityBefore = "";
    const first = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal((first.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SERVER_DATABASE_BASELINE.version);
      const expected = new DatabaseSync(":memory:");
      expected.exec(SERVER_DATABASE_BASELINE.schema);
      try { assert.deepEqual(describeSqliteSchema(first), describeSqliteSchema(expected)); } finally { expected.close(); }
      const rows = first.prepare("SELECT cookie_suffix FROM mw_server_identity").all() as Array<{ cookie_suffix: string }>;
      assert.equal(rows.length, 1);
      assert.ok(rows[0]?.cookie_suffix);
      identityBefore = rows[0]!.cookie_suffix;
    } finally { first.close(); }
    createLocalCollabService({ directory }).close();
    const second = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal((second.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SERVER_DATABASE_BASELINE.version);
      const rows = second.prepare("SELECT cookie_suffix FROM mw_server_identity").all() as Array<{ cookie_suffix: string }>;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.cookie_suffix, identityBefore);
    } finally { second.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("RAC-2717 SLIM-05: a WAL server database reopens idempotently preserving WAL events and user_version", () => {
  const directory = mkdtempSync(join(tmpdir(), "server-database-wal-"));
  try {
    createLocalCollabService({ directory }).close();
    const path = join(directory, "server.sqlite");
    const writer = new DatabaseSync(path);
    try {
      writer.exec("PRAGMA journal_mode = WAL");
      writer.exec("INSERT INTO mw_events(scope_kind,scope_id,kind,entity_id) VALUES ('probe','r','kind','e')");
      writer.exec(`PRAGMA user_version = ${SERVER_DATABASE_BASELINE.version + 1}`);
    } finally { writer.close(); }
    createLocalCollabService({ directory }).close();
    const reopened = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal((reopened.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, SERVER_DATABASE_BASELINE.version + 1);
      assert.equal((reopened.prepare("SELECT count(*) AS n FROM mw_events WHERE entity_id = 'e'").get() as { n: number } | undefined)?.n, 1);
    } finally { reopened.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("UPG-01 IUI-21 SLIM-05: createLocalCollabService preserves existing WAL events on idempotent open", () => {
  const directory = mkdtempSync(join(tmpdir(), "discussion-v1-open-")), file = join(directory, "server.sqlite");
  const writer = new DatabaseSync(file);
  try {
    writer.exec(SERVER_DATABASE_BASELINE.schema + "; PRAGMA user_version = 1;");
    writer.exec("PRAGMA journal_mode = WAL; INSERT INTO mw_events(scope_kind,scope_id,kind,entity_id) VALUES ('probe','r','kind','e')");
    const reopened = createLocalCollabService({ directory });
    try {
      assert.equal((writer.prepare("SELECT count(*) AS n FROM mw_events WHERE entity_id = 'e'").get() as { n: number } | undefined)?.n, 1);
    } finally { reopened.close(); }
  } finally { writer.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("a shared project reopens with only its selected version UUIDs and refuses an invalid replacement", t => {
  const directory = mkdtempSync(join(tmpdir(), "continuity-scope-"));
  const open = () => createLocalCollabService({ directory, actions: () => assert.fail("registering a project only stores its scope") });
  let collab = open();
  t.after(() => { collab.close(); rmSync(directory, { recursive: true, force: true }); });
  const owner = collab.identity.createMember("Owner");
  const selected = { version_uuid: "297e533e-861e-41f4-addf-87a8227e645e" };
  const scope = { id: "project", title: "Shared work", item_ids: [], artifacts: [selected] };
  const record = { ...selected, artifact_id: "guide", version: 2 };
  collab.continuity.registerProject({ ...scope, artifacts: [record] }, owner.id);
  collab.close();
  collab = open();
  assert.deepEqual(collab.continuity.scope(scope.id), scope);
  assert.throws(() => collab.continuity.registerProject({ ...scope, artifacts: [{ version_uuid: "guide@2" }] }, owner.id), { code: "im.continuity.invalid_version" });
  assert.deepEqual(collab.continuity.scope(scope.id), scope);
});
