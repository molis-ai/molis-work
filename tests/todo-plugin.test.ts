import { assertPageWords, pagePack, pageText } from "./fixtures/page-text.js";
import { scanTree, workingTreeSnapshot, isProductSource } from "../scripts/gates/translations.mjs";
import { pluginDocuments } from "./fixtures/plugin-documents.js";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { deferredSurfaceClients, pluginMarketCards, pluginWorkbenchClientAsset, railEntries } from "@molis-ai/molis-work-app-workbench";
import {
  TODO_ACTION_PERMISSIONS,
  TODO_CLIENT_FACTORY_SCRIPT,
  TODO_PROJECT_PLUGIN_ID,
  createTodoPlugin,
  todoManifest,
  todoOrganizeActions,
} from "@molis-ai/molis-work-plugin-todo";
import { runWithLocale, homeAgentDefinitions, homeStores, type HostCompleteText, builtinMarketDirectory } from "@molis-ai/molis-work-app-local-host";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { addProjectPlugin, LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { renderMolisWorkWorkbenchClientScript } from "./workbench-renderer-fixture.js";
import { manifestProblems } from "./fixtures/declaration-manifest.js";

test("UPP-04 Todo is a plugin of each partition like any other: on the rail after Goals, listed in the market, its library in the partition and none in the Home", () => runWithLocale("zh", () => {
  assert.deepEqual(railEntries(["goals", "todo", "inbox"]).map(entry => [entry.id, entry.label, entry.glyph]),
    [["goals", "Goals", "target"], ["todo", "待办", "list"], ["inbox", "Inbox", "inbox"], ["artifacts", "成果", "package"], ["sessions", "外部会话", "history"]]);
  assert.ok(pluginMarketCards(builtinMarketDirectory()).some(entry => entry.id === TODO_PROJECT_PLUGIN_ID));
  assert.equal(todoManifest.databases?.partition?.store_name, "todo");
  assert.equal(todoManifest.databases?.home, undefined);
  assert.equal(homeStores().get("todo"), undefined, "Todo keeps nothing in the Home");
}));

test("RAC-131 a project's page mounts the Todo stage once, from the Home runtime, and the client bundle still parses with the quick-entry reader in it", { timeout: 60_000 }, async t => {
  const { request, project } = await serveHomeRuntime(t);
  const here = await project("待办页面", ["todo"]);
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
  const registration = deferredSurfaceClients().find(row => row.id === "todo");
  assert.equal(registration?.plugin_id, "e09bb1cc-e709-492a-a1f8-b27ed89514c8");
  assert.equal(registration.bundle, "todo");
  const client = pluginWorkbenchClientAsset("todo");
  assert.ok(client, "Todo's client is served on its own");
  assert.doesNotThrow(() => new Function(client));
  assert.match(client, /data-todo=workbench/);
  assert.match(TODO_CLIENT_FACTORY_SCRIPT, /大后天/, "the quick-entry reader is in the bundle");
  assert.doesNotMatch(TODO_CLIENT_FACTORY_SCRIPT, /window\.confirm|window\.alert|window\.prompt/);
  assert.match(TODO_CLIENT_FACTORY_SCRIPT, /data-assistant-context/);
  assert.match(TODO_CLIENT_FACTORY_SCRIPT, /molis:assistant-effect/);
  assert.match(TODO_CLIENT_FACTORY_SCRIPT, /isComposing/, "输入法确认候选词时按回车不提交");
});

test("RAC-130 every word the Todo page says has a stable key with both languages, and none is a Chinese key", () => {
  const scan = scanTree(workingTreeSnapshot(process.cwd()), isProductSource);
  const calls = scan.calls.filter(call => call.file === "plugins/native/todo/src/ui.ts" || call.file.startsWith("plugins/native/todo/src/browser/"));
  assert.deepEqual(calls.filter(call => /\p{Script=Han}/u.test(call.key)), [], "the gate sees no Chinese translator keys, including aliases and embedded programs");
  const used = new Set<string>(calls.map(call => call.key));
  assert.ok(used.size > 200, "the page's keys were found");
  assertPageWords("todo", used);
  const rawNames = ["取消选择", "周日", "周一", "周二", "周三", "周四", "周五", "周六", "昨天", "：", "查看", "明天", "提醒", "在等", "你", "稍后", "、", "，", "；"];
  assert.deepEqual(rawNames.filter(key => key in pagePack("todo", "en").messages), [], "raw text cannot become a Todo message key");
  assert.deepEqual(scan.problems.filter(problem => problem.includes("plugins/native/todo/")), []);
});

test("RAC-134 stable Todo words keep the formerly displayed English after the global dictionary overrides", () => {
  // Migration reference: the served EN on f8d1e5ba, including its final Object.assign(...GAP_EN).
  // These differed from TODO_EN's own values; copying that dictionary alone changed what people saw.
  const displayed = {
    "todo.status.open": "To process",
    "todo.status.doing": "Active",
    "todo.status.done": "Completed",
    "todo.field.status": "State",
    "todo.field.notes": "Description",
    "todo.action.complete": "Complete",
    "todo.review.kind-suggestion": "Recommendation",
    "todo.review.collapse": "Collapse all",
    "todo.save.unsaved": "Unsaved",
    "todo.history.created": "Create",
    "todo.view.unscheduled": "Not scheduled",
    "todo.view.review": "Waiting for your decision",
    "todo.detail.more-actions": "More",
    "todo.link.relation": "Relationships"
  };
  runWithLocale("en", () => {
    for (const [key, expected] of Object.entries(displayed)) assert.equal(pageText("en", "todo")(key), expected, key);
  });
});

test("RAC-130 the actual English Skill catalog translates Todo names and usage guidance from its declaration owner", async t => {
  const f = await serveHomeRuntime(t);
  // Todo's Skills are listed where Todo is (batch 108: a plugin of each partition).
  const here = await f.project("Skills", ["todo"]);
  const answer = await f.host.actionClient(here.reference).invoke({ ...person(SKILLS_PERMISSIONS, here.project_id), locale: "en" }, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
  const rows = answer.skills.filter(skill => skill.pack.plugin_id === todoManifest.plugin_uuid);
  assert.deepEqual(rows.map(skill => [skill.ref.skill_id, skill.name]), [["todo-organize", "Organize todos"], ["todo-advance", "Advance a todo"]]);
  assert.equal(rows[0]!.description, "Use when the user wants tasks extracted from mail, files, meeting notes, web pages, or current content, checks for missed tasks, or asks how an email affects plans. Present candidates for confirmation first.");
  assert.equal(rows[1]!.description, "Use when the user asks to move a specific todo forward. Clarify the next step and blockers, draft useful outputs, and propose status changes without applying them unasked.");
  for (const row of rows) {
    assert.equal(row.pack.title, "Todo");
    assert.ok(row.when_to_use && row.when_not_to_use, "the directory includes both usage boundaries");
    assert.doesNotMatch(row.when_to_use + row.when_not_to_use, /\p{Script=Han}/u);
  }
});

test("RAC-132 the Todo page asks the Host only through the shared request helper, and its browser code is typed", () => {
  for (const file of readdirSync("plugins/native/todo/src/browser")) {
    const source = readFileSync(join("plugins/native/todo/src/browser", file), "utf8");
    assert.doesNotMatch(source, /\bfetch\(/u, `${file} calls fetch directly`);
    assert.doesNotMatch(source, /:\s*any\b|as any\b|as unknown as|catch\s*(\([^)]*\))?\s*\{\s*\}/u, `${file} has an untyped escape or an empty catch`);
  }
  // The shared helper is the plugin SDK's `pluginRequest` (batch 06, N13), which every native page uses.
  assert.match(readFileSync("plugins/native/todo/src/browser/request.ts", "utf8"), /from "@molis-ai\/molis-work-plugin-sdk\/browser"/);
  assert.match(readFileSync("plugins/native/todo/src/browser/request.ts", "utf8"), /\bpluginRequest\(/);
  assert.match(readFileSync("plugins/native/todo/package.json", "utf8"), /tsc -p tsconfig\.browser\.json/, "the build type-checks the browser code");
});

test("HTTP routes map to the same actions; fixed paths are not read as ids; each partition's page sees its own todos", { timeout: 60_000 }, async t => {
  const { request, project, personal } = await serveHomeRuntime(t);
  const here = await project("待办项目", ["todo"]), mineSpace = await personal(["todo"]);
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

  const second = (await call("project", "POST", "/items", { title: "项目的另一件事" })).body as { item: { id: string } };
  const batch = await call("project", "POST", "/batch", { ids: [ours.item.id, second.item.id], change: { status: "done" } });
  assert.equal(batch.status, 200, JSON.stringify(batch.body));
  const undone = await call("project", "POST", "/revert", { batch_id: (batch.body as { batch_id: string }).batch_id });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(((await call("project", "GET", `/items/${ours.item.id}`)).body as { item: { status: string } }).item.status, "open");

  const current = await call("personal", "POST", `/items/${mine.item.id}`, { title: "改过一次", expected_revision: 1 });
  assert.equal(current.status, 200, "a write from the revision it read goes through");
  const conflict = await call("personal", "POST", `/items/${mine.item.id}`, { title: "更旧的版本", expected_revision: 1 });
  assert.equal(conflict.status, 409);
  assert.equal((conflict.body as { code: string }).code, "todo.conflict");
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
  registerPluginAgentDefinitions({ directory: home, completeText: () => undefined, stores: homeStores() }, createTodoPlugin(), "todo-install");
  const todo = homeAgentDefinitions(home).registrations().filter(entry => entry.owner_id === "e09bb1cc-e709-492a-a1f8-b27ed89514c8");
  assert.equal(todo.length, 1);
  assert.deepEqual(todo[0]!.roles!.map(role => [role.name, role.workspace, role.execution]), [["待办整理师", "business", "operate"]]);
  assert.deepEqual(todo[0]!.prompts!.map(prompt => prompt.prompt_id).sort(), ["todo-organizer", "todo.organize.basic", "todo.organize.organizer"]);
  // “整理待办” is offered to other Agents (the Assistant, 待办整理师 as a Character) with business tools only.
  assert.deepEqual(todo[0]!.methods!.map(method => [method.skill_id, method.version, method.tools]), [
    ["todo-organize", 2, ["find-capabilities", "read-capability", "change-capability", "ask-user"]],
    ["todo-advance", 2, ["find-capabilities", "read-capability", "change-capability", "ask-user"]],
  ]);
  assert.match(todo[0]!.methods![1]!.body, /状态不擅改/u);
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
    const here = await project("整理待办", ["todo"]);
    const base = `/projects/${encodeURIComponent(here.project_id)}/api/plugins/${todoManifest.plugin_uuid}`, abort = new AbortController();
    const outcome = host.actionClient(here.reference).invoke({ ...person([...TODO_ACTION_PERMISSIONS], here.project_id), signal: abort.signal }, todoOrganizeActions.extract, { materials: [MAIL] })
      .then(() => "ok", (error: { code?: string }) => error.code ?? "failed");
    await entered.promise;
    if (invalidation === "cancel") abort.abort();
    // A partition plugin is turned off where it runs by taking it out of that partition (its data stays).
    const web = new LocalHostHttpClient({ origin, controlToken: token });
    if (invalidation === "disable") await web.delete(`/api/settings/projects/${encodeURIComponent(here.project_id)}/plugins`, { plugin_id: "todo", expected_revision: await projectPluginRevision(web, here.project_id) });
    release.resolve();
    const settled = await outcome;
    if (invalidation === "disable") await addProjectPlugin(web, here.project_id, "todo");
    const batches = (await (await request(`${base}/organize?status=all`)).json() as { batches: unknown[] }).batches;
    if (invalidation === "none") { assert.equal(settled, "ok"); assert.equal(batches.length, 1, "the model's answer is a valid result"); }
    else { assert.notEqual(settled, "ok", invalidation); assert.deepEqual(batches, [], `${invalidation}: no result is saved`); }
  });
}
