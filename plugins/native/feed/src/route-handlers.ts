import type { BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { feedErrors } from "./contract/feed.js";
import { feedItemActions } from "./item-actions.js";
import { parseFeedOutRulePatch, parseFeedOutRuleWrite } from "./out-rules.js";
import { routePage } from "./page-schema.js";
import { feedQueryActions } from "./query-actions.js";
import { feedRuleActions } from "./rule-actions.js";
import { feedSourceActions } from "./source-actions.js";

export type FeedPluginHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface FeedPluginRouteRequest {
  readonly method: FeedPluginHttpMethod;
  readonly pathname: string;
  readonly query: URLSearchParams;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface FeedPluginRouteResponse {
  readonly status: number;
  readonly body?: unknown;
}

export interface FeedPluginRouteContext {
  readonly params: Readonly<Record<string, string>>;
  readonly request: FeedPluginRouteRequest;
}

export type FeedPluginRouteHandler = (
  context: FeedPluginRouteContext,
) => FeedPluginRouteResponse | Promise<FeedPluginRouteResponse>;

export interface FeedRouteHandlerPorts {
  /** Feed's own actions, called as the person who made the request. */
  actions: Pick<BoundActionClient, "invoke">;
}

function requireParam(value: string | undefined, field: string): string {
  if (!value) throw feedErrors.item_not_found(`Missing Feed route parameter ${field}`, { key: "common.error.not-found" });
  return value;
}

function requireRuleId(value: string | undefined): string {
  if (!value) throw feedErrors.out_rule_not_found("Missing capture rule ID", { key: "common.error.not-found" });
  return value;
}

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

const ITEM_ACTIONS = new Set(["read", "inbox", "save", "archive", "restore", "undo-ignore", "promote"]);
const SOURCE_ACTIONS = new Set(["pause", "resume", "sync", "retry", "disconnect"]);

/**
 * The page's requests, each bound to a route of Feed's Manifest (served under /api/plugins/<plugin_id>/):
 * HTTP adapts presentation and path parameters to Feed's own actions; validation and business work belong to the actions.
 */
export function createFeedRouteHandlers(options: FeedRouteHandlerPorts): Record<string, FeedPluginRouteHandler> {
  const invoke = options.actions.invoke;
  return {
    "feed.snapshot": async ({ request }) => {
      const [snapshot, connectorAuth] = await Promise.all([
        invoke(feedQueryActions.snapshot, routePage(Object.fromEntries(request.query))),
        invoke(feedQueryActions.connections, {}),
      ]);
      const { items, ...directory } = snapshot;
      const recs = await invoke(feedRuleActions.recommendations, { item_ids: items.map(row => row.item_id), page_size: Math.max(1, items.length) });
      const suggested = new Map(recs.items.map(row => [row.item_id, row.suggested_behavior_ids]));
      return {
        status: 200,
        body: { ...directory, feed_items: items.map(item => ({ ...item, suggested_behavior_ids: suggested.get(item.item_id) ?? [] })), connector_auth: connectorAuth },
      };
    },
    "feed.out-rules.judgments": async () => {
      const first = await invoke(feedRuleActions.judgments, {});
      const choices = await directoryItems(first, cursor => invoke(feedRuleActions.judgments, { cursor }));
      return { status: 200, body: { choices, uses: first.uses } };
    },
    "feed.out-rules.preview-judgment": async ({ request }) => ({ status: 200, body: await invoke(feedRuleActions.previewJudgment, request.body) }),
    "feed.out-rules.preview": async ({ request }) => ({
      status: 200,
      body: await invoke(feedRuleActions.preview, {
        source_id: typeof request.body.source_id === "string" ? request.body.source_id : "",
        contains: typeof request.body.contains === "string" ? request.body.contains.trim() : "",
      }),
    }),
    "feed.out-rules.evaluate": async ({ request }) => {
      const ids = request.body.item_ids;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
        throw feedErrors.invalid_transition("Rule evaluation needs a list of item IDs", { key: "feed.error.rule-items-required" });
      }
      return { status: 200, body: await invoke(feedRuleActions.evaluate, { item_ids: ids }) };
    },
    "feed.out-rules.list": async ({ request }) => {
      const request_id = request.query.get("request_id");
      const filter = request_id === null ? {} : { request_id };
      const first = await invoke(feedRuleActions.list, filter);
      return { status: 200, body: { rules: await directoryItems(first, cursor => invoke(feedRuleActions.list, { ...filter, cursor })) } };
    },
    "feed.out-rules.create": async ({ request }) => ({ status: 201, body: await invoke(feedRuleActions.create, parseFeedOutRuleWrite(request.body)) }),
    "feed.out-rules.update": async ({ params, request }) => ({
      status: 200,
      body: await invoke(feedRuleActions.update, { rule_id: requireRuleId(params.rule_id), patch: parseFeedOutRulePatch(request.body) }),
    }),
    "feed.out-rules.delete": async ({ params }) => ({ status: 200, body: await invoke(feedRuleActions.delete, { rule_id: requireRuleId(params.rule_id) }) }),
    "feed.sources.create": async ({ request }) => {
      const result = await invoke(feedSourceActions.register, request.body);
      return { status: result.registered ? 201 : 200, body: result };
    },
    "feed.sources.add-account": async ({ request }) => {
      const result = await invoke(feedSourceActions.add_account, {
        service: request.body.service,
        ...(request.body.integration_id === undefined ? {} : { integration_id: request.body.integration_id }),
        name: String(request.body.name ?? ""),
      });
      return { status: result.registered ? 201 : 200, body: result };
    },
    "feed.sources.update": async ({ params, request }) => ({
      status: 200,
      body: await invoke(feedSourceActions.update, {
        source_id: requireParam(params.source_id, "source_id"),
        ...Object.fromEntries(["name", "description", "scope", "values"].flatMap(key => request.body[key] !== undefined ? [[key, request.body[key]]] : [])),
      }),
    }),
    "feed.sources.delete": async ({ params, request }) => {
      const historyDecision = request.body.history_decision;
      if (historyDecision !== "retain_history" && historyDecision !== "delete_local_history") {
        throw feedErrors.request_invalid("Source deletion needs a history decision", { key: "feed.ui.choose-what-do-local-history-either-option-stops" });
      }
      return { status: 200, body: await invoke(feedSourceActions.delete, { source_id: requireParam(params.source_id, "source_id"), history_decision: historyDecision }) };
    },
    "feed.sources.schedule": async ({ params, request }) => {
      const input: Record<string, unknown> = { ...request.body, source_id: requireParam(params.source_id, "source_id") };
      return { status: 200, body: await invoke(feedSourceActions.schedule, input) };
    },
    "feed.sources.action": async ({ params, request }) => {
      const sourceId = requireParam(params.source_id, "source_id");
      const action = params.action ?? "";
      if (!SOURCE_ACTIONS.has(action)) throw feedErrors.request_invalid("Unknown Feed source action", { key: "common.error.invalid" });
      const result = action === "pause" || action === "resume" ? await invoke(feedSourceActions.enabled, { source_id: sourceId, enabled: action === "resume" })
        : action === "disconnect" ? await invoke(feedSourceActions.disconnect, { source_id: sourceId })
        : action === "retry" ? await invoke(feedSourceActions.retry, { source_id: sourceId })
          : await invoke(feedSourceActions.sync, {
            source_id: sourceId,
            ...(typeof request.body.idempotency_key === "string" ? { idempotency_key: request.body.idempotency_key } : {}),
            ...(request.body.mode === "rebuild_cursor" ? { mode: "rebuild_cursor" as const } : {}),
            ...(request.body.retry_set_aside === true ? { retry_set_aside: true } : {}),
          });
      return { status: 200, body: result };
    },
    "feed.item.action": async ({ params }) => {
      const itemId = requireParam(params.item_id, "item_id");
      const action = params.action ?? "";
      if (!ITEM_ACTIONS.has(action)) throw feedErrors.request_invalid("Unknown Feed item action", { key: "common.error.invalid" });
      const at = { item_id: itemId };
      const result = action === "read" ? await invoke(feedItemActions.read, at)
        : action === "promote" ? await invoke(feedItemActions.promote, at)
          : action === "restore" ? await invoke(feedItemActions.restore, at)
            : action === "undo-ignore" ? await invoke(feedItemActions.undoIgnore, at)
              : action === "inbox" ? await invoke(feedItemActions.inbox, at)
                : await invoke(feedItemActions.disposition, { ...at, disposition: action === "save" ? "saved" : "archived" });
      return { status: 200, body: result };
    },
  };
}
