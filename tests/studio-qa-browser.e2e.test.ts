import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import {
  assertCodeRoots, closePluginStudioSandbox, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch, pluginStudioSandboxFor, StudioQaBrowser,
} from "@molis-ai/molis-work-app-local-host/testing";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider,
  StudioDrafts, StudioQa, type StudioQaState, type PluginStudioPorts } from "@molis-ai/molis-work-plugin-studio";
import { BrowserHost, locateBrowser } from "@molis-ai/molis-work-service-browser";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { writeHandbookPlugin } from "./fixtures/handbook-plugin.js";
import { simulatedPrincipal } from "./fixtures/principals.js";

// S-studio-qa-browser with a real browser: QA reads and uses a page drawn in the preview's sandboxed frame, and nothing but that preview loads.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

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
  const draft = await drafts.create("Reading list"), folders = drafts.folders(draft.build_uuid), other = loopbackOrigin((elsewhere.address() as { port: number }).port);
  writeHandbookPlugin(folders.draft, draft.plugin_uuid);
  // A narrow-only clipped total, plus an ordinary label that stays readable on the same real plugin.
  const client = join(folders.draft, "src/client.ts");
  writeFileSync(join(folders.draft, "src/handbook.ts"), readFileSync(client, "utf8"));
  writeFileSync(client, `import mount from "./handbook.js";
    export default function(host: Parameters<typeof mount>[0]) {
      mount(host);
      const box = document.createElement("div");
      box.innerHTML = '<style>@media(max-width:330px){.total-probe { overflow:hidden; white-space:nowrap; width:10px; }}'
        + '[data-resolved-theme=dark] .balance-probe { color:#222; background:#222; }</style>'
        + '<div class="total-probe">Total amount 2956</div><div class="balance-probe">Outstanding balance</div>';
      host.root.append(box);
    }`);
  // It also works with other plugins for the person, so its page is answered in the person's name.
  const manifest = join(folders.draft, "manifest.json"), written = JSON.parse(readFileSync(manifest, "utf8"));
  const english = JSON.parse(readFileSync(join(folders.draft, "locales/en.json"), "utf8")) as { locale: string; messages: Record<string, unknown> };
  // It speaks Chinese too: every word of it marked, so that a page in the other language shows.
  writeFileSync(join(folders.draft, "locales/zh.json"), JSON.stringify({ ...english, locale: "zh", messages: JSON.parse(JSON.stringify(english.messages), (_key, value) => value === "Add" ? "加上" : value === "Book title" ? "书名" : value) }));
  writeFileSync(manifest, JSON.stringify({ ...written, ui: { ...written.ui, locales: { ...written.ui.locales, available: ["en", "zh"] } }, permissions: [...written.permissions, { permission: "actions:delegate", reason: "Work with your other plugins", reason_text: { key: "reading.keep" } }] }));
  assert.deepEqual((await drafts.build(draft.build_uuid)).errors, []);
  const of = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en", conversation: "qa" }, call = { locale: "en" };
  const preview = await sandbox.preview(of);
  assert.equal(preview.ok, true, JSON.stringify(preview.problems));
  const node = (page: string, name: string) => { const found = new RegExp(`node=(node_\\w+) \\S+ "${name}"`, "u").exec(page); assert.ok(found, `${name} in:\n${page}`); return found[1]!; };

  // As QA asks for it: the look is an action, and what its browser then loads is no part of that action.
  const actions = new ActionService(), looking = { capability_id: "probe.look", provider_id: "probe" };
  t.after(actions.registerProvider({
    provider: { provider_id: "probe", title: "Probe", kind: "system" },
    definitions: [{ capability_id: "probe.look", operation: "query", action: { title: "Look", description: "Look at the page.", kind: "query", effect: "read", scope: "home", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } }],
    handlers: [{ capability_id: "probe.look", handle: async () => ({ page: await qa.look(of, preview.preview_url!, call) }) }],
  }));
  const { page: first } = await actions.invoke({ actor_id: "qa", project_id: null, audience: "agent", principal: simulatedPrincipal("agent"), permissions: [] }, looking, {}) as { page: string };
  // The person can watch it: the frames as the browser draws them, at an address signed for this one page.
  const signed = new URL(qa.viewOf(draft.build_uuid)!, origin).searchParams, view = signed.get("v"), key = signed.get("k"), frames: Buffer[] = [];
  let over = 0;
  const leave = qa.watch(draft.build_uuid, view, key, frame => { frames.push(frame); }, () => { over++; });
  assert.equal(qa.mayWatch(draft.build_uuid, view, "0".repeat(64)), false);
  assert.equal(qa.mayWatch("00000000-0000-4000-8000-000000000001", view, key), false);
  const typed = await qa.act(of, preview.preview_url!, { action: "type", node: node(first, "Book title"), text: "Middlemarch" }, call);
  const { build_uuid } = of, version = drafts.version(build_uuid);
  const records = new StudioQa(home);
  const needs = records.save(build_uuid, [
    { statement: "Add a book", expected: "It stays on the list", via: "page_saved", capability_id: "reading.books.add" },
    { statement: "Read the book name", expected: "The title stays legible", via: "layout" },
    { statement: "Read the total", expected: "The full amount fits", via: "layout" },
    { statement: "Read the balance", expected: "Sufficient contrast", via: "layout" },
  ]);
  t.after(actions.registerProvider(pluginStudioActionProvider(home, () => join(home, "projects", "personal"), {
    agent: () => ({ speaker: () => ({ build_uuid, session_id: "lead", words: null, member: { role_id: "qa", session_id: of.conversation } }) }),
    sandbox: () => sandbox, browser: () => qa,
  } as unknown as PluginStudioPorts)));
  const check = async (index: number, run: object[]) => {
    const state = await actions.invoke({ actor_id: "qa", project_id: null, audience: "agent", principal: simulatedPrincipal("agent"),
      permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en" }, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.qa.record" },
    { build_uuid, version, findings: [{ requirement_id: needs[index]!.requirement_id, result: "passed", evidence: "Checked", run }] }) as StudioQaState;
    return state.requirements[index]!;
  };
  const saved = await check(0, [{ kind: "click", node: node(typed, "Add"), shows: "Middlemarch" }, { kind: "reopen" },
    { kind: "invoke", capability_id: "reading.books.list", checks: [{ path: ["books", "length"], equals: 1 }, { path: ["books", "0", "title"], equals: "Middlemarch" }] }]);
  assert.equal(saved.result, "passed", JSON.stringify(saved.verification));
  assert.partialDeepStrictEqual(saved.verification?.steps[0], { visible: true, completed: true });
  const readable = (await check(1, [{ kind: "layout", shows: "Middlemarch" }])).verification!.steps[0]!.layout!;
  assert.deepEqual(readable.map(({ width, theme }) => [width, theme]), [320, 390, 600, 1024, 1440].flatMap(width => [[width, "light"], [width, "dark"]]));
  assert.deepEqual(readable.filter(sample => sample.issues.length), []);
  const clipped = await check(2, [{ kind: "layout", shows: "Total amount 2956" }]);
  assert.equal(clipped.result, "failed");
  assert.deepEqual(clipped.verification?.steps[0]?.layout?.filter(sample => sample.issues.includes("clipped")).map(sample => sample.width), [320, 320]);
  const dim = await check(3, [{ kind: "layout", shows: "Outstanding balance" }]);
  assert.deepEqual(dim.verification?.steps[0]?.layout?.filter(sample => sample.issues.includes("contrast")).map(sample => sample.theme), Array(5).fill("dark"));
  assert.deepEqual(records.state(build_uuid, version).requirements.map(one => one.result), ["passed", "passed", "failed", "failed"]);
  assert.equal(await qa.check(of, preview.preview_url!, { action: "click", node: node(typed, "Add") }, "Middlemarch", call), false,
    "a result that was already visible cannot certify a second press");
  let page = "";
  for (let i = 0; i < 100 && !/Middlemarch/u.test(page.split("Visible text:")[1] ?? ""); i++) page = await qa.look(of, preview.preview_url!, call);
  assert.match(page.split("Visible text:")[1]!, /Middlemarch/u, page);
  assert.deepEqual(((await sandbox.invoke(of, { capability_id: "reading.books.list", input: {} })).output as { books: { title: string }[] }).books.map(({ title }) => title), ["Middlemarch"], "what it did is in its own sandbox");
  // A requirement about the other language is looked at in it: the page stays so while QA uses it, and what was kept is still there.
  const chinese = await qa.look(of, preview.preview_url!, { ...call, language: "zh" });
  assert.match(chinese.split("Visible text:")[1]!, /书名/u, chinese);
  const put = await qa.act(of, preview.preview_url!, { action: "type", node: node(chinese, "书名"), text: "红楼梦" }, call);
  node(put, "加上");
  assert.match(put.split("Visible text:")[1]!, /Middlemarch/u);
  await assert.rejects(qa.look(of, preview.preview_url!, { ...call, language: "xx" }), { code: "plugin_builder.qa_browser_page", message: /There is no interface language "xx"; there are [a-z, ]*zh/u });
  node(await qa.look(of, preview.preview_url!, { ...call, language: "en" }), "Add");
  const background = await sandbox.observePage(of, "reading.books.list", async () =>
    (await sandbox.invoke(of, { capability_id: "reading.books.list", input: {} })).ok);
  assert.deepEqual(background, { visible: true, completed: false }, "a direct call cannot stand in for the page");
  // A list longer than its screen: what is further down comes with a scroll, and what was above comes back.
  for (let i = 1; i <= 24; i++) await sandbox.invoke(of, { capability_id: "reading.books.add", input: { title: `Volume ${i}` } });
  const seen = async (which: RegExp, step: () => Promise<string>) => { for (let i = 0; i < 40; i++) { page = await step(); if (which.test(page.split("Visible text:")[1]!)) return; await new Promise(resolve => setTimeout(resolve, 50)); } assert.fail(`${which} in:\n${page}`); };
  await seen(/Volume 24\b/u, () => qa.look(of, preview.preview_url!, call));
  assert.doesNotMatch(page, /Middlemarch/u, "it is below the screen");
  assert.match(page, /scroll position 0\/[1-9]/u, "and the page says that there is more");
  await seen(/Middlemarch/u, () => qa.act(of, preview.preview_url!, { action: "scroll" }, call));
  await seen(/Volume 24\b/u, () => qa.act(of, preview.preview_url!, { action: "scroll", to: "up" }, call));

  for (let i = 0; i < 100 && !frames.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([...frames[0]!.subarray(0, 2)], [0xff, 0xd8], "a picture");
  leave();
  const again: Buffer[] = [];
  qa.watch(draft.build_uuid, view, key, frame => { again.push(frame); }, () => { over++; });
  // What QA's browser loads from has no picture of itself to give.
  assert.equal((await fetch(new URL(qa.viewOf(draft.build_uuid)!, origin))).status, 404);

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

  // A part that is over takes its page with it while another draft's is still looked at.
  const open = async () => ((await (await shown.session()).send("Target.getTargets")) as { targetInfos: { type: string }[] }).targetInfos.filter(({ type }) => type === "page").length, before = await open();
  await browser.page("another").ensure();
  assert.equal(await open(), before + 1);
  await browser.closePage("another");
  for (let i = 0; i < 100 && await open() > before; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await open(), before);

  // Its profile goes with it.
  const temporary = () => readdirSync(realpathSync(tmpdir())).filter(name => name.startsWith("molis-work-studio-qa-")).length, held = temporary();
  await qa.clear({ build_uuid: draft.build_uuid });
  assert.equal(temporary(), held - 1);
  assert.equal(over, 1, "whoever still watched is told that it is over, and whoever left is not");
  assert.equal(qa.viewOf(draft.build_uuid), null);
  assert.equal(qa.mayWatch(draft.build_uuid, view, key), false);
});
