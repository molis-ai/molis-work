import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { feedInformationPlanAction, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { openTestHome } from "./fixtures/test-home.js";

// BL-b44-information-plan-to-feed (was T-014 RAC-1181): the information plan is Feed's own action. It reads Inbox by capability id, never by
// importing Inbox's package.
test("BL-b44-information-plan-to-feed: Feed declares the plan and reads Inbox by capability id", () => {
  assert.ok(feedManifest.actions?.some(definition => definition.capability_id === feedInformationPlanAction.capability_id), "the plan is in Feed's Manifest");
  assert.deepEqual((feedInformationPlanAction.action.required_actions ?? []).map(reference => reference.capability_id), ["inbox.list"]);
  assert.equal(feedInformationPlanAction.action.scheduling, "concurrent", "it waits for the model, so it commits nothing before beforeEffect()");
});

test("B9 Feed information plans use the Host's structured model output", async t => {
  let answer = "";
  const home = await openTestHome(t, { host: { completeText: async (_prompt, options) => {
    assert.ok(options?.structured?.schema && options.structured.name, "Feed requested a named schema");
    return answer;
  } } });
  const { project_id, reference } = await home.createProject("Feed plan", ["feed", "inbox"].map(builtinPluginUuid));
  const action = await home.host.withProject(reference, async ({ store }) => {
    const source = (await createLocalFeedSourceService(store.db, project_id).register({ kind: "web_query", query: "release notes" })).source;
    const { item } = createLocalFeedApplication(store.db).ingestItem({ source, externalId: "release", title: "Release notes", summary: "Changes for maintainers", occurredAt: new Date().toISOString() });
    return { kind: "configure_filter", source_id: source.source_id, sample_item_id: item.item_id, name: "Releases", instructions: "Send release notes to Inbox." };
  });
  const client = bindActionClient(home.host.actionClient(reference), () => ({ actor_id: "owner", project_id, audience: "user", locale: "en",
    principal: { kind: "human", entry: "workbench" }, permissions: feedInformationPlanAction.action.permissions }));
  const plan = () => client.invoke(feedInformationPlanAction, { prompt: "Help me filter release notes." });
  const valid = JSON.stringify({ message: "Review this filter.", action });
  await t.test("a checked filter proposal is offered for confirmation", async () => {
    answer = valid;
    assert.deepEqual((await plan()).action, action);
  });
  for (const [scenario, raw] of [
    ["plain text", "建议先按主题筛选最近三条更新，再汇总成周报。"],
    ["an unknown action", JSON.stringify({ message: "Review this filter.", action: { ...action, kind: "unknown" } })],
    ["a valid proposal wrapped in prose", `  Here is the plan:\n${valid}\nPlease review it.  `],
  ]) {
    await t.test(`P1-07 json_invalid keeps ${scenario} whole without offering an action`, async () => {
      answer = raw;
      const result = await plan();
      assert.equal(result.message, raw);
      assert.equal(result.action, null);
    });
  }
  await t.test("a whitespace-only reply shows a notice", async () => {
    answer = "   ";
    const result = await plan();
    assert.equal(result.action, null);
    assert.ok(result.message.trim());
  });
});
