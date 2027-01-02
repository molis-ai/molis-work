import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { releaseProfile } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_REGISTRY, CATALOG_SCHEMA_VERSION, defaultProjectPluginUuids, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import * as projectsExports from "@molis-ai/molis-work-module-projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { PROJECT_DATABASE_FILENAME } from "@molis-ai/molis-work-storage";

import {
  createProjectsSchema,
  defaultInitialProjectPluginIds,
  listCatalogProjectsForUninstall,
  ProjectsModule,
  projectDatabasePath,
  projectDirectoryPath,
} from "@molis-ai/molis-work-module-projects";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";

function createModule(db: SqliteDatabase, directory: string): ProjectsModule {
  let sequence = 0;
  return new ProjectsModule({
    db,
    projects_directory: directory,
    outputs_directory: join(directory, "outputs"),
    now: () => `2026-09-02T00:00:${String(sequence).padStart(2, "0")}.000Z`,
    id: (prefix) => `${prefix}-${++sequence}`,
    plugins: { has: id => id === builtinPluginUuid("pages"), companions: () => [] },
  });
}

test("Projects Module owns canonical project identity and workspace membership", () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-projects-module-")));
  const db = openTestSqlite(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    createProjectsSchema(db);
    const projects = createModule(db, directory);
    // W5-08-MOD-01/02: records stay behind business services; the complete identity/membership path below remains public.
    assert.equal("ProjectsRepository" in projectsExports, false);
    assert.equal("repository" in projects, false);

    const first = projects.lifecycle.prepareRecord({
      display_name: "同名项目",
    });
    const second = projects.lifecycle.prepareRecord({
      display_name: "同名项目",
    });
    projects.lifecycle.register(first, "project.created", "user-1");
    projects.lifecycle.register(second, "project.created", "user-1");

    assert.equal(projects.query.listProjects().length, 2, "duplicate display names do not change identity");
    // PERSAF-05: a never-installed plugin and an explicit user removal are different facts.
    assert.equal(projects.query.projectPluginRemovals(first.project_id).includes(builtinPluginUuid("pages")), false);
    projects.commands.addProjectPlugin({ project_id: first.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "user-1" });
    projects.commands.removeProjectPlugin({ project_id: first.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "user-1" });
    assert.equal(projects.query.projectPluginRemovals(first.project_id).includes(builtinPluginUuid("pages")), true);
    assert.equal(projects.query.projectPluginRemovals(second.project_id).includes(builtinPluginUuid("pages")), false);
    assert.deepEqual(projects.query.selections().map((project) => project.project_id), [first.project_id, second.project_id]);
    // I4-01: the Host's existing missing-project classification is preserved by the owner.
    assert.throws(() => projects.query.getProject("absent-project"), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "catalog.project_not_found");
      assert.equal(error.text_key, "workbench.index.project-not-found");
      assert.match(error.message, /\babsent-project$/u, "the diagnostic identifies the missing project");
      assert.equal(error.text_args, undefined);
      assert.equal(error.kind, "not_found");
      assert.equal(actionHttpStatus(error), 404);
      return true;
    });

    const workspacePath = join(directory, "workspace");
    mkdirSync(workspacePath);
    const workspace = projects.commands.addWorkspaceProject({
      canonical_path: workspacePath,
      project_id: first.project_id,
      actor_id: "user-1",
    });
    assert.deepEqual(workspace.project_ids, [first.project_id]);
    // A folder linked by an actor that is not the person reads as read-only until the person says otherwise (only the person's id counts,
    // SRB-14); what names no folder goes to the default working directory, the default location (SSC-17, SSC-20).
    assert.deepEqual(projects.query.projectDirectories(first.project_id).directories.map(item => [item.canonical_path, item.default, item.access]),
      [[join(directory, "outputs", first.project_id), true, "read_write"], [workspacePath, false, "read"]]);
    assert.equal(projects.query.defaultDirectory(first.project_id).canonical_path, join(directory, "outputs", first.project_id));
    assert.deepEqual(
      projects.query.workspaceProjectSelections(workspace.workspace_id),
      [{ project_id: first.project_id, display_name: first.display_name }],
    );

    assert.deepEqual(projects.query.workspaceProjectSelections(workspace.workspace_id),
      [{ project_id: first.project_id, display_name: first.display_name }]);
    assert.throws(
      () => projects.lifecycle.prepareRecord({
        display_name: " ",
      }),
      (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, "catalog.invalid_name");
        assert.equal(error.text_key, "workbench.project-settings.project-name-cannot-be-empty");
        assert.equal(actionHttpStatus(error), 400);
        return true;
      },
    );
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A catalog with two projects, so that a directory can belong to one or to both. */
function withTwoProjects(run: (env: { db: SqliteDatabase; projects: ProjectsModule; first: string; second: string; link: (projectId: string, path: string) => string; output: (projectId: string) => string }) => void): void {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-projects-module-")));
  const db = openTestSqlite(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    createProjectsSchema(db);
    const projects = createModule(db, directory);
    const ids = ["甲", "乙"].map(name => {
      const record = projects.lifecycle.prepareRecord({ display_name: name });
      projects.lifecycle.register(record, "project.created", "user-1");
      return record.project_id;
    });
    const link = (projectId: string, path: string) => {
      mkdirSync(join(directory, path), { recursive: true });
      return projects.commands.addWorkspaceProject({
        canonical_path: join(directory, path), project_id: projectId, actor_id: "user-1",
      }).workspace_id;
    };
    const output = (projectId: string) => projects.query.defaultDirectory(projectId).workspace_id;
    run({ db, projects, first: ids[0]!, second: ids[1]!, link, output });
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
const rows = (db: SqliteDatabase, table: "workspaces" | "workspace_project_memberships"): number =>
  Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

test("RAC-2453 deleting a project's memberships removes the directory records that no project belongs to any more", () => {
  withTwoProjects(({ db, projects, first, second, link, output }) => {
    link(first, "alone");
    // Each project also has its default output directory: one row and one membership of its own (SSC-20).
    assert.deepEqual([rows(db, "workspaces"), rows(db, "workspace_project_memberships")], [3, 3]);
    assert.equal(projects.lifecycle.removeWorkspaceMembershipsForProject(first), 2, "the count is still the memberships removed: the folder and the default output");
    assert.deepEqual([rows(db, "workspaces"), rows(db, "workspace_project_memberships")], [1, 1]);
    assert.deepEqual(db.prepare("SELECT workspace_id FROM workspaces").all(), [{ workspace_id: output(second) }]);
  });
});

test("RAC-2454 a directory two projects share stays, with the other project's membership, until the last one goes", () => {
  withTwoProjects(({ db, projects, first, second, link }) => {
    const shared = link(first, "shared");
    assert.equal(link(second, "shared"), shared);
    assert.equal(projects.lifecycle.removeWorkspaceMembershipsForProject(first), 2, "the shared folder and the first project's default output");
    assert.deepEqual([rows(db, "workspaces"), rows(db, "workspace_project_memberships")], [2, 2]);
    assert.deepEqual(projects.query.workspaceProjectSelections(shared).map(selection => selection.project_id), [second]);
    assert.equal(projects.lifecycle.removeWorkspaceMembershipsForProject(second), 2);
    assert.deepEqual([rows(db, "workspaces"), rows(db, "workspace_project_memberships")], [0, 0]);
  });
});

test("RAC-2455 of a project's two directories, the one only it belongs to goes and the shared one stays", () => {
  withTwoProjects(({ db, projects, first, second, link, output }) => {
    const alone = link(first, "alone"), shared = link(first, "shared");
    link(second, "shared");
    assert.equal(projects.lifecycle.removeWorkspaceMembershipsForProject(first), 3, "two folders and the default output");
    assert.deepEqual(db.prepare("SELECT workspace_id FROM workspaces ORDER BY workspace_id").all(),
      [shared, output(second)].sort().map(workspace_id => ({ workspace_id })));
    assert.notEqual(alone, shared);
  });
});

test("RAC-2456 a deletion that fails after the memberships go puts the directory records back, and records this deletion did not empty are not touched", () => {
  withTwoProjects(({ db, projects, first, second, link, output }) => {
    link(first, "alone");
    // A directory with no member at all was there before this deletion: it is not this deletion's to remove.
    db.prepare("INSERT INTO workspaces (workspace_id, canonical_path, realpath_verified, display_name, created_at, updated_at) VALUES ('stale', '/stale', 0, 'stale', 'x', 'x')").run();
    assert.throws(() => projects.lifecycle.transaction(() => {
      assert.equal(projects.lifecycle.removeWorkspaceMembershipsForProject(first), 2);
      assert.deepEqual(db.prepare("SELECT workspace_id FROM workspaces ORDER BY workspace_id").all(),
        ["stale", output(second)].sort().map(workspace_id => ({ workspace_id })));
      throw new Error("the deletion failed after the directory step");
    }), /deletion failed/u);
    assert.deepEqual([rows(db, "workspaces"), rows(db, "workspace_project_memberships")], [4, 3], "rolled back: the directory, the default output and their memberships are back");
    assert.equal(projects.lifecycle.removeWorkspaceMembershipsForProject(second), 1, "a project with no folder of its own removes only its default output");
    assert.equal(rows(db, "workspaces"), 3);
    assert.ok(db.prepare("SELECT 1 FROM workspaces WHERE workspace_id = 'stale'").get(), "the record this deletion did not empty stays");
  });
});

/** Two projects a non-person registered, and real folders under one temporary root: a link needs a folder that resolves. */
function withSourceProjects(run: (env: { db: SqliteDatabase; projects: ProjectsModule; first: string; second: string; folder: (name: string) => string }) => void): void {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-directory-source-")));
  const db = openTestSqlite(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    createProjectsSchema(db);
    const projects = createModule(db, directory);
    const ids = ["甲", "乙"].map(name => {
      const record = projects.lifecycle.prepareRecord({ display_name: name });
      projects.lifecycle.register(record, "project.created", "user-1");
      return record.project_id;
    });
    const folder = (name: string) => { const path = join(directory, "folders", name); mkdirSync(path, { recursive: true }); return path; };
    run({ db, projects, first: ids[0]!, second: ids[1]!, folder });
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
const personLinks = (projects: ProjectsModule, projectId: string, canonicalPath: string) => projects.commands.addWorkspaceProject({
  canonical_path: canonicalPath, project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID }).workspace_id;
const toolBinds = (projects: ProjectsModule, projectId: string, canonicalPath: string, actorId: string, realpathVerified = false) =>
  projects.lifecycle.upsertWorkspaceMembership({ canonical_path: canonicalPath, realpath_verified: realpathVerified }, projectId, actorId);
const directoryAt = (projects: ProjectsModule, canonicalPath: string) =>
  projects.query.listWorkspaceDirectory().find(record => record.canonical_path === canonicalPath);
const boundBy = (db: SqliteDatabase, workspaceId: string, projectId: string) =>
  (db.prepare("SELECT bound_by FROM workspace_project_memberships WHERE workspace_id = ? AND project_id = ?").get(workspaceId, projectId) as { bound_by: string } | undefined)?.bound_by;
const setBoundBy = (db: SqliteDatabase, workspaceId: string, projectId: string, value: string | null) =>
  db.prepare("UPDATE workspace_project_memberships SET bound_by = ? WHERE workspace_id = ? AND project_id = ?").run(value, workspaceId, projectId);
const storedVerified = (db: SqliteDatabase, workspaceId: string) =>
  (db.prepare("SELECT realpath_verified FROM workspaces WHERE workspace_id = ?").get(workspaceId) as { realpath_verified: number }).realpath_verified;
const eventActors = (db: SqliteDatabase, projectId: string, type: string) =>
  (db.prepare("SELECT actor_id FROM project_events WHERE project_id = ? AND type = ? ORDER BY created_at, event_id").all(projectId, type) as { actor_id: string }[]).map(row => row.actor_id);
const changeDirectories = (projects: ProjectsModule, projectId: string, change: Parameters<ProjectsModule["commands"]["changeDirectories"]>[0]["change"]) =>
  projects.commands.changeDirectories({ project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID, change, expected_revision: projects.query.projectDirectories(projectId).revision });

test("SRB-14 only the person's id makes a relation the person's: a tool's, an empty value and another actor's are refused", () => {
  withSourceProjects(({ db, projects, first, second, folder }) => {
    const path = folder("shared");
    const shared = personLinks(projects, first, path);
    assert.deepEqual(directoryAt(projects, path)?.person_project_ids, [first]);
    // A tool binding that carries the person's id, as a terminal the person opened does, is still a tool's.
    toolBinds(projects, second, path, LOCAL_PERSON_ACTOR_ID);
    assert.equal(boundBy(db, shared, second), `binding:${LOCAL_PERSON_ACTOR_ID}`);
    assert.deepEqual(directoryAt(projects, path)?.project_ids.slice().sort(), [first, second].sort());
    assert.deepEqual(directoryAt(projects, path)?.person_project_ids, [first]);
    // An allow-list, not "no prefix means the person": nothing but the exact id counts, whoever or whatever wrote the row.
    for (const value of ["", " ", `${LOCAL_PERSON_ACTOR_ID} `, LOCAL_PERSON_ACTOR_ID.toUpperCase(), `binding:${LOCAL_PERSON_ACTOR_ID}`, "codex:session-1", "user-1", "molis-work-upgrade"]) {
      setBoundBy(db, shared, first, value);
      assert.deepEqual(directoryAt(projects, path)?.person_project_ids, [], JSON.stringify(value));
    }
    assert.throws(() => setBoundBy(db, shared, first, null), /NOT NULL/u, "a row cannot be without a value at all");
    // The relations themselves stay: only who made them is judged.
    assert.deepEqual(directoryAt(projects, path)?.project_ids.slice().sort(), [first, second].sort());
  });
});

test("SRB-14 both roles are judged the same: an output the person chose is theirs, a project's default output follows who registered it", () => {
  withSourceProjects(({ projects, first, folder }) => {
    // The default location was written when a non-person registered the project: not the person's.
    const defaultOutput = projects.query.defaultDirectory(first);
    assert.deepEqual(projects.query.listWorkspaceDirectory().find(record => record.workspace_id === defaultOutput.workspace_id)?.person_project_ids, []);
    // The person choosing a new folder as the default working directory links it as theirs.
    const path = folder("chosen-output");
    changeDirectories(projects, first, { kind: "set_default", target: { workspace_path: path } });
    assert.deepEqual(projects.query.projectDirectories(first).directories.find(item => item.canonical_path === path)?.default, true);
    assert.deepEqual(directoryAt(projects, path)?.person_project_ids, [first]);
  });
});

test("SRB-14 the mark is Projects' own: events keep the plain actor, and an empty actor is refused rather than hidden behind the prefix", () => {
  withSourceProjects(({ db, projects, first, folder }) => {
    const path = folder("events");
    toolBinds(projects, first, path, "codex:session-1");
    assert.equal(boundBy(db, projects.query.workspaceIdAt(path)!, first), "binding:codex:session-1");
    assert.deepEqual(eventActors(db, first, "project.workspace_member_bound"), ["codex:session-1"]);
    const before = (db.prepare("SELECT COUNT(*) AS n FROM workspace_project_memberships").get() as { n: number }).n;
    assert.throws(() => toolBinds(projects, first, folder("blank"), "  "), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "catalog.context.user_confirmation_required");
      return true;
    });
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM workspace_project_memberships").get() as { n: number }).n, before);
  });
});

test("SRB-14 writing a relation again never takes it from the person; the person linking it again makes it theirs", () => {
  withSourceProjects(({ db, projects, first, second, folder }) => {
    const keptPath = folder("kept");
    const kept = personLinks(projects, first, keptPath);
    toolBinds(projects, first, keptPath, "codex:session-1");
    assert.equal(boundBy(db, kept, first), LOCAL_PERSON_ACTOR_ID, "a tool does not overwrite the person's value");
    projects.commands.addWorkspaceProject({ canonical_path: keptPath, project_id: first, actor_id: "user-1" });
    assert.equal(boundBy(db, kept, first), LOCAL_PERSON_ACTOR_ID, "nor does any other actor");

    // A tool's relation, in the current mark and in the shape older rows have, becomes the person's once they link it.
    const broughtPath = folder("brought");
    toolBinds(projects, second, broughtPath, "codex:session-1");
    const brought = projects.query.workspaceIdAt(broughtPath)!;
    assert.deepEqual(directoryAt(projects, broughtPath)?.person_project_ids, []);
    toolBinds(projects, second, broughtPath, "claude:session-2");
    assert.equal(boundBy(db, brought, second), "binding:codex:session-1", "an existing link is left as it is by a tool");
    const relationOf = () => db.prepare("SELECT membership_id, is_default, created_at, updated_at FROM workspace_project_memberships WHERE workspace_id = ? AND project_id = ?").get(brought, second);
    const beforeClaim = relationOf();
    personLinks(projects, second, broughtPath);
    assert.deepEqual(directoryAt(projects, broughtPath)?.person_project_ids, [second]);
    assert.deepEqual(relationOf(), beforeClaim, "claiming changes who made it and nothing else: the id, default and times stay");
    const olderPath = folder("older");
    toolBinds(projects, first, olderPath, "codex:session-1");
    setBoundBy(db, projects.query.workspaceIdAt(olderPath)!, first, "codex:session-1");
    changeDirectories(projects, first, { kind: "add", workspace_path: olderPath });
    assert.deepEqual(directoryAt(projects, olderPath)?.person_project_ids, [first], "the person's add claims it too");
    const pickedPath = folder("picked");
    toolBinds(projects, first, pickedPath, "codex:session-1");
    changeDirectories(projects, first, { kind: "set_default", target: { workspace_id: projects.query.workspaceIdAt(pickedPath)! } });
    assert.deepEqual(directoryAt(projects, pickedPath)?.person_project_ids, [first], "so does the person picking it as the default");
  });
});

test("SRB-16 a tool's unlink is refused on the person's relation and takes back only what a tool brought in", () => {
  withSourceProjects(({ db, projects, first, second, folder }) => {
    const ownPath = folder("own");
    const own = personLinks(projects, first, ownPath);
    for (const actor of ["codex:session-1", LOCAL_PERSON_ACTOR_ID]) {
      assert.equal(projects.lifecycle.unlinkWorkspaceMembership(own, first, actor), "person_kept", actor);
    }
    assert.deepEqual(directoryAt(projects, ownPath)?.person_project_ids, [first]);
    assert.deepEqual(eventActors(db, first, "project.workspace_unlinked"), [], "nothing happened, so nothing is recorded");
    // The output stays for its own reason, whoever made it (SSC-17).
    assert.equal(projects.lifecycle.unlinkWorkspaceMembership(projects.query.defaultDirectory(first).workspace_id, first, "codex:session-1"), "default_kept");

    const broughtPath = folder("brought");
    toolBinds(projects, second, broughtPath, "codex:session-1");
    const brought = projects.query.workspaceIdAt(broughtPath)!;
    assert.equal(projects.lifecycle.unlinkWorkspaceMembership(brought, second, "claude:session-2"), "unlinked");
    assert.equal(directoryAt(projects, broughtPath), undefined, "the record goes with its last member");

    // The same allow-list: a row that is not the person's by exact id is one a tool can take back.
    const olderPath = folder("older");
    toolBinds(projects, second, olderPath, "codex:session-1");
    const older = projects.query.workspaceIdAt(olderPath)!;
    setBoundBy(db, older, second, "codex:session-1");
    assert.equal(projects.lifecycle.unlinkWorkspaceMembership(older, second, "codex:session-1"), "unlinked");
    assert.equal(projects.lifecycle.unlinkWorkspaceMembership(older, second, "codex:session-1"), "absent", "nothing left to remove");

    // Control: the person's own command does remove it.
    changeDirectories(projects, first, { kind: "remove", workspace_id: own });
    assert.equal(directoryAt(projects, ownPath), undefined);
  });
});

// 用户 2026-11-09 定 A：工具绑定只在新建目录行时写 realpath_verified，已有的行不改，本人的和工具的都一样。
test("SRB-16 a tool binding never changes whether an existing folder is verified (用户 2026-11-09 定 A)", () => {
  withSourceProjects(({ db, projects, first, second, folder }) => {
    // (1) The person's folder was verified; it is gone when a tool binds there, claiming it verified or not: it stays verified, nothing is written.
    const gonePath = folder("gone");
    const gone = personLinks(projects, first, gonePath);
    assert.equal(storedVerified(db, gone), 1);
    rmSync(gonePath, { recursive: true });
    const memberships = () => (db.prepare("SELECT COUNT(*) AS n FROM workspace_project_memberships").get() as { n: number }).n;
    const before = memberships();
    for (const claimed of [false, true]) {
      toolBinds(projects, first, gonePath, "codex:session-1", claimed);
      toolBinds(projects, second, gonePath, "codex:session-1", claimed);
    }
    assert.equal(storedVerified(db, gone), 1);
    assert.equal(memberships(), before);
    assert.equal(boundBy(db, gone, first), LOCAL_PERSON_ACTOR_ID);
    // (2) An existing row that is not verified (as one an older catalog left) is not reported verified by a tool, for its own project or a new one.
    const unverifiedPath = folder("unverified");
    const unverified = personLinks(projects, first, unverifiedPath);
    db.prepare("UPDATE workspaces SET realpath_verified = 0 WHERE workspace_id = ?").run(unverified);
    for (const projectId of [first, second]) toolBinds(projects, projectId, unverifiedPath, "codex:session-1", true);
    assert.equal(storedVerified(db, unverified), 0);
    assert.equal(directoryAt(projects, unverifiedPath)?.realpath_verified, false);
    assert.deepEqual(directoryAt(projects, unverifiedPath)?.project_ids.slice().sort(), [first, second].sort(), "the new link is written, the row is not");
    // Control: a folder no row names yet gets a row a tool may write, verified because it resolves.
    const freshPath = folder("fresh");
    toolBinds(projects, first, freshPath, "codex:session-1");
    assert.equal(storedVerified(db, projects.query.workspaceIdAt(freshPath)!), 1);
  });
});

test("113-B1 D-01 / Q5 default initial project plugins come from the UUID list the Host hands in, not from the module", () => {
  const catalog = [
    { manifest: { plugin_uuid: "00000000-0000-4000-8000-000000000001" } },
    { manifest: { plugin_uuid: "00000000-0000-4000-8000-000000000002" } },
  ];
  assert.deepEqual(projectsExports.defaultInitialProjectPluginIds(catalog, ["00000000-0000-4000-8000-000000000002"]), [catalog[1]!.manifest.plugin_uuid]);
  assert.deepEqual(projectsExports.defaultInitialProjectPluginIds(catalog, []), [], "no list means no defaults");
  assert.deepEqual(projectsExports.defaultInitialProjectPluginIds(catalog, ["00000000-0000-4000-8000-0000000000ff"]), [], "an unknown UUID is skipped");
});

test("P2-14 readSnapshot revision changes when a project plugin is switched off and back on", () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-projects-rev-")));
  const db = openTestSqlite(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    createProjectsSchema(db);
    const pages = builtinPluginUuid("pages"), goals = builtinPluginUuid("goals");
    let sequence = 0;
    const projects = new ProjectsModule({
      db,
      projects_directory: directory,
      outputs_directory: join(directory, "outputs"),
      now: () => `2026-12-26T00:00:${String(sequence).padStart(2, "0")}.000Z`,
      id: (prefix) => `${prefix}-${++sequence}`,
      plugins: { has: id => id === pages || id === goals, companions: () => [] },
    });
    const record = projects.lifecycle.prepareRecord({ display_name: "Revision Project" });
    projects.lifecycle.register(record, "project.created", LOCAL_PERSON_ACTOR_ID);
    projects.commands.addProjectPlugin({ project_id: record.project_id, plugin_id: pages, actor_id: LOCAL_PERSON_ACTOR_ID });
    projects.commands.addProjectPlugin({ project_id: record.project_id, plugin_id: goals, actor_id: LOCAL_PERSON_ACTOR_ID });

    const initial = projects.query.projectPluginMembershipWithRevision(record.project_id);
    assert.equal(initial.switched_off, undefined);
    assert.equal(projects.query.partitionPluginMembership(record.project_id).revision, initial.revision);

    // Switching off a plugin updates disabled_at without changing plugins or latest_event_id; revision must flip.
    assert.equal(projects.commands.setPartitionPluginDisabled(record.project_id, pages, LOCAL_PERSON_ACTOR_ID, true), true);
    const oneOff = projects.query.projectPluginMembershipWithRevision(record.project_id);
    assert.deepEqual(oneOff.plugins.slice().sort(), initial.plugins.slice().sort());
    assert.deepEqual(oneOff.switched_off, [pages]);
    assert.notEqual(oneOff.revision, initial.revision, "disabling a plugin must change readSnapshot revision");

    assert.equal(projects.commands.setPartitionPluginDisabled(record.project_id, goals, LOCAL_PERSON_ACTOR_ID, true), true);
    const twoOff = projects.query.projectPluginMembershipWithRevision(record.project_id);
    assert.deepEqual(twoOff.switched_off, [pages, goals].sort());
    assert.notEqual(twoOff.revision, oneOff.revision);
    assert.notEqual(twoOff.revision, initial.revision);

    // Re-enabling both plugins restores switched_off to empty and returns revision to the initial hash.
    assert.equal(projects.commands.setPartitionPluginDisabled(record.project_id, pages, LOCAL_PERSON_ACTOR_ID, false), true);
    assert.equal(projects.commands.setPartitionPluginDisabled(record.project_id, goals, LOCAL_PERSON_ACTOR_ID, false), true);
    const restored = projects.query.projectPluginMembershipWithRevision(record.project_id);
    assert.equal(restored.switched_off, undefined);
    assert.notEqual(restored.revision, twoOff.revision);
    assert.equal(restored.revision, initial.revision, "re-enabling all plugins must restore deterministic revision");
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// Merged from tests/catalog-path-derivation.test.ts: catalog stores no database path, derives paths from projects_directory + project_id, and omits retired goal_desktop_* tables.
const openDerivedProjects = (file: string, projectsDirectory: string, initialize = true) => {
  const db = openTestSqlite(file);
  db.pragma("foreign_keys = ON");
  if (initialize) createProjectsSchema(db);
  return {
    db,
    projects: new ProjectsModule({
      db,
      projects_directory: projectsDirectory,
      outputs_directory: join(projectsDirectory, "..", "outputs"),
      plugins: { has: (id: string) => id === "goals", companions: () => [] },
    }),
  };
};

test("RAC-2300 the catalog stores no path: a project's database is derived from the projects directory and its id, and follows the catalog into another Home", () => {
  const first = mkdtempSync(join(tmpdir(), "catalog-path-derivation-"));
  const second = mkdtempSync(join(tmpdir(), "catalog-path-derivation-"));
  try {
    const { db, projects } = openDerivedProjects(join(first, "catalog.db"), first);
    const record = projects.lifecycle.prepareRecord({ project_id: "project-a", display_name: "甲" });
    projects.lifecycle.register(record, "project.created", "tester");
    assert.equal(record.database_path, join(first, "project-a", "molis-work.db"));
    assert.equal(projects.query.getProject("project-a").database_path, record.database_path);
    assert.deepEqual(
      (db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>).map(column => column.name),
      ["project_id", "display_name", "created_at", "updated_at"],
      "the projects table has no path column",
    );
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.close();
    copyFileSync(join(first, "catalog.db"), join(second, "catalog.db"));
    const moved = openDerivedProjects(join(second, "catalog.db"), second, false);
    assert.equal(moved.projects.query.getProject("project-a").database_path, join(second, "project-a", "molis-work.db"));
    assert.deepEqual(
      listCatalogProjectsForUninstall(moved.db, second).map(project => project.database_path),
      [join(second, "project-a", "molis-work.db")],
    );
    moved.db.close();
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test("RAC-2301 a project id that is not one plain path segment has no directory: refused when a project is created and when a row is read", () => {
  const directory = mkdtempSync(join(tmpdir(), "catalog-path-derivation-"));
  try {
    const { db, projects } = openDerivedProjects(join(directory, "catalog.db"), directory);
    for (const id of ["..", ".", "../escape", "a/b", "a\\b", "nul\0byte", "/absolute"]) {
      assert.throws(() => projectDatabasePath(directory, id), { code: "catalog.project_storage_invalid" }, JSON.stringify(id));
      assert.throws(() => projectDirectoryPath(directory, id), { code: "catalog.project_storage_invalid" }, JSON.stringify(id));
      assert.throws(() => projects.lifecycle.prepareRecord({ project_id: id, display_name: "逃逸" }), { code: "catalog.project_storage_invalid" }, JSON.stringify(id));
    }
    assert.equal(projects.query.listProjects().length, 0, "nothing was registered");
    db.prepare("INSERT INTO projects (project_id, display_name, created_at, updated_at) VALUES ('../x', 'x', 't', 't')").run();
    assert.throws(() => projects.query.listProjects(), { code: "catalog.project_storage_invalid" });
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("RAC-2302 the project.created event records the project, not a path; the module has no way to move a project's database", () => {
  const directory = mkdtempSync(join(tmpdir(), "catalog-path-derivation-"));
  try {
    const { db, projects } = openDerivedProjects(join(directory, "catalog.db"), directory);
    const record = projects.lifecycle.prepareRecord({ project_id: "project-b", display_name: "乙" });
    projects.lifecycle.register(record, "project.created", "tester");
    const payload = JSON.parse(String(db.prepare<unknown[], { payload_json: unknown }>("SELECT payload_json FROM project_events WHERE type = 'project.created'").get()?.payload_json));
    assert.deepEqual(payload, { project_id: "project-b" });
    assert.equal("updateDatabasePath" in projects.lifecycle, false);
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("RAC-2303 D0057 D0273 derived database filename matches storage constant, catalog version is 1, and new catalogs omit retired desktop tables", async () => {
  assert.equal(projectDatabasePath("/home/projects", "p"), join("/home/projects", "p", PROJECT_DATABASE_FILENAME));
  assert.equal(CATALOG_SCHEMA_VERSION, 1);
  const home = mkdtempSync(join(tmpdir(), "catalog-path-derivation-"));
  try {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    catalog.close();
    const db = openTestSqlite(join(home, "projects", "catalog.db"));
    try {
      assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'goal_desktop_%'").all(), []);
    } finally {
      db.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Merged from tests/default-project-plugins.test.ts: release/dev/test/empty profiles and BUILTIN_PLUGIN_REGISTRY.initial.
test("Q5: release, dev, test, and empty profiles determine default initial project plugins and BUILTIN_PLUGIN_REGISTRY.initial", () => {
  const startingPlugins = (uuids: readonly string[]): string[] => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-default-plugins-")));
    const db = openTestSqlite(":memory:");
    try {
      db.pragma("foreign_keys = ON");
      createProjectsSchema(db);
      const projects = new ProjectsModule({
        db,
        projects_directory: directory,
        outputs_directory: join(directory, "outputs"),
        plugins: {
          has: id => PREINSTALLED_LIST.some(entry => entry.manifest.plugin_uuid === id),
          companions: () => [],
          initial: () => defaultInitialProjectPluginIds(PREINSTALLED_LIST, uuids),
        },
      });
      const record = projects.lifecycle.prepareRecord({ display_name: "新项目" });
      projects.lifecycle.register(record, "project.created", "user-1");
      return projects.query.listProjectPlugins(record.project_id);
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  };
  for (const name of ["release", "dev", "test"]) {
    assert.deepEqual(startingPlugins(defaultProjectPluginUuids(releaseProfile(name))), [builtinPluginUuid("schedule")], name);
  }
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.initial?.("any-project"), [builtinPluginUuid("schedule")]);
  assert.deepEqual(defaultProjectPluginUuids({}), []);
  assert.deepEqual(startingPlugins(defaultProjectPluginUuids({})), []);
});
