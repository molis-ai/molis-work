import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import {
  assertCodeRoots, closePluginStudioSandbox, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch, pluginStudioSandboxFor, StudioQaBrowser,
} from "@molis-ai/molis-work-app-local-host";
import { PLUGIN_STUDIO_HOME_TABLES, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { BrowserHost, locateBrowser } from "@molis-ai/molis-work-service-browser";
import { registerHomeTables } from "@molis-ai/molis-work-storage";

// S-studio-qa-browser with a real browser: QA reads and uses a page drawn in the preview's sandboxed frame, and nothing but that preview loads.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

const SERVER = `
const PAGE = "counter.main", UI = "counter.ui.v1";
export default {
  start(context: any) {
    const db = context.services.database;
    return {
      views: [{ descriptor: { contribution_id: UI, title: "Counter", surfaces: [{ surface_id: PAGE, format: "declarative-html", target_slot_id: "stage" }] }, render: () => "<div data-counter></div>" }],
      actions: [
        { capability_id: "counter.add", version: 1, async handle(_caller: any, input: any) { await db.transaction((tx: any) => tx.run("INSERT INTO items (text) VALUES (?)", [input.text])); return { ok: true }; } },
        { capability_id: "counter.list", version: 1, handle() { return { items: db.all("SELECT text FROM items ORDER BY id").map((row: any) => row.text) }; } },
      ],
    };
  },
};
`;
const CLIENT = `
export default async (host: any) => {
  const root = host.root, field = document.createElement("input"), button = document.createElement("button"), list = document.createElement("ul"), outside = document.createElement("p");
  field.setAttribute("aria-label", "New item"); button.textContent = "Add"; button.type = "button";
  root.append(field, button, list, outside);
  const show = async () => { const { items } = await host.invokeAction({ capability_id: "counter.list" }, {}); list.replaceChildren(...items.map((text: string) => Object.assign(document.createElement("li"), { textContent: text }))); };
  button.onclick = async () => { await host.invokeAction({ capability_id: "counter.add" }, { text: field.value }); await show(); };
  await show();
};
`;

test("QA reads and uses the sandbox page, and its browser reaches neither the workbench nor any other address", { timeout: 120_000, skip: locateBrowser() ? false : "no Chrome-family browser here" }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-qa-e2e-"))), data = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-qa-e2e-data-")));
  mkdirSync(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const host = new ExtensionHost({ launch: process.platform === "win32" ? { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY } : await extensionHostLaunch(roots), silenceMs: 5_000 });
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data }), drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  let origin = "";
  const qa = new StudioQaBrowser(home, { opened: address => { origin = address; } });
  // Another service of this computer, as the workbench is one.
  let reached = 0;
  const elsewhere = createServer((_request, response) => { reached++; response.end("secret"); });
  await new Promise<void>(resolve => elsewhere.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await qa.close(); await new Promise(resolve => elsewhere.close(resolve)); await closePluginStudioSandbox(home); await host.stop();
    for (const folder of [home, data]) rmSync(folder, { recursive: true, force: true });
  });
  const draft = await drafts.create("Counter"), folders = drafts.folders(draft.build_uuid), other = loopbackOrigin((elsewhere.address() as { port: number }).port);
  const action = (capability_id: string, effect: "read" | "local_write", input: object, output: object) => ({ capability_id, operation: effect === "read" ? "query" : "command", action: { title: capability_id, description: capability_id, kind: effect === "read" ? "query" : "operation",
    scope: "project", effect, audiences: ["user"], permissions: [], subject_kinds: [], input_schema: input, output_schema: output } });
  writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify({ plugin_uuid: draft.plugin_uuid, name: "Counter", entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [{ permission: "storage:private", reason: "items" }, { permission: "items:read", reason: "items" }, { permission: "items:write", reason: "items" }, { permission: "ui:register", reason: "views" }],
    artifacts: { produces: [], consumes: [] }, ui: { contributions: ["counter.ui.v1"] }, databases: { partition: { version: 1, schema: "CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, text TEXT NOT NULL)", read_permission: "items:read", write_permission: "items:write" } },
    actions: [action("counter.add", "local_write", { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"] }, { type: "object" }), action("counter.list", "read", { type: "object" }, { type: "object" })] }));
  writeFileSync(join(folders.draft, "src/index.ts"), SERVER);
  writeFileSync(join(folders.draft, "src/client.ts"), CLIENT);
  assert.deepEqual((await drafts.build(draft.build_uuid)).errors, []);
  const of = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en", conversation: "qa" }, call = { locale: "en" };
  const preview = await sandbox.preview(of);
  assert.equal(preview.ok, true, JSON.stringify(preview.problems));
  const node = (page: string, name: string) => { const found = new RegExp(`node=(node_\\w+) \\S+ "${name}"`, "u").exec(page); assert.ok(found, `${name} in:\n${page}`); return found[1]!; };

  const first = await qa.look(of, preview.preview_url!, call);
  const typed = await qa.act(of, preview.preview_url!, { action: "type", node: node(first, "New item"), text: "Milk" }, call);
  await qa.act(of, preview.preview_url!, { action: "click", node: node(typed, "Add") }, call);
  let page = "";
  for (let i = 0; i < 100 && !/Milk/u.test(page.split("Visible text:")[1] ?? ""); i++) page = await qa.look(of, preview.preview_url!, call);
  assert.match(page.split("Visible text:")[1]!, /Milk/u, page);
  assert.deepEqual((await sandbox.invoke(of, { capability_id: "counter.list", input: {} })).output, { items: ["Milk"] }, "what it did is in its own sandbox");

  // The same confinement, asked directly: whatever a page or its frame tries, only the preview's own origin loads.
  const profile = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-confined-"))), browser = new BrowserHost({ homeDirectory: profile, onlyOrigins: () => [origin] }), shown = browser.page("probe");
  t.after(async () => { await browser.close(); rmSync(profile, { recursive: true, force: true }); });
  await shown.ensure();
  assert.equal(await shown.navigate(origin + preview.preview_url!).then(result => result?.problem), undefined);
  for (const address of [other, other.replace("127.0.0.1", "localhost"), "http://example.com/"]) assert.ok((await shown.navigate(address))?.problem, address);
  assert.equal(await shown.navigate(origin + "/assets/molis-work-plugin-base.css").then(result => result?.problem), undefined);
  for (const how of [`fetch("${other}", { mode: "no-cors" }).then(() => "reached", () => "refused")`, `new Promise(done => { const at = Object.assign(new Image(), { onload: () => done("reached"), onerror: () => done("refused") }); at.src = "${other}/x.png"; })`,
    `new Promise(done => { const at = new WebSocket("${other.replace("http", "ws")}"); at.onopen = () => done("reached"); at.onerror = () => done("refused"); })`]) assert.equal(await shown.evaluate(how), "refused", how);
  assert.equal(reached, 0, "nothing left the browser");

  // Its profile goes with it.
  const temporary = () => readdirSync(realpathSync(tmpdir())).filter(name => name.startsWith("molis-work-studio-qa-")).length, held = temporary();
  await qa.clear({ build_uuid: draft.build_uuid });
  assert.equal(temporary(), held - 1);
});
