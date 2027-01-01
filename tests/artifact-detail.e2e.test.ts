import assert from "node:assert/strict";
import test from "node:test";
import { pageText } from "./fixtures/page-text.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();

test("An artifact fragment fails once in place, retries and copies the exact version in a narrow pane", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, projectId } = b;
  const prefix = `/projects/${projectId}`;
  const { version_uuid }: { version_uuid: string } = await b.web.post(prefix + "/api/artifacts/import", {
    source: "file", filename: "原始文档.md", content: "保留这一版",
  });
  const path = "/artifacts/versions/" + version_uuid;
  await command("Emulation.setDeviceMetricsOverride", { width: 600, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Network.enable", {}, sessionId);
  await command("Network.setBlockedURLs", { urls: ["*" + path] }, sessionId);
  await navigate(() => command("Page.navigate", { url: b.origin + prefix + "/?openPlugin=artifacts&openItem=" + encodeURIComponent(path) }, sessionId));
  await waitFor("document.querySelector('[data-artifact-retry]')?.checkVisibility()", 15_000);
  const message = await evaluate<string>("document.querySelector('[data-artifact-retry]').closest('[role=alert]').querySelector('p').innerText");
  assert.ok(message);
  assert.equal(await evaluate(`document.body.innerText.split(${JSON.stringify(message)}).length - 1`), 1);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await click("[data-artifact-retry]");
  await waitFor("document.querySelector('[data-artifact-detail]')?.innerText.includes('保留这一版')", 15_000);
  assert.equal(await evaluate("document.querySelector('[data-artifact-detail]').innerText.includes('第 1 版')"), true);
  await evaluate("Object.defineProperty(navigator, 'clipboard', {value: {writeText: async value => { window.copied = value; }}})");
  await click(".artifact-raw:has([data-copy-value]) summary");
  await click("[data-artifact-detail] [data-copy-value]");
  await waitFor("Boolean(window.copied)");
  assert.deepEqual(JSON.parse(await evaluate<string>("window.copied")), { version_uuid });
  assert.equal(await evaluate("['[data-artifact-detail]', '.artifact-detail-content'].every(selector => { const node = document.querySelector(selector); return node.clientWidth > 0 && node.scrollWidth <= node.clientWidth; })"), true);
  const missing = "/artifacts/versions/" + crypto.randomUUID();
  await navigate(() => command("Page.navigate", { url: b.origin + prefix + "/?openPlugin=artifacts&openItem=" + encodeURIComponent(missing) }, sessionId));
  await waitFor("document.querySelector('[data-artifact-missing] a')?.checkVisibility()");
  assert.equal(await evaluate("document.querySelector('[data-artifact-missing] h1').innerText"), pageText("zh")("common.artifact.artifact-version-not-found"));
  await click("[data-artifact-missing] a");
  await waitFor(`document.querySelector('[data-artifact-directory] [data-frame-asset-id="${version_uuid}"]')?.checkVisibility()`);
  assert.equal(await evaluate("!!document.querySelector('[data-artifact-missing]')?.checkVisibility()"), false);
});

test("An artifact's file is saved with the button waiting, a failure offers the same save again, and its picture opens larger", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, projectId } = b;
  const prefix = `/projects/${projectId}`;
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const { version_uuid }: { version_uuid: string } = await b.web.post(prefix + "/api/artifacts/import", {
    source: "file", filename: "dot.png", original_file: { filename: "dot.png", mime: "image/png", data_base64: pixel },
  });
  const path = "/artifacts/versions/" + version_uuid, file = `*${path}/file`;
  await command("Network.enable", {}, sessionId);
  await navigate(() => command("Page.navigate", { url: b.origin + prefix + "/?openPlugin=artifacts&openItem=" + encodeURIComponent(path) }, sessionId));
  await waitFor("document.querySelector('[data-artifact-detail] [data-mw-picture] img')?.complete", 15_000);
  await click("[data-artifact-detail] [data-mw-picture]");
  await waitFor("document.querySelector('dialog[open] .mw-picture__view img')?.src === document.querySelector('[data-artifact-detail] [data-mw-picture] img').src", 15_000);
  await evaluate("document.querySelector('dialog[open]').close()");
  await command("Network.setBlockedURLs", { urls: [file] }, sessionId);
  await click(".artifact-document-actions [data-artifact-download]");
  await waitFor("document.querySelector('.mw-toast [data-molis-failure-step=\"retry\"]')?.checkVisibility()", 15_000);
  await waitFor("document.querySelector('.artifact-document-actions [data-artifact-download]').getAttribute('aria-busy') !== 'true'", 5_000);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await click(".mw-toast [data-molis-failure-step=\"retry\"]");
  await waitFor(`document.body.innerText.includes(${JSON.stringify("已开始下载")})`, 15_000);
});
