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
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider,
  StudioDrafts, StudioQa, type StudioQaState, type StudioQaStep, type PluginStudioPorts } from "@molis-ai/molis-work-plugin-studio";
import { BrowserHost, locateBrowser } from "@molis-ai/molis-work-service-browser";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { measureLayout } from "../apps/local-host/dist/plugin-studio/qa-layout.js";
import { createFrameAssets } from "../apps/local-host/dist/web-assets.js";
import { writeHandbookPlugin } from "./fixtures/handbook-plugin.js";
import { LAYOUT_PAGES } from "./fixtures/layout-pages.js";
import { simulatedPrincipal } from "./fixtures/principals.js";

// S-studio-qa-browser with a real browser: QA reads and uses a page drawn in the preview's sandboxed frame, and nothing but that preview loads.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

test("QA reads and uses the sandbox page, and its browser reaches neither the workbench nor any other address", { timeout: 180_000, skip: locateBrowser() ? false : "no Chrome-family browser here" }, async t => {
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
        + '<div class="total-probe">Total amount 2956</div><div class="balance-probe">Outstanding balance</div><p class="old">An old note</p><button type="button" class="tell">Tell me</button><button type="button" class="offer">Offer it</button><button type="button" class="drop">Drop it</button><button type="button" class="redraw">Draw again</button><span class="kept">A kept note</span>';
      box.querySelector(".tell")!.addEventListener("click", () => host.showToast("Kept for you"));
      box.querySelector(".offer")!.addEventListener("click", () => host.showToast("Put away", { undo: () => undefined }));
      box.querySelector(".drop")!.addEventListener("click", () => box.querySelector(".old")!.remove());
      // It lets nothing go: the page is empty for a moment, several times over, and then drawn with what was there.
      box.querySelector(".redraw")!.addEventListener("click", () => {
        const kept = box.querySelector(".kept") as HTMLElement;
        for (let at = 0; at < 3000; at += 300) { setTimeout(() => { kept.hidden = true; }, at); setTimeout(() => { kept.hidden = false; }, at + 200); }
      });
      host.root.append(box);
      // What a person does with the mouse alone, on a screen of its own: go over words, move a card, and read on, which the plugin keeps a moment later.
      const hands = document.createElement("div"), others = [...host.root.children] as HTMLElement[], turn = Object.assign(document.createElement("button"), { type: "button", textContent: "Hands on" });
      hands.hidden = true;
      hands.innerHTML = '<p class="story">The fox slept. <b>It dreamt</b> of snow all night.</p><p class="picked"></p>'
        + '<div class="card" tabindex="0" role="button" aria-label="Card" style="width:90px;height:30px;touch-action:none">Card</div><p class="place"></p><input type="date" aria-label="Day"><p class="day"></p><input type="date" readonly aria-label="Fixed day" class="fixed">'
        + '<div class="long" style="height:50vh;overflow:auto"><p style="height:55vh">It begins here</p><p>It ends here</p></div>';
      turn.addEventListener("click", () => { hands.hidden = !hands.hidden; for (const one of others) one.hidden = !hands.hidden; });
      const card = hands.querySelector(".card") as HTMLElement, say = (where: string, words: string) => { hands.querySelector(where)!.textContent = words; };
      hands.querySelector(".story")!.addEventListener("mouseup", () => say(".picked", "Picked: " + getSelection()!.toString()));
      let from: { x: number; y: number } | null = null, later: ReturnType<typeof setTimeout> | undefined, times = 0;
      card.addEventListener("pointerdown", event => { from = { x: event.clientX, y: event.clientY }; card.setPointerCapture(event.pointerId); });
      card.addEventListener("pointerup", event => { if (from) say(".place", "Moved by " + Math.round(event.clientX - from.x) + " and " + Math.round(event.clientY - from.y)); from = null; });
      hands.querySelector(".fixed")!.addEventListener("change", () => say(".day", "The fixed day changed"));
      hands.querySelector("input")!.addEventListener("change", event => say(".day", "Due " + (event.target as HTMLInputElement).value));
      hands.querySelector(".long")!.addEventListener("scroll", () => { clearTimeout(later); later = setTimeout(() => { void host.invokeAction({ capability_id: "reading.books.add" }, { title: "Place " + ++times }); }, 700); });
      host.root.append(turn, hands);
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
    { statement: "Add a book", expected: "It stays on the list", via: "page_saved", where: "Its page", keeps: "plugin", capability_id: "reading.books.add" },
    { statement: "Read the book name", expected: "The title stays legible", via: "layout", where: "Its page", keeps: "plugin" },
    { statement: "Read the total", expected: "The full amount fits", via: "layout", where: "Its page", keeps: "plugin" },
    { statement: "Read the balance", expected: "Sufficient contrast", via: "layout", where: "Its page", keeps: "plugin" },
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
  assert.equal(await qa.check(of, preview.preview_url!, { action: "click", node: node(typed, "Add") }, { words: "Middlemarch" }, call), "already",
    "a result that was already visible cannot certify a second press");
  const press = async (name: string, change: { readonly words: string; readonly goes?: true }) => qa.check(of, preview.preview_url!, { action: "click", node: node(await qa.look(of, preview.preview_url!, call), name) }, change, call);
  const gone = async () => { for (let i = 0; i < 100 && /Said outside the page/u.test(await qa.look(of, preview.preview_url!, call)); i++) await new Promise(resolve => setTimeout(resolve, 100)); };
  // What the workbench says for the page is said around it, and only for a while: said again, it is news again.
  for (let time = 0; time < 2; time++) { await gone(); assert.equal(await press("Tell me", { words: "Kept for you" }), "met"); }
  assert.equal(await press("Drop it", { words: "An old note", goes: true }), "met");
  assert.equal(await press("Drop it", { words: "An old note", goes: true }), "already", "what is not there cannot go");
  assert.equal(await press("Draw again", { words: "A kept note", goes: true }), "unmet", "what is drawn again has not gone");
  await gone();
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
  // What is out of sight is scrolled to for the measuring, and the page is where it was afterwards.
  const far = await qa.measure(of, preview.preview_url!, "Middlemarch", call);
  assert.deepEqual(far?.filter(({ issues }) => issues.includes("missing")), []);
  assert.match(await qa.look(of, preview.preview_url!, call), /scroll position 0\/[1-9]/u);
  assert.equal(await qa.measure(of, preview.preview_url!, "Middle", call), null, "a part of a name is not on the page");
  for (let i = 0; i < 20 && !/"Offer it"/u.test(page); i++) page = await qa.act(of, preview.preview_url!, { action: "scroll" }, call);
  assert.equal(await press("Offer it", { words: "Put away" }), "met", "what a notice tells is not what it offers beside it");
  // While it is there, no press brings it; and it goes by itself, so that no press takes it away.
  for (const change of [{ words: "Put away" }, { words: "Put away", goes: true }] as const) assert.equal(await qa.check(of, preview.preview_url!, { action: "click", node: "node_unused" }, change, call), "already", JSON.stringify(change));

  // The mouse alone: over a passage as it stands on the page, with a control, or with something that is no control, held by its words.
  const url = preview.preview_url!, use = (step: StudioQaStep, words: string, goes = false) => qa.check(of, url, step, { words, ...(goes ? { goes } : {}) }, call);
  page = await qa.look(of, url, call);
  for (let i = 0; i < 20 && !/"Hands on"/u.test(page); i++) page = await qa.act(of, url, { action: "scroll" }, call);
  page = await qa.act(of, url, { action: "click", node: node(page, "Hands on") }, call);
  assert.equal(await use({ action: "drag", text: "slept. It  dreamt of" }, "Picked: slept. It dreamt of"), "met");
  assert.equal(await use({ action: "drag", node: node(await qa.look(of, url, call), "Card"), by: { right: 40, down: 10 } }, "Moved by 40 and 10"), "met");
  assert.equal(await use({ action: "drag", text: "Card", by: { right: -20 } }, "Moved by -20 and 0"), "met");
  // A day goes into a field that only has a picker for it, and the page hears of it.
  await qa.act(of, url, { action: "type", node: node(await qa.look(of, url, call), "Day"), text: "2026-11-10" }, call);
  await seen(/Due 2026-11-10/u, () => qa.look(of, url, call));
  assert.match((await qa.act(of, url, { action: "type", node: node(await qa.look(of, url, call), "Fixed day"), text: "2026-11-11" }, call)).split("Visible text:")[1]!, /Due 2026-11-10/u, "what the page keeps from a person is kept from QA");
  for (const text of ["The dog", "It ends here"]) await assert.rejects(qa.act(of, url, { action: "drag", text }, call), { code: "plugin_builder.qa_browser_page", message: /is not on the screen/u }, text);
  await assert.rejects(qa.act(of, url, { action: "drag", text: "Card", by: { right: 0 } }, call), { code: "plugin_builder.qa_browser_page", message: /needs a way to go/u });
  // What is further down is on the page all along, and its place is within the window, behind what the part that scrolls shows: a scroll is what brings it before the person, and takes it away again.
  assert.equal(await use({ action: "scroll" }, "It ends here"), "met");
  assert.equal(await use({ action: "scroll" }, "It ends here"), "already");
  assert.equal(await use({ action: "scroll", to: "up" }, "It ends here", true), "met");
  await new Promise(resolve => setTimeout(resolve, 1_200));
  const kept = async () => ((await sandbox.invoke(of, { capability_id: "reading.books.list", input: {} })).output as { books: unknown[] }).books.length, had = await kept();
  needs.push(...records.save(build_uuid, [...needs, { statement: "Read on", expected: "The place is kept", via: "page_saved", where: "Its page", keeps: "plugin", capability_id: "reading.books.add" }]).slice(-1));
  // A page that answers as a field is filled is checked by filling it, and by what it makes of that.
  needs.push(...records.save(build_uuid, [...needs, { statement: "The day is taken over", expected: "It says when it is due", via: "page", where: "Its page", keeps: "nothing" }]).slice(-1));
  const day = async (text: string, shows: string) => (await check(5, [{ kind: "type", node: node(await qa.look(of, preview.preview_url!, call), "Day"), text, shows }])).result;
  assert.deepEqual([await day("2031-03-04", "Due 2031-03-04"), await day("2031-05-06", "Due some other day")], ["passed", "failed"]);
  const place = await check(4, [{ kind: "scroll", shows: "It ends here" }, { kind: "reopen" }, { kind: "invoke", capability_id: "reading.books.list", checks: [{ path: ["books", "length"], equals: had + 1 }] }]);
  assert.equal(place.result, "passed", `it is kept only once the scroll has ended: ${JSON.stringify(place.verification)}`);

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

test("QA's measuring lets through what a person can read and reach, and finds what they cannot, in every width and theme", { timeout: 240_000, skip: locateBrowser() ? false : "no Chrome-family browser here" }, async t => {
  const pages = Object.entries(LAYOUT_PAGES), asset = createFrameAssets(), escaped = (html: string) => html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  const framed = (html: string, origin: string) => `<!doctype html><html lang="en" data-theme="light" data-resolved-theme="light"><head><meta charset="utf-8"><link rel="stylesheet" href="${origin}/assets/molis-work-plugin-base.css">`
    + "<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--surface);color:var(--ink)}body{container:plugin-stage / inline-size}body>[data-work-surface]{position:relative;width:100%;height:100%;min-width:0}</style>"
    + `<link rel="stylesheet" href="${origin}/assets/molis-work-plugins/feature-charts.css"></head><body class="immersive-workbench"><section class="desktop-work-surface plugin-stage-shell" data-ui-client-root data-work-surface="x">${html}</section>`
    + '<script>document.querySelector("[data-open]")?.showModal()</script></body></html>';
  const around = (html: string) => `<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="allow-scripts" srcdoc="${escaped(html)}"></iframe>`;
  // Both the page and a list in it are scrolled, and in a narrow pane neither has anything to scroll.
  const SCROLLED = `<!doctype html><html><head><style>.long{height:3000px}#list{height:300px;overflow:auto}@media(max-width:400px){.long{height:0}}</style></head><body><div id="list"><div class="long"></div><p>Down here</p></div><div class="long"></div>
    <script>onmessage = ({ source, data }) => { if (data) { list.scrollTop = 900; scrollTo(0, 700); } source.postMessage([list.scrollTop, document.documentElement.scrollTop], "*"); };</script></body></html>`;
  const server = createServer((request, response) => { void (async () => {
    const { pathname } = new URL(request.url!, "http://pages"), page = pages[Number(pathname.slice(1))]?.[1];
    if (await asset(request, response, pathname)) return;
    if (pathname === "/scrolled") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(around(SCROLLED));
    response.writeHead(page ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(page && around(framed(page.html, origin)));
  })(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = loopbackOrigin((server.address() as { port: number }).port), profile = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-layout-"))), browser = new BrowserHost({ homeDirectory: profile, onlyOrigins: () => [origin] }), shown = browser.page("layout");
  t.after(async () => { await browser.close(); await new Promise(resolve => server.close(resolve)); rmSync(profile, { recursive: true, force: true }); });
  // What a page names in `style_features` is drawn for QA as it is for the person; nothing else of the workbench's is served here.
  const served = async (name: string) => (await fetch(`${origin}/assets/molis-work-plugins/${name}.css`)).status;
  assert.deepEqual([await served("feature-charts"), await served("feature-notices"), await served("feature-none")], [200, 200, 404]);
  assert.deepEqual(new Set(await Promise.all(BUILTIN_PLUGIN_IDS.map(served))), new Set([404]));
  await shown.ensure();
  // The browser answers a navigation while the page before it still stands. The new one is complete once what it frames is, its style sheets included; the measuring itself waits for the fonts.
  const open = async (path: string) => {
    assert.equal((await shown.navigate(`${origin}/${path}`))?.problem, undefined);
    const stands = async () => !shown.snapshot().loading && await shown.evaluate("location.pathname + document.readyState").catch(() => "") === `/${path}complete`;
    for (const until = Date.now() + 30_000; !await stands();) { assert.ok(Date.now() < until, `/${path} did not load`); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  await t.test("a page that was scrolled is where it was afterwards", async () => {
    await open("scrolled");
    const at = (scroll = "") => shown.evaluate(`new Promise(done => { onmessage = ({ data }) => done(data); frames[0].postMessage("${scroll}", "*"); })`);
    assert.deepEqual(await at("scroll"), [900, 700]);
    await measureLayout(shown, "Down here", () => undefined);
    assert.deepEqual(await at(), [900, 700]);
  });
  for (const [at, [name, { says, finds = [], where }]] of pages.entries()) await t.test(name, async () => {
    await open(String(at));
    for (const words of says) for (const { width, theme, issues } of await measureLayout(shown, words, () => undefined)) {
      const wrong = (!where?.width || where.width.includes(width)) && (!where?.theme || where.theme === theme);
      assert.deepEqual([width, theme, words, [...issues].sort()], [width, theme, words, wrong ? [...finds].sort() : []]);
    }
  });
});
