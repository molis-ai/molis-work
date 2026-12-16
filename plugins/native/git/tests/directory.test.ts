import assert from "node:assert/strict";
import test from "node:test";
import { isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "../../../../tests/fixtures/page-text-packs.js";
import { gitManifest, gitUiContribution } from "@molis-ai/molis-work-plugin-git";

test("Git keeps its change browser and reader on the main page without a directory source", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en"), shippedPagePack("git", "en")] }));
  const id = gitManifest.plugin_uuid, provider = { provider_id: id, plugin_id: id, kind: "plugin" as const, title: gitManifest.name };
  const { boundActions } = createIsolatedPluginHarness({ plugins: [{ id,
    actions: gitManifest.actions!.map(action => ({ ...action, provider, availability: { available: true } })),
    invoke: () => assert.fail("Opening the page should not call a directory action") }] });
  assert.deepEqual((await boundActions.discover()).filter(entry => isDirectoryListSource(entry.action)), []);
  const { descriptor } = gitUiContribution;
  assert.ok(descriptor.surfaces.every(surface => surface.target_slot_id === "workbench.main"));
  const html = gitUiContribution.render({ contribution_id: descriptor.contribution_id, surface: "workbench",
    model: { route_prefix: "/project", primitives: { escape: String, text: key => key } } });
  assert.match(html, /data-git-list/);
  assert.match(html, /data-git-results/);
  assert.match(html, /data-git-commit-message/);
});
