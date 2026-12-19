import { feedErrors } from "./contract/feed.js";
import { requireParam } from "./route-input.js";
import type { FeedPluginRouteHandler } from "./routes.js";
import type { FeedRouteHandlerPorts } from "./route-handler-ports.js";
import { feedItemActions } from "./item-actions.js";

const ITEM_ACTIONS = new Set(["read", "inbox", "save", "archive", "restore", "undo-ignore", "promote"]);

export function createFeedItemRouteHandlers(options: FeedRouteHandlerPorts): Record<string, FeedPluginRouteHandler> {
  return {
    // The route only translates the URL; every caller runs the same registered Feed item actions.
    "feed.item.action": async ({ params }) => {
      const itemId = requireParam(params.item_id, "item_id");
      const action = params.action ?? "";
      if (!ITEM_ACTIONS.has(action)) throw feedErrors.request_invalid("Unknown Feed item action", { key: "common.error.invalid" });
      if (action === "read") return { status: 200, body: await options.actions.invoke(feedItemActions.read, { item_id: itemId }) };
      const at = { item_id: itemId };
      if (action === "promote") {
        return { status: 200, body: await options.actions.invoke(feedItemActions.promote, at) };
      }
      const result = action === "restore" ? await options.actions.invoke(feedItemActions.restore, at)
        : action === "undo-ignore" ? await options.actions.invoke(feedItemActions.undoIgnore, at)
        : action === "inbox" ? await options.actions.invoke(feedItemActions.inbox, at)
        : await options.actions.invoke(feedItemActions.disposition, { ...at, disposition: action === "save" ? "saved" : "archived" });
      return { status: 200, body: result };
    },
  };
}
