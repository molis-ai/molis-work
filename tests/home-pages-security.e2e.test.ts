import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { buildCustomPageBlockSrcdoc } from "../apps/workbench/src/browser/project-home-custom-block.js";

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
  const built = await buildCustomPageBlockSrcdoc({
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
  await page.wait("Boolean(window.__probeReport)", 15_000);
  const report = await page.evaluate<Record<string, unknown>>("window.__probeReport");
  const frameHeight = await page.evaluate<number>("parseInt(document.querySelector('iframe')?.style.height || '0', 10)");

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
