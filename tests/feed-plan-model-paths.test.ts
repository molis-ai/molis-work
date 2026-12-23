import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { FEED_PLUGIN_ID, feedInformationPlanAction, feedRuleActions } from "@molis-ai/molis-work-plugin-feed";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

/** A Feed project with one release item and a model that answers each plan request in turn, as `answer` decides. */
async function feedPlan(t: TestContext, answer: (request: number, signal: AbortSignal) => Promise<string>) {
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
  let requests = 0;
  const endpoint = await loopbackModel(t, async (_, request) =>
    cogniaScriptedResponse({ name: "submit_answer", input: { message: await answer(++requests, request.signal), action } }));
  await seedConfiguredModels(home.home, undefined, new URL(endpoint).origin, home.withCatalog);
  const client = home.host.actionClient(reference);
  const actions = (control?: Pick<ActionCallContext, "signal" | "validate_authority">) => bindActionClient(client, () => ({ actor_id: "owner",
    project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: feedInformationPlanAction.action.permissions, ...control }));
  const rules = async () => (await actions().invoke(feedRuleActions.list, {})).items;
  const input = { prompt: "Help me filter release notes.", selected_item_id: action.sample_item_id };
  return { home, project_id, action, actions, rules, input, requests: () => requests };
}

for (const change of ["cancel", "revoke model:invoke"] as const) {
  test(`104-1b T2 Feed: ${change} while the model waits leaves no plan or rule, and a fresh request succeeds`, { timeout: 60_000 }, async t => {
    const entered = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<void>();
    const { home, project_id, action, actions, rules, input, requests: sent } = await feedPlan(t, async (request, signal) => {
      if (request === 1) { entered.resolve(signal); await release.promise; return "Old plan"; }
      return "New plan";
    });
    assert.deepEqual(await rules(), []);
    const controller = new AbortController();
    const pending = actions({ signal: controller.signal }).invoke(feedInformationPlanAction, input);
    try {
      const signal = await Promise.race([entered.promise, pending.then(() => assert.fail("plan returned before the model answered"))]);
      assert.equal(sent(), 1);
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
    assert.equal(sent(), 1, "restoring the grant must not restart the old call");
    const plan = await actions().invoke(feedInformationPlanAction, input);
    assert.equal(plan.message, "New plan");
    assert.deepEqual(plan.action, action);
    assert.equal(sent(), 2);
    assert.deepEqual(await rules(), [], "a proposal still needs confirmation");
  });
}

test("104-1b T3 Feed: the model connection changes after the answer, so that plan is refused and nothing is asked again", { timeout: 60_000 }, async t => {
  const { home, actions, rules, input, requests } = await feedPlan(t, async request => request === 1 ? "Old plan" : "New plan");
  let changed = false;
  // The answer is in; before the plan is handed back the person reconnects the model.
  const validate_authority = () => {
    if (changed || requests() === 0) return;
    changed = true;
    withConnectorConnections(home.home, store => {
      const connection = store.list("model-api")[0]!;
      store.setEnabled(connection.connection_id, false);
      store.setEnabled(connection.connection_id, true);
    });
  };
  await assert.rejects(actions({ validate_authority }).invoke(feedInformationPlanAction, input), { code: "actions.configuration_changed" });
  assert.ok(changed);
  assert.equal(requests(), 1, "the refused plan is not asked for again");
  assert.deepEqual(await rules(), []);
  const plan = await actions().invoke(feedInformationPlanAction, input);
  assert.equal(plan.message, "New plan");
  assert.equal(requests(), 2);
});
