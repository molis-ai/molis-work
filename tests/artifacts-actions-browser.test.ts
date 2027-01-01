import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { REVIEW_EVIDENCE } from "./fixtures/review-evidence.js";

// Eight full page loads in a real browser: alone on a CI runner it takes about 70 s on main, so 90 s left no room beside a busy shard.
test("RAC-2345 actual platform Artifact import, exact Goal input, English navigation and handoff work without Plugin membership", { timeout: 180_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null); if (!b) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, projectId } = b;
  const prefix = `/projects/${projectId}`;
  const visit = (path: string) => navigate(() => command("Page.navigate", { url: b.origin + prefix + path }, sessionId));
  const file = join(b.homeDirectory, "动作导入.md"), content = "# 浏览器原始文档\n通过同一能力保存与读取。";
  await writeFile(file, content);
  await mkdir(`${REVIEW_EVIDENCE}/action-service/artifacts`, { recursive: true });
  let exact: { version_uuid: string } | undefined;
  for (const width of [1440, 390]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
    // Importing is the side panel's 资料 tab (specs/project-knowledge PMAT-14), saved through the 成果库's own import.
    await visit("/?openPlugin=artifacts");
    await waitFor("Boolean(document.querySelector('[data-knowledge-import-dialog]'))", 15_000);
    await evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files' } }))");
    await waitFor("Boolean(document.querySelector('[data-knowledge-import-open]')?.getClientRects().length)", 10_000);
    await click("[data-knowledge-import-open]");
    await waitFor("document.querySelector('[data-knowledge-import-dialog]')?.open === true");
    const root = await command<{ root: { nodeId: number } }>("DOM.getDocument", {}, sessionId);
    const input = await command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.root.nodeId, selector: "[data-knowledge-import-dialog] [data-knowledge-import-pick]" }, sessionId);
    await command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] }, sessionId);
    await waitFor("document.querySelectorAll('[data-knowledge-import-picked] li').length === 1");
    await click("[data-knowledge-import-submit]");
    await waitFor("!document.querySelector('[data-knowledge-import-dialog]').hasAttribute('aria-busy') && !!document.querySelector('[data-knowledge-import-picked] li.is-done')", 10_000);
    assert.equal(await evaluate("document.querySelectorAll('[data-knowledge-import-picked] li.is-done').length"), 1);
    assert.equal(await evaluate("document.querySelectorAll('[data-knowledge-import-picked] .is-failed').length"), 0);
    await evaluate("document.querySelector('[data-knowledge-import-dialog]').close()");
    // The same file again is the same stored version.
    const again: { version_uuid: string; reused: boolean } = await b.web.post(prefix + "/api/artifacts/import", { source: "file", filename: "动作导入.md", content });
    assert.equal(again.reused, true);
    const reference = { version_uuid: again.version_uuid };
    if (exact) assert.deepEqual(reference, exact, "repeated import keeps the same stored version");
    exact = reference;
    await visit(`/?openPlugin=artifacts&openItem=${encodeURIComponent(`/artifacts/versions/${exact.version_uuid}`)}`);
    // The version opens in the workbench, without leaving the page.
    await waitFor("document.body.dataset.desktopSurface === 'artifacts' && (document.querySelector('[data-artifact-detail]')?.innerText ?? '').includes('浏览器原始文档')", 15_000);
    assert.match(await evaluate<string>("document.querySelector('[data-artifact-detail]').innerText"), /通过同一能力保存与读取/);
    const exported = await evaluate<any>(`fetch(${JSON.stringify(prefix + `/api/artifacts/versions/${exact.version_uuid}/export`)}).then(r=>r.json())`);
    assert.equal(exported.version_uuid, exact.version_uuid);
    assert.equal(exported.payload.content, content); assert.equal(exported.version, 1);
    const screenshot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(`${REVIEW_EVIDENCE}/action-service/artifacts/read-${width}.png`, Buffer.from(screenshot.data, "base64"));
  }
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  await click("[data-artifact-attach-target] summary");
  const target = JSON.stringify({ kind: "goal", id: "V1" });
  await waitFor(`[...document.querySelectorAll('[data-artifact-attach-target] select option')].some(option => option.value === ${JSON.stringify(target)})`, 20_000);
  const picker = "[data-artifact-attach-target] select";
  assert.equal(await evaluate(`document.querySelector("${picker}").value`), "");
  await evaluate(`(() => {
    const select = document.querySelector("${picker}");
    select.value = ${JSON.stringify(target)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
    window.firstInputTarget = select.selectedOptions[0];
  })()`);
  await click("[data-artifact-attach-target] summary");
  await waitFor("!document.querySelector('[data-artifact-attach-target]').open");
  await click("[data-artifact-attach-target] summary");
  await waitFor(`!window.firstInputTarget.isConnected && document.querySelector("${picker}").value === ${JSON.stringify(target)}`);
  // Keep the write in flight while the same control is folded and opened again.
  await evaluate(`(() => {
    const send = window.fetch.bind(window);
    window.attachCount = window.changes = 0;
    document.querySelector('[data-artifact-attach-target]').addEventListener('toggle', () => window.changes++);
    window.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
      if (path.endsWith('/api/placement/attach')) {
        window.attachCount++;
        if (window.attachCount === 1) await new Promise(resolve => { window.releaseAttach = resolve; });
      }
      return send(input, init);
    };
  })()`);
  const submit = "[data-artifact-attach-target-form] button[type=submit]";
  await click(submit);
  await waitFor("typeof window.releaseAttach === 'function'");
  await click("[data-artifact-attach-target] summary");
  await waitFor("window.changes === 1 && !document.querySelector('[data-artifact-attach-target]').open");
  await click("[data-artifact-attach-target] summary");
  await waitFor("window.changes === 2 && document.querySelector('[data-artifact-attach-target] select').value !== ''");
  assert.equal(await evaluate(`document.querySelector('${submit}').disabled`), true);
  assert.equal(await evaluate("document.querySelector('[data-artifact-attach-target] select').value"), target);
  await evaluate("document.querySelector('[data-artifact-attach-target-form]').requestSubmit()");
  assert.equal(await evaluate("window.attachCount"), 1);
  await evaluate("window.releaseAttach()");
  await waitFor(`Boolean(document.querySelector('[data-artifact-links] [data-artifact-linked-plugin] a[data-workbench-item-plugin="${builtinPluginUuid("goals")}"][data-workbench-item-id="V1"]'))`);
  assert.equal(await evaluate("window.attachCount"), 1);
  // A fixed input is listed with the Goal's other inputs (artifact-positioning 五.1, one entry), opening its exact version.
  const fixedInput = `Boolean(document.querySelector('[data-goal-inputs] [data-placement-input-fixed] [data-workbench-item-id="/artifacts/versions/${exact!.version_uuid}"]'))`;
  await visit("/goals/V1");
  await b.goals.waitFor(fixedInput);
  assert.equal(await b.goals.evaluate(fixedInput), true);
  assert.ok(b.localHost);
  const withCatalog = b.localHost.ensureWebCatalog(b.homeDirectory, openMolisWorkProjectCatalog).withCatalog;
  const artifactEntry = '[data-project-panel] [data-work-surface-open=artifacts]';
  await withCatalog({ homeDirectory: b.homeDirectory }, async catalog => {
    assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(artifactEntry)}))`), true, "the platform has a real navigation entry");
    assert.throws(() => catalog.removeProjectPlugin({ project_id: projectId!, plugin_id: "artifacts", actor_id: "browser-owner" }), (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found");
    assert.equal(catalog.listProjectPlugins(projectId!).includes("artifacts"), false);
    await visit("/goals/V1");
    await b.goals.waitFor(fixedInput);
    assert.equal(await b.goals.evaluate(fixedInput), true);
    assert.equal(await b.goals.evaluate("Boolean(document.querySelector('[data-artifact-unavailable]'))"), false);
    assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(artifactEntry)}))`), true, "the platform entry remains after an invalid removal attempt");
    const exactPath = `/artifacts/versions/${exact!.version_uuid}`;
    const readable = await fetch(b.origin + prefix + exactPath, { headers: { "x-molis-work-fragment": "artifact-workbench" } });
    assert.equal(readable.status, 200);
    const html = await readable.text();
    assert.match(html, /浏览器原始文档/);
    assert.match(html, /通过同一能力保存与读取/);
    const exported = await fetch(b.origin + prefix + `/api${exactPath}/export`);
    assert.equal(exported.status, 200);
    const exportedVersion = await exported.json();
    assert.deepEqual({ content: exportedVersion.payload.content, version: exportedVersion.version }, { content, version: 1 });
    assert.throws(() => catalog.addProjectPlugin({ project_id: projectId!, plugin_id: "artifacts", actor_id: "browser-owner" }), (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found");
    await visit("/goals/V1");
    await b.goals.waitFor(fixedInput);
    assert.equal(await b.goals.evaluate(fixedInput), true);
    assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(artifactEntry)}))`), true);
    await evaluate("document.cookie='molis_work_locale=en; path=/'");
    await visit("/");
    await waitFor("document.documentElement.lang === 'en'");
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(artifactEntry)}).textContent.includes('Artifacts')`), true);
    await click("[data-bar-menu=projects]");
    await click("[data-project-more]");
    await waitFor(`document.querySelector(${JSON.stringify(artifactEntry)})?.checkVisibility()`);
    await click(artifactEntry);
    await waitFor("document.body.dataset.desktopSurface === 'artifacts' && Boolean(document.querySelector('[data-artifact-directory] [data-frame-asset=artifact]'))");
    await click(`[data-artifact-directory] [data-frame-asset-id="${exact!.version_uuid}"]`);
    await waitFor("Boolean(document.querySelector('[data-artifact-detail] [data-artifact-hand=assistant]'))");
    assert.equal(await evaluate("document.querySelector('[data-artifact-hand=assistant]').textContent"), "Hand to the Assistant");
    await evaluate("window.__maintenanceHandoff=null;window.addEventListener('molis:assistant-message',event=>{window.__maintenanceHandoff=event.detail},{once:true})");
    await click("[data-artifact-hand=assistant]");
    await waitFor("Boolean(window.__maintenanceHandoff)");
    const handoff = await evaluate<{ object: { id: string; version: number }; source: { surface: string }; materials: { text: string }[] }>("window.__maintenanceHandoff");
    assert.equal(handoff.object.id, exact!.version_uuid);
    assert.equal(handoff.object.version, 1);
    assert.equal(handoff.source.surface, "artifacts");
    assert.match(handoff.materials[0]!.text, /浏览器原始文档/);
  });
});
