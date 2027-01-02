import "./fixtures/host-provisions.js";
import { fileURLToPath } from "node:url";
import { STYLES as BASE_STYLES } from "@molis-ai/molis-work-app-workbench/testing";
import { renderMolisWorkPluginBaseStylesheet } from "@molis-ai/molis-work-app-workbench";
import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { COPY_FEEDBACK_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, MEDIA_ZOOM_CLIENT_SCRIPT, MEDIA_ZOOM_STYLES, renderIconSprite } from "@molis-ai/molis-work-design-system";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT, UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { ChromeHarness, locateTestChrome, type ChromeContext } from "@molis-ai/molis-work-test-kit/browser";
import { createExtractablePdf, hashBytes, openShelfService, SHELF_BUTTONS } from "@molis-ai/molis-work-module-shelf";
import { SHELF_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-module-shelf/surface";
import { createShelfRouteHandlers, shelfAiPorts, ShelfRouteJobRegistry, shelfStorePorts } from "@molis-ai/molis-work-module-shelf/surface";
import type { ShelfAiPorts, ShelfMaterialPorts } from "@molis-ai/molis-work-module-shelf/contract";
import { extractMaterial } from "@molis-ai/molis-work-service-materials";
import { SHELF_STYLES } from "@molis-ai/molis-work-module-shelf/surface";
import { renderShelfSettings, renderShelfWorkbench } from "@molis-ai/molis-work-module-shelf/surface";
import type { ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindShelfPreferences } from "../modules/shelf/dist/surface/device-preferences.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack, pageText, pageTextScript, withPageText } from "./fixtures/page-text.js";
import { blankPng, pptx, wordDocument, xlsx } from "./fixtures/office-files.js";
import { captureIndex } from "./fixtures/reading-index.js";
import { shelfTestAi } from "./shelf-test-ai.js";
import { directShelfActions, ShelfPluginRouteTable, openTestShelfFiles, saveShelfSettings, platformReads } from "./shelf-direct-actions.js";

// Storage and HTTP handlers are real.

let sharedChromePromise: Promise<{ dir: string; harness: ChromeHarness }> | undefined;
async function getSharedChrome(executable: string): Promise<ChromeHarness> {
  sharedChromePromise ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "molis-shelf-chrome-"));
    const harness = await ChromeHarness.start(dir, { executable, startTimeoutMs: 20_000 });
    return { dir, harness };
  })();
  return (await sharedChromePromise).harness;
}
after(async () => {
  const launched = await sharedChromePromise?.catch(() => undefined);
  if (!launched) return;
  try { await launched.harness.close(); } finally { await rm(launched.dir, { recursive: true, force: true }); }
});

// Before a selection the bar has only its icon. Wait for the command to be bound to its menu.
const moreReady = "document.querySelector('[data-shelf-bar] [data-shelf-more]')?.popoverTargetElement?.matches('[data-shelf-more-menu]')";
interface PageOptions { readonly ports?: { readonly materials: ShelfMaterialPorts; readonly ai?: ShelfAiPorts }; readonly empty?: boolean; readonly locale?: "zh" | "en" | "ja"; readonly native?: boolean; readonly settings?: boolean; readonly project?: boolean }
async function openShelfBrowser(t: TestContext, options: PageOptions = {}) {
  const chrome = locateTestChrome();
  if (!chrome) { t.skip("Chrome is required for Shelf boundary E2E"); return null; }
  const home = await mkdtemp(join(tmpdir(), "shelf-client-boundaries-"));
  const shelf = openShelfService(join(home, "plugin-files", "system.shelf"), openTestShelfFiles(home), { reads: platformReads, ...options.ports?.materials }, options.ports?.ai);
  if (!options.empty) await shelf.admit({ filename: "目录材料.md", bytes: Buffer.from("# Shelf 专用测试页\n"), mime: "text/markdown" });
  const unavailable = { available: false, code: "actions.model_required", reason: "No usable test model", text_key: "common.error.model-required" } as const;
  // The Host pushes a refresh for each step of a run; here the test's page is told the same way.
  const jobs = new ShelfRouteJobRegistry(() => { void refresh().catch(() => undefined); });
  t.after(() => jobs.close());
  let refresh: () => Promise<unknown> = async () => undefined;
  const preferences: ActionHandlerBinding[] = bindShelfPreferences({ install_id: "test", installation_generation: "1" } as unknown as PluginStartContext, () => shelf, () => {});
  const actions = directShelfActions({ ...shelfStorePorts(() => shelf, () => options.ports?.ai ? { available: true } : unavailable), extract: options.ports?.materials.extract }, preferences);
  const routes = new ShelfPluginRouteTable(createShelfRouteHandlers({ actions, jobs, invokeBackground: (definition, input) => actions.invoke(definition, input) }));
  const requests: string[] = [];
  let delayNextRead: (() => Promise<void>) | undefined;
  let delayedPath = "/file", delayedMethod = "GET";
  let delayNextFile: (() => Promise<void>) | undefined;
  /** The next request to this method and path is handled and its answer breaks off, or is `instead`. Broken before its head, Chrome would send the request again. */
  let lostAnswer: { request: string; instead?: { status: number; body: unknown } } | undefined;
  /** The next request to this method and path is refused before anything is done. */
  let refusal: { request: string; words: string } | undefined;
  const refuse = (request: string, words: string) => { refusal = { request, words }; };
  const loseAnswer = (request: string, instead?: { status: number; body: unknown }) => { lostAnswer = { request, ...(instead ? { instead } : {}) }; };
  const delaySnapshot = () => {
    let ready!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    delayNextRead = () => { ready(); return wait; };
    return { started, release };
  };
  const delayFile = (suffix = "/file", method: "GET" | "POST" = "GET") => {
    delayedMethod = method;
    delayedPath = suffix;
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    delayNextFile = () => { entered.resolve(); return release.promise; };
    return { started: entered.promise, release: () => release.resolve() };
  };
  const locale = options.locale ?? "zh", text = pageText(locale, "shelf");
  const escape = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const snapshot = await shelf.snapshot();
  const base = options.settings ? BASE_STYLES : renderMolisWorkPluginBaseStylesheet().replace(/@font-face\s*\{[^}]*\}/g, "");
  const html = `<!doctype html><html lang="${locale}" data-resolved-theme="light"><head><meta charset="utf-8"><style>
    ${base}${MEDIA_ZOOM_STYLES}${SHELF_STYLES}</style></head><body data-desktop-surface="${SHELF_PLUGIN_ID}" ${options.project ? 'data-route-prefix="/projects/event"' : ""}>
    ${renderIconSprite()}
    ${withPageText(locale, ["shelf"], () => options.settings ? renderShelfSettings({ settings: snapshot.settings, ai: snapshot.ai, storage_path: snapshot.root, primitives: { escape, text } })
      : renderShelfWorkbench({ ...snapshot, selected_id: null, primitives: { escape, text } }))}
    <script src="/fixture.js"></script></body></html>`;
  // What the routes answer is worded for this page, as the Host words it for the request.
  t.after(installTextForTest({ locale, packs: [pagePack("workbench", locale), pagePack("shelf", locale)] }));
  const script = `document.querySelector('[data-shelf=workbench]')?.removeAttribute('hidden');
    ${pageTextScript(locale, "shelf")}
    ${UI_REQUEST_CLIENT_SCRIPT}
    ${COPY_FEEDBACK_CLIENT_SCRIPT}${STATE_RING_CLIENT_SCRIPT}${ROVING_FOCUS_CLIENT_SCRIPT}${MEDIA_ZOOM_CLIENT_SCRIPT}
    window.drawnPage=document.body.innerHTML;window.remountShelf=${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT};window.mountShelf=remountShelf();
    window.confirmed=[];window.refreshers=[];window.saved=[];window.saves=true;
    // Drafts live with the platform, not with the page: another mount finds them.
    window.draftStore=window.draftStore||new Map();
    const drafts={read:async key=>draftStore.get(key)??null,write:async(key,value)=>{value===null?draftStore.delete(key):draftStore.set(key,value)},compareAndSwap:async(key,was,value)=>{if((draftStore.get(key)??null)!==was)return false;value===null?draftStore.delete(key):draftStore.set(key,value);return true}};
    window.bootShelf=()=>(${SHELF_CLIENT_FACTORY_SCRIPT})({root:document.body,drafts,onRefresh:run=>{refreshers.push(run);return()=>{refreshers=refreshers.filter(item=>item!==run)}},${options.settings ? "scope:mountShelf(document.body)," : ""}downloadAll:async files=>{for(const {blob,filename} of files)saved.push([filename,await blob.text()]);return saves},confirm:async asked=>{confirmed.push(asked.title);return true},mountPluginClient:mountShelf,pluginId:'system.shelf',pluginRoute:path=>'/api/platform/shelf'+path,loadMedia:async(node,url)=>{node.src=url},translate:globalThis.t.text${options.native ? ",nativeFiles:{open:async path=>window.openedFile=path,copy:async paths=>window.copiedFiles=paths}" : ""}});bootShelf();window.booted=true;`;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://localhost");
    requests.push(`${request.method} ${url.pathname}`);
    if (url.pathname === "/") { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(html); return; }
    if (url.pathname === "/fixture.js") { response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }); response.end(script); return; }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      if (refusal && `${request.method} ${url.pathname}` === refusal.request) {
        response.writeHead(409, { "content-type": "application/json" }); response.end(JSON.stringify({ error: refusal.words, code: "shelf.copy-busy" }));
        refusal = undefined;
        return;
      }
      const result = await routes.handle({ method: request.method === "POST" ? "POST" : "GET", pathname: url.pathname, query: url.searchParams, body: bytes.length ? JSON.parse(bytes.toString("utf8")) : {} });
      if (!result) { response.writeHead(404); response.end(); return; }
      if (lostAnswer && `${request.method} ${url.pathname}`.startsWith(lostAnswer.request)) {
        const { instead } = lostAnswer;
        lostAnswer = undefined;
        if (instead) { response.writeHead(instead.status, { "content-type": "application/json" }); response.end(JSON.stringify(instead.body)); }
        else { response.writeHead(result.status, { "content-type": "application/json", "content-length": "1000" }); response.write("{", () => response.destroy()); }
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/platform/shelf/" && delayNextRead) { const wait = delayNextRead; delayNextRead = undefined; await wait(); }
      if (request.method === delayedMethod && url.pathname.endsWith(delayedPath) && delayNextFile) { const wait = delayNextFile; delayNextFile = undefined; await wait(); }
      const file = result.bytes === undefined ? undefined : Buffer.from(result.bytes);
      // Match the Host transport: the bytes in this response determine the editor's ETag.
      response.writeHead(result.status, { "content-type": result.mime || "application/json; charset=utf-8", "cache-control": "no-store",
        ...(file ? { etag: `"${hashBytes(file)}"` } : {}) });
      response.end(file ?? JSON.stringify(result.body));
    } catch (error) {
      const failure = actionErrorResponse(error);
      response.writeHead(failure.status, { "content-type": "application/json" }); response.end(JSON.stringify(failure.body));
    }
  });
  let context: ChromeContext | undefined;
  t.after(async () => {
    await context?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(home, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await getSharedChrome(chrome);
  context = await browser.context();
  const command = <T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string) => browser.command<T>(method, params, sessionId);
  const targetId = await context.createTarget("about:blank");
  const { sessionId } = await command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  await command("Page.enable", {}, sessionId);
  const evaluate = async <T = unknown>(expression: string): Promise<T> => {
    const result = await command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = (expression: string) => evaluate(`new Promise((resolve,reject)=>{const end=Date.now()+12000;
    const check=()=>{if(${expression})resolve(true);else if(Date.now()>end)reject(new Error('Condition timed out: '+${JSON.stringify(expression)}));else setTimeout(check,25)};check()})`);
  await command("Page.navigate", { url: origin }, sessionId);
  // The settings page is drawn before its script runs: a button seen that early does nothing yet.
  if (options.settings) await waitFor("window.booted");
  else if (options.empty) await waitFor("document.querySelector('[data-shelf-list=materials] .shelf-ways') && document.querySelector('[data-shelf-bar] [data-shelf-act=pick]:enabled')");
  else await waitFor(`document.querySelector('[data-shelf-list=materials] [data-shelf-item]') && ${moreReady}`);
  refresh = () => evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  return { home, shelf, requests, evaluate, waitFor, command, sessionId, delaySnapshot, delayFile, loseAnswer, refuse };
}

test("a short Shelf beside other blocks keeps a material within reach on desktop and touch", async t => {
  const page = await openShelfBrowser(t);
  if (!page) return;
  const { command, sessionId, evaluate } = page;
  for (const [width, touch] of [[137, false], [177, true], [137, true]] as const) {
    await command("Emulation.setTouchEmulationEnabled", { enabled: touch }, sessionId);
    await command("Emulation.setDeviceMetricsOverride", { width, height: 182, deviceScaleFactor: 1, mobile: false }, sessionId);
    assert.equal(await evaluate("matchMedia('(pointer: coarse)').matches"), touch);
    const visible = await evaluate<boolean>(`(() => {
      const row = document.querySelector('[data-shelf-list=materials] [data-shelf-item]');
      const { left, top, width, height } = row.getBoundingClientRect();
      const search = document.querySelector('[data-shelf-search]').getBoundingClientRect();
      const bar = document.querySelector('.shelf-stage-chrome');
      return bar.scrollWidth <= bar.clientWidth && search.width >= 44 && row.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    })()`);
    assert.ok(visible, `search and the first material are usable at ${width}px`);
    const sizes = await evaluate<number[]>(`(() => {
      const bar = document.querySelector('.shelf-stage-chrome');
      const buttons = [...bar.querySelectorAll('.shelf-side-op')];
      return [bar.clientHeight, bar.querySelector('.shelf-search').offsetHeight,
        ...buttons.flatMap(button => [button.offsetWidth, button.offsetHeight])];
    })()`);
    assert.deepEqual(sizes, Array(6).fill(touch ? 44 : 28), `toolbar and both actions align at ${width}px`);
  }
});

test("the desktop Shelf opens and copies the selected file from the narrow preview, never from the editor", async t => {
  const page = await openShelfBrowser(t, { native: true }); if (!page) return;
  const { evaluate, shelf, waitFor, command, sessionId } = page;
  await command("Emulation.setDeviceMetricsOverride", { width: 320, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);
  const file = (await shelf.snapshot()).materials[0]!;
  await evaluate(`document.querySelector('[data-shelf-item="${file.item_id}"]').click()`);
  const open = "document.querySelector('[data-shelf-open-file]')";
  const copy = "document.querySelector('[data-shelf-copy-file]')";
  await waitFor(`${open}?.checkVisibility() && ${copy}?.checkVisibility()`);
  assert.equal(await evaluate(`${open}.getBoundingClientRect().left >= 0 && ${copy}.getBoundingClientRect().right <= innerWidth`), true);
  await evaluate(`${open}.click();${copy}.click()`);
  assert.deepEqual(await evaluate("[window.openedFile, window.copiedFiles]"), [file.relative_path, [file.relative_path]]);
  await evaluate("document.querySelector('[data-shelf-edit]').click()");
  await waitFor(`!${open}.checkVisibility() && !${copy}.checkVisibility()`);
});

for (const locale of ["zh", "en", "ja"] as const) {
  test(`a narrow project Shelf reads a presentation and keeps local actions in reach without a model (${locale})`, { timeout: 90_000 }, async t => {
    const page = await openShelfBrowser(t, { ports: { materials: { extract: extractMaterial } }, locale, native: true, project: true });
    if (!page) return;
    const { shelf, evaluate, waitFor, command, sessionId } = page;
    const file = await shelf.admit({ filename: "年度工作总结-展览与教育项目-修订版.pptx", bytes: Buffer.from(pptx("West gallery opens in March")) });
    await evaluate(`window.dispatchEvent(new CustomEvent('molis:shelf-refresh',{detail:{item_ids:[${JSON.stringify(file.item_id)}]}}))`);
    await waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('West gallery opens in March')");
    const reachable = (selector: string) => evaluate<boolean>(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node?.checkVisibility()) return false;
      if (!node.textContent.trim() && !node.querySelector("svg use")?.getBBox().width) return false;
      const r = node.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
        node.scrollWidth <= node.clientWidth + 1 && node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`);
    for (const [width, height] of [[209, 280], [320, 560], [390, 700], [600, 720]] as const) {
      await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
      for (const selector of ["[data-shelf-collapse]", "[data-shelf-open-file]", "[data-shelf-copy-file]", "[data-shelf-act=extract]", "[data-shelf-more]"])
        assert.ok(await reachable(selector), `${locale} ${width}px ${selector}`);
      assert.equal(await evaluate("document.querySelector('[data-shelf-bar-hint]').checkVisibility()"), false);
      if (locale === "zh" && width <= 320) await captureIndex(page, `shelf-presentation-${width}`);
      await evaluate("document.querySelector('[data-shelf-more]').click()");
      await waitFor("document.querySelector('[data-shelf-more-menu]').matches(':popover-open')");
      for (const selector of ["[data-shelf-put=\"\"]", "[data-shelf-project-material]", "[data-shelf-choose-model]"])
        assert.ok(await reachable(selector), `${locale} ${width}px ${selector}`);
      if (locale === "zh" && width === 320) await captureIndex(page, "shelf-presentation-menu");
      await evaluate("document.querySelector('[data-shelf-more]').click()");
    }
    await evaluate("document.querySelector('[data-shelf-open-file]').click()");
    assert.equal(await evaluate("window.openedFile"), file.relative_path);
    await evaluate("document.querySelector('[data-shelf-act=extract]').click()");
    await waitFor("document.querySelector('[data-shelf-run]')?.checkVisibility()");
    assert.ok(await reachable("[data-shelf-run]"));
    await evaluate("document.querySelector('[data-shelf-back]').click()");
    await waitFor("document.querySelector('[data-shelf-document]')?.innerText.includes('West gallery opens in March')");
  });
}

test("a presentation opens between its neighbours, remembers the slide, and relinquishes the preview on selection", { timeout: 55_000 }, async t => {
  const page = await openShelfBrowser(t, { ports: { materials: { extract: extractMaterial } }, native: true, project: true });
  if (!page) return;
  const { shelf, evaluate, waitFor, command, sessionId } = page;
  const older = (await shelf.snapshot()).materials[0]!;
  const deck = await shelf.admit({ filename: "年度工作总结-展览与教育项目-修订版.pptx", mime: "application/octet-stream",
    bytes: Buffer.from(pptx("年度工作总结", ["展览与教育项目", ""], blankPng())) });
  const newer = await shelf.admit({ filename: "四月活动排期.md", bytes: Buffer.from("东馆四月开幕") });
  const row = (id: string) => `[data-shelf-item="${id}"]`;
  const el = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
  const press = (selector: string) => evaluate(el(selector) + ".click()");
  const showing = (num: number, text: string) => waitFor(`${el("[data-shelf-page]")}.textContent === '${num} / 3' &&
    ${el("[data-shelf-document]")}?.innerText.includes(${JSON.stringify(text)})`);
  await command("Emulation.setDeviceMetricsOverride", { width: 320, height: 610, deviceScaleFactor: 1, mobile: false }, sessionId);
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await waitFor(el(row(newer.item_id)));
  await press(row(deck.item_id));
  // In the list the file's own cover stands for the slide; its words are the picture's description.
  await waitFor(`${el("[data-shelf-page]")}.textContent === '1 / 3' && ${el(".shelf-cover")}?.naturalWidth > 0`);
  assert.equal(await evaluate("document.querySelector('.shelf-cover').alt"), "年度工作总结");
  assert.equal(await evaluate("document.querySelector('.shelf-slide').checkVisibility()"), false);
  assert.equal(await evaluate("document.querySelector('[data-shelf-prev]').disabled"), true);
  await press("[data-shelf-next]");
  await showing(2, "展览与教育项目");
  const stage = el("[data-shelf-stage-workspace]");
  const isInline = `(() => {
    const [before, current, preview, after] = [${el(row(newer.item_id))}, ${el(row(deck.item_id))}, ${stage}, ${el(row(older.item_id))}].map(n => n.getBoundingClientRect());
    const button = ${el("[data-shelf-collapse]")}, rect = button.getBoundingClientRect(), style = getComputedStyle(button);
    const ring = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
    const name = ${el(row(deck.item_id))}.querySelector(".shelf-file").getBoundingClientRect();
    return name.right <= rect.left - ring && rect.right + ring <= current.right &&
      before.height > 0 && before.bottom <= current.top && current.bottom <= preview.top && preview.bottom <= after.top &&
      after.bottom <= innerHeight && preview.width > 0 && preview.left >= 0 && preview.right <= innerWidth;
  })()`;
  assert.equal(await evaluate(isInline), true);
  assert.equal(await evaluate("document.querySelector('.shelf-cover')"), null);
  await captureIndex(page, "shelf-inline-320");
  await command("Emulation.setDeviceMetricsOverride", { width: 209, height: 520, deviceScaleFactor: 1, mobile: false }, sessionId);
  assert.equal(await evaluate(isInline), true);
  for (const selector of ["[data-shelf-prev]", "[data-shelf-next]", "[data-shelf-more]"]) {
    assert.equal(await evaluate(`(() => {
      const node = ${el(selector)}, r = node.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`), true, selector);
  }
  await captureIndex(page, "shelf-inline-209");
  await command("Emulation.setDeviceMetricsOverride", { width: 320, height: 610, deviceScaleFactor: 1, mobile: false }, sessionId);
  await press("[data-shelf-enlarge]");
  await waitFor("!document.querySelector('[data-shelf-search]').checkVisibility({visibilityProperty:true})");
  await press("[data-shelf-next]");
  await showing(3, "本页没有可提取的文字");
  assert.equal(await evaluate("document.querySelector('[data-shelf-next]').disabled"), true);
  await press("[data-shelf-prev]");
  await showing(2, "展览与教育项目");
  await press("[data-shelf-collapse]");
  await waitFor(isInline);
  const late = page.delayFile("/text");
  t.after(late.release);
  await press("[data-shelf-prev]");
  await late.started;
  await press(row(newer.item_id));
  await waitFor("document.querySelector('[data-shelf-preview]').innerText.includes('东馆四月开幕')");
  late.release();
  await press(row(deck.item_id));
  await showing(2, "展览与教育项目");
  await command("Emulation.setTouchEmulationEnabled", { enabled: true }, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 700, deviceScaleFactor: 1, mobile: false }, sessionId);
  const activeInk = `getComputedStyle(${el("[data-shelf-tab][aria-pressed=true]")}).color`;
  const lightInk = await evaluate(activeInk);
  await evaluate('document.documentElement.dataset.resolvedTheme = "dark"');
  // After a theme change the selected view uses the strong accent and file rows keep the reading ink.
  await waitFor(`(() => {
    const probe = document.createElement("span");
    probe.style.cssText = "color:var(--accent-strong);background:var(--ink)";
    ${el("[data-shelf-tab]")}.parentElement.append(probe);
    const { color, backgroundColor } = getComputedStyle(probe);
    probe.remove();
    return ${activeInk} !== ${JSON.stringify(lightInk)} && ${activeInk} === color
      && getComputedStyle(${el(row(deck.item_id))}).color === backgroundColor;
  })()`);
  assert.equal(await evaluate(isInline), true);
  await captureIndex(page, "shelf-inline-touch-dark");
  await press(row(deck.item_id));
  await waitFor(stage + ".hidden");
  await press("[data-shelf-multi]");
  for (const id of [deck.item_id, newer.item_id]) await press(row(id));
  await waitFor("document.querySelector('[data-shelf-foot-left]').innerText === '已选 2 项'");
  assert.equal(await evaluate(stage + ".hidden"), true);
  await press("[data-shelf-tab=clipboard]");
  await waitFor("document.querySelector('[data-shelf-list=clipboard] li').checkVisibility()");
  assert.equal(await evaluate("document.querySelectorAll('[aria-selected=true]').length"), 0);
});

test("Shelf isolated client boundaries use production UI and real file HTTP", { timeout: 90_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, home, requests, evaluate, waitFor, command, sessionId } = browser;
  await t.test("directory pointer and keyboard activation each request one file picker", async () => {
    // These DOM activations measure the bubbling contract; they do not claim a
    // native Finder gesture. The next case supplies a genuine Chrome FileList.
    await evaluate(`window.pickerClicks=0;window.preventPicker=event=>{event.preventDefault();window.pickerClicks++};
      document.querySelector('[data-shelf-file]').addEventListener('click',window.preventPicker);
      document.querySelector('[data-shelf=directory] [data-shelf-pick]').click();`);
    assert.equal(await evaluate("window.pickerClicks"), 1);
    await evaluate("document.querySelector('[data-shelf=directory] [data-shelf-pick]').focus()");
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : "" }, sessionId);
    assert.equal(await evaluate("window.pickerClicks"), 2);
    await evaluate("document.querySelector('[data-shelf-file]').removeEventListener('click',window.preventPicker)");
  });

  async function pickFile(file: string) {
    const document = await command<{ root: { nodeId: number } }>("DOM.getDocument", {}, sessionId);
    const input = await command<{ nodeId: number }>("DOM.querySelector", { nodeId: document.root.nodeId, selector: "[data-shelf-file]" }, sessionId);
    assert.ok(input.nodeId);
    await command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] }, sessionId);
  }

  const filename = "真实 picker’s.md".replace("’", "'");
  let itemId = "";
  await t.test("a real local picker file traverses production HTTP and keeps all bytes through the preview tail", async () => {
    const file = join(home, filename);
    const text = "# 真实文件选择器\n\n" + "本地 FileList 完整读入 Unicode 文本。\n".repeat(1200) + "\nPICKER_END_SENTINEL\n";
    assert.ok(text.length > 20_000);
    await writeFile(file, text);
    const before = requests.filter(value => value === "POST /api/platform/shelf/items").length;
    await pickFile(file);
    await waitFor("document.querySelector('[data-shelf-preview]')?.textContent.includes('PICKER_END_SENTINEL') && document.querySelector('[data-shelf-file]').value === ''");
    assert.equal(requests.filter(value => value === "POST /api/platform/shelf/items").length, before + 1);
    const item = (await shelf.snapshot()).materials.find(item => item.name === filename);
    assert.ok(item); itemId = item.item_id;
    assert.equal(shelf.readFile(item.item_id).bytes.toString("utf8"), text);
    assert.ok(requests.includes(`GET /api/platform/shelf/items/${itemId}/file`), "full preview must read the real copy endpoint");
  });

  await t.test("an image zooms from fit with the keyboard and returns to fit", async () => {
    const file = fileURLToPath(new URL("./fixtures/shelf-ocr-text.png", import.meta.url));
    await pickFile(file);
    await waitFor("document.querySelector('[data-shelf-preview] img')?.naturalWidth > 0");
    await evaluate("window.picture = document.querySelector('[data-shelf-preview] img'); picture.parentElement.focus()");
    const width = await evaluate<number>("picture.getBoundingClientRect().width");
    assert.ok(width > 0);
    await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key: '+', bubbles: true}))");
    await waitFor(`picture.getBoundingClientRect().width > ${width}`);
    await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key: '0', bubbles: true}))");
    await waitFor(`picture.getBoundingClientRect().width === ${width}`);
    await evaluate("document.querySelector('[data-shelf-collapse]').click()");
    await waitFor("document.querySelector('[data-shelf=directory]').checkVisibility()");
  });

  await t.test("a mixed folder and file drop admits both and keeps successes visible when another entry fails", async () => {
    // The directory-entry interface is synthesized; its files and the complete
    // admission/preview HTTP path use the production client and store.
    await evaluate(`(() => {
      const file=(name,text)=>({name,isFile:true,isDirectory:false,file:resolve=>resolve(new File([text],name,{type:'text/plain'}))});
      const folder={name:'混合目录',isDirectory:true,isFile:false,createReader:()=>{let read=false;return {readEntries:resolve=>{const entries=read?[]:[file('内部.txt','inside folder'),file('empty.txt','')];read=true;if(entries.length) window.finishFolder=()=>resolve(entries);else resolve(entries)}}}};
      const broken={name:'不可读.txt',isFile:true,isDirectory:false,file:(resolve,reject)=>window.canRetry ? resolve(new File(['retry'], '不可读.txt')) : reject(new Error('fixture unreadable file'))};
      const entries=[folder,broken,file('外部.txt','outside folder')];
      const event=new Event('drop',{bubbles:true,cancelable:true});
      Object.defineProperty(event,'dataTransfer',{value:{types:['Files'],items:entries.map(entry=>({webkitGetAsEntry:()=>entry})),files:[]}});
      document.querySelector('[data-shelf=directory]').dispatchEvent(event);
    })()`);
    assert.deepEqual(await evaluate("Array.from(document.querySelector('[data-shelf-admissions]').children, row => row.firstChild.textContent)"), ["混合目录", "不可读.txt", "外部.txt"]);
    await evaluate("window.finishFolder()");
    await waitFor("document.querySelector('[data-shelf-admissions]').textContent.includes('fixture unreadable file') && document.querySelector('[data-shelf-name=\"外部.txt\"]')");
    const materials=(await shelf.snapshot()).materials;
    const folder=materials.find(item=>item.name==='混合目录');
    const file=materials.find(item=>item.name==='外部.txt');
    assert.ok(folder);assert.ok(file);
    assert.equal(shelf.readChild(folder.item_id,'内部.txt').bytes.toString('utf8'),'inside folder');
    assert.equal(shelf.readFile(file.item_id).bytes.toString('utf8'),'outside folder');
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-shelf-item="${file.item_id}"]'))`),true);
    await evaluate("window.canRetry=true; document.querySelector('[data-shelf-admissions] button').click()");
    await waitFor("document.querySelector('[data-shelf-admissions]').childElementCount === 0");
    const names = (await shelf.snapshot()).materials.map(item => item.name);
    for (const name of ["混合目录", "外部.txt", "不可读.txt"]) assert.equal(names.filter(n => n === name).length, 1);
    await evaluate(`document.querySelector('[data-shelf-item="${folder.item_id}"] .shelf-glyph').click()`);
    await waitFor(`document.querySelector('[data-shelf-child="empty.txt"]')`);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-shelf-child="empty.txt"]')).paddingLeft`), "24px");
    await evaluate(`document.querySelector('[data-shelf-child="empty.txt"]').click()`);
    await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('这份文件是空的。')");
    assert.equal(await evaluate("!!document.querySelector('[data-shelf-act], [data-shelf-put=\"\"]:not([hidden]), [data-shelf-copy-file]:not([hidden])')"), false, "a child preview never offers to process its whole folder");
    assert.equal(await evaluate("JSON.parse(document.querySelector('[data-shelf-stage-shell]').dataset.assistantContext).object ?? null"), null);
    await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown',{code:'Backspace',key:'Backspace',bubbles:true,cancelable:true}))");
    assert.equal(requests.includes("POST /api/platform/shelf/items/" + folder.item_id + "/hide"), false);
    await evaluate("document.querySelector('[data-shelf-multi]').click()");
    await waitFor("document.querySelector('[data-shelf-multi]').getAttribute('aria-pressed') === 'true'");
    await evaluate(`document.querySelector('[data-shelf-child="empty.txt"]').click()`);
    await waitFor(`document.querySelector('[data-shelf-child="empty.txt"][aria-expanded=true]')`);
    await evaluate("window.beforeChildRefresh = document.querySelector('[data-shelf-child]'); window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
    await waitFor("!window.beforeChildRefresh.isConnected");
    assert.equal(await evaluate("document.querySelector('[data-shelf-multi]').getAttribute('aria-pressed')"), "false");
    assert.equal(await evaluate("document.querySelector('.shelf-side-foot').hidden"), true);
    assert.equal(await evaluate("document.querySelector('[data-shelf-copy-batch]').disabled"), true);
    assert.equal(await evaluate("document.querySelector('[data-shelf-put=batch]').disabled"), true);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[aria-selected=true]')].map(row => row.dataset.shelfChild)"), ["empty.txt"]);
  });
});

test("Shelf retries the initial read, then selects a visible range and returns to its focused row", async t => {
  const b = await openShelfBrowser(t);
  if (!b) return;
  const { command, sessionId, shelf, evaluate, waitFor } = b;
  const reference = "原文 https://cdn.example.com/file.pdf";
  const clip = await shelf.addClipboard(reference);
  assert.ok(clip);
  for (let i = 0; i < 14; i++) await shelf.admit({ filename: "Review " + i + ".txt", bytes: Buffer.from("Contents " + i), mime: "text/plain" });
  await command("Emulation.setDeviceMetricsOverride", { width: 288, height: 380, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Network.enable", {}, sessionId);
  await command("Network.setBlockedURLs", { urls: ["*/api/platform/shelf/"] }, sessionId);
  await command("Page.reload", {}, sessionId);
  await waitFor("document.querySelector('[data-shelf-read-error]:not([hidden]) button')");
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await evaluate("document.querySelector('[data-shelf-read-error] button').click()");
  await waitFor("document.querySelector('[data-shelf-read-error]').hidden && document.querySelector('[data-shelf-list=materials]').children.length >= 15");
  const label = `document.querySelector('[data-shelf-clip="${clip.clip_id}"] .shelf-name')`;
  assert.equal(await evaluate(`${label}?.textContent`), reference);
  assert.equal(await evaluate(`${label}.childElementCount`), 0, "a link in a note has no separate file extension");
  await waitFor("Array.from(document.querySelectorAll('[data-shelf-list=materials] .shelf-name__ext')).some(ext => ext.textContent === '.txt')");
  await evaluate(`{
    const search = document.querySelector('[data-shelf-search]');
    search.value = 'Review'; search.dispatchEvent(new Event('input'));
    window.list = document.querySelector('[data-shelf-list=materials]');
    window.rows = () => [...list.querySelectorAll('[role=option]')];
    window.selected = () => rows().filter(row => row.ariaSelected === 'true').length;
    window.key = (key, options={}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,...options,bubbles:true,cancelable:true}));
  }`);
  await waitFor("rows().filter(r=>r.tabIndex===0).length === 1");
  assert.equal(await evaluate("list.parentElement.scrollWidth <= list.parentElement.clientWidth"), true);
  await evaluate("rows()[0].focus();key('ArrowDown');key(' ');key('ArrowDown',{shiftKey:true})");
  assert.equal(await evaluate("selected()"), 2);
  await evaluate("rows()[4].dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))");
  await waitFor("selected() === 4");
  await evaluate("rows()[2].dispatchEvent(new MouseEvent('click',{bubbles:true,metaKey:true}))");
  await waitFor("selected() === 3");
  await evaluate("key('a',{ctrlKey:true})");
  assert.equal(await evaluate("selected()"), 14);
  const headerPositions = `["[data-shelf-search]", "[data-shelf-tab=materials]"].map(s => document.querySelector(s).getBoundingClientRect().top)`;
  await evaluate("key('Escape');key('Home')");
  const beforeScroll = await evaluate(headerPositions);
  await evaluate("key('End')");
  assert.equal(await evaluate("selected() === 0 && document.activeElement === rows().at(-1)"), true);
  const scroll = await evaluate<number>("document.querySelector('.shelf-side-scroll').scrollTop");
  assert.ok(scroll > 0);
  assert.deepEqual(await evaluate(headerPositions), beforeScroll);
  await evaluate("key('Enter')");
  await waitFor("document.querySelector('[data-shelf-collapse]') === document.activeElement");
  await waitFor("document.querySelector('[data-shelf-stage-shell]').dataset.expanded === 'true' && document.querySelector('[data-shelf-stage-workspace]').checkVisibility() && document.querySelector('[data-shelf-search]').checkVisibility() && rows().at(-1).getBoundingClientRect().bottom <= document.querySelector('[data-shelf-stage-workspace]').getBoundingClientRect().top");
  await evaluate("document.querySelector('[data-shelf-collapse]').click()");
  await waitFor("rows().at(-1) === document.activeElement");
  await waitFor("document.querySelector('[data-shelf-stage-shell]').dataset.expanded === 'false' && !document.querySelector('[data-shelf-stage-workspace]').checkVisibility() && document.querySelector('[data-shelf=directory]').checkVisibility()");
  assert.equal(await evaluate("document.querySelector('.shelf-side-scroll').scrollTop"), scroll);
  assert.equal(await evaluate("document.querySelector('[data-shelf-search]').value"), "Review");
});

test("A shelf dialog owns its keys and paste without moving or hiding the file behind it", async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { evaluate, waitFor, command, sessionId, shelf, requests } = browser;
  await shelf.admit({ filename: "second.md", bytes: Buffer.from("second"), mime: "text/markdown" });
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await waitFor("document.querySelectorAll('[data-shelf-item]').length === 2");
  const row = "document.querySelector('[data-shelf-item][aria-expanded=true]')";
  await evaluate("document.querySelector('[data-shelf-item]').click()");
  await waitFor(row);
  const current = await evaluate(row + ".dataset.shelfItem");
  await evaluate("document.querySelector('[data-shelf-side-more]').click()");
  await waitFor("document.querySelector('[data-shelf-note]').checkVisibility()");
  await evaluate("document.querySelector('[data-shelf-note]').click()");
  const dialog = "document.querySelector('[data-shelf-note-dialog]')";
  await waitFor(dialog + ".open");
  const before = requests.filter(line => line.startsWith("POST "));
  await evaluate(`(() => {
    const cancel = document.querySelector('[data-shelf-note-close]');
    cancel.focus();
    const data = new DataTransfer();
    data.setData('text/plain', 'only inside the dialog');
    cancel.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
  })()`);
  for (const [key, code] of [["ArrowDown", 40], ["Backspace", 8], ["Escape", 27]] as const) {
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code }, sessionId);
  }
  await waitFor("!" + dialog + ".open");
  assert.equal(await evaluate(row + "?.dataset.shelfItem"), current);
  assert.deepEqual(requests.filter(line => line.startsWith("POST ")), before);
  assert.equal((await shelf.snapshot()).materials.length, 2);
});

test("writing a note stores literal text, including a URL, without changing the clipboard", async t => {
  const browser = await openShelfBrowser(t, { empty: true }); if (!browser) return;
  const { shelf, evaluate, waitFor } = browser;
  const note = "https://example.invalid/notes";
  await evaluate("document.querySelector('[data-shelf-side-more]').click()");
  await waitFor("document.querySelector('[data-shelf-note]').checkVisibility()");
  await evaluate("document.querySelector('[data-shelf-note]').click()");
  await waitFor("document.querySelector('[data-shelf-note-dialog]').open");
  await evaluate(`{
    const form = document.querySelector('[data-shelf-note-form]');
    form.querySelector('textarea').value = ${JSON.stringify(note)};
    form.requestSubmit();
  }`);
  await waitFor(`document.querySelector('[data-shelf-preview]').innerText.includes(${JSON.stringify(note)})`);
  const snapshot = await shelf.snapshot();
  assert.equal(snapshot.clipboard.length, 0);
  assert.equal(snapshot.materials.length, 1);
  assert.equal(snapshot.materials[0]!.kind, "text");
  assert.equal(shelf.readFile(snapshot.materials[0]!.item_id).bytes.toString("utf8"), note);
});

test("Decision 91: Shelf pastes a plain-text note that starts with File:", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor } = browser;
  const note = "File: review notes\n\n  Keep this indentation and the ending.";
  await evaluate(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ${JSON.stringify(note)});
    document.querySelector('[data-shelf=workbench]').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  })()`);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('Keep this indentation and the ending.')");
  const snapshot = await shelf.snapshot();
  assert.equal(snapshot.clipboard[0]?.body, note);
  assert.equal(shelf.readFile(snapshot.materials[0]!.item_id).bytes.toString("utf8"), note);
});

test("W2-18-SHELF-OPEN-01: a selected clipboard ID opens its body on the mounted page and after remount", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor } = browser;
  const clip = await shelf.addClipboard("The original private clipboard body 7731"); assert.ok(clip);
  const select = `document.querySelector('[data-shelf=workbench]').dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{itemId:${JSON.stringify(clip.clip_id)}}}))`;
  await evaluate(select);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('clipboard body 7731')");
  assert.equal(await evaluate("document.querySelector('[data-shelf-chrome-tag]').textContent"), "剪贴板");
  await evaluate("window.oldShelf=document.querySelector('[data-shelf=workbench]');window.shelfParent=oldShelf.parentElement;oldShelf.remove()");
  await new Promise(resolve => setTimeout(resolve, 50));
  await evaluate(`shelfParent.append(oldShelf);bootShelf();${select}`);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('clipboard body 7731')");
  const material = (await shelf.snapshot()).materials[0]!;
  await evaluate(`oldShelf.dispatchEvent(new CustomEvent('molis-work:select-item',{detail:{itemId:${JSON.stringify(material.item_id)}}}))`);
  await waitFor("document.querySelector('[data-shelf-chrome-tag]').textContent.includes('材料')");
});

test("W2-18-SHELF-CACHE-01: owner edits invalidate same-ID text and an earlier file response cannot restore old bytes", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor, delayFile } = browser;
  const item = await shelf.admit({ filename: "editable.md", bytes: Buffer.from("# Original\n" + "a".repeat(25_000) + "\nORIGINAL_END"), mime: "text/markdown" });
  await evaluate(`window.dispatchEvent(new CustomEvent('molis:shelf-refresh',{detail:{item_ids:[${JSON.stringify(item.item_id)}]}}))`);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('ORIGINAL_END')");
  const revision = "JSON.parse(document.querySelector('[data-shelf-stage-shell]').dataset.assistantContext).object.version";
  const original = await evaluate(revision);
  const delayed = delayFile(); t.after(() => delayed.release());
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))"); await delayed.started;
  await shelf.writeCopy(item.item_id, "# Current\n" + "b".repeat(25_000) + "\nCURRENT_END", hashBytes(shelf.readFile(item.item_id).bytes));
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('CURRENT_END')");
  assert.notEqual(await evaluate(revision), original);
  const current = await evaluate(revision);
  delayed.release(); await new Promise(resolve => setTimeout(resolve, 100));
  const text = await evaluate<string>("document.querySelector('[data-shelf-preview]').textContent");
  assert.ok(text.includes("CURRENT_END")); assert.ok(!text.includes("ORIGINAL_END"));
  await evaluate("window.shelfRoot=document.querySelector('[data-shelf=workbench]');shelfRoot.hidden=true");
  await new Promise(resolve => setTimeout(resolve, 50));
  await shelf.writeCopy(item.item_id, "# Current\n" + "b".repeat(25_000) + "\nREVISED_END", hashBytes(shelf.readFile(item.item_id).bytes));
  await evaluate("shelfRoot.hidden=false");
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('REVISED_END')");
  assert.notEqual(await evaluate(revision), current, "an equal-length edit beyond the preview changes the assistant context version");
});

test("PCSYNC-15: Shelf browser draft typed over a newer owner write is kept in the editor and saved last-write-wins", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor } = browser;
  const original = "# Same prefix\n" + "a".repeat(25_000) + "OLD_TAIL";
  const item = await shelf.admit({ filename: "concurrent.md", bytes: Buffer.from(original), mime: "text/markdown" });
  await evaluate(`window.dispatchEvent(new CustomEvent('molis:shelf-refresh',{detail:{item_ids:[${JSON.stringify(item.item_id)}]}}))`);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('OLD_TAIL')");
  await evaluate("document.querySelector('[data-shelf-edit]').click()");
  await waitFor("Boolean(document.querySelector('[data-shelf-editor]'))");
  const changed = original.replace("OLD_TAIL", "NEW_TAIL");
  await shelf.writeCopy(item.item_id, changed, hashBytes(shelf.readFile(item.item_id).bytes));
  await evaluate("window.shelfDraft=document.querySelector('[data-shelf-editor]');shelfDraft.value='UNSAVED_BROWSER_DRAFT';shelfDraft.dispatchEvent(new Event('input',{bubbles:true}))");
  assert.equal(await evaluate("shelfDraft.value"), "UNSAVED_BROWSER_DRAFT", "the owner's write does not replace what the person is typing");
  // D6 (decision 88): a local save is last-write-wins, so finishing the edit saves the person's draft over the owner's newer bytes.
  await evaluate("document.querySelector('[data-shelf-edit]').click()");
  await waitFor("!document.querySelector('[data-shelf-editor]') && document.querySelector('[data-shelf-preview]').textContent.includes('UNSAVED_BROWSER_DRAFT')");
  assert.equal(shelf.readFile(item.item_id).bytes.toString("utf8"), "UNSAVED_BROWSER_DRAFT");
});

test("Leaving an unchanged editor uses the new copy or closes a removed preview", async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { evaluate, waitFor, requests, shelf } = browser;
  const first = (await shelf.snapshot()).materials[0]!;
  const refresh = () => evaluate("Promise.all(refreshers.map(run => run({ trigger: 'invalidated' })))");
  const edit = async () => {
    await evaluate("document.querySelector('[data-shelf-edit]').click()");
    await waitFor("document.querySelector('[data-shelf-editor]')");
  };
  const done = () => evaluate("document.querySelector('[data-shelf-edit]').click()");
  await evaluate(`document.querySelector('[data-shelf-item="${first.item_id}"]').click()`);
  await waitFor("document.querySelector('[data-shelf-edit]').checkVisibility()");
  await edit();
  await shelf.writeCopy(first.item_id, "other window", hashBytes(shelf.readFile(first.item_id).bytes));
  await refresh();
  assert.notEqual(await evaluate("document.querySelector('[data-shelf-editor]').value"), "other window");
  await done();
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('other window')");
  await edit();
  await shelf.hide(first.item_id);
  await refresh();
  assert.equal(await evaluate("document.querySelector('[data-shelf-editor]').value"), "other window");
  await done();
  await waitFor("document.querySelector('[data-shelf-stage-workspace]').hidden");
  assert.equal(await evaluate("JSON.parse(document.querySelector('[data-shelf-stage-shell]').dataset.assistantContext).object ?? null"), null);
  assert.equal(requests.includes("POST /api/platform/shelf/items/" + first.item_id + "/edit"), false);
});

for (const change of ["drop", "hide", "edit"] as const) {
  test(`An earlier save cannot roll back a later Shelf ${change}`, async t => {
    const browser = await openShelfBrowser(t); if (!browser) return;
    const { evaluate, waitFor, delayFile, requests, shelf } = browser;
    const first = (await shelf.snapshot()).materials[0]!;
    const path = "/items/" + first.item_id + "/edit";
    const held = delayFile(path, "POST");
    t.after(() => held.release());
    const edit = "document.querySelector('[data-shelf-edit]')";
    const preview = "document.querySelector('[data-shelf-preview]')";
    const context = "JSON.parse(document.querySelector('[data-shelf-stage-shell]').dataset.assistantContext).object";
    await evaluate(`document.querySelector('[data-shelf-item="${first.item_id}"]').click()`);
    await waitFor(edit + ".checkVisibility()");
    await evaluate(edit + ".click()");
    await waitFor("document.querySelector('[data-shelf-editor]')");
    await evaluate(`window.savedDraft = document.querySelector('[data-shelf-editor]');
      savedDraft.value = 'local edit'; savedDraft.dispatchEvent(new Event('input', { bubbles:true })); ${edit}.click()`);
    await held.started;
    assert.equal(shelf.readFile(first.item_id).bytes.toString(), "local edit");
    if (change === "drop") {
      await evaluate(`const files = new DataTransfer(); files.items.add(new File(['added later'], 'later.txt', { type:'text/plain' }));
        savedDraft.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:files }))`);
      await waitFor(`document.querySelector('[data-shelf-name="later.txt"]')`);
    } else {
      if (change === "hide") await shelf.hide(first.item_id);
      else await shelf.writeCopy(first.item_id, "other window", hashBytes(shelf.readFile(first.item_id).bytes));
      await evaluate("Promise.all(refreshers.map(run => run({ trigger: 'invalidated' })))");
    }
    assert.equal(await evaluate("savedDraft.isConnected && savedDraft.value"), "local edit");
    held.release();
    await waitFor("!savedDraft.isConnected");
    if (change === "drop") {
      await evaluate(`document.querySelector('[data-shelf-name="later.txt"]').click()`);
      await waitFor(preview + ".textContent.includes('added later')");
      assert.equal(await evaluate(context + ".id"), (await shelf.snapshot()).materials.find(row => row.name === "later.txt")?.item_id);
    } else if (change === "hide") {
      assert.equal(await evaluate("document.querySelector('[data-shelf-stage-workspace]').hidden"), true);
      assert.equal(await evaluate(context + " ?? null"), null);
    } else {
      await waitFor(preview + ".textContent.includes('other window')");
      assert.equal(await evaluate(context + ".version"), first.status + ":" + hashBytes(Buffer.from("other window")));
    }
    assert.equal(requests.filter(req => req === "POST /api/platform/shelf" + path).length, 1);
  });
}

test("Finishing a shelf edit keeps typing during the first save, including when a file lands", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { evaluate, waitFor, delayFile, requests, shelf } = browser;
  const first = (await shelf.snapshot()).materials[0]!;
  const entry = `document.querySelector('[data-shelf-item="${first.item_id}"]')`;
  const edit = "document.querySelector('[data-shelf-edit]')";
  const path = "/items/" + first.item_id + "/edit";
  const held = delayFile(path, "POST");
  t.after(() => held.release());
  await evaluate(entry + ".click()");
  await waitFor(edit + ".checkVisibility()");
  await evaluate(edit + ".click()");
  await waitFor("document.querySelector('[data-shelf-editor]')");
  await evaluate(`window.firstDraft = document.querySelector('[data-shelf-editor]');
    firstDraft.value = 'first'; firstDraft.dispatchEvent(new Event('input', { bubbles:true })); ${edit}.click()`);
  await held.started;
  await evaluate(`firstDraft.value += ' + later'; firstDraft.dispatchEvent(new Event('input', { bubbles:true }));
    firstDraft.dispatchEvent(new KeyboardEvent('keydown', { key:'Backspace', code:'Backspace', bubbles:true, cancelable:true }));
    const drop = new DataTransfer(); drop.items.add(new File(['new'], 'second.txt', { type:'text/plain' }));
    firstDraft.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:drop }))`);
  await waitFor(`document.querySelector('[data-shelf-name="second.txt"]')`);
  assert.equal(await evaluate("firstDraft.isConnected && firstDraft.value"), "first + later");
  assert.equal(requests.includes("POST /api/platform/shelf/items/" + first.item_id + "/hide"), false);
  held.release();
  await waitFor("!firstDraft.isConnected && document.querySelector('[data-shelf-preview]').textContent.includes('first + later')");
  assert.equal(shelf.readFile(first.item_id).bytes.toString("utf8"), "first + later");
  assert.equal(requests.filter(req => req === "POST /api/platform/shelf" + path).length, 2);
  await evaluate(`document.querySelector('[data-shelf-name="second.txt"]').click()`);
  await waitFor(`document.querySelector('[data-shelf-name="second.txt"][aria-expanded=true]')`);
  await evaluate(entry + ".click()");
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('first + later')");
  await evaluate(`${entry}.dispatchEvent(new MouseEvent('click', { bubbles:true, metaKey:true }))`);
  await waitFor(`${entry}.getAttribute('aria-selected') === 'false'`);
  assert.equal(await evaluate("JSON.parse(document.querySelector('[data-shelf-stage-shell]').dataset.assistantContext).object ?? null"), null);
});

test("an editor nobody sees never writes one material into another: left before its text was read, or its material hidden while it is open", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor, requests, delayFile } = browser;
  const whole = "第一份\n" + "a".repeat(25_000) + "\n第一份结尾";
  const first = await shelf.admit({ filename: "第一份.md", bytes: Buffer.from(whole), mime: "text/markdown" });
  const second = await shelf.admit({ filename: "第二份.md", bytes: Buffer.from("第二份原文"), mime: "text/markdown" });
  const third = await shelf.admit({ filename: "第三份.md", bytes: Buffer.from("第三份原文"), mime: "text/markdown" });
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  const row = (id: string) => `document.querySelector('[data-shelf-item="${id}"]')`, edit = "document.querySelector('[data-shelf-edit]')", editor = "Boolean(document.querySelector('[data-shelf-editor]'))";
  const pick = (id: string) => evaluate(`${row(id)}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`);
  /** Open, and read to its end: the file asked for next is the edit's own. */
  const open = async () => {
    await evaluate(`${row(first.item_id)}.click()`);
    await waitFor(`${edit}?.checkVisibility() && document.querySelector('[data-shelf-preview]').textContent.includes('第一份结尾')`);
  };
  const untouched = async () => {
    await evaluate(`${row(second.item_id)}.click()`);
    await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('第二份原文')");
    assert.equal(shelf.readFile(second.item_id).bytes.toString("utf8"), "第二份原文");
    assert.ok(!requests.includes(`POST /api/platform/shelf/items/${second.item_id}/edit`));
    await evaluate("document.querySelector('[data-shelf-collapse]').click()");
    await waitFor(`${row(second.item_id)}?.checkVisibility()`);
  };
  await waitFor(row(third.item_id));
  await open();
  const reading = delayFile(); t.after(() => reading.release());
  await evaluate(`${edit}.click()`);
  await reading.started;
  // Back to the list, and the same one picked there without opening it.
  await evaluate("document.querySelector('[data-shelf-collapse]').click()");
  await waitFor(`${row(first.item_id)}?.checkVisibility()`);
  await pick(first.item_id);
  assert.equal(await evaluate(`${edit}.disabled`), true, "its text is still being read");
  reading.release();
  await waitFor(`!${edit}.disabled`);
  assert.equal(await evaluate(editor), false, "no editor behind the list");
  await pick(second.item_id);
  await untouched();

  // Hidden by its key while it is edited: the editor goes with it, and what redraws the preview brings none back.
  await open();
  await evaluate(`${edit}.click()`);
  await waitFor(editor);
  await evaluate("(() => { const box = document.querySelector('[data-shelf-editor]'); box.value = 'typed before hiding'; box.dispatchEvent(new Event('input', {bubbles:true})); })()");
  await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true }))");
  await waitFor(`!${row(first.item_id)} && ${row(second.item_id)}?.checkVisibility()`);
  const savedAt = requests.indexOf(`POST /api/platform/shelf/items/${first.item_id}/edit`);
  assert.ok(savedAt >= 0 && savedAt < requests.indexOf(`POST /api/platform/shelf/items/${first.item_id}/hide`));
  await pick(second.item_id);
  await evaluate(`${row(third.item_id)}.querySelector('[data-shelf-row-action=hide]').click()`);
  await waitFor(`!${row(third.item_id)}`);
  assert.equal(await evaluate(editor), false, "no editor of what is gone");
  await untouched();
});

test("a copy or clip that could not be deleted says why in the list, and leaves what is open, being written or picked as it was", { timeout: 60_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor, loseAnswer, refuse } = browser, words = pageText("zh", "shelf");
  const first = await shelf.admit({ filename: "第一份.md", bytes: Buffer.from("第一份原文"), mime: "text/markdown" });
  const second = await shelf.admit({ filename: "第二份.md", bytes: Buffer.from("第二份原文"), mime: "text/markdown" });
  const clips = [await shelf.addClipboard("第一段剪贴板"), await shelf.addClipboard("第二段剪贴板")].map(clip => clip!.clip_id);
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  const row = (id: string) => `document.querySelector('[data-shelf-item="${id}"],[data-shelf-clip="${id}"]')`;
  const route = (id: string, what = "delete") => `POST /api/platform/shelf/${clips.includes(id) ? "clipboard" : "items"}/${id}/${what}`;
  const hint = "document.querySelector('[data-shelf-bar-hint]')", folded = "document.querySelector('[data-shelf-stage-workspace]').hidden";
  const busy = words("shelf.error.copy-busy"), said = (text: string) => waitFor(`${hint}.checkVisibility() && ${hint}.textContent.includes(${JSON.stringify(text)})`);
  const remove = (id: string) => evaluate(`${row(id)}.querySelector('[data-shelf-row-action=delete]').click()`);
  const pick = (id: string) => evaluate(`${row(id)}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))`);
  const backspace = () => evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true }))");
  await waitFor(row(second.item_id));

  // Nothing open: the reason stands over the list, and no page opens to say it.
  refuse(route(first.item_id), busy);
  await remove(first.item_id);
  await said(busy);
  assert.deepEqual(await evaluate(`[${folded}, Boolean(${row(first.item_id)})]`), [true, true]);

  // Several picked: the one pressed is not open, so its reason must not wait in a folded page.
  await pick(first.item_id); await pick(second.item_id);
  refuse(route(second.item_id), busy);
  await remove(second.item_id);
  await said(busy);
  assert.deepEqual(await evaluate(`[${folded}, document.querySelectorAll('[data-shelf-list=materials] .is-on').length]`), [true, 2]);
  await evaluate("document.querySelector('[data-shelf-multi]').click()");
  await evaluate("document.querySelector('[data-shelf-multi]').click()");

  // Open and being written: the editor keeps what was typed.
  await evaluate(`${row(first.item_id)}.click()`);
  await waitFor("document.querySelector('[data-shelf-edit]')?.checkVisibility() && document.querySelector('[data-shelf-preview]').textContent.includes('第一份原文')");
  await evaluate("document.querySelector('[data-shelf-edit]').click()");
  const editor = "document.querySelector('[data-shelf-editor]')";
  await waitFor(editor);
  await evaluate(`(() => { ${editor}.value = '刚写的一句'; ${editor}.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  refuse(route(first.item_id, "hide"), busy);
  await backspace();
  await said(busy);
  assert.equal(await evaluate(`${editor}?.value`), "刚写的一句");
  await evaluate("document.querySelector('[data-shelf-collapse]').click()");
  // Leaving the editor saves the text. The list can already be visible while it still ignores clicks.
  await waitFor(`${folded} && ${hint}.hidden && ${row(second.item_id)}?.checkVisibility()`);

  // No answer: nobody knows whether it is gone.
  const before = browser.requests.length;
  loseAnswer(route(second.item_id));
  await remove(second.item_id);
  await said(words("common.request-client.we-can-t-tell-whether-finished-refresh-page"));
  assert.equal(browser.requests.slice(before).filter(request => request === route(second.item_id)).length, 1);

  // Asked again and done: the reason goes with the row.
  await remove(first.item_id);
  await waitFor(`!${row(first.item_id)} && ${hint}.hidden`);

  // Of several clips the ones already gone leave the list.
  await evaluate("document.querySelector('[data-shelf-tab=clipboard]').click()");
  await waitFor(`${row(clips[0]!)}?.checkVisibility()`);
  await pick(clips[0]!); await pick(clips[1]!);
  refuse(route(clips[1]!), busy);
  await backspace();
  await said(busy);
  assert.deepEqual(await evaluate(`[Boolean(${row(clips[0]!)}), Boolean(${row(clips[1]!)})]`), [false, true]);
});

test("Shelf leaves an uneditable copy readable and explains the JSON capacity before opening the editor", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, requests, evaluate, waitFor } = browser;
  const text = "Edit buffer example\n" + "\t".repeat(1_500_000);
  const item = await shelf.admit({ filename: "large-edit.txt", bytes: Buffer.from(text), mime: "text/plain" });
  await evaluate(`window.dispatchEvent(new CustomEvent('molis:shelf-refresh',{detail:{item_ids:[${JSON.stringify(item.item_id)}]}}))`);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('Edit buffer example')");
  await evaluate("document.querySelector('[data-shelf-edit]').click()");
  await waitFor("document.querySelector('[data-shelf-bar-hint]').textContent.includes('JSON')");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-shelf-editor]'))"), false);
  assert.ok(!requests.some(request => request === `POST /api/platform/shelf/items/${item.item_id}/edit`));
  assert.ok(shelf.readFile(item.item_id).bytes.toString("utf8") === text);
});

// W2'-2 moved admission out of the page (Images calls `shelf.items.admit`), so the window event this guarded is gone; the
// guarantee stays on the window events Shelf still hears: only the one live mount answers, a detached one stays silent.
test("W2-18-SHELF-LIFETIME-01: a window event belongs to one live mount; a detached mount answers nothing", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { requests, evaluate } = browser;
  const reads = () => requests.filter(request => request === "GET /api/platform/shelf/").length;
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  await evaluate("window.shelfRoot=document.querySelector('[data-shelf=workbench]');window.shelfParent=shelfRoot.parentElement;shelfRoot.remove()");
  await pause(50);
  const refresh = "window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))";
  const detached = reads(); await evaluate(refresh); await pause(150);
  assert.equal(reads(), detached, "a detached mount reads nothing");
  await evaluate("shelfParent.append(shelfRoot);bootShelf();bootShelf()");
  await pause(150);
  const mounted = reads(); await evaluate(refresh); await pause(200);
  assert.equal(reads(), mounted + 1, "one live mount, one read");
});


test("Shelf follows the latest choice when an earlier drop or opening arrives late", async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { evaluate, waitFor, delayFile, delaySnapshot, requests, shelf } = browser;
  const drop = (name: string) => evaluate(`(() => {
    const files = new DataTransfer(); files.items.add(new File([${JSON.stringify(name)}], ${JSON.stringify(name + ".txt")}, { type:'text/plain' }));
    document.querySelector('[data-shelf=workbench]').dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:files }));
  })()`);
  const later = `document.querySelector('[data-shelf-name="later.txt"]')`;
  const early = `document.querySelector('[data-shelf-name="early.txt"]')`;
  const held = delayFile("/items", "POST");
  t.after(held.release);
  await drop("early");
  await held.started;
  await drop("later");
  await waitFor(later + "?.getAttribute('aria-expanded') === 'true'");
  const admit = (name: string) => shelf.admit({ filename: name, bytes: Buffer.from(name), mime: "text/plain" });
  const other = await admit("another.txt");
  held.release();
  await waitFor(`document.querySelector('[data-shelf-item="${other.item_id}"]')`);
  assert.equal(await evaluate(early + " && " + later + "?.getAttribute('aria-expanded')"), "true");
  assert.equal(requests.filter(request => request === "POST /api/platform/shelf/items").length, 2);
  const marker = await admit("visible-after-read.txt");
  const delayed = delaySnapshot();
  t.after(delayed.release);
  await evaluate(`document.querySelector('[data-shelf=workbench]').dispatchEvent(new CustomEvent('molis-work:select-item', { detail: { itemId: ${JSON.stringify(other.item_id)} } }))`);
  await delayed.started;
  await evaluate(early + ".click()");
  await waitFor(early + "?.getAttribute('aria-expanded') === 'true'");
  delayed.release();
  await waitFor(`document.querySelector('[data-shelf-item="${marker.item_id}"]')`);
  await evaluate("Promise.all(refreshers.map(run => run({ trigger: 'invalidated' })))");
  assert.equal(await evaluate(early + "?.getAttribute('aria-expanded')"), "true");
  assert.equal(await evaluate("JSON.parse(document.querySelector('[data-shelf-stage-shell]').dataset.assistantContext).object.id"), await evaluate(early + ".dataset.shelfItem"));
});

test("Shelf keeps the latest snapshot and releases global handlers across hide, detach and remount", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, requests, evaluate, waitFor, delaySnapshot } = browser;
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const reads = () => requests.filter(request => request === "GET /api/platform/shelf/").length;
  const delayed = delaySnapshot();
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))"); await delayed.started;
  await shelf.admit({ filename: "更新后的材料.md", bytes: Buffer.from("# 最新内容"), mime: "text/markdown" });
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await waitFor("document.querySelector('[data-shelf-list=materials]').textContent.includes('更新后的材料')");
  delayed.release(); await pause(100);
  assert.equal(await evaluate("document.querySelector('[data-shelf-list=materials]').textContent.includes('更新后的材料')"), true, "late earlier snapshot cannot erase a later read");
  await evaluate("window.shelfRoot=document.querySelector('[data-shelf=workbench]');window.shelfParent=shelfRoot.parentElement;shelfRoot.hidden=true");
  const hiddenReads = reads(); await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"); await pause(200); assert.equal(reads(), hiddenReads);
  await evaluate("shelfRoot.hidden=false");
  for (let n = 0; n < 100 && reads() === hiddenReads; n++) await pause(20);
  assert.equal(reads(), hiddenReads + 1, "returning reads authoritative data once");
  await pause(100); await evaluate("shelfRoot.remove()"); await pause(50);
  const detachedReads = reads();
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))"); await pause(100);
  assert.equal(reads(), detachedReads, "detached Shelf no longer listens to global refresh events");
  await evaluate("shelfParent.append(shelfRoot);bootShelf();bootShelf()");
  for (let n = 0; n < 100 && reads() === detachedReads; n++) await pause(20);
  assert.equal(reads(), detachedReads + 1);
  await pause(100); const mountedReads = reads();
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  for (let n = 0; n < 100 && reads() === mountedReads; n++) await pause(20);
  await pause(100); assert.equal(reads(), mountedReads + 1, "one current handler serves one refresh after remount");
});

test("Moving beyond recent clipboard items reveals the active row and deletes only that item", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor } = browser;
  for (const text of ["oldest", "third", "second", "newest"]) await shelf.addClipboard(text);
  const before = (await shelf.snapshot()).clipboard!;
  assert.equal(before.length, 4);
  const row = (i: number) => `document.querySelector('[data-shelf-clip="${before[i]!.clip_id}"]')`;
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await waitFor(row(2));
  await evaluate(`document.querySelector('[data-shelf-tab=clipboard]').click()`);
  assert.equal(await evaluate(`Boolean(${row(3)})`), false);
  await evaluate(row(2) + ".click()");
  await waitFor(row(2) + ".getAttribute('aria-expanded') === 'true'");
  await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles:true, key:'ArrowDown', code:'ArrowDown' }))");
  await waitFor(row(3) + "?.getAttribute('aria-expanded') === 'true'");
  await evaluate("document.querySelector('[data-shelf-more]').click()");
  await waitFor("document.querySelector('[data-shelf-file-action=delete]').checkVisibility()");
  await evaluate("document.querySelector('[data-shelf-file-action=delete]').click()");
  await waitFor(`confirmed.length === 1 && !${row(3)}`);
  assert.deepEqual((await shelf.snapshot()).clipboard!.map(c => c.clip_id), before.slice(0, 3).map(c => c.clip_id));
});

// specs/visual-ui-experience VUX-19: copying a clip says how it went. Copied only once the clipboard took it; a refusal is said
// on the button, and the clip is not made current on the Shelf while the clipboard does not hold it.
test("VUX-19: a clip's copy is said on its button, a refused clipboard included, and a refusal makes nothing current", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, requests, evaluate, waitFor, command, sessionId } = browser;
  const clip = await shelf.addClipboard("复制到剪贴板的一段话 4471"); assert.ok(clip);
  const next = await shelf.addClipboard("下一条文字 5549"); assert.ok(next);
  await command("Page.reload", {}, sessionId);
  const row = `document.querySelector('[data-shelf-clip=${JSON.stringify(clip.clip_id)}]')`;
  await waitFor(`${row} && ${moreReady}`);
  await evaluate("document.querySelector('[data-shelf-tab=clipboard]').click()");
  await waitFor(`${row}.checkVisibility()`);
  await evaluate(`(() => { window.allowCopy = false; window.copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: (text) => window.allowCopy ? (window.copied.push(text), Promise.resolve()) : Promise.reject(new Error('denied')) } }); })()`);
  const promoted = () => requests.filter(line => line === "POST /api/platform/shelf/clipboard").length;
  const before = promoted();
  await evaluate(`${row}.querySelector('[data-shelf-row-action=copy]').click()`);
  await waitFor(`${row}.querySelector('[data-shelf-row-action=copy]')?.dataset.copy === 'failed'`);
  assert.equal(promoted(), before, "a refused copy does not make the clip current");
  await evaluate("window.allowCopy = true");
  await evaluate(`document.querySelector('[data-shelf-clip=${JSON.stringify(clip.clip_id)}] [data-shelf-row-action=copy]').click()`);
  await waitFor("window.copied.length === 1");
  assert.deepEqual(await evaluate("window.copied"), ["复制到剪贴板的一段话 4471"]);
  await waitFor(`${row}.querySelector('[data-shelf-current]') && ${row}.querySelector('[data-shelf-row-action=copy]').dataset.copy === 'done'`);
  assert.equal(promoted(), before + 1, "a copy the clipboard took makes the clip current once");
  const second = `document.querySelector('[data-shelf-clip=${JSON.stringify(next.clip_id)}]')`;
  const menuCopy = "document.querySelector('[data-shelf-more-menu] [data-shelf-file-action=copy]')";
  await evaluate(`${second}.click()`);
  await waitFor(`${second}.getAttribute('aria-expanded') === 'true'`);
  await evaluate("document.querySelector('[data-shelf-more]').click()");
  await waitFor(menuCopy + "?.checkVisibility()");
  await evaluate(menuCopy + ".click()");
  await waitFor(`${second}.querySelector('[data-shelf-current]')`);
  assert.deepEqual(await evaluate("window.copied"), [clip.body, next.body]);
  assert.equal(promoted(), before + 2);
  assert.equal(await evaluate(`!!${second}.querySelector('[data-shelf-row-action=copy]')`), true);
  await evaluate(`${row}.click()`);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('4471')");
  await evaluate("document.querySelector('[data-shelf-more]').click()");
  await waitFor(menuCopy + "?.checkVisibility()");
  await evaluate("window.allowCopy = false; " + menuCopy + ".click()");
  await waitFor(`${row}.querySelector('[data-shelf-row-action=copy]').dataset.copy === 'failed'`);
  assert.equal(promoted(), before + 2);
  assert.equal((await shelf.snapshot()).current_clip_id, next.clip_id);
});

test("a late clipboard copy updates the current marker and leaves the newer file editor attached to its file", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor, command, sessionId } = browser;
  const file = (await shelf.snapshot()).materials[0]!;
  const clip = await shelf.addClipboard("Copied from the second row"); assert.ok(clip);
  await shelf.addClipboard("Previously current");
  await command("Page.reload", {}, sessionId);
  const row = `document.querySelector('[data-shelf-clip=${JSON.stringify(clip.clip_id)}]')`;
  const press = (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await waitFor(`${row} && ${moreReady}`);
  await press("[data-shelf-tab=clipboard]");
  await evaluate("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied = text; } } })");
  const held = browser.delayFile("/clipboard", "POST");
  t.after(held.release);
  await evaluate(`${row}.querySelector('[data-shelf-row-action=copy]').click()`);
  await held.started;
  assert.equal(await evaluate("window.copied"), clip.body);
  await press("[data-shelf-tab=materials]");
  await press(`[data-shelf-item="${file.item_id}"]`);
  await waitFor("document.querySelector('[data-shelf-edit]').checkVisibility()");
  await press("[data-shelf-edit]");
  await waitFor("document.querySelector('[data-shelf-editor]')");
  await evaluate("window.draft = document.querySelector('[data-shelf-editor]'); draft.focus(); draft.value = 'New draft'; draft.dispatchEvent(new Event('input', { bubbles: true }))");
  held.release();
  await waitFor(`${row}?.querySelector('[data-shelf-current]')`);
  assert.equal(await evaluate("draft.isConnected && document.activeElement === draft && draft.value"), "New draft");
  assert.equal(await evaluate("document.querySelector('[data-shelf-tab=materials]').getAttribute('aria-pressed')"), "true");
  await press("[data-shelf-edit]");
  await waitFor("!document.querySelector('[data-shelf-editor]') && document.querySelector('[data-shelf-preview]').textContent.includes('New draft')");
  assert.equal(shelf.readFile(file.item_id).bytes.toString("utf8"), "New draft");
  assert.equal((await shelf.snapshot()).current_clip_id, clip.clip_id);
});

test("a run says where it is, then which materials went in: the one left out says why on its own row", { timeout: 60_000 }, async t => {
  const reading = Promise.withResolvers<void>(), writing = Promise.withResolvers<void>();
  let extracted = 0, answer: () => string = () => "# 要点\n\n东门进，18:30 开门。";
  const materials: ShelfMaterialPorts = { extract: async (source, options) => { if (++extracted === 2) await reading.promise; return extractMaterial(source, options); } };
  const ai = shelfAiPorts({
    choices: () => [{ provider_id: "test", model_id: "m", label: "Test", vision: true, reasoning_effort: false }], availability: () => ({ available: true }),
    complete: async () => { await writing.promise; return { text: answer(), validateResult: () => {} }; },
  }, materials);
  const page = await openShelfBrowser(t, { ports: { materials, ai }, empty: true }); if (!page) return;
  const { shelf, evaluate, waitFor } = page;
  for (const [filename, bytes] of [["说明.md", Buffer.from("Doors open at 18:30.")], ["通知.pdf", createExtractablePdf("East gate only.")], ["空白.pdf", createExtractablePdf(" ")]] as const) await shelf.admit({ filename, bytes });
  // Admitting a PDF reads it once for its preview; the run's own count starts here.
  extracted = 0;
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  const row = (name: string) => `[...document.querySelectorAll('[data-shelf-list=materials] [data-shelf-item]')].find(node => node.dataset.shelfName === '${name}')`;
  await waitFor(row("空白.pdf"));
  // ⌘-click adds to the choice; a plain click on one of them opens all of them.
  for (const name of ["说明.md", "通知.pdf", "空白.pdf"]) await evaluate(`${row(name)}.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,metaKey:true}))`);
  await evaluate(`${row("说明.md")}.click()`);
  await waitFor("document.querySelector('[data-shelf-act=combine]:not(:disabled)')");
  await evaluate("document.querySelector('[data-shelf-act=combine]').click()");
  await evaluate("document.querySelector('[data-shelf-run]').click()");
  const line = "document.querySelector('[data-shelf-run-line]').textContent";
  await waitFor(`${line} === '正在读取第 2 / 3 份…'`);
  reading.resolve();
  await waitFor(`${line}.includes('整合')`);
  answer = () => { throw Object.assign(new Error("busy"), { code: "model.busy" }); };
  writing.resolve();
  await waitFor("document.querySelector('[data-shelf-stage]').classList.contains('can-retry')");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-shelf-kept]')).display"), "block", "it says the materials are still there");
  answer = () => "# 要点\n\n东门进，18:30 开门。";
  await evaluate("document.querySelector('[data-shelf-run]').click()");
  await waitFor("document.querySelector('[data-shelf-use]')?.textContent.includes('已使用 2 份，1 份未使用')");
  assert.match(await evaluate<string>("document.querySelector('[data-shelf-use]').textContent"), /空白\.pdf 未使用：不包含可读文字/u);
  // The result covers the list: back in the list, the row says it.
  await evaluate("document.querySelector('[data-shelf-collapse]').click()");
  await waitFor(`${row("空白.pdf")}?.querySelector('[data-shelf-use-note]')?.getClientRects().length > 0`);
  assert.equal(await evaluate(`${row("空白.pdf")}.querySelector('[data-shelf-use-note]').textContent`), "未使用：不包含可读文字");
  assert.equal(await evaluate(`Boolean(${row("说明.md")}.querySelector('[data-shelf-use-note]'))`), false);
});

test("an action takes what the platform can read: Word shows its text and runs here, a film says why it cannot, and one of each names the film", { timeout: 60_000 }, async t => {
  const page = await openShelfBrowser(t, { ports: { materials: { extract: extractMaterial, imageTextAvailable: () => true }, ai: shelfTestAi() }, empty: true }); if (!page) return;
  const { shelf, evaluate, waitFor } = page;
  await shelf.admitFile({ filename: "报价.docx", bytes: wordDocument("椅子 120 把，周五前送到") });
  await shelf.admitFile({ filename: "彩排.mp4", bytes: Buffer.from("not a film") });
  await shelf.admitFile({ filename: "报价.xlsx", bytes: Buffer.from(xlsx([["价格|元", "A&amp;B"], ["8", "2 * 3 * 4"]])) });
  await shelf.admitFile({ filename: "长文.docx", bytes: Buffer.from(wordDocument(Array.from({ length: 4_000 }, (_, n) => `第 ${n} 条。`).join(""))) });
  await shelf.admitFile({ filename: "录屏.mov", reference_only: true, size_bytes: 900_000_000 });
  await shelf.admitFile({ filename: "IMG_0042.HEIC", bytes: Buffer.from("not a photo") });
  await shelf.admitFolder({ name: "资料", entries: [{ relative: "录音.m4a", bytes: Buffer.from([0, 1, 2]) }] });
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  const row = (name: string) => `[...document.querySelectorAll('[data-shelf-list=materials] [data-shelf-item]')].find(node => node.dataset.shelfName === '${name}')`;
  const act = (id: string) => `document.querySelector('[data-shelf-act=${id}]')`, hint = "document.querySelector('[data-shelf-bar-hint]')", shown = "document.querySelector('[data-shelf-preview]').innerText";
  const back = async () => { await evaluate("document.querySelector('[data-shelf-collapse]').click()"); };
  await waitFor(row("报价.docx"));

  await evaluate(`${row("报价.docx")}.click()`);
  await waitFor(`${act("translate")} && !${act("translate")}.disabled && ${shown}.includes('椅子 120 把，周五前送到')`);
  assert.equal(await evaluate(`${hint}.hidden`), true);
  await back();

  await evaluate(`${row("彩排.mp4")}.click()`);
  await waitFor(`${hint}.textContent === '「彩排.mp4」不可用：不支持这种格式'`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-shelf-act]')].map(node => [node.disabled, node.title])`), Array(7).fill([true, "不支持这种格式"]));
  await waitFor(`${shown}.includes('不支持这种文件格式')`);
  assert.doesNotMatch(await evaluate<string>(shown), /not a film/u);
  await back();

  // The photo's format is this Mac's to read and not a model's: one action stays, the others say why they do not.
  await evaluate(`${row("IMG_0042.HEIC")}.click()`);
  await waitFor(`${act("extract")} && !${act("extract")}.disabled`);
  assert.deepEqual(await evaluate(`[${act("summarize")}.disabled, ${act("summarize")}.title, ${hint}.textContent]`), [true, "不支持这种格式", "「IMG_0042.HEIC」仅支持本机提取文字：当前模型无法读取此格式"]);
  await back();

  // A table's cells keep what was typed in them: the escapes the reader writes are never shown, and none of them opens a column.
  await evaluate(`${row("报价.xlsx")}.click()`);
  await waitFor("document.querySelector('[data-shelf-preview] table')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-shelf-preview] tr')].map(line => [...line.children].map(cell => cell.textContent))"), [["价格|元", "A&B"], ["8", "2 * 3 * 4"]]);
  await back();
  await evaluate(`${row("长文.docx")}.click()`);
  await waitFor(`${shown}.includes('此处仅显示开头部分内容')`);
  // A refresh of the shelf draws it again from what was read: no second read, and nothing blinks.
  const reads = () => page.requests.filter(request => request.endsWith("/text")).length, before = reads();
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await waitFor(`${shown}.includes('此处仅显示开头部分内容')`);
  assert.equal(reads(), before);
  await back();

  // Kept by its place only: the pane must not say that a copy is here.
  await evaluate(`${row("录屏.mov")}.click()`);
  await waitFor(`${shown}.includes('置物架中没有可读取的副本')`);
  assert.doesNotMatch(await evaluate<string>(shown), /副本已保存/u);
  assert.equal(reads(), before);
  await back();

  for (const name of ["报价.docx", "彩排.mp4"]) await evaluate(`${row(name)}.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,metaKey:true}))`);
  await evaluate(`${row("报价.docx")}.click()`);
  await waitFor(`${hint}.textContent.includes('彩排.mp4')`);
  assert.deepEqual(await evaluate(`[${act("combine")}.disabled, ${act("combine")}.title]`), [true, "「彩排.mp4」不可用：不支持这种格式"]);
  await back();

  // Inside a folder a file is shown by the same rule.
  await evaluate(`${row("资料")}.querySelector('.shelf-glyph').click()`);
  await waitFor("document.querySelector('[data-shelf-child=\"录音.m4a\"]')");
  await evaluate("document.querySelector('[data-shelf-child=\"录音.m4a\"]').click()");
  await waitFor(`${shown}.includes('暂不支持在此预览此类型文件')`);
  await back();

  await evaluate(`${row("报价.docx")}.click()`);
  await waitFor(`${act("extract")} && !${act("extract")}.disabled`);
  await evaluate(`${act("extract")}.click()`);
  await evaluate("document.querySelector('[data-shelf-run]').click()");
  await waitFor("document.querySelector('[data-shelf-use]')?.textContent.includes('已使用 1 份')");
  assert.match(await evaluate<string>(shown), /椅子 120 把，周五前送到/u);
});

test("a run whose answer is lost is never offered as a new one: a run under way is looked up, a start nobody confirmed is only told", { timeout: 60_000 }, async t => {
  let release = Promise.withResolvers<void>(), asked = 0;
  const materials: ShelfMaterialPorts = { extract: extractMaterial };
  const ai = shelfAiPorts({
    choices: () => [{ provider_id: "test", model_id: "m", label: "Test", vision: true, reasoning_effort: false }], availability: () => ({ available: true }),
    complete: async () => { asked++; await release.promise; return { text: "# Done", validateResult: () => {} }; },
  }, materials);
  const page = await openShelfBrowser(t, { ports: { materials, ai } }); if (!page) return;
  const { evaluate, waitFor, loseAnswer, requests } = page;
  const starts = () => requests.filter(request => request === "POST /api/platform/shelf/jobs").length;
  const start = async () => {
    await evaluate("document.querySelector('[data-shelf-list=materials] [data-shelf-item]').click()");
    await waitFor("document.querySelector('[data-shelf-act=summarize]:not(:disabled)')");
    await evaluate("document.querySelector('[data-shelf-act=summarize]').click()");
    await evaluate("(() => {const run=document.querySelector('[data-shelf-run]');run.click();run.click()})()");
  };
  const failed = "document.querySelector('[data-shelf-stage]').classList.contains('is-fail')", retryable = "document.querySelector('[data-shelf-stage]').classList.contains('can-retry')";
  await start();
  await waitFor("document.querySelector('[data-shelf-stage]').classList.contains('is-run')");
  for (const deadline = Date.now() + 10_000; !asked; ) { assert.ok(Date.now() < deadline, "the model was asked"); await new Promise(resolve => setTimeout(resolve, 20)); }
  loseAnswer("GET /api/platform/shelf/jobs/");
  await evaluate("window.dispatchEvent(new CustomEvent('molis:shelf-refresh'))");
  await waitFor(failed);
  assert.equal(await evaluate(retryable), false, "it is still running: no button that would start another");
  release.resolve();
  await evaluate("document.querySelector('[data-shelf-run-line] button').click()");
  await waitFor("document.querySelector('[data-shelf-use]')?.textContent.includes('已使用 1 份')");
  assert.deepEqual([starts(), asked], [1, 1], "it was looked up, not run again");
  await evaluate("document.querySelector('[data-shelf-collapse]').click()");
  release = Promise.withResolvers();
  t.after(() => release.resolve());
  loseAnswer("POST /api/platform/shelf/jobs");
  await start();
  await waitFor(failed);
  assert.equal(await evaluate(retryable), false, "nobody knows whether it started: no button that might pay twice");
  assert.equal(starts(), 2);
  await evaluate("document.querySelector('[data-shelf-back]').click()");
  // Back from a failed action keeps the material open. Fold it before selecting it again.
  await waitFor("document.querySelector('[data-shelf-search]').checkVisibility({visibilityProperty:true})");
  await evaluate("document.querySelector('[data-shelf-list=materials] [aria-expanded=true]').click()");
  await waitFor("document.querySelector('[data-shelf-stage-workspace]').hidden");
  // The browser sent it again by itself, and the Host answers that it already has this one.
  loseAnswer("POST /api/platform/shelf/jobs", { status: 409, body: { error: "already submitted", code: "request.in_flight" } });
  await start();
  await waitFor(`${failed} && document.querySelector('[data-shelf-run-line]').textContent.includes('already submitted')`);
  assert.equal(await evaluate(retryable), false);
});

test("Shelf keeps the confirmation reachable on a narrow screen with a long action name", async t => {
  const page = await openShelfBrowser(t, { locale: "en", ports: { materials: { extract: extractMaterial }, ai: shelfTestAi() } });
  if (!page) return;
  const { evaluate, waitFor, command, sessionId, shelf } = page;
  await command("Emulation.setDeviceMetricsOverride", { width: 288, height: 380, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const name = "WeeklyPlanning".repeat(5);
  await saveShelfSettings(shelf, { shortcuts: [{ id: "mine", name, kinds: [], prompt: "Summarize for Monday.", replaces: "summarize" }] });
  await evaluate("Promise.all(refreshers.map(run => run({ trigger: 'invalidated' })))");
  await evaluate("document.querySelector('[data-shelf-list=materials] [data-shelf-item]').click()");
  await waitFor("document.querySelector('[data-shelf-act=summarize]:not(:disabled)')");
  await evaluate("document.querySelector('[data-shelf-act=summarize]').click()");
  await waitFor("document.querySelector('[data-shelf-confirm-title]').textContent.includes(" + JSON.stringify(name) + ")");
  assert.deepEqual(await evaluate(`(() => {
    const drawer = document.querySelector('[data-shelf-drawer]');
    const run = drawer.querySelector('[data-shelf-run]');
    run.focus();
    const rect = run.getBoundingClientRect();
    const plate = drawer.querySelector('[data-shelf-seg-plate]');
    const count = document.createRange();
    count.selectNodeContents(drawer.querySelector('[data-shelf-confirm-count]'));
    return [drawer.scrollWidth <= drawer.clientWidth, document.elementFromPoint(rect.left + 5, rect.top + 5) === run,
      count.getClientRects().length, getComputedStyle(plate).transitionDuration];
  })()`), [true, true, 1, "0s"]);
});

test("Settings › Shelf ignores a delayed list of materials from the previous editor", async t => {
  const page = await openShelfBrowser(t, { settings: true }); if (!page) return;
  const { evaluate, waitFor, delaySnapshot, shelf } = page;
  const open = "document.querySelector('[data-shelf-action-slot=summarize] [data-shelf-action-edit]').click()";
  const delayed = delaySnapshot(); t.after(delayed.release);
  await evaluate(open);
  await delayed.started;
  await evaluate("document.querySelector('[data-shelf-recipe-close]').click()");
  const newest = await shelf.admit({ filename: "latest.md", bytes: Buffer.from("second") });
  await evaluate(open);
  const present = `!!document.querySelector('[data-shelf-try-item="${newest.item_id}"]')`;
  await waitFor(present);
  delayed.release();
  await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  assert.equal(await evaluate(present), true);
});

test("Settings › Shelf changes a built-in recipe, tries it without filing anything, restores it, and adds one of the person's own", { timeout: 60_000 }, async t => {
  const asked: { data: string; prompt_id: string }[] = [];
  let release: Promise<void> | undefined;
  const materials: ShelfMaterialPorts = { extract: extractMaterial };
  const ai = shelfAiPorts({
    choices: () => [{ provider_id: "test", model_id: "m", label: "Test", vision: true, reasoning_effort: false }], availability: () => ({ available: true }),
    complete: async prompt => { asked.push(prompt); await release; return { text: "TRIED", validateResult: () => {} }; },
  }, materials);
  const page = await openShelfBrowser(t, { ports: { materials, ai }, settings: true }); if (!page) return;
  const { shelf, evaluate, waitFor, loseAnswer } = page;
  const type = (field: string, value: string) => evaluate(`(()=>{const node=document.querySelector('[data-shelf-${field}]');node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const press = (selector: string) => evaluate(`document.querySelector('${selector}').click()`);
  const edit = async (slot: string, title: string) => { await press(`[data-shelf-action-slot="${slot}"] [data-shelf-action-edit]`); await waitFor(`document.querySelector('[data-shelf-recipe-form] h3')?.textContent === '${title}' && document.querySelector('[data-shelf-try-item]')`); };
  const saved = "document.querySelector('[data-shelf-recipe-said]')?.textContent === '已保存'", row = (slot: string) => `document.querySelector('[data-shelf-action-slot="${slot}"]').textContent`;
  const method = pagePack("shelf", "zh").messages["shelf.recipe.translate.method"] as string;

  await edit("translate", "翻译材料");
  assert.equal(await evaluate("document.querySelector('[data-shelf-recipe-prompt]').value"), method, "it opens with the whole built-in method");
  assert.equal(await evaluate("document.querySelector('[data-shelf-recipe-save]').disabled"), true);
  assert.deepEqual(await evaluate("(node => [node.value, node.placeholder])(document.querySelector('[data-shelf-recipe-name]'))"), ["", "翻译材料"], "its own title is only shown, so a draft kept in one language does not become its name in another");
  await type("recipe-prompt", "译得口语一点。");
  await edit("summarize", "总结材料");
  // Another window saves other words for it meanwhile, and this page hears of it: what was typed here is still what comes back.
  await saveShelfSettings(shelf, { shortcuts: [{ id: "elsewhere", name: "", kinds: [], prompt: "另一个窗口存的。", replaces: "translate" }] });
  await press('[data-shelf-action-slot="summarize"] [data-shelf-action-move=down]');
  await waitFor(`${row("translate")}.includes('已自定义')`);
  await edit("translate", "翻译材料");
  assert.equal(await evaluate("document.querySelector('[data-shelf-recipe-prompt]').value"), "译得口语一点。", "what was typed waits while another recipe is open");

  // Leaving Settings, or hiding the window, takes this page away; what was typed is there when it comes back, with the recipe open.
  await evaluate("document.body.innerHTML = window.drawnPage; mountShelf = remountShelf(); bootShelf()");
  await waitFor("document.querySelector('[data-shelf-recipe-form] h3')?.textContent === '翻译材料' && document.querySelector('[data-shelf-recipe-prompt]').value === '译得口语一点。' && document.querySelector('[data-shelf-try-item]')");
  assert.equal(await evaluate("document.querySelector('[data-shelf-recipe-kept]').hidden"), false, "it says the words were kept, and since when");

  await saveShelfSettings(shelf, { shortcuts: [], action_order: SHELF_BUTTONS.map(button => button.recipe) });

  const before = shelf.snapshot();
  await type("try-option", "ja");
  await press("[data-shelf-try-run]");
  await waitFor("document.querySelector('[data-shelf-try-result]')?.textContent.includes('TRIED')");
  assert.deepEqual(JSON.parse(asked[0]!.data), { recipe: "translate", option: "ja", user_instruction: "译得口语一点。", choice_name: "日本語", choice_requirement: "Translate into Japanese." });
  assert.deepEqual(shelf.snapshot(), before, "a try files nothing and saves nothing");
  await type("try-option", "ko");
  const previous = pagePack("shelf", "zh").messages["shelf.recipes.previous-trial"];
  assert.equal(await evaluate("document.querySelector('[data-shelf-try-said]').textContent"), previous);
  const held = Promise.withResolvers<void>();
  release = held.promise; t.after(() => held.resolve());
  await press("[data-shelf-try-run]");
  await waitFor("!document.querySelector('[data-shelf-try-stop]').hidden");
  await press("[data-shelf-try-stop]");
  await waitFor("document.querySelector('[data-shelf-try-stop]').hidden && !document.querySelector('[data-shelf-try-run]').disabled");
  release = undefined;

  // Meanwhile the Shelf at the side hides a recipe and Settings in another window changes one: saving here keeps both.
  await saveShelfSettings(shelf, { hidden_actions: ["to_markdown"], shortcuts: [{ id: "elsewhere", name: "", kinds: [], prompt: "别处改的。", replaces: "summarize" }] });
  await press("[data-shelf-recipe-save]");
  await waitFor(saved);
  assert.deepEqual([shelf.settings().hidden_actions, shelf.settings().shortcuts.map(action => action.replaces)], [["to_markdown"], ["summarize", "translate"]]);
  assert.equal(shelf.settings().shortcuts[0]!.id, "elsewhere");
  assert.notEqual(shelf.settings().shortcuts[1]!.id, "elsewhere", "a reused id stays with the other recipe");
  assert.equal(await evaluate("document.querySelector('[data-shelf-recipe-kept]').hidden"), true);
  await saveShelfSettings(shelf, { hidden_actions: [], shortcuts: shelf.settings().shortcuts.filter(action => action.replaces === "translate") });
  assert.match(await evaluate<string>(row("translate")), /已自定义/u);
  assert.deepEqual(shelf.settings().shortcuts.map(({ name, prompt, kinds, replaces }) => ({ name, prompt, kinds, replaces })), [{ name: "", prompt: "译得口语一点。", kinds: [], replaces: "translate" }]);
  assert.deepEqual(shelf.settings().action_order, before.settings.action_order, "it stays in the built-in recipe's place");
  await press("[data-shelf-recipe-restore]");
  await waitFor("!document.querySelector('[data-shelf-recipe-restore]')");
  assert.deepEqual(await evaluate("confirmed.splice(0)"), ["将「翻译材料」恢复为内置默认？"]);
  assert.deepEqual(shelf.settings().shortcuts, []);
  assert.equal(await evaluate("document.querySelector('[data-shelf-recipe-prompt]').value"), method);
  // Unsaved words come back every time, so they can be dropped: what is saved is shown again, now and after the page comes back.
  await type("recipe-prompt", "");
  await press("[data-shelf-recipe-discard]");
  await waitFor(`document.querySelector('[data-shelf-recipe-prompt]').value === ${JSON.stringify(method)} && document.querySelector('[data-shelf-recipe-discard]').hidden`);
  assert.deepEqual(await evaluate("[confirmed.splice(0), [...draftStore.keys()]]"), [["放弃「翻译材料」中未保存的更改？"], []]);

  await press("[data-shelf-recipe-add]");
  await waitFor("document.querySelector('[data-shelf-recipe-form] h3')?.textContent === '新快捷操作'");
  await type("recipe-prompt", "挑出要准备的东西，一行一件。");
  await press("[data-shelf-recipe-save]");
  await waitFor("document.querySelector('[data-shelf-recipe-said]').textContent === '请为这个快捷操作输入名称。'");
  assert.deepEqual(shelf.settings().shortcuts, []);
  await type("recipe-name", "要准备的东西");
  for (const kind of ["pdf", "text", "website", "file"]) await press(`[data-shelf-recipe-kind="${kind}"]`);
  await evaluate("document.body.innerHTML = window.drawnPage; mountShelf = remountShelf(); bootShelf()");
  await waitFor("document.querySelector('[data-shelf-recipe-name]')?.value === '要准备的东西' && document.querySelectorAll('[data-shelf-recipe-kind]:checked').length === 1");
  // Saved, though the list cannot be read again right after: the editor is not left locked.
  loseAnswer("GET /api/platform/shelf/settings", { status: 500, body: { error: "settings unread", code: "shelf.failed", recovery: "retry" } });
  await press("[data-shelf-recipe-save]");
  await waitFor(saved);
  assert.equal(await evaluate("document.querySelector('[data-shelf-recipe-prompt]').disabled"), false);
  assert.match(await evaluate<string>("document.querySelector('[data-shelf-settings-error]').textContent"), /settings unread/u);
  const [first] = shelf.settings().shortcuts, firstRow = `document.querySelector('[data-shelf-action-slot="shortcut:${first!.id}"]')`;
  assert.deepEqual(first?.kinds, ["markdown"]);
  await press("[data-shelf-settings-error] button");
  await waitFor(firstRow);
  // Deleted in another window while words are being typed here: saving adds it again instead of doing nothing.
  await saveShelfSettings(shelf, { shortcuts: [] });
  await type("recipe-name", "要准备的东西");
  await type("recipe-prompt", "挑出要准备的东西，一行一件，写清谁负责。");
  await press('[data-shelf-action-slot="summarize"] [data-shelf-action-move=down]');
  await waitFor(`!${firstRow}`);
  await press("[data-shelf-recipe-save]");
  await waitFor(saved);
  const [own] = shelf.settings().shortcuts;
  assert.equal(own?.prompt, "挑出要准备的东西，一行一件，写清谁负责。");
  assert.equal(own?.name, "要准备的东西");
  assert.equal(shelf.settings().action_order.at(-1), `shortcut:${own!.id}`);
  await press("[data-shelf-recipe-delete]");
  await waitFor(`!document.querySelector('[data-shelf-action-slot="shortcut:${own!.id}"]')`);
  assert.deepEqual(shelf.settings().shortcuts, []);
});

test("the Shelf follows a recipe changed in Settings while it is open: the run uses the words kept now, and changing the bar keeps them", { timeout: 60_000 }, async t => {
  const asked: { data: string }[] = [], materials: ShelfMaterialPorts = { extract: extractMaterial };
  const ai = shelfAiPorts({
    choices: () => [{ provider_id: "test", model_id: "m", label: "Test", vision: true, reasoning_effort: false }], availability: () => ({ available: true }),
    complete: async prompt => { asked.push(prompt); return { text: "# Done", validateResult: () => {} }; },
  }, materials);
  const page = await openShelfBrowser(t, { ports: { materials, ai } }); if (!page) return;
  const { shelf, evaluate, waitFor } = page;
  const press = (selector: string) => evaluate(`document.querySelector('${selector}').click()`);
  const pick = async () => { await press("[data-shelf-list=materials] [data-shelf-item]"); await waitFor("document.querySelector('[data-shelf-act=translate]:not(:disabled)')"); };
  const words = (prompt: string) => saveShelfSettings(shelf, { shortcuts: [{ id: "mine", name: "", kinds: [], prompt, replaces: "translate" }] });
  const actor = "document.querySelector('[data-shelf-actor]').textContent";
  await pick();
  await press("[data-shelf-act=translate]");
  assert.doesNotMatch(await evaluate<string>(actor), /已自定义/u);
  // Saved in Settings with the confirmation open here: the page is told, and says so.
  await words("第一版。");
  await evaluate("Promise.all(refreshers.map(run => run({ trigger: 'invalidated' })))");
  await waitFor(`${actor}.includes('将使用你自定义的处理说明')`);
  // Saved again and not told yet: the run still follows what is kept now.
  await words("第二版。");
  await press("[data-shelf-run]");
  await waitFor("document.querySelector('[data-shelf-use]')");
  assert.equal(JSON.parse(asked[0]!.data).user_instruction, "第二版。");
  // The bar is changed from a page that has not heard of the third version.
  await press("[data-shelf-collapse]");
  await pick();
  await words("第三版。");
  await press("[data-shelf-more]");
  await waitFor("document.querySelector('[data-shelf-arrange]')?.checkVisibility()");
  await press("[data-shelf-arrange]");
  await press('[data-shelf-hide-act="redact"]');
  await waitFor("document.querySelector('[data-shelf-restore-act=redact]')");
  assert.deepEqual([shelf.settings().hidden_actions, shelf.settings().shortcuts.map(action => action.prompt)], [["redact"], ["第三版。"]]);
});

test("with no model only what this machine does alone is offered, with a way to choose one; an empty shelf lists the ways in", { timeout: 60_000 }, async t => {
  const page = await openShelfBrowser(t, { ports: { materials: { extract: extractMaterial } }, empty: true, native: true }); if (!page) return;
  const { shelf, evaluate, waitFor } = page;
  assert.equal(await evaluate("document.querySelectorAll('.shelf-ways dt').length"), 4);
  assert.match(await evaluate<string>("document.querySelector('.shelf-ways').textContent"), /⌃⌥D/u);
  const pdf = await shelf.admit({ filename: "通知.pdf", bytes: createExtractablePdf("East gate only.") });
  await evaluate(`window.dispatchEvent(new CustomEvent('molis:shelf-refresh',{detail:{item_ids:[${JSON.stringify(pdf.item_id)}]}}))`);
  await waitFor("document.querySelector('[data-shelf-act=extract]')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.shelf-bar-scroll [data-shelf-act]')].map(node => node.dataset.shelfAct)"), ["extract"]);
  assert.equal(await evaluate("document.querySelector('[data-shelf-bar-hint]').hidden"), true);
  assert.equal(await evaluate("document.querySelector('[data-shelf-choose-model]').checkVisibility()"), false);
  await evaluate("document.querySelector('[data-shelf-more]').click()");
  await waitFor("document.querySelector('[data-shelf-choose-model]').checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-shelf-choose-model]').getAttribute('href')"), "/settings/models");
});

// R-06: what lands on the Shelf from another page, the assistant or another window shows in the one that is open. The platform tells every
// view of a change (`host.onRefresh`); the lists follow it, and what the person has open stays as they left it.
test("R-06 the platform's refresh brings the lists up to date and leaves the open copy, its place and the focus alone", { timeout: 45_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { shelf, evaluate, waitFor } = browser;
  const long = (await shelf.admit({ filename: "长材料.md", bytes: Buffer.from("# 长材料\n\n" + "一行。\n\n".repeat(400)), mime: "text/markdown" })).item_id;
  const told = () => evaluate("Promise.all(refreshers.map(run => run({ trigger: 'invalidated' })))");
  await told();
  await evaluate(`document.querySelector('[data-shelf-item="${long}"] .shelf-name').click()`);
  await waitFor("document.querySelector('[data-shelf-preview]').textContent.includes('一行。')");
  await evaluate(`(() => { const box = [...document.querySelectorAll('[data-shelf-preview], [data-shelf-preview] *, .shelf-stage')].find(node => node.scrollHeight > node.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(node).overflowY));
    window.scroller = box || document.scrollingElement; scroller.scrollTop = 120; window.shownPreview = document.querySelector('[data-shelf-preview]').firstElementChild; })()`);
  const at = await evaluate<number>("scroller.scrollTop");

  await shelf.admit({ filename: "别处放进来的.md", bytes: Buffer.from("# 新的"), mime: "text/markdown" });
  await told();
  const names = () => evaluate<string[]>("[...document.querySelectorAll('[data-shelf-list=materials] [data-shelf-item]')].map(row => row.dataset.shelfName)");
  assert.ok((await names()).includes("别处放进来的.md"), "it is listed without opening the Shelf again");
  assert.deepEqual(await evaluate(`[document.querySelector('[data-shelf-item="${long}"]').getAttribute('aria-selected'), scroller.scrollTop, shownPreview.isConnected]`), ["true", at, true], "the open copy is not drawn again and keeps its place");

  // While a copy is being edited the lists still follow, and what is typed stays.
  await evaluate("document.querySelector('[data-shelf-edit]').click()");
  await waitFor("document.querySelector('[data-shelf-editor]')");
  await evaluate("(() => { const box = document.querySelector('[data-shelf-editor]'); box.value = '打了一半'; box.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await shelf.admit({ filename: "编辑时放进来的.md", bytes: Buffer.from("# 又一份"), mime: "text/markdown" });
  await told();
  assert.ok((await names()).includes("编辑时放进来的.md"));
  assert.equal(await evaluate("document.querySelector('[data-shelf-editor]').value"), "打了一半");

  // Back in the list, the row the keyboard is on keeps it though the list is drawn anew.
  await evaluate("document.querySelector('[data-shelf-collapse]').click()");
  await waitFor(`document.querySelector('[data-shelf-item="${long}"]').checkVisibility()`);
  await evaluate(`document.querySelector('[data-shelf-item="${long}"]').focus()`);
  assert.equal(await evaluate("document.activeElement?.dataset.shelfItem"), long);
  await shelf.admit({ filename: "再来一份.md", bytes: Buffer.from("# 三"), mime: "text/markdown" });
  await told();
  assert.deepEqual([(await names()).includes("再来一份.md"), await evaluate("document.activeElement?.dataset.shelfItem")], [true, long]);
});

// R-02: the platform reports that it started the download. The browser decides where it lands.
test("R-02 a browser download sends the whole copy and only reports a start after the platform accepts", { timeout: 35_000 }, async t => {
  const browser = await openShelfBrowser(t); if (!browser) return;
  const { evaluate, waitFor } = browser, words = pageText("zh", "shelf");
  const hint = () => evaluate<string>("document.querySelector('[data-shelf-bar-hint]').textContent");
  const copy = () => evaluate("document.querySelector('[data-shelf-list=materials] [data-shelf-row-action=copy]').click()");
  assert.equal(await evaluate("document.querySelector('[data-shelf-list=materials] [data-shelf-row-action=copy]').getAttribute('aria-label')"), words("shelf.preview.download-file"));
  await evaluate("window.saves = false"); await copy();
  await waitFor("saved.length === 1");
  assert.notEqual(await hint(), words("shelf.files.download-started"), "a save the person let go is not said to be done");
  await evaluate("window.saves = true"); await copy();
  await waitFor(`document.querySelector('[data-shelf-bar-hint]').textContent === ${JSON.stringify(words("shelf.files.download-started"))}`);
  assert.deepEqual(await evaluate("saved"), [["目录材料.md", "# Shelf 专用测试页\n"], ["目录材料.md", "# Shelf 专用测试页\n"]]);
  assert.ok(await evaluate("document.querySelector('[data-shelf=workbench]').checkVisibility() && document.querySelector('[data-shelf-list=materials] [data-shelf-item]')"), "the Shelf is still there");
});
