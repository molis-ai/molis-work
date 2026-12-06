import { SearchError, type SearchProviderExecutionRequest } from "@adeptify/search-evidence-layer";
import { createAnySearchProvider } from "@adeptify/search-evidence-layer/providers/anysearch";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { isMaterialProxyConfigurationError } from "@molis-ai/molis-work-contracts/services/materials";
import {
  WEB_SEARCH_BUILTIN_SOURCE, type WebSearchQueryResponse, type WebSearchResult, type WebSearchSettingsView,
  type WebSearchSourceView,
} from "@molis-ai/molis-work-contracts/services/web-search";
import { controlledConnectorFetch } from "@molis-ai/molis-work-plugin-sdk";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { webSearchDriver } from "./builtin-drivers.js";
import { homeIntegrationRegistry } from "./builtin-integrations.js";
import { listConnectorConnectionViews, readConnectorConnectionView } from "./connector-connection-views.js";
import { resolveApiConnection } from "./connector-access.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import { withConnectorRequest } from "./connector-lifecycle.js";
import { ANYSEARCH_TRANSPORT_PROFILE_ID, createAnySearchTransport } from "./anysearch-transport.js";
import { readWebSearchDefault, readWebSearchLastUse, writeWebSearchDefault, writeWebSearchLastUse } from "./web-search-store.js";
import { SEARCH_AUTH_REFUSED, rememberConnectorCheck } from "./connector-observations.js";

/**
 * The platform's web search (specs/assistant-service-connections §8.2, §13.7; ASC-54～55): the sources a person can pick, the one
 * default, and a search through it. The sources come only from declarations (integrations of kind `web_search`) plus the built-in
 * AnySearch; nothing names a service here. A default that cannot be used stops the search with its reason and is never swapped.
 */
export const webSearchErrors = defineErrorCodes("connector.web_search", {
  source_unknown: "invalid",
  source_unusable: "unavailable",
  needs_auth: "unavailable",
  rate_limited: "rate_limited",
  provider: "upstream",
  network: "upstream",
  changed: "conflict",
  query_invalid: "invalid",
});

const builtin: WebSearchSourceView = { source_id: WEB_SEARCH_BUILTIN_SOURCE, kind: "builtin", title: "AnySearch", state: "ready", is_default: false };
const ANYSEARCH_PROVIDER = createAnySearchProvider();

/** The services that declare a web search, with their titles as the directory gives them in the reader's language. */
async function searchServices(home: string): Promise<Map<string, string>> {
  const registry = await homeIntegrationRegistry(home);
  const declared = new Set(registry.listIntegrations("web_search").map(entry => entry.declaration.service_id));
  return new Map(registry.connectionServices().flatMap(({ declaration, word }) => declared.has(declaration.service_id)
    ? [[declaration.service_id, word(declaration.title)] as const] : []));
}

type AccountView = ReturnType<typeof listConnectorConnectionViews>[number];
const hasSearchMethod = (row: AccountView) => row.auth_method === "token" || row.auth_method === "oauth";
function accountSource(row: AccountView, title: string, chosen: string): WebSearchSourceView {
  const name = row.display_name !== row.service_id && row.display_name !== title ? row.display_name : row.account_label;
  return { source_id: row.connection_id, kind: "connection", service_id: row.service_id, title, account_label: name ?? null,
    state: row.enabled && row.state === "connected" ? "ready" : "needs_attention", is_default: chosen === row.connection_id };
}

function findSource(home: string, chosen: string, services: Map<string, string>): WebSearchSourceView | undefined {
  if (chosen === WEB_SEARCH_BUILTIN_SOURCE) return { ...builtin, is_default: true };
  const row = readConnectorConnectionView(home, chosen);
  const title = row && services.get(row.service_id);
  return row && title && hasSearchMethod(row) ? accountSource(row, title, chosen) : undefined;
}

/** Every source in the order a person reads them: the built-in one, then each service's accounts, then services with none. */
export async function webSearchSettings(home: string): Promise<WebSearchSettingsView> {
  const services = await searchServices(home);
  const chosen = readWebSearchDefault(home);
  const connections = listConnectorConnectionViews(home).filter(hasSearchMethod);
  const sources: WebSearchSourceView[] = [{ ...builtin, is_default: chosen === WEB_SEARCH_BUILTIN_SOURCE }];
  for (const [serviceId, title] of services) {
    const accounts = connections.filter(row => row.service_id === serviceId);
    for (const row of accounts) sources.push(accountSource(row, title, chosen));
    if (!accounts.length) sources.push({ source_id: `service:${serviceId}`, kind: "service", service_id: serviceId, title, state: "not_connected", is_default: false });
  }
  const current = sources.find(source => source.source_id === chosen);
  return { default_source: chosen, default_unusable: !current || current.state !== "ready", sources, last_use: readWebSearchLastUse(home) };
}

/** Makes a source the default for later searches: the built-in one or a usable account of a declared search service. */
export async function setWebSearchDefault(home: string, sourceId: string, beforeEffect: () => Promise<void>): Promise<WebSearchSettingsView> {
  const services = await searchServices(home);
  await beforeEffect();
  const source = findSource(home, sourceId, services);
  if (!source) throw webSearchErrors.source_unknown("这个来源不能设为默认：先连上它的账号");
  if (source.state !== "ready") throw webSearchErrors.source_unusable("这个账号现在用不了，先在服务连接里修好再设为默认");
  writeWebSearchDefault(home, sourceId);
  return webSearchSettings(home);
}

interface SearchCall {
  readonly signal: AbortSignal; readonly audience: string; beforeEffect(): Promise<void>;
}

/**
 * A search through the default source as it is when the search starts. Every source is searched by a `WebSearchDriver` with the same
 * ports and its refusal said the same way: the built-in AnySearch driver needs no account; a connected account's driver is first given
 * its key, and the account must stay as it was for the whole search.
 */
export async function runWebSearch(home: string, input: { query: string; count?: number }, call: SearchCall): Promise<WebSearchQueryResponse> {
  const query = input.query.trim();
  if (query.length < 2) throw webSearchErrors.query_invalid("搜索词至少两个字");
  // How many results is the caller's to say; the platform cuts nothing. A service whose own API returns fewer is answered with what it returned.
  const count = Math.max(1, Math.trunc(input.count ?? 5));
  const chosen = readWebSearchDefault(home);
  const source = chosen === WEB_SEARCH_BUILTIN_SOURCE ? builtin : findSource(home, chosen, await searchServices(home));
  if (!source) throw webSearchErrors.source_unusable("默认的网页搜索来源已经不在了：去设置的「网页搜索」换一个，不会自动改用别的来源");
  if (source.state !== "ready") throw webSearchErrors.source_unusable(`默认的网页搜索来源 ${source.title} 现在用不了：去服务连接修好，或在「网页搜索」换一个；不会自动改用别的来源`);
  const driver = source.kind === "builtin" ? anySearchDriver(() => call.beforeEffect()) : webSearchDriver(source.service_id!);
  if (!driver) throw webSearchErrors.source_unusable(`${source.title} 的搜索还不能由平台调用`);
  const maximum = driver.max_query_characters;
  if (maximum && [...query].length > maximum) throw webSearchErrors.query_invalid(`${source.title} 每次最多搜索 ${maximum} 个字符，请缩短搜索词`);
  if (source.kind === "builtin") {
    const current = () => call.signal.throwIfAborted();
    return searchThrough(home, source, driver, { query, count, fetch: noFetch }, call, current);
  }
  return connectedSearch(home, source, driver, { query, count }, call);
}

async function finishSearch(home: string, source: WebSearchSourceView, results: WebSearchResult[], call: SearchCall, current: () => void): Promise<WebSearchQueryResponse> {
  const searchedAt = new Date().toISOString();
  await call.beforeEffect(); call.signal.throwIfAborted();
  current();
  const used = { source_id: source.source_id, ...(source.service_id ? { service_id: source.service_id } : {}), title: source.title, ...(source.kind === "connection" ? { account_label: source.account_label ?? null } : {}) };
  writeWebSearchLastUse(home, { source_id: source.source_id, title: source.title, account_label: source.account_label ?? null, used_at: searchedAt, audience: call.audience });
  return { source: used, results, searched_at: searchedAt };
}

/** One search through a driver, and its failure in the person's words. `revision` is the account's, when the source is one. */
async function searchThrough(home: string, source: WebSearchSourceView, driver: WebSearchDriver,
  ports: { readonly query: string; readonly count: number; readonly token?: string; readonly fetch: typeof fetch }, call: SearchCall, current: () => void, revision?: string): Promise<WebSearchQueryResponse> {
  let results: WebSearchResult[];
  try {
    results = await driver.search({ ...ports, signal: call.signal });
  } catch (error) {
    // A call stopped or no longer allowed fails inside the service's request too, which reads it as a network failure: say it as it is.
    current(); await call.beforeEffect(); call.signal.throwIfAborted(); current();
    if (isMaterialProxyConfigurationError(error)) throw error;
    const failure = driver.failure(error);
    if (!failure) throw webSearchErrors.network(`没连上 ${source.title}，稍后再试`);
    if (failure.kind === "needs_auth") {
      if (failure.status === 401 && revision !== undefined) rememberConnectorCheck(home, source.source_id, { at: new Date().toISOString(), revision, outcome: "failed",
        authorization: "required", code: SEARCH_AUTH_REFUSED });
      throw webSearchErrors.needs_auth(`${source.title} 拒绝了这把密钥（${failure.status ?? ""}），请在服务连接里换一把`);
    }
    if (failure.kind === "rate_limited") throw webSearchErrors.rate_limited(`${source.title} 说查得太快了${failure.retryAfterAt ? `，${failure.retryAfterAt} 之后再试` : "，稍后再试"}`);
    if (failure.status === 402) throw webSearchErrors.provider(`${source.title} 账户余额不足，充值后再搜`);
    if (failure.kind === "network") throw webSearchErrors.network(`没连上 ${source.title}${failure.status ? `（${failure.status}）` : ""}，稍后再试`);
    throw webSearchErrors.provider(`${source.title} 没能完成这次搜索${failure.status ? `（${failure.status}）` : ""}，稍后再试`);
  }
  return finishSearch(home, source, results, call, current);
}

/** A connected account's search: its key, its guarded fetch, and the account unchanged from the start of the search to its last use. */
async function connectedSearch(home: string, source: WebSearchSourceView, driver: WebSearchDriver, request: { query: string; count: number }, call: SearchCall): Promise<WebSearchQueryResponse> {
  const id = source.source_id, serviceId = source.service_id!;
  const revision = withConnectorConnections(home, store => store.require(id, serviceId).updated_at, "required");
  const current = () => {
    call.signal.throwIfAborted();
    const row = withConnectorConnections(home, store => store.get(id), true);
    if (!row || !row.enabled || row.disconnected_at || row.updated_at !== revision) throw webSearchErrors.changed("搜索期间这个账号变了，请重新搜索");
  };
  const control = { signal: call.signal, beforeEffect: () => call.beforeEffect(), current };
  return withConnectorRequest(home, id, call.signal, async signal => {
    const access = await resolveApiConnection(home, id, { ...control, signal }, serviceId).catch(async error => {
      await call.beforeEffect();
      signal.throwIfAborted();
      current();
      if (
        (error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "actions.cancelled"))
        || (error instanceof Error && error.name === "AbortError")
      ) {
        throw error;
      }
      throw webSearchErrors.needs_auth(`${source.title} 的密钥用不了，请在服务连接里换一把`);
    });
    if (!access) throw webSearchErrors.needs_auth(`${source.title} 的密钥用不了，请在服务连接里换一把`);
    return searchThrough(home, source, driver, { ...request, token: access.token, fetch: controlledConnectorFetch(access.fetchImpl ?? globalThis.fetch, { ...control, signal }) },
      { ...call, signal }, current, revision);
  });
}

/** The built-in source's `fetch` port: AnySearch is reached only through its one transport, so a request through this port is refused. */
const noFetch: typeof fetch = () => Promise.reject(new Error("AnySearch is reached only through anysearch-transport.ts"));

/**
 * The built-in source's driver: one AnySearch `search` call through the one AnySearch transport (`anysearch-transport.ts`, S-10), read
 * with the search layer's own AnySearch adapter. It needs no key, and it is given a `fetch` that refuses (`noFetch`): AnySearch is reached
 * only through that transport, which pins the public address it resolved. A caller with no signal gets a search it cannot stop. `beforeDispatch` is the call's own check, run before anything is
 * sent. Nothing is stored and no result page is fetched: the snippet is the one AnySearch returns.
 */
function anySearchDriver(beforeDispatch: () => Promise<void>): WebSearchDriver {
  return {
    async search({ query, count, signal = new AbortController().signal }) {
      let proxyError: ActionError | undefined;
      const transport = createAnySearchTransport({
        beforeDispatch: async () => { await beforeDispatch(); signal.throwIfAborted(); }, assertCurrent: () => signal.throwIfAborted(),
        onProxyError: error => { proxyError = error; },
      });
      const execute = (request: SearchProviderExecutionRequest) => transport.execute({ appId: "molis-work", signal,
        binding: { providerId: "anysearch", providerVersion: ANYSEARCH_PROVIDER.descriptor.version, bindingRevision: 1, transportProfileFingerprint: ANYSEARCH_TRANSPORT_PROFILE_ID,
          transportProfileId: ANYSEARCH_TRANSPORT_PROFILE_ID },
        request: { providerId: request.providerId, operation: request.operation, body: request.body } });
      try {
        const { candidates } = await ANYSEARCH_PROVIDER.search!({ lane: { id: "web", query }, limit: count, signal }, { execute });
        return candidates.filter(item => /^https?:\/\//iu.test(item.url)).slice(0, count)
          .map(item => ({ title: item.title, url: item.url, snippet: snippetOf(item.snippet, query) }));
      } catch (error) {
        throw proxyError ?? error;
      } finally {
        await transport.shutdown?.().catch(() => undefined);
      }
    },
    // The adapter turns whatever the transport throws into its own error; a refusal of the call is found again by the caller's own check.
    // Not reaching AnySearch (no connection, a timeout, an error status) is said as such, with the status when there was one.
    failure: error => {
      if (!(error instanceof SearchError)) return null;
      const status = error.safeContext?.status;
      if (error.code === "rate_limited") return { kind: "rate_limited" };
      if (error.code === "provider_unavailable" || error.code === "deadline_exceeded") return { kind: "network", ...(status ? { status } : {}) };
      return { kind: "provider", ...(status ? { status } : {}) };
    },
  };
}

/** The paragraph of the result text that says most about the query, without images, link targets or headings marks; at most 300 characters. */
function snippetOf(markdown: string, query: string): string {
  const text = markdown.replace(/!\[[^\]]*\]\([^)]*\)/gu, "").replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/^[ \t]*#{1,6}[ \t]*/gmu, "");
  const terms = new Set(query.toLowerCase().match(/[a-z][a-z0-9+-]{2,}/gu) ?? []);
  for (const phrase of query.match(/[\p{Script=Han}]+/gu) ?? []) for (let index = 0; index + 1 < phrase.length; index++) terms.add(phrase.slice(index, index + 2));
  const paragraphs = text.split(/\n\s*\n/gu).map((body, index) => ({ body: body.replace(/\s+/gu, " ").trim(), index })).filter(item => item.body.length >= 40);
  const best = paragraphs.map(item => ({ ...item, score: [...terms].filter(term => item.body.toLowerCase().includes(term)).length }))
    .sort((a, b) => b.score - a.score || a.index - b.index)[0]?.body ?? text.replace(/\s+/gu, " ").trim();
  return cutWithEllipsis(best, 300);
}
