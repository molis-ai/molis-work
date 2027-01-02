import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { HOME_DATABASE_TABLES, ProjectDeletedHooks, WORK_RECORDS_PRIORITY, closeHomeEvaluation, createHostObservation, createMolisWorkLocalHost, evaluationForHome, homeProjectOwners, projectDeletedHooksFor, type ProjectDeletedOwner } from "@molis-ai/molis-work-app-local-host/testing";
import { projectDeletedRegistrar } from "../apps/local-host/dist/project-deleted-hooks.js";
import { AGENT_DEFINITIONS_HOME_TABLES } from "../apps/local-host/dist/home-plugin-store.js";
import { skillCases } from "../apps/local-host/dist/agent-definitions/skill-settings.js";
import { EVALUATION_HOME_TABLES } from "@molis-ai/molis-work-service-evaluation";
import { openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { OBSERVATION_HOME_TABLES, ObservationLayer, observationKeys } from "@molis-ai/molis-work-service-observation";
import { releaseHeldHomeSqlite, withHomeDatabase, withHomeTransaction, type HomeTables } from "@molis-ai/molis-work-storage";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

const ownerFailure = { code: "test.cleanup_pending", text_key: "workbench.project-settings.unavailable", text_args: { name: "草稿" } };

type Catalog = Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>;

/** A Home with a catalog and two projects: `gone` is deleted by the tests, `kept` must come through untouched. */
async function withHome<T>(run: (env: { home: string; catalog: Catalog; gone: string; kept: string }) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-hooks-"));
  const home = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    const gone = (await catalog.createProject({ display_name: "要删除的项目", actor_id: "test-user" })).project_id;
    const kept = (await catalog.createProject({ display_name: "留下的项目", actor_id: "test-user" })).project_id;
    return await run({ home, catalog, gone, kept });
  } finally {
    catalog.close();
    await rm(directory, { recursive: true, force: true });
  }
}
const deletion = (id: string) => ({ project_id: id, actor_id: "test-user", delete_confirmed: true, idempotency_key: `delete-${id}` });
/** An owner that records what it was asked to clear, and fails while `broken` says so. */
function recorder(id: string, label: string | null = null) {
  const calls: string[] = [];
  const state = { broken: false };
  const owner: ProjectDeletedOwner = { id, label, clear(projectId) { calls.push(projectId); if (state.broken) throw new ActionError(ownerFailure.code, "Test owner cleanup failed", { text_key: ownerFailure.text_key, text_args: ownerFailure.text_args }); } };
  return { owner, calls, state };
}

test("every owner registered for the Home gets a step in the receipt and clears the project after the catalog committed", async () => {
  await withHome(async ({ home, catalog, gone, kept }) => {
    const first = recorder("test-first", "第一个所有者"), second = recorder("test-second");
    let listedWhenCleared: string[] | null = null;
    second.owner.clear = () => { listedWhenCleared = catalog.listProjects().map(project => project.project_id); };
    const disposers = [projectDeletedHooksFor(home).register(first.owner), projectDeletedHooksFor(home).register(second.owner)];
    try {
      const result = await catalog.deleteProject(deletion(gone));
      assert.equal(result.deletion.cleanup_state, "complete");
      assert.deepEqual(first.calls, [gone]);
      assert.deepEqual(listedWhenCleared, [kept], "an owner runs once the catalog no longer has the project");
      assert.deepEqual(result.deletion.owner_steps.filter(step => step.owner_id.startsWith("test-")).map(step => [step.owner_id, step.state]), [["test-first", "complete"], ["test-second", "complete"]]);
      assert.deepEqual(catalog.listProjectDeletions()[0]?.owner_steps, result.deletion.owner_steps, "the receipt keeps the steps");
    } finally { for (const dispose of disposers) dispose(); }
  });
});

// 62-4B-2b: a service can only add its own owner (`projectDeletedRegistrar`); whoever reads or clears gets the Home's own owners with it,
// in the same order and places whoever came first.
test("a service that registers before anything is read takes nothing out: the Home's own owners run in their order, its own last", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-registrar-"));
  const early = join(directory, "early"), late = join(directory, "late");
  const live = recorder("assistant", "运行中的助理"), added = recorder("test-service");
  const ids = (home: string) => projectDeletedHooksFor(home).owners().map(owner => owner.id);
  try {
    const disposeEarly = [projectDeletedRegistrar(early).register(added.owner), projectDeletedRegistrar(early).register(live.owner)];
    const own = ids(late), disposeLate = [projectDeletedRegistrar(late).register(added.owner), projectDeletedRegistrar(late).register(live.owner)];
    assert.ok(own.includes("assistant") && own.includes("memory"), "the Home's own owners are there without any service");
    assert.deepEqual(ids(early), ids(late), "registering first or last makes no difference");
    assert.deepEqual(ids(early).filter(id => id !== "test-service"), own);
    assert.equal(await projectDeletedHooksFor(early).clear("assistant", "gone"), true);
    assert.deepEqual(live.calls, ["gone"], "the running service clears in place of the Home's own owner of that id");
    for (const dispose of [...disposeEarly, ...disposeLate]) dispose();
    assert.deepEqual([ids(early), ids(late)], [own, own], "and gives the place back when it closes");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("owners that cannot be read yet leave the registry as it was, and are asked for again", () => {
  const hooks = new ProjectDeletedHooks(), service = recorder("service"), declared = recorder("declared"), fixed = recorder("fixed");
  hooks.register(service.owner);
  assert.throws(() => hooks.addBase(() => { throw new Error("Home busy"); }, [fixed.owner]), /Home busy/u);
  assert.deepEqual([hooks.based, hooks.owners().map(owner => owner.id)], [false, ["service"]]);
  hooks.addBase(() => [declared.owner], [fixed.owner]);
  hooks.addBase(() => [], []);
  assert.deepEqual([hooks.based, hooks.owners().map(owner => owner.id)], [true, ["declared", "fixed", "service"]], "put in once");
});

test("a failed owner step stays pending in the receipt and a replay of the same deletion finishes it", async () => {
  await withHome(async ({ home, catalog, gone }) => {
    const flaky = recorder("test-flaky"), steady = recorder("test-steady");
    flaky.state.broken = true;
    const disposers = [projectDeletedHooksFor(home).register(flaky.owner), projectDeletedHooksFor(home).register(steady.owner)];
    try {
      const first = await catalog.deleteProject(deletion(gone));
      assert.equal(first.deletion.cleanup_state, "pending");
      assert.deepEqual(JSON.parse(first.deletion.cleanup_error!), [{ owner_id: "test-flaky", ...ownerFailure }]);
      assert.deepEqual(first.deletion.owner_steps.filter(step => step.state === "pending").map(step => [step.owner_id, JSON.parse(step.error!)]), [["test-flaky", ownerFailure]]);
      assert.equal(first.deletion.owner_steps.find(step => step.owner_id === "test-steady")?.state, "complete", "one owner failing does not stop the others");
      assert.equal(catalog.listProjects().some(project => project.project_id === gone), false, "the project is already gone from the catalog");

      flaky.state.broken = false;
      const replay = await catalog.deleteProject(deletion(gone));
      assert.equal(replay.replayed, true);
      assert.equal(replay.deletion.cleanup_state, "complete");
      assert.equal(replay.deletion.cleanup_error, null);
      assert.ok(replay.deletion.owner_steps.every(step => step.state === "complete"));
      assert.deepEqual(flaky.calls, [gone, gone]);
      assert.deepEqual(steady.calls, [gone], "only the step that failed ran again");
    } finally { for (const dispose of disposers) dispose(); }
  });
});

test("an owner that is not registered where a receipt is finished keeps its step pending, with its last error, until a process that has it runs it", async () => {
  await withHome(async ({ home, catalog, gone }) => {
    const away = recorder("test-away");
    away.state.broken = true;
    const dispose = projectDeletedHooksFor(home).register(away.owner);
    const first = await catalog.deleteProject(deletion(gone));
    assert.equal(first.deletion.cleanup_state, "pending");
    dispose();

    // Another process finishes the receipt without that owner: it neither skips the step nor erases why it is pending.
    const elsewhere = await catalog.deleteProject(deletion(gone));
    assert.equal(elsewhere.deletion.cleanup_state, "pending", "the receipt is not complete while an owner's step is");
    assert.deepEqual(JSON.parse(elsewhere.deletion.cleanup_error!), [{ owner_id: "test-away", code: "actions.service_unavailable", text_key: "workbench.project-settings.removed-project-data-pending" }]);
    assert.deepEqual(elsewhere.deletion.owner_steps.filter(step => step.state !== "complete").map(step => [step.owner_id, step.state, JSON.parse(step.error!)]), [["test-away", "pending", ownerFailure]]);

    // A process that has the owner runs it, and only then the receipt is complete.
    away.state.broken = false;
    const disposeAgain = projectDeletedHooksFor(home).register(away.owner);
    try {
      const finished = await catalog.deleteProject(deletion(gone));
      assert.equal(finished.deletion.cleanup_state, "complete");
      assert.equal(finished.deletion.cleanup_error, null);
      assert.deepEqual(finished.deletion.owner_steps.filter(step => step.owner_id === "test-away").map(step => [step.state, step.error]), [["complete", null]]);
      assert.deepEqual(away.calls, [gone, gone]);
    } finally { disposeAgain(); }
  });
});

test("a Host finishes the pending deletions of every project from the catalog once the owners that were missing are there", async () => {
  await withHome(async ({ home, catalog, gone, kept }) => {
    const away = recorder("test-sweep");
    away.state.broken = true;
    const dispose = projectDeletedHooksFor(home).register(away.owner);
    await catalog.deleteProject(deletion(gone));
    await catalog.deleteProject(deletion(kept));
    dispose();
    assert.equal(await catalog.projectDeletion.finishAll(), 2, "neither receipt can finish where the owner is missing");
    assert.ok(catalog.listProjectDeletions().every(item => item.cleanup_state === "pending"));

    away.state.broken = false;
    const disposeAgain = projectDeletedHooksFor(home).register(away.owner);
    try {
      assert.equal(await catalog.projectDeletion.finishAll(), 0);
      assert.ok(catalog.listProjectDeletions().every(item => item.cleanup_state === "complete" && item.cleanup_error === null));
      assert.deepEqual(away.calls.slice(-2).sort(), [gone, kept].sort());
    } finally { disposeAgain(); }
  });
});

test("callers that finish the same receipt at the same time share one run: an owner step never runs twice at once", async () => {
  await withHome(async ({ home, catalog, gone }) => {
    const slow = recorder("test-slow");
    slow.state.broken = true;
    const dispose = projectDeletedHooksFor(home).register(slow.owner);
    try {
      assert.equal((await catalog.deleteProject(deletion(gone))).deletion.cleanup_state, "pending");
      slow.state.broken = false;
      const clear = slow.owner.clear;
      let running = 0, overlapped = false;
      slow.owner.clear = async projectId => {
        running += 1; overlapped ||= running > 1;
        try { await new Promise(resolve => setTimeout(resolve, 150)); await clear.call(slow.owner, projectId); } finally { running -= 1; }
      };

      // The Web server's sweep and a person's retry arrive together.
      const [stillPending, replay] = await Promise.all([catalog.projectDeletion.finishAll(), catalog.deleteProject(deletion(gone))]);

      assert.equal(overlapped, false, "the owner was never asked twice at once");
      assert.deepEqual(slow.calls, [gone, gone], "the first failed run, then one shared retry");
      assert.equal(stillPending, 0);
      assert.equal(replay.deletion.cleanup_state, "complete");
    } finally { dispose(); }
  });
});

test("an owner registered again takes the place of the earlier one, and disposing it brings the earlier one back", async () => {
  await withHome(async ({ home, catalog, gone }) => {
    const files = recorder("test-twin"), live = recorder("test-twin");
    const hooks = projectDeletedHooksFor(home);
    const disposeFiles = hooks.register(files.owner), disposeLive = hooks.register(live.owner);
    await catalog.deleteProject(deletion(gone));
    assert.deepEqual([files.calls, live.calls], [[], [gone]]);
    disposeLive();
    const other = (await catalog.createProject({ display_name: "另一个", actor_id: "test-user" })).project_id;
    await catalog.deleteProject(deletion(other));
    assert.deepEqual([files.calls, live.calls], [[other], [gone]]);
    disposeFiles();
    assert.equal(hooks.owners().some(owner => owner.id === "test-twin"), false);
  });
});

const TOKEN = "project-deletion-hooks-test-0123456789";

async function webFixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-web-"));
  const homeDirectory = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "可删除的项目", actor_id: "test-user" });
  catalog.close();
  const localHost = createMolisWorkLocalHost({ homeDirectory });
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: TOKEN, localHost });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await localHost.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { homeDirectory, project, origin };
}

test("the delete dialog lists what goes with the project, and the web deletion returns the owners' steps", async t => {
  const { homeDirectory, project, origin } = await webFixture(t);
  const owner = recorder("test-web", "测试用的插件数据");
  const dispose = projectDeletedHooksFor(homeDirectory).register(owner.owner);
  t.after(dispose);
  const scopePath = `/api/settings/projects/${project.project_id}/delete-scope`;

  const dialog = await (await fetch(`${origin}/projects/${project.project_id}/settings/general?embed=1`)).text();
  assert.match(dialog, /data-project-delete-scope/, "the dialog has a place for the list");
  const scope = await (await fetch(origin + scopePath)).json() as { owners: Array<{ owner_id: string; label: string }> };
  assert.ok(scope.owners.some(item => item.owner_id === "test-web" && item.label === "测试用的插件数据"));

  const deleted = await fetch(`${origin}/api/settings/projects/${project.project_id}/delete`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": "project-delete-hooks-1" },
    body: JSON.stringify({ delete_confirmed: true, idempotency_key: "delete-project-with-owners" }),
  });
  assert.equal(deleted.status, 200);
  const result = await deleted.json() as { deletion: { cleanup_state: string; owner_steps: Array<{ owner_id: string; state: string; updated_at: string }> } };
  assert.equal(result.deletion.cleanup_state, "complete");
  assert.deepEqual(result.deletion.owner_steps.filter(step => step.owner_id === "test-web"), [{ owner_id: "test-web", state: "complete", error: null, updated_at: result.deletion.owner_steps.find(step => step.owner_id === "test-web")!.updated_at }]);
  assert.deepEqual(owner.calls, [project.project_id]);
  assert.equal(existsSync(project.database_path), false);
});

test("an English request gets the dialog's sentence and every plugin's data label in English, from the owners' own tables", async t => {
  const { project, origin } = await webFixture(t);
  const scopePath = `/api/settings/projects/${project.project_id}/delete-scope`;
  const english = { headers: { cookie: "molis_work_locale=en" } };
  type Scope = { owners: Array<{ owner_id: string; label: string }> };
  const zh = await (await fetch(origin + scopePath)).json() as Scope;
  const en = await (await fetch(origin + scopePath, english)).json() as Scope;

  // The labels are the owners' Chinese words: the person's language is picked at this route, with the served catalog.
  assert.ok(zh.owners.length >= 9, "the plugins of this Home name the data they keep");
  assert.deepEqual(en.owners.map(owner => owner.owner_id), zh.owners.map(owner => owner.owner_id));
  for (const [index, owner] of zh.owners.entries()) {
    assert.ok(en.owners[index]!.label, `${owner.owner_id} names its data`);
    assert.notEqual(en.owners[index]!.label, owner.label, `${owner.owner_id} is shown in English`);
  }
  // Each of the owners' own tables reaches the dialog (not a copy kept by the Host). A plugin owner is named by its plugin_uuid.
  const labels = new Map(en.owners.map(owner => [owner.owner_id, owner.label]));
  const words = pageText("en", "pages", "form", "dataset", "ppt", "workflows", "todo", "images");
  assert.equal(labels.get(builtinPluginUuid("pages")), words("pages.project-deletion.data"));
  assert.equal(labels.get(builtinPluginUuid("form")), words("form.project-deletion.data"));
  assert.equal(labels.get(builtinPluginUuid("dataset")), words("dataset.project-deletion.data"));
  assert.equal(labels.get(builtinPluginUuid("ppt")), words("ppt.project-deletion.data"));
  assert.equal(labels.get(builtinPluginUuid("workflows")), words("workflows.project-deletion.data"));
  assert.equal(labels.get(builtinPluginUuid("todo")), words("todo.project-deletion.data"));
  assert.equal(labels.get("functions"), words("workbench.project-deletion.judgment-rules"));
  assert.equal(labels.get(builtinPluginUuid("images")), words("images.project-deletion.data"));

  const dialog = (response: string) => {
    const start = response.indexOf("data-project-delete-scope");
    assert.ok(start >= 0);
    return response.slice(start, response.indexOf("</p>", start));
  };
  const chinese = dialog(await (await fetch(`${origin}/projects/${project.project_id}/settings/general?embed=1`)).text());
  const englishDialog = dialog(await (await fetch(`${origin}/projects/${project.project_id}/settings/general?embed=1`, english)).text());
  const description = pageText("zh")("workbench.project-settings-folds.data-that-plugins-keep-project-deleted");
  assert.ok(chinese.includes(description));
  assert.ok(englishDialog.includes(words("workbench.project-settings-folds.data-that-plugins-keep-project-deleted")));
  assert.ok(!englishDialog.includes(description));
  const pages = englishDialog.indexOf(words("pages.project-deletion.data"));
  assert.ok(pages >= 0 && englishDialog.indexOf(words("form.project-deletion.data")) > pages);
});

/** Rows per project in each table of the `observation` block that has a project column. */
function observationCounts(home: string): Record<string, Record<string, number>> {
  const tables = ["records", "coverage", "evaluation_holds", "evaluation_samples", "evaluation_runs"];
  return withHomeDatabase(home, OBSERVATION_HOME_TABLES, ({ reader }) => Object.fromEntries(tables.map(table => [table, Object.fromEntries(
    (reader.prepare(`SELECT project_id, count(*) AS n FROM ${table} WHERE project_id IS NOT NULL GROUP BY project_id`).all() as { project_id: string; n: number }[])
      .map(row => [row.project_id, row.n]))])));
}

test("SLIM-05 MLC-16 without a running Host, deleting a project clears its work records and evaluation in observation.db and keeps the other project's", async t => {
  await withHome(async ({ home, catalog, gone, kept }) => {
    t.after(() => releaseHeldHomeSqlite(home));
    const secrets = new Map<string, string>();
    const layer = new ObservationLayer({ home, keys: has => observationKeys({ get: key => secrets.get(key) ?? null,
      createIfAbsent: (key, value) => { if (secrets.has(key)) return false; secrets.set(key, value); return true; } }, has),
    env: { platformVersion: "0.test", now: () => new Date(), projectClass: () => "user" } });
    for (const project of [gone, kept]) {
      layer.observed({ actor_id: "local-person", project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], call_id: `call-${project}` },
        { capability_id: "notes.create", provider_id: "notes-install", operation: "command" },
        { invocation_id: `inv-${project}`, started_at: Date.now() - 5, ended_at: Date.now(), handler_started: true, input: { title: project }, result: { ok: true }, outcome: { ok: true }, aborted: false });
    }
    layer.close();
    withHomeTransaction(home, EVALUATION_HOME_TABLES, db => {
      for (const project of [gone, kept]) {
        db.prepare(`INSERT INTO evaluation_holds (hold_id, owner, sample_id, project_id, created_at, updated_at) VALUES (?, 'local-person', ?, ?, '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z')`)
          .run(`hold-${project}`, `sample-${project}`, project);
        db.prepare(`INSERT INTO evaluation_samples (sample_id, version, purpose, work_mode, project_id, frozen_digest, spec_json, created_at)
          VALUES (?, 1, 'regression', 'assistant', ?, 'd', '{}', '2026-12-02T00:00:00Z')`).run(`sample-${project}`, project);
        db.prepare(`INSERT INTO evaluation_runs (run_id, sample_id, sample_version, sample_purpose, work_mode, project_id, execution_kind, automated_verdict,
          effective_verdict, verdict_source, evaluated_at, duration_ms, run_json) VALUES (?, ?, 1, 'regression', 'assistant', ?, 'replay', 'pass', 'pass', 'automated', '2026-12-02T00:00:00Z', 1, '{}')`)
          .run(`run-${project}`, `sample-${project}`, project);
      }
    });
    const before = observationCounts(home);
    for (const [table, rows] of Object.entries(before)) for (const project of [gone, kept]) assert.ok((rows[project] ?? 0) > 0, `${table}: ${project} has rows before the deletion`);
    await catalog.deleteProject(deletion(gone));
    const after = observationCounts(home);
    for (const table of Object.keys(before)) {
      assert.equal(after[table]![gone], undefined, `${table}: nothing of the deleted project`);
      assert.equal(after[table]![kept], before[table]![kept], `${table}: the other project is kept`);
    }
  });
});

test("SLIM-05 the observation block's steps run after every other step, also when another owner registers later and when a running Host takes them over", async t => {
  await withHome(async ({ home }) => {
    t.after(() => releaseHeldHomeSqlite(home));
    const blockSteps = HOME_DATABASE_TABLES.filter(tables => tables.block === "observation").map(tables => tables.forgetProject!.id);
    assert.deepEqual(blockSteps, ["observation-holds", "observation", "evaluation"]);
    const tail = () => projectDeletedHooksFor(home).owners().slice(-blockSteps.length);
    const late = projectDeletedHooksFor(home).register(recorder("test-registered-later").owner);
    try {
      assert.deepEqual(tail().map(owner => [owner.id, owner.priority]), blockSteps.map(id => [id, WORK_RECORDS_PRIORITY]));
      const observation = createHostObservation(home);
      evaluationForHome(home, { clientFor: () => { throw new Error("no client in this test"); } });
      try {
        const owners = projectDeletedHooksFor(home).owners();
        assert.deepEqual(owners.slice(-blockSteps.length).map(owner => [owner.id, owner.priority]), blockSteps.map(id => [id, WORK_RECORDS_PRIORITY]),
          "the running services' steps keep the last place");
        assert.ok(owners.slice(0, -blockSteps.length).every(owner => (owner.priority ?? 0) < WORK_RECORDS_PRIORITY));
      } finally { observation.close(); await closeHomeEvaluation(home); }
    } finally { late(); }
  });
});

test("deleting a project clears the names given there by the person's habits and keeps the other project's", async t => {
  await withHome(async ({ home, catalog, gone, kept }) => {
    t.after(() => releaseHeldHomeSqlite(home));
    const ledger = openMemoryLedger({ homeDirectory: home }), at = new Date().toISOString();
    try {
      for (const project_id of [gone, kept]) ledger.noteName("test-user", { name: `名字-${project_id}`, at, by: null, project_id, kind: "sheet", id: "1" }, ["habit"]);
      const named = () => [gone, kept].map(project => ledger.namesBy("test-user", "habit", "", project).length);
      assert.deepEqual(named(), [1, 1]);
      const { deletion: receipt } = await catalog.deleteProject(deletion(gone));
      assert.equal(receipt.owner_steps.find(step => step.owner_id === "memory")?.state, "complete");
      assert.deepEqual(named(), [0, 1]);
    } finally { ledger.close(); }
  });
});

test("SLIM-05 P1-18 deleting a project cleans all 5 skill tables for that project while preserving home and other projects", async t => {
  await withHome(async ({ home, catalog, gone, kept }) => {
    t.after(() => releaseHeldHomeSqlite(home));
    const at = "2026-12-29T00:00:00.000Z";
    const scopes = ["home", gone, kept] as const;
    withHomeTransaction(home, AGENT_DEFINITIONS_HOME_TABLES, db => {
      for (const scope of scopes) {
        db.prepare("INSERT INTO skill_scene_bindings(scope_ref, scene, skills) VALUES (?, 'assistant', '[]')").run(scope);
        db.prepare("INSERT INTO skill_settings(scope_ref, install_id, skill_id, state, enabled_at, enabled_by, updated_at, actor_id) VALUES (?, 'inst-1', 'sk-1', 'auto', ?, 'test-user', ?, 'test-user')")
          .run(scope, at, at);
        db.prepare("INSERT INTO skill_uses(install_id, skill_id, name, ref, scope_ref, caller, run_ref, at) VALUES ('inst-1', 'sk-1', 'Skill', '{}', ?, 'assistant', 'run-1', ?)")
          .run(scope, at);
        db.prepare("INSERT INTO skill_lineage(scope_ref, skill_id, source, replacements, updated_at) VALUES (?, 'sk-1', '{}', '[]', ?)").run(scope, at);
        db.prepare("INSERT INTO skill_cases(case_id, owner_ref, title, task, material, expected, created_at) VALUES (?, ?, 'Case', 'Task', NULL, 'Expected', ?)")
          .run(`case-${scope}`, skillCases(scope, "sk-1"), at);
      }
    });

    const { deletion: receipt } = await catalog.deleteProject(deletion(gone));
    assert.equal(receipt.owner_steps.find(step => step.owner_id === "skill-settings")?.state, "complete");

    const counts = withHomeDatabase(home, AGENT_DEFINITIONS_HOME_TABLES, ({ reader }) => ({
      scene: Object.fromEntries(scopes.map(s => [s, Number((reader.prepare("SELECT count(*) AS n FROM skill_scene_bindings WHERE scope_ref = ?").get(s) as { n: number }).n)])),
      settings: Object.fromEntries(scopes.map(s => [s, Number((reader.prepare("SELECT count(*) AS n FROM skill_settings WHERE scope_ref = ?").get(s) as { n: number }).n)])),
      uses: Object.fromEntries(scopes.map(s => [s, Number((reader.prepare("SELECT count(*) AS n FROM skill_uses WHERE scope_ref = ?").get(s) as { n: number }).n)])),
      lineage: Object.fromEntries(scopes.map(s => [s, Number((reader.prepare("SELECT count(*) AS n FROM skill_lineage WHERE scope_ref = ?").get(s) as { n: number }).n)])),
      cases: Object.fromEntries(scopes.map(s => [s, Number((reader.prepare("SELECT count(*) AS n FROM skill_cases WHERE owner_ref = ?").get(skillCases(s, "sk-1")) as { n: number }).n)])),
    }));
    for (const [name, byScope] of Object.entries(counts)) {
      assert.equal(byScope[gone], 0, `${name}: deleted project rows must be removed`);
      assert.equal(byScope[kept], 1, `${name}: surviving project rows must remain`);
      assert.equal(byScope.home, 1, `${name}: home rows must never be deleted`);
    }
  });
});

test("SLIM-05 every table registered in a Home block with a project column has its owner forget a deleted project, under a step id no other step uses", async () => {
  await withHome(async ({ home }) => {
    const projectColumn = (tables: HomeTables) => {
      const db = new DatabaseSync(":memory:");
      try {
        db.exec(tables.schema);
        const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name);
        return names.filter(name => (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).some(column => column.name === "project_id" || column.name === "scope_ref" || column.name === "owner_ref"));
      } finally { db.close(); }
    };
    for (const tables of HOME_DATABASE_TABLES) {
      const withProject = projectColumn(tables);
      if (withProject.length) assert.ok(tables.forgetProject, `${tables.owner}: ${withProject.join(", ")} keep a project, so the owner declares forgetProject`);
    }
    const ids = homeProjectOwners(home).map(owner => owner.id);
    assert.deepEqual(ids.filter((id, at) => ids.indexOf(id) !== at), [], "every deletion step has its own id, block steps included");
  });
});
