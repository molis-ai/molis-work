import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { FEED_PLUGIN_ID, feedInformationPlanAction, feedRuleActions } from "@molis-ai/molis-work-plugin-feed";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

for (const change of ["cancel", "revoke model:invoke"] as const) {
  test(`104-1b T2 Feed: ${change} while the model waits leaves no plan or rule, and a fresh request succeeds`, { timeout: 60_000 }, async t => {
    const home = await openTestHome(t, { host: { completeText: undefined } });
    const { project_id, reference } = await home.createProject("Feed plans", [FEED_PLUGIN_ID, builtinPluginUuid("inbox")]);
    const action = await home.host.withProject(reference, async ({ store }) => {
      const source = (await createLocalFeedSourceService(store.db, project_id).register({ kind: "web_query", query: "release notes" })).source;
      const feed = createLocalFeedApplication(store.db);
      const { item } = feed.ingestItem({ source, externalId: "release", title: "Release notes", summary: "Changes for maintainers",
        occurredAt: new Date().toISOString(), attention: false });
      await feed.flushPendingJudgments();
      return { kind: "configure_filter", source_id: source.source_id, sample_item_id: item.item_id, name: "Releases", instructions: "Keep release notes." };
    });

    const entered = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<void>();
    let requests = 0;
    const endpoint = await loopbackModel(t, async (_, request) => {
      const first = ++requests === 1;
      if (first) { entered.resolve(request.signal); await release.promise; }
      return cogniaScriptedResponse({ name: "submit_answer", input: { message: first ? "Old plan" : "New plan", action } });
    });
    await seedConfiguredModels(home.home, undefined, new URL(endpoint).origin, home.withCatalog);
    const client = home.host.actionClient(reference);
    const actions = (signal?: AbortSignal) => bindActionClient(client, () => ({ actor_id: "owner", project_id, audience: "user",
      principal: { kind: "human", entry: "workbench" }, permissions: feedInformationPlanAction.action.permissions, signal }));
    const rules = async () => (await actions().invoke(feedRuleActions.list, {})).items;
    const input = { prompt: "Help me filter release notes.", selected_item_id: action.sample_item_id };
    assert.deepEqual(await rules(), []);
    const controller = new AbortController();
    const pending = actions(controller.signal).invoke(feedInformationPlanAction, input);
    try {
      const signal = await Promise.race([entered.promise, pending.then(() => assert.fail("plan returned before the model answered"))]);
      assert.equal(requests, 1);
      assert.equal(signal.aborted, false);
      const disconnected = once(signal, "abort", { signal: t.signal });
      if (change === "cancel") controller.abort();
      else {
        const permissions = home.host.permissions!.service;
        await setServiceSwitch(permissions, FEED_PLUGIN_ID, project_id, "model:invoke", false);
        await setServiceSwitch(permissions, FEED_PLUGIN_ID, project_id, "model:invoke", true);
      }
      // The action and the actual HTTP request must end even while the old answer is still held.
      const refused = assert.rejects(pending, change === "cancel" ? { name: "AbortError" } : { code: "plugin.grant_denied" });
      await Promise.all([refused, disconnected]);
    } finally { release.resolve(); }

    assert.deepEqual(await rules(), []);
    assert.equal(requests, 1, "restoring the grant must not restart the old call");
    const plan = await actions().invoke(feedInformationPlanAction, input);
    assert.equal(plan.message, "New plan");
    assert.deepEqual(plan.action, action);
    assert.equal(requests, 2);
    assert.deepEqual(await rules(), [], "a proposal still needs confirmation");
  });
}
