import { pageTextForPacks } from "./fixtures/page-text-packs.js";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { publishingProject } from "./fixtures/published-object.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { assertPageWords, pagePack, pageText, promptPlaceKeys } from "./fixtures/page-text.js";
import { scanTree, workingTreeSnapshot, isProductSource } from "../scripts/gates/translations.mjs";
import { pluginDocuments } from "./fixtures/plugin-documents.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { deferredSurfaceClients, pluginMarketCards, pluginWorkbenchClientAsset, railEntries } from "@molis-ai/molis-work-app-workbench";
import {
  TODO_ACTION_PERMISSIONS,
  TODO_CLIENT_FACTORY_SCRIPT,
  createTodoPlugin,
  todoManifest,
  todoActions as actions,
  todoOrganizeActions,
} from "@molis-ai/molis-work-plugin-todo";
import { runWithLocale, homeAgentDefinitions, homeStores, type HostCompleteText, builtinMarketDirectory } from "@molis-ai/molis-work-app-local-host";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { addProjectPlugin, LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";
import { manifestProblems } from "./fixtures/declaration-manifest.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";

test("UPP-04 Todo is a plugin of each partition like any other: on the rail after Goals, listed in the market, its library in the partition and none in the Home", () => runWithLocale("zh", () => {
  assert.deepEqual(railEntries(["goals", "todo", "inbox"].map(builtinPluginUuid)).map(entry => [entry.surface, entry.label, entry.glyph]),
    [[builtinPluginUuid("goals"), "Goals", "target"], [builtinPluginUuid("todo"), "待办", "list"], [builtinPluginUuid("inbox"), "Inbox", "inbox"], ["artifacts", "成果", "package"], ["sessions", "外部会话", "history"]]);
  assert.ok(pluginMarketCards(builtinMarketDirectory()).some(entry => entry.id === todoManifest.plugin_uuid));
  assert.equal(typeof todoManifest.databases?.partition?.schema, "string");
  assert.equal(homeStores().get("todo"), undefined, "Todo keeps nothing in the Home");
}));

test("RAC-131 a project's page mounts the Todo stage once, from the Home runtime, and the client bundle still parses", { timeout: 60_000 }, async t => {
  const { request, project } = await serveHomeRuntime(t);
  const here = await project("待办页面", [builtinPluginUuid("todo")]);
  const page = await request(`/projects/${encodeURIComponent(here.project_id)}/`);
  assert.equal(page.status, 200);
  const html = pluginDocuments(await page.text()).join("\n");
  assert.equal(html.match(/data-todo="workbench"/g)?.length, 1, "the Home runtime draws Todo's stage, and nothing else draws it again");
  assert.match(html, /data-todo-quick-input/);
  assert.match(html, /data-todo-confirm/);
  const script = renderMolisWorkWorkbenchClientScript();
  assert.doesNotThrow(() => new Function(script));
  assert.doesNotThrow(() => new Function("return " + TODO_CLIENT_FACTORY_SCRIPT));
  // The page's script only knows Todo is there; Todo's own client loads when its surface opens (#150).
  const registration = deferredSurfaceClients().find(row => row.id === todoManifest.plugin_uuid);
  assert.equal(registration?.plugin_id, todoManifest.plugin_uuid);
  assert.equal(registration.bundle, todoManifest.plugin_uuid);
  const client = pluginWorkbenchClientAsset(builtinPluginUuid("todo"));
  assert.ok(client, "Todo's client is served on its own");
  assert.doesNotThrow(() => new Function(client));
  assert.match(client, /data-todo=workbench/);
  assert.doesNotMatch(TODO_CLIENT_FACTORY_SCRIPT, /window\.confirm|window\.alert|window\.prompt/);
  assert.match(TODO_CLIENT_FACTORY_SCRIPT, /data-assistant-context/);
  assert.match(TODO_CLIENT_FACTORY_SCRIPT, /isComposing/, "输入法确认候选词时按回车不提交");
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
      el: { workspace: node(), rowsEl: node() }, field: node, $: (selector: string) => selector === "[data-todo-history-summary]" ? summary : node(),
      setStatus: async (_id: string, _status: string) => assert.fail("detail handler was not installed"),
      state: { history: { items: [{ kind: "status", actor: "user", after: { status: "doing" }, at: "now" }] } },
      request: async () => ({ item: { title } }), load: async () => {}, showNote: (text: string) => notes.push(text),
      statusName: (value: string) => value === "doing" ? status : value, timeLabel: (value: string) => value,
    };
    const detail = runInNewContext(script + "\ndetail", {
      t: { text: word }, window: { addEventListener() {}, setTimeout() {} }, document: { createElement: node }, clearTimeout,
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
      value, textContent: "", innerHTML: "", className: "", hidden: false, checked: false,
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
  assert.deepEqual(rows.map(skill => [skill.ref.skill_id, skill.name]), [["todo-organize", "Organize todos"], ["todo-advance", "Advance a todo"], ["todo-find-work", "Find the work in materials"]]);
  assert.equal(rows[0]!.description, "Use when the user wants tasks extracted from mail, files, meeting notes, web pages, or current content, checks for missed tasks, or asks how an email affects plans. Present candidates for confirmation first.");
  assert.equal(rows[1]!.description, "Use when the user asks to move a specific todo forward. Clarify the next step and blockers, draft useful outputs, and propose status changes without applying them unasked.");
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
  const gone = await call("personal", "POST", `/items/${mine.item.id}/delete`, {});
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
});

test("待办整理师 and both organizing methods are registered with the Host while Todo runs, so they show in “Prompt 与 Character” and can be edited", async t => {
  // Todo's definition carries them (PG-051); the Host registers what a running definition carries.
  const { registerPluginAgentDefinitions } = await import("../apps/local-host/dist/plugin-instructions.js");
  const home = mkdtempSync(join(tmpdir(), "todo-agent-definitions-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  registerPluginAgentDefinitions(testPluginPlatformHome(home, () => undefined), createTodoPlugin(), "todo-install");
  const todo = homeAgentDefinitions(home).registrations().filter(entry => entry.owner_id === "e09bb1cc-e709-492a-a1f8-b27ed89514c8");
  assert.equal(todo.length, 1);
  assert.deepEqual(todo[0]!.roles!.map(role => [role.name, role.workspace, role.execution]), [["待办整理师", "business", "operate"]]);
  assert.deepEqual(todo[0]!.prompts!.map(prompt => prompt.prompt_id).sort(), ["todo-organizer", "todo.dates.read", "todo.organize.basic", "todo.organize.organizer"]);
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
