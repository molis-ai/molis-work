// A write that SQLite has already rolled back (a full disk, an I/O error) reports that cause. A hand-written `ROLLBACK` in the catch then
// fails itself ("no transaction is active") and used to replace it, so the person and the log saw a sentence about transactions instead.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { createBlueprintsService } from "@molis-ai/molis-work-service-blueprints";
import { openPersonSettings } from "../apps/local-host/dist/person-settings/index.js";

const CAUSE = "database or disk is full";
async function openHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "home-transaction-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  /** From here on, a write into `table` ends the way SQLite ends one it cannot finish: rolled back already, with the cause. */
  const fillDisk = (table: string) => {
    const db = new DatabaseSync(homeSqlitePath(home, "home"));
    try { db.exec(`CREATE TRIGGER disk_full BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ROLLBACK, '${CAUSE}'); END`); } finally { db.close(); }
  };
  return { home, fillDisk };
}

test("a personal setting that could not be written says why, and the next write works", async t => {
  const { home, fillDisk } = await openHome(t);
  const settings = openPersonSettings(home);
  t.after(() => settings.close());
  const person = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as never;
  const owner = { install_id: "install", plugin_id: "plugin" }, declared = { keys: [{ key: "tone", kind: "preference" }] } as never;
  fillDisk("person_settings");
  assert.throws(() => settings.set(person, owner, declared, "tone", "calm"), { message: CAUSE });
  settings.db.exec("DROP TRIGGER disk_full");
  assert.equal(settings.set(person, owner, declared, "tone", "calm").value, "calm");
});

test("a scenario draft that could not be saved says why", async t => {
  const { home, fillDisk } = await openHome(t);
  const drafts = createBlueprintsService(home), scope = { actor_id: "web-user", project_id: null };
  const input = { blueprint: { title: "Weekly review" } } as never;
  drafts.saveDraft(scope, input, "en");
  fillDisk("blueprint_drafts");
  assert.throws(() => drafts.saveDraft(scope, input, "en"), { message: CAUSE });
});
