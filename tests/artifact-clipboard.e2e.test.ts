import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { MolisWorkLocalHost, DEMO_PROJECT_ID} from "@molis-ai/molis-work-app-local-host";
import { seedDemoGoals } from "./fixtures/demo-seed.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { GoalProjectApplication, boardSnapshot } from "./fixtures/goal-application.js";

// This checks the real browser clipboard, not the automation tool's virtual clipboard.
test("migrated result reference copies exact text and handles denied clipboard permission without changing facts", { timeout: 60_000 }, async (t) => {
  const chrome = locateTestChrome();
  if (!chrome) return t.skip("Chrome is required for actual clipboard E2E");
  const directory = await mkdtemp(join(tmpdir(), "molis-work-artifact-clipboard-"));
  const databasePath = join(directory, "fixture.db");
  await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
  await seedDemoGoals(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  let harness: ChromeHarness | undefined;
  let server: ReturnType<typeof createMolisWorkWebServer> | undefined;
  t.after(async () => {
    await harness?.close();
    if (server?.listening) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const reference = "artifact://迁移结果/季度?version=1&note=原始引用";
  // An opaque reference among the Goal's inputs is shown as a copy button.
  new GoalProjectApplication(store).goalInputs.register({ binding_id: "clipboard-fixture", project_id: DEMO_PROJECT_ID, goal_id: "V1",
    input_name: "迁移结果", source_type: "reference", source_ref: reference, snapshot_digest: null, state: "confirmed",
    reason: "fixture", created_by: "fixture-user", created_at: new Date().toISOString() });
  server = createMolisWorkWebServer({ databasePath, projectId: DEMO_PROJECT_ID, homeDirectory: directory,
    controlToken: "artifact-clipboard-test-control-token-0123456789" });
  // Sized for the Linux CI runner, as in tests/fixtures/goal-browser.ts: a limit stops a hang, it is not a speed check.
  harness = await ChromeHarness.start(directory, { executable: chrome, commandTimeoutMs: 15_000 });
  const browser = harness;
  const command = <T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string) => browser.command<T>(method, params, sessionId);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  await (await fetch(origin + "/health")).text();
  const before = boardSnapshot(store, DEMO_PROJECT_ID);
  const { targetId } = await command<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  async function evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function waitFor(expression: string): Promise<void> {
    await evaluate(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 10_000;
      const check = () => { if (${expression}) resolve(true); else if (Date.now() >= deadline) reject(new Error('DOM condition timeout; toast=' + document.querySelector('[data-toast]')?.textContent + '; focused=' + document.activeElement?.outerHTML.slice(0,500))); else requestAnimationFrame(check); }; check();
    })`);
  }
  async function click(selector: string): Promise<void> {
    const point = await evaluate<{ x: number; y: number }>(`(async () => { const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error('Missing click target'); element.scrollIntoView({block:'center',behavior:'instant'});
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = element.getBoundingClientRect(); if (!rect.width || !rect.height) throw new Error('Hidden click target');
      const hit = document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
      if (!element.contains(hit)) throw new Error('Click target is covered');
      return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}; })()`);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
  }
  await command("Browser.grantPermissions", { origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  // V1's records live in its Goal tab's work view, opened by a link that names that view.
  await command("Page.navigate", { url: origin + "/?openPlugin=goals&openItem=V1&openView=work" }, sessionId);
  await command("Page.bringToFront", {}, sessionId);
  await waitFor("document.readyState === 'complete' && document.querySelector('[data-goal-event-document]') && document.querySelector('[data-goal-node-workspace]')?.getClientRects().length > 0");
  await click('[data-goal-event-document]:not([hidden]) [data-event-reader="description"]');
  await waitFor("document.querySelector('[data-event-panel=\"description\"]')?.hidden === false");
  const copySelector = `[data-copy-value=${JSON.stringify(reference)}]`;
  await waitFor(`document.querySelector(${JSON.stringify(copySelector)})`);
  await click(copySelector);
  // VUX-19: the reference answers on itself, only once the clipboard took the text.
  await waitFor(`document.querySelector(${JSON.stringify(copySelector)}).dataset.copy === 'done'`);
  assert.equal(await evaluate("navigator.clipboard.readText()"), reference);
  // No stub replaces navigator.clipboard: reject writes using the browser's real permission boundary.
  await command("Browser.setPermission", { origin, permission: { name: "clipboard-write" }, setting: "denied" });
  await click(copySelector);
  await waitFor(`document.querySelector(${JSON.stringify(copySelector)}).dataset.copy === 'failed' && document.querySelector('[data-toast]')?.textContent.includes('无法访问剪贴板')`);
  await command("Browser.grantPermissions", { origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  assert.equal(await evaluate("navigator.clipboard.readText()"), reference);
  const after = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.deepEqual(after.goals, before.goals, "copying a reference changes no Goal");
});
