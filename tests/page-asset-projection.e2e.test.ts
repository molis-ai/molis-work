import assert from "node:assert/strict";
import test from "node:test";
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
    const first = await read(1);
    assert.deepEqual(first.map(item => [item.id, item.title]), [["first", title], ["second", title]]);
    assert.ok(first.every(item => !Object.hasOwn(item, "private")));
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
