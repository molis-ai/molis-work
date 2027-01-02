import assert from "node:assert/strict";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { installStageContext } from "./fixtures/stage-context.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";

const chrome = sharedGoalChrome();

// What the artifact-positioning walkthrough in an isolated Home turned up (desktop and 390), each kept fixed here.
for (const width of [1440, 390]) {
  test(`成果库 ${width}px: titles, the side panel, the Goal card and the import dialog read as one product`, { timeout: 120_000 }, async t => {
    const b = await openGoalBrowser(t, "seeded", undefined, null); if (!b) return;
    const { command, sessionId, evaluate, waitFor, click, navigate, store, projectId } = b;
    await command("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 950, deviceScaleFactor: 1, mobile: width === 390 }, sessionId);
    assert.ok(b.localHost && projectId);
    const project = molisWorkHostProjectReference({ projectId, databasePath: b.databasePath });
    const caller = await b.localHost.localPersonContext(project);
    const actions = bindActionClient(b.localHost.actionClient(project), () => caller);
    const { document } = await actions.invoke(pagesActions.create, { title: "需求说明", markdown: "范围与验收" });
    const { artifact } = await actions.invoke(pagesActions.artifactPin, { subject_id: document.id });
    const scope = { kind: "personal" as const, id: projectId };
    createContextLedger(store.db, { authorize: () => true }).commands.put({ actor_id: "web-user", scope }, { key: "goal.output:V1:fixture", type: "goal.output", cause: "goals.deliverable",
      source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "V1", version: null, scope }, target: { module: "artifacts", id: artifact.version_uuid, version: null, scope } });

    // A direct link opens the workbench on the version, and the tab is named after it, not its address.
    await navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/artifacts/versions/${artifact.version_uuid}` }, sessionId));
    await waitFor("document.body.dataset.desktopSurface === 'artifacts' && Boolean(document.querySelector('[data-artifact-links]'))", 15_000);
    assert.match(await evaluate<string>("document.title"), /^需求说明 · /);
    // 「被谁引用」 keeps the Goal's name and its role apart.
    assert.ok(await evaluate<number>("parseFloat(getComputedStyle(document.querySelector('[data-artifact-links] li span')).marginLeft)") >= 4);

    // The side panel groups 成果 by the names owners declare, and opens a version in the 成果库.
    await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files', focus: true } }))");
    await waitFor("[...document.querySelectorAll('.side-files-group h3')].some(h => h.textContent === '项目成果')", 15_000);
    const groups = await evaluate<string>("[...document.querySelectorAll('[data-side-file]')].map(row => row.closest('section')?.innerText ?? '').join('|')");
    assert.doesNotMatch(groups, /io\.molis\.work\.pages\.document/);
    assert.match(groups, /文档/);

    // The Goal page's card names the type as Pages declares it, and does not claim no plugin can read it.
    await navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/goals/V1` }, sessionId));
    const { goals } = b;
    await b.openGoalWork();
    if (await goals.evaluate("!document.querySelector('[data-goal-info]').open")) await goals.click("[data-goal-info] > summary");
    await goals.waitFor("document.querySelector('[data-goal-deliverables-entry]')?.checkVisibility()");
    assert.deepEqual(await goals.evaluate("[...document.querySelectorAll('[data-goal-deliverables-entry] span')].map(node => node.textContent)"), ["交付物", "1 份"]);
    await goals.click("[data-goal-deliverables-entry]");
    const card = "[data-event-reader-root] .artifact-embed";
    await goals.waitFor(`document.querySelector('${card}')?.checkVisibility()`);
    const content = await goals.evaluate<string>(`document.querySelector('${card}').innerText`);
    assert.match(content, /需求说明/);
    assert.doesNotMatch(content, /没有兼容插件/);
    assert.equal(await goals.evaluate(`document.querySelector('${card} .artifact-facts dd').textContent`), "文档");
    assert.doesNotMatch(content, /io\.molis\.work\.pages\.document/);
    await goals.click(card + " h3 a[data-workbench-item-plugin=artifacts]");
    const detail = "document.querySelector('[data-artifact-detail] [data-artifact-id]')";
    await waitFor(`document.body.dataset.desktopSurface === 'artifacts' && ${detail}?.checkVisibility() && ${detail}.querySelector("h1")`, 15_000);
    assert.equal(await evaluate(`JSON.parse(${detail}.querySelector(".artifact-reference-label input").value).version_uuid`), artifact.version_uuid);

    // Importing is the side panel's 资料 tab (specs/project-knowledge PMAT-14); its dialog has room around its content at every width.
    await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files' } }))");
    await waitFor("Boolean(document.querySelector('[data-knowledge-import-open]')?.getClientRects().length)", 10_000);
    await click("[data-knowledge-import-open]");
    await waitFor("document.querySelector('[data-knowledge-import-dialog]')?.open === true");
    assert.ok(await evaluate<number>("parseFloat(getComputedStyle(document.querySelector('[data-knowledge-import-dialog] form')).paddingLeft) + parseFloat(getComputedStyle(document.querySelector('[data-knowledge-import-dialog]')).paddingLeft)") >= 16);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  });
}

const longTitle = "Report A " + "原文".repeat(550);
for (const [entry, report] of [["title", "Report A"], ["long title", longTitle], ["version link", longTitle]] as const)
test(`an installed stage opens the linked artifact version by its ${entry} without offering the original file in its frame`, { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["goals", "pages"] });
  if (!b) return;
  const { localHost, projectId, databasePath, navigate, command, sessionId, origin, evaluate, waitFor } = b;
  assert.ok(localHost && projectId);
  const selected = await installStageContext(localHost, molisWorkHostProjectReference({ projectId, databasePath }), "image", report);
  const stage = await pluginFrameBrowser(t, b, PACKAGE_PLUGIN_ID);
  const prefix = "/projects/" + projectId;
  await b.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: origin + prefix + "/?openPlugin=" + PACKAGE_PLUGIN_ID }, sessionId));
  const title = ".artifact-embed h3 a[data-workbench-item-plugin=artifacts]";
  await stage.waitFor(`document.querySelector('${title}')?.checkVisibility()`, 15_000);
  const path = "/artifacts/versions/" + selected;
  assert.deepEqual(await stage.evaluate(`[...document.querySelectorAll('.artifact-embed')].map(card => [
    card.dataset.artifactId, card.dataset.artifactVersion, card.querySelector('h3')?.textContent,
    card.querySelector('.artifact-document-body')?.textContent,
    [...card.querySelectorAll('a[data-workbench-item-plugin=artifacts]')].map(link => link.dataset.workbenchItemId)
  ])`), [["A", "1", report, report + " v1", [path, path]]]);
  assert.equal(await stage.evaluate(`document.querySelectorAll('[download], .artifact-embed img, [data-artifact-file-url], a[href$="/file"]').length`), 0);
  await stage.click(entry === "version link" ? ".artifact-embed > a[data-workbench-item-plugin=artifacts]" : title);
  const detail = "document.querySelector('[data-artifact-detail] [data-artifact-id]')";
  await waitFor(`document.body.dataset.desktopSurface === 'artifacts' && ${detail}?.checkVisibility() && ${detail}.querySelector('h1')`, 15_000);
  assert.deepEqual(await evaluate(`(() => {
    const card = ${detail};
    return [card.dataset.artifactId, card.dataset.artifactVersion, card.querySelector('h1').textContent,
      JSON.parse(card.querySelector('.artifact-reference-label input').value).version_uuid];
  })()`), ["A", "1", report, selected]);
});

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
