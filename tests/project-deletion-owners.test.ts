import { NO_JUDGE } from "./fixtures/judgment-provider.js";
import { installTestRelease } from "./fixtures/plugin-installations.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { createMolisWorkLocalHost, ownerLabel, pluginPagesFor, projectDeletedHooksFor } from "@molis-ai/molis-work-app-local-host/testing";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { IMAGES_DATABASE, IMAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-images";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { applySqliteBaseline, homeSqlitePath, openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { openFormStore, openPagesStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { DatabaseSync } from "node:sqlite";
import { openDatasetStore } from "./fixtures/plugin-home-stores.js";
import { openPptStore } from "./fixtures/plugin-home-stores.js";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { openImagesDatabase, openRiskDatabase, openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { FUNCTIONS_HOME_TABLES, createFunctionsService } from "@molis-ai/molis-work-module-judgment-rules";

/** A Home with a catalog and two projects: `gone` is deleted by the tests, `kept` must come through untouched. */
async function withHome<T>(run: (env: { home: string; catalog: Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>; gone: string; kept: string }) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-"));
  const home = join(directory, "home");
  installTestRelease(home);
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

const count = (home: string, store: string, sql: string, ...values: string[]): number => {
  const db = openHomeSqliteDatabase(home, store);
  try { return Number((db.prepare(sql).get(...values) as { n: number }).n); } finally { db.close(); }
};
/** The same count in a project's own library of a plugin that keeps one in each partition (U2): none when the library is gone. */
const countIn = (home: string, projectId: string, packageName: string, sql: string): number => {
  const file = partitionLibraryFile(home, projectId, builtinPluginUuid(packageName));
  if (!existsSync(file)) return 0;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return Number((db.prepare(sql).get() as { n: number }).n); } finally { db.close(); }
};
const deletion = (id: string) => ({ project_id: id, actor_id: "test-user", delete_confirmed: true, idempotency_key: `delete-${id}` });

/** What the Home libraries keep for one project, written the way the plugins' own actions write it. */
function seed(home: string, projectId: string): void {
  const pages = openPagesStore(home, projectId);
  pages.create({ title: `文稿 ${projectId}`, folder_id: pages.createFolder({ title: "文件夹" }).id });
  pages.importDocuments({ request_id: "import-1", request_hash: "hash", documents: [{ title: "导入的文稿", body: { type: "doc", content: [] } as never }] } as never);
  pages.close();

  const forms = openFormStore(home, projectId);
  const form = forms.create({ title: "问卷" });
  const question = forms.update(form.id, { questions: [{ type: "text", title: "你的手机号？" } as never], read_version: form.version }).questions[0]!;
  forms.publish(form.id);
  forms.submit(form.id, { [question.id]: `13800000${projectId.length}` }, { source: "fill" });
  forms.close();

  const datasets = openDatasetStore(home, projectId); datasets.create({ title: "数据表" }); datasets.close();
  const ppt = openPptStore(home, projectId); ppt.create({ title: "演示稿" }); ppt.close();
  const workflows = openWorkflowsStore(home, projectId); workflows.create({ title: "流程", steps: [] }); workflows.close();

  // Todo keeps a library in each partition (batch 108): the project's todos are in the project's, the person's own in the personal space's.
  const todo = openTodoStore(home, undefined, projectId);
  todo.create({ title: `项目待办 ${projectId}`, remind_at: new Date(Date.now() - 60_000).toISOString() }, { actor: "user", actorId: "local-person" });
  todo.close();
  const personal = openTodoStore(home);
  personal.create({ title: "个人待办" }, { actor: "user", actorId: "local-person" });
  personal.close();

  const lingguang = openLingguangStore(home, projectId);
  const spark = lingguang.create({ title: "想法", body: "私密想法" });
  const talk = lingguang.openConversation([spark.id]);
  lingguang.addReply(talk.conversation.id, "聊聊", "好");
  lingguang.close();

  const images = openImagesDatabase(home, projectId);
  images.prepare(`INSERT INTO jobs (id,request_id,input_hash,connection_id,connection_name,api_format,model,prompt,size,aspect_ratio,status,images_json,error,created_at,finished_at,runner_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(`job-${projectId}`, "request-1", "hash", "c", "c", "openai-images", "m", "私密提示词", "", "", "succeeded",
    "[]", "", new Date().toISOString(), new Date().toISOString(), null);
  images.close();

  const risk = openRiskDatabase(home, projectId), at = new Date().toISOString();
  risk.prepare(`INSERT INTO risk_items (risk_id,title,statement,impact,likelihood,treatment,owner_name,status,revision,created_by,created_at,updated_at,closed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(`risk-${projectId}`, "上线延期", "私密说明", "high", "low", "", null, "open", 1, "local-person", at, at, null);
  risk.prepare("INSERT INTO risk_events (event_id,risk_id,kind,detail_json,actor_id,at) VALUES (?,?,?,?,?,?)").run(`event-${projectId}`, `risk-${projectId}`, "created", "{}", "local-person", at);
  risk.close();

  createFunctionsService({ home, provider: NO_JUDGE }).close();
  const functions = openHomeSqliteDatabase(home, "home");
  applySqliteBaseline(functions, homeSqlitePath(home, "home"), { version: 1, schema: FUNCTIONS_HOME_TABLES.schema });
  functions.prepare("INSERT INTO judgment_slots (use_id, project_id, capability_id, provider_id, enabled, revision, updated_at) VALUES (?,?,?,?,?,?,?)")
    .run("use-1", projectId, "functions.rule.f", "system.functions", 1, "r1", new Date().toISOString());
  functions.prepare(`INSERT INTO judgment_records (judgment_id, function_key, function_config_hash, subject_kind, subject_id, project_id, use_id, outcome, suggested_json, error_code, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(`judgment-${projectId}`, "f", null, "todo", "t", projectId, "use-1", "matched", "[]", null, new Date().toISOString());
  functions.close();
}

/** How much of one project the libraries hold, down to the rows that hang off its documents, forms, todos and talks. */
function held(home: string, projectId: string): Record<string, number> {
  return {
    pages: countIn(home, projectId, "pages", "SELECT COUNT(*) n FROM pages") + countIn(home, projectId, "pages", "SELECT COUNT(*) n FROM folders"),
    pageReceipts: countIn(home, projectId, "pages", "SELECT COUNT(*) n FROM idempotency_records") + countIn(home, projectId, "pages", "SELECT COUNT(*) n FROM page_generations"),
    forms: countIn(home, projectId, "form", "SELECT COUNT(*) n FROM forms"),
    answers: countIn(home, projectId, "form", "SELECT COUNT(*) n FROM submissions"),
    datasets: countIn(home, projectId, "dataset", "SELECT COUNT(*) n FROM datasets"),
    ppt: countIn(home, projectId, "ppt", "SELECT COUNT(*) n FROM presentations"),
    workflows: countIn(home, projectId, "workflows", "SELECT COUNT(*) n FROM workflow_definitions"),
    todos: countIn(home, projectId, "todo", "SELECT COUNT(*) n FROM todo_items"),
    todoHistory: countIn(home, projectId, "todo", "SELECT COUNT(*) n FROM todo_changes"),
    sparks: countIn(home, projectId, "lingguang", "SELECT COUNT(*) n FROM sparks"),
    talks: countIn(home, projectId, "lingguang", "SELECT COUNT(*) n FROM conversations"),
    messages: countIn(home, projectId, "lingguang", "SELECT COUNT(*) n FROM messages"),
    imageJobs: countIn(home, projectId, "images", "SELECT COUNT(*) n FROM jobs"),
    risks: countIn(home, projectId, "risk", "SELECT COUNT(*) n FROM risk_items"),
    riskHistory: countIn(home, projectId, "risk", "SELECT COUNT(*) n FROM risk_events"),
    slots: count(home, "home", "SELECT COUNT(*) n FROM judgment_slots WHERE project_id = ?", projectId),
    judgments: count(home, "home", "SELECT COUNT(*) n FROM judgment_records WHERE project_id = ?", projectId),
  };
}
const nothing = (left: Record<string, number>) => Object.fromEntries(Object.keys(left).map(key => [key, 0]));

test("deleting a project clears what every Home library keeps for it and leaves other projects alone", async () => {
  await withHome(async ({ home, catalog, gone, kept }) => {
    seed(home, gone); seed(home, kept);
    const before = held(home, gone);
    for (const [name, value] of Object.entries(before)) assert.ok(value > 0, `the fixture wrote ${name}`);

    const result = await catalog.deleteProject(deletion(gone));

    assert.equal(result.deletion.cleanup_state, "complete");
    assert.deepEqual(held(home, gone), nothing(before));
    // A plugin with a library in each partition (U2): the deleted project's library file is gone with its journals; the kept one's stays.
    for (const store of ["pages", "form", "dataset", "ppt", "workflows", "lingguang", "todo", "images", "risk"]) {
      for (const suffix of ["", "-journal", "-wal", "-shm"]) assert.equal(existsSync(partitionLibraryFile(home, gone, builtinPluginUuid(store)) + suffix), false, `${store}${suffix} of the deleted project`);
      assert.equal(existsSync(partitionLibraryFile(home, kept, builtinPluginUuid(store))), true, `${store} of the kept project`);
    }
    assert.deepEqual(held(home, kept), before, "another project's data is untouched");
    assert.equal(countIn(home, "personal", "todo", "SELECT COUNT(*) n FROM todo_items"), 2, "the personal space's todos stay");
    // A plugin's library step is named by its Manifest UUID; the judgment rules stay the Host's own `functions` step.
    for (const [owner, id] of [...["pages", "form", "dataset", "ppt", "workflows", "todo", "lingguang", "images", "risk"].map(plugin => [plugin, builtinPluginUuid(plugin)]), ["functions", "functions"]]) {
      assert.ok(result.deletion.owner_steps.some(step => step.owner_id === id && step.state === "complete"), `${owner} is recorded in the receipt as done`);
    }
    assert.deepEqual(catalog.listProjectDeletions()[0]?.owner_steps, result.deletion.owner_steps);
  });
});

test("FSS-36 the delete dialog lists the library owners' data in the person's language", async () => {
  installHostUiText();
  await withHome(async ({ home }) => {
    const owners = projectDeletedHooksFor(home).owners().filter(owner => owner.label !== null);
    const scope = (locale: "zh" | "en") => runWithLocale(locale, () => owners.map(owner => ownerLabel(owner)));
    const chinese = scope("zh");
    // A library in each partition says what goes with it (`deletion`).
    for (const label of ["文档与文件夹", "问卷及收到的全部回答", "本空间的待办事项与修改记录", "灵光中的想法与对话", "当前空间的风险、关联内容与变更记录"]) assert.ok(chinese.includes(label), label);
    const english = scope("en");
    assert.equal(english.length, owners.length);
    assert.ok(english.every((label, index) => label && label !== chinese[index]), "all shipped labels have their English");
    assert.equal(english[owners.findIndex(owner => owner.id === builtinPluginUuid("pages"))], "Pages documents and folders");
    assert.equal(runWithLocale("en", () => say.text({ owner: "workbench", key: "pages.project-deletion.data" })),
      "This text cannot be shown right now", "the platform cannot borrow a Pages word");
  });
});

test("RAC-2457 deleting a project through the catalog removes the directory record it leaves with no project, and keeps one another project is in", async () => {
  await withHome(async ({ home, catalog, gone, kept }) => {
    const alone = join(home, "alone"), shared = join(home, "shared");
    mkdirSync(alone, { recursive: true });
    mkdirSync(shared, { recursive: true });
    const bind = (projectId: string, workspace: string, thread: string) => catalog.bindRuntimeContext({
      context: { runtime_id: "codex", stable_work_context_id: thread, host_declares_stable: true, workspace: { canonical_path: workspace, realpath_verified: false } },
      project_id: projectId, actor_id: "test-user",
    });
    bind(gone, alone, "thread-alone");
    bind(gone, shared, "thread-shared-1");
    bind(kept, shared, "thread-shared-2");
    const directories = () => {
      const db = openTestSqlite(catalog.databasePath, { readonly: true });
      try { return (db.prepare("SELECT canonical_path FROM workspaces ORDER BY canonical_path").all() as Array<{ canonical_path: string }>).map(row => row.canonical_path); } finally { db.close(); }
    };
    // Each project also has its own default location, a row that stores no path (SSC-20).
    const named = () => directories().map(directory => directory.startsWith("project-output:") ? directory : basename(directory));
    // Rows come back by path; the two project ids are random, so their default-location rows are compared as a set. The personal space is made at
    // Home initialization with its own default location (UPP-01), and deleting a project never touches it.
    assert.deepEqual(named().sort(), ["alone", "shared", "project-output:personal", `project-output:${gone}`, `project-output:${kept}`].sort());

    await catalog.deleteProject(deletion(gone));

    assert.deepEqual(named(), ["shared", "project-output:personal", `project-output:${kept}`], "the directory only the deleted project was in is gone with its own default location, the shared one stays");
    assert.deepEqual(catalog.listWorkspaceMemberships().map(membership => [membership.project_id, membership.default]).sort(), [["personal", true], [kept, false], [kept, true]]);
  });
});

test("a retained library without an installation is named only in its own project", async () => {
  const { projectDeletionLabels } = await import("../apps/local-host/dist/web-project-settings.js");
  const { partitionRoot } = await import("@molis-ai/molis-work-module-projects");
  const { pluginLibraryFile } = await import("@molis-ai/molis-work-storage");
  const { dirname } = await import("node:path");
  installHostUiText();
  await withHome(async ({ home, gone, kept }) => {
    const id = crypto.randomUUID(), file = pluginLibraryFile(partitionRoot(home, gone), id);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    const list = (project: string) => runWithLocale("en", () => projectDeletionLabels(home, project));
    assert.ok(list(gone).some(row => row.owner_id === id && row.label.includes(id)));
    assert.ok(!list(kept).some(row => row.owner_id === id));
  });
});

async function withRunningHost<T>(run: (env: { home: string; catalog: Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>; host: ReturnType<typeof createMolisWorkLocalHost> }) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-studios-"));
  const home = join(directory, "home");
  const host = createMolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  try {
    return await withCatalog({ homeDirectory: home }, async catalog => await run({ home, catalog, host }));
  } finally {
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("a running Host's owners clear what only they can: pictures being made, the search index, the runtime", async () => {
  await withRunningHost(async ({ home, catalog, host }) => {
    const project = await catalog.createProject({ display_name: "图片项目", actor_id: "test-user" });
    // Images keeps its jobs in the project's own library and its pictures in the project's plugin files (batch 108).
    const library = partitionLibraryFile(home, project.project_id, IMAGES_PLUGIN_ID), assets = join(partitionRoot(home, project.project_id), "plugin-files", IMAGES_PLUGIN_ID, "assets");
    mkdirSync(dirname(library), { recursive: true }); mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, "aaaa-0001.png"), "png");
    const images = new DatabaseSync(library);
    images.exec(IMAGES_DATABASE.schema);
    images.prepare(`INSERT INTO jobs (id,request_id,input_hash,connection_id,connection_name,api_format,model,prompt,size,aspect_ratio,status,images_json,error,created_at,finished_at,runner_id)
      VALUES ('job-1',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run("request-1", "hash", "c", "c", "openai-images", "m", "提示词", "", "", "succeeded",
      JSON.stringify([{ id: "i", filename: "aaaa-0001.png", mime_type: "image/png", byte_length: 3 }]), "", new Date().toISOString(), new Date().toISOString(), null);
    images.close();

    const owners = projectDeletedHooksFor(home).owners().map(owner => owner.id);
    for (const id of ["project-runtime", IMAGES_PLUGIN_ID, "search"]) assert.ok(owners.includes(id), `${id} is registered`);
    for (const id of ["assistant", "memory"]) assert.ok(owners.includes(id), `${id} is registered`);
    assert.ok(owners.indexOf("assistant") < owners.indexOf("memory"), "the Assistant's works stop before the memories they could still add to go");

    const result = await catalog.deleteProject(deletion(project.project_id));
    assert.equal(result.deletion.cleanup_state, "complete", JSON.stringify(result.deletion.owner_steps.filter(step => step.state !== "complete")));
    assert.equal(existsSync(library), false, "the project's Images library goes with it");
    assert.equal(existsSync(join(assets, "aaaa-0001.png")), false, "and so do its pictures");
    assert.equal(host.status().projects.length, 0);
  });
});

test("owners of a Host that has been closed are dropped from the Home's registry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-project-deletion-closed-"));
  const home = join(directory, "home");
  try {
    installTestRelease(home);
    const before = projectDeletedHooksFor(home).owners().map(owner => owner.id);
    assert.ok(before.includes(IMAGES_PLUGIN_ID), "installed owners persist independently of a running Host");
    const host = createMolisWorkLocalHost({ homeDirectory: home, completeText: null });
    assert.ok(projectDeletedHooksFor(home).owners().some(owner => owner.id === "project-runtime"));
    // X1-14: closing the Host ends the stream and detaches its listener.
    const events = pluginPagesFor(home).events;
    let delivered = 0, ended = 0;
    events.subscribe(events.cursor, () => delivered++, undefined, () => ended++);
    events.attention(null);
    const beforeClose = delivered;
    await host.close();
    assert.equal(ended, 1);
    const atClose = delivered;
    assert.equal(beforeClose, 1);
    events.attention(null);
    assert.equal(delivered, atClose);
    assert.notEqual(pluginPagesFor(home).events.epoch, events.epoch);
    const after = projectDeletedHooksFor(home).owners().map(owner => owner.id);
    assert.deepEqual(after.filter(id => !before.includes(id)), [], "nothing of the closed Host stays registered");
    assert.ok(after.includes("search"), "the file-level owner of the same data is back");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
