import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { directoryList, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { handleWorkbenchDirectoryHttp } from "../apps/local-host/dist/workbench-directory-http.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const rows = (...ids: string[]) => ids.map(id => ({ id, title: id }));

test("a directory keeps the plugin's order, stops where its room ends and says how many rows are left", () => {
  assert.deepEqual(directoryList([{ rows: rows("a", "b") }, { title: "Folder", rows: rows("c", "d") }, { title: "Last", rows: rows("e") }], 3),
    { sections: [{ rows: rows("a", "b") }, { title: "Folder", rows: rows("c") }], more: 2 });
  assert.deepEqual(directoryList([{ title: "Empty", rows: [] }], 10), { sections: [], more: 0 }, "a section without rows leaves no heading");
});

test("a directory is the person's own read with the platform's types and schemas", () => {
  const list = defineDirectoryListAction("notes.directory.list", ["notes:read"]);
  assert.deepEqual(inspectActionDeclarations([list], undefined), []);
  for (const action of [{ ...list.action, effect: "local_write" as const }, { ...list.action, audiences: ["agent" as const] }, { ...list.action, output_schema: { type: "object" } }]) {
    assert.ok(inspectActionDeclarations([{ ...list, action }], undefined).some(problem => problem.includes("目录协议 v1")), JSON.stringify(Object.keys(action)));
  }
});

test("the workbench asks only the plugins in front, draws folders as sections and gives nothing for a plugin without a directory", { timeout: 120_000 }, async t => {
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
  let throwError: unknown = null;
  const server = createServer((req, res) => {
    const locale = req.headers["accept-language"] === "en" ? "en" : "zh";
    void runWithLocale(locale, () => handleWorkbenchDirectoryHttp(
      req, res, new URL(req.url!, "http://127.0.0.1"),
      () => ({
        discover: async () => { if (throwError) throw throwError; return []; },
        invoke: async () => { throw new Error("unexpected"); },
      }) as never,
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

  throwError = new ActionError("actions.forbidden", "Directory access denied", { text_key: "common.error.forbidden" });
  const refused = await fetch(url, { method: "POST", headers: { "accept-language": "en", "content-type": "application/json" }, body: JSON.stringify({ plugins: ["pages"] }) });
  assert.equal(refused.status, 403);
  const refusedBody = await refused.json() as { code: string; error: string };
  assert.equal(refusedBody.code, "actions.forbidden");
  assert.ok(refusedBody.error && !/[\u4e00-\u9fff]/u.test(refusedBody.error));
});

test("#3329 floating directory reopen keeps stagger without synchronous data-redrawn, and leaving Settings refreshes after closed invalidation", async () => {
  type DirEl = EventTarget & {
    dataset: Record<string, string>;
    attrs: Record<string, string>;
    style: { setProperty(k: string, v: string): void; getPropertyValue(k: string): string };
    classList: { contains(c: string): boolean };
    hidden: boolean;
    inert: boolean;
    title: string;
    ariaLabel: string;
    scrollTop: number;
    innerHTML: string;
    toggleAttribute(name: string, force?: boolean): boolean;
    hasAttribute(name: string): boolean;
    removeAttribute(name: string): void;
    setAttribute(name: string, value: string): void;
    closest(sel: string): DirEl | null;
    contains(node: unknown): boolean;
    querySelector(sel: string): DirEl | null;
    querySelectorAll(sel: string): DirEl[];
    focus(): void;
  };
  const makeDirEl = (extra: Partial<DirEl> = {}): DirEl => {
    const styleMap = new Map<string, string>();
    const el = Object.assign(new EventTarget(), {
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      style: { setProperty: (k: string, v: string) => styleMap.set(k, v), getPropertyValue: (k: string) => styleMap.get(k) ?? "" },
      classList: { contains: () => false },
      hidden: false, inert: false, title: "", ariaLabel: "", scrollTop: 0, innerHTML: "",
      toggleAttribute(name: string, force?: boolean) {
        const on = force ?? !Object.hasOwn(el.attrs, name);
        if (on) el.attrs[name] = "";
        else delete el.attrs[name];
        return on;
      },
      hasAttribute(name: string) { return Object.hasOwn(el.attrs, name); },
      removeAttribute(name: string) { delete el.attrs[name]; },
      setAttribute(name: string, value: string) { el.attrs[name] = value; },
      closest: () => null,
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
      focus() {},
      ...extra,
    });
    return el;
  };

  let viewportWidth = 700;
  let activeSurface = "pages";
  let rowsByPlugin: Record<string, Array<{ id: string; title: string }>> = {
    pages: [{ id: "p1", title: "Page One" }],
    todo: [{ id: "t1", title: "Task One" }],
  };
  const workspace = makeDirEl({ dataset: { mobileView: "document", directory: "closed" } });
  const list = makeDirEl({
    closest: (sel: string) => sel === '[data-directory="over"]' && workspace.dataset.directory === "over" ? workspace : null,
  });
  const treePane = makeDirEl({
    dataset: { desktopDirectory: "root" },
    querySelector: (sel: string) => sel === "[data-directory-list]" ? list : sel === "[data-redrawn]" && list.hasAttribute("data-redrawn") ? list : null,
  });
  const stage = makeDirEl();
  const scrim = makeDirEl({ hidden: true });
  const toggle = makeDirEl();
  const body = makeDirEl({ dataset: { projectId: "proj-1" }, classList: { contains: (c: string) => c === "immersive-workbench" } });
  const doc = Object.assign(new EventTarget(), {
    body,
    activeElement: null,
    querySelector: (sel: string) =>
      sel === "[data-directory-list]" ? list
        : sel === "[data-plugin-stage]" ? stage
          : sel === "[data-directory-dismiss]" ? scrim
            : sel === "[data-directory-toggle]" ? toggle
              : sel === 'meta[name="molis-work-page-session"]' ? { content: "a.b." + "x".repeat(40) } : null,
    querySelectorAll: () => [],
    getElementById: () => null,
  });
  let shellFrameHandler: ((frame: { kind: string; seq: number; plugin_uuid?: string }) => void) | undefined;
  const pendingReads: Array<{ plugins: string[]; resolve(): void }> = [];
  const win = Object.assign(new EventTarget(), {
    get innerWidth() { return viewportWidth; },
    document: doc,
    Event,
    CustomEvent,
    AbortController,
    HTMLElement: class {},
    navigator: { locks: { request: () => new Promise(() => {}) } },
    CSS: { escape: (s: string) => s },
    localStorage: { map: new Map<string, string>(), getItem(k: string) { return this.map.get(k) ?? null; }, setItem(k: string, v: string) { this.map.set(k, v); }, removeItem(k: string) { this.map.delete(k); } },
    requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
    setTimeout, clearTimeout,
    ResizeObserver: class { observe() {} },
    BroadcastChannel: class { addEventListener() {} postMessage() {} close() {} },
    t: { text: pageTextForPacks("en", [shippedPagePack("workbench", "en")]) },
    molisWorkRequest: (_path: string, { body: reqBody }: { body: { plugins: string[] } }) => {
      const p = Promise.withResolvers<{ groups: unknown[] }>();
      pendingReads.push({
        plugins: reqBody.plugins,
        resolve: () => p.resolve({
          groups: reqBody.plugins
            .filter(id => Object.hasOwn(rowsByPlugin, id))
            .map(id => ({ plugin: id, sections: [{ rows: rowsByPlugin[id]! }], more: 0 })),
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
  pendingReads.shift()!.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(list.hasAttribute("data-redrawn"), true, "async redraw while already floating sets data-redrawn");

  nav.hideDirectory();
  assert.equal(workspace.dataset.directory, "closed");
  activeSurface = "todo";
  nav.showDirectory();
  assert.equal(workspace.dataset.directory, "over");
  assert.equal(list.hasAttribute("data-redrawn"), false, "reopening on another page must NOT synchronously re-add data-redrawn");
  assert.equal("directoryOpening" in list.dataset, false, "temporary opening marker cleaned up after synchronous draw");
  pendingReads.shift()!.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(list.hasAttribute("data-redrawn"), true, "async rows arriving after reopen set data-redrawn");

  // 2. Wide desktop: directory open on "todo", enter project-settings, revoke "todo" via plugins-changed, leave settings.
  nav.hideDirectory();
  viewportWidth = 1440;
  nav.showDirectory();
  assert.equal(workspace.dataset.directory, "open");
  pendingReads.shift()!.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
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
  pendingReads.shift()!.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(list.innerHTML.includes("Task One"), false, "revoked plugin rows do not persist after leaving Settings");

  // Also verify SSE invalidate while covered clears cached rows for that plugin.
  rowsByPlugin.todo = [{ id: "t2", title: "Task Two" }];
  dirHandle.refresh(true);
  pendingReads.shift()!.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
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
  pendingReads.shift()!.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(list.innerHTML.includes("Task Three"));
});
