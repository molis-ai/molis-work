import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { codeBundle, packageAuthor, withActionNamespace } from "./fixtures/code-package.js";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";

// Plugin B needs a capability of plugin A (Manifest `requires` and `capabilities.provides`), installed the way a person installs a package.
const PROVIDER = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", CONSUMER = "6c0f4c52-1b7e-4f0a-9d53-0d1f5b1c7a21";
const NEEDED = "provider.notes.list";

const provider = (publisher: ReturnType<typeof packageAuthor>, declare = true): PluginPackageBundle => codeBundle(publisher, (files, manifest) => {
  withActionNamespace(files, manifest, "provider.notes");
  manifest.name = "Notes";
  if (declare) manifest.capabilities = { provides: [NEEDED] };
  else delete manifest.capabilities;
}, { pluginId: PROVIDER });
const consumer = (publisher: ReturnType<typeof packageAuthor>, requires: PluginManifest["requires"]): PluginPackageBundle => codeBundle(publisher, (files, manifest) => {
  withActionNamespace(files, manifest, "consumer.notes");
  manifest.name = "Digest";
  delete manifest.capabilities;
  manifest.requires = requires;
}, { pluginId: CONSUMER });
const REASON = "Reads your notes (install the Notes plugin)";
const needsNotes = [{ capability_id: NEEDED, reason: REASON }];

async function fixture(t: TestContext) {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const publisher = packageAuthor();
  return { h, publisher,
    requires: async (bundle: PluginPackageBundle) => (await h.client.invoke(h.person, pluginInstallActions.preview, { bundle }) as { requires?: unknown[] }).requires,
    async row(pluginId: string) {
      const { plugins } = await h.client.invoke(h.person, pluginInstallActions.installed, {}) as { plugins: Array<{ plugin_id: string; state: string; recovery_error: string | null }> };
      return plugins.find(item => item.plugin_id === pluginId);
    },
    async works() {
      await h.host.inspectActions(caller, h.reference);
      return (await h.client.discover(caller)).some(item => item.capability_id === "consumer.notes.list" && item.availability.available);
    } };
}

test("a plugin that needs another plugin's capability is refused by name until that plugin is here, then installs and runs", sandboxTimeout, async t => {
  const { h, publisher, requires, row, works } = await fixture(t);
  const bundle = consumer(publisher, needsNotes);
  assert.deepEqual(await requires(bundle), [{ capability_id: NEEDED, optional: false, reason: REASON, satisfied: false }]);
  await assert.rejects(h.install(bundle), (error: { code?: string; text_key?: string; text_args?: Record<string, unknown> }) => {
    assert.equal(error.code, "plugin.capability_missing");
    assert.equal(error.text_key, "workbench.plugin-install.error.requirement-missing");
    assert.equal(error.text_args?.reason, REASON);
    return true;
  });
  assert.equal(await row(CONSUMER), undefined, "a refused install leaves nothing behind");

  await h.install(provider(publisher));
  assert.deepEqual(await requires(bundle), [{ capability_id: NEEDED, optional: false, reason: REASON, satisfied: true }]);
  await h.install(bundle);
  assert.equal((await row(CONSUMER))?.state, "running");
  assert.equal(await works(), true);

  await h.reopen();
  assert.equal(await works(), true, "both start again when the project opens, whichever is first");
});

test("the plugin it needs is switched off or removed later: it keeps running, does not start again without it, and comes back by itself", sandboxTimeout, async t => {
  const { h, publisher, requires, row, works } = await fixture(t);
  await h.install(provider(publisher));
  await h.install(consumer(publisher, needsNotes));

  await h.control("disable", { plugin_id: PROVIDER });
  assert.equal(await works(), true, "a running plugin is not stopped under the person");
  assert.deepEqual(await requires(consumer(publisher, [{ capability_id: NEEDED, reason: "Another edition" }])),
    [{ capability_id: NEEDED, optional: false, reason: "Another edition", satisfied: false, provider: "Notes" }], "the plugin to switch on is named");

  await h.reopen();
  assert.equal(await works(), false);
  assert.equal((await row(CONSUMER))?.recovery_error, "plugin.capability_missing", "Settings says why it did not start");

  await h.control("enable", { plugin_id: PROVIDER });
  assert.equal(await works(), true, "it starts once the capability is back");
  assert.equal((await row(CONSUMER))?.recovery_error, null);

  await h.control("uninstall", { plugin_id: PROVIDER, keep_data: false });
  await h.reopen();
  assert.equal(await works(), false);
  await h.install(provider(publisher));
  assert.equal(await works(), true, "installing it again brings it back too");
});

test("an optional requirement never holds a plugin back, and an action the provider did not list still counts", sandboxTimeout, async t => {
  const { h, publisher, requires, row } = await fixture(t);
  const optional = consumer(publisher, [{ capability_id: NEEDED, reason: "Adds your notes", optional: true }]);
  assert.deepEqual(await requires(optional), [{ capability_id: NEEDED, optional: true, reason: "Adds your notes", satisfied: false }]);
  await h.install(optional);
  assert.equal((await row(CONSUMER))?.state, "running");
  await h.install(provider(publisher, false));
  assert.deepEqual(await requires(consumer(publisher, needsNotes)), [{ capability_id: NEEDED, optional: false, reason: REASON, satisfied: true }]);
});
