import assert from "node:assert/strict";
import test from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFeedInformationPlanHandler, feedInformationPlanAction, feedManifest, type FeedApplication, type FeedInformationPlan } from "@molis-ai/molis-work-plugin-feed";

// BL-b44-information-plan-to-feed (was T-014 RAC-1181): the information plan is Feed's own action. It reads Inbox by capability id, never by
// importing Inbox's package.
test("BL-b44-information-plan-to-feed: Feed declares the plan and reads Inbox by capability id", () => {
  assert.ok(feedManifest.actions?.some(definition => definition.capability_id === feedInformationPlanAction.capability_id), "the plan is in Feed's Manifest");
  assert.deepEqual((feedInformationPlanAction.action.required_actions ?? []).map(reference => reference.capability_id), ["inbox.list"]);
  assert.equal(feedInformationPlanAction.action.scheduling, "concurrent", "it waits for the model, so it commits nothing before beforeEffect()");
});

test("P1-07 / plugins-04: feed.information.plan preserves raw reply.text when model output is json_invalid", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [{ format_version: 1, owner: "feed", locale: "zh", messages: { "feed.information-plan.no-runnable-action": "暂无可直接执行的方案。" } }] }));
  const rawText = "建议先按主题筛选最近三条更新，再汇总成周报。";
  const feed = {
    sources: { list: () => [] },
    reads: { page: () => [] },
  } as unknown as FeedApplication;
  const caller: ActionExecutionContext = {
    actor_id: "owner",
    project_id: "p-feed",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["feed:read", "inbox:read", "model:invoke"],
    beforeEffect: async () => {},
  };
  let reply = { text: rawText, json_invalid: true as const, validateResult() {} };
  const model = {
    availability: () => ({ available: true as const }),
    complete: async () => reply,
  } as unknown as PluginModelClient;
  const handler = createFeedInformationPlanHandler(feed, "p-feed", {
    model,
    inboxEntries: async () => [],
  });

  const preserved = await handler.handle(caller, { prompt: "帮我整理最近的新内容" }) as FeedInformationPlan;
  assert.equal(preserved.message, rawText);
  assert.equal(preserved.action, null);

  // Empty whitespace-only invalid JSON still returns a non-empty notice without crashing.
  reply = { text: "   ", json_invalid: true as const, validateResult() {} };
  const empty = await handler.handle(caller, { prompt: "帮我整理最近的新内容" }) as FeedInformationPlan;
  assert.equal(empty.action, null);
  assert.ok(empty.message.trim().length > 0);
});
