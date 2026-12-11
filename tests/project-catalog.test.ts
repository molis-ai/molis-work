import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { type MolisWorkProjectCatalog, type RuntimeWorkContext } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { projectDatabases } from "@molis-ai/molis-work-app-local-host";
import { readSqliteStore } from "@molis-ai/molis-work-storage";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { GoalProjectApplication, boardSnapshot } from "./fixtures/goal-application.js";

async function withTemporaryDirectory<T>(run: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-project-catalog-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("catalog session closes its catalog after successful work", async () => {
  await withTemporaryDirectory(async (directory) => {
    let scopedCatalog: MolisWorkProjectCatalog | null = null;
    const result = await withMolisWorkProjectCatalog(
      { homeDirectory: join(directory, ".molis-work") },
      (catalog) => {
        scopedCatalog = catalog;
        return catalog.listProjects().length;
      },
    );

    assert.equal(result, 0);
    assert.ok(scopedCatalog);
    assert.throws(() => scopedCatalog!.listProjects(), /database connection is not open/i);
  });
});

test("catalog session closes its catalog when work fails", async () => {
  await withTemporaryDirectory(async (directory) => {
    let scopedCatalog: MolisWorkProjectCatalog | null = null;
    await assert.rejects(
      withMolisWorkProjectCatalog(
        { homeDirectory: join(directory, ".molis-work") },
        (catalog) => {
          scopedCatalog = catalog;
          throw new Error("fixture failure");
        },
      ),
      /fixture failure/,
    );

    assert.ok(scopedCatalog);
    assert.throws(() => scopedCatalog!.listProjects(), /database connection is not open/i);
  });
});

// C-12: listing a Home's project libraries runs before anything takes the Home to write (cross-library recovery, backups), so it reads with
// no lock and must leave a closed catalog and library as they were: no `-wal` or `-shm` beside them for a later owner to find.
test("listing a Home's project libraries with no lock leaves no side files beside a closed catalog or library", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, ".molis-work");
    const created = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "Listed", actor_id: "user" }));
    const catalogDirectory = join(home, "projects"), libraryDirectory = dirname(created.database_path);
    const sideFiles = (names: readonly string[]) => names.filter(name => name.endsWith("-wal") || name.endsWith("-shm"));
    const before = { catalog: (await readdir(catalogDirectory)).sort(), library: (await readdir(libraryDirectory)).sort() };
    assert.deepEqual(sideFiles([...before.catalog, ...before.library]), [], "the catalog and library are closed");
    assert.ok(projectDatabases(home).includes(relative(home, created.database_path)), "the project's library is listed");
    assert.equal(readSqliteStore(created.database_path, db => (db.prepare("SELECT count(*) AS n FROM project_root").get() as { n: number }).n), 1);
    assert.deepEqual({ catalog: (await readdir(catalogDirectory)).sort(), library: (await readdir(libraryDirectory)).sort() }, before);
  });
});

test("opening a future catalog fails without rewriting its schema or project facts", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const created = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const project = await created.createProject({ display_name: "保留项目", actor_id: "user" });
    created.close();

    const databasePath = join(home, "projects", "catalog.db");
    const future = openTestSqlite(databasePath);
    const supportedVersion = Number(future.prepare<unknown[], { value: unknown }>("SELECT value FROM catalog_meta WHERE key = 'schema_version'").get()?.value);
    const futureVersion = supportedVersion + 1;
    try {
      future.prepare("UPDATE catalog_meta SET value = ? WHERE key = 'schema_version'").run(String(futureVersion));
    } finally {
      future.close();
    }

    await assert.rejects(
      () => openMolisWorkProjectCatalog({ homeDirectory: home }),
      (error: unknown) =>
        error instanceof ActionError
        && error.code === "storage.schema_version_mismatch"
        && error.details?.found === futureVersion
        && error.details?.expected === supportedVersion
        && error.details?.path === join("projects", "catalog.db"),
    );

    assert.throws(
      () => projectDatabases(home),
      (error: unknown) =>
        error instanceof ActionError
        && error.code === "storage.schema_version_mismatch"
        && error.details?.found === futureVersion
        && error.details?.expected === supportedVersion
        && error.details?.path === join("projects", "catalog.db"),
    );

    const preserved = openTestSqlite(databasePath, { readonly: true });
    try {
      assert.equal(
        preserved.prepare<unknown[], { value: unknown }>("SELECT value FROM catalog_meta WHERE key = 'schema_version'").get()?.value,
        String(futureVersion),
      );
      assert.equal(
        preserved.prepare<unknown[], { display_name: unknown }>("SELECT display_name FROM projects WHERE project_id = ?").get(project.project_id)?.display_name,
        "保留项目",
      );
    } finally {
      preserved.close();
    }
  });
});

function stableContext(runtimeId: string, workContextId: string): RuntimeWorkContext {
  return {
    runtime_id: runtimeId,
    stable_work_context_id: workContextId,
    host_declares_stable: true,
  };
}

function workspaceContext(
  runtimeId: string,
  workContextId: string | null,
  workspacePath: string,
): RuntimeWorkContext {
  return {
    runtime_id: runtimeId,
    stable_work_context_id: workContextId,
    host_declares_stable: workContextId !== null,
    workspace: { canonical_path: workspacePath, realpath_verified: false },
  };
}

test("managed projects have immutable identities, duplicate names, and isolated SQLite facts", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const userProjectFile = join(directory, "user-project", "note.txt");
    await mkdir(join(directory, "user-project"), { recursive: true });
    await writeFile(userProjectFile, "untouched");
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      const first = await catalog.createProject({ display_name: "同名项目", actor_id: "user" });
      const second = await catalog.createProject({ display_name: "同名项目", actor_id: "user" });
      assert.notEqual(first.project_id, second.project_id);
      assert.notEqual(first.database_path, second.database_path);
      assert.equal(first.data_class, "user");
      assert.deepEqual(catalog.listProjects().map(project => project.project_id).sort(),
        [first.project_id, second.project_id].sort());

      const firstStore = new LocalProjectDatabase(first.database_path);
      try {
        const application = new GoalProjectApplication(firstStore);
        application.projectOpened(first.project_id); // S8b: a new project's board is made by Goals when the project is first opened
        application.goals.commands.createGoal(
          first.project_id,
          {
            goal_id: "only-first",
            title: "只在第一个项目",
            outcome: "项目隔离",
            why: "测试隔离",
            business_logic: "第一个项目的 Goal 不应出现在第二个项目。",
            definition_state: "accepted",
            decomposition_state: "closed_leaf",
            acceptance_criteria: [
              {
                criterion_id: "only-first-criterion",
                statement: "fixture",
                decision_method: "automated_check",
                pass_condition: "fixture",
              },
            ],
          },
          { actor_id: "user", idempotency_key: "first-only" },
        );
      } finally {
        firstStore.close();
      }
      const secondStore = new LocalProjectDatabase(second.database_path);
      try {
        new GoalProjectApplication(secondStore).projectOpened(second.project_id);
        assert.equal(boardSnapshot(secondStore, second.project_id).goals.length, 0);
      } finally {
        secondStore.close();
      }

      const renamed = catalog.renameProject(first.project_id, "重命名后", "user", first.display_name);
      assert.equal(renamed.project_id, first.project_id);
      assert.equal(renamed.database_path, first.database_path);
      assert.equal(await readFile(userProjectFile, "utf8"), "untouched");
    } finally {
      catalog.close();
    }
  });
});

test("runtime Session/work-entry contexts reconnect only after an explicit binding and require a separate rebind confirmation", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      const first = await catalog.createProject({ display_name: "同名项目", actor_id: "user" });
      const second = await catalog.createProject({ display_name: "同名项目", actor_id: "user" });
      const codexEntry = stableContext("codex", "workspace-entry-01");
      const claudeEntry = stableContext("claude-code", "workspace-entry-01");

      assert.deepEqual(catalog.resolveRuntimeContext(codexEntry), {
        status: "unbound",
        reason: "unknown_context",
        next_action: "use_explicit_existing_selection_or_ask_user_to_select_or_create",
        context: { runtime_id: "codex", stable_work_context_id: "workspace-entry-01" },
        project: null,
        connection: null,
        suggested_projects: [],
        available_projects: [
          { project_id: first.project_id, display_name: "同名项目" },
          { project_id: second.project_id, display_name: "同名项目" },
        ],
      });
      assert.equal(
        catalog.resolveRuntimeContext({
          runtime_id: "codex",
          stable_work_context_id: "workspace-entry-01",
          host_declares_stable: false,
        }).reason,
        "missing_stable_context",
      );
      assert.equal(
        catalog.resolveRuntimeContext(stableContext("codex", "same-name-as-project")).status,
        "unbound",
      );
      assert.deepEqual(catalog.listRuntimeContextBindings(), []);

      const initial = catalog.bindRuntimeContext({
        context: codexEntry,
        project_id: first.project_id,
        actor_id: "runtime",
      });
      assert.equal(initial.status, "bound");
      assert.equal(initial.connection?.project_id, first.project_id);
      assert.equal(initial.connection?.database_path, first.database_path);

      const secondRuntime = catalog.bindRuntimeContext({
        context: claudeEntry,
        project_id: first.project_id,
        actor_id: "runtime",
      });
      assert.equal(secondRuntime.connection?.project_id, initial.connection?.project_id);
      assert.equal(secondRuntime.connection?.database_path, initial.connection?.database_path);
      assert.deepEqual(
        catalog.listRuntimeContextBindings().map((binding) => [
          binding.runtime_id,
          binding.stable_work_context_id,
          binding.project_id,
        ]).sort(),
        [
          ["claude-code", "workspace-entry-01", first.project_id],
          ["codex", "workspace-entry-01", first.project_id],
        ],
      );

      const rebound = catalog.bindRuntimeContext({
        context: codexEntry,
        project_id: second.project_id,
        actor_id: "runtime",
      });
      assert.equal(rebound.connection?.project_id, second.project_id);
      assert.equal(catalog.resolveRuntimeContext(claudeEntry).connection?.project_id, first.project_id);
      assert.equal(
        catalog.listRuntimeContextBindings().find((binding) => binding.runtime_id === "codex")?.project_id,
        second.project_id,
      );
      assert.deepEqual(
        catalog.listRuntimeContextBindingEvents(codexEntry).map((event) => [
          event.type,
          event.previous_project_id,
          event.project_id,
        ]),
        [
          ["context.bound", null, first.project_id],
          ["context.rebound", first.project_id, second.project_id],
        ],
      );

      catalog.renameProject(second.project_id, "改过显示名也不影响绑定", "user", second.display_name);
      assert.equal(catalog.resolveRuntimeContext(codexEntry).connection?.project_id, second.project_id);
    } finally {
      catalog.close();
    }

    const reopened = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      assert.equal(
        reopened.resolveRuntimeContext(stableContext("codex", "workspace-entry-01")).status,
        "bound",
      );
      assert.equal(
        reopened.resolveRuntimeContext(stableContext("claude-code", "workspace-entry-01")).status,
        "bound",
      );
      assert.equal(reopened.listRuntimeContextBindings().length, 2);
    } finally {
      reopened.close();
    }
  });
});

test("canonical workspace routing supports symlinks, multiple project candidates, and isolated Session overrides", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const workspace = join(directory, "ordinary-project-directory");
    const workspaceAlias = join(directory, "project-alias");
    await mkdir(workspace, { recursive: true });
    await symlink(workspace, workspaceAlias);
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      const first = await catalog.createProject({ display_name: "产品规划", actor_id: "user" });
      const second = await catalog.createProject({ display_name: "发布准备", actor_id: "user" });
      const noSession = workspaceContext("codex", null, workspace);
      const firstSession = workspaceContext("codex", "thread-1", workspace);
      const aliasSession = workspaceContext("codex", "thread-2", workspaceAlias);

      const initial = catalog.bindRuntimeContext({
        context: noSession,
        project_id: first.project_id,
        actor_id: "runtime-codex",
      });
      assert.equal(initial.project?.project_id, first.project_id);
      assert.equal(catalog.listRuntimeContextBindings().length, 0);
      // SSC-22: the context carries the folder's path; its row is found by that path. Each project also has its own default location.
      const workspaceId = catalog.listWorkspaceDirectory().find(record => record.canonical_path === initial.context.workspace?.canonical_path)!.workspace_id;
      const atWorkspace = () => catalog.listWorkspaceMemberships().filter(membership => membership.workspace_id === workspaceId);
      const initialMembership = atWorkspace();
      assert.equal(initialMembership.length, 1);
      assert.equal(initialMembership[0]?.default, false);
      assert.equal(initialMembership[0]?.workspace_name, "ordinary-project-directory");

      // One project on the folder: a fresh Session there connects to it (user decision 2026-12-10).
      const aliasResolved = catalog.resolveRuntimeContext(aliasSession);
      assert.deepEqual([aliasResolved.status, aliasResolved.connection?.project_id], ["bound", first.project_id]);
      // The alias resolves to the same folder path, so to the same row.
      assert.equal(
        aliasResolved.context.workspace?.canonical_path,
        initial.context.workspace?.canonical_path,
      );

      catalog.bindRuntimeContext({
        context: firstSession,
        project_id: first.project_id,
        actor_id: "runtime-codex",
      });

      const sessionOverride = catalog.bindRuntimeContext({
        context: aliasSession,
        project_id: second.project_id,
        actor_id: "runtime-codex",
      });
      assert.equal(sessionOverride.project?.project_id, second.project_id);
      // Both projects have the folder; in neither is it the default directory (no default project is kept).
      assert.deepEqual(atWorkspace().map(membership => [membership.project_id, membership.default]).sort(),
        [[first.project_id, false], [second.project_id, false]].sort());
      assert.equal(catalog.resolveRuntimeContext(firstSession).project?.project_id, first.project_id);
      assert.equal(catalog.resolveRuntimeContext(aliasSession).project?.project_id, second.project_id);
      // Two projects on the folder: a fresh Session there connects to neither, and the person chooses.
      const needsChoice = catalog.resolveRuntimeContext(workspaceContext("codex", "thread-3", workspace));
      assert.deepEqual([needsChoice.status, needsChoice.project, needsChoice.connection], ["choose", null, null]);
      assert.deepEqual(needsChoice.suggested_projects.map(item => item.project_id).sort(), [first.project_id, second.project_id].sort());
      assert.equal(catalog.resolveRuntimeContext(workspaceContext("generic", null, workspace)).status, "choose");

      catalog.changeDirectories({
        project_id: second.project_id,
        actor_id: "user",
        change: { kind: "remove", workspace_id: workspaceId },
        expected_revision: catalog.projectDirectories(second.project_id).revision,
      });
      const single = catalog.resolveRuntimeContext(workspaceContext("generic", null, workspace));
      assert.deepEqual([single.status, single.connection?.project_id], ["bound", first.project_id]);

      assert.equal(
        catalog.resolveRuntimeContext({
          runtime_id: "generic",
          stable_work_context_id: null,
          host_declares_stable: false,
        }).reason,
        "missing_stable_context",
      );
    } finally {
      catalog.close();
    }
  });
});

test("SSC-22 SSC-17 a Runtime in a project's default output directory connects to that project by the folder's path, and unlinking there leaves the output", async () => {
  await withTemporaryDirectory(async (directory) => {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: join(directory, "home", ".molis-work") });
    try {
      const project = await catalog.createProject({ display_name: "产品规划", actor_id: "user" });
      const outputId = catalog.defaultDirectory(project.project_id).workspace_id;
      const place = catalog.prepareWorkspaceDirectory(project.project_id, outputId, "write").path;
      const there = workspaceContext("codex", null, place);
      // One project on the folder connects (user decision 2026-12-10).
      const resolved = catalog.resolveRuntimeContext(there);
      assert.deepEqual([resolved.status, resolved.connection?.project_id], ["bound", project.project_id]);
      const unlinked = catalog.unbindRuntimeContext({ context: there, actor_id: "runtime-codex",
        binding_scope: "workspace", project_id: project.project_id });
      assert.deepEqual([unlinked.changed, unlinked.unbound_project], [false, null]);
      assert.deepEqual(catalog.projectDirectories(project.project_id).directories.map(item => [item.workspace_id, item.default]), [[outputId, true]]);
      assert.equal(catalog.resolveRuntimeContext(there).connection?.project_id, project.project_id, "the folder still connects its project");
    } finally {
      catalog.close();
    }
  });
});

test("a fresh Runtime Session is offered the project its Runtime last confirmed, needs confirmation, and rejection stays local", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      const primary = await catalog.createProject({ display_name: "Alpha 主项目", actor_id: "user" });
      const related = await catalog.createProject({ display_name: "Alpha 文档", actor_id: "user" });
      const unrelated = await catalog.createProject({ display_name: "Beta 项目", actor_id: "user" });
      catalog.bindRuntimeContext({ context: stableContext("codex", "earlier-session"), project_id: primary.project_id, actor_id: "runtime-codex" });
      const firstSession = stableContext("codex", "new-session-a");

      const suggested = catalog.resolveRuntimeContext(firstSession);
      assert.equal(suggested.status, "suggested");
      assert.equal(suggested.reason, null);
      assert.equal(
        suggested.next_action,
        "use_explicit_existing_selection_or_ask_user_to_confirm_suggestion",
      );
      assert.equal(suggested.project, null);
      assert.equal(suggested.connection, null);
      // Only the confirmed history: a project whose name merely looks alike ("Alpha 文档") is not offered.
      assert.deepEqual(suggested.suggested_projects.map((project) => project.project_id), [primary.project_id]);
      assert.deepEqual(suggested.suggested_projects.map((project) => project.reason_code), ["confirmed_history"]);
      assert.deepEqual(suggested.available_projects.map((project) => project.project_id).sort(), [
        primary.project_id,
        related.project_id,
        unrelated.project_id,
      ].sort());
      assert.equal(catalog.listRuntimeContextBindingEvents(firstSession).length, 0);

      const rejected = catalog.rejectRuntimeContextSuggestion({
        context: firstSession,
        project_id: primary.project_id,
        actor_id: "runtime-codex",
      });
      assert.equal(rejected.changed, true);
      assert.equal(rejected.rejected_project.project_id, primary.project_id);
      // Nothing else decides, so the Runtime's model gets every project and asks the person.
      assert.deepEqual([rejected.resolution.status, rejected.resolution.reason, rejected.resolution.connection], ["unbound", "unknown_context", null]);
      assert.deepEqual(rejected.resolution.suggested_projects, []);
      assert.ok(rejected.resolution.available_projects.some((project) => project.project_id === primary.project_id));

      const replayedRejection = catalog.rejectRuntimeContextSuggestion({
        context: firstSession,
        project_id: primary.project_id,
        actor_id: "runtime-codex",
      });
      assert.equal(replayedRejection.changed, false);

      const distinctSession = stableContext("codex", "new-session-b");
      const distinctResolution = catalog.resolveRuntimeContext(distinctSession);
      assert.equal(distinctResolution.status, "suggested");
      assert.equal(distinctResolution.connection, null);
      assert.equal(distinctResolution.suggested_projects[0]?.project_id, primary.project_id);

      const bound = catalog.bindRuntimeContext({
        context: firstSession,
        project_id: related.project_id,
        actor_id: "runtime-codex",
      });
      assert.equal(bound.status, "bound");
      assert.equal(bound.connection?.project_id, related.project_id);
      assert.equal(catalog.resolveRuntimeContext(firstSession).connection?.project_id, related.project_id);
      assert.equal(catalog.resolveRuntimeContext(distinctSession).connection, null);

      const historyOnlySession = stableContext("codex", "new-session-from-confirmed-history");
      const historyOnlySuggestion = catalog.resolveRuntimeContext(historyOnlySession);
      assert.equal(historyOnlySuggestion.status, "suggested");
      assert.equal(historyOnlySuggestion.connection, null);
      assert.equal(historyOnlySuggestion.suggested_projects[0]?.project_id, related.project_id);
    } finally {
      catalog.close();
    }
  });
});

test("F2 a Runtime in or below one project's linked folder connects to it by the folder, never by the project's name", async () => {
  await withTemporaryDirectory(async (directory) => {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: join(directory, "home", ".molis-work") });
    try {
      const link = (projectId: string, folder: string) => catalog.changeDirectories({ project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID,
        change: { kind: "add", workspace_path: folder }, expected_revision: catalog.projectDirectories(projectId).revision });
      const at = (path: string) => catalog.resolveRuntimeContext(workspaceContext("codex", "f2-fresh", path));
      const user = join(directory, "user");
      const folders = { work: join(user, "work"), other: join(user, "other"), unlinked: join(user, "work-notes") };
      const deep = join(folders.work, "src", "deep"), insideUnlinked = join(folders.unlinked, "work");
      for (const folder of [folders.other, deep, insideUnlinked]) await mkdir(folder, { recursive: true });
      // Generic names that say nothing about where the work is.
      const first = await catalog.createProject({ display_name: "Work", actor_id: LOCAL_PERSON_ACTOR_ID });
      const second = await catalog.createProject({ display_name: "Work 2", actor_id: LOCAL_PERSON_ACTOR_ID });
      link(first.project_id, folders.work);
      link(second.project_id, folders.other);

      // (a) one linked project at or above the path: connected to it, with no question asked.
      const below = at(deep);
      assert.deepEqual([below.status, below.connection?.project_id], ["bound", first.project_id]);
      const exact = at(folders.other);
      assert.deepEqual([exact.status, exact.connection?.project_id], ["bound", second.project_id]);
      // (b) a renamed project is still found by its folder.
      catalog.renameProject(first.project_id, "完全不同的名字", LOCAL_PERSON_ACTOR_ID);
      assert.equal(at(deep).connection?.project_id, first.project_id);
      // (c) a folder linked to no project decides nothing, even when its name matches a project's: the Runtime's model gets every
      // project and asks the person.
      const undecided = at(insideUnlinked);
      assert.deepEqual([undecided.status, undecided.reason, undecided.suggested_projects], ["unbound", "unknown_context", []]);
      assert.deepEqual(undecided.available_projects.map(item => item.project_id).sort(), [first.project_id, second.project_id].sort());
    } finally {
      catalog.close();
    }
  });
});

test("F2 two or more projects linked at or above the folder connect nothing: every one is a candidate, nearest folder first", async () => {
  await withTemporaryDirectory(async (directory) => {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: join(directory, "home", ".molis-work") });
    try {
      const link = (projectId: string, folder: string) => catalog.changeDirectories({ project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID,
        change: { kind: "add", workspace_path: folder }, expected_revision: catalog.projectDirectories(projectId).revision });
      const context = (path: string) => workspaceContext("codex", "f2-nested", path);
      const at = (path: string) => catalog.resolveRuntimeContext(context(path));
      const candidates = (path: string) => at(path).suggested_projects.map(item => [item.project_id, item.reason_code]);
      const user = join(directory, "user"), app = join(user, "code", "app"), deep = join(app, "src"), notes = join(user, "notes");
      for (const folder of [deep, notes]) await mkdir(folder, { recursive: true });
      const project = await catalog.createProject({ display_name: "App", actor_id: LOCAL_PERSON_ACTOR_ID });
      const everything = await catalog.createProject({ display_name: "Everything", actor_id: LOCAL_PERSON_ACTOR_ID });
      link(project.project_id, app);
      // The person's whole user folder is linked to another project: everything below it belongs to that project too.
      link(everything.project_id, user);

      const nested = at(deep);
      assert.deepEqual([nested.status, nested.next_action, nested.project, nested.connection],
        ["choose", "ask_user_to_choose_one_linked_project", null, null]);
      assert.deepEqual(candidates(deep), [[project.project_id, "linked_ancestor"], [everything.project_id, "linked_ancestor"]]);
      assert.deepEqual(candidates(app), [[project.project_id, "linked_exact"], [everything.project_id, "linked_ancestor"]]);
      assert.equal(catalog.listRuntimeContextBindingEvents(context(deep)).length, 0, "nothing is bound");
      // Only the big folder above: its one project connects.
      assert.deepEqual([at(notes).status, at(notes).connection?.project_id], ["bound", everything.project_id]);
      // Two projects on the same folder are a choice too.
      const third = await catalog.createProject({ display_name: "Notes", actor_id: LOCAL_PERSON_ACTOR_ID });
      link(third.project_id, user);
      const shared = at(notes);
      assert.deepEqual([shared.status, shared.suggested_projects.map(item => item.project_id).sort()],
        ["choose", [everything.project_id, third.project_id].sort()]);
    } finally {
      catalog.close();
    }
  });
});

test("F2 Japanese project names: the linked folder decides, whatever the names or the folder's name say", async () => {
  await withTemporaryDirectory(async (directory) => {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: join(directory, "home", ".molis-work") });
    try {
      const accounting = await catalog.createProject({ display_name: "経理プロジェクト", actor_id: LOCAL_PERSON_ACTOR_ID });
      const sales = await catalog.createProject({ display_name: "販売プロジェクト", actor_id: LOCAL_PERSON_ACTOR_ID });
      // The person keeps the sales project's work in a folder named after accounting.
      const linked = join(directory, "経理"), unlinked = join(directory, "経理プロジェクト");
      await mkdir(join(linked, "月次"), { recursive: true });
      await mkdir(unlinked, { recursive: true });
      catalog.changeDirectories({ project_id: sales.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, change: { kind: "add", workspace_path: linked },
        expected_revision: catalog.projectDirectories(sales.project_id).revision });
      const at = (path: string) => catalog.resolveRuntimeContext(workspaceContext("codex", "jp-fresh", path));
      assert.equal(at(join(linked, "月次")).connection?.project_id, sales.project_id);
      const sameName = at(unlinked);
      assert.deepEqual([sameName.status, sameName.suggested_projects], ["unbound", []]);
      assert.ok(sameName.available_projects.some(item => item.project_id === accounting.project_id));
      // Each linked at a different level above the same folder: the person chooses between the two, nearest first.
      catalog.changeDirectories({ project_id: accounting.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
        change: { kind: "add", workspace_path: join(linked, "月次") }, expected_revision: catalog.projectDirectories(accounting.project_id).revision });
      const both = at(join(linked, "月次"));
      assert.deepEqual([both.status, both.suggested_projects.map(item => [item.display_name, item.reason_code])],
        ["choose", [["経理プロジェクト", "linked_exact"], ["販売プロジェクト", "linked_ancestor"]]]);
    } finally {
      catalog.close();
    }
  });
});

test("current Runtime can create and bind one new project, replay it, and switch to another", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const context = stableContext("codex", "create-and-bind-entry");
    try {
      const created = await catalog.createProjectAndBindRuntimeContext({
        context,
        display_name: "当前 Runtime 项目",
        actor_id: "runtime-codex",
        idempotency_key: "create-current-runtime-project",
      });
      assert.equal(created.status, "bound");
      assert.equal(created.project?.display_name, "当前 Runtime 项目");
      assert.equal(catalog.listProjects().length, 1);
      assert.ok(created.connection);
      assert.equal((await stat(created.connection.database_path)).isFile(), true);

      const replay = await catalog.createProjectAndBindRuntimeContext({
        context,
        display_name: "当前 Runtime 项目",
        actor_id: "runtime-codex",
        idempotency_key: "create-current-runtime-project",
      });
      assert.equal(replay.connection?.project_id, created.connection?.project_id);
      assert.equal(catalog.listProjects().length, 1);

      await assert.rejects(
        () =>
          catalog.createProjectAndBindRuntimeContext({
            context,
            display_name: "同一个请求却换了名称",
            actor_id: "runtime-codex",
            idempotency_key: "create-current-runtime-project",
          }),
        (error: unknown) =>
          error instanceof ActionError && error.code === "work.context.idempotency_conflict",
      );

      // A bound entry switches to the project it creates; the person can switch back.
      const switched = await catalog.createProjectAndBindRuntimeContext({
        context,
        display_name: "直接切换到的新项目",
        actor_id: "runtime-codex",
        idempotency_key: "create-and-switch",
      });
      assert.equal(catalog.resolveRuntimeContext(context).connection?.project_id, switched.connection?.project_id);
      assert.equal(catalog.listProjects().length, 2);

      await assert.rejects(
        () =>
          catalog.createProjectAndBindRuntimeContext({
            context: {
              runtime_id: "codex",
              stable_work_context_id: null,
              host_declares_stable: false,
            },
            display_name: "没有稳定入口的项目",
            actor_id: "runtime-codex",
            idempotency_key: "create-without-stable-context",
          }),
        (error: unknown) =>
          error instanceof ActionError && error.code === "work.context.stable_identity_required",
      );
      assert.equal(catalog.listProjects().length, 2);
    } finally {
      catalog.close();
    }
  });
});

test("SRB-14 no way a tool brings a directory into a project makes it the person's, the person's own terminal included", async () => {
  await withTemporaryDirectory(async (directory) => {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: join(directory, "home", ".molis-work") });
    const folder = async (name: string) => { const path = join(directory, name); await mkdir(path); return { canonical_path: path, realpath_verified: false }; };
    const record = (path: string) => catalog.listWorkspaceDirectory().find((row) => row.canonical_path.endsWith(path));
    try {
      const project = await catalog.createProject({ display_name: "目录来源", actor_id: "user" });
      const projectId = project.project_id;
      const sessionBound = await folder("session-bound"), memberBound = await folder("member-bound"), created = await folder("created"), terminal = await folder("terminal");
      // context_bind, both places it writes a directory: with a Session, and as a workspace member.
      catalog.bindRuntimeContext({ context: { ...stableContext("codex", "bound-session"), workspace: sessionBound }, project_id: projectId,
        actor_id: "codex:bound-session" });
      catalog.bindRuntimeContext({ context: { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false, workspace: memberBound },
        project_id: projectId, actor_id: "codex:no-session" });
      // context_create_and_bind goes through the same code: the person agreeing in the conversation does not make the directory theirs.
      const createdProject = await catalog.createProjectAndBindRuntimeContext({ context: { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false, workspace: created },
        display_name: "工具新建", actor_id: LOCAL_PERSON_ACTOR_ID, idempotency_key: "tool-created" });
      // The terminal panel binds with the person's id and its cwd: only the mark tells this from a relation the person made.
      await catalog.commit(() => catalog.terminalPanels.insert({ install_id: "fixture", project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID, panel_id: "source-panel",
        key: "main", subject: null, runtime: "codex", launch_command: "codex", launch_args: [], title: "终端" }, terminal.canonical_path));
      for (const name of ["session-bound", "member-bound", "terminal"]) {
        assert.deepEqual(record(name)?.project_ids, [projectId], name);
        assert.deepEqual(record(name)?.person_project_ids, [], name);
      }
      assert.deepEqual(record("created")?.project_ids, [createdProject.connection!.project_id]);
      assert.deepEqual(record("created")?.person_project_ids, []);
      // The tool's relation counts once the person links it, and a terminal opened there afterwards does not take it back.
      catalog.addWorkspaceProject({ canonical_path: terminal.canonical_path, project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID });
      assert.deepEqual(record("terminal")?.person_project_ids, [projectId]);
      await catalog.commit(() => catalog.terminalPanels.insert({ install_id: "fixture", project_id: projectId, actor_id: LOCAL_PERSON_ACTOR_ID, panel_id: "source-panel-2",
        key: "second", subject: null, runtime: "codex", launch_command: "codex", launch_args: [], title: "终端" }, terminal.canonical_path));
      assert.deepEqual(record("terminal")?.person_project_ids, [projectId]);
    } finally {
      catalog.close();
    }
  });
});

test("unbinding removes only the current Runtime entry and preserves the managed project", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const context = stableContext("codex", "unbind-current-entry");
    try {
      const project = await catalog.createProject({ display_name: "保留数据的项目", actor_id: "user" });
      catalog.bindRuntimeContext({
        context,
        project_id: project.project_id,
        actor_id: "runtime-codex",
      });

      const unbound = catalog.unbindRuntimeContext({
        context,
        actor_id: "runtime-codex",
      });
      assert.equal(unbound.changed, true);
      assert.equal(unbound.unbound_project?.project_id, project.project_id);
      assert.equal(unbound.resolution.status, "unbound");
      assert.equal((await stat(project.database_path)).isFile(), true);
      assert.equal(catalog.getProject(project.project_id).display_name, "保留数据的项目");

      const rebound = catalog.bindRuntimeContext({
        context,
        project_id: project.project_id,
        actor_id: "runtime-codex",
      });
      assert.equal(rebound.connection?.project_id, project.project_id);
      assert.deepEqual(
        catalog.listRuntimeContextBindingEvents(context).map((event) => event.type),
        ["context.bound", "context.unbound", "context.bound"],
      );
    } finally {
      catalog.close();
    }
  });
});

test("project deletion needs separate confirmation and records an idempotent receipt", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const context = stableContext("codex", "delete-current-entry");
    try {
      const project = await catalog.createProject({ display_name: "可删除项目", actor_id: "user" });
      catalog.bindRuntimeContext({
        context,
        project_id: project.project_id,
        actor_id: "runtime-codex",
      });
      const deletionInput = {
        project_id: project.project_id,
        actor_id: "runtime-codex",
        delete_confirmed: true,
        idempotency_key: "delete-managed-project-once",
      };

      await assert.rejects(
        () => catalog.deleteProject({ ...deletionInput, delete_confirmed: false }),
        (error: unknown) =>
          error instanceof ActionError && error.code === "catalog.delete_confirmation_required",
      );

      const deleted = await catalog.deleteProject(deletionInput);
      assert.equal(deleted.replayed, false);
      assert.equal(deleted.deletion.project_id, project.project_id);
      // The Session binding and the project's own default output membership (every project has one, SSC-20).
      assert.equal(deleted.deletion.deleted_binding_count, 2);
      assert.equal(deleted.deletion.cleanup_state, "complete");
      assert.equal(catalog.resolveRuntimeContext(context).status, "unbound");
      assert.deepEqual(catalog.listProjects(), []);
      await assert.rejects(stat(join(home, "projects", project.project_id, "molis-work.db")), { code: "ENOENT" });
      assert.equal(catalog.listProjectDeletions()[0]?.deletion_id, deleted.deletion.deletion_id);

      const replay = await catalog.deleteProject(deletionInput);
      assert.equal(replay.replayed, true);
      assert.equal(replay.deletion.deletion_id, deleted.deletion.deletion_id);

      const other = await catalog.createProject({ display_name: "不应被同键删除", actor_id: "user" });
      await assert.rejects(
        () => catalog.deleteProject({ ...deletionInput, project_id: other.project_id }),
        (error: unknown) =>
          error instanceof ActionError && error.code === "catalog.deletion_idempotency_conflict",
      );
      assert.equal(catalog.getProject(other.project_id).project_id, other.project_id);
    } finally {
      catalog.close();
    }
  });
});

test("a plugin terminal record binds its work context to the project and aliases a later host session", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home", ".molis-work");
    const workspace = join(directory, "repo");
    await mkdir(workspace, { recursive: true });
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      const project = await catalog.createProject({ display_name: "桌面项目", actor_id: "user" });
      const owner = { install_id: "fixture-install", project_id: project.project_id, actor_id: "user" };
      const panel = await catalog.commit(() => catalog.terminalPanels.insert({ ...owner, panel_id: "plugin-catalog-terminal", key: "main", subject: "leaf-goal",
        runtime: "codex", launch_command: "codex", launch_args: [], title: "Codex" }, workspace));
      assert.equal(panel.subject, "leaf-goal");
      assert.equal(panel.project_id, project.project_id);
      assert.equal(catalog.terminalPanels.list(owner, "leaf-goal").length, 1);
      assert.equal(catalog.terminalPanels.list(owner, "other-goal").length, 0);
      assert.equal(catalog.resolveRuntimeContext(stableContext("codex", panel.panel_id)).status, "bound");
      assert.equal(catalog.resolveRuntimeContext(stableContext("codex", panel.panel_id)).project?.project_id, project.project_id);

      const aliased = await catalog.commit(() => catalog.terminalPanels.aliasSession({ panel_id: panel.panel_id, runtime_id: "codex", host_session_id: "codex-thread-99" }));
      assert.equal(aliased.host_session_id, "codex-thread-99");
      assert.equal(catalog.resolveRuntimeContext(stableContext("codex", "codex-thread-99")).project?.project_id, project.project_id);

      await catalog.commit(() => catalog.terminalPanels.remove(aliased));
      assert.equal(catalog.terminalPanels.list(owner, "leaf-goal").length, 0);
      assert.equal(catalog.resolveRuntimeContext(stableContext("codex", panel.panel_id)).status, "bound");
    } finally {
      catalog.close();
    }
  });
});

// RAC-2834/2835/2836: use public commits; inspect alias rows only after the owner closes.
test("RAC-2834 RAC-2836 S-103 invalid sessions leave no alias or binding, including an existing binding", async () => {
  await withTemporaryDirectory(async directory => {
    const home = join(directory, "home"), workspace = join(directory, "repo");
    await mkdir(workspace);
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const invalid = ["--dangerously-bypass-approvals-and-sandbox", "s-1 --yolo", "s".repeat(129)];
    const prebound = "existing invalid session";
    let projectA = "", projectB = "";
    const observed: { session: string; project: string | null }[] = [];
    try {
      projectA = (await catalog.createProject({ display_name: "A", actor_id: "owner-a" })).project_id;
      projectB = (await catalog.createProject({ display_name: "B", actor_id: "owner-b" })).project_id;
      const panel = await catalog.commit(() => catalog.terminalPanels.insert({ install_id: "fixture", project_id: projectB,
        actor_id: "owner-b", panel_id: "invalid-session-panel", key: "main", subject: null, runtime: "codex",
        launch_command: "codex", launch_args: [], title: "B" }, workspace));
      await catalog.commit(() => catalog.bindRuntimeContext({ context: stableContext("codex", prebound),
        project_id: projectA, actor_id: "owner-a" }));
      for (const session of [...invalid, prebound]) {
        const returned = await catalog.commit(() => catalog.terminalPanels.aliasSession({ panel_id: panel.panel_id,
          runtime_id: "codex", host_session_id: session }));
        assert.deepEqual(returned, panel);
        assert.deepEqual(catalog.terminalPanels.get(panel.panel_id), panel);
        observed.push({ session, project: catalog.resolveRuntimeContext(stableContext("codex", session)).project?.project_id ?? null });
      }
      const original = catalog.resolveRuntimeContext(stableContext("codex", panel.panel_id));
      assert.equal(original.project?.project_id, projectB);
      assert.equal(catalog.listRuntimeContextBindings().find(row => row.stable_work_context_id === panel.panel_id)?.bound_by, "owner-b");
      await assert.rejects(catalog.commit(() => catalog.terminalPanels.aliasSession({ panel_id: panel.panel_id, runtime_id: "codex", host_session_id: " " })), { code: "actions.input_invalid" });
      await assert.rejects(catalog.commit(() => catalog.terminalPanels.aliasSession({ panel_id: panel.panel_id, runtime_id: " ", host_session_id: "valid" })), { code: "actions.input_invalid" });
      await assert.rejects(catalog.commit(() => catalog.terminalPanels.aliasSession({ panel_id: "missing", runtime_id: "codex", host_session_id: "valid" })), { code: "actions.missing" });
    } finally { catalog.close(); }
    const db = openTestSqlite(join(home, "projects", "catalog.db"), { readonly: true });
    try {
      const aliases = [...invalid, prebound].map(session => ({ session,
        row: db.prepare("SELECT panel_id FROM plugin_terminal_panel_aliases WHERE runtime_id = ? AND stable_work_context_id = ?").get("codex", session) ?? null }));
      // One independent expected state reports both illegal alias writes and binding changes on the original input.
      assert.deepEqual({ aliases, observed }, {
        aliases: [...invalid, prebound].map(session => ({ session, row: null })),
        observed: [...invalid.map(session => ({ session, project: null })), { session: prebound, project: projectA }],
      });
      assert.deepEqual(db.prepare("SELECT panel_id FROM plugin_terminal_panel_aliases WHERE runtime_id = ? AND stable_work_context_id = ?").get("codex", "invalid-session-panel"), { panel_id: "invalid-session-panel" });
    } finally { db.close(); }
    const reopened = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      for (const session of invalid) {
        const resolution = reopened.resolveRuntimeContext(stableContext("codex", session));
        assert.equal(resolution.project, null);
        assert.equal(resolution.connection, null);
        assert.equal(reopened.listRuntimeContextBindings().some(row => row.runtime_id === "codex" && row.stable_work_context_id === session), false);
      }
      assert.equal(reopened.resolveRuntimeContext(stableContext("codex", prebound)).project?.project_id, projectA);
      assert.equal(reopened.listRuntimeContextBindings().find(row => row.runtime_id === "codex" && row.stable_work_context_id === prebound)?.bound_by, "owner-a");
      assert.equal(reopened.terminalPanels.get("invalid-session-panel")?.host_session_id, null);
    } finally { reopened.close(); }
  });
});

test("RAC-2835 S-103 a legal same session rebinds B after A and preserves the panel timestamp", async () => {
  await withTemporaryDirectory(async directory => {
    const home = join(directory, "home"), workspace = join(directory, "repo"), session = "legal-session-390";
    await mkdir(workspace);
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    let projectB = "", savedAt = "";
    try {
      const a = await catalog.createProject({ display_name: "A", actor_id: "owner-a" });
      const b = await catalog.createProject({ display_name: "B", actor_id: "owner-b" });
      projectB = b.project_id;
      for (const [suffix, project, actor] of [["a", a.project_id, "owner-a"], ["b", b.project_id, "owner-b"]]) {
        await catalog.commit(() => catalog.terminalPanels.insert({ install_id: "fixture", project_id: project,
          actor_id: actor, panel_id: "legal-panel-" + suffix, key: "main", subject: null, runtime: "codex",
          launch_command: "codex", launch_args: [], title: suffix }, workspace));
      }
      const report = (panel: string, value: string) => catalog.commit(() => catalog.terminalPanels.aliasSession({ panel_id: panel, runtime_id: "codex", host_session_id: value }));
      const saved = await report("legal-panel-b", session);
      savedAt = saved.updated_at;
      assert.equal(saved.host_session_id, session);
      assert.equal(catalog.resolveRuntimeContext(stableContext("codex", session)).project?.project_id, b.project_id);
      await report("legal-panel-a", session);
      assert.equal(catalog.resolveRuntimeContext(stableContext("codex", session)).project?.project_id, a.project_id);
      assert.equal(catalog.listRuntimeContextBindings().find(row => row.runtime_id === "codex" && row.stable_work_context_id === session)?.bound_by, "owner-a");
      const rebound = await report("legal-panel-b", "  " + session + "\t");
      assert.deepEqual(rebound, saved);
      assert.equal(catalog.resolveRuntimeContext(stableContext("codex", session)).project?.project_id, b.project_id);
      assert.equal(catalog.listRuntimeContextBindings().find(row => row.runtime_id === "codex" && row.stable_work_context_id === session)?.bound_by, "owner-b");
    } finally { catalog.close(); }
    const db = openTestSqlite(join(home, "projects", "catalog.db"), { readonly: true });
    try {
      assert.deepEqual(db.prepare("SELECT panel_id FROM plugin_terminal_panel_aliases WHERE runtime_id = ? AND stable_work_context_id = ?").get("codex", session), { panel_id: "legal-panel-b" });
    } finally { db.close(); }
    const reopened = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      assert.equal(reopened.resolveRuntimeContext(stableContext("codex", session)).project?.project_id, projectB);
      assert.equal(reopened.listRuntimeContextBindings().find(row => row.runtime_id === "codex" && row.stable_work_context_id === session)?.bound_by, "owner-b");
      assert.equal(reopened.terminalPanels.get("legal-panel-b")?.host_session_id, session);
      assert.equal(reopened.terminalPanels.get("legal-panel-b")?.updated_at, savedAt);
      for (const suffix of ["a", "b"]) assert.equal(reopened.resolveRuntimeContext(stableContext("codex", "legal-panel-" + suffix)).status, "bound");
    } finally { reopened.close(); }
  });
});

test("project catalog rejects retired GoalBoard owner metadata", async () => {
  await withTemporaryDirectory(async (directory) => {
    const home = join(directory, "home");
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    catalog.close();
    const db = openTestSqlite(join(home, "projects", "catalog.db"));
    try {
      db.prepare("UPDATE catalog_meta SET value = ? WHERE key = 'owner'").run("goalboard-project-catalog-v1");
    } finally {
      db.close();
    }
    await assert.rejects(
      () => openMolisWorkProjectCatalog({ homeDirectory: home }),
      (error: unknown) => error instanceof Error && error.message.includes("不会复用未知项目目录数据库"),
    );
  });
});

test("Projects directory change, plugin membership, and rename succeed without or with stale expected_revision", async () => {
  await withTemporaryDirectory(async root => {
    const projectsHome = join(root, "projects-home");
    const extraDir = join(root, "extra-dir");
    await mkdir(extraDir, { recursive: true });
    await withMolisWorkProjectCatalog({ homeDirectory: projectsHome }, async catalog => {
      const project = await catalog.createProject({ display_name: "Alpha", actor_id: LOCAL_PERSON_ACTOR_ID });
      const dirs1 = catalog.changeDirectories({
        project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
        change: { kind: "add", workspace_path: extraDir },
      });
      assert.ok(dirs1.directories.some(d => d.canonical_path.endsWith("extra-dir")));
      const dirs2 = catalog.changeDirectories({
        project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
        expected_revision: "stale-revision",
        change: { kind: "set_instructions", off: true },
      });
      assert.equal(dirs2.instructions.off, true);
      const mem1 = catalog.setProjectPlugin(project.project_id, LOCAL_PERSON_ACTOR_ID, { plugin_id: builtinPluginUuid("todo"), enabled: true });
      assert.ok(mem1.plugins.includes(builtinPluginUuid("todo")));
      const mem2 = catalog.setPartitionPlugins(project.project_id, LOCAL_PERSON_ACTOR_ID, {
        expected_revision: "stale-revision",
        changes: [{ plugin_id: builtinPluginUuid("pages"), enabled: true }],
      });
      assert.ok(mem2.plugins.includes(builtinPluginUuid("pages")));
      const renamed1 = catalog.renameProject(project.project_id, "Beta", LOCAL_PERSON_ACTOR_ID);
      assert.equal(renamed1.display_name, "Beta");
      const renamed2 = catalog.renameProject(project.project_id, "Gamma", LOCAL_PERSON_ACTOR_ID, "Alpha");
      assert.equal(renamed2.display_name, "Gamma");
    });
  });
});
