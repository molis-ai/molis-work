import { MiniElement } from "./fixtures/mini-element.js";
import { releasePage } from "./fixtures/release-pages.js";
import { pageTextForPacks } from "./fixtures/page-text-packs.js";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { publishingProject } from "./fixtures/published-object.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pagePack, pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginWorkbenchClientAsset } from "@molis-ai/molis-work-app-workbench";
import { deferredSurfaceClients, pluginMarketCards, railEntries } from "@molis-ai/molis-work-app-workbench/testing";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import {
  TODO_ACTION_PERMISSIONS,
  TODO_PLUGIN_ID,
  addDays,
  createTodoPlugin,
  localDate,
  todoManifest,
  todoActions as actions,
  todoNudgeActions,
  todoOrganizeActions,
} from "@molis-ai/molis-work-plugin-todo";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { LocalProjectDatabase, homeAgentDefinitions, homeStores, openHomePluginStore, openProjectVersionStores, pagePluginDirectory, partitionPluginScope, startPartitionPluginInstance } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { addProjectPlugin, LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";
import { manifestProblems } from "./fixtures/declaration-manifest.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";
import { todoPrompts } from "./fixtures/shipped-prompts.js";

test("UPP-04 Todo is a plugin of each partition like any other: on the rail after Goals, listed in the market, its library in the partition and none in the Home", () => runWithLocale("zh", () => {
  assert.deepEqual(railEntries(["goals", "todo", "inbox"].map(builtinPluginUuid), pagePluginDirectory()).map(entry => [entry.surface, entry.label, entry.glyph]),
    [[builtinPluginUuid("goals"), "目标", "target"], [builtinPluginUuid("todo"), "待办", "list"], [builtinPluginUuid("inbox"), "收件箱", "inbox"]]);
  assert.ok(pluginMarketCards(pagePluginDirectory()).some(entry => entry.id === todoManifest.plugin_uuid));
  assert.equal(typeof todoManifest.databases?.partition?.schema, "string");
  assert.equal(homeStores().get("todo"), undefined, "Todo keeps nothing in the Home");
}));

test("RAC-131 the shell defers Todo to its own browser module", { timeout: 60_000 }, async t => {
  const { request, project } = await serveHomeRuntime(t);
  const here = await project("待办页面", [builtinPluginUuid("todo")]);
  const page = await request(`/projects/${encodeURIComponent(here.project_id)}/`);
  assert.equal(page.status, 200);
  const script = renderMolisWorkWorkbenchClientScript();
  assert.doesNotThrow(() => new Function(script));
  // The page's script only knows Todo is there; Todo's own client loads when its surface opens (#150).
  const registration = deferredSurfaceClients().find(row => row.id === todoManifest.plugin_uuid);
  assert.equal(registration, undefined);
  assert.equal(pluginWorkbenchClientAsset(todoManifest.plugin_uuid), null);
  const client = releasePage(todoManifest.plugin_uuid).client;
  assert.ok(client, "Todo ships its own page client");
  assert.doesNotMatch(client, /window\.confirm|window\.alert|window\.prompt/);
});

test("Todo status history and notifications use the actor, title and status in the reader's language", async () => {
  const script = buildSync({
    stdin: { contents: 'export { installDetail } from "./detail.ts"; export { renderHistory } from "./detail-panels.ts";',
      resolveDir: join(process.cwd(), "plugins/native/todo/src/browser") },
    bundle: true, platform: "browser", format: "iife", globalName: "detail", write: false,
  }).outputFiles[0]!.text;
  for (const locale of ["zh", "en", "ja"]) {
    const word = pageText(locale, "todo"), title = "Plan <A> {status}", status = word("todo.status.doing");
    const node = () => ({ textContent: "", append() {}, replaceChildren() {}, addEventListener() {}, querySelector: () => null });
    const summary = node(), notes: string[] = [];
    const page = {
      host: { scope: { alive: true } }, el: { workspace: node(), rowsEl: node() }, field: node, $: (selector: string) => selector === "[data-todo-history-summary]" ? summary : node(),
      setStatus: async (_id: string, _status: string) => assert.fail("detail handler was not installed"),
      state: { history: { items: [{ kind: "status", actor: "user", after: { status: "doing" }, at: "now" }] } },
      request: async () => ({ item: { title } }), load: async () => {}, showNote: (text: string) => notes.push(text),
      statusName: (value: string) => value === "doing" ? status : value, timeLabel: (value: string) => value,
    };
    const detail = runInNewContext(script + "\ndetail", {
      t: { text: word }, window: { addEventListener() {}, setTimeout() {} }, document: { createElement: node }, CSS: { escape: (v: string) => v }, clearTimeout,
    });
    detail.installDetail(page);
    await page.setStatus("a", "doing");
    assert.deepEqual(notes, [word("todo.note.status-now", { title, status })]);
    detail.renderHistory(page);
    const text = word("todo.history.set-to", { actor: word("todo.actor.you"), status });
    assert.equal(summary.textContent, word("todo.history.summary", { count: 1, when: "now", text }));
    page.state.history.items[0]!.kind = "create";
    detail.renderHistory(page);
    const created = word("todo.history.created", { actor: word("todo.actor.you") });
    assert.equal(summary.textContent, word("todo.history.summary", { count: 1, when: "now", text: created }));
  }
});

test("Wave 2C Todo page.flush commits confirmed save and does not re-dirty when post-save readItem fails", async () => {
  const script = buildSync({
    stdin: { contents: 'export { installDetail } from "./detail.ts";', resolveDir: join(process.cwd(), "plugins/native/todo/src/browser") },
    bundle: true, platform: "browser", format: "iife", globalName: "detail", write: false,
  }).outputFiles[0]!.text;
  const word = pageText("zh", "todo");
  const node = (value = "") => {
    const el = {
      value, textContent: "", innerHTML: "", className: "", hidden: false, checked: false, validity: { valid: true },
      dataset: {} as Record<string, string>, style: {} as Record<string, string>, selectionStart: 0, selectionEnd: 0,
      ownerDocument: { createElement: () => node() },
      setSelectionRange() {}, setAttribute() {}, removeAttribute() {}, toggleAttribute() {},
      classList: { toggle() {}, add() {}, remove() {} },
      append() {}, replaceChildren() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    };
    return el;
  };
  const titleEl = node("新标题"), notesEl = node("详细说明"), headingEl = node("旧标题");
  const fields: Record<string, ReturnType<typeof node>> = { title: titleEl, notes: notesEl };
  const savedItem = {
    id: "t1", title: "新标题", notes: "详细说明", status: "todo", revision: 2,
    important: false, planned_date: null, due_date: null, remind_at: null,
    waiting_for: null, reminder_acknowledged_at: null, sources: [], links: [], notes_marks: [],
  };
  let posts = 0;
  let hints: Array<[string, boolean | undefined]> = [];
  const page = {
    el: { workspace: node(), rowsEl: node(), heading: headingEl, bench: node(), saveStatus: { ...node(), dataset: {} as Record<string, string> } },
    field: (name: string) => fields[name] ?? node(),
    $: () => node(),
    state: {
      selected: { ...savedItem, title: "旧标题", revision: 1 },
      read: { revision: 1, title: "旧标题", notes: "" },
      dirtyKeys: new Set(["title", "notes"]),
      saveTimer: 0,
      saving: null as Promise<void> | null,
      history: { items: [], next_cursor: null },
      backlinks: [],
      works: [],
      detailTicket: 1,
    },
    post: async () => { posts += 1; return { item: savedItem }; },
    request: async () => { throw new Error("Transient GET detail failure"); },
    load: async () => {},
    paintDraft() {},
    paintSave() {},
    detailHint(text: string, isError?: boolean) { hints.push([text, isError]); },
    closePop() {},
    publishContext() {},
    statusName: (v: string) => v,
    timeLabel: (v: string) => v,
    flush: async () => assert.fail("flush not installed"),
  };
  const detail = runInNewContext(script + "\ndetail", {
    t: { text: word },
    window: { addEventListener() {}, setTimeout() {} },
    document: { createElement: () => node() },
    clearTimeout,
  });
  detail.installDetail(page);

  await page.flush();
  assert.equal(posts, 1);
  assert.equal(page.state.dirtyKeys.size, 0, "confirmed save must not re-add sent keys to dirtyKeys when post-save readItem fails");
  assert.equal(page.state.selected.revision, 2);
  assert.equal(page.state.read.revision, 2);
  assert.equal(page.state.read.title, "新标题");
  assert.equal(headingEl.textContent, "新标题");
  assert.deepEqual(hints.at(-1), ["", undefined], "detailHint clears error instead of reporting save failure");
  // A subsequent flush must be a no-op (no duplicate resend).
  await page.flush();
  assert.equal(posts, 1);
});

test("RAC-134 Todo renders its own words even when the global dictionary overrides them", () => {
  const todo = pagePack("todo", "en"), platform = pagePack("workbench", "en");
  const key = "todo.summary.overdue";
  const globalWords = { ...platform, messages: { ...platform.messages, [key]: "GLOBAL_OVERRIDE" } };
  const script = buildSync({ entryPoints: ["plugins/native/todo/src/browser/list-rows.ts"],
    bundle: true, platform: "browser", format: "iife", globalName: "rows", write: false }).outputFiles[0]!.text;
  const rows = runInNewContext(script + "\nrows", { t: { text: pageTextForPacks("en", [todo, globalWords]) } });
  const text = rows.summaryText({ state: { view: "today", items: [{ flags: ["overdue"] }, { flags: ["due_today"] }] } });
  const own = pageTextForPacks("en", [todo]);
  assert.deepEqual(text.split("\n"), [own(key, { count: 1 }), own("todo.summary.due-today", { count: 1 })]);
});

test("RAC-130 the actual English Skill catalog translates Todo names and usage guidance from its declaration owner", async t => {
  const f = await serveHomeRuntime(t);
  // Todo's Skills are listed where Todo is (batch 108: a plugin of each partition).
  const here = await f.project("Skills", [builtinPluginUuid("todo")]);
  const answer = await f.host.actionClient(here.reference).invoke({ ...person(SKILLS_PERMISSIONS, here.project_id), locale: "en" }, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
  const rows = answer.skills.filter(skill => skill.pack.plugin_id === todoManifest.plugin_uuid);
  assert.deepEqual(rows.map(skill => [skill.ref.skill_id, skill.name]), [["todo-organize", "Organize to-dos"], ["todo-advance", "Advance a to-do"], ["todo-find-work", "Find to-dos in materials"]]);
  assert.equal(rows[0]!.description, "Use when extracting to-dos from emails, files, meeting notes, web pages, or current content, checking for missed items, or reviewing how a message affects existing plans. Candidates are staged for your confirmation before anything is added.");
  assert.equal(rows[1]!.description, "Use when moving a specific to-do forward. Clarifies the next step and blockers, drafts helpful messages or briefs, and proposes status changes for your confirmation before applying them.");
  for (const row of rows) {
    assert.equal(row.pack.title, "Todo");
    assert.ok(row.when_to_use && row.when_not_to_use, "the directory includes both usage boundaries");
    assert.doesNotMatch(row.when_to_use + row.when_not_to_use, /\p{Script=Han}/u);
  }
});

test("HTTP routes map to the same actions; fixed paths are not read as ids; each partition's page sees its own todos", { timeout: 60_000 }, async t => {
  const { request, project, personal } = await serveHomeRuntime(t);
  const here = await project("待办项目", [builtinPluginUuid("todo")]), mineSpace = await personal([builtinPluginUuid("todo")]);
  const base = `/api/plugins/${todoManifest.plugin_uuid}`;
  const call = async (where: "personal" | "project", method: "GET" | "POST", path: string, body?: Record<string, unknown>) => {
    const response = await request(`/projects/${encodeURIComponent(where === "project" ? here.project_id : mineSpace.project_id)}${base}${path}`, { method, body: method === "POST" ? body ?? {} : undefined });
    return { status: response.status, body: await response.json() as unknown };
  };
  const mine = (await call("personal", "POST", "/items", { title: "个人的事", planned_date: "2026-09-28" })).body as { item: { id: string } };
  const ours = (await call("project", "POST", "/items", { title: "项目的事" })).body as { item: { id: string } };
  const forged = await call("project", "POST", "/items", { title: "冒名", project_id: "forged" });
  assert.equal(forged.status, 200, JSON.stringify(forged.body));
  assert.deepEqual(((await call("project", "GET", "/items?view=all")).body as { items: { title: string }[] }).items.map(item => item.title).sort(), ["冒名", "项目的事"],
    "where a todo is comes from the page's path; the request's project_id is dropped");
  assert.deepEqual(((await call("personal", "GET", "/items?view=all")).body as { items: { title: string }[] }).items.map(item => item.title), ["个人的事"]);
  assert.equal((await call("project", "GET", `/items/${mine.item.id}`)).status, 404, "the personal todo is not in the project");
  for (const locale of ["zh", "en", "ja"] as const) {
    const response = await request(`/projects/${here.project_id}${base}/items/${ours.item.id}/archive`,
      { method: "POST", body: { archived: true }, headers: { "accept-language": locale } });
    const refusal = await response.json() as { code: string; text_key: string; error: string };
    assert.deepEqual([response.status, refusal.code, refusal.text_key], [400, "todo.invalid", "todo.error.archive-active"]);
    assert.equal(refusal.error, pageText(locale, "todo")("todo.error.archive-active", { title: "项目的事" }));
  }

  const second = (await call("project", "POST", "/items", { title: "项目的另一件事" })).body as { item: { id: string } };
  const batch = await call("project", "POST", "/batch", { ids: [ours.item.id, second.item.id], change: { status: "done" } });
  assert.equal(batch.status, 200, JSON.stringify(batch.body));
  const undone = await call("project", "POST", "/revert", { batch_id: (batch.body as { batch_id: string }).batch_id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(((await call("project", "GET", `/items/${ours.item.id}`)).body as { item: { status: string } }).item.status, "open");

  const current = await call("personal", "POST", `/items/${mine.item.id}`, { title: "改过一次" });
  assert.equal(current.status, 200, "a write lands on the todo as it is now");
  const invalid = await call("personal", "POST", "/items", { title: "" });
  assert.equal(invalid.status, 400);
  // 104-2: a title of only zero-width and format marks shows nothing, so it is no title either, when written and when changed.
  for (const title of ["\u200b", " \u200b\u2060\ufeff "]) {
    const blank = await call("personal", "POST", "/items", { title });
    assert.equal(blank.status, 400, JSON.stringify(title));
    assert.equal((blank.body as { text_key?: string }).text_key, "todo.error.title-empty");
    assert.equal((await call("personal", "POST", `/items/${mine.item.id}`, { title })).status, 400, JSON.stringify(title));
  }
  assert.equal((await call("personal", "POST", "/items", { title: "\u200b周报" })).status, 200, "a title that shows something is kept as typed");
  const gone = await call("personal", "POST", `/items/${mine.item.id}/delete`, {});
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
});

test("118-3 a to-do's row on the project home and on the personal home shows it and leads to it, and an empty Todo puts nothing there", { timeout: 60_000 }, async t => {
  const { request, project, personal } = await serveHomeRuntime(t), today = localDate();
  const spaces = [await project("待办首页", [builtinPluginUuid("todo")]), await personal([builtinPluginUuid("todo")])];
  type Row = { subject: { kind: string; id: string }; installation: unknown; read: { values?: Record<string, unknown> } };
  type Home = { groups: Array<{ owner_plugin_id?: string; state: string; items: Array<{ subject: Row["subject"]; form: string }>; plugin_card?: { summary?: { key: string } } }>; display: { rows: Row[] } };
  for (const { project_id } of spaces) {
    const post = async <T>(path: string, body: unknown): Promise<T> => {
      const response = await request(`/projects/${encodeURIComponent(project_id)}${path}`, { method: "POST", body });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json() as Promise<T>;
    };
    const items = `/api/plugins/${todoManifest.plugin_uuid}/items`, home = "/api/host/surface-home";
    const read = async () => {
      const answer = await post<Home>(home, {}), group = answer.groups.find(entry => entry.owner_plugin_id === todoManifest.plugin_uuid)!;
      return { group, rows: answer.display.rows.filter(row => row.subject.kind === "todo_item") };
    };
    const later = (await post<{ item: { id: string } }>(items, { title: "还没到时候", planned_date: addDays(today, 3) })).item;
    for (const [locale, name] of [["zh", "待办"], ["en", "Todo"], ["ja", "ToDo"]] as const) {
      const answer = await request(`/projects/${encodeURIComponent(project_id)}${home}`, { method: "POST", body: {}, headers: { "accept-language": locale } });
      assert.equal((await answer.json() as { display: { owners: Record<string, { name: string }> } }).display.owners[todoManifest.plugin_uuid]?.name, name, "the home names a plugin in the page's language");
    }
    const before = await read();
    assert.deepEqual([before.group.state, before.group.items], ["ok", []], "a section without rows is not drawn");
    const soon = (await post<{ item: { id: string } }>(items, { title: "快到期", due_date: addDays(today, 2) })).item;
    const now = (await post<{ item: { id: string } }>(items, { title: "今天到期", due_date: today, due_time: "18:00", status: "doing" })).item;
    const { group, rows } = await read();
    assert.deepEqual(group.items.map(item => [item.subject.id, item.form]), [[now.id, "row"], [soon.id, "row"]]);
    assert.deepEqual(rows.map(row => row.read.values), [{ title: "今天到期", status: "doing", due_at: `${today}T18:00` }, { title: "快到期", status: "open", due_at: addDays(today, 2) }]);
    const click = (kind: "peek" | "object") => post<{ kind: string; owner_plugin_id: string; item_id: string }>(home + "/click",
      { owner_plugin_id: todoManifest.plugin_uuid, target: { kind, subject: rows[1]!.subject, installation: rows[1]!.installation } });
    assert.equal((await click("peek")).kind, "peek");
    const opened = await click("object");
    assert.deepEqual([opened.kind, opened.owner_plugin_id, opened.item_id], ["stage", todoManifest.plugin_uuid, soon.id]);
    await post(`${items}/${later.id}/delete`, {});
    await post(`${items}/${soon.id}/status`, { status: "done" });
    await post(`${items}/${now.id}/status`, { status: "cancelled" });
    assert.deepEqual((await read()).group.items, []);
  }
});

test("待办整理师 and both organizing methods are registered with the Host while Todo runs, so they show in “Prompt 与 Character” and can be edited", async t => {
  // Todo's definition carries them (PG-051); the Host registers what a running definition carries.
  const { registerPluginAgentDefinitions } = await import("../apps/local-host/dist/plugin-instructions.js");
  const home = mkdtempSync(join(tmpdir(), "todo-agent-definitions-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  registerPluginAgentDefinitions(testPluginPlatformHome(home, () => undefined), createTodoPlugin(), "todo-install");
  const todo = homeAgentDefinitions(home).registrations().filter(entry => entry.owner_id === "e09bb1cc-e709-492a-a1f8-b27ed89514c8");
  assert.equal(todo.length, 1);
  assert.deepEqual(todo[0]!.roles!.map(role => [role.name, role.execution]), [["待办整理师", "operate"]]);
  assert.deepEqual(todo[0]!.prompts!.map(prompt => prompt.prompt_id).sort(), ["todo-organizer", "todo.dates.read", "todo.nudge.draft", "todo.organize.basic", "todo.organize.organizer"]);
  // “整理待办” is offered to other Agents (the Assistant, 待办整理师 as a Character) with business tools only (Decision 70: versionless Skills).
  assert.deepEqual(todo[0]!.methods!.map(method => [method.skill_id, method.tools]), [
    ["todo-organize", ["find-capabilities", "read-capability", "change-capability", "ask-user"]],
    ["todo-advance", ["find-capabilities", "read-capability", "change-capability", "ask-user"]],
    ["todo-find-work", []],
  ]);
  for (const method of todo[0]!.methods!) {
    const shipped = readFileSync(new URL(`../plugins/native/todo/methods/${method.skill_id}.md`, import.meta.url), "utf8");
    assert.equal(method.body, shipped);
  }
  assert.match(todo[0]!.methods![1]!.body, /todo\.items\.status[^.\n]*only (?:after|with) [^.\n]*(?:agree|confirm|consent)/u);
  assert.match(todo[0]!.methods![0]!.body, /todo\.organize\.extract/u);
  assert.equal(manifestProblems(todoManifest), "");
});

test("RAC-191 Todo activation carries its organizer role and prompt body into the Host-issued caller declaration", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "todo-agent-declaration-")));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  // Every Home has the personal space from the catalog's first open (batch 106).
  const personal = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
  const store = new LocalProjectDatabase(personal.database_path);
  const installs = openHomePluginStore(home);
  const actionsPort = pluginActions(store, PERSONAL_SPACE_PROJECT_ID);
  const probe: ActionDefinition<Record<string, never>, boolean> = {
    capability_id: "fixture.todo.declaration", operation: "query",
    action: { title: "Read Todo caller", description: "Captures the actual activation's caller declaration", kind: "query", effect: "read", scope: "project",
      audiences: ["plugin"], permissions: ["todo:read"], subject_kinds: [], input_schema: { type: "object" } },
  };
  let captured: HostPluginCaller | undefined;
  actionsPort.registry.registerProvider({ provider: { provider_id: "platform", title: "Molis Work", kind: "system" },
    definitions: [probe], handlers: [{ ...probe, handle(context) { captured = context.host_plugin; return true; } }] });
  const definition = createTodoPlugin(), start = definition.start;
  const contexts: PluginStartContext[] = [];
  // The real Todo start and its Agent declaration run unchanged.
  definition.start = context => { contexts.push(context); return start(context); };
  const ports = { store, ...openProjectVersionStores(store), projectId: PERSONAL_SPACE_PROJECT_ID, actorId: LOCAL_PERSON_ACTOR_ID, homeDirectory: home, actions: actionsPort,
    escapeHtml: String, translate: (value: string) => value };
  const scope = partitionPluginScope(home, PERSONAL_SPACE_PROJECT_ID, TODO_PLUGIN_ID, installIdentity(definition.manifest));
  // The Host's own build starts it, as the per-partition supervisor does for a registration of this build.
  const instance = await startPartitionPluginInstance(ports, scope, [preinstalledEntry(installs.db, definition)], installs.db);
  t.after(async () => {
    try { await instance.stop(); }
    finally { installs.db.close(); store.close(); await rm(home, { recursive: true, force: true }); }
  });
  assert.equal(contexts.length, 1);
  const client = contexts[0]!.services?.actions;
  assert.ok(client);
  assert.equal(await client.invoke(probe, {}), true);
  assert.ok(captured, "the production action client forwards the Host-issued caller");
  assert.equal(captured.plugin_id, TODO_PLUGIN_ID);
  assert.equal(captured.install_id, scope.install_id);
  assert.equal(captured.actor_id, LOCAL_PERSON_ACTOR_ID);
  assert.equal(captured.project_id, PERSONAL_SPACE_PROJECT_ID, "Todo runs in the partition it was started for");
  const agent = captured.declaration.manifest.agent;
  assert.deepEqual(agent?.roles.find(role => role.role_id === "organizer")?.prompts, ["todo-organizer"]);
  assert.ok(captured.declaration.manifest.prompts?.some(prompt => prompt.prompt_id === "todo-organizer" && prompt.kind === "agent"));
  const body = captured.declaration.prompt_bodies?.["todo-organizer"];
  assert.ok(body?.trim(), "the activation carries the prompt body, not only Manifest metadata");
  const shipped = todoPrompts.find(item => item.prompt_id === "todo-organizer");
  assert.equal(body, shipped?.body);
});

// Organizing waits for the model (a concurrent action); the result is written only if the call is still current when it comes back.
const MAIL = { title: "张总：新版方案", received_at: "2026-09-28T09:00:00+08:00", text: "小王你好，请周五前发新版方案。" };
const ANSWER = JSON.stringify({ candidates: [{ ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五前收到", owner: { who: "你", stated: true },
  due: { date: null, time: null, phrase: null }, evidence: [{ material: 1, excerpt: "请周五前发新版方案" }], uncertain: [], depends_on: [] }], reference_only: [] });
for (const invalidation of ["none", "cancel", "disable"] as const) {
  test(`Todo organizing waits for the model; ${invalidation === "none" ? "a current call saves its result" : `a call ${invalidation === "cancel" ? "cancelled" : "whose plugin is disabled"} while it waits writes nothing`}`, { timeout: 60_000 }, async t => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const completeText: HostCompleteText = async () => { entered.resolve(); await release.promise; return ANSWER; };
    const { host, request, project, origin, token } = await serveHomeRuntime(t, { completeText });
    const here = await project("整理待办", [builtinPluginUuid("todo")]);
    const base = `/projects/${encodeURIComponent(here.project_id)}/api/plugins/${todoManifest.plugin_uuid}`, abort = new AbortController();
    const outcome = host.actionClient(here.reference).invoke({ ...person([...TODO_ACTION_PERMISSIONS], here.project_id), signal: abort.signal }, todoOrganizeActions.extract, { materials: [MAIL] })
      .then(() => "ok", (error: { code?: string }) => error.code ?? "failed");
    await entered.promise;
    if (invalidation === "cancel") abort.abort();
    // A partition plugin is turned off where it runs by taking it out of that partition (its data stays).
    const web = new LocalHostHttpClient({ origin, controlToken: token });
    if (invalidation === "disable") await web.delete(`/api/settings/projects/${encodeURIComponent(here.project_id)}/plugins`, { plugin_id: builtinPluginUuid("todo"), expected_revision: await projectPluginRevision(web, here.project_id) });
    release.resolve();
    const settled = await outcome;
    if (invalidation === "disable") await addProjectPlugin(web, here.project_id, builtinPluginUuid("todo"));
    const batches = (await (await request(`${base}/organize?status=all`)).json() as { items: unknown[] }).items;
    if (invalidation === "none") { assert.equal(settled, "ok"); assert.equal(batches.length, 1, "the model's answer is a valid result"); }
    else { assert.notEqual(settled, "ok", invalidation); assert.deepEqual(batches, [], `${invalidation}: no result is saved`); }
  });
}

test("publishing a todo leaves its local links, reminder, history and private follow-up details behind", async t => {
  const { home, personal, project, publish } = await publishingProject(t, todoManifest);
  const { item } = await personal.invoke(actions.create, { title: "Check proofs", notes: "Keep spacing  here", important: true,
    due_date: "2030-03-06", remind_at: "2030-03-05T09:00:00Z" });
  const { item: peer } = await personal.invoke(actions.create, { title: "Private notes" });
  await personal.invoke(actions.link, { id: item.id, add: { kind: "todo", subject: { kind: "todo_item", id: peer.id },
    title: peer.title, relation: "blocked_by", open: null, outcome: null } });
  const { file, save } = await publish("todo_item", item.id);
  assert.ok(file.data.includes(item.notes));
  assert.ok(!file.data.includes(peer.title));
  const copy = (await project.invoke(actions.get, { id: await save() })).item;
  assert.equal(copy.notes, item.notes);
  assert.equal(copy.due_date, item.due_date);
  assert.equal(copy.important, true);
  assert.deepEqual(copy.links, []);
  assert.equal(copy.remind_at, null);
  assert.equal((await personal.invoke(actions.get, { id: item.id })).item.links[0]?.subject.id, peer.id);

  const title = "Request a quote for team@example.org", notes = "Reply to  team@example.org\n\nKeep the quote.";
  const today = localDate();
  const waiting = { who: "Casey", what: "Quote for  team@example.org", since: addDays(today, -3), follow_up_on: addDays(today, 7) };
  const { item: request } = await personal.invoke(actions.create, { title, notes, waiting });
  const recordNudge = (address: string) => personal.invoke(todoNudgeActions.record, { ids: [request.id], address, follow_up_on: waiting.follow_up_on });
  const address = "casey@example.org", { items: [nudged] } = await recordNudge(address);
  assert.ok(nudged?.waiting?.nudged_at);
  assert.equal(nudged.waiting.contact?.address, address);
  const published = await publish("todo_item", request.id);
  const snapshot = JSON.parse(new TextDecoder().decode(openAssetBlobStore(home).bytesSync(published.version_uuid)));
  const saved = (await project.invoke(actions.get, { id: await published.save() })).item;
  assert.deepEqual((await personal.invoke(actions.get, { id: request.id })).item, nudged);
  assert.deepEqual([snapshot.waiting, saved.waiting], [waiting, { ...waiting, contact: null, nudged_at: null }]);
  for (const content of [snapshot, saved]) assert.deepEqual([content.title, content.notes, content.status], [title, notes, "waiting"]);
  for (const text of [title, notes, waiting.who, waiting.what, waiting.follow_up_on]) assert.ok(published.file.data.includes(text), text);
  assert.ok(!published.file.data.includes(address) && !published.file.data.includes(nudged.waiting.nudged_at));
  assert.equal((await recordNudge("another@example.org")).items[0]?.waiting?.contact?.address, "another@example.org");
  assert.equal((await publish("todo_item", request.id)).version_uuid, published.version_uuid);
});

test("Todo browser client guards AbortError, cleans up scope listeners/timers, escapes dynamic selectors, and blocks IME Enter in quick-add", async () => {
  const script = buildSync({
    stdin: {
      resolveDir: join(process.cwd(), "plugins/native/todo/src/browser"),
      contents: `
        export { todoPage } from "./page.ts";
        export { listen } from "./events.ts";
        export { installDetail } from "./detail.ts";
        export { installQuick } from "./quick.ts";
        export { installReview } from "./review.ts";
        export { runCommand } from "./commands.ts";
      `,
    },
    bundle: true, platform: "browser", format: "iife", globalName: "todoBrowser", write: false,
  }).outputFiles[0]!.text;

  const word = pageText("zh", "todo");
  const queried: string[] = [];
  const winListeners: Array<{ type: string; signal?: AbortSignal }> = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const fakeSetTimeout = (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; };
  const fakeClearTimeout = (id?: number) => { if (id !== undefined) timers.delete(id); };
  const shownFailures: unknown[] = [];

  class NodeStub {
    value = ""; textContent = ""; innerHTML = ""; className = ""; hidden = true; disabled = false; checked = false;
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    style: Record<string, string> = {};
    readonly classes = new Set<string>();
    readonly classList = {
      add: (c: string) => this.classes.add(c),
      remove: (c: string) => this.classes.delete(c),
      toggle: (c: string, force?: boolean) => { const on = force ?? !this.classes.has(c); if (on) this.classes.add(c); else this.classes.delete(c); return on; },
    };
    readonly listeners = new Map<string, Array<(event: unknown) => void>>();
    readonly nodes = new Map<string, NodeStub>();
    firstElementChild: NodeStub | null = null;
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    removeAttribute(k: string) { delete this.attrs[k]; }
    toggleAttribute() {}
    append() {} replaceChildren() {} focus() {} blur() {} scrollIntoView() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    matches(sel: string) { return sel.split(",").some((part) => this.matchedSelectors.has(part.trim())); }
    closest() { return null; }
    contains() { return false; }
    matchedSelectors = new Set<string>();
    querySelector(sel: string): NodeStub {
      queried.push(sel);
      if (!this.nodes.has(sel)) this.nodes.set(sel, new NodeStub());
      return this.nodes.get(sel)!;
    }
    querySelectorAll() { return []; }
    addEventListener(type: string, fn: (event: unknown) => void) {
      (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn);
    }
  }

  const bench = new NodeStub();
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const cssEscape = (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
  const todoBrowser = runInNewContext(script + "\ntodoBrowser", {
    t: { text: word },
    format: { list: { text: (parts: string[]) => parts.join(", ") } },
    CSS: { escape: cssEscape },
    AbortController, CustomEvent, Event, crypto, URLSearchParams,
    clearTimeout: fakeClearTimeout,
    document: { createElement: () => new NodeStub() },
    window: {
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      dispatchEvent() {},
      addEventListener(type: string, _fn: unknown, opts?: { signal?: AbortSignal }) {
        winListeners.push({ type, signal: opts?.signal });
      },
    },
    molisWorkRequest: {
      show(_el: unknown, error: unknown) { shownFailures.push(error); },
      toast(_el: unknown, error: unknown) { shownFailures.push(error); },
    },
  }) as {
    todoPage: (host: unknown, bench: NodeStub) => Record<string, unknown>;
    listen: (page: Record<string, unknown>) => void;
    installDetail: (page: Record<string, unknown>) => void;
    installQuick: (page: Record<string, unknown>) => void;
    installReview: (page: Record<string, unknown>) => void;
    runCommand: (page: Record<string, unknown>, button: NodeStub) => Promise<void>;
  };

  const host = {
    root: bench, pluginId: "todo", projectId: () => "proj-1", projectTitle: () => "Proj",
    route: (p: string) => p, pluginRoute: (p: string) => p, readRefusal: () => null,
    confirmBox: async () => true, surfaceFor: () => null, invokeAction: async () => ({}),
    scope: { get alive() { return !controller.signal.aborted; }, signal: controller.signal, own: (fn: () => void) => cleanups.push(fn) },
    onRefresh: () => () => {}, onOpenRecord: () => () => {},
  };
  const page = todoBrowser.todoPage(host, bench);
  let loads = 0;
  page.load = async () => { loads += 1; };
  page.loadList = async () => {};
  page.renderList = () => {};
  page.renderBatch = () => {};
  page.renderReminders = () => {};
  page.loadReminders = async () => {};
  page.loadWorks = async () => {};
  todoBrowser.installReview(page);
  todoBrowser.installDetail(page);
  todoBrowser.installQuick(page);
  todoBrowser.listen(page);

  // 1. AbortError must never reveal note / detailNote or add .is-error.
  const el = page.el as Record<string, NodeStub>;
  const abortError = new DOMException("aborted", "AbortError");
  (page.showFailure as (err: unknown) => void)(abortError);
  (page.detailFailure as (err: unknown) => void)(abortError);
  assert.equal(el.note.hidden, true, "AbortError must leave note bar hidden");
  assert.equal(el.note.classes.has("is-error"), false, "AbortError must not add .is-error to note bar");
  assert.equal(el.detailNote.hidden, true, "AbortError must leave detailNote hidden");
  assert.equal(el.detailNote.classes.has("is-error"), false, "AbortError must not add .is-error to detailNote");
  assert.equal(shownFailures.length, 0, "AbortError must not invoke molisWorkRequest.show");

  // Non-abort error DOES show failure and adds .is-error.
  const realError = new Error("network failed");
  (page.showFailure as (err: unknown) => void)(realError);
  assert.equal(el.note.hidden, false);
  assert.equal(el.note.classes.has("is-error"), true);
  assert.equal(shownFailures.length, 1);

  // 2. Quick-add IME composition guard: Enter while composing (isComposing or WebKit keyCode 229) calls preventDefault; normal Enter does not.
  const quickKeydown = el.quickInput.listeners.get("keydown") ?? [];
  assert.ok(quickKeydown.length > 0, "quickInput listens for keydown");
  const fireKey = (event: { key: string; isComposing?: boolean; keyCode?: number }) => {
    let prevented = false;
    for (const fn of quickKeydown) fn({ ...event, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(fireKey({ key: "Enter", isComposing: true, keyCode: 13 }), true, "Enter during IME composition must not submit");
  assert.equal(fireKey({ key: "Enter", isComposing: false, keyCode: 229 }), true, "WebKit keyCode 229 Enter ending IME composition must not submit");
  assert.equal(fireKey({ key: "Enter", isComposing: false, keyCode: 13 }), false, "plain Enter submits normally");

  // 3. CSS.escape on dynamic selectors in commands.ts, detail.ts, quick.ts and review.ts.
  const trickyId = 'item"1]';
  const trickyBatch = 'batch"9]';
  const state = page.state as Record<string, unknown>;
  state.focusBatch = trickyBatch;
  state.batches = [{ batch_id: trickyBatch, title: "Batch", notes: [], materials: [], candidates: [], created_at: "2026-01-01T00:00:00Z", status: "pending", reference_only: [] }];
  queried.length = 0;
  (page.renderReview as () => void)();
  assert.equal(queried.includes(`[data-todo-batch-review="${cssEscape(trickyBatch)}"]`), true, "review.ts must CSS.escape focusBatch");

  queried.length = 0;
  page.request = async () => ({ item: { id: trickyId, title: "T", status: "done" }, change_id: null });
  await (page.setStatus as (id: string, status: string) => Promise<void>)(trickyId, "done");
  assert.equal(queried.includes(`[data-todo-row="${cssEscape(trickyId)}"]`), true, "detail.ts must CSS.escape row id");

  queried.length = 0;
  state.noteView = { key: "today", id: trickyId };
  state.items = [{ id: trickyId }];
  const viewBtn = new NodeStub();
  viewBtn.matchedSelectors.add("[data-todo-note-view]");
  await todoBrowser.runCommand(page, viewBtn);
  assert.equal(queried.includes(`[data-todo-row="${cssEscape(trickyId)}"]`), true, "commands.ts must CSS.escape target.id");

  const readBack = new NodeStub();
  readBack.matchedSelectors.add("[data-todo-read-back]");
  let flushes = 0;
  page.flush = async () => { flushes++; };
  const beforeRead = loads;
  await todoBrowser.runCommand(page, readBack);
  assert.equal(flushes, 0, "a refresh must not submit the draft");
  assert.equal(loads, beforeRead + 1);

  // 4. Lifecycle cleanup: window resize (events + detail-pops) and beforeunload bind with scope.signal; scope.own clears noteTimer and searchTimer.
  const resizeBound = winListeners.filter((l) => l.type === "resize");
  assert.equal(resizeBound.length >= 2 && resizeBound.every((l) => l.signal === controller.signal), true,
    "all window resize listeners must bind with host.scope.signal");
  assert.equal(winListeners.some((l) => l.type === "beforeunload" && l.signal === controller.signal), true,
    "window beforeunload listener must bind with host.scope.signal");

  // Trigger noteTimer + searchTimer, then abort & run scope.own cleanups.
  (page.showNote as (text: string) => void)("saved");
  el.search.value = "find-me";
  for (const fn of el.search.listeners.get("input") ?? []) fn({});
  assert.ok(timers.size >= 2, "noteTimer and searchTimer were scheduled");
  const loadsBefore = loads;
  controller.abort();
  for (const fn of cleanups) fn();
  assert.equal(timers.size, 0, "scope.own cleanup must clear active noteTimer, toastTimer and searchTimer");
  assert.equal(loads, loadsBefore);
});

test("P2-5 Todo completeRow/stepOut guard host.scope.alive across pause/waitForMotion/load and selection bar clears with focus return", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const script = buildSync({
    stdin: {
      contents: 'export { installComplete } from "./complete.ts"; export { installSelect } from "./select.ts";',
      resolveDir: join(process.cwd(), "plugins/native/todo/src/browser"),
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "todoComplete",
    write: false,
  }).outputFiles[0]!.text;
  const word = pageText("zh", "todo");

  class MiniEl extends MiniElement {
    focused = 0;
    animations: Array<{ finished: Promise<void> }> = [];
    override focus() { this.focused++; }
    getAnimations() { return this.animations; }
  }

  const setup = (opts: { still?: boolean; onLoad?: () => Promise<void> } = {}) => {
    let alive = true;
    const controller = new AbortController();
    const bench = new MiniEl("body"), rowsEl = new MiniEl("div");
    rowsEl.setAttribute("role", "listbox");
    const row = (id: string) => {
      const entry = new MiniEl("div"), done = new MiniEl("button");
      entry.setAttribute("role", "option");
      entry.dataset.todoRow = done.dataset.todoDone = id;
      entry.dataset.todoStatus = "open";
      entry.append(done);
      rowsEl.append(entry);
      return entry;
    };
    const row1 = row("t1"), row2 = row("t2");
    const batchBar = new MiniEl("div"), clearBtn = new MiniEl("button");
    batchBar.hidden = true;
    clearBtn.dataset.todoBatchAction = "clear";
    batchBar.append(clearBtn);
    bench.append(rowsEl, batchBar);

    const reflowCalls: unknown[] = [];
    const notes: { text: string; options: unknown }[] = [];
    const failures: unknown[] = [];
    let loads = 0;
    let detailOpens = 0;
    const readDetail = async () => { detailOpens++; };
    const statuses: string[] = [];

    const page: Record<string, unknown> = {
      host: { scope: { get alive() { return alive; }, signal: controller.signal } },
      el: { bench, rowsEl, batchBar },
      state: {
        view: "today",
        query: "",
        items: [
          { id: "t1", title: "Task 1", status: "open", archived_at: null },
          { id: "t2", title: "Task 2", status: "open", archived_at: null },
        ],
        counts: { today: 2 },
        listTotal: 2,
        picked: new Set<string>(),
        selected: { id: "t1" },
      },
      request: async (_method: string, _url: string, { status }: { status: string }) => {
        statuses.push(status);
        return { item: { id: "t1", title: "Task 1", status }, change_id: "c1" };
      },
      load: async () => { loads += 1; if (opts.onLoad) await opts.onLoad(); },
      rowOf: (id: string) => (page.state as { items: { id: string }[] }).items.find(item => item.id === id),
      openDetail: readDetail, refreshDetail: readDetail,
      showNote: (text: string, options: unknown) => { notes.push({ text, options }); },
      showFailure: (err: unknown) => { failures.push(err); },
      settled: (draw: () => void) => { draw(); },
      paintListChrome: () => {},
      paintPicks: () => {},
      renderBatch: () => { batchBar.hidden = (page.state as { picked: Set<string> }).picked.size === 0; },
      flush: async () => {},
      closePop: () => {},
    };

    const mod = runInNewContext(script + "\ntodoComplete", {
      t: { text: word },
      Element: MiniEl,
      HTMLElement: MiniEl,
      HTMLButtonElement: MiniEl,
      window: {
        molisReflow: (box: unknown, change: () => void) => { reflowCalls.push(box); change(); },
      },
      document: {
        documentElement: { hasAttribute: (name: string) => name === "data-craft-still" && Boolean(opts.still) },
        activeElement: null,
      },
      matchMedia: () => ({ matches: false }),
      getComputedStyle: () => ({ getPropertyValue: () => "320ms" }),
      CSS: { escape: (v: string) => v },
      setTimeout,
      clearTimeout,
    });
    mod.installComplete(page);
    mod.installSelect(page);

    return {
      page, rowsEl, row1, row2, batchBar, clearBtn, reflowCalls, notes, failures, statuses,
      loads: () => loads,
      detailOpens: () => detailOpens,
      unmount() { alive = false; controller.abort(); },
    };
  };

  const drain = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>(resolve => setImmediate(resolve)); };

  // 1. Aborting during stepOut's 320ms pause causes zero reflow, zero load, zero openDetail, and zero toast/note.
  {
    const s = setup({ still: false });
    const run = (s.page.completeRow as (id: string) => Promise<void>)("t1");
    await drain();
    assert.equal(s.reflowCalls.length, 0);
    s.unmount();
    t.mock.timers.tick(320);
    await run;
    assert.equal(s.reflowCalls.length, 0, "aborted during pause must not reflow");
    assert.equal(s.loads(), 0, "aborted during pause must not call page.load");
    assert.equal(s.detailOpens(), 0, "aborted during pause must not call page.openDetail");
    assert.equal(s.notes.length, 0, "aborted during pause must not show completion note");
  }

  // 2. Aborting during waitForMotion stops before page.load / openDetail / showNote.
  {
    const motion = Promise.withResolvers<void>();
    const s = setup({ still: false });
    s.rowsEl.animations = [{ finished: motion.promise }];
    const run = (s.page.completeRow as (id: string) => Promise<void>)("t1");
    await drain();
    t.mock.timers.tick(320);
    await drain();
    assert.equal(s.reflowCalls.length, 1);
    s.unmount();
    motion.resolve();
    await run;
    assert.equal(s.loads(), 0, "aborted during waitForMotion must not call page.load");
    assert.equal(s.detailOpens(), 0, "aborted during waitForMotion must not call page.openDetail");
    assert.equal(s.notes.length, 0, "aborted during waitForMotion must not show completion note");
  }

  // 3. Aborting during page.load stops before openDetail / showNote.
  {
    const loadGate = Promise.withResolvers<void>();
    const s = setup({ still: true, onLoad: () => loadGate.promise });
    const run = (s.page.completeRow as (id: string) => Promise<void>)("t1");
    await drain();
    assert.equal(s.loads(), 1);
    s.unmount();
    loadGate.resolve();
    await run;
    assert.equal(s.detailOpens(), 0, "aborted during load must not openDetail");
    assert.equal(s.notes.length, 0, "aborted during load must not show completion note");
  }

  // 4. Selection bar Escape and clear button click clear picks and restore focus to first picked row.
  {
    const s = setup({ still: true });
    const picked = (s.page.state as { picked: Set<string> }).picked;
    picked.add("t2");
    (s.page.paintPicks as () => void)();
    assert.equal(s.batchBar.hidden, false);
    s.clearBtn.dispatchEvent({ type: "keydown", ...{ key: "Escape", keyCode: 0 } });
    assert.equal(picked.size, 0);
    assert.equal(s.batchBar.hidden, true);
    assert.equal(s.row2.focused, 1, "Escape on Todo batch bar restores focus to first picked row");

    picked.add("t1");
    (s.page.paintPicks as () => void)();
    s.clearBtn.click();
    assert.equal(picked.size, 0);
    assert.equal(s.batchBar.hidden, true);
    assert.equal(s.row1.focused, 1, "Clear button click on Todo batch bar restores focus to first picked row");
  }
  {
    const s = setup({ still: true, onLoad: async () => { throw new Error("List unavailable"); } });
    const state = s.page.state as { query: string; items: unknown[] };
    state.query = "Task";
    const tick = () => (s.page.completeRow as (id: string) => Promise<void>)("t1");
    const saving = tick();
    state.items = structuredClone(state.items); // Same rows reloaded before the write answered.
    await saving;
    assert.equal(s.failures.length, 0);
    assert.equal(s.notes.length, 1);
    assert.ok(s.notes[0]!.text.includes(word("todo.note.completed", { title: "Task 1" })));
    assert.deepEqual(structuredClone(s.notes[0]!.options), { undo: { change_id: "c1" }, refresh: true });
    await tick();
    assert.deepEqual(s.statuses, ["done", "open"], "the same row in search reopens the completed to-do");
  }
});
