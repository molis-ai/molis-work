import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { molisWorkHostProjectReference, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { createHomeCustomPages, createHomeLayouts, HOME_CUSTOM_PAGES_SCHEMA_SQL } from "@molis-ai/molis-work-service-surfaces";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { presentingPackage } from "./fixtures/surface-home-sandbox.js";

// Bundle the browser-only `project-home-custom-block` helper without a source import alongside `@molis-ai/molis-work-app-workbench` dist.
type BuildCustomPageBlockSrcdoc = (options: {
  asset: { asset_id: string; title: string; html: string; css: string; js: string };
  origin: string;
  challenge: string;
  lang: string;
}) => Promise<{ html: string; csp: string }>;
let cachedCustomBlockBuilder: BuildCustomPageBlockSrcdoc | undefined;
function getBuildCustomPageBlockSrcdoc(): BuildCustomPageBlockSrcdoc {
  if (!cachedCustomBlockBuilder) {
    const entry = fileURLToPath(new URL("../apps/workbench/src/browser/project-home-custom-block.ts", import.meta.url));
    const code = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "homeCustomBlock" }).outputFiles[0]!.text;
    const mod = new Function(`${code}\nreturn homeCustomBlock;`)() as { buildCustomPageBlockSrcdoc: BuildCustomPageBlockSrcdoc };
    cachedCustomBlockBuilder = mod.buildCustomPageBlockSrcdoc;
  }
  return cachedCustomBlockBuilder;
}

// Declarative home custom web block security (spec §6.2 #3: home-pages-security, C-05 / C-10):
// Real Chrome verifies opaque origin, strict hash-only CSP (no eval, no inline handlers, no dynamic scripts,
// connect-src 'none'), stripped dangerous tags, authenticated MessageChannel bridge, and uncapped natural height.

test("C-05 C-10 HOME-CUT2: declarative home custom web block runs in strict hash-only CSP srcdoc sandbox in real Chrome", { timeout: 120_000 }, async t => {
  if (!locateTestChrome()) { t.skip("Test Chrome is required"); return; }

  let secretHit = false;
  const challenge = "custom-block-challenge-c10";
  const server = createServer((req, res) => {
    if (req.url === "/secret") {
      secretHit = true;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("TOP_SECRET");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>Declarative Home Host</title></head><body>
      <div id="slot"></div>
      <script>
        window.__probeReport = null;
        window.__bridgeCalls = [];
        window.__mountProbe = (srcdoc, challenge) => {
          const iframe = document.createElement("iframe");
          iframe.setAttribute("sandbox", "allow-scripts allow-forms");
          iframe.setAttribute("referrerpolicy", "no-referrer");
          const channel = new MessageChannel();
          channel.port1.onmessage = (event) => {
            const msg = event.data;
            if (!msg || typeof msg !== "object") return;
            if (msg.type === "resize") {
              iframe.style.height = Math.max(120, Math.ceil(msg.height)) + "px";
              return;
            }
            if (msg.type === "readData") {
              window.__bridgeCalls.push({ type: "readData", query: msg.query });
              channel.port1.postMessage({ type: "reply", id: msg.id, ok: true, result: { rows: 3 } });
            } else if (msg.type === "invokeAction") {
              window.__bridgeCalls.push({ type: "invokeAction", reference: msg.reference, input: msg.input });
              if (msg.input && msg.input.probeReport) window.__probeReport = msg.input.probeReport;
              channel.port1.postMessage({ type: "reply", id: msg.id, ok: true, result: { accepted: true } });
            }
          };
          channel.port1.start();
          window.addEventListener("message", (event) => {
            if (!event.isTrusted || event.source !== iframe.contentWindow || event.origin !== "null"
              || event.data?.type !== "molis-custom-block-hello" || event.data.challenge !== challenge || event.ports.length !== 1) return;
            const reply = event.ports[0];
            reply.postMessage({ type: "molis-custom-block-connect" }, [channel.port2]);
            reply.close();
          });
          iframe.srcdoc = srcdoc;
          document.getElementById("slot").replaceChildren(iframe);
        };
      </script>
    </body></html>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;

  const probeJs = `
(async () => {
  const report = {
    origin: window.origin,
    parentDocumentBlocked: false,
    evalBlocked: false,
    inlineHandlerBlocked: false,
    dynamicScriptBlocked: false,
    directFetchBlocked: false,
    nestedIframeStripped: document.querySelectorAll("iframe").length === 0,
    inlineScriptStripped: !window.__strippedScriptRan,
    readDataOk: false,
  };
  try { void window.parent.document.title; } catch { report.parentDocumentBlocked = true; }
  try { window["ev" + "al"]("1 + 1"); } catch { report.evalBlocked = true; }
  const btn = document.createElement("button");
  btn.setAttribute("onclick", "window.__inlineHandlerRan = true;");
  document.body.appendChild(btn);
  btn.click();
  report.inlineHandlerBlocked = !window.__inlineHandlerRan;
  const s = document.createElement("script");
  s.textContent = "window.__dynamicScriptRan = true;";
  document.body.appendChild(s);
  report.dynamicScriptBlocked = !window.__dynamicScriptRan;
  try {
    await fetch(${JSON.stringify(origin + "/secret")});
  } catch {
    report.directFetchBlocked = true;
  }
  const read = await window.molisCustomBlock.readData({ kind: "summary" });
  report.readDataOk = Boolean(read && read.rows === 3);
  await window.molisCustomBlock.invokeAction({ capability_id: "probe.report", version: 1 }, { probeReport: report });
})();
`;
  const built = await getBuildCustomPageBlockSrcdoc()({
    asset: {
      asset_id: "c10-probe",
      title: "C-10 Probe",
      html: `<main id="tall" style="height:5200px">Probe</main><iframe src="${origin}/secret"></iframe><script>window.__strippedScriptRan = true;</script>`,
      css: "#tall { height: 5200px; display: block; }",
      js: probeJs,
    },
    origin,
    challenge,
    lang: "zh",
  });
  assert.doesNotMatch(built.csp, /unsafe-inline|unsafe-eval/u);

  const profileDir = mkdtempSync(join(tmpdir(), "home-custom-block-c10-"));
  t.after(() => rmSync(profileDir, { recursive: true, force: true }));
  const browser = await ChromeHarness.start(profileDir, { commandTimeoutMs: 15_000, describe: "document.title" });
  assert.ok(browser, "ChromeHarness started");
  t.after(() => browser.close());
  const page = await browser.page();
  await browser.command("Target.activateTarget", { targetId: page.targetId });
  await page.command("Page.enable");
  await page.command("Runtime.enable");
  await page.viewport(1280, 900);
  await Promise.all([browser.event("Page.loadEventFired"), page.command("Page.navigate", { url: origin + "/" })]);
  await page.evaluate(`window.__mountProbe(${JSON.stringify(built.html)}, ${JSON.stringify(challenge)})`);
  // The report and ResizeObserver's natural height arrive independently.
  const height = "parseInt(document.querySelector('iframe')?.style.height || '0', 10)";
  await page.wait(`Boolean(window.__probeReport) && ${height} >= 5200`, {
    timeoutMs: 15_000,
    describe: `JSON.stringify({ reported: Boolean(window.__probeReport), height: ${height} })`,
  });
  const report = await page.evaluate<Record<string, unknown>>("window.__probeReport");
  const frameHeight = await page.evaluate<number>(height);

  assert.equal(report.origin, "null", "C-10: srcdoc sandbox runs on opaque origin");
  assert.equal(report.parentDocumentBlocked, true, "C-10: cannot touch parent document");
  assert.equal(report.evalBlocked, true, "C-05/C-10: eval blocked by hash-only CSP");
  assert.equal(report.inlineHandlerBlocked, true, "C-05/C-10: inline event handler blocked by hash-only CSP");
  assert.equal(report.dynamicScriptBlocked, true, "C-05/C-10: dynamic script injection blocked by hash-only CSP");
  assert.equal(report.directFetchBlocked, true, "C-10: direct fetch blocked by connect-src 'none'");
  assert.equal(report.nestedIframeStripped, true, "C-05: nested iframe stripped from data HTML");
  assert.equal(report.inlineScriptStripped, true, "C-05: inline script stripped from data HTML");
  assert.equal(report.readDataOk, true, "authorized MessageChannel readData works");
  assert.equal(secretHit, false, "C-10: zero direct network hits reached Host /secret");
  assert.ok(frameHeight >= 5200, `Decision 70: natural content height exceeds 4800px cap (got ${frameHeight}px)`);
});

test("HOME-CUT2: the packaged homepage receives the custom block's measured height from the isolated frame", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const { db } = b.store, caller = person(b.projectId);
  const active = { beforeEffect: async () => undefined, current: () => undefined };
  const now = () => new Date().toISOString();
  db.exec(HOME_CUSTOM_PAGES_SCHEMA_SQL);
  const asset = await createHomeCustomPages(db, caller).save({
    asset_id: "receiving", title: "Receiving", html: '<main id="check"></main>', css: "body{margin:0}",
    js: 'if (window.molisCustomBlock.assetId === "receiving") document.getElementById("check").style.height = "377px";',
  }, active, now);
  await createHomeLayouts(db, caller).save({ blocks: [
    { kind: "custom_page", block_id: "delivery", asset_id: asset.asset_id, title: asset.title },
  ] }, active, now);

  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
  const frame = "document.querySelector('iframe[data-home-custom-frame=receiving]')";
  await b.waitFor(`${frame}?.style.height === '377px'`);
  assert.equal(await b.evaluate(`${frame}.contentDocument === null`), true, "the frame retains its opaque origin");
});

// S-surface-composition (folded from tests/surface-home-signed-workbench.e2e.test.ts):
// opaque child cannot forge owning-workbench record selection; opening exact record does not write.
test("SCS-11: an installed plugin opens its exact original record from the real homepage", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null);
  if (!b) return;
  const project = await createProject(b.web, "Signed home form"), path = "/projects/" + project.project_id + "/";
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const host = b.localHost!, caller = person(project.project_id), client = host.actionClient(reference);
  const go = () => b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: presentingPackage("project", { editorDialog: true, startPanel: true }) }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const call = async (id: string, input: Record<string, unknown>) => {
    const reader = { ...caller, permissions: ["storage:private"] };
    const view = (await client.discover(reader)).find(entry => entry.provider.plugin_id === PACKAGE_PLUGIN_ID && entry.capability_id === id);
    assert.ok(view?.availability.available, id + " is offered in the project");
    return client.invoke(reader, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input);
  };
  assert.equal(await call(PACKAGE_ACTIONS.add, { text: "one original signed submission" }), true);
  assert.equal(await call(PACKAGE_ACTIONS.add, { text: "a distinct second record" }), true);
  const kept = await call(PACKAGE_ACTIONS.list, {});
  await go();
  const row = '[data-home-subject-kind="sandbox-home-note"][data-home-subject-id="2"]';
  const openRecord = row + ' .mw-presentation__row-title', peekOpen = '[data-home-peek] [data-presentation-action$=":peek-open"]';
  await b.waitFor(`document.querySelector(${JSON.stringify(row)})?.textContent.includes("a distinct second record")`);
  await b.click(openRecord);
  await b.waitFor(`!!document.querySelector(${JSON.stringify(peekOpen)})?.checkVisibility() || !document.querySelector(${JSON.stringify(row)})?.checkVisibility()`);
  if (await b.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(peekOpen)})?.checkVisibility()`)) await b.click(peekOpen);
  const stage = '[data-work-surface][data-installed-plugin=' + JSON.stringify(PACKAGE_PLUGIN_ID) + ']';
  await b.waitFor(`!!document.querySelector(${JSON.stringify(stage)})?.checkVisibility()`);
  const child = await pluginFrameBrowser(t, b, await b.evaluate<string>(`document.querySelector(${JSON.stringify(stage)}).dataset.workSurface`));
  await child.waitFor(`document.activeElement.matches('[data-record-id="2"][aria-current=true]') && document.activeElement.textContent.includes("a distinct second record")`, 15_000);
  await child.evaluate(`parent.postMessage({type:"workbench-view",selection:{surface:"workbench",id:"app",itemId:"1",intent:"open"}},"*");
    new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  assert.equal(await child.evaluate<boolean>(`document.activeElement.matches('[data-record-id="2"][aria-current=true]')`), true,
    "an opaque child cannot act as the carrier's owning workbench and select another record");
  assert.deepEqual(await call(PACKAGE_ACTIONS.list, {}), kept, "opening the exact signed record does not write");

  await b.setViewport(1440, 900);
  const projection = "[data-work-task-float] iframe[data-plugin-frame]";
  const task = await pluginFrameBrowser(t, b, undefined, undefined, projection);
  for (const [id, expected] of [["2", "2"], ["1", "21"], ["1", "211"]] as const) {
    await child.click("#open-" + id);
    await b.waitFor(`document.querySelector('${projection}')?.checkVisibility()`);
    await task.waitFor(`document.querySelector('output')?.textContent.length >= ${expected.length}`);
    await task.waitFor("document.querySelector('button')?.checkVisibility() && !document.body.hidden");
    assert.equal(await task.evaluate("document.querySelector('output').textContent"), expected, "initial input once and one update on reuse, even for the same record");
    await task.click("button", 1, "center", 30_000);
    await b.waitFor("!document.querySelector('[data-work-task-float]')");
    await child.waitFor(`document.activeElement.id === 'open-${id}'`);
  }

  const openEditor = async () => {
    await b.click("[data-bar-menu=plugins]");
    const tile = `[data-plugin-tile="${PACKAGE_PLUGIN_ID}"]`;
    const text = await b.evaluate<string>(`document.querySelector('${tile} .plugin-rail-item').title`);
    await b.click("[data-plugin-find]");
    await b.command("Input.insertText", { text }, b.sessionId);
    const start = tile + " [data-rail-start]";
    await b.waitFor(`document.querySelector('${start}')?.checkVisibility()`);
    await b.click(start);
    await child.waitFor("document.querySelector('dialog[open] input') === document.activeElement");
    assert.equal(await b.evaluate("!!document.querySelector('dialog input[name=note]')"), false);
  };
  await openEditor();
  for (const type of ["keyDown", "keyUp"]) {
    await child.frameCommand("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await child.waitFor("!document.querySelector('dialog')");
  assert.deepEqual(await call(PACKAGE_ACTIONS.list, {}), kept, "cancelling the editor writes nothing");
  await openEditor();
  const text = "Another <em>literal</em> note";
  await child.frameCommand("Input.insertText", { text });
  await child.click("dialog button");
  await child.waitFor("!document.querySelector('dialog')");
  assert.deepEqual(await call(PACKAGE_ACTIONS.list, {}), [...kept as unknown[], { id: "3", text }]);
});
