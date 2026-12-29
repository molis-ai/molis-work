import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openCharacterRuns, openCharacters } from "./fixtures/characters-store.js";
import { CHARACTERS_STORE_BASELINE } from "@molis-ai/molis-work-module-characters";
import { forgetHomeProject, homeSqlitePath, personalStorageSpace, releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { HOME_DATABASE_TABLES, projectDeletedHooksFor } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

// BL-385: a project's deletion clears the native Character runs recorded in it (`character_runs`), whoever launched them,
// and leaves other projects' runs and the person's drafts alone.
const start = (n: number) => ({ panel_id: `panel-${n}`, title: `Run ${n}`, workspace_path: "/work",
  character_id: "character-1", task: `task ${n}`, workspace_id: "workspace", runtime_id: "runtime", bundle_path: "/bundle" });

/** The project's deletion as the Host runs it: the Characters entry in the Host's table list, by its own `forgetProject`. */
function forgetCharactersProject(directory: string, projectId: string): void {
  const tables = HOME_DATABASE_TABLES.find(item => item.owner === "modules/characters");
  assert.ok(tables?.forgetProject, "the Host lists the Characters tables with their project deletion");
  forgetHomeProject(directory, tables, projectId);
}

function home(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "characters-project-deletion-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Two people launch in the project that goes and one in the project that stays; the first person also has a draft. */
function seed(directory: string) {
  const launched = (actor: string, project: string, n: number) => {
    const opened = openCharacterRuns(directory, actor, project);
    try { opened.runs.start(start(n)); } finally { opened.close(); }
  };
  launched("person-a", "doomed", 1); launched("person-b", "doomed", 2); launched("person-a", "kept", 3);
  const drafts = openCharacters(directory, "person-a");
  try { drafts.service.create({ title: "草稿", instructions: "", host_tools: null }); } finally { drafts.close(); }
}

const rows = (directory: string, sql: string) => {
  const db = new DatabaseSync(homeSqlitePath(directory, "home"), { readOnly: true });
  try { return db.prepare(sql).all().map(row => ({ ...row })); } finally { db.close(); }
};

test("RAC-254 BL-385: forgetting a project clears its Character runs for every launcher, and keeps other projects' runs and the drafts", t => {
  const directory = home(t);
  seed(directory);
  const drafts = rows(directory, "SELECT * FROM character_records");
  assert.equal(drafts.length, 1);
  forgetCharactersProject(directory, "doomed");
  assert.deepEqual(rows(directory, "SELECT project_id, owner_actor_id, panel_id FROM character_runs"), [{ project_id: "kept", owner_actor_id: "person-a", panel_id: "panel-3" }]);
  assert.deepEqual(rows(directory, "SELECT * FROM character_records"), drafts, "the drafts name no project and stay");
  forgetCharactersProject(directory, "doomed");
  assert.equal(rows(directory, "SELECT * FROM character_runs").length, 1, "running it again finds nothing");
});

test("RAC-254 ROLE-10: forgetting a project clears its role members and its default; the originals and another project's members stay", t => {
  const directory = home(t), opened = openCharacters(directory, "person-a");
  try {
    const original = opened.service.create({ title: "核对者", instructions: "先核对证据。", host_tools: null });
    const doomed = opened.service.roles.addMember("doomed", original.character_id), kept = opened.service.roles.addMember("kept", original.character_id);
    opened.service.roles.setDefault("doomed", { layer: "project", selection: { kind: "project", member_id: doomed.current.member_id } });
    opened.service.roles.setDefault("kept", { layer: "project", selection: { kind: "project", member_id: kept.current.member_id } });
    for (const project_id of ["doomed", "kept"]) {
      const ref = { kind: "plugin", plugin_id: "plugin-a", role_id: "reviewer" } as const;
      const at = openCharacters(directory, "person-a", { project_id, list: () => [{ ref, title: "审阅", purpose: "", plugin_title: "插件" }], read: () => null });
      try { at.service.roles.setPluginRoleState(project_id, ref, "disabled"); } finally { at.close(); }
    }
  } finally { opened.close(); }
  const originals = rows(directory, "SELECT * FROM character_records");
  const kept = rows(directory, "SELECT * FROM character_members WHERE project_id = 'kept'");
  forgetCharactersProject(directory, "doomed");
  assert.deepEqual(rows(directory, "SELECT project_id FROM character_members"), [{ project_id: "kept" }]);
  assert.deepEqual(rows(directory, "SELECT project_id FROM character_defaults"), [{ project_id: "kept" }]);
  assert.deepEqual(rows(directory, "SELECT project_id FROM character_plugin_roles_off"), [{ project_id: "kept" }], "the plugins' roles turned off there");
  assert.equal(kept.length, 1);
  assert.deepEqual(rows(directory, "SELECT * FROM character_members"), kept);
  assert.deepEqual(rows(directory, "SELECT * FROM character_records"), originals);
});

test("RAC-255 BL-385: the Host lists Characters among a project's data owners and clears it by the receipt's owner id", async t => {
  const directory = home(t);
  seed(directory);
  const hooks = projectDeletedHooksFor(directory);
  const owner = hooks.owners().find(item => item.id === "characters");
  assert.deepEqual(owner?.label, { key: "workbench.project-deletion.character-runs" });
  assert.equal(await hooks.clear("characters", "doomed"), true);
  assert.deepEqual(rows(directory, "SELECT panel_id FROM character_runs"), [{ panel_id: "panel-3" }]);
});

test("MR19-12 RAC-255 BL-385 C-11: a Home with no home.db has nothing to clear and gets none; a foreign-space home.db is refused untouched", t => {
  const empty = home(t);
  forgetCharactersProject(empty, "doomed");
  assert.equal(existsSync(homeSqlitePath(empty, "home")), false, "forgetting creates nothing");
  const foreignHome = home(t);
  seed(foreignHome);
  releaseHeldHomeSqlite(foreignHome);
  const file = homeSqlitePath(foreignHome, "home"), db = new DatabaseSync(file);
  const foreign = personalStorageSpace("https://issuer.example", "test", "other-person");
  try {
    db.prepare("UPDATE molis_storage_space SET space_id = ?, descriptor = ? WHERE singleton = 1").run(foreign.spaceId, JSON.stringify(foreign));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } finally { db.close(); }
  const bytes = readFileSync(file);
  assert.throws(() => forgetCharactersProject(foreignHome, "doomed"), /SPACE_OWNERSHIP_MISMATCH|space_ownership_mismatch/);
  assert.deepEqual(readFileSync(file), bytes, "the refusal writes nothing");
  void CHARACTERS_STORE_BASELINE;
  void ActionError;
});
