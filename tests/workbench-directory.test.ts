import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { ActionError, defineFragmentOffersAction, FRAGMENT_ANY_OBJECT } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { renderTextDirectory } from "@molis-ai/molis-work-design-system/workspace-frame";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { bindDirectoryListHandler, directoryList, titleDirectory, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { attachmentFilesByOwner } from "@molis-ai/molis-work-service-materials";
import { handleWorkbenchDirectoryHttp, type WorkbenchDirectoryGroup } from "../apps/local-host/dist/web-project-platform-routes.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codeBundle, PACKAGE_PLUGIN_ID, withStage } from "./fixtures/code-package.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { MiniElement } from "./fixtures/mini-element.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const rows = (...ids: string[]) => ids.map(id => ({ id, title: id }));

test("the directory highlights the match in the original title even when earlier letters expand", () => {
  const render = (query: string, title: string) => renderTextDirectory({
    label: "Items", top: [], groups: [{
      label: "Plans", icon: "search", controls: {
        owner: "plan", tools: { search: "Find" }, query, selected: new Map(),
        filterLabel: "Filter", clearLabel: "Clear", closeLabel: "Close",
      },
      rows: [{ label: title, as: "heading" }, { label: title }],
    }],
  });
  for (const [term, title, shown] of [
    ["  dRaFt ", "İstanbul draft", "İstanbul <mark>draft</mark>"],
    ["📄", "İ📄draft", "İ<mark>📄</mark>draft"],
    ["İ", "i\u0307 & <next>", "<mark>i\u0307</mark> &amp; &lt;next&gt;"],
    ["draft", "明日 Draft", "明日 <mark>Draft</mark>"],
  ] as const) {
    const html = render(term, title);
    assert.ok(html.includes("<span>" + shown + "</span>"), title);
    assert.ok(html.includes(">" + shown + "</p>"), title);
  }
  assert.ok(!render("missing", "İ📄draft").includes("<mark>"));
});

test("a directory keeps the plugin's order, stops where its room ends and says how many rows are left", () => {
  assert.deepEqual(directoryList([{ rows: rows("a", "b") }, { title: "Folder", rows: rows("c", "d") }, { title: "Last", rows: rows("e") }], 3),
    { sections: [{ rows: rows("a", "b") }, { title: "Folder", rows: rows("c") }], more: 2 });
  assert.deepEqual(directoryList([{ title: "Empty", rows: [] }], 10), { sections: [], more: 0 }, "a section without rows leaves no heading");
});

test("the full title directory matches before counting and paging across sections", () => {
  const source = [{ rows: rows(...Array.from({ length: 65 }, (_, i) => "Earlier " + i)) },
    { title: "One", rows: [{ id: "a", title: "Plan", state: "waiting" as const }, { id: "b", title: "PLAN", state: "running" as const }] },
    { title: "Two", rows: [{ id: "c", title: "Next plan", state: "waiting" as const }] }];
  const query = { limit: 1, search: " pLan ", filters: [{ id: "state", value: "waiting" }] };
  const first = titleDirectory(source, query, { states: ["waiting"] });
  assert.deepEqual(first.sections, [{ title: "One", rows: [{ id: "a", title: "Plan", state: "waiting" }] }]);
  assert.equal(first.more, 1);
  const rest = titleDirectory(source, { ...query, offset: 1 }, { states: ["waiting"] });
  assert.deepEqual(rest.sections, [source[2]]);
  assert.equal(rest.more, 0);
  const empty = titleDirectory(source, { ...query, search: "missing" }, { states: ["waiting"] });
  assert.deepEqual(empty.sections, []);
  assert.equal(empty.more, 0);
  assert.deepEqual(empty.tools, first.tools);
  assert.equal(titleDirectory(source, { limit: 60 }).more, 8);
});

test("the title directory uses shared labels for search and each state, in the requested order", () => {
  const tools = titleDirectory([], { limit: 1 }, { states: ["running", "waiting"] }).tools!;
  const filter = tools.filters![0]!;
  assert.deepEqual(filter.choices.map(choice => choice.value), ["all", "running", "waiting"]);
  const controls = [tools.search!, filter.label, ...filter.choices.map(choice => choice.label)];
  for (const locale of ["zh", "en", "ja"]) {
    const pack = shippedPagePack("workbench", locale);
    const labels = controls.map(ref => {
      assert.ok("key" in ref && ref.key.startsWith("common.directory-list."));
      const label = pack.messages[ref.key];
      assert.ok(typeof label === "string" && label.trim(), locale + " " + ref.key);
      return label;
    });
    assert.equal(new Set(labels).size, controls.length);
  }
});

test("a directory is the person's own read with the platform's types and schemas", () => {
  const list = defineDirectoryListAction("notes.directory.list", ["notes:read"]);
  assert.deepEqual(inspectActionDeclarations([list], undefined), []);
  for (const action of [{ ...list.action, effect: "local_write" as const }, { ...list.action, audiences: ["agent" as const] }, { ...list.action, output_schema: { type: "object" } }]) {
    assert.ok(inspectActionDeclarations([{ ...list, action }], undefined).some(problem => problem.includes("directory protocol v1")), JSON.stringify(Object.keys(action)));
  }
});

test("each official native page answers a directory search even when the project has no items", { timeout: 180_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const plugins = PAGE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid);
  assert.ok(plugins.length);
  const project = await home.project("Native directories", plugins);
  const reply = await home.request(`/projects/${project.project_id}/api/directory/list`, { method: "POST",
    body: { plugins, limit: 2, queries: plugins.map(plugin => ({ plugin, search: "directory-no-such-object" })) } });
  assert.ok(reply.ok, await reply.clone().text());
  const { groups } = await reply.json() as { groups: WorkbenchDirectoryGroup[] };
  for (const { manifest, package_name } of PAGE_REGISTRATIONS) {
    const group = groups.find(item => item.plugin === manifest.plugin_uuid);
    assert.ok(group && !("unreadable" in group) && !group.partial, package_name + " answered the whole query");
    assert.ok(group.tools?.page && group.tools.search?.trim(), package_name + " offers search and a full list");
    assert.deepEqual([group.sections, group.more], [[], 0], package_name + " has no matches");
  }
});

test("the workbench asks only the plugins in front, draws folders as sections and omits an inactive plugin", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t), pages = builtinPluginUuid("pages"), diff = builtinPluginUuid("diff");
  const project = await home.project("Directory", [pages]);
  const at = `/projects/${project.project_id}`, post = async <T>(path: string, body: unknown): Promise<T> => {
    const reply = await home.request(at + path, { method: "POST", body });
    assert.ok(reply.ok, `${path} ${reply.status} ${await reply.clone().text()}`);
    return await reply.json() as T;
  };
  const make = (title: string, folder_id?: string) => post<{ document: { id: string } }>(`/api/plugins/${pages}/pages`, { title, markdown: "x", ...(folder_id ? { folder_id } : {}) });
  await make("Loose");
  const { folder } = await post<{ folder: { id: string } }>(`/api/plugins/${pages}/pages/folders`, { title: "Venue" });
  await make("Gate", folder.id);
  const read = (plugins: string[], limit?: number) => post<{ groups: unknown[] }>("/api/directory/list", { plugins, ...(limit ? { limit } : {}) });
  const { groups } = await read([pages, diff]) as { groups: Array<{ plugin: string; sections: Array<{ title?: string; rows: Array<{ title: string; kind?: string }> }>; more: number }> };
  assert.equal(groups[0]!.sections[0]!.rows[0]!.kind, "pages_document", "a row names what it is, for what the platform does with an object");
  assert.deepEqual(groups.map(group => [group.plugin, group.more, group.sections.map(section => [section.title, section.rows.map(row => row.title)])]),
    [[pages, 0, [[undefined, ["Loose"]], ["Venue", ["Gate"]]]]]);
  assert.equal(((await read([pages], 1)).groups[0] as { more: number }).more, 1);
  const results = await post<{ groups: WorkbenchDirectoryGroup[] }>(
    "/api/directory/list", { plugins: [pages], limit: 1, queries: [{ plugin: pages, search: "gAtE" }] });
  const hit = results.groups[0];
  assert.ok(hit && !("unreadable" in hit) && hit.tools?.search?.trim());
  assert.deepEqual(hit.sections.map(section => [section.title, section.rows.map(row => row.title)]), [["Venue", ["Gate"]]]);
  assert.deepEqual((await read([])).groups, [], "nothing in front, nothing asked");
});

test("the platform's own pages answer under the ids the shell names them by", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t), project = await home.project("Platform pages");
  const at = `/projects/${project.project_id}`, post = async <T>(path: string, body: unknown): Promise<T> => {
    const reply = await home.request(at + path, { method: "POST", body });
    assert.ok(reply.ok, `${path} ${reply.status} ${await reply.clone().text()}`);
    return await reply.json() as T;
  };
  const { version_uuid } = await post<{ version_uuid: string }>("/api/artifacts/import", { source: "file", filename: "Brief.md", content: "kept" });
  const { groups } = await post<{ groups: Array<{ plugin: string; sections: Array<{ rows: Array<{ id: string; title: string }> }>; more: number }> }>(
    "/api/directory/list", { plugins: ["artifacts", "sessions"] });
  // A row opens the version the way a search hit does; Sessions with no source connected lists nothing and says so by an empty group.
  assert.deepEqual(groups.map(group => [group.plugin, group.more, group.sections.flatMap(section => section.rows)]),
    [["artifacts", 0, [{ id: `/artifacts/versions/${version_uuid}`, title: "Brief" }]], ["sessions", 0, []]]);
});

test("workbench-directory-http returns localized 405 without hardcoded Chinese and routes ActionError through sendLocalWebRefusal", async t => {
  const source = defineDirectoryListAction("notes.directory.list", []);
  const first = { id: "a", title: "One", view: "notes" };
  const handler = bindDirectoryListHandler(source, () => ({ sections: [{ rows: [first, ...rows("Two")] }], partial: true }));
  const id = PACKAGE_PLUGIN_ID;
  const { boundActions } = createIsolatedPluginHarness({ plugins: [{
    id, actions: [{ ...source, provider: { kind: "plugin", plugin_id: id, provider_id: id, title: "Notes" }, availability: { available: true } }],
    invoke: (_reference, input, caller) => handler.handle({ ...caller, beforeEffect: async () => {} }, input),
  }] });
  let throwError: unknown = null;
  const server = createServer((req, res) => {
    const locale = req.headers["accept-language"] === "en" ? "en" : "zh";
    void runWithLocale(locale, () => handleWorkbenchDirectoryHttp(
      req, res, new URL(req.url!, "http://127.0.0.1"),
      () => ({ ...boundActions, discover: async (...args) => {
        if (throwError) throw throwError;
        return boundActions.discover(...args);
      } }),
      async () => null,
    ));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/api/directory/list`;

  const en405 = await fetch(url, { method: "GET", headers: { "accept-language": "en" } });
  assert.equal(en405.status, 405);
  const enBody = await en405.json() as { error: string };
  assert.ok(enBody.error && !/[\u4e00-\u9fff]/u.test(enBody.error), `405 in en must not contain hardcoded Chinese: ${enBody.error}`);

  const zh405 = await fetch(url, { method: "GET", headers: { "accept-language": "zh" } });
  assert.equal(zh405.status, 405);
  const zhBody = await zh405.json() as { error: string };
  assert.notEqual(zhBody.error, enBody.error);

  await t.test("a plain group can report a partial read through the SDK and Host even when clipped", async () => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ plugins: [id], limit: 1 }) });
    assert.deepEqual(await response.json(), { groups: [{ plugin: id, sections: [{ rows: [first] }], more: 1, partial: true }] });
  });

  throwError = new ActionError("actions.forbidden", "Directory access denied", { text_key: "common.error.forbidden" });
  const refused = await fetch(url, { method: "POST", headers: { "accept-language": "en", "content-type": "application/json" }, body: JSON.stringify({ plugins: ["pages"] }) });
  assert.equal(refused.status, 403);
  const refusedBody = await refused.json() as { code: string; error: string };
  assert.equal(refusedBody.code, "actions.forbidden");
  assert.ok(refusedBody.error && !/[\u4e00-\u9fff]/u.test(refusedBody.error));
});

function directoryReader(view?: string) {
  class DirectoryElement extends EventTarget {}
  const list = Object.assign(new DirectoryElement(), {
    innerHTML: "", dataset: {}, querySelector: () => null, querySelectorAll: () => [],
    closest: () => null, toggleAttribute() {}, contains: (node: { dataset: Record<string, string> }) => Boolean(node.dataset.directoryRow),
  });
  const document = Object.assign(new EventTarget(), {
    activeElement: null, body: { dataset: {} }, documentElement: {}, querySelectorAll: () => [],
    querySelector: (s: string) => s === "[data-directory-list]" ? list : s.startsWith("meta[name=\"molis-work-page-session") ? { content: "a.b.session" } : null,
  });
  const window = Object.assign(new EventTarget(), { document, setTimeout, clearTimeout });
  type Query = { search?: string; opened?: string; filters?: { id: string; value: string }[] };
  const requests: Array<{ query: Query; reply(...ids: string[]): Promise<void>; partial(...ids: string[]): Promise<void> }> = [];
  const controls = { search: "Find", filters: [{ id: "status", label: "Status",
    choices: [{ value: "all", label: "All" }, { value: "unread", label: "Unread" }] }] };
  const realm = createContext({
    window, document, Node: EventTarget, Element: DirectoryElement, HTMLElement: DirectoryElement,
    AbortController, setTimeout, clearTimeout, CSS: { escape: String },
    addEventListener: window.addEventListener.bind(window), BroadcastChannel: class { postMessage() {} },
    navigator: { locks: { request: () => new Promise(() => {}) } },
    molisWorkRequest: (_url: string, { body }: { body: { queries: Query[] } }) => {
      const request = Promise.withResolvers<{ groups: unknown[] }>();
      const answer = async (ids: string[], partial: boolean) => {
        request.resolve({ groups: [{ plugin: "notes", tools: controls, sections: [{ rows: rows(...ids).map(row => view ? { ...row, view } : row) }], more: 0, partial }] });
        await new Promise<void>(resolve => setImmediate(resolve));
      };
      requests.push({ query: body.queries[0]!, reply: (...ids) => answer(ids, false), partial: (...ids) => answer(ids, true) });
      return request.promise;
    },
  });
  runInContext(pageTextScriptForPacks("en", [shippedPagePack("workbench", "en")]), realm);
  const dir = browserModule("shell/directory", realm);
  let item: string | null = null;
  const opened: string[] = [];
  const destinations: [string, string | undefined, string][] = [];
  const visit = (id: string | null) => { item = id; document.dispatchEvent(new Event("molis-work:place-changed")); };
  const handle = dir.mountDirectory({
    route: (path: string) => path, workspace: { dataset: {} }, treePane: { dataset: { desktopDirectory: "root" } },
    tabWorkspace: {
      front: () => ({ plugin: "notes", item }), homeName: () => "Home", shownPlugins: () => ["notes"],
      openItem: (_plugin: string, id: string, _title: string, target?: string) => {
        destinations.push([id, target, "here"]);
        opened.push(id); visit(id);
      },
      openBeside: (_plugin: string, id: string, _title: string, target?: string) => destinations.push([id, target, "beside"]),
      openBehind: (_plugin: string, id: string, _title: string, _pane?: string, target?: string) => destinations.push([id, target, "behind"]),
      dragFromDirectory: (_event: unknown, _node: unknown, row: { itemId: string; view?: string }) => destinations.push([row.itemId, row.view, "drag"]),
    },
  }, () => null);
  const send = (type: string, dataset: Record<string, string>, value = "", keys = {}) => {
    const target = Object.assign(new DirectoryElement(), {
      dataset, value, hasAttribute: (name: string) => name === "data-dir-query" && "dirQuery" in dataset,
      closest: (s: string): unknown => s === "button" ? target : s === "[data-dir-owner]" && !dataset.directoryRow && !dataset.directoryRetry ? { dataset: { dirOwner: "notes" } } : null,
    });
    const event = Object.assign(new Event(type, { cancelable: true }), keys);
    Object.defineProperty(event, "target", { value: target });
    if (type === "click" || type.startsWith("pointer")) window.dispatchEvent(event);
    list.dispatchEvent(event);
    return event;
  };
  handle.refresh();
  return { list, requests, visit, send, opened, destinations, refresh: () => handle.refresh(true) };
}

test("JPRV-07 a directory row keeps its destination view through each way of opening it", async () => {
  for (const view of ["notes", undefined]) {
    const { list, requests, destinations, send } = directoryReader(view);
    await requests.shift()!.reply("One");
    const button = list.innerHTML.split("<button").find(part => part.includes('data-directory-row="One"'));
    assert.ok(button);
    const row = Object.fromEntries([...button.matchAll(/data-directory-(\w+)="([^"]+)"/g)].map(([, key, value]) =>
      ["directory" + key![0]!.toUpperCase() + key!.slice(1), value!]));
    send("pointerdown", row);
    send("pointerup", row);
    send("click", row);
    send("click", row, "", { altKey: true });
    send("auxclick", row, "", { button: 1 });
    assert.deepEqual(destinations, ["drag", "here", "beside", "behind"].map(how => ["One", view, how]));
  }
});

// DGT-01
test("partial directory reads keep available rows, withhold counts and retry the same filter", async () => {
  const text = pageTextForPacks("en", [shippedPagePack("workbench", "en")]);
  const partialLabel = text("workbench.directory.partial");
  const noMatchLabel = text("workbench.directory.no-match");
  const oneResult = text("workbench.directory.count", { n: 1 });
  const twoResults = text("workbench.directory.count", { n: 2 });
  const { list, requests, send } = directoryReader();
  await requests.shift()!.reply("One", "Two");
  send("click", { dirFilter: "status", dirValue: "unread" });
  const filtered = requests.shift()!;
  await filtered.partial("One");
  assert.ok(list.innerHTML.includes("One") && !list.innerHTML.includes("Two"));
  assert.ok(list.innerHTML.includes(partialLabel) && !list.innerHTML.includes(oneResult));
  send("click", { directoryRetry: "notes" });
  const retry = requests.shift()!;
  assert.deepEqual(retry.query, filtered.query);
  await retry.partial();
  assert.ok(list.innerHTML.includes(partialLabel) && !list.innerHTML.includes(noMatchLabel));
  send("click", { directoryRetry: "notes" });
  await requests.shift()!.reply("One", "Two");
  assert.ok(list.innerHTML.includes(twoResults) && !list.innerHTML.includes(partialLabel));
});

test("an opened result belongs only to the displayed filter and expires on leaving, even during a refresh", async () => {
  const { list, requests, visit, send, opened, refresh } = directoryReader();
  await requests.shift()!.reply("Already read", "New note", "Other");
  send("click", { dirFilter: "status", dirValue: "unread" });
  assert.ok(!list.innerHTML.includes("3 results"), "the pending filter must not show the previous answer's count");
  const filtered = requests.shift()!;
  send("click", { directoryPlugin: "notes", directoryRow: "Already read" });
  await filtered.reply("New note", "Other");
  assert.ok(list.innerHTML.includes("2 results"), "the count now belongs to the unread results");
  assert.ok(!list.innerHTML.includes("Already read"));
  send("click", { directoryPlugin: "notes", directoryRow: "New note" });
  assert.deepEqual(opened, ["Already read", "New note"]);
  refresh();
  const reading = requests.shift()!;
  assert.equal(reading.query.opened, "New note");
  await reading.reply("New note", "Other");
  send("click", { dirFilter: "status", dirValue: "unread" });
  const repeated = requests.shift()!;
  assert.equal(repeated.query.opened, "New note");
  visit(null);
  await repeated.reply("New note", "Other");
  const latest = requests.shift()!;
  assert.equal(latest.query.opened, undefined);
  await latest.reply("Other");
  assert.ok(list.innerHTML.includes("Other") && !list.innerHTML.includes("New note"));
  visit("New note");
  refresh();
  assert.equal(requests.shift()!.query.opened, undefined);
});

test("a row held under the pointer while filtered results arrive cannot become a retained match", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { list, requests, send, refresh } = directoryReader();
  await requests.shift()!.reply("Read earlier", "New note");
  send("click", { dirFilter: "status", dirValue: "unread" });
  const previous = { directoryPlugin: "notes", directoryRow: "Read earlier" };
  send("pointerdown", previous);
  await requests.shift()!.reply("New note");
  assert.ok(list.innerHTML.includes("Read earlier"), "the pressed row stays in place until release");
  send("pointerup", previous, "", { pointerType: "mouse" });
  send("click", previous);
  t.mock.timers.runAll();
  assert.ok(!list.innerHTML.includes("Read earlier"));
  refresh();
  assert.equal(requests.shift()!.query.opened, undefined);
});

test("cancelling a directory press releases the pending redraw without opening a result", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { list, requests, send, opened, refresh } = directoryReader();
  await requests.shift()!.reply("Previous");
  const row = { directoryPlugin: "notes", directoryRow: "Previous" };
  send("pointerdown", row);
  refresh();
  await requests.shift()!.reply("Updated");
  assert.ok(list.innerHTML.includes("Previous") && !list.innerHTML.includes("Updated"));
  send("pointercancel", row);
  t.mock.timers.runAll();
  assert.ok(list.innerHTML.includes("Updated") && !list.innerHTML.includes("Previous"));
  assert.deepEqual(opened, []);
  refresh();
  assert.equal(requests.shift()!.query.opened, undefined);
});

test("directory refresh waits for committed IME text and candidate confirmation does not open a row", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { requests, send, refresh } = directoryReader();
  await requests.shift()!.reply("First");
  send("click", { dirSearch: "" });
  const input = { dirQuery: "" };
  send("compositionstart", input);
  send("input", input, "ni");
  refresh();
  assert.equal(requests.length, 0);
  send("compositionend", input, "你");
  const enter = send("keydown", input, "你", { key: "Enter", keyCode: 229, isComposing: false });
  assert.equal(enter.defaultPrevented, false);
  assert.equal(requests.length, 0);
  t.mock.timers.runAll();
  assert.equal(requests.shift()!.query.search, "你");
});

test("#3329 floating directory reopen keeps stagger without synchronous data-redrawn, and leaving Settings refreshes after closed invalidation", async () => {
  let viewportWidth = 700;
  let activeSurface = "pages";
  const rowsByPlugin: Record<string, Array<{ id: string; title: string }>> = {
    pages: [{ id: "p1", title: "Page One" }],
    todo: [{ id: "t1", title: "Task One" }],
  };
  const workspace = new MiniElement("main"), treePane = new MiniElement("aside"), list = new MiniElement("div");
  Object.assign(workspace.dataset, { mobileView: "document", directory: "closed" });
  Object.assign(workspace.style, { getPropertyValue: () => "" });
  treePane.dataset.desktopDirectory = "root";
  list.dataset.directoryList = "";
  const body = new MiniElement("body"), toggle = new MiniElement("button");
  body.className = "immersive-workbench";
  body.dataset.projectId = "proj-1";
  toggle.dataset.directoryToggle = "";
  treePane.append(list);
  workspace.append(treePane, toggle);
  body.append(workspace);
  for (const attr of ["data-plugin-stage", "data-directory-dismiss"]) {
    const node = new MiniElement("div");
    node.setAttribute(attr, "");
    workspace.append(node);
  }
  const doc = Object.assign(new EventTarget(), {
    body, activeElement: body,
    querySelector: (sel: string) => sel === 'meta[name="molis-work-page-session"]' ? { content: "a.b." + "x".repeat(40) } : body.querySelector(sel),
    querySelectorAll: () => [], getElementById: () => null,
  });
  toggle.focus = () => { doc.activeElement = toggle; };
  let shellFrameHandler: ((frame: { kind: string; seq: number; plugin_uuid?: string }) => void) | undefined;
  const pendingReads: Array<{ plugins: string[]; resolve(): void }> = [];
  async function finishRead() {
    const read = pendingReads.shift()!;
    assert.deepEqual(Array.from(read.plugins), [activeSurface]);
    read.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  const win = Object.assign(new EventTarget(), {
    document: doc,
    Event,
    CustomEvent,
    AbortController,
    HTMLElement: MiniElement,
    navigator: { locks: { request: () => new Promise(() => {}) } },
    CSS: { escape: (s: string) => s },
    localStorage: { map: new Map<string, string>(), getItem(k: string) { return this.map.get(k) ?? null; }, setItem(k: string, v: string) { this.map.set(k, v); }, removeItem(k: string) { this.map.delete(k); } },
    requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
    setTimeout, clearTimeout,
    ResizeObserver: class { observe() {} },
    t: { text: pageTextForPacks("en", [shippedPagePack("workbench", "en")]) },
    molisWorkRequest: (_path: string, { body: reqBody }: { body: { plugins: string[] } }) => {
      const p = Promise.withResolvers<{ groups: unknown[] }>();
      pendingReads.push({
        plugins: reqBody.plugins,
        resolve: () => p.resolve({
          groups: reqBody.plugins
            .filter(id => Object.hasOwn(rowsByPlugin, id))
            .map(id => ({ plugin: id, tools: { search: "Find" }, sections: [{ rows: rowsByPlugin[id]! }], more: 0 })),
        }),
      });
      return p.promise;
    },
  });
  const winGlobals = {
    ...win,
    window: win,
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
    dispatchEvent: win.dispatchEvent.bind(win),
    get innerWidth() { return viewportWidth; },
  };
  const dirMod = browserModule("shell/directory", {
    ...winGlobals,
    BroadcastChannel: class {
      set onmessage(fn: (event: { data: { id: string; frame: { kind: string; seq: number; plugin_uuid?: string } } }) => void) {
        shellFrameHandler = frame => fn({ data: { id: "epoch1:" + frame.seq, frame } });
      }
      postMessage() {}
      close() {}
    },
  });
  const navMod = browserModule("shell/immersive-navigation", winGlobals);

  let dirHandle!: { refresh(again?: boolean): void };
  const nav = navMod.createImmersiveNavigation({
    workspace,
    treePane,
    canonicalSurface: (s: string) => s,
    getSurface: () => activeSurface,
    setMobileView: (v: string) => { workspace.dataset.mobileView = v; nav.syncPresence(); },
    saveUiState() {},
    directoryShown: () => dirHandle.refresh(true),
  });
  dirHandle = dirMod.mountDirectoryList({
    route: (p: string) => p,
    open: () => workspace.dataset.directory !== "closed" && treePane.dataset.desktopDirectory === "root",
    places: () => ({
      home: { surface: "home", name: "Home" },
      personal: [],
      groups: [{ surface: activeSurface, name: activeSurface }],
    }),
    front: () => ({ plugin: activeSurface, item: null }),
    openPlace() {},
    openRow() {},
    chosen() {},
  }, () => null);

  // 1. Narrow screen: open floating directory on "pages", let read complete, close, switch to "todo", reopen.
  nav.showDirectory();
  assert.equal(workspace.dataset.directory, "over");
  assert.equal(list.hasAttribute("data-redrawn"), false, "first open has no data-redrawn so stagger plays");
  await finishRead();
  assert.equal(list.hasAttribute("data-redrawn"), true, "async redraw while already floating sets data-redrawn");

  list.querySelector("[data-dir-search]")!.click();
  const input = list.querySelector("[data-dir-query]")!;
  assert.ok(input);
  doc.activeElement = input;
  const escape = (ime = {}) => doc.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }, ime));
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.ok(escape(ime), "the input method can dismiss its candidate");
    assert.equal(workspace.dataset.directory, "over");
    assert.equal(doc.activeElement, input);
    assert.ok(input.isConnected);
  }
  list.querySelector("[data-dir-close]")!.click();
  doc.activeElement = list;
  assert.equal(escape(), false);
  assert.equal(doc.activeElement, toggle);
  assert.equal(workspace.dataset.directory, "closed");
  activeSurface = "todo";
  nav.showDirectory();
  assert.equal(workspace.dataset.directory, "over");
  assert.equal(list.hasAttribute("data-redrawn"), false, "reopening on another page must NOT synchronously re-add data-redrawn");
  assert.equal(list.hasAttribute("data-directory-opening"), false, "temporary opening marker cleaned up after synchronous draw");
  await finishRead();
  assert.equal(list.hasAttribute("data-redrawn"), true, "async rows arriving after reopen set data-redrawn");

  // 2. Wide desktop: directory open on "todo", enter project-settings, revoke "todo" via plugins-changed, leave settings.
  nav.hideDirectory();
  viewportWidth = 1440;
  nav.showDirectory();
  assert.equal(workspace.dataset.directory, "open");
  await finishRead();
  assert.ok(list.innerHTML.includes("Task One"));

  // Enter Settings cover: directory stays "open" in margin while treePane switches to project-settings (host.open() === false).
  treePane.dataset.desktopDirectory = "project-settings";
  nav.sync();
  assert.equal(list.hidden, true);
  assert.equal(workspace.dataset.directory, "open");

  // Revoke "todo" while Settings covers workbench (both plugins-changed and SSE invalidate tested).
  delete rowsByPlugin.todo;
  doc.dispatchEvent(new CustomEvent("molis-work:plugins-changed"));
  assert.equal(pendingReads.length, 0, "closed/covered directory does not fetch while Settings is open");

  // Leave Settings: directory must refresh immediately and must not show the revoked row.
  treePane.dataset.desktopDirectory = "root";
  nav.sync();
  assert.equal(list.hidden, false);
  assert.equal(list.innerHTML.includes("Task One"), false, "revoked row cleared from known cache before refresh finishes");
  assert.equal(pendingReads.length, 1, "leaving Settings triggers a fresh directory read");
  await finishRead();
  assert.equal(list.innerHTML.includes("Task One"), false, "revoked plugin rows do not persist after leaving Settings");

  // Also verify SSE invalidate while covered clears cached rows for that plugin.
  rowsByPlugin.todo = [{ id: "t2", title: "Task Two" }];
  dirHandle.refresh(true);
  await finishRead();
  assert.ok(list.innerHTML.includes("Task Two"));
  treePane.dataset.desktopDirectory = "project-settings";
  nav.sync();
  rowsByPlugin.todo = [{ id: "t3", title: "Task Three" }];
  assert.ok(shellFrameHandler, "shell event stream BroadcastChannel subscribed");
  shellFrameHandler({ kind: "invalidate", seq: 1, plugin_uuid: "todo" });
  treePane.dataset.desktopDirectory = "root";
  nav.sync();
  assert.equal(list.innerHTML.includes("Task Two"), false, "SSE invalidate while covered drops stale rows for that plugin");
  assert.equal(pendingReads.length, 1);
  await finishRead();
  assert.ok(list.innerHTML.includes("Task Three"));
});

test("R1 external-plugin parity: disabled external installed plugin stays in Market category and Quick Note directory on personal and project pages", { timeout: 180_000 }, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  await h.install(codeBundle(undefined, (files, manifest) => {
    withStage(files, manifest);
    files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!.replace(
      "    ] };",
      `      { capability_id: "fixture.notes.prepare", version: 1, handle: () => ({ offers: [] }) },
      { capability_id: "fixture.notes.undo", version: 1, handle: () => true },
      { capability_id: "fixture.notes.jot", version: 1, handle: () => ({ id: "1" }) },
    ] };`,
    );
    return {
      ...manifest,
      summary: "Keep quick notes.",
      market: { category: "write" },
      actions: [
        ...(manifest.actions ?? []),
        defineFragmentOffersAction("fixture.notes.prepare", [FRAGMENT_ANY_OBJECT], "Keep note", [], []),
        {
          capability_id: "fixture.notes.undo",
          operation: "command",
          action: {
            local_id: "notes.undo",
            title: "Undo note",
            description: "Remove a created note.",
            kind: "operation",
            effect: "local_write",
            scope: "project",
            audiences: ["user"],
            permissions: [],
            subject_kinds: ["note"],
            input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
            output_schema: { type: "boolean" },
          },
        },
        {
          capability_id: "fixture.notes.jot",
          operation: "command",
          action: {
            local_id: "notes.jot",
            title: "Keep note",
            description: "Keep a sentence as a note.",
            kind: "operation",
            effect: "local_write",
            scope: "project",
            audiences: ["user"],
            permissions: [],
            subject_kinds: ["note"],
            input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
            output_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
            undo: { capability_id: "fixture.notes.undo", input: { id: "id" } },
            intake: {
              intake_id: "jot.note",
              item_kind: "note",
              title: "Note",
              verb: "Keep note",
              describe: "Keep a quick note",
              examples: ["Remember this"],
              prepare: { capability_id: "fixture.notes.prepare" },
            },
          },
        },
      ],
    };
  }));
  // Disable in the project too (and never enabled in personal space): both pages must still list it in Market & Quick Note directory.
  await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
  const server = await serveTestHost(t, { home: h.home, host: h.host });

  const writeCategoryTitle = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")])("workbench.immersive-shell.category-write");
  for (const pagePath of ["/projects/personal/", `/projects/${h.reference.project_id}/`]) {
    const response = await fetch(server.origin + pagePath, { headers: { "accept-language": "zh" } });
    assert.equal(response.status, 200, pagePath);
    const html = await response.text();
    const match = /<script type="application\/json" data-plugin-directory>([\s\S]*?)<\/script>/u.exec(html);
    assert.ok(match, `${pagePath} renders plugin directory JSON`);
    const directory = JSON.parse(match[1]!) as Array<{ id: string; sentence_intake?: string }>;
    const entry = directory.find(item => item.id === PACKAGE_PLUGIN_ID);
    assert.ok(entry, `${pagePath} includes disabled external plugin in client directory`);
    assert.equal(entry.sentence_intake, "jot.note", `${pagePath} exposes disabled external plugin sentence_intake for Quick Note`);
    const groups = html.split('<section class="plugin-market-group">').slice(1);
    const writeGroup = groups.find(section => section.includes(`<h2>${writeCategoryTitle}</h2>`));
    assert.ok(writeGroup?.includes(`data-market-plugin="${PACKAGE_PLUGIN_ID}"`), `${pagePath} lists disabled external plugin under its Market category`);
    assert.equal(html.includes(`data-work-surface="${PACKAGE_PLUGIN_ID}"`), false, `${pagePath} does not mount a disabled external plugin surface`);
  }
});

const jotBeforeLoad = async (changed?: "same words" | "different words") => {
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const extPlugin = "ext-notes-plugin", todoPlugin = "builtin-todo-plugin";
  const dirJson = JSON.stringify([
    { id: extPlugin, sentence_intake: "ext.note" },
    { id: todoPlugin, sentence_intake: "todo" },
  ]);
  const titlesJson = JSON.stringify({ [extPlugin]: "Ext Notes", [todoPlugin]: "Todo" });
  const spaceDeferred = Promise.withResolvers<{ projects: Array<{ project_id: string; revision: string; plugins: string[] }> }>();
  let spaceCalls = 0;
  const requests: Array<{ path: string; method?: string; body?: Record<string, unknown> }> = [];
  const cards: Array<unknown[]> = [];

  let hold: Promise<void> | undefined, loseReceipt = false;
  class FakeOption {
    text: string;
    value: string;
    constructor(text: string, value: string) { this.text = text; this.value = value; }
  }
  const makeSelect = () => {
    let options: FakeOption[] = [];
    let current = "";
    return Object.assign(new EventTarget(), {
      disabled: false,
      replaceChildren(...nodes: Array<FakeOption | { children: FakeOption[] }>) {
        options = nodes.flatMap(node => node instanceof FakeOption ? [node] : node.children);
        if (!options.some(option => option.value === current)) current = options[0]?.value ?? "";
      },
      get value() { return current; },
      set value(next: string) { current = options.some(option => option.value === next) ? next : ""; },
    });
  };
  const textEl = Object.assign(new EventTarget(), { value: "", readOnly: false });
  const toEl = makeSelect();
  const noteEl = { dataset: {} as Record<string, string>, textContent: "", append(...items: unknown[]) { noteEl.textContent += items.map(item => typeof item === "string" ? item : (item as { textContent: string }).textContent).join(""); } };
  const filesEl = Object.assign(new EventTarget(), {});
  const pickEl = Object.assign(new EventTarget(), { files: [], value: "", click() {} });
  const formEl = Object.assign(new EventTarget(), {
    setAttribute() {},
    removeAttribute() {},
    checkVisibility: () => true,
    querySelector: (selector: string) =>
      selector === "[data-jot-text]" ? textEl
        : selector === "[data-jot-to]" ? toEl
          : selector === "[data-jot-note]" ? noteEl
            : selector === "[data-jot-files]" ? filesEl
              : selector === "[data-jot-pick]" ? pickEl
                : null,
  });
  const rootEl = { querySelector: (selector: string) => selector === "[data-jot]" ? formEl : null };
  const doc = Object.assign(new EventTarget(), {
    documentElement: { lang: "zh" },
    body: { dataset: { workbenchSpace: "personal" } },
    createElement: (tag: string) => tag === "optgroup"
      ? { label: "", children: [] as FakeOption[], append(...items: FakeOption[]) { this.children.push(...items); } }
      : { textContent: "" },
    querySelector: (selector: string) =>
      selector === "script[data-plugin-directory]" ? { textContent: dirJson }
        : selector === "#workbench-plugin-titles" ? { textContent: titlesJson }
          : null,
  });
  const storage = new Map<string, string>();
  const winTarget = new EventTarget();
  const realm = createContext({
    document: doc,
    window: {},
    Option: FakeOption,
    Event,
    CustomEvent,
    AbortController,
    crypto: globalThis.crypto,
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    molisPlacement: { card: (...args: unknown[]) => cards.push(args) },
    molisWorkRequest: Object.assign(
      async (path: string, options?: { method?: string; body?: Record<string, unknown> }) => {
        requests.push({ path, method: options?.method, body: options?.body });
        if (path === "/api/settings/project-plugins") {
          spaceCalls += 1;
          if (spaceCalls === 1) return spaceDeferred.promise;
          return { projects: [{ project_id: "personal", revision: "rev-1", plugins: [todoPlugin] }] };
        }
        if (path === "/api/settings/projects/personal/plugins") return {};
        if (path === "/projects/personal/api/contextual/create") {
          await hold;
          if (loseReceipt) throw Object.assign(new Error("Offline"), { recovery: "check_result" });
          return { created: true, draft: {} };
        }
        return {};
      },
      { show(node: { textContent: string }, error: unknown) { node.textContent = String(error); } },
    ),
  });
  runInContext(pageTextScriptForPacks("zh", [shippedPagePack("workbench", "zh")]), realm);

  const mod = browserModule("jot", realm);
  const dispose = mod.bindJotLine(rootEl);
  const enter = () => textEl.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter", keyCode: 13 }));
  const type = (value: string) => { textEl.value = value; textEl.dispatchEvent(new Event("input")); };
  const key = "molis.jot-draft";
  const anotherWindow = (words: string, notify: boolean) => {
    const next = { text: words, sent: { id: crypto.randomUUID(), words, plugin: todoPlugin } };
    storage.set(key, JSON.stringify(next));
    if (notify) winTarget.dispatchEvent(Object.assign(new Event("storage"), { key }));
    return next;
  };
  try {
    assert.equal(toEl.value, extPlugin, "initial visible select target before load is extPlugin");
    // Focus triggers load(), user types and hits Enter before spacePlugins resolves.
    formEl.dispatchEvent(new Event("focusin"));
    type("买放映机灯泡");
    enter();
    const next = changed && anotherWindow(changed === "same words" ? "买放映机灯泡" : "买明天的票", changed === "same words");

    // spacePlugins finishes reporting only todoPlugin enabled in personal space.
    spaceDeferred.resolve({ projects: [{ project_id: "personal", revision: "rev-1", plugins: [todoPlugin] }] });
    await flush();
    await flush();

    if (next) {
      assert.deepEqual([textEl.value, toEl.value], [next.text, todoPlugin]);
      assert.deepEqual(JSON.parse(storage.get(key) ?? "null"), next);
      assert.equal(requests.filter(req => req.path.endsWith("/create") || req.path.endsWith("/plugins")).length, 0);
      return;
    }
    assert.equal(toEl.value, extPlugin, "submitting before load finishes must keep the visible target instead of jumping to todoPlugin");
    const enableCall = requests.find(req => req.path === "/api/settings/projects/personal/plugins");
    assert.deepEqual({ ...enableCall?.body }, { plugin_id: extPlugin, expected_revision: "rev-1" }, "off visible target is enabled in personal space");
    const createCall = requests.find(req => req.path === "/projects/personal/api/contextual/create");
    assert.equal(createCall?.body?.plugin_id, extPlugin, "sentence is saved into the visible target plugin, not jumped");
    assert.equal(createCall?.body?.intake_id, "ext.note");
    assert.equal(cards.length, 1);
    for (const words of ["约会场", "订椅子"]) {
      const reply = Promise.withResolvers<void>();
      hold = reply.promise;
      toEl.value = extPlugin;
      type("订椅子");
      enter();
      await flush();
      assert.equal(requests.at(-1)?.body?.plugin_id, extPlugin);
      const later = anotherWindow(words, words === "约会场");
      reply.resolve();
      await flush();
      assert.deepEqual([textEl.value, toEl.value], [words, todoPlugin]);
      assert.deepEqual(JSON.parse(storage.get(key) ?? "null"), later);
      enter();
      await flush();
      assert.equal(requests.at(-1)?.body?.request_id, later.sent.id);
      assert.equal(storage.has(key), false);
    }
    const submit = async (words: string) => {
      type(words); enter(); await flush();
      assert.ok(requests.at(-1)?.path.endsWith("/create"));
      assert.ok(requests.at(-1)?.body?.request_id);
      return requests.at(-1)?.body?.request_id;
    };
    loseReceipt = true;
    const first = await submit("订车");
    assert.notEqual(await submit("订房"), first);
    loseReceipt = false;
    assert.equal(await submit("订车"), first);
    assert.notEqual(await submit("订车"), first, "confirmed receipt starts a fresh note");
  } finally { dispose(); }
};
test("jot.ts preserves the visible destination and retries only the same unconfirmed submission", () => jotBeforeLoad());
for (const change of ["same words", "different words"] as const) {
  test("jot.ts preserves another window's pending note before the directory loads: " + change, () => jotBeforeLoad(change));
}

test("attachmentFilesByOwner returns empty without creating home.db on an uninitialized Home", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-attachments-readonly-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.deepEqual(attachmentFilesByOwner(home), []);
  assert.equal(existsSync(homeSqlitePath(home, "home")), false, "read-only storage inspection must not create home.db");
});
