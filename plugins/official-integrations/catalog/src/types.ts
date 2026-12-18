import type { ConnectorDirectoryGroupId } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginConnectionLink, PluginConnectionWord, PluginServiceProjectHints } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { IntegrationProviderItem } from "@molis-ai/molis-work-contracts/platform/plugin";

export type CatalogFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface CatalogAuthContext {
  raw: string;
  accessToken: string;
  extra: Record<string, string>;
  locale?: string;
}

export interface CatalogHttpRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
}

export interface CatalogHttp {
  json(request: CatalogHttpRequest): Promise<{ status: number; json: unknown; headers: Headers }>;
}

interface CatalogEndpoint<T> {
  request(ctx: CatalogAuthContext): CatalogHttpRequest | Promise<CatalogHttpRequest>;
  read(json: unknown, ctx: CatalogAuthContext): T;
  /** Return only the provider's continuation parameters. Requests stay on the declared service. */
  nextPage?(json: unknown, headers: Headers): Record<string, string> | null;
}

export interface CatalogConnectorSpec {
  readonly id: string;
  readonly title: string;
  readonly group_id: ConnectorDirectoryGroupId;
  readonly summary: PluginConnectionWord;
  readonly inbound: PluginConnectionWord;
  readonly token_label: PluginConnectionWord;
  readonly token_placeholder: PluginConnectionWord;
  readonly auth_help: PluginConnectionWord;
  readonly setup_links: readonly PluginConnectionLink[];
  readonly permission_host: string;
  readonly additional_permission_hosts?: readonly string[];
  readonly source_available?: boolean;
  /** The categories the service declares (§13.7): a skill's `connector_categories` resolve to it. */
  readonly categories?: readonly string[];
  /** What in a project says the person works with it, for the project's automation suggestions. */
  readonly project_hints?: PluginServiceProjectHints;
  /** A web search service: it has no Feed, and answers the platform's web search when it is the default source. */
  readonly web_search?: CatalogWebSearch;
  identity: CatalogEndpoint<string>;
  feed: CatalogEndpoint<IntegrationProviderItem[]> | {
    collect(ctx: CatalogAuthContext, http: CatalogHttp): Promise<IntegrationProviderItem[]>;
  };
}

/** What a service's worker reads of its entry: the catalog's own entry for it, before the setup links its Manifest declares are added. */
export type CatalogServiceSpec = Omit<CatalogConnectorSpec, "setup_links">;

export const USER_AGENT = "molis-work-feed-connector";

/** One result of a web search, as every search service's answer is read. */
export interface CatalogWebResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly site?: string;
  readonly published?: string;
}

export interface CatalogWebSearch {
  readonly max_query_characters?: number;
  /** The most results the service's own API returns for one request, as its documentation says; a larger request is asked at this. */
  readonly max_results?: number;
  readonly read_method: "GET" | "POST";
  request(query: { readonly q: string; readonly count: number }): CatalogHttpRequest;
  read(json: unknown): CatalogWebResult[];
}
