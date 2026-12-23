import type { FeedApplication } from "@molis-ai/molis-work-plugin-feed";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";

/** A capture judgment for a Feed library arranged without the Plugin Runtime: the answer is `evaluate`'s, what Feed does with it is Feed's own. */
export function feedCaptureFixture(evaluate: (content: string) => { status: "ok" | "needs_review"; suggested_behavior_ids: string[] }) {
  const reference = { capability_id: "fixture.feed-judgment", provider_id: "0803111e-18ea-497f-a431-55f2222aa5ff" };
  const history: JudgmentRecord[] = [];
  let feed: FeedApplication | undefined;
  return { reference, history, attach(application: FeedApplication, _projectId: string) { feed = application; }, options: {
    captureJudgment: async (event: { project_id: string; item_id: string; rule_id: string }, _caller?: ActionCallContext) => {
      const item = feed!.getFeedItem(event.project_id, event.item_id), rule = feed!.outRules.get(event.project_id, event.rule_id);
      const answer = evaluate([item.title, item.summary, item.body ?? ""].filter(Boolean).join("\n"));
      const judgment: JudgmentRecord = { judgment_id: `fixture-${history.length}`, function_key: reference.capability_id, function_config_hash: null,
        subject: { kind: "feed_item", id: item.item_id, project_id: event.project_id }, use_id: "feed.capture",
        outcome: answer.status, suggested_behavior_ids: answer.suggested_behavior_ids, error_code: null, created_at: new Date().toISOString() };
      history.push(judgment);
      feed!.capture.recordJudgment(item, rule, judgment);
      return "judged" as const;
    },
  } };
}
