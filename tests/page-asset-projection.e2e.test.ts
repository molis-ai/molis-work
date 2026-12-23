import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codeBundle, PACKAGE_PLUGIN_ID, withActionNamespace } from "./fixtures/code-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { serveTestHost } from "./fixtures/test-home.js";

const pickerId = "1b63aa40-3615-4a38-b2e3-f1abb1b6a891";
const title = 'Notes </script><a href="https://example.org">A</a>';

function notes(picker: boolean) {
  return codeBundle(undefined, (files, manifest) => {
    if (picker) withActionNamespace(files, manifest, "field.picker");
    const contribution_id = manifest.plugin_uuid + ".main";
    const descriptor = { contribution_id, kind: "primary-page", label: manifest.name, slots: [],
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
        { surface_id: "frame-block", target_slot_id: "workbench.main", format: "declarative-html" }] };
    const list = manifest.actions![0]!;
    manifest.actions = [{ ...list, action: { ...list.action,
      input_schema: { type: "object", properties: { cursor: { type: "string" }, object_id: { type: "string" } } }, output_schema: { type: "object" } } }];
    manifest.ui = { contributions: [contribution_id], views: [{ slot: "stage", view_id: "notes", title: manifest.name, contribution_id,
      ...(!picker ? { stage_data: { action: list.capability_id, object_action: list.capability_id, read_input: ["cursor"], frame_assets: { cursor: "first" } } } : {}) }] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { views: [{ descriptor: ${JSON.stringify(descriptor)} }],
      actions: [{ capability_id: ${JSON.stringify(list.capability_id)}, version: 1, handle(_, { cursor, object_id }) {
        if (object_id) return {
          private: "hidden", frame_reading: {
            body: "**" + object_id + "** <script>ignored()</script>", source: ${JSON.stringify(title)}, time: "", empty: "",
            original: { href: "javascript:void(0)", label: "Invalid" }, private: "hidden"
          }
        };
        const id = cursor || "open";
        const item = { kind: "notes", reference: { kind: "note", id }, title: ${JSON.stringify(title)}, id,
          readingSurface: ${JSON.stringify(manifest.plugin_uuid)}, readingObject: id, private: "never shared" };
        return { frame_assets: { items: [item], ...(id === "first" ? { next_input: { cursor: "second" } } : {}) } };
      } }] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = picker ? buildSync({
      platform: "browser", format: "esm", bundle: true, write: false, minify: true,
      stdin: { resolveDir: process.cwd(), contents: `
      import { renderFrameReading } from "@molis-ai/molis-work-plugin-sdk/rich-text";
      export default host => {
      const button = document.createElement("button");
      button.textContent = "Read";
      let note;
      button.onclick = async () => {
        const notes = (await host.frameAssets.list()).filter(asset => asset.kind === "notes");
        if (notes.length) note = notes[0];
        host.root.dataset.items = JSON.stringify(notes);
        host.root.dataset.reads = Number(host.root.dataset.reads || 0) + 1;
      };
      const preview = document.createElement("button");
      const body = document.createElement("div");
      preview.dataset.preview = "";
      preview.textContent = "Preview";
      preview.onclick = async () => {
        const target = { kind: "stage", surface: note.readingSurface, objectId: note.readingObject };
        try {
          const block = await host.frameAssets.readBlock(target);
          body.dataset.block = JSON.stringify(block);
          body.innerHTML = renderFrameReading(block);
        } catch (error) { body.dataset.error = error.message; }
      };
      host.root.append(button, preview, body);
    };` },
    }).outputFiles[0]!.text : `export default host => {
      const row = document.createElement("button");
      row.dataset.frameAsset = "notes";
      row.dataset.frameSubjectKind = "note";
      row.innerHTML = '<span data-frame-drag-slot style="display:inline-block;width:24px;height:24px"></span> Refresh';
      host.root.append(row);
      const paint = page => { row.dataset.frameAssetId = page.data.frame_assets.items[0].id; };
      paint(host.view.initial);
      row.onclick = async () => paint(await host.view.readData({ input: { cursor: "new" } }));
    };`;
  }, { pluginId: picker ? pickerId : PACKAGE_PLUGIN_ID, name: picker ? "Picker" : "Notebook" });
}

test("S-30 two installed pages select cold records, rotate drag handles and discard partial results on withdrawal", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  await h.install(notes(false));
  await h.install(notes(true));
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.command("Network.enable");
    const project = server.origin + "/projects/" + h.reference.project_id + "/";
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const frame = (id: string) => pluginFrameBrowser(t, driver, id, undefined, `[data-work-surface="${id}"] iframe[data-plugin-frame]`);
    const picker = await frame(pickerId), source = await frame(PACKAGE_PLUGIN_ID);
    const active = (id: string) => page.evaluate(`document.querySelector('[data-plugin-tile="${id}"] [data-work-surface-open]').click()`);
    const read = async (count: number) => {
      await picker.waitFor("document.querySelector('[data-ui-client-root] button')");
      await picker.click("[data-ui-client-root] button");
      await picker.waitFor(`document.querySelector('[data-ui-client-root]').dataset.reads === '${count}'`);
      return picker.evaluate<Array<{ id: string; title: string }>>("JSON.parse(document.querySelector('[data-ui-client-root]').dataset.items)");
    };
    await page.command("Page.navigate", { url: project + "?openPlugin=" + pickerId });
    const stageAssetReplies: string[] = [];
    t.after(browser.on("Network.responseReceived", ({ requestId, response }) => {
      const reply = response as { url: string; status: number };
      if (reply.url === project + "api/stage/" + PACKAGE_PLUGIN_ID + "?cursor=first" && reply.status === 200) {
        stageAssetReplies.push(String(requestId));
      }
    }));
    const first = await read(1);
    assert.deepEqual(first.map(item => [item.id, item.title]), [["first", title], ["second", title]]);
    assert.ok(first.every(item => !Object.hasOwn(item, "private")));
    assert.ok(stageAssetReplies.length > 0, "picker read stage frame_assets over HTTP");
    const { body: stageReplyBody } = await page.command<{ body: string }>("Network.getResponseBody", { requestId: stageAssetReplies[0]! });
    const stageReply = JSON.parse(stageReplyBody) as { producer?: string; frame_assets?: { items: Array<Record<string, unknown>> } };
    assert.deepEqual(Object.keys(stageReply).sort(), ["frame_assets", "producer"],
      "plugin-page frame-assets response exposes only { producer, frame_assets }");
    assert.ok(stageReply.frame_assets?.items.every(item => !Object.hasOwn(item, "private")),
      "server strips undeclared private fields from frame_assets items");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-work-surface="${PACKAGE_PLUGIN_ID}"] iframe')`), false);
    const statuses: number[] = [];
    const reading = project + "api/stage/" + PACKAGE_PLUGIN_ID + "/objects/first?surface=frame-block";
    t.after(browser.on("Network.responseReceived", ({ response }) => {
      const reply = response as { url: string; status: number };
      if (reply.url === reading) statuses.push(reply.status);
    }));
    await picker.click("[data-preview]");
    await picker.waitFor("document.querySelector('[data-ui-client-root] [data-block], [data-ui-client-root] [data-error]')");
    const preview = await picker.evaluate(`(() => {
      const pane = document.querySelector('[data-ui-client-root] [data-block], [data-ui-client-root] [data-error]');
      if (pane.dataset.error) return pane.dataset.error;
      const block = JSON.parse(pane.dataset.block);
      return [Object.keys(block).sort(), Object.keys(block.reading).sort(), pane.querySelector("strong")?.textContent,
        pane.querySelector(".frame-reading-meta")?.textContent, !!pane.querySelector("script,a")];
    })()`);
    assert.deepEqual(preview, [["kind", "reading"], ["body", "empty", "original", "source", "time"], "first", title, false]);
    await active(PACKAGE_PLUGIN_ID);
    await source.waitFor("document.querySelector('[data-frame-asset-id=open]')");
    await page.wait("document.querySelector('[data-host-frame-drag=open]')?.checkVisibility()");
    assert.equal(await page.evaluate("document.querySelector('[data-host-frame-drag=open]').title"), title);
    await source.click("[data-frame-asset-id=open]");
    await page.wait("document.querySelector('[data-host-frame-drag=new]')?.checkVisibility()");
    assert.equal(await page.evaluate("!!document.querySelector('[data-host-frame-drag=open]')"), false);
    await active(pickerId);
    const paused = Promise.withResolvers<string>();
    const off = browser.on("Fetch.requestPaused", event => paused.resolve(event.requestId as string));
    await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/stage/" + PACKAGE_PLUGIN_ID + "?cursor=second" }] });
    try {
      const next = read(2);
      const requestId = await Promise.race([paused.promise, next.then(() => { throw new Error("The picker did not request the next page"); })]);
      await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
      await page.command("Fetch.continueRequest", { requestId });
      assert.deepEqual(await next, []);
    } finally {
      off();
      await page.command("Fetch.disable");
    }
    // The consumer still has the earlier reference. Reopening it must check the same installation again.
    await picker.click("[data-preview]");
    await picker.waitFor("!!document.querySelector('[data-ui-client-root] [data-error]')");
    assert.deepEqual(statuses, [200, 403]);
  } finally { await browser.close(); }
});

test("S-30 bounded pagination stops runaway unique next_input cursors at the frame-assets page cap", sandboxTimeout, async t => {
  const runawayId = "2c74bb51-4726-4b49-93f4-02bcc2c7b902";
  const runawayBundle = codeBundle(undefined, (files, manifest) => {
    withActionNamespace(files, manifest, "field.runaway");
    const contribution_id = manifest.plugin_uuid + ".main";
    const descriptor = {
      contribution_id, kind: "primary-page", label: manifest.name, slots: [],
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
    };
    const list = manifest.actions![0]!;
    manifest.actions = [{ ...list, action: { ...list.action,
      input_schema: { type: "object", properties: { cursor: { type: "string" } } }, output_schema: { type: "object" } } }];
    manifest.ui = { contributions: [contribution_id], views: [{ slot: "stage", view_id: "runaway", title: manifest.name, contribution_id,
      stage_data: { action: list.capability_id, read_input: ["cursor"], frame_assets: { cursor: "1" } } }] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { views: [{ descriptor: ${JSON.stringify(descriptor)} }],
      actions: [{ capability_id: ${JSON.stringify(list.capability_id)}, version: 1, handle(_, { cursor }) {
        const n = Number(cursor || 1);
        return { frame_assets: {
          items: [{ kind: "notes", reference: { kind: "note", id: "p-" + n }, id: "p-" + n, title: "Page " + n }],
          next_input: { cursor: String(n + 1) },
        } };
      } }] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = "export default () => {};";
  }, { pluginId: runawayId, name: "Runaway" });

  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const server = await serveTestHost(t, { home: h.home, host: h.host });
  await h.install(runawayBundle);
  await h.install(notes(true));
  const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.command("Network.enable");
    const project = server.origin + "/projects/" + h.reference.project_id + "/";
    const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
      on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
    const picker = await pluginFrameBrowser(t, driver, pickerId, undefined, `[data-work-surface="${pickerId}"] iframe[data-plugin-frame]`);
    const stageRequests: string[] = [];
    t.after(browser.on("Network.requestWillBeSent", ({ request }) => {
      const req = request as { url: string };
      if (req.url.startsWith(project + "api/stage/" + runawayId + "?")) stageRequests.push(req.url);
    }));
    await page.command("Page.navigate", { url: project + "?openPlugin=" + pickerId });
    await picker.waitFor("document.querySelector('[data-ui-client-root] button')");
    await picker.click("[data-ui-client-root] button");
    await picker.waitFor("document.querySelector('[data-ui-client-root]').dataset.reads === '1'");
    const listed = await picker.evaluate<Array<{ id: string }>>("JSON.parse(document.querySelector('[data-ui-client-root]').dataset.items)");
    assert.equal(stageRequests.length, 20, "pagination stops at MAX_FRAME_ASSET_PAGES (20) even when producer emits endless unique cursors");
    assert.equal(listed.length, 20, "returns items from the bounded page window without looping");
  } finally { await browser.close(); }
});

test("S-30 U-01 C-09 pageFrameAssetsConsumer sends consumer x-molis-plugin-page + frame-assets fragment on list, resolve and drag and fails closed on 403", async () => {
  const entry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/frame-assets.ts", import.meta.url));
  const bundle = buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "frameAssetsMod",
  }).outputFiles[0]!.text;

  const makeOwnerRoot = (owner: string, client: string, producer: string) => ({
    isConnected: true,
    dataset: { pluginOwner: owner, pluginClient: client, pluginProducer: producer, pluginContribution: owner + ".ui", pluginSurface: "workbench", pluginSlot: "workbench.main" },
    querySelector(sel: string) {
      return sel === ":scope > script[data-plugin-initial]" ? { textContent: JSON.stringify({ query: true, assets: {} }) } : null;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }),
  });

  const feedRoot = makeOwnerRoot("feed-owner", "feed-client", "feed-prod-1");
  const notesRoot = makeOwnerRoot("notes-owner", "notes-client", "notes-prod-1");
  const feedItem = { kind: "feed", reference: { kind: "feed_item", id: "f1" }, id: "f1", title: "Private Feed", caption: "", readingSurface: "", readingObject: "", reading: { reason: "", relation: "", next: "", status: "" } };
  const noteItem = { kind: "notes", reference: { kind: "note", id: "n1" }, id: "n1", title: "Allowed Note", caption: "", readingSurface: "", readingObject: "", reading: { reason: "", relation: "", next: "", status: "" } };

  let seq = 0, dragId = 0;
  let feedAllowed = true;
  const stageHeadersSeen: Array<{ url: string; headers?: Record<string, string> }> = [];
  const molisWorkRequest = Object.assign(async (url: string, init: { as?: string; method?: string; headers?: Record<string, string>; body?: Record<string, unknown> } = {}) => {
    if (init.method === "DELETE" && url.includes("/api/host/plugin-pages/")) return {};
    if (url.endsWith("/api/host/plugin-pages")) return { page_id: "tmp-producer-page-" + (++seq) };
    if (url.endsWith("/api/host/plugin-page-check")) return { ok: true };
    if (init.as === "response" && url.includes("/api/stage/")) {
      stageHeadersSeen.push({ url, headers: init.headers });
      if (url.includes("/api/stage/feed-client")) {
        if (!feedAllowed) {
          return new Response(JSON.stringify({ error: "Forbidden", code: "actions.forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ producer: "feed-prod-1", frame_assets: { items: [feedItem] } }), {
          status: 200, headers: { "content-language": "zh", "content-type": "application/json" },
        });
      }
      if (url.includes("/api/stage/notes-client")) {
        return new Response(JSON.stringify({ producer: "notes-prod-1", frame_assets: { items: [noteItem] } }), {
          status: 200, headers: { "content-language": "zh", "content-type": "application/json" },
        });
      }
    }
    throw new Error("Unexpected request: " + url);
  }, { text: () => "Request failed" });

  const doc = {
    documentElement: { lang: "zh" },
    body: { dataset: { routePrefix: "/projects/p1" } },
    createElement: () => ({ dataset: {}, style: {}, addEventListener() {}, remove() {} }),
    querySelectorAll: (sel: string) => sel.includes("[data-plugin-producer]") ? [feedRoot, notesRoot] : [],
  };
  const win: Record<string, unknown> = { document: doc, location: { origin: "http://127.0.0.1:4173", pathname: "/projects/p1/", search: "" } };
  win.parent = win;
  const ctxGlobals: Record<string, unknown> = {
    window: win, parent: win, document: doc, location: win.location,
    URLSearchParams, AbortController, AbortSignal,
    MutationObserver: class { observe() {} disconnect() {} },
    crypto: { randomUUID: () => "token-" + (++dragId) },
    molisWorkRequest,
  };
  vm.runInContext(bundle, vm.createContext(ctxGlobals));
  const mod = ctxGlobals.frameAssetsMod as {
    pageFrameAssets: (port: { postMessage(msg: unknown): void }, scope: Record<string, unknown>, root: unknown, frame: unknown) => { project(page: unknown): void };
    pageFrameAssetsConsumer: (
      port: { postMessage(msg: unknown): void },
      scope: { alive: boolean; signal: AbortSignal; own(): void; assertCurrent(): void },
      pageId: string,
      routePrefix: (path: string) => string,
      visible: () => boolean,
    ) => (msg: Record<string, unknown>) => Promise<void>;
  };

  // Register a real drag handle on the visible Feed producer frame.
  let feedDragHandle = "";
  const fakeFrame = { hidden: false, checkVisibility: () => true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }) };
  const producerScope = { alive: true, visible: true, observe() {}, own() {}, whenVisible(fn: () => void) { fn(); } };
  const feedProducer = mod.pageFrameAssets({ postMessage(msg) { const m = msg as { handle?: string }; if (m.handle) feedDragHandle = m.handle; } }, producerScope, feedRoot, fakeFrame);
  feedProducer.project({ data: { frame_assets: { items: [feedItem] } } });
  assert.ok(feedDragHandle.length > 0, "Feed producer registered a live drag handle");

  const replies: Array<Record<string, unknown>> = [];
  const consumerController = new AbortController();
  const consumerScope = { alive: true, signal: consumerController.signal, own() {}, assertCurrent() {} };
  const consumer = mod.pageFrameAssetsConsumer(
    { postMessage(msg) { replies.push(msg as Record<string, unknown>); } },
    consumerScope,
    "consumer-page-id",
    path => "/projects/p1" + path,
    () => true,
  );

  // 1. Authorized consumer: list, resolve and drag all succeed and carry consumer pageId + frame-assets header.
  await consumer({ type: "frame-assets-list", id: 1 });
  const listOk = replies.pop() as { assets?: Array<{ id: string; sourceId?: string; reference: { kind: string; id: string } }> };
  assert.deepEqual(Array.from(listOk.assets ?? [], a => a.id), ["f1", "n1"]);
  const feedListed = listOk.assets!.find(a => a.id === "f1")!;

  await consumer({ type: "frame-assets-resolve", id: 2, sourceId: feedListed.sourceId, reference: feedListed.reference });
  const resolveOk = replies.pop() as { asset?: { id: string } | null };
  assert.equal(resolveOk.asset?.id, "f1");

  await consumer({ type: "frame-assets-drag", id: 3, value: { handle: feedDragHandle, reference: feedItem.reference } });
  const dragOk = replies.pop() as { asset?: { id: string } | null };
  assert.equal(dragOk.asset?.id, "f1");

  assert.equal(stageHeadersSeen.length, 4, "list(2) + resolve(1) + drag(1) all called /api/stage/");
  for (const seen of stageHeadersSeen) {
    assert.equal(seen.headers?.["x-molis-plugin-page"], "consumer-page-id", `${seen.url} carries consumer x-molis-plugin-page`);
    assert.equal(seen.headers?.["x-molis-work-fragment"], "frame-assets", `${seen.url} carries x-molis-work-fragment: frame-assets`);
  }

  // 2. Unauthorized consumer (Feed returns 403): list skips Feed while keeping Notes; resolve and drag both fail closed.
  feedAllowed = false;
  await consumer({ type: "frame-assets-list", id: 4 });
  const listDenied = replies.pop() as { assets?: Array<{ id: string }> };
  assert.deepEqual(Array.from(listDenied.assets ?? [], a => a.id), ["n1"], "403 producer is skipped while authorized producer still lists");

  await consumer({ type: "frame-assets-resolve", id: 5, sourceId: feedListed.sourceId, reference: feedListed.reference });
  const resolveDenied = replies.pop() as { asset?: unknown; error?: string };
  assert.equal(resolveDenied.asset, undefined);
  assert.ok(resolveDenied.error, "resolve fails closed when producer returns 403 for consumer");

  await consumer({ type: "frame-assets-drag", id: 6, value: { handle: feedDragHandle, reference: feedItem.reference } });
  const dragDenied = replies.pop() as { asset?: unknown; error?: string };
  assert.equal(dragDenied.asset, undefined);
  assert.ok(dragDenied.error, "drag fails closed when producer returns 403 for consumer");
});
