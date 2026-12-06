import { feedQueryActions } from "./query-actions.js";
import { feedRuleActions } from "./rule-actions.js";
import type { FeedPluginRouteHandler } from "./routes.js";
import type { FeedRouteHandlerPorts } from "./route-handler-ports.js";
import { createFeedSourceRouteHandlers } from "./source-route-handlers.js";
import { createFeedItemRouteHandlers } from "./item-route-handlers.js";
import { createFeedOutRuleRouteHandlers } from "./out-rule-route-handlers.js";
import { routePage } from "./page-input.js";

/**
 * The page's requests, each bound to a route of Feed's Manifest (served under /api/plugins/<plugin_id>/): HTTP adapts presentation and path
 * parameters to Feed's own actions; validation and business work belong to the actions. The Inbox's entries are the Inbox's to give.
 */
export function createFeedRouteHandlers(options: FeedRouteHandlerPorts): Record<string, FeedPluginRouteHandler> {
  return {
    "feed.snapshot": async ({ request }) => {
      const [snapshot, connectorAuth] = await Promise.all([
        options.actions.invoke(feedQueryActions.snapshot, routePage(Object.fromEntries(request.query))), options.actions.invoke(feedQueryActions.connections, {})]);
      const { items, ...directory } = snapshot;
      const recs = await options.actions.invoke(feedRuleActions.recommendations, { item_ids: items.map(row => row.item_id), page_size: Math.max(1, items.length) });
      const suggested = new Map(recs.items.map(row => [row.item_id, row.suggested_behavior_ids]));
      return { status: 200, body: { ...directory,
        feed_items: items.map(item => ({ ...item, suggested_behavior_ids: suggested.get(item.item_id) ?? [] })),
        connector_auth: connectorAuth } };
    },
    ...createFeedOutRuleRouteHandlers(options),
    ...createFeedSourceRouteHandlers(options),
    ...createFeedItemRouteHandlers(options),
  };
}
