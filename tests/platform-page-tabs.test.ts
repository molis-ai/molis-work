import assert from "node:assert/strict";
import test from "node:test";
import { pluginTabTitles } from "@molis-ai/molis-work-app-workbench";
import { clientPluginDirectory, railEntries } from "@molis-ai/molis-work-app-workbench/board-parts";
import { createTabWorkspaceOps, isLoosePluginTab, readTabWorkspace, settlePluginTabs, withLayout, withPluginGroups, withSidePane } from "../apps/workbench/dist/tab-workspace-ops.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

for (const locale of ["zh", "en", "ja"]) {
  test(`Session and artifact tabs can reopen in an empty project without appearing in the plugin list (${locale})`, () => {
    const packs = ["workbench", "plugin-builder", "shelf"].map(prefix => shippedPagePack(prefix, locale));
    const text = pageTextForPacks(locale, packs);
    const titles = withPagePacks(locale, packs, () => pluginTabTitles([]));
    const ops = withLayout(withSidePane(withPluginGroups(createTabWorkspaceOps(titles), settlePluginTabs, isLoosePluginTab)));
    const state = ops.create();
    assert.deepEqual(railEntries([], []), []);
    const directory = clientPluginDirectory([]);
    for (const id of ["sessions", "artifacts"]) {
      const entry = directory.find(row => row.id === id);
      assert.ok(entry?.platform);
      assert.equal(entry.order, undefined);
      ops.openPlugin(state, id);
      ops.openPlugin(state, id);
      const closed = ops.closePluginGroup(state, state.focusedPaneId, id);
      assert.equal(closed.tabs.length, 1, "selecting the menu entry again reuses its tab");
      assert.notEqual(ops.shownPlugin(ops.focused(state)), id);
      ops.reopenPluginGroup(state, closed);
      const restored = readTabWorkspace(JSON.parse(JSON.stringify(state)));
      assert.ok(restored);
      const current = ops.shownPlugin(ops.focused(restored));
      assert.equal(current, id);
      assert.equal(ops.pluginTitle(current), text(`workbench.${id}.navigation-name`));
    }
  });
}
