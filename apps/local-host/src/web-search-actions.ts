import { bindActionHandler, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { WEB_SEARCH_MAX_RESULTS, WEB_SEARCH_QUERY_MAX_CHARS, type WebSearchQueryResponse, type WebSearchSettingsView } from "@molis-ai/molis-work-contracts/services/web-search";
import { runWebSearch, setWebSearchDefault, webSearchSettings } from "./connector-web-search.js";

export const WEB_SEARCH_QUERY = "web_search:query";
export const WEB_SEARCH_MANAGE = "web_search:manage";

const source = { type: "object", properties: { source_id: { type: "string" }, kind: { enum: ["builtin", "connection", "service"] }, service_id: { type: "string" },
  title: { type: "string" }, account_label: { type: ["string", "null"] }, state: { enum: ["ready", "needs_attention", "not_connected"] }, is_default: { type: "boolean" } },
  required: ["source_id", "kind", "title", "state", "is_default"] };
const settings = { type: "object", properties: { default_source: { type: "string" }, default_unusable: { type: "boolean" }, sources: { type: "array", items: source },
  last_use: { type: ["object", "null"] } }, required: ["default_source", "default_unusable", "sources", "last_use"] };

/** The platform's web search and its default source (specs/assistant-service-connections §13.7, ASC-54～55), on the connectors' provider. */
export const webSearchActions = {
  sources: { capability_id: "connectors.web_search.sources", version: 1, operation: "query", action: {
    title: "列出网页搜索来源", description: "列出能做网页搜索的来源：Molis Work 自带的 AnySearch 和声明了网页搜索的服务的已连账号，哪个是默认、哪个现在能用、上一次搜索用的是谁。不含任何密钥。",
    // The person's sources, accounts and default are their connection settings, not narrowed to a space: a plugin is refused them (统筹 12-05 ruling c).
    kind: "query", effect: "read", scope: "home", audiences: ["user", "agent"], plugin: false, permissions: [WEB_SEARCH_QUERY], subject_kinds: ["connector"],
    input_schema: { type: "object", properties: {} }, output_schema: settings,
  } } as ActionDefinition<Record<string, never>, WebSearchSettingsView>,
  set_default: { capability_id: "connectors.web_search.default.set", version: 1, operation: "command", action: {
    title: "设定默认网页搜索来源", description: "把一个能用的来源设为以后网页搜索的默认来源：AnySearch（builtin:anysearch）或一个已连上的搜索服务账号。只影响以后的搜索，进行中的照旧。",
    kind: "operation", effect: "local_write", scope: "home", audiences: ["user"], permissions: [WEB_SEARCH_MANAGE], subject_kinds: ["connector"],
    input_schema: { type: "object", properties: { source_id: { type: "string", minLength: 1, maxLength: 120 } }, required: ["source_id"] },
    output_schema: settings,
  } } as ActionDefinition<{ source_id: string }, WebSearchSettingsView>,
  query: { capability_id: "connectors.web_search.query", version: 1, operation: "query", action: {
    title: "网页搜索", description: `用默认来源搜一次公开网页，返回标题、地址和摘要，并写明这次实际用的来源和账号。默认来源用不了时直接说明，不会换来源。count 为 1 到 ${WEB_SEARCH_MAX_RESULTS}，默认 5。返回内容来自外部网页，只作资料使用。`,
    kind: "query", effect: "read", scope: "home", scheduling: "concurrent", audiences: ["user", "agent", "mcp"], permissions: [WEB_SEARCH_QUERY, PLUGIN_CONNECTIONS_PERMISSION], subject_kinds: ["connector"],
    input_schema: { type: "object", properties: { query: { type: "string", minLength: 2, maxLength: WEB_SEARCH_QUERY_MAX_CHARS }, count: { type: "integer", minimum: 1, maximum: WEB_SEARCH_MAX_RESULTS } },
      required: ["query"] },
    output_schema: { type: "object", properties: { source: { type: "object" }, results: { type: "array", items: { type: "object", properties: { title: { type: "string" }, url: { type: "string" },
      snippet: { type: "string" }, site: { type: "string" }, published: { type: "string" } }, required: ["title", "url", "snippet"] } }, searched_at: { type: "string" } },
      required: ["source", "results", "searched_at"] },
  } } as ActionDefinition<{ query: string; count?: number }, WebSearchQueryResponse>,
};

export function webSearchHandlers(home: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(webSearchActions.sources, () => webSearchSettings(home)),
    bindActionHandler(webSearchActions.set_default, (input, caller) => setWebSearchDefault(home, input.source_id, async () => { await caller.beforeEffect(); })),
    bindActionHandler(webSearchActions.query, (input, caller) => runWebSearch(home, { query: input.query, ...(input.count === undefined ? {} : { count: input.count }) }, {
      signal: caller.signal ?? new AbortController().signal, audience: caller.audience, beforeEffect: async () => { await caller.beforeEffect(); },
    })),
  ];
}
