import { feedRuleActions } from "./rule-actions.js";
import type { FeedPluginRouteHandler } from "./routes.js";
import type { FeedRouteHandlerPorts } from "./route-handler-ports.js";
import { feedErrors } from "./contract/feed.js";
import { parseFeedOutRulePatch, parseFeedOutRuleWrite } from "./out-rules.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";

function requireRuleId(value: string | undefined): string {
  if (!value) throw feedErrors.out_rule_not_found("Missing capture rule ID", { key: "common.error.not-found" });
  return value;
}

/** The rule editor and its HTTP directory both consume the complete authorized catalog. */
async function directoryItems<T>(first: Page<T>, next: (cursor: string) => Promise<Page<T>>): Promise<T[]> {
  const items = [...first.items];
  let cursor = first.next_cursor;
  while (cursor !== null) {
    const page = await next(cursor);
    for (const row of page.items) items.push(row);
    cursor = page.next_cursor;
  }
  return items;
}

export function createFeedOutRuleRouteHandlers(options: FeedRouteHandlerPorts): Record<string, FeedPluginRouteHandler> {
  return {
    "feed.out-rules.judgments": async () => {
      const first = await options.actions.invoke(feedRuleActions.judgments, {});
      const choices = await directoryItems(first, cursor => options.actions.invoke(feedRuleActions.judgments, { cursor }));
      return { status: 200, body: { choices, usages: first.usages } };
    },
    "feed.out-rules.preview-judgment": async ({ request }) => ({ status: 200, body: await options.actions.invoke(feedRuleActions.previewJudgment, request.body) }),
    "feed.out-rules.preview": async ({ request }) => ({ status: 200, body: await options.actions.invoke(feedRuleActions.preview, {
      source_id: typeof request.body.source_id === "string" ? request.body.source_id : "",
      contains: typeof request.body.contains === "string" ? request.body.contains.trim() : "",
    }) }),
    "feed.out-rules.evaluate": async ({ request }) => {
      const ids = request.body.item_ids;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw feedErrors.invalid_transition("Rule evaluation needs a list of item IDs", { key: "feed.error.rule-items-required" });
      const result = await options.actions.invoke(feedRuleActions.evaluate, { item_ids: ids });
      return { status: 200, body: result };
    },
    "feed.out-rules.list": async () => {
      const first = await options.actions.invoke(feedRuleActions.list, {});
      const rules = await directoryItems(first, cursor => options.actions.invoke(feedRuleActions.list, { cursor }));
      return { status: 200, body: { rules } };
    },
    "feed.out-rules.create": async ({ request }) => {
      const body = await options.actions.invoke(feedRuleActions.create, parseFeedOutRuleWrite(request.body));
      return { status: 201, body };
    },
    "feed.out-rules.update": async ({ params, request }) => {
      const body = await options.actions.invoke(feedRuleActions.update, { rule_id: requireRuleId(params.rule_id), patch: parseFeedOutRulePatch(request.body) });
      return { status: 200, body };
    },
    "feed.out-rules.delete": async ({ params }) => {
      const body = await options.actions.invoke(feedRuleActions.delete, { rule_id: requireRuleId(params.rule_id) });
      return { status: 200, body };
    },
  };
}
