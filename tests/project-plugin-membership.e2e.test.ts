import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkHostProjectReference, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host";
import type { VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import type { PluginRuntimeApi } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openAuditBrowser, type AuditBrowser } from "./fixtures/workbench-audit-browser.js";

const index = "/api/settings/project-plugins";
const settings = (projectId: string) => `/api/settings/projects/${encodeURIComponent(projectId)}/plugins`;

async function membership(browser: AuditBrowser, projectId: string): Promise<VersionedProjectPluginMembership> {
  const { projects } = await browser.web.get<{ projects: Array<VersionedProjectPluginMembership & { project_id: string }> }>(index);
  const row = projects.find(row => row.project_id === projectId);
  assert.ok(row?.revision);
  return row;
}

async function writes(browser: AuditBrowser, projectId: string) {
  return browser.evaluate<Array<{ method: string; body: { plugin_id: string; expected_revision: string } }>>(`window.__auditRequests.filter(request => request.path === ${JSON.stringify(settings(projectId))}).map(request => ({ method: request.method, body: JSON.parse(request.body) }))`);
}

const marketButton = (id: string) => `[data-market-add="${id}"]`;
const ready = (id: string) => `!document.querySelector(${JSON.stringify(marketButton(id))}).disabled`;
const marketState = (id: string) => `document.querySelector(${JSON.stringify(marketButton(id))}).dataset.marketMembership`;
const pickerState = (id: string) => `document.querySelector('[data-plugin-toggle=${id}]').dataset.state`;

const retry = "[data-market-retry]";
const status = "document.querySelector('[data-market-status]').textContent";
const retryVisible = `(() => { const button = document.querySelector('${retry}'), box = button.getBoundingClientRect();
  return !button.hidden && box.width > 0 && box.top >= 0 && box.bottom <= innerHeight; })()`;

/**
 * Schedule's stop in this partition fails until the returned function is called. A partition instance keeps a member's stop in its own memory
 * and the person's choice in `partition_plugins` (batch 109-3), so there is no install row for a trigger to refuse: the Runtime's stop itself fails,
 * after the membership change committed, and the plugin keeps running until a later reconcile stops it.
 */
function failScheduleStop(t: TestContext, runtime: PluginRuntimeApi, installId: string): () => void {
  let failing = true;
  const stop = runtime.stop.bind(runtime);
  t.mock.method(runtime, "stop", async (...args: Parameters<typeof stop>) => {
    if (failing && args[0] === installId) throw new Error("fixture Schedule stop failed");
    return stop(...args);
  });
  return () => { failing = false; };
}

async function capture(browser: AuditBrowser, name: string) {
  const directory = ".impeccable/qa/review/batch20-project-membership";
  await mkdir(directory, { recursive: true });
  const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
  await writeFile(join(directory, name + ".png"), Buffer.from(shot.data, "base64"));
}

test("SPC-C08 picker and market save from their own observations, report committed failures, and read again on conflict", { timeout: 120_000 }, async t => {
  const browser = await openAuditBrowser(t);
  if (!browser) return;
  const { localHost, projectId } = browser;
  assert.ok(localHost && projectId);
  const reference = molisWorkHostProjectReference({ projectId, databasePath: browser.databasePath });
  const platform = await localHost.withProject(reference, runtime => runningPluginPlatform(runtime.store, projectId, SCHEDULE_PLUGIN_ID));
  assert.ok(platform);
  const installation = platform.supervisor.state(SCHEDULE_PLUGIN_ID)?.install_id;
  assert.ok(installation);
  const other = await createProject(browser.web, "Another project for membership");
  const pageObservation = await membership(browser, projectId);
  assert.equal(await browser.evaluate("document.body.dataset.projectPluginRevision"), pageObservation.revision);
  assert.equal(await browser.evaluate(pickerState("schedule")), "added");
  await browser.evaluate("window.__membershipPage = document.body");

  await browser.setViewport(390, 844);
  const ordinaryToastLayer = await browser.evaluate("getComputedStyle(document.querySelector('[data-toast]')).zIndex");
  const allowStop = failScheduleStop(t, platform.runtime, installation);
  try {
    await browser.click("[data-plugin-picker-toggle]");
    await browser.click("[data-plugin-toggle=schedule]");
    await browser.click("[data-plugin-toggle=schedule]");
    await browser.waitFor("document.querySelector('[data-toast]').textContent.includes('插件选择已保存')");
    assert.equal(await browser.evaluate(pickerState("schedule")), "available");
    assert.equal(await browser.evaluate("document.querySelector('[data-plugin-tile=schedule]').classList.contains('is-available')"), true);
    assert.equal(await browser.evaluate("document.querySelector('[data-plugin-tile=schedule] .rail-beside').disabled"), true);
    assert.deepEqual(await writes(browser, projectId), [{ method: "DELETE", body: { plugin_id: "schedule", expected_revision: pageObservation.revision } }]);
    assert.equal((await membership(browser, projectId)).plugins.includes("schedule"), false);
    assert.equal(platform.runtime.get(installation).state, "running", "the real stop still awaits recovery");
    assert.equal(await browser.evaluate("window.__membershipPage === document.body"), true);
    const toast = await browser.evaluate(`(() => {
      const toast = document.querySelector('[data-toast]');
      const hits = node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      };
      return { abovePicker: hits(toast), diagnosticAvailable: hits(toast.querySelector('[data-molis-call-id]')),
        pickerButtonAvailable: hits(document.querySelector('[data-plugin-toggle=schedule]')),
        transitionDuration: getComputedStyle(toast).transitionDuration, focusedPlugin: document.activeElement.dataset.pluginToggle };
    })()`);
    assert.deepEqual(toast, { abovePicker: true, diagnosticAvailable: true, pickerButtonAvailable: true,
      transitionDuration: "0s", focusedPlugin: "schedule" });
    await capture(browser, "picker-committed");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await browser.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, browser.sessionId);
    }
    assert.equal(await browser.evaluate("document.querySelector('[data-plugin-picker-popover]').hidden && document.activeElement.matches('[data-plugin-picker-toggle]')"), true);
    assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('[data-toast]')).zIndex"), ordinaryToastLayer);
  } finally { allowStop(); }

  await browser.setViewport(1440, 1000);
  // Reopen the same project to reconcile the Runtime. A separate browser request changes the Catalog again before the market draws it.
  const currentPath = `/projects/${encodeURIComponent(projectId)}/`;
  const recovered = await fetch(browser.origin + currentPath);
  assert.equal(recovered.status, 200);
  await recovered.arrayBuffer();
  assert.equal(await localHost.withProject(reference, runtime => runningPluginPlatform(runtime.store, projectId, SCHEDULE_PLUGIN_ID)), null);
  const disabled = await membership(browser, projectId);
  await browser.web.post(settings(projectId), { plugin_id: "schedule", expected_revision: disabled.revision });
  const marketObservation = await membership(browser, projectId);
  assert.notEqual(marketObservation.revision, disabled.revision);
  await browser.click('[data-global-menu] [data-plugin-id="market"]');
  await browser.waitFor(`${ready("schedule")} && ${marketState("schedule")} === 'added'`);
  await browser.waitFor("!document.querySelector('[data-toast]').classList.contains('is-visible')");
  await browser.click(marketButton("schedule"));
  await browser.waitFor(`${ready("schedule")} && ${marketState("schedule")} === 'available'`);
  assert.deepEqual((await writes(browser, projectId)).at(-1), { method: "DELETE", body: { plugin_id: "schedule", expected_revision: marketObservation.revision } });
  assert.equal(await browser.evaluate("window.__membershipPage === document.body"), true);

  // Diff stands for a plugin the other project has not added (Files, which this used to name, retired in batch 06).
  const before = await membership(browser, other.project_id);
  await browser.click("[data-market-project-trigger]");
  await browser.click(`[data-market-project-option="${other.project_id}"]`);
  await browser.waitFor(`${ready("diff")} && ${marketState("diff")} === 'available'`);
  // Another writer adds Todo to this project after the market observed its membership.
  assert.ok(!before.plugins.includes("todo"));
  await browser.web.post(settings(other.project_id), { plugin_id: "todo", expected_revision: before.revision });
  const changed = await membership(browser, other.project_id);
  assert.notEqual(changed.revision, before.revision);
  await browser.click(marketButton("diff"));
  await browser.waitFor(retryVisible);
  assert.match(await browser.evaluate<string>(status), /添加 .+Another project for membership/u);
  assert.equal(await browser.evaluate("document.querySelector('[data-market-project]').value"), other.project_id);
  assert.equal(await browser.evaluate(marketState("diff")), "available");
  assert.deepEqual(await writes(browser, other.project_id), [{ method: "POST", body: { plugin_id: "diff", expected_revision: before.revision } }]);
  assert.equal((await membership(browser, other.project_id)).revision, changed.revision);
  await capture(browser, "market-conflict");
  await browser.click(retry);
  await browser.waitFor(`${ready("diff")} && document.querySelector('${retry}').hidden`);
  assert.match(await browser.evaluate<string>(status), /核对.+添加 .+Another project for membership/u);
  assert.equal((await writes(browser, other.project_id)).length, 1, "retry only reads the project list");
  await browser.click(marketButton("diff"));
  await browser.waitFor(`${ready("diff")} && ${marketState("diff")} === 'added'`);
  assert.deepEqual((await writes(browser, other.project_id)).at(-1), { method: "POST", body: { plugin_id: "diff", expected_revision: changed.revision } });
  assert.ok((await membership(browser, other.project_id)).plugins.includes("diff"));
  assert.equal((await membership(browser, projectId)).plugins.includes("diff"), false);

  // A committed-only observation updates this other project's selection, but cannot authorize a second write until the index is read.
  const otherPath = `/projects/${encodeURIComponent(other.project_id)}/`;
  const openOther = async () => {
    const response = await fetch(browser.origin + otherPath);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  };
  await openOther();
  const otherRef = molisWorkHostProjectReference({ projectId: other.project_id, databasePath: other.database_path });
  const otherPlatform = await localHost.withProject(otherRef, runtime => runningPluginPlatform(runtime.store, other.project_id, SCHEDULE_PLUGIN_ID));
  const otherInstall = otherPlatform?.supervisor.state(SCHEDULE_PLUGIN_ID)?.install_id;
  assert.ok(otherPlatform && otherInstall);
  const beforeStop = await membership(browser, other.project_id);
  const catalog = await localHost.ensureWebCatalog(browser.homeDirectory, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: browser.homeDirectory }, value => value);
  let failReadback = false, faultInReceipt = true, retryStopAttempts = 0;
  const retryRead = new AsyncLocalStorage<boolean>();
  const observedReads = new Set<string>();
  const updatesPath = `${currentPath}api/plugins/runtime/updates`;
  const handlers = browser.server.listeners("request");
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    const path = new URL(request.url ?? "/", browser.origin).pathname;
    const observed = request.method === "GET" && (path === index || path === updatesPath);
    if (observed) observedReads.add(path);
    retryRead.run(observed, () => {
      for (const handler of handlers) handler.call(browser.server, request, response);
    });
  });
  // The failing stop is installed first, so the observing wrapper below sees its refusal.
  const allowOtherStop = failScheduleStop(t, otherPlatform.runtime, otherInstall);
  const read = catalog.projectPluginMembershipWithRevision.bind(catalog), stop = otherPlatform.runtime.stop.bind(otherPlatform.runtime);
  t.mock.method(catalog, "projectPluginMembershipWithRevision", (...args: Parameters<typeof read>) => {
    if (failReadback && args[0] === other.project_id) throw new Error("fixture membership readback failed");
    return read(...args);
  });
  t.mock.method(otherPlatform.runtime, "stop", async (...args: Parameters<typeof stop>) => {
    if (args[0] === otherInstall && retryRead.getStore()) retryStopAttempts++;
    try { return await stop(...args); }
    catch (error) { if (args[0] === otherInstall && faultInReceipt) failReadback = true; throw error; }
  });
  await browser.setViewport(390, 844);
  try {
    await browser.click(marketButton("schedule"));
    await browser.waitFor(retryVisible);
    assert.match(await browser.evaluate<string>(status), /插件选择已保存/u);
    assert.equal(await browser.evaluate(marketState("schedule")), "available");
    assert.equal(await browser.evaluate(ready("schedule")), false);
    assert.deepEqual((await writes(browser, other.project_id)).at(-1), { method: "DELETE", body: { plugin_id: "schedule", expected_revision: beforeStop.revision } });
    await capture(browser, "market-committed-retry-phone");
    faultInReceipt = false;
    failReadback = false;
    const saved = await membership(browser, other.project_id), writeCount = (await writes(browser, other.project_id)).length;
    assert.equal(saved.plugins.includes("schedule"), false);
    assert.notEqual(saved.revision, beforeStop.revision);
    assert.ok(observedReads.delete(index), "the direct membership read entered the observed index route");
    const beforeRetry = await browser.evaluate<number>("window.__auditRequests.length");
    await browser.click(retry);
    await browser.waitFor(`${ready("schedule")} && document.querySelector('${retry}').hidden`);
    assert.ok(observedReads.has(index), "market retry entered the observed index route");
    const requestedUpdates = await browser.evaluate<boolean>(`window.__auditRequests.slice(${beforeRetry}).some(request => request.method === 'GET' && request.path.split('?')[0].endsWith('/api/plugins/runtime/updates'))`);
    if (requestedUpdates) assert.ok(observedReads.has(updatesPath), "market updates used the observed current-project route");
    assert.equal((await writes(browser, other.project_id)).length, writeCount);
    assert.equal(retryStopAttempts, 0, "index and market update requests never attempt to stop the other project's runtime");
    assert.equal(otherPlatform.runtime.get(otherInstall).state, "running", "index retry leaves runtime recovery to the existing project page");
  } finally { faultInReceipt = false; failReadback = false; allowOtherStop(); }
  await openOther();
  assert.equal(await localHost.withProject(otherRef, runtime => runningPluginPlatform(runtime.store, other.project_id, SCHEDULE_PLUGIN_ID)), null);
});
