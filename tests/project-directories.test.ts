import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { DirectoryChange, ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { resolveWorkspaceFileSubject, resolveWorkspaceId, workspaceFileSubjectId } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import {
  createProjectsSchema,
  isProjectOutputWorkspaceId,
  prepareProjectOutputDirectory,
  projectOutputHash,
  projectOutputWorkspaceId,
  ProjectsModule,
} from "@molis-ai/molis-work-module-projects";
import { localizeActionErrorResponse, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";

/** A Home in a temporary directory, with `projects/` and an `outputs/` that is not made yet, and folders outside it to link. */
interface Env { home: string; outputs: string; outside: string; db: SqliteDatabase; projects: ProjectsModule; create(name: string): string }

function withHome(run: (env: Env) => void, { sameMillisecond = false } = {}): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-directories-")));
  const home = join(root, "home"), outside = join(root, "outside");
  mkdirSync(join(home, "projects"), { recursive: true });
  mkdirSync(outside);
  const db = openTestSqlite(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    createProjectsSchema(db);
    const projects = moduleOver(db, home, sameMillisecond);
    const create = (name: string) => {
      const record = projects.lifecycle.prepareRecord({ display_name: name });
      projects.lifecycle.register(record, "project.created", "user-1");
      return record.project_id;
    };
    run({ home, outputs: join(home, "outputs"), outside, db, projects, create });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * `sameMillisecond`: every event at one instant, and each id sorting before the one made earlier, so that order by time and then by id
 * would put a later event first.
 */
function moduleOver(db: SqliteDatabase, home: string, sameMillisecond = false): ProjectsModule {
  let sequence = 0;
  return new ProjectsModule({
    db,
    projects_directory: join(home, "projects"),
    outputs_directory: join(home, "outputs"),
    root_home_directory: home,
    plugins: { has: () => false, companions: () => [] },
    now: () => sameMillisecond ? "2026-11-08T00:00:00.000Z" : `2026-11-08T00:00:${String(sequence % 60).padStart(2, "0")}.000Z`,
    id: prefix => sameMillisecond ? `${prefix}-${String(9999 - ++sequence).padStart(4, "0")}` : `${prefix}-${home.length}-${++sequence}`,
  });
}

function folder(env: Env, name: string): string {
  const at = join(env.outside, name);
  mkdirSync(at, { recursive: true });
  return at;
}

function change(env: Env, projectId: string, next: DirectoryChange): ProjectDirectories {
  const current = env.projects.query.projectDirectories(projectId);
  return env.projects.commands.changeDirectories({ project_id: projectId, actor_id: "user-1", change: next, expected_revision: current.revision });
}

function refusedWith(code: string, textKey?: string): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.ok(error instanceof ActionError, String(error));
    assert.equal(error.code, code);
    if (textKey !== undefined) assert.equal(error.text_key, textKey);
    return true;
  };
}

const storedRows = (db: SqliteDatabase) => db.prepare("SELECT workspace_id, canonical_path, realpath_verified FROM workspaces ORDER BY workspace_id").all() as Array<{ workspace_id: string; canonical_path: string; realpath_verified: number }>;

test("SSC-20 a new project has its default output directory: no path in the catalog, the folder under this Home's outputs, not created, never missing, before it is made", () => {
  withHome(env => {
    const id = env.create("甲");
    const directories = env.projects.query.projectDirectories(id);
    assert.equal(directories.directories.length, 1);
    const [output] = directories.directories;
    assert.deepEqual([output!.default, output!.access], [true, "read_write"]);
    assert.equal(output!.canonical_path, join(env.outputs, id));
    assert.equal(output!.display_name, "Default location");
    assert.equal(output!.state, "not_created", "a default output directory that is not made yet is not missing: it is not created yet");
    assert.equal(existsSync(env.outputs), false, "registering a project makes no folder");
    const firstEvent = (env.db.prepare("SELECT event_id FROM project_events WHERE project_id = ? ORDER BY created_at, rowid LIMIT 1").get(id) as { event_id: string }).event_id;
    assert.equal(output!.workspace_id, projectOutputWorkspaceId(projectOutputHash(id, firstEvent)));
    assert.ok(isProjectOutputWorkspaceId(output!.workspace_id));
    assert.deepEqual(storedRows(env.db), [{ workspace_id: output!.workspace_id, canonical_path: `project-output:${id}`, realpath_verified: 0 }]);
    assert.deepEqual(env.projects.query.defaultDirectory(id).canonical_path, join(env.outputs, id));

    // The same catalog read from a Home copied elsewhere answers the new place; nothing in the catalog named the old one.
    const copied = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-directories-copy-")));
    try {
      const elsewhere = moduleOver(env.db, copied);
      assert.equal(elsewhere.query.defaultDirectory(id).canonical_path, join(copied, "outputs", id));
    } finally {
      rmSync(copied, { recursive: true, force: true });
    }
  });
});

test("SSC-20 a project id with a colon still has its own default output directory", () => {
  withHome(env => {
    const record = env.projects.lifecycle.prepareRecord({ project_id: "personal:notes", display_name: "带冒号" });
    env.projects.lifecycle.register(record, "project.created", "user-1");
    assert.equal(env.projects.query.defaultDirectory(record.project_id).canonical_path, join(env.outputs, record.project_id));
  });
});

test("SSC-22 moving the default directory to a folder and back to the default location finds the same row again, without the folder being made", () => {
  withHome(env => {
    const id = env.create("甲");
    const defaultId = env.projects.query.defaultDirectory(id).workspace_id;
    const mine = folder(env, "mine");
    const moved = change(env, id, { kind: "set_default", target: { workspace_path: mine } });
    // Batch 113 D-10: the project's own default location, which no one chose, leaves the project once another folder is the default.
    assert.deepEqual(moved.directories.map(item => [item.canonical_path === mine ? "mine" : item.workspace_id, item.default]), [["mine", true]]);
    const mineId = moved.directories.find(item => item.canonical_path === mine)!.workspace_id;
    assert.equal(storedRows(env.db).some(row => row.workspace_id === defaultId), false, "the default row went with its last link; the files would stay");
    const back = change(env, id, { kind: "set_default", target: { default_output: true } });
    assert.deepEqual(back.directories.map(item => [item.workspace_id, item.default]).sort(), [[defaultId, true], [mineId, false]].sort());
    assert.equal(existsSync(env.outputs), false);
  });
});

test("SSC-22 the default output keeps the id it was written with when later events share its first event's millisecond", () => {
  withHome(env => {
    const id = env.create("甲");
    const written = env.projects.query.defaultDirectory(id).workspace_id;
    const mine = folder(env, "mine");
    change(env, id, { kind: "add", workspace_path: mine });
    assert.equal(env.projects.query.defaultDirectory(id).workspace_id, written, "an event at the same instant does not change which came first");
    const again = change(env, id, { kind: "set_default", target: { default_output: true } });
    assert.equal(again.directories.find(item => item.default)?.workspace_id, written, "setting the default it already has is the same row, not a second one");
    change(env, id, { kind: "set_default", target: { workspace_path: mine } });
    const back = change(env, id, { kind: "set_default", target: { default_output: true } });
    assert.equal(back.directories.find(item => item.default)?.workspace_id, written, "and back from another folder, the same id again");
    assert.equal(storedRows(env.db).filter(row => row.canonical_path === `project-output:${id}`).length, 1);
  }, { sameMillisecond: true });
});

test("SSC-22 path to row: a project's default location is its row, here or in another project (batch 113 D-10); anywhere else in outputs is refused", () => {
  withHome(env => {
    const first = env.create("甲"), second = env.create("乙");
    const own = env.projects.query.defaultDirectory(first).workspace_id, others = env.projects.query.defaultDirectory(second).workspace_id;
    const added = change(env, first, { kind: "add", workspace_path: join(env.outputs, first) });
    assert.deepEqual(added.directories.map(item => [item.workspace_id, item.default]), [[own, true]], "the same row, linked once");
    // Another project's default location is the same folder in both projects: its one row, not a copy (was refused before D-10).
    const shared = change(env, first, { kind: "add", workspace_path: join(env.outputs, second) });
    assert.deepEqual(shared.directories.map(item => [item.workspace_id, item.default]).sort(), [[others, false], [own, true]].sort());
    assert.deepEqual(env.projects.query.projectDirectories(second).directories.map(item => item.workspace_id), [others], "still the other project's own");
    const chosen = change(env, first, { kind: "set_default", target: { workspace_path: join(env.outputs, second) } });
    assert.equal(chosen.directories.find(item => item.default)?.workspace_id, others);
    assert.throws(() => change(env, first, { kind: "add", workspace_path: join(env.outputs, first, "sub") }), refusedWith("projects.directory_duplicate"));
    assert.throws(() => change(env, first, { kind: "add", workspace_path: env.outputs }), refusedWith("projects.directory_duplicate"));

    // A different case of the Home's path still lands on the same row (APFS and NTFS fold case; realpath gives the stored spelling).
    mkdirSync(join(env.outputs, first), { recursive: true });
    const upper = join(env.home.toUpperCase(), "outputs", first);
    if (existsSync(upper)) {
      const again = change(env, first, { kind: "add", workspace_path: upper });
      assert.equal(again.directories.filter(item => item.workspace_id === own).length, 1);
    }
  });
});

test("SSC-22 a session bound in the default output directory or under it writes no row with a path", () => {
  withHome(env => {
    const first = env.create("甲"), second = env.create("乙");
    const before = storedRows(env.db);
    mkdirSync(join(env.outputs, first, "sub"), { recursive: true });
    env.projects.lifecycle.upsertWorkspaceMembership({ canonical_path: join(env.outputs, first), realpath_verified: true }, first, "user-1");
    env.projects.lifecycle.upsertWorkspaceMembership({ canonical_path: join(env.outputs, first, "sub"), realpath_verified: true }, first, "user-1");
    env.projects.lifecycle.upsertWorkspaceMembership({ canonical_path: join(env.outputs, second), realpath_verified: true }, first, "user-1");
    assert.deepEqual(storedRows(env.db), before, "still one row each, and neither names an absolute path");
    assert.equal(storedRows(env.db).every(row => row.canonical_path.startsWith("project-output:")), true);
    // A path read back from a row and passed in again leaves the row as it was.
    const output = env.projects.query.defaultDirectory(first);
    env.projects.lifecycle.upsertWorkspaceMembership({ canonical_path: output.canonical_path, realpath_verified: true }, first, "user-1");
    assert.deepEqual(storedRows(env.db), before);
  });
});

test("SSC-22 a path names its folder's row: a folder by its path, a default location by its place in outputs, nothing else in outputs or unlinked", () => {
  withHome(env => {
    const first = env.create("甲"), second = env.create("乙"), mine = folder(env, "mine");
    const added = change(env, first, { kind: "add", workspace_path: mine }).directories.find(item => item.canonical_path === mine)!;
    assert.equal(env.projects.query.workspaceIdAt(mine), added.workspace_id, "the row the folder was given, not one computed from its path");
    assert.equal(env.projects.query.workspaceIdAt(join(env.outputs, first)), env.projects.query.defaultDirectory(first).workspace_id);
    assert.equal(env.projects.query.workspaceIdAt(join(env.outputs, second)), env.projects.query.defaultDirectory(second).workspace_id);
    assert.equal(env.projects.query.workspaceIdAt(join(env.outputs, first, "sub")), null);
    assert.equal(env.projects.query.workspaceIdAt(env.outputs), null);
    assert.equal(env.projects.query.workspaceIdAt(folder(env, "unlinked")), null);
    // A runtime context's folder that stops offering the project: a folder's link goes; the project's default directory stays (SSC-17).
    assert.equal(env.projects.lifecycle.unlinkWorkspaceMembership(env.projects.query.defaultDirectory(first).workspace_id, first, "user-1"), "default_kept");
    assert.equal(env.projects.lifecycle.unlinkWorkspaceMembership(added.workspace_id, first, "user-1"), "unlinked");
    assert.deepEqual(env.projects.query.projectDirectories(first).directories.map(item => [item.workspace_id, item.default]),
      [[env.projects.query.defaultDirectory(first).workspace_id, true]]);
  });
});

test("SSC-03 a folder is linked once, in several projects, may be made the default, and local changes succeed across revisions", () => {
  withHome(env => {
    const first = env.create("甲"), second = env.create("乙");
    const shared = folder(env, "shared");
    const one = change(env, first, { kind: "add", workspace_path: shared });
    const two = change(env, second, { kind: "add", workspace_path: shared });
    const sharedId = one.directories.find(item => item.canonical_path === shared)!.workspace_id;
    assert.equal(two.directories.find(item => item.canonical_path === shared)!.workspace_id, sharedId, "one row for the folder");
    const again = change(env, first, { kind: "add", workspace_path: shared });
    assert.equal(again.directories.filter(item => item.canonical_path === shared).length, 1, "adding it again links it once");
    assert.equal(Number((env.db.prepare("SELECT COUNT(*) AS n FROM workspace_project_memberships WHERE workspace_id = ?").get(sharedId) as { n: number }).n), 2);

    const both = change(env, first, { kind: "set_default", target: { workspace_id: sharedId } });
    assert.equal(both.directories.find(item => item.default)?.workspace_id, sharedId, "the folder is the default now");
    assert.equal(both.directories.filter(item => item.default).length, 1);

    const stale = env.projects.query.projectDirectories(first).revision;
    const other = folder(env, "other");
    const addedOther = change(env, first, { kind: "add", workspace_path: other });
    const otherId = addedOther.directories.find(item => item.canonical_path === other)!.workspace_id;
    assert.throws(() => env.db.prepare("UPDATE workspace_project_memberships SET is_default = 1 WHERE project_id = ?").run(first), /UNIQUE/u, "one default directory per project, in the catalog itself");
    const removedWithStale = env.projects.commands.changeDirectories({ project_id: first, actor_id: "user-1", change: { kind: "remove", workspace_id: otherId }, expected_revision: stale });
    assert.equal(removedWithStale.directories.some(item => item.workspace_id === otherId), false, "single-user local directory change succeeds without CAS refusal (Decision 70)");
  });
});

test("SSC-03 only the newly linked folder in this project is offered for undo across revisions", () => {
  withHome(env => {
    const project_id = env.create("Team"), another = env.create("Personal");
    const a = folder(env, "A first"), b = folder(env, "B second");
    const read = () => env.projects.query.projectDirectories(project_id);
    const expected_revision = read().revision;
    const addFromEarlierRead = () => env.projects.commands.changeDirectories({
      project_id, actor_id: LOCAL_PERSON_ACTOR_ID, change: { kind: "add", workspace_path: b }, expected_revision,
    });
    change(env, another, { kind: "add", workspace_path: b });
    change(env, project_id, { kind: "add", workspace_path: a });
    const added = addFromEarlierRead();
    const directory = read().directories.find(item => item.canonical_path === b)!;
    assert.equal(added.added_workspace_id, directory.workspace_id);
    assert.equal(addFromEarlierRead().added_workspace_id, undefined);
    assert.equal(read().added_workspace_id, undefined);
    const removed = change(env, project_id, { kind: "remove", workspace_id: added.added_workspace_id });
    assert.equal(removed.added_workspace_id, undefined);
    assert.deepEqual(read().directories.filter(item => !item.default).map(item => item.canonical_path), [a]);
    assert.equal(env.projects.query.projectDirectories(another).directories.find(item => !item.default)?.canonical_path, b);
    assert.ok(existsSync(a) && existsSync(b));
  });
});

test("SSC-03 removing a folder: the default directory is not removed until another is chosen; any other folder goes", () => {
  withHome(env => {
    const id = env.create("甲");
    const mine = folder(env, "mine"), other = folder(env, "other");
    const mineId = change(env, id, { kind: "set_default", target: { workspace_path: mine } }).directories.find(item => item.canonical_path === mine)!.workspace_id;
    const otherId = change(env, id, { kind: "add", workspace_path: other }).directories.find(item => item.canonical_path === other)!.workspace_id;
    assert.throws(() => change(env, id, { kind: "remove", workspace_id: mineId }),
      refusedWith("actions.input_invalid", "workbench.projects.error.remove-default"), "the default directory stays");
    assert.equal(env.projects.query.projectDirectories(id).directories.find(item => item.workspace_id === mineId)?.default, true);
    const gone = change(env, id, { kind: "remove", workspace_id: otherId });
    assert.equal(gone.directories.some(item => item.workspace_id === otherId), false);
    assert.equal(storedRows(env.db).some(row => row.workspace_id === otherId), false, "no project left, so the row went too");
    assert.throws(() => change(env, id, { kind: "remove", workspace_id: otherId }), refusedWith("catalog.context.workspace_membership_not_found"));
  });
});

test("D-10 a folder's read-only switch: the catalog reads it from the stored access, the default stays read-write, and a read-only folder is not made the default", () => {
  withHome(env => {
    const stored = new Map<string, "read" | "read_write">();
    const projects = new ProjectsModule({ db: env.db, projects_directory: join(env.home, "projects"), outputs_directory: env.outputs, root_home_directory: env.home,
      plugins: { has: () => false, companions: () => [] }, directory_access: (_project, workspaceId) => stored.get(workspaceId) });
    const id = env.create("甲"), mine = folder(env, "mine");
    const read = () => projects.query.projectDirectories(id);
    const step = (next: DirectoryChange) => projects.commands.changeDirectories({ project_id: id, actor_id: LOCAL_PERSON_ACTOR_ID, change: next, expected_revision: read().revision });
    const mineId = step({ kind: "add", workspace_path: mine }).directories.find(item => item.canonical_path === mine)!.workspace_id;
    assert.equal(read().directories.find(item => item.workspace_id === mineId)?.access, "read_write", "a folder the person linked is read-write until they say otherwise");
    const before = read().revision;
    stored.set(mineId, "read");
    assert.equal(read().directories.find(item => item.workspace_id === mineId)?.access, "read", "the stored switch is what the folder reads as");
    assert.notEqual(read().revision, before, "a switch changes the revision a change is committed from");
    assert.throws(() => step({ kind: "set_default", target: { workspace_id: mineId } }), refusedWith("projects.directory_read_only"));
    const defaultId = projects.query.defaultDirectory(id).workspace_id;
    assert.throws(() => step({ kind: "set_access", workspace_id: defaultId, access: "read" }),
      refusedWith("actions.input_invalid", "workbench.projects.error.read-only-default"), "the default directory is always read-write");
    stored.set(defaultId, "read");
    assert.equal(read().directories.find(item => item.workspace_id === defaultId)?.access, "read_write", "even a stored switch does not make the default read-only");
    assert.throws(() => step({ kind: "set_access", workspace_id: "workspace-unknown", access: "read" }), refusedWith("catalog.context.workspace_membership_not_found"));
  });
});

test("SSC-16 repair only a folder that is gone: the id stays for every project, a path that is another row or does not resolve is refused", () => {
  withHome(env => {
    const first = env.create("甲"), second = env.create("乙");
    const old = folder(env, "old"), taken = folder(env, "taken");
    const oldId = change(env, first, { kind: "add", workspace_path: old }).directories.find(item => item.canonical_path === old)!.workspace_id;
    change(env, second, { kind: "add", workspace_path: old });
    change(env, second, { kind: "add", workspace_path: taken });
    assert.throws(() => change(env, first, { kind: "repair", workspace_id: oldId, workspace_path: folder(env, "new") }),
      refusedWith("actions.input_invalid", "workbench.projects.error.repair-existing"), "still where it was");
    assert.throws(() => change(env, first, { kind: "add", workspace_path: join(env.outside, "never") }), refusedWith("projects.directory_missing"));

    renameSync(old, join(env.outside, "moved"));
    assert.equal(env.projects.query.projectDirectories(first).directories.find(item => item.workspace_id === oldId)!.state, "missing");
    assert.throws(() => change(env, first, { kind: "repair", workspace_id: oldId, workspace_path: taken }), refusedWith("projects.directory_duplicate"), "never merges two rows");
    assert.throws(() => change(env, first, { kind: "repair", workspace_id: oldId, workspace_path: join(env.outside, "never") }), refusedWith("projects.directory_missing"));
    assert.throws(() => change(env, first, { kind: "repair", workspace_id: oldId, workspace_path: join(env.outputs, first) }), refusedWith("projects.directory_duplicate"));
    const repaired = change(env, first, { kind: "repair", workspace_id: oldId, workspace_path: join(env.outside, "moved") });
    assert.equal(repaired.directories.find(item => item.workspace_id === oldId)!.canonical_path, join(env.outside, "moved"));
    assert.equal(env.projects.query.projectDirectories(second).directories.find(item => item.workspace_id === oldId)!.state, "ok", "the other project follows");
  });
});

test("SSC-26 a folder named for another device's directory: map, change, unmap, and it goes with the folder; only this project", () => {
  withHome(env => {
    const first = env.create("甲"), second = env.create("乙");
    const mine = folder(env, "mine"), other = folder(env, "other");
    const mapped = change(env, first, { kind: "map_source", source_workspace_id: "workspace-from-laptop", target: { workspace_path: mine } });
    const mineId = mapped.directories.find(item => item.canonical_path === mine)!.workspace_id;
    assert.deepEqual(mapped.source_links, [{ source_workspace_id: "workspace-from-laptop", workspace_id: mineId }]);
    assert.deepEqual(env.projects.query.projectDirectories(second).source_links, [], "only this project");
    const changed = change(env, first, { kind: "map_source", source_workspace_id: "workspace-from-laptop", target: { workspace_path: other } });
    assert.equal(changed.source_links.length, 1);
    assert.notEqual(changed.source_links[0]!.workspace_id, mineId);
    assert.deepEqual(change(env, first, { kind: "unmap_source", source_workspace_id: "workspace-from-laptop" }).source_links, []);

    change(env, first, { kind: "map_source", source_workspace_id: "workspace-from-laptop", target: { workspace_id: mineId } });
    assert.deepEqual(change(env, first, { kind: "remove", workspace_id: mineId }).source_links, [], "the folder went, and the link with it");
    const toDefault = change(env, first, { kind: "map_source", source_workspace_id: "workspace-output-from-laptop", target: { default_output: true } });
    assert.deepEqual(toDefault.source_links.map(link => link.workspace_id), [env.projects.query.defaultDirectory(first).workspace_id]);
  });
});

test("SSC-26 one rule names the folder an id stands for here, for a reference and for a page alike: its own, the one named for it, or none", () => {
  const directories = { directories: [{ workspace_id: "here" }, { workspace_id: "named" }],
    source_links: [{ source_workspace_id: "laptop", workspace_id: "named" }, { source_workspace_id: "gone", workspace_id: "removed" }] };
  assert.equal(resolveWorkspaceId("here", directories), "here");
  assert.equal(resolveWorkspaceId("laptop", directories), "named");
  assert.equal(resolveWorkspaceId("gone", directories), null, "a link to a folder no longer in the project names nothing");
  assert.equal(resolveWorkspaceId("elsewhere", directories), null);
  // A reference reads through the same rule.
  assert.deepEqual(resolveWorkspaceFileSubject({ id: workspaceFileSubjectId("laptop", ["a", "b.md"]) }, directories), { workspace_id: "named", path: ["a", "b.md"] });
  assert.equal(resolveWorkspaceFileSubject({ id: workspaceFileSubjectId("gone", ["b.md"]) }, directories), null);
});

test("SSC-27 a folder for another device's directory may not be in the Home, hold it, be this project's own directory, or not resolve", () => {
  withHome(env => {
    const id = env.create("甲");
    const own = env.projects.query.defaultDirectory(id).workspace_id;
    assert.throws(() => change(env, id, { kind: "map_source", source_workspace_id: own, target: { workspace_path: folder(env, "a") } }), refusedWith("projects.directory_duplicate"));
    const inHome = join(env.home, "notes");
    mkdirSync(inHome);
    assert.throws(() => change(env, id, { kind: "map_source", source_workspace_id: "workspace-x", target: { workspace_path: inHome } }), refusedWith("actions.input_invalid"));
    assert.throws(() => change(env, id, { kind: "map_source", source_workspace_id: "workspace-x", target: { workspace_path: join(env.home, "..") } }), refusedWith("actions.input_invalid"), "a folder that holds the Home");
    assert.throws(() => change(env, id, { kind: "map_source", source_workspace_id: "workspace-x", target: { workspace_path: join(env.outside, "never") } }), refusedWith("projects.directory_missing"));
    const through = join(env.outside, "link-to-home");
    symlinkSync(env.home, through);
    assert.throws(() => change(env, id, { kind: "map_source", source_workspace_id: "workspace-x", target: { workspace_path: through } }), refusedWith("actions.input_invalid"), "through a symbolic link");
    // A folder that is already an input here and lies inside the Home is refused too.
    const linked = change(env, id, { kind: "add", workspace_path: inHome }).directories.find(item => item.canonical_path === inHome)!.workspace_id;
    assert.throws(() => change(env, id, { kind: "map_source", source_workspace_id: "workspace-x", target: { workspace_id: linked } }), refusedWith("actions.input_invalid"));
    // A folder with a link may not be repaired into the Home either.
    const away = folder(env, "away");
    const awayId = change(env, id, { kind: "map_source", source_workspace_id: "workspace-y", target: { workspace_path: away } }).source_links[0]!.workspace_id;
    rmSync(away, { recursive: true });
    assert.throws(() => change(env, id, { kind: "repair", workspace_id: awayId, workspace_path: inHome }), refusedWith("projects.directory_duplicate"), "inHome is already a row");
    const freshInHome = join(env.home, "fresh");
    mkdirSync(freshInHome);
    assert.throws(() => change(env, id, { kind: "repair", workspace_id: awayId, workspace_path: freshInHome }), refusedWith("actions.input_invalid"));
  });
});

test("SSC-27 mapping a folder treats a name starting with two dots as a complete path segment", () => {
  withHome(env => {
    const project = env.create("目录映射");
    const name = "..notes";
    const privateFolder = join(env.home, name);
    mkdirSync(privateFolder);
    const original = env.projects.query.projectDirectories(project);
    const map = (workspace_path: string) => personChange(env, project, {
      kind: "map_source",
      source_workspace_id: "workspace-from-laptop",
      target: { workspace_path },
    });
    assert.throws(() => map(privateFolder), error => {
      const key = "workbench.projects.error.folder-overlaps-data";
      refusedWith("actions.input_invalid", key)(error);
      const responses = ["zh", "en", "ja"].map(locale => {
        const { body, status } = localizeActionErrorResponse(error, locale);
        assert.equal(status, 400);
        assert.equal(body.error, readWorkbenchText(key, locale));
        assert.ok(!body.error.includes(env.home));
        return body.error;
      });
      assert.equal(new Set(responses).size, responses.length);
      return true;
    });
    assert.deepEqual(env.projects.query.projectDirectories(project), original);

    const outside = folder(env, name);
    const linked = map(outside);
    const workspace_id = linked.source_links[0]!.workspace_id;
    assert.equal(linked.directories.find(item => item.workspace_id === workspace_id)?.canonical_path, outside);
    rmSync(outside, { recursive: true });
    assert.throws(() => personChange(env, project, {
      kind: "repair",
      workspace_id,
      workspace_path: privateFolder,
    }), refusedWith("actions.input_invalid", "workbench.projects.error.folder-overlaps-data"));
    assert.equal(env.projects.query.projectDirectories(project).revision, linked.revision);
  });
});

test("SSC-21 a default output directory under a symbolic link, or with an id that is not one segment, is refused before anything is made", () => {
  withHome(env => {
    const id = env.create("甲");
    const elsewhere = folder(env, "elsewhere");
    symlinkSync(elsewhere, env.outputs);
    assert.throws(() => prepareProjectOutputDirectory(env.outputs, id, "read"), refusedWith("catalog.project_storage_invalid"));
    assert.throws(() => prepareProjectOutputDirectory(env.outputs, id, "write"), refusedWith("catalog.project_storage_invalid"));
    assert.equal(existsSync(join(elsewhere, id)), false, "nothing made through the link");
    rmSync(env.outputs);
    mkdirSync(env.outputs);
    symlinkSync(elsewhere, join(env.outputs, id));
    assert.throws(() => env.projects.lifecycle.prepareWorkspaceDirectory(env.projects.query.defaultDirectory(id).workspace_id, "write"), refusedWith("catalog.project_storage_invalid"));
    assert.throws(() => prepareProjectOutputDirectory(env.outputs, "../../x", "write"), refusedWith("catalog.project_storage_invalid"));
    env.db.prepare("UPDATE workspaces SET canonical_path = 'project-output:../../x'").run();
    assert.throws(() => env.projects.query.projectDirectories(id), refusedWith("catalog.project_storage_invalid"), "a row edited by hand to another project's id");
  });
});

test("SSC-24 the default output directory is made on the first write, and a read before that answers that it is not there", () => {
  withHome(env => {
    const id = env.create("甲");
    const output = env.projects.query.defaultDirectory(id).workspace_id;
    assert.deepEqual(env.projects.lifecycle.prepareWorkspaceDirectory(output, "read"), { path: join(env.outputs, id), exists: false });
    assert.equal(existsSync(env.outputs), false);
    assert.deepEqual(env.projects.lifecycle.prepareWorkspaceDirectory(output, "write"), { path: join(env.outputs, id), exists: true });
    assert.equal(existsSync(join(env.outputs, id)), true);
    const mine = folder(env, "mine");
    const mineId = change(env, id, { kind: "add", workspace_path: mine }).directories.find(item => item.canonical_path === mine)!.workspace_id;
    assert.deepEqual(env.projects.lifecycle.prepareWorkspaceDirectory(mineId, "read"), { path: mine, exists: true });
    assert.throws(() => env.projects.lifecycle.prepareWorkspaceDirectory("workspace-none", "read"), refusedWith("projects.directory_revoked"));
  });
});

/** One change as the person makes it (the local person's own actor, as every entry of theirs records). */
function personChange(env: Env, projectId: string, next: DirectoryChange): ProjectDirectories {
  const current = env.projects.query.projectDirectories(projectId);
  return env.projects.commands.changeDirectories({ project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID, change: next, expected_revision: current.revision });
}

test("BCD-04 the repository's instruction files are read only from an output the person chose, and not when they turned reading off", () => {
  withHome(env => {
    const project = env.create("代码");
    assert.deepEqual(env.projects.query.projectDirectories(project).instructions, { off: false, trusted: false, why_not: "default_output" }, "the default output is not the person's folder");
    const repo = folder(env, "repo");
    const chosen = personChange(env, project, { kind: "set_default", target: { workspace_path: repo } });
    assert.deepEqual(chosen.instructions, { off: false, trusted: true }, "the person's own folder as the output");
    const off = personChange(env, project, { kind: "set_instructions", off: true });
    assert.deepEqual(off.instructions, { off: true, trusted: false, why_not: "off" });
    assert.notEqual(off.revision, chosen.revision, "BCD-09: the switch is part of the revision");
    // Off belongs to the project, not the folder: another output stays off.
    const other = personChange(env, project, { kind: "set_default", target: { workspace_path: folder(env, "other") } });
    assert.deepEqual(other.instructions, { off: true, trusted: false, why_not: "off" });
    personChange(env, project, { kind: "set_instructions", off: false });
    // Back to the default location: not trusted, at once.
    assert.deepEqual(personChange(env, project, { kind: "set_default", target: { default_output: true } }).instructions, { off: false, trusted: false, why_not: "default_output" });
  });
});

test("BCD-04 an output a tool linked or the catalog upgrade picked is trusted only once the person confirms that very folder", () => {
  withHome(env => {
    const project = env.create("代码");
    const repo = folder(env, "repo"), next = folder(env, "next");
    // A folder a tool brought in, then made the output by someone other than the person (as the 1→2 upgrade did for a lone folder).
    // It stays an input too, so switching the output away keeps the folder in the project (one that was only the output would leave it).
    change(env, project, { kind: "add", workspace_path: repo });
    const linked = change(env, project, { kind: "set_default", target: { workspace_path: repo } });
    const repoId = linked.directories.find(item => item.default)!.workspace_id;
    env.db.prepare("UPDATE workspace_project_memberships SET bound_by = 'molis-work-upgrade' WHERE project_id = ? AND workspace_id = ?").run(project, repoId);
    const before = env.projects.query.projectDirectories(project);
    assert.deepEqual(before.instructions, { off: false, trusted: false, why_not: "not_chosen" }, "not the person's until confirmed");
    const confirmed = personChange(env, project, { kind: "set_instructions", off: false });
    assert.deepEqual(confirmed.instructions, { off: false, trusted: true });
    assert.notEqual(confirmed.revision, before.revision, "BCD-09: a change of trust is a new revision");
    // The confirmation names that folder: a new output linked by a tool is not trusted by it; back to the confirmed folder, it is again.
    change(env, project, { kind: "set_default", target: { workspace_path: next } });
    const nextId = env.projects.query.projectDirectories(project).directories.find(item => item.default)!.workspace_id;
    env.db.prepare("UPDATE workspace_project_memberships SET bound_by = 'binding:tool' WHERE project_id = ? AND workspace_id = ?").run(project, nextId);
    assert.equal(env.projects.query.projectDirectories(project).instructions.trusted, false);
    change(env, project, { kind: "set_default", target: { workspace_id: repoId } });
    assert.equal(env.projects.query.projectDirectories(project).instructions.trusted, true, "the same folder again keeps its confirmation");
  });
});

test("BCD-09 set_instructions succeeds across revisions locally, and the setting goes with its project", () => {
  withHome(env => {
    const project = env.create("代码");
    const stale = env.projects.query.projectDirectories(project).revision;
    personChange(env, project, { kind: "set_instructions", off: true });
    const updated = env.projects.commands.changeDirectories({ project_id: project, actor_id: LOCAL_PERSON_ACTOR_ID, change: { kind: "set_instructions", off: false }, expected_revision: stale });
    assert.equal(updated.instructions.off, false, "single-user local instruction update succeeds without CAS refusal (Decision 70)");
    env.db.prepare("DELETE FROM projects WHERE project_id = ?").run(project);
    assert.equal((env.db.prepare("SELECT COUNT(*) AS n FROM project_instruction_settings").get() as { n: number }).n, 0, "ON DELETE CASCADE");
  });
});

test("F-modules-server-02/08 regular files are refused as project directories and recycled project workspaces are hidden from workspace directory listing", () => {
  withHome(env => {
    const project = env.create("文件校验");
    const plainFile = join(env.outside, "not-a-dir.txt");
    writeFileSync(plainFile, "plain file");
    assert.throws(() => change(env, project, { kind: "add", workspace_path: plainFile }), refusedWith("projects.directory_missing"));
    assert.throws(() => change(env, project, { kind: "set_default", target: { workspace_path: plainFile } }), refusedWith("projects.directory_missing"));
    assert.throws(() => change(env, project, { kind: "map_source", source_workspace_id: "remote-ws", target: { workspace_path: plainFile } }), refusedWith("projects.directory_missing"));
    const gone = folder(env, "gone-for-repair");
    const goneId = change(env, project, { kind: "add", workspace_path: gone }).directories.find(item => item.canonical_path === gone)!.workspace_id;
    rmSync(gone, { recursive: true });
    assert.throws(() => change(env, project, { kind: "repair", workspace_id: goneId, workspace_path: plainFile }), refusedWith("projects.directory_missing"));

    const live = env.create("保留项目");
    const liveDir = folder(env, "live-dir"), recycledDir = folder(env, "recycled-dir");
    change(env, live, { kind: "add", workspace_path: liveDir });
    change(env, project, { kind: "add", workspace_path: recycledDir });
    env.db.prepare("INSERT INTO project_recycle (project_id, recycled, generation, observed_at) VALUES (?, 1, 1, ?)").run(project, "2026-11-08T00:00:00.000Z");
    const listed = env.projects.query.listWorkspaceDirectory().map(row => row.canonical_path);
    assert.ok(listed.includes(liveDir));
    assert.ok(!listed.includes(recycledDir), "workspaces owned solely by a recycled project are excluded");
  });
});
