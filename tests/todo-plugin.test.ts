import { releasePage } from "./fixtures/release-pages.js";
import { pageTextForPacks } from "./fixtures/page-text-packs.js";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { publishingProject } from "./fixtures/published-object.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { assertPageWords, pagePack, pageText, promptPlaceKeys } from "./fixtures/page-text.js";
import { scanTree, workingTreeSnapshot, isProductSource } from "../scripts/gates/translations.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { pluginWorkbenchClientAsset } from "@molis-ai/molis-work-app-workbench";
import { deferredSurfaceClients, pluginMarketCards, railEntries } from "@molis-ai/molis-work-app-workbench/testing";
import {
  TODO_ACTION_PERMISSIONS,
  addDays,
  createTodoPlugin,
  localDate,
  todoManifest,
  todoActions as actions,
  todoOrganizeActions,
  todoNudgeActions,
  type TodoCreateInput,
  type TodoFields,
  type TodoItem,
} from "@molis-ai/molis-work-plugin-todo";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { homeAgentDefinitions, homeStores, pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { addProjectPlugin, LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";
import { manifestProblems } from "./fixtures/declaration-manifest.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";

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

test("RAC-130 every word the Todo page says has a stable key with both languages, and none is a Chinese key", () => {
  const scan = scanTree(workingTreeSnapshot(process.cwd()), isProductSource);
  const calls = scan.calls.filter(call => call.file === "plugins/native/todo/src/ui.ts" || call.file.startsWith("plugins/native/todo/src/browser/"));
  assert.deepEqual(calls.filter(call => /\p{Script=Han}/u.test(call.key)), [], "the gate sees no Chinese translator keys, including aliases and embedded programs");
  const used = new Set<string>(calls.map(call => call.key));
  assert.ok(used.size > 200, "the page's keys were found");
  assertPageWords("todo", [...used, ...promptPlaceKeys(todoManifest.prompts!)]);
  const rawNames = ["取消选择", "周日", "周一", "周二", "周三", "周四", "周五", "周六", "昨天", "：", "查看", "明天", "提醒", "在等", "你", "稍后", "、", "，", "；"];
  assert.deepEqual(rawNames.filter(key => key in pagePack("todo", "en").messages), [], "raw text cannot become a Todo message key");
  assert.deepEqual(scan.problems.filter(problem => problem.includes("plugins/native/todo/")), []);
});

test("Todo status history and notifications keep the reader's language and Undo if linked work fails to load", async t => {
  const { store, access } = todoLibrary(t);
  for (const locale of ["zh", "en", "ja"] as const) {
    const { page, el, host, word, todoBrowser } = todoBrowserPage(locale);
    const title = "Plan <A> {status}", status = word("todo.status.doing"), { item } = store.create({ title }, access);
    const path = "/items/" + item.id, writes: string[] = [];
    page.timeLabel = () => "now";
    page.request = async (method: string, route: string, body: unknown) => {
      if (method === "GET" && route === path) return { item: store.get(item.id, access), history: store.history(item.id, access), related: [], backlinks: [] };
      writes.push(method + " " + route);
      if (route === "/revert") return store.revert(body as Parameters<typeof store.revert>[0], access);
      assert.equal(route, path + "/status");
      assert.deepEqual(structuredClone(body), { status: "doing" });
      return store.setStatus(item.id, "doing", access);
    };
    await page.openDetail(item.id);
    const summary = el.bench.querySelector("[data-todo-history-summary]");
    const created = word("todo.history.created", { actor: word("todo.actor.you") });
    assert.equal(summary.textContent, word("todo.history.summary", { count: 1, when: "now", text: created }));
    let reads = 0;
    host.invokeAction = async (action, input) => {
      assert.deepEqual(structuredClone([action, input]), [{ capability_id: "assistant.works.related" }, { kind: "todo_item", id: item.id, results: true }]);
      if (++reads === 1) throw Object.assign(new Error("offline"), { recovery: "retry" });
      return { works: [] };
    };
    await page.setStatus(item.id, "doing");
    const text = word("todo.history.set-to", { actor: word("todo.actor.you"), status });
    assert.equal(summary.textContent, word("todo.history.summary", { count: 2, when: "now", text }));
    const note = word("todo.note.status-now", { title, status }), undo = el.bench.querySelector("[data-todo-toast] [data-todo-undo]");
    assert.deepEqual([el.noteText.textContent, el.bench.querySelector("[data-todo-toast-text]").textContent, el.undoButton.hidden, undo.hidden], [note, note, false, false]);
    const error = el.bench.querySelector("[data-todo-works-error]"), section = el.bench.querySelector("[data-todo-works-section]");
    assert.deepEqual([section.hidden, error.hidden], [false, false]);
    assert.ok(error.retry);
    error.retry();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual([reads, section.hidden, error.hidden], [2, true, true]);
    undo.matchedSelectors.add("[data-todo-undo]");
    await todoBrowser.runCommand(page, undo);
    assert.deepEqual(writes, ["POST " + path + "/status", "POST /revert"]);
    assert.equal(store.get(item.id, access).status, "open");
    assert.equal(el.noteText.textContent, word("todo.note.undone"));
  }
});

test("Wave 2C Todo keeps a confirmed save when history fails and an earlier detail arrives late", async t => {
  const { page, state, el } = todoBrowserPage(), { store, access } = todoLibrary(t);
  const who = "采购\r\n王总", what = "回电时间\r\n\r\n再确认  文件";
  const { item } = store.create({ title: "旧标题", status: "waiting", waiting: {
    who, what, contact: { channel: "email", address: "wang@example.org" }, follow_up_on: null,
  } }, access);
  const detail = { item, history: { items: [], next_cursor: null }, related: [], backlinks: [] };
  page.request = async () => detail;
  await page.openDetail(item.id);
  const stale = Promise.withResolvers<typeof detail>();
  page.request = () => stale.promise;
  const opening = page.openDetail(item.id);
  let posts = 0;
  page.post = async (target: TodoItem, _tail: string, patch: TodoFields) => {
    posts++;
    return store.update(target.id, patch, access);
  };
  page.request = async () => { throw new Error("Transient GET detail failure"); };
  page.detailHint("Previous failure");
  page.field("title").value = "新标题";
  page.field("notes").value = "详细说明";
  // Textareas expose CRLF as LF. Only the follow-up day was changed.
  page.field("waiting.who").value = "采购\n王总";
  page.field("waiting.what").value = "回电时间\n\n再确认  文件";
  page.field("waiting.follow_up_on").value = "2026-12-24";
  for (const key of ["title", "notes", "waiting"]) page.queueSave(key);
  await page.flush();
  assert.equal(posts, 1);
  assert.equal((state.dirtyKeys as Set<string>).size, 0);
  assert.equal(el.detailNote.hidden, true, "a failed reread must not report the save as failed");
  assert.equal((state.selected as TodoItem).revision, 2);
  stale.resolve(detail);
  await opening;
  assert.equal((state.selected as TodoItem).revision, 2);
  const read = state.read as TodoItem;
  assert.deepEqual([read.revision, read.title, read.notes], [2, "新标题", "详细说明"]);
  assert.equal(el.heading.textContent, "新标题");
  assert.equal(page.field("title").value, "新标题");
  const saved = store.get(item.id, access);
  assert.deepEqual(saved.waiting, { ...item.waiting, follow_up_on: "2026-12-24" });
  await page.flush();
  assert.equal(posts, 1, "the confirmed edit must not be resent");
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

  // Closing the editor after archiving the last two rows must not strand them.
  const ids = [ours.item.id, second.item.id];
  await call("project", "POST", `/items/${ids[0]}/status`, { status: "done" });
  await call("project", "POST", `/items/${ids[1]}/status`, { status: "cancelled" });
  await call("project", "POST", `/items/${ids[1]}`, { notes: "核对  A+B" });
  assert.equal((await call("project", "POST", "/batch", { ids, change: { archive: true } })).status, 200);
  const bundle = buildSync({ entryPoints: ["plugins/native/todo/src/browser/list-rows.ts"],
    bundle: true, platform: "browser", format: "iife", globalName: "list", write: false }).outputFiles[0]!.text;
  const list = runInNewContext(bundle + "\nlist", { t: { text: pageText("zh", "todo") }, URLSearchParams });
  const state = { view: "closed", query: "", listSeq: 0, items: [] as { id: string; status: string }[] };
  const page = {
    state, el: { reviewEl: {}, rowsEl: {} }, settled() {},
    request: async (method: "GET", path: string) => {
      const answer = await call("project", method, path);
      assert.equal(answer.status, 200, path);
      return answer.body;
    },
    loadList: async () => assert.fail("list handler was not installed"),
  };
  list.installList(page);
  const matches = async (view: string, query = "") => {
    Object.assign(state, { view, query });
    await page.loadList();
    return Array.from(state.items, item => [item.id, item.status]).sort();
  };
  // TDF-03 The same list reader finds the archived items and their original states after undo.
  const closed = [[ids[0], "done"], [ids[1], "cancelled"]].sort();
  assert.deepEqual(await matches("closed"), []);
  assert.deepEqual(await matches("all", "项目"), []);
  assert.deepEqual(await matches("archived", "项目"), closed);
  assert.deepEqual(await matches("archived", "核对  A+B"), [[ids[1], "cancelled"]]);
  const restored = await call("project", "POST", "/batch", { ids, change: { archive: false } });
  assert.equal(restored.status, 200);
  assert.deepEqual(await matches("archived"), []);
  assert.deepEqual(await matches("closed"), closed);
  assert.equal((await call("project", "POST", "/revert", { batch_id: (restored.body as { batch_id: string }).batch_id })).status, 200);
  assert.deepEqual(await matches("archived"), closed);
  const again = (await call("project", "GET", `/items/${ids[1]}`)).body as { item: { notes: string }; history: { items: { kind: string }[] } };
  assert.equal(again.item.notes, "核对  A+B");
  assert.deepEqual(again.history.items.slice(0, 3).map(entry => entry.kind), ["revert", "unarchive", "archive"]);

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

test("TDF-08 confirmed links and reminder dismissals stay confirmed if their view cannot refresh", async t => {
  const { request, project } = await serveHomeRuntime(t);
  const here = await project("Todo", [builtinPluginUuid("todo")]);
  const base = `/projects/${here.project_id}/api/plugins/${todoManifest.plugin_uuid}`;
  const post = async (path: string, body: Record<string, unknown>) => {
    const response = await request(base + path, { method: "POST", body });
    const result = await response.json();
    if (!response.ok) throw result;
    return result as { item: { id: string; title: string; remind_at: string | null } };
  };
  const { item } = await post("/items", { title: "Call", remind_at: "2026-01-02T03:00:00Z" });
  const other = (await post("/items", { title: "Invoice" })).item;
  const read = async () => (await request(base + "/items/" + item.id)).json() as Promise<{
    item: { links: { link_id: string; subject: { id: string } }[]; reminder_acknowledged_at: string | null };
    history: { items: { change_id: string }[] };
  }>;
  const script = buildSync({ entryPoints: ["plugins/native/todo/src/browser/commands.ts"], bundle: true,
    platform: "browser", format: "iife", globalName: "commands", write: false }).outputFiles[0]!.text;
  const word = pageText("zh", "todo");
  const { runCommand } = runInNewContext(script + "\ncommands", { t: { text: word } });
  const writes: string[] = [], messages: { text: string; undo?: { change_id: string } | null }[] = [], errors: unknown[] = [];
  const refreshFailure = new Error("read failed");
  let fail = true;
  const refresh = async () => { if (fail) throw refreshFailure; };
  const write = (path: string, body: Record<string, unknown>) => { writes.push(path); return post(path, body); };
  const page = {
    host: { scope: { alive: true } }, state: { selected: item, linkPool: [other], linkRelation: "related", reminders: [{ item }] },
    flush: async () => {}, closePop() {}, openDetail: refresh, loadList: refresh, loadReminders: refresh, load: refresh,
    post: (row: typeof item, tail: string, body: Record<string, unknown>) => write("/items/" + row.id + tail, body),
    request: (method: string, path: string, body: Record<string, unknown>) => { assert.equal(method, "POST"); return write(path, body); },
    showNote: (text: string, options: { undo?: { change_id: string } | null }) => messages.push({ text, undo: options?.undo }),
    showFailure: (error: unknown) => errors.push(error), detailFailure: (error: unknown) => errors.push(error),
  };
  const click = (attr: string, dataset: object) => runCommand(page, { dataset, matches: (s: string) => s === attr, closest: () => null });
  const link = () => click("[data-todo-link-pick]", { todoLinkPick: other.id });
  const unlink = (id: string) => click("[data-todo-unlink]", { todoUnlink: id });
  const acknowledge = () => click("[data-todo-reminder-ack]", { todoReminderAck: item.id });
  await link();
  const linked = await read();
  assert.deepEqual(linked.item.links.map(one => one.subject.id), [other.id]);
  await unlink(linked.item.links[0]!.link_id);
  const unlinked = await read();
  assert.deepEqual(unlinked.item.links, []);
  await acknowledge();
  assert.ok((await read()).item.reminder_acknowledged_at);
  assert.deepEqual(writes, ["link", "link", "acknowledge"].map(action => "/items/" + item.id + "/" + action));
  assert.deepEqual(errors, []);
  const said = (key: string) => word("todo.note.batch-refresh-failed", { result: word(key, { title: item.title }) });
  assert.deepEqual(messages.map(note => note.text), [said("todo.note.linked"), said("todo.note.unlinked"), said("todo.note.remind-ack")]);
  assert.deepEqual(messages.map(note => note.undo?.change_id), [linked.history.items[0]!.change_id, unlinked.history.items[0]!.change_id, undefined]);
  await post("/revert", { ...messages[1]!.undo });
  assert.deepEqual((await read()).item.links, linked.item.links);
  await post("/items/" + item.id, { remind_at: "2026-01-03T03:00:00Z" });
  await acknowledge();
  assert.equal((errors[0] as { code: string }).code, "todo.conflict");
  assert.equal((await read()).item.reminder_acknowledged_at, null);
  fail = false;
  await unlink(linked.item.links[0]!.link_id);
  assert.deepEqual((await read()).item.links, []);
  assert.deepEqual([messages.length, errors.length], [3, 1], "successful refresh stays quiet");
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

test("publishing a todo leaves its local links, reminder and history behind", async t => {
  const { personal, project, publish } = await publishingProject(t, todoManifest);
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
});

test("TDF-04 publishing keeps private follow-up fields out of the fixed version, preview and saved copy", async t => {
  const { home, personal, project, publish } = await publishingProject(t, todoManifest);
  const title = "Request a quote from team@example.org", notes = "Reply to  team@example.org\n\nKeep the original format.";
  const address = "casey@sample.example";
  const waiting = { who: "Casey", what: "Quote for  team@example.org", since: "2026-12-01", follow_up_on: "2099-01-10" };
  const { item } = await personal.invoke(actions.create, { title, notes, status: "waiting", waiting });
  const { items: [nudged] } = await personal.invoke(todoNudgeActions.record, { ids: [item.id], address, follow_up_on: waiting.follow_up_on });
  assert.ok(nudged?.waiting?.nudged_at);
  const { people } = await personal.invoke(actions.list, { view: "waiting" });
  const waitChange = (await personal.invoke(actions.list, { person: people[0]!.key })).items[0]!.wait_change_id;
  assert.ok(waitChange);
  const { file, version_uuid, save } = await publish("todo_item", item.id);
  const body = new TextDecoder().decode(openAssetBlobStore(home).bytesSync(version_uuid));
  const snapshot = JSON.parse(body);
  const copy = (await project.invoke(actions.get, { id: await save() })).item;
  const personalNow = (await personal.invoke(actions.get, { id: item.id })).item;
  assert.equal(personalNow.waiting?.contact?.address, address);
  assert.equal(personalNow.waiting?.nudged_at, nudged.waiting.nudged_at);
  assert.equal(personalNow.notes, notes);
  for (const content of [file.data, body, JSON.stringify(copy)]) {
    assert.equal(content.includes(address), false);
    assert.equal(content.includes(nudged.waiting.nudged_at), false);
    assert.equal(content.includes(waitChange), false);
  }
  for (const text of [title, notes, waiting.who, waiting.what]) assert.ok(file.data.includes(text), text);
  assert.deepEqual([snapshot.title, snapshot.notes, snapshot.waiting], [title, notes, waiting]);
  assert.deepEqual([copy.title, copy.notes, copy.waiting], [title, notes, { ...waiting, contact: null, nudged_at: null }]);
  await personal.invoke(todoNudgeActions.record, { ids: [item.id], address: "changed@sample.example", follow_up_on: waiting.follow_up_on });
  assert.equal((await publish("todo_item", item.id)).version_uuid, version_uuid);
});

function todoLibrary(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), "todo-editor-")), store = openTodoStore(home);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { store, access: { actor: "user", actorId: "test" } as const };
}

let todoBrowserScript: string | undefined;
function todoBrowserPage(locale: "zh" | "en" | "ja" = "zh") {
  todoBrowserScript ??= buildSync({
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

  const word = pageText(locale, "todo");
  const queried: string[] = [];
  const winListeners: Array<{ type: string; signal?: AbortSignal }> = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const fakeSetTimeout = (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; };
  const fakeClearTimeout = (id?: number) => { if (id !== undefined) timers.delete(id); };
  const shownFailures: unknown[] = [];

  class NodeStub {
    value = ""; textContent = ""; innerHTML = ""; className = ""; hidden = true; disabled = false; checked = false;
    retry?: () => void;
    readonly validity = { valid: true };
    readonly ownerDocument = { createElement: (): NodeStub => new NodeStub() };
    setSelectionRange() {}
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
  const todoBrowser = runInNewContext(todoBrowserScript + "\ntodoBrowser", {
    t: { text: word },
    format: { list: { text: (parts: string[]) => parts.join(", ") } },
    CSS: { escape: cssEscape }, HTMLTextAreaElement: NodeStub, Element: NodeStub,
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
      show(el: NodeStub, error: unknown, _text: string, steps?: { retry?: () => void }) { shownFailures.push(error); if (steps?.retry) el.retry = steps.retry; },
      toast(_el: unknown, error: unknown) { shownFailures.push(error); },
    },
  }) as {
    todoPage: (host: unknown, bench: NodeStub) => Record<string, unknown> & {
      field(name: string): NodeStub; flush(): Promise<void>; queueSave(name: string): void;
      openDetail(id: string): Promise<void>; detailHint(text: string): void; setStatus(id: string, status: string): Promise<void>;
    };
    listen: (page: Record<string, unknown>) => void;
    installDetail: (page: Record<string, unknown>) => void;
    installQuick: (page: Record<string, unknown>) => void;
    installReview: (page: Record<string, unknown>) => void;
    runCommand: (page: Record<string, unknown>, button: NodeStub) => Promise<void>;
  };

  const host = {
    root: bench, pluginId: "todo", projectId: () => "proj-1", projectTitle: () => "Proj",
    route: (p: string) => p, pluginRoute: (p: string) => p, readRefusal: () => null,
    confirmBox: async () => true, surfaceFor: () => null, invokeAction: async (_action: unknown, _input: unknown) => ({ works: [] }),
    scope: { alive: true, signal: controller.signal, own: (fn: () => void) => cleanups.push(fn) },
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
  todoBrowser.installReview(page);
  todoBrowser.installDetail(page);
  todoBrowser.installQuick(page);
  todoBrowser.listen(page);

  return { page, el: page.el as Record<string, NodeStub>, state: page.state as Record<string, unknown>,
    todoBrowser, NodeStub, host, word, shownFailures, queried, cssEscape, winListeners, controller, timers, cleanups, loads: () => loads };
}

test("Todo browser client guards AbortError, cleans up scope listeners/timers, escapes dynamic selectors, and blocks IME Enter in quick-add", async t => {
  const { page, state, el, todoBrowser, NodeStub, host, word, shownFailures, queried, cssEscape, winListeners, controller, timers, cleanups, loads } = todoBrowserPage();
  // 1. AbortError must never reveal note / detailNote or add .is-error.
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
  state.focusBatch = trickyBatch;
  state.batches = [{ batch_id: trickyBatch, title: "Batch", notes: [], materials: [], candidates: [], created_at: "2026-01-01T00:00:00Z", status: "pending", reference_only: [] }];
  queried.length = 0;
  (page.renderReview as () => void)();
  assert.equal(queried.includes(`[data-todo-batch-review="${cssEscape(trickyBatch)}"]`), true, "review.ts must CSS.escape focusBatch");

  queried.length = 0;
  page.request = async () => ({ item: { id: trickyId, title: "T", status: "done" }, change_id: null });
  await page.setStatus(trickyId, "done");
  assert.equal(queried.includes(`[data-todo-row="${cssEscape(trickyId)}"]`), true, "detail.ts must CSS.escape row id");

  queried.length = 0;
  state.noteView = { key: "today", id: trickyId };
  state.items = [{ id: trickyId }];
  const viewBtn = new NodeStub();
  viewBtn.matchedSelectors.add("[data-todo-note-view]");
  await todoBrowser.runCommand(page, viewBtn);
  assert.equal(queried.includes(`[data-todo-row="${cssEscape(trickyId)}"]`), true, "commands.ts must CSS.escape target.id");

  // 4. Lifecycle cleanup: window resize (events + detail-pops) and beforeunload bind with scope.signal; scope.own clears noteTimer and searchTimer.
  const resizeBound = winListeners.filter((l) => l.type === "resize");
  assert.equal(resizeBound.length >= 2 && resizeBound.every((l) => l.signal === controller.signal), true,
    "all window resize listeners must bind with host.scope.signal");
  assert.equal(winListeners.some((l) => l.type === "beforeunload" && l.signal === controller.signal), true,
    "window beforeunload listener must bind with host.scope.signal");

  // The first add committed but lost its receipt. Another failed add must not make a retry create it twice.
  const { store, access } = todoLibrary(t);
  const lost = Object.assign(new Error("Interrupted"), { recovery: "check_result" }), refused = new Error("Refused");
  let first: ReturnType<typeof store.create> | undefined;
  page.load = async () => { throw realError; };
  page.request = async (method: string, path: string, input: TodoCreateInput) => {
    assert.equal(method + " " + path, "POST /items");
    if (input.title === "Other") throw refused;
    const result = store.create(input, access);
    if (!first) { first = result; throw lost; }
    return result;
  };
  const add = async (title: string) => {
    el.quickInput.value = title;
    for (const fn of el.quick.listeners.get("submit") ?? []) fn({ preventDefault() {} });
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  await add("Check");
  assert.equal(el.quickInput.value, "Check");
  await add("Other");
  assert.deepEqual(shownFailures.splice(1), [lost, refused]);
  await add("Check");
  assert.ok(first);
  assert.deepEqual(store.list(access).map(item => item.id), [first.item.id]);
  // The write succeeded. A later read failure must neither encourage a duplicate submission nor take Undo away.
  assert.equal(el.quickInput.value, "");
  assert.equal(el.noteText.textContent, word("todo.note.added-refresh-failed", { title: "Check" }));
  assert.equal((state.undo as { change_id: string }).change_id, first.change_id);
  assert.equal((state.noteView as { id: string }).id, first.item.id);
  await add("Check");
  assert.equal(store.list(access).length, 2, "a new add after confirmation creates another to-do");
  assert.equal(shownFailures.length, 1);

  // TDF-02 Single-item success survives read failures, including an Undo whose own refresh fails.
  const writes: string[] = [];
  page.request = async (method: string, path: string, body: { change_id?: string }) => {
    writes.push([method, path, body.change_id].join(" "));
    return path === "/revert" ? { items: [{ id: "new" }], removed_ids: [] }
      : { item: { id: "new", title: "Check", status: "done" }, change_id: "finish" };
  };
  const finish = new NodeStub();
  finish.dataset.todoReminderDone = "new";
  state.reminders = [{ item: { id: "new" } }];
  await todoBrowser.runCommand(page, finish);
  const completed = word("todo.note.completed", { title: "Check" });
  assert.equal(el.noteText.textContent, word("todo.note.batch-refresh-failed", { result: completed }));
  assert.equal(el.undoButton.hidden, false);
  assert.equal((state.undo as { change_id: string }).change_id, "finish");
  const undo = new NodeStub();
  undo.matchedSelectors.add("[data-todo-undo]");
  await todoBrowser.runCommand(page, undo);
  await todoBrowser.runCommand(page, undo);
  assert.deepEqual(writes, ["POST /items/new/status ", "POST /revert finish"]);
  assert.equal(el.noteText.textContent, word("todo.note.batch-refresh-failed", { result: word("todo.note.undone") }));
  assert.equal(el.undoButton.hidden, true);
  assert.equal(state.undo, null);
  assert.equal(shownFailures.length, 1);

  // An earlier archive's refresh must not replace a newer note or return to its editor.
  const archive = new NodeStub();
  archive.matchedSelectors.add("[data-todo-archive]");
  const reading = Promise.withResolvers<void>(), refresh = Promise.withResolvers<void>();
  state.selected = { id: "a", title: "A" };
  page.post = async () => ({ item: { id: "a", archived_at: "2026-01-01" }, change_id: "archive" });
  page.load = () => { reading.resolve(); return refresh.promise; };
  const archiving = todoBrowser.runCommand(page, archive);
  await reading.promise;
  state.selected = { id: "b", title: "B" };
  const newer = { change_id: "newer" };
  (page.showNote as (text: string, options: unknown) => void)("Newer", { undo: newer });
  refresh.reject(realError);
  await archiving;
  assert.equal((state.selected as { id: string }).id, "b");
  assert.equal(el.noteText.textContent, "Newer");
  assert.equal(state.undo, newer);
  assert.equal(shownFailures.length, 1);
  state.selected = null;

  // Opening a different item during confirmation cannot make that item the target of the deletion.
  let deleted = "";
  const remove = new NodeStub();
  remove.matchedSelectors.add("[data-todo-delete]");
  state.selected = { id: "initial", title: "First" };
  page.post = async (target: { id: string }) => { deleted = target.id; };
  page.ask = async (_message: string, _label: string, run: () => Promise<void>) => {
    state.selected = { id: "second", title: "Next" };
    await run();
    return true;
  };
  await todoBrowser.runCommand(page, remove);
  assert.equal(deleted, "");
  assert.equal((state.selected as { id: string }).id, "second");
  state.selected = null;

  // Trigger noteTimer + searchTimer, then abort & run scope.own cleanups.
  (page.showNote as (text: string) => void)("saved");
  el.search.value = "find-me";
  for (const fn of el.search.listeners.get("input") ?? []) fn({});
  assert.ok(timers.size >= 2, "noteTimer and searchTimer were scheduled");
  // TDF-02 The archive has already succeeded when the person leaves. A failed read must not open or notify on the closed page.
  const leaving = Promise.withResolvers<void>(), late = Promise.withResolvers<void>();
  state.selected = { id: "a", title: "A" };
  let reopened = 0;
  page.openDetail = async () => { reopened++; };
  page.post = async () => ({ item: { id: "a", archived_at: "2026-01-01" }, change_id: "left" });
  page.load = () => { leaving.resolve(); return late.promise; };
  const closing = todoBrowser.runCommand(page, archive);
  await leaving.promise;
  const loadsBefore = loads();
  host.scope.alive = false;
  controller.abort();
  for (const fn of cleanups) fn();
  late.reject(realError);
  await closing;
  assert.equal(reopened, 0);
  assert.equal(el.noteText.textContent, "saved");
  assert.equal(state.undo, null);
  assert.equal(timers.size, 0, "scope.own cleanup must clear active noteTimer, toastTimer and searchTimer");
  assert.equal(loads(), loadsBefore);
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

  class MiniEl extends EventTarget {
    hidden = false;
    disabled = false;
    isConnected = true;
    innerHTML = "";
    textContent = "";
    focused = 0;
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    classes = new Set<string>();
    children: MiniEl[] = [];
    parent: MiniEl | null = null;
    animations: Array<{ finished: Promise<void> }> = [];
    classList = {
      add: (...names: string[]) => { for (const n of names) this.classes.add(n); },
      remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
      toggle: (name: string, force?: boolean) => { const on = force ?? !this.classes.has(name); if (on) this.classes.add(name); else this.classes.delete(name); return on; },
      contains: (name: string) => this.classes.has(name),
    };
    constructor(readonly role?: string) {
      super();
      if (role) this.attrs.set("role", role);
    }
    appendChild(child: MiniEl) { child.parent = this; this.children.push(child); return child; }
    remove() {
      this.isConnected = false;
      if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
      this.parent = null;
    }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    focus() { this.focused += 1; }
    getAnimations() { return this.animations; }
    contains(other: unknown): boolean {
      let cur = other as MiniEl | null;
      while (cur) { if (cur === this) return true; cur = cur.parent; }
      return false;
    }
    matches(selector: string): boolean {
      return selector.split(",").map(s => s.trim()).some(part => {
        if (part === ":disabled") return this.disabled;
        if (part === "[aria-disabled=true]") return this.attrs.get("aria-disabled") === "true";
        if (part === "[hidden]") return this.hidden;
        if (part === "[inert]") return this.attrs.has("inert");
        if (part === '[role="listbox"]') return this.attrs.get("role") === "listbox";
        if (part === '[role="option"]') return this.attrs.get("role") === "option";
        if (part === "[data-todo-row]") return "todoRow" in this.dataset;
        if (part === "[data-todo-done]") return "todoDone" in this.dataset;
        if (part === '[data-todo-batch-action="clear"]') return this.dataset.todoBatchAction === "clear";
        const rowMatch = /^\[data-todo-row="([^"]+)"\]$/u.exec(part);
        if (rowMatch) return this.dataset.todoRow === rowMatch[1];
        return false;
      });
    }
    closest(selector: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) { if (cur.matches(selector)) return cur; cur = cur.parent; }
      return null;
    }
    querySelector(selector: string): MiniEl | null { return this.querySelectorAll(selector)[0] ?? null; }
    querySelectorAll(selector: string): MiniEl[] {
      const out: MiniEl[] = [];
      const walk = (node: MiniEl) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  const setup = (opts: { still?: boolean; onLoad?: () => Promise<void> } = {}) => {
    let alive = true;
    const controller = new AbortController();
    const rowsEl = new MiniEl("listbox");
    const row1 = new MiniEl("option");
    row1.dataset = { todoRow: "t1", todoStatus: "open" };
    const done1 = new MiniEl();
    done1.dataset = { todoDone: "t1" };
    row1.appendChild(done1);
    const row2 = new MiniEl("option");
    row2.dataset = { todoRow: "t2", todoStatus: "open" };
    const done2 = new MiniEl();
    done2.dataset = { todoDone: "t2" };
    row2.appendChild(done2);
    rowsEl.appendChild(row1);
    rowsEl.appendChild(row2);

    const batchBar = new MiniEl();
    batchBar.hidden = true;
    const clearBtn = new MiniEl();
    clearBtn.dataset = { todoBatchAction: "clear" };
    batchBar.appendChild(clearBtn);
    const bench = new MiniEl();
    bench.appendChild(rowsEl);
    bench.appendChild(batchBar);

    const reflowCalls: unknown[] = [];
    const notes: string[] = [];
    const failures: unknown[] = [];
    let loads = 0;
    let detailOpens = 0;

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
      request: async () => ({ item: { id: "t1", title: "Task 1", status: "done" }, change_id: "c1" }),
      load: async () => { loads += 1; if (opts.onLoad) await opts.onLoad(); },
      rowOf: (id: string) => (page.state as { items: { id: string }[] }).items.find(item => item.id === id),
      openDetail: async () => { detailOpens += 1; },
      showNote: (text: string) => { notes.push(text); },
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
      page, rowsEl, row1, row2, batchBar, clearBtn, reflowCalls, notes, failures,
      loads: () => loads,
      detailOpens: () => detailOpens,
      unmount() { alive = false; controller.abort(); },
    };
  };

  const drain = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>(resolve => setImmediate(resolve)); };

  {
    const s = setup({ still: true });
    let undo: { change_id?: string } | undefined;
    s.page.openDetail = async () => { throw new Error("Cannot read detail"); };
    s.page.showNote = (text: string, options: { undo?: { change_id: string } }) => { s.notes.push(text); undo = options.undo; };
    await (s.page.completeRow as (id: string) => Promise<void>)("t1");
    assert.equal(undo?.change_id, "c1");
    assert.deepEqual(s.notes, [word("todo.note.batch-refresh-failed", { result: word("todo.note.completed", { title: "Task 1" }) })]);
    assert.deepEqual(s.failures, []);
    assert.equal(s.loads(), 1);
  }

  for (const status of ["waiting", "doing", "cancelled"]) {
    const s = setup({ still: true });
    s.page.rowOf = () => ({ id: "t1", title: "Task 1", status, archived_at: null });
    s.row1.dataset.todoStatus = status;
    s.page.request = async () => { throw new Error("Write failed"); };
    await (s.page.completeRow as (id: string) => Promise<void>)("t1");
    assert.equal(s.row1.dataset.todoStatus, status);
    assert.equal(s.failures.length, 1);
    s.unmount();
  }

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
    const esc = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape", isComposing: false, keyCode: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
    Object.defineProperty(esc, "target", { value: s.clearBtn });
    s.batchBar.dispatchEvent(esc);
    assert.equal(picked.size, 0);
    assert.equal(s.batchBar.hidden, true);
    assert.equal(s.row2.focused, 1, "Escape on Todo batch bar restores focus to first picked row");

    picked.add("t1");
    (s.page.paintPicks as () => void)();
    const click = Object.assign(new Event("click", { cancelable: true }), { button: 0 });
    Object.defineProperty(click, "target", { value: s.clearBtn });
    s.batchBar.dispatchEvent(click);
    assert.equal(picked.size, 0);
    assert.equal(s.batchBar.hidden, true);
    assert.equal(s.row1.focused, 1, "Clear button click on Todo batch bar restores focus to first picked row");
  }
});
