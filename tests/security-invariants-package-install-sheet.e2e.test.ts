import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// SECURITY-INVARIANTS S-package-install-sheet, the shell's half (specs/plugin-builder-upgrade/spec.md §7.0, batch 47): the install sheet a
// plugin page asks for is drawn by the workbench outside the page's frame, shows what the Host verified in the package, and installs only
// on the person's own, deliberate press. What the page can do to it (send made-up messages, press for the person, go away) installs
// nothing; what it hears is a height, that the sheet shows, and in the end only which plugin and version is installed, that the person put
// it off, or a refusal's code: never a permission the person chose, or a key. Every refusal asserts that no confirmation went to the Host.
// The Host route's own refusals are tests/security-invariants-package-install-sheet.test.ts. S-94 also covers the project repair button and the settings rows.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import path from "node:path";
import { chmodSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { molisWorkHostProjectReference, PluginPackageStore, readPartitionPrivateValues } from "@molis-ai/molis-work-app-local-host/testing";
import { sandboxTimeout, operate, operationsOf, person } from "./fixtures/home-sandbox.js";
import { SHEET_PLUGIN_ID, sheetPackage } from "./fixtures/install-sheet.js";
import { SECOND } from "./fixtures/studio-change.js";
import { library, moneyPackages, rowsIn } from "./fixtures/studio-money.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { packageAuthor, codeBundle, PACKAGE_PLUGIN_ID, withStage } from "./fixtures/code-package.js";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { createPackageProject, openTestHome, serveTestHost } from "./fixtures/test-home.js";

const SHEET = "[data-install-sheet]";

/** What each document sends, recorded as it goes: the outer one's messages down to the frame and its requests to the sheet's route (never the package itself). */
const OBSERVE = `(() => {
  window.isDown = []; window.isSent = [];
  const post = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message, ...rest) {
    window.isPort = this;
    if (message && typeof message.type === "string" && message.type.startsWith("package-install-") && !["package-install-open", "package-install-layout", "package-install-close"].includes(message.type)) window.isDown.push(JSON.parse(JSON.stringify(message)));
    return post.call(this, message, ...rest);
  };
  const fetch = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/host/plugin-page-install")) { let body = null; try { body = JSON.parse(init.body); delete body.bundle; } catch { body = null; } window.isSent.push(body); }
    return fetch.apply(this, arguments);
  };
})();`;

type Sent = { operation?: string; preview_id?: string } | null;

/** The least any wait in this file allows: a slower runner takes well over the shared 10 s for a page or a sheet to come up. */
const WAIT_MS = 30_000;

async function open(t: TestContext) {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants package-install-sheet E2E");
  await browser.setViewport(1440, 960);
  const atLeast = <T extends { waitFor(expression: string, timeoutMs?: number): Promise<void> }>(target: T): T => {
    const original = target.waitFor.bind(target);
    target.waitFor = (expression: string, timeoutMs = WAIT_MS) => original(expression, Math.max(timeoutMs, WAIT_MS));
    return target;
  };
  atLeast(browser);
  const { projectId, homeDirectory } = browser;
  assert.ok(projectId);
  const client = new LocalHostHttpClient({ origin: browser.origin, controlToken: browser.controlToken });
  // Any plugin page may ask for the sheet; Feed's stands in for one here.
  await client.post(`/api/settings/projects/${projectId}/plugins`, { plugin_id: builtinPluginUuid("feed"), expected_revision: await projectPluginRevision(client, projectId) });
  browser.observePageClient(builtinPluginUuid("feed"), "window.pageHost = host;");
  await pluginFrameInitScript(t, browser, OBSERVE);
  const child = atLeast(await pluginFrameBrowser(t, browser, builtinPluginUuid("feed")));
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + `/projects/${projectId}/?openPlugin=${builtinPluginUuid("feed")}` }, browser.sessionId));
  await child.waitFor("window.pageHost");
  /** An empty element in the plugin's document at a fixed place, and the sheet asked for on it with the package the page holds. */
  const ask = async (id: string, style: string, bundle: unknown) => {
    await child.evaluate(`(() => {
      const element = document.getElementById(${JSON.stringify(id)}) ?? document.body.appendChild(Object.assign(document.createElement("div"), { id: ${JSON.stringify(id)} }));
      element.style.cssText = ${JSON.stringify("position:fixed;z-index:2147483647;" + style)};
      window.isAnswers ??= {};
      window.isAnswers[${JSON.stringify(id)}] = pageHost.packageInstall(element, { bundle: ${JSON.stringify(bundle)} }).then(outcome => JSON.stringify(outcome), error => "refused: " + error.message);
    })()`);
  };
  const answer = (id: string) => child.evaluate<string>(`window.isAnswers[${JSON.stringify(id)}]`);
  const sent = () => browser.evaluate<Sent[]>("window.isSent");
  const confirms = async () => (await sent()).filter(item => item?.operation !== "preview");
  const down = () => browser.evaluate<Array<Record<string, unknown>>>("window.isDown");
  const stage = () => browser.evaluate<string>(`document.querySelector(${JSON.stringify(SHEET)})?.dataset.stage ?? ""`);
  const staged = (name: string) => browser.waitFor(`document.querySelector(${JSON.stringify(SHEET)})?.dataset.stage === ${JSON.stringify(name)}`);
  const control = (name: string) => `${SHEET} [data-framed-control="${name}"]`;
  const centre = (selector: string) => browser.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  /** A real press of the mouse, as the browser delivers a person's: trusted. */
  const press = async (selector: string, at?: { x: number; y: number }) => {
    const point = at ?? await centre(selector);
    await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, browser.sessionId);
    await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, browser.sessionId);
  };
  const settle = (ms = 650) => new Promise(resolve => setTimeout(resolve, ms));
  /** As a person waits: the sheet has held still for the steady time and shows ready. */
  const ready = async () => { await settle(); await browser.waitFor(`document.querySelector(${JSON.stringify(SHEET)}) && !document.querySelector(${JSON.stringify(SHEET)}).hasAttribute("data-unready")`); };
  const installed = async () => (await client.get<{ plugins: PluginInstalledView[] }>(`/projects/${projectId}/api/plugin-trust/overview`)).plugins.find(row => row.plugin_id === SHEET_PLUGIN_ID && row.state !== "uninstalled");
  return { browser, child, client, homeDirectory, ask, answer, sent, confirms, down, stage, staged, control, centre, press, settle, ready, installed };
}

test("S-package-install-sheet PBU-47-6 made-up messages draw nothing, the sheet lists every permission with no switch, and only the person's own press puts the install off", { timeout: 180_000 }, async t => {
  const p = await open(t); if (!p) return;
  // The Manifest names its author "example" (as before decision 70): the chip must show exactly what the package wrote.
  const { browser, child } = p, publisher = packageAuthor("example"), bundle = sheetPackage(publisher, "1.0.0", manifest => {
    manifest.artifacts.consumes = [{ artifact_type_id: "example.report", schema_version: 2 }];
    manifest.process_items = { produces: [], consumes: [{ artifact_type_id: "example.step", schema_version: 1 }] };
  });

  // Made-up opens from the frame: a target with a name more, a message with a field more, no package, a bad id.
  await child.evaluate(`(() => { const port = window.isPort, bundle = ${JSON.stringify(bundle)};
    port.postMessage({ type: "package-install-open", id: 90, target: { bundle, optional: ["network:api.example.test"] } });
    port.postMessage({ type: "package-install-open", id: 91, target: { bundle }, consent: true });
    port.postMessage({ type: "package-install-open", id: 92, target: { bundle: "text" } });
    port.postMessage({ type: "package-install-open", id: -1, target: { bundle } });
    port.postMessage({ type: "package-install-layout", id: 93, box: { x: 0, y: 0, width: 720, height: 300 } });
  })()`);
  await browser.waitFor(`window.isDown.filter(message => message.type === "package-install-done").length >= 3`);
  await p.settle(300);
  assert.deepEqual((await p.down()).filter(message => message.type === "package-install-done").map(message => [message.id, message.error]).sort(), [[90, "Unavailable"], [91, "Unavailable"], [92, "Unavailable"]], "every made-up open gets the one fixed answer");
  assert.deepEqual(await p.sent(), [], "a made-up open reaches no route");
  assert.equal(await browser.evaluate(`document.querySelectorAll(${JSON.stringify(SHEET)}).length`), 0, "no sheet is drawn");

  // The sheet shows what the Host verified, at the height its rows add up to, with nothing scrolling.
  await browser.evaluate("window.isDown = []");
  // Like the studio below its draft list: this page scrolls, but the whole permission sheet belongs to the frame.
  await child.evaluate(`(() => {
    const list = document.createElement("div");
    list.style.cssText = "position:fixed;left:24px;top:24px;width:720px;height:96px;overflow:auto";
    list.append(Object.assign(document.createElement("div"), { id: "sheet" }));
    document.body.append(list);
  })()`);
  await p.ask("sheet", "position:relative;width:100%", bundle);
  await p.staged("review");
  // The review markup arrives before the outer frame applies its new height.
  await p.ready();
  assert.equal(await browser.evaluate(`(() => {
    const sheet = document.querySelector(${JSON.stringify(SHEET)}), rect = sheet.getBoundingClientRect();
    const holder = sheet.closest('[data-framed-area]').getBoundingClientRect();
    return rect.height > 96 && holder.top <= rect.top + 1 && holder.bottom >= rect.bottom - 1;
  })()`), true, "the page's short scroller never cuts off the install sheet");
  const bodyReads = await browser.evaluate<string>(`document.querySelector(${JSON.stringify(SHEET)}).textContent`);
  assert.ok(["example.report @2", "example.step @1"].every(type => bodyReads.includes(type)), "the real verified Manifest reaches the install confirmation");
  const drawn = await browser.evaluate<{ height: number; scrolls: number; tiles: string[]; switches: number; publisher: string; name: string }>(`(() => { const sheet = document.querySelector(${JSON.stringify(SHEET)}), main = sheet.querySelector(".install-sheet__main");
    return { height: sheet.getBoundingClientRect().height, scrolls: main.scrollHeight - main.clientHeight, tiles: [...sheet.querySelectorAll(".install-tile strong > span")].map(tile => tile.textContent), switches: sheet.querySelectorAll("input[type=checkbox], [role=switch], [data-framed-control^='tile:'], [data-framed-control^='switch:']").length,
      publisher: sheet.querySelector(".install-sheet__author")?.textContent ?? "", name: sheet.querySelector(".install-sheet__name strong").textContent }; })()`);
  assert.equal(drawn.tiles.length, 2, "every permission the package asks for is a tile: " + JSON.stringify(drawn.tiles));
  assert.equal(drawn.switches, 0, "install means grant: no tile is a switch");
  // X-3: the author the Manifest names is plain text after the chips (the first chip is where it came from, the platform's word).
  assert.match(drawn.publisher, /example/u, "the publisher is the one the Manifest names");
  assert.ok(drawn.scrolls <= 0, "one screen: the sheet's middle does not scroll");
  await child.waitFor(`document.getElementById('sheet').getBoundingClientRect().height === ${drawn.height}`);
  assert.ok(drawn.height > 200 && drawn.height <= 580, `the page's element is as tall as the sheet (${drawn.height})`);

  // A script in the outer document presses for the person: nothing it dispatches is trusted, so nothing is confirmed.
  await browser.evaluate(`document.querySelector(${JSON.stringify(p.control("confirm"))}).click()`);
  await p.settle(250);
  assert.equal(await p.stage(), "review");
  assert.deepEqual(await p.confirms(), [], "an untrusted click confirms nothing");

  // The person's own press puts the install off; the page hears only that.
  await p.press(p.control("later"));
  assert.equal(await p.answer("sheet"), JSON.stringify({ status: "cancelled" }));
  await p.staged("line");
  assert.deepEqual(await p.confirms(), [], "putting it off confirms nothing");
  assert.equal(await p.installed(), undefined, "nothing is installed");

  // What the frame heard: heights, that the sheet shows, and one answer; no permission, preview or publisher.
  const heard = await p.down();
  for (const message of heard) assert.ok(["package-install-size", "package-install-shown", "package-install-done", "package-install-reveal"].includes(String(message.type)), JSON.stringify(message));
  assert.equal(/network:|preview|publisher|api\.example\.test/u.test(JSON.stringify(heard)), false, "nothing the sheet shows reaches the frame: " + JSON.stringify(heard));
});

test("S-package-install-sheet PBU-47-7 the person's press installs once, with every permission the package asks for, and the page hears only the plugin and its version; the room a page reports does not change the sheet, and a window too small for it installs nothing", sandboxTimeout, async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p, publisher = packageAuthor();
  // What a hostile page can do: rewrite the room of every layout it reports, and report again each frame (`undefined` stops).
  await child.evaluate(`(() => {
    const send = MessagePort.prototype.postMessage, forge = window.__forge = { room: undefined, port: null, last: null };
    const rewrite = message => forge.room === undefined || !message.box ? message : { ...message, box: { ...message.box, room: forge.room } };
    MessagePort.prototype.postMessage = function (message, ...rest) {
      if (message?.type === "package-install-layout") { forge.port = this; forge.last = message; message = rewrite(message); }
      return send.call(this, message, ...rest);
    };
    const each = () => { if (forge.port && forge.last) send.call(forge.port, rewrite(forge.last)); requestAnimationFrame(each); };
    requestAnimationFrame(each);
  })()`);
  await p.ask("sheet", "left:24px;top:24px;width:720px", sheetPackage(publisher));
  await p.staged("review");
  await p.ready();
  const sheet = `document.querySelector(${JSON.stringify(SHEET)})`;
  const cramped = `${sheet}.parentElement.querySelector("[data-framed-area-cramped]")`;
  const drawn = () => browser.evaluate<{ height: number; inert: boolean; notice: boolean }>(`({ height: ${sheet}.getBoundingClientRect().height, inert: ${sheet}.inert, notice: ${cramped}?.hidden === false })`);
  const whole = (await drawn()).height;

  // The page reports a room lower than the sheet, then none at all: the height is the sheet's own, never what the page says, so the
  // sheet neither shrinks to show part of the permissions nor stops; it stays whole and pressable.
  for (const room of [whole - 40, 0]) {
    await child.evaluate(`(() => { window.__forge.room = ${room}; })()`);
    await p.settle();
    assert.deepEqual(await drawn(), { height: whole, inert: false, notice: false }, `a room of ${room} from the page leaves the sheet as it was`);
  }

  // A window that truly cannot hold the whole sheet (the page still reporting 0): the sheet is not drawn lower; it says the window
  // is too small, takes no press, and the person's press installs nothing.
  const top = await browser.evaluate<number>(`${sheet}.getBoundingClientRect().top`);
  await browser.setViewport(1440, Math.floor(top + whole - 60));
  await browser.waitFor(`${cramped}?.hidden === false`);
  assert.equal(await browser.evaluate<boolean>(`${sheet}.inert`), true, "the sheet takes no press");
  assert.match(await browser.evaluate<string>(`${cramped}.textContent`), /窗口过小/u);
  const under = await p.centre(p.control("confirm"));
  // Past the steady time, so the press is refused for the window and not for the sheet having just changed.
  await p.settle(STEADY_MS + 200);
  await p.press("", under);
  await p.settle(STEADY_MS * 0.6);
  assert.equal(await p.stage(), "review");
  assert.deepEqual(await p.confirms(), [], "a sheet the window cannot hold confirms nothing");
  assert.equal(await p.installed(), undefined, "nothing is installed");

  // The window back to its size, the page still reporting 0: the whole sheet shows again and the person's press installs.
  await browser.setViewport(1440, 960);
  await browser.waitFor(`${cramped}?.hidden === true`);
  await p.ready();
  assert.equal((await drawn()).height, whole, "the sheet is its own height again");
  const point = await p.centre(p.control("confirm"));
  // Three presses at once: one confirmation.
  await Promise.all([p.press("", point), p.press("", point), p.press("", point)]);
  await p.staged("done");
  assert.equal(await p.answer("sheet"), JSON.stringify({ status: "installed", plugin_id: SHEET_PLUGIN_ID }));
  const confirmed = await p.confirms();
  assert.equal(confirmed.length, 1, "one confirmation for the person's presses");
  assert.deepEqual([confirmed[0]!.operation, Object.keys(confirmed[0]!).sort()], ["confirm", ["operation", "preview_id"]]);
  const row = await p.installed();
  assert.deepEqual(row?.permissions.map(item => item.permission).sort(), ["network:api.example.test", "storage:private"], "installed with every permission it asked for");
  // No permission reaches the frame or the frame's document.
  const heard = JSON.stringify(await p.down());
  assert.equal(/network:|api\.example\.test/u.test(heard), false, "no permission reaches the frame: " + heard);
  assert.equal(await child.evaluate<boolean>(`document.documentElement.outerHTML.includes("api.example.test")`), false);
  assert.equal(await browser.evaluate<boolean>(`[...document.querySelectorAll(${JSON.stringify(SHEET + " input")})].some(input => input.value.length > 0)`), false, "the result holds nothing typed");
});

test("B47-F6 PBU-47-5 the sheet localizes an invalid package path and an actual startup refusal in both languages", { ...sandboxTimeout, timeout: 180_000 }, async t => {
  const p = await open(t);
  if (!p) return;
  const { browser } = p, publisher = packageAuthor();
  const broken = codeBundle(publisher, files => { files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('controlled startup failure');"; }, { pluginId: SHEET_PLUGIN_ID });
  const invalidPath = structuredClone(broken);
  invalidPath.payload.files[0]!.path = "../outside";
  for (const [language, bad, start] of [
    ["zh", "无法读取这个安装包", "插件未能启动"],
    ["en", "Couldn’t read this package", "The plugin couldn’t start"],
  ] as const) {
    await browser.command("Network.setCookie", { name: "molis_work_locale", value: language, url: browser.origin }, browser.sessionId);
    await browser.reloadPage();
    await p.child.waitFor("window.pageHost", WAIT_MS);
    for (const [name, bundle, copy, phase] of [["invalid-path", invalidPath, bad, 0], ["start", broken, start, 2]] as const) {
      await p.ask(name, "left:24px;top:24px;width:720px", bundle);
      if (phase === 2) {
        await p.staged("review");
        await p.ready();
        await p.press(p.control("confirm"));
      }
      await p.staged("failed");
      const failed = await browser.evaluate<{ text: string; step: number }>(`(() => {
        const sheet = document.querySelector('${SHEET}');
        return { text: sheet.innerText, step: [...sheet.querySelectorAll('.install-steps li')].findIndex(li => li.dataset.state === 'failed') };
      })()`);
      assert.equal(failed.step, phase);
      assert.ok(failed.text.includes(copy), failed.text);
      if (language === "en") assert.doesNotMatch(failed.text, /\p{Script=Han}/u);
      assert.equal(await p.installed(), undefined);
      await p.ready();
      await p.press(p.control("dismiss"));
      await browser.waitFor(`!document.querySelector('${SHEET}') || document.querySelector('${SHEET}').dataset.stage === 'line'`, WAIT_MS);
    }
  }
});

// Decision 70 (113-5 ④, UUID-Only & Versionless): kept data belongs to the plugin UUID and is smoothly reused on reinstall — no discard gate.
test("B47-K2 B47-K3 reinstalling a UUID package via the sheet preserves saved notes smoothly across widths and languages", { ...sandboxTimeout, timeout: 360_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser } = p;
  const ref = molisWorkHostProjectReference({ projectId: browser.projectId!, databasePath: browser.databasePath });
  const host = browser.localHost!, publisher = packageAuthor(), base = `/projects/${ref.project_id}/api/plugin-trust`;
  const bundle = (n: number) => codeBundle(publisher, undefined, { pluginId: SHEET_PLUGIN_ID, version: `${n}.0.0` });
  const actionClient = host.actionClient(ref), caller = person(ref.project_id);
  const notes = async (operation: string, input = {}) => operate(actionClient, caller, await operationsOf(actionClient, caller, SHEET_PLUGIN_ID), operation, input);
  const initialPreview = await p.client.post<{ preview_id: string }>(base + "/install/preview", { bundle: bundle(1) });
  await p.client.post(base + "/install/confirm", { preview_id: initialPreview.preview_id, consent: true });
  await notes("notes.add", { text: "Kept across reinstall" });
  assert.deepEqual(await notes("notes.list"), [{ id: "1", text: "Kept across reinstall" }]);
  let revision = 1;
  for (const [width, lang] of [[1440, "zh"], [1024, "en"], [390, "ja"]] as const) {
    await browser.setViewport(width, 960);
    const listed: { plugins: PluginInstalledView[] } = await p.client.get<{ plugins: PluginInstalledView[] }>(base + "/overview");
    const row = listed.plugins.find(item => item.plugin_id === SHEET_PLUGIN_ID)!;
    const saved = (): Promise<ReturnType<typeof readPartitionPrivateValues>> => host.withProject(ref, runtime => readPartitionPrivateValues(path.dirname(runtime.store.path), row.install_id, host.overviewHome()));
    const before = await saved();
    assert.ok(before.length > 0);
    await p.client.post(base + "/installed/uninstall", { plugin_id: SHEET_PLUGIN_ID, keep_data: true, target: row.uninstall_target });
    const next = bundle(++revision);
    // The language is chosen before the sheet is asked for: a change loads the page again (rule 93), and the plugin page with it.
    await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + `/locale?lang=${lang}&next=${encodeURIComponent(`/projects/${ref.project_id}/?openPlugin=${builtinPluginUuid("feed")}`)}` }, browser.sessionId));
    await browser.waitFor(`document.documentElement.lang.startsWith(${JSON.stringify(lang)})`);
    await p.child.waitFor("window.pageHost");
    // Putting the reinstall off leaves nothing installed and the kept note untouched.
    await p.ask("kept", "left:4px;top:4px;width:min(660px,calc(100% - 8px))", next);
    await p.staged("review"); await p.ready();
    // PBU-47-5: before a decision the person can read where the package came from and where it goes.
    const metadata = await browser.evaluate<boolean[]>(`(() => {
      const head = document.querySelector("[data-install-sheet] .install-sheet__head");
      const bounds = head.getBoundingClientRect();
      return [...head.querySelectorAll(".install-chip > span, .install-sheet__author")].map(label => {
        const rect = label.getBoundingClientRect();
        return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right && rect.bottom <= bounds.bottom
          && label.scrollWidth <= label.clientWidth + 1 && label.scrollHeight <= label.clientHeight + 1;
      });
    })()`);
    assert.deepEqual(metadata, [true, true, true], `source, destination and author fit at ${width} in ${lang}`);
    await p.press(p.control("later"));
    assert.equal(await p.answer("kept"), JSON.stringify({ status: "cancelled" }));
    assert.deepEqual(await saved(), before);
    assert.equal(await p.installed(), undefined);
    // Confirming reinstalls directly to `done` (no retired `discard` stage) and smoothly reuses the saved note.
    await p.ask("kept", "left:4px;top:4px;width:min(660px,calc(100% - 8px))", next);
    await p.staged("review"); await p.ready(); await p.press(p.control("confirm"));
    await p.staged("done");
    assert.ok(await p.installed());
    assert.deepEqual(await notes("notes.list"), [{ id: "1", text: "Kept across reinstall" }], "reinstalled UUID package reuses its kept note");
  }
});

test("S-plugin-earlier-version the press that clears the old copy does clear it, on the sheet over a page and in the settings", { ...sandboxTimeout, timeout: 300_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser } = p, project = browser.projectId!, base = `/projects/${project}/api/plugin-trust`;
  const host = browser.localHost!, client = host.actionClient(molisWorkHostProjectReference({ projectId: project, databasePath: browser.databasePath }));
  for (const by of ["sheet", "settings"] as const) {
    const { plugin_uuid: id, bundles } = await moneyPackages(t, {}, SECOND);
    const list = () => client.invoke({ ...person(project), permissions: ["money:read", "money:write"] }, { capability_id: "money.list", provider_id: id }, {}) as Promise<{ items: { id: string }[] }>;
    const put = async (bundle: object) => { const { preview_id } = await p.client.post<{ preview_id: string }>(base + "/install/preview", { bundle }); await p.client.post(base + "/install/confirm", { preview_id, consent: true }); };
    const old = () => rowsIn(library(browser.homeDirectory, id, project)).find(([name]) => name === "entries")![1].length;
    await put(bundles[0]!);
    for (const entry of ["one", "two"]) await client.invoke({ ...person(project), permissions: ["money:read", "money:write"] }, { capability_id: "money.add", provider_id: id }, { id: entry, title: entry, amount: 1 });
    await put(bundles[1]!);
    assert.equal((await list()).items.length, 2);
    assert.equal(old(), 2, "what was copied from is there still");
    if (by === "sheet") {
      const ask = () => p.child.evaluate(`(() => { document.getElementById("earlier")?.remove(); const element = document.body.appendChild(Object.assign(document.createElement("div"), { id: "earlier" })); element.style.cssText = "position:fixed;z-index:2147483647;left:4px;top:4px;width:min(660px,calc(100% - 8px))";
        pageHost.packageInstall(element, { earlier: ${JSON.stringify(id)} }).then(outcome => { window.cleared = JSON.stringify(outcome); }, error => { window.cleared = "refused: " + error.message; }); })()`);
      await ask();
      const clear = async () => {
        await p.staged("earlier"); await p.ready(); await p.press(p.control("ask-clear"));
        await browser.waitFor(`document.querySelector(${JSON.stringify(p.control("clear"))})`); await p.ready(); await p.press(p.control("clear"));
      };
      const late = (statement: string) => { const db = openSqliteConnection(library(browser.homeDirectory, id, project)); try { db.exec(statement); } finally { db.close(); } };
      // A row that did not come along turned up since the sheet was drawn: nothing is cleared, and that is what it says.
      await p.staged("earlier"); late("INSERT INTO entries (id, title, amount) VALUES ('late', 'Late', 1)");
      await clear();
      await browser.waitFor(`document.querySelector(${JSON.stringify(SHEET)})?.dataset.stage === "earlier" && !document.querySelector(${JSON.stringify(p.control("clear"))}) && document.querySelector(${JSON.stringify(`${SHEET} [data-replace-part="held"]`)})`);
      assert.deepEqual([old(), await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(p.control("back"))}))`)], [3, true]);
      late("DELETE FROM entries WHERE id = 'late'");
      await p.ready(); await p.press(p.control("later")); await p.staged("line");
      await ask();
      await clear();
      await p.staged("line");
      assert.equal(await p.child.evaluate("window.cleared"), JSON.stringify({ status: "cleared", plugin_id: id }));
    } else {
      await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + `/projects/${project}/settings/plugins?plugin=${id}` }, browser.sessionId));
      const row = `document.querySelector('[data-project-plugin="${id}"]')?.closest("details")`, clear = `${row}?.querySelector("[data-plugin-before] .mw-btn--ghost")`;
      await browser.waitFor(row);
      await browser.evaluate(`void Object.assign(${row}, { open: true })`);
      await browser.waitFor(clear);
      await browser.evaluate(`${clear}.click()`);
      await browser.evaluate(`${row}.querySelector("[data-clear-before]").click()`);
      // The list is drawn anew once it is cleared, and there is nothing left of the version before to show.
      await browser.waitFor(`${row} && !document.querySelector("[data-clear-before]")`);
    }
    assert.deepEqual([old(), (await list()).items.length, new PluginPackageStore(browser.homeDirectory).record(id)!.previous], [0, 2, undefined], `${by}: the old copy is gone, and what they use stays`);
  }
});

test("114-4 a version that is in place and does not start says so on the sheet, and the person goes back from there", { ...sandboxTimeout, timeout: 240_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser } = p, project = browser.projectId!, base = `/projects/${project}/api/plugin-trust`;
  const { plugin_uuid: id, bundles } = await moneyPackages(t, {}, { start: "throw new Error('no');" });
  const { preview_id } = await p.client.post<{ preview_id: string }>(base + "/install/preview", { bundle: bundles[0]! });
  await p.client.post(base + "/install/confirm", { preview_id, consent: true });
  const digest = () => new PluginPackageStore(browser.homeDirectory).record(id)!.package_digest, first = digest();
  await p.ask("money", "left:4px;top:4px;width:min(660px,calc(100% - 8px))", bundles[1]!);
  await p.staged("review"); await p.ready(); await p.press(p.control("confirm"));
  await p.staged("failed");
  assert.notEqual(digest(), first, "it did take its place");
  const controls = () => browser.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(`${SHEET} [data-framed-control]`)})].map(one => one.dataset.framedControl)`);
  assert.deepEqual(await controls(), ["dismiss", "back"]);
  // What was kept is not what it was: that the way back did not work is told, and not once more that the version does not start.
  const kept = path.join(browser.homeDirectory, "plugin-packages", id, first!, "bundle.json"), whole = readFileSync(kept);
  chmodSync(kept, 0o600); writeFileSync(kept, "{}");
  await p.ready(); await p.press(p.control("back"));
  await browser.waitFor(`document.querySelector(${JSON.stringify(p.control("retry"))})`);
  assert.deepEqual(await controls(), ["dismiss", "retry"]);
  writeFileSync(kept, whole);
  await p.ready(); await p.press(p.control("retry"));
  await browser.waitFor(`document.querySelector(${JSON.stringify(p.control("back"))})`);
  await p.ready(); await p.press(p.control("back"));
  await p.staged("review"); await p.ready(); await p.press(p.control("confirm"));
  await p.staged("done");
  assert.deepEqual([digest(), await p.answer("money")], [first, JSON.stringify({ status: "went_back", plugin_id: id })]);
});

test("B47-F3 S-94 the project repair button reopens the repaired package surface", sandboxTimeout, async t => {
  const root = await openTestHome(t);
  const project = await createPackageProject(root, "Package recovery");
  await project.install(codeBundle(packageAuthor(), withStage));
  const entry = path.join(new PluginPackageStore(root.home).load(PACKAGE_PLUGIN_ID).directory, PLUGIN_PACKAGE_FILES.entry);
  await root.close();
  await root.host.close();
  unlinkSync(entry);

  const served = await serveTestHost(null, { home: root.home });
  try {
    const browser = await ChromeHarness.start(root.home, { executable: requiredHeadlessTestBrowser() });
    try {
      const page = await browser.page();
      const url = served.origin + "/projects/" + project.project_id + "/?openSurface=" + PACKAGE_PLUGIN_ID;
      const form = '[data-package-repair="project"]';
      await page.viewport(1280, 850);
      await page.command("Page.enable");
      const navigate = (action: () => Promise<unknown>) => Promise.all([browser.event("Page.domContentEventFired"), action()]);
      await navigate(() => page.command("Page.navigate", { url }));
      await page.wait(`document.querySelector('${form}')?.getClientRects().length > 0`);
      await navigate(() => page.click(form + ' button[type="submit"]'));
      const restoredStage = `[data-work-surface="${PACKAGE_PLUGIN_ID}"][data-installed-plugin="${PACKAGE_PLUGIN_ID}"]`;
      await page.wait(`!document.querySelector('${form}') && document.querySelector('${restoredStage}')?.getClientRects().length > 0`);
    } finally { await browser.close(); }
  } finally { await served.close(); }
});

test("RAC-2606 S-94 only the project row can dispatch a lifecycle request", sandboxTimeout, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants package-install-sheet E2E");
  const prefix = "/projects/" + browser.projectId;
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + "/settings/plugins" }, browser.sessionId));
  await browser.waitFor("Boolean(document.querySelector('[data-plugin-trust-settings]'))");
  const result = await browser.evaluate(`(async () => {
    const root = document.querySelector('[data-plugin-trust-settings]').cloneNode(true);
    delete root.dataset.pluginTrustBound;
    const project = root.querySelector('[data-plugin-trust-list]'), home = root.querySelector('[data-plugin-trust-home]');
    project.replaceChildren(); home.replaceChildren();
    const name = 'R&D <em>sample</em>';
    const row = { name, plugin_id: ${JSON.stringify(PACKAGE_PLUGIN_ID)}, install_id: 'fixture', state: 'running', uninstall_target: {},
      manifest_available: true, permissions: [{ permission: 'storage:private', reason: name }], jobs: [], consents: [] };
    const missingId = crypto.randomUUID();
    const recoveryErrors = ['plugin.package_missing', 'plugin.integration_declaration_conflict', 'unknown', 'plugin.integration_declaration_conflict'];
    const loaded = new Promise(resolve => new MutationObserver((_, observer) => {
      if (home.querySelector('details')) { observer.disconnect(); resolve(); }
    }).observe(home, { childList: true }));
    const original = globalThis.molisWorkRequest;
    const trust = ${JSON.stringify(prefix)} + '/api/plugin-trust';
    const requests = [];
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path === trust + '/bundled/list') return { plugins: [], refused: [] };
      if (path === trust + '/overview') return { plugins: [row] };
      if (path === '/api/settings/plugin-permissions/list') return { plugins: recoveryErrors.map((recovery_error, index) => ({
        ...row, plugin_id: crypto.randomUUID(), install_id: 'recover-' + index, state: 'installed', recovery_error, ...(index === 3 ? { recovery_holder: name } : {}),
        ...(index === 0 ? { plugin_id: missingId, name: missingId, manifest_available: false } : {}),
      })) };
      // The assistant can independently request a recommendation while the settings page is open.
      if (!path.includes('/api/plugin-trust/') && !path.includes('/api/plugins/') &&
          !path.startsWith('/api/settings/plugin-') && !(path.startsWith('/api/settings/projects/') && path.endsWith('/plugins')))
        return original(path, options);
      requests.push({ path, body: options?.body });
      return {};
    }, original);
    globalThis.molisWorkBindPluginTrustSettings(root);
    await loaded;
    const projectButtons = project.querySelectorAll('.plugin-trust-actions button');
    const recovery = [...home.querySelectorAll('.plugin-trust-body .settings-form-error')].map(node => node.textContent);
    const expected = ['workbench.unavailable-plugin-stage.package-damaged', 'workbench.settings-plugins.integration-id-taken',
      'workbench.settings-plugins.retry-start', 'workbench.settings-plugins.integration-id-taken-by'].map(key => globalThis.t.text('workbench.settings-plugins.could-not-start-error', { error: globalThis.t.text(key, { plugin: name }) }));
    const missing = home.querySelector('#plugin-trust-description-home-recover-0');
    const label = missing.querySelector('strong').textContent;
    const view = { homeControls: home.querySelectorAll('button,input,select').length,
      identifiesMissing: label !== missingId && label.includes(missingId) && missing.closest('summary').getAttribute('aria-label').includes(label),
      recoveryMessages: recovery.length === expected.length && recovery.every((text, index) => text === expected[index]),
      homeName: home.querySelector('#plugin-trust-description-home-recover-1 strong').textContent, markup: home.querySelectorAll('em').length,
      permissionSwitches: project.querySelectorAll('.plugin-trust-group input,.plugin-trust-group button').length };
    const refreshed = new Promise(resolve => new MutationObserver((_, observer) => {
      if (!project.contains(projectButtons[0])) { observer.disconnect(); resolve(); }
    }).observe(project, { childList: true }));
    projectButtons[0].click();
    await refreshed;
    globalThis.molisWorkRequest = original;
    return { ...view, requests };
  })()`);
  assert.deepEqual(result, { homeControls: 0, identifiesMissing: true, recoveryMessages: true, homeName: "R&D <em>sample</em>", markup: 0, permissionSwitches: 0,
    requests: [{ path: prefix + "/api/plugin-trust/installed/disable", body: { plugin_id: PACKAGE_PLUGIN_ID } }] });
});
