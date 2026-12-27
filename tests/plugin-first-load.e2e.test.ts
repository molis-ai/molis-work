import assert from "node:assert/strict";
import test from "node:test";
import { ExtensionHost } from "@molis-ai/molis-work-app-local-host/testing";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { codeBundle, packageAuthor, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { caller, installedPackageHost, observePackageLifecycle, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("a failed first load withdraws the actions until a successful retry clears the failure in the plugin list", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  await h.install(codeBundle(packageAuthor()));
  const lifecycle = observePackageLifecycle(t);
  await h.reopen();
  const list = await h.operation("notes.list");
  assert.ok(list);
  const load = ExtensionHost.prototype.load;
  let attempts = 0;
  t.mock.method(ExtensionHost.prototype, "load", async function(this: ExtensionHost, ...args: Parameters<ExtensionHost["load"]>) {
    if (args[2].plugin_uuid === PACKAGE_PLUGIN_ID && ++attempts === 1) throw new Error("fixture entrypoint unavailable");
    return load.apply(this, args);
  });
  const { supervisor } = lifecycle();
  await assert.rejects(h.client.invoke(caller, list, {}), { message: "fixture entrypoint unavailable" });
  assert.equal(supervisor.state(PACKAGE_PLUGIN_ID)?.status, "failed");
  const [failed] = await h.plugins();
  assert.equal(failed?.state, "crashed");
  assert.equal(failed.recovery_error, "plugin.executor_failed");
  await assert.rejects(h.client.invoke(caller, list, {}), { code: "actions.missing" });
  assert.equal(attempts, 1);
  const served = await serveTestHost(null, { home: h.home, host: h.host });
  try {
    const browser = await ChromeHarness.start(h.home, { executable: requiredHeadlessTestBrowser() });
    try {
      const page = await browser.page();
      const url = served.origin + "/projects/" + h.reference.project_id + "/settings/plugins";
      const item = `#plugin-trust-description-project-${failed.install_id}`;
      const group = `[data-plugin-trust-list] > li > details:has(${item})`;
      const row = `[data-plugin-trust-list] .plugin-trust-item:has(${item})`;
      const retry = row + " .plugin-trust-body > button";
      await page.viewport(1280, 850);
      await page.command("Page.enable");
      await Promise.all([browser.event("Page.domContentEventFired"), page.command("Page.navigate", { url })]);
      await page.wait(`document.querySelector('${group} ${item}')`);
      await page.click(group + " > summary");
      await page.click(row + " > summary");
      await page.wait(`document.querySelector('${row} .settings-form-error')?.checkVisibility()`);
      for (const width of [1280, 390]) {
        await page.viewport(width, 850);
        await page.wait(`document.querySelector('${retry}')?.getClientRects().length > 0`);
        const fits = await page.evaluate(`(() => {
          const box = document.querySelector('${retry}').getBoundingClientRect();
          return box.left >= 0 && box.right <= innerWidth;
        })()`);
        assert.equal(fits, true, "retry fits at " + width);
      }
      assert.equal(attempts, 1);
      await page.click(retry);
      await page.wait(`document.querySelector('${row} [data-plugin-word="workbench.settings-plugins.running"]') && !document.querySelector('${row} .settings-form-error')`);
    } finally { await browser.close(); }
  } finally { await served.close(); }
  assert.equal(supervisor.state(PACKAGE_PLUGIN_ID)?.status, "running");
  const [running] = await h.plugins();
  assert.equal(running?.state, "running");
  assert.equal(running.recovery_error, null);
  assert.deepEqual(await h.client.invoke(caller, list, {}), []);
});
