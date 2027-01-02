import type { IntegrationProviderItem } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OAuthIdentityDeclaration, PluginConnectionLink, PluginConnectionWord, PluginMessageDeclaration, PluginServiceProjectHints, SourceReadPost } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorDirectoryGroupId } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isRecord, parseRetryAfter } from "@molis-ai/molis-work-plugin-sdk";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";
import { activeUiLocale, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogFallback } from "./fallback-text.js";
import { hostRefusal, serviceRefusal } from "./refusals.js";

export type CatalogFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface CatalogAuthContext {
  raw: string;
  accessToken: string;
  extra: Record<string, string>;
  locale?: string | null;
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
}

/**
 * How a service's source goes on from what it has read. A source is pulled again and again, and the person may be away for days between two
 * pulls, so a feed says how the rest is reached. The provider (`provider.ts`) keeps the position and reads one page at a time.
 */
type CatalogFeed =
  /** The newest entries first, by `occurredAt`: the pages are read until one holds an entry older than the newest of the last pull. */
  | {
    /** `page` is what `next` answered, empty for the first page. `since` is the newest time already read, for a service that filters by it. */
    request(ctx: CatalogAuthContext, at: { readonly page: string; readonly since?: string }): CatalogHttpRequest;
    read(json: unknown, ctx: CatalogAuthContext): IntegrationProviderItem[];
    /** The service's own mark for the page after `page`, empty after the last one. */
    next(json: unknown, headers: Headers, page: string): string;
    /** Where the first pull starts, for a service whose list has no stated order. Without it the first pull brings the newest page. */
    start?(now: Date): string;
    /**
     * The page to ask for instead of `page`, whose answer was more than the Host reads at once, for a service whose pages have one fixed size.
     * Empty when it cannot be made smaller.
     */
    smaller?(page: string, at: { readonly since?: string; readonly now: Date }): string;
  }
  /** What changed since a position the service keeps. A first pull takes the present position and brings nothing. */
  | { readonly changes: {
    request(ctx: CatalogAuthContext, position: string): CatalogHttpRequest;
    read(json: unknown, ctx: CatalogAuthContext): IntegrationProviderItem[];
    next(json: unknown): { readonly position: string; readonly more: boolean };
    /** One page of what is there now, for a preview: the changes alone would call a full account empty. */
    listing(ctx: CatalogAuthContext): CatalogHttpRequest;
    listed(json: unknown, ctx: CatalogAuthContext): IntegrationProviderItem[];
  } }
  /** A list in no order that says what is new, read whole each time, one page after another. */
  | { readonly list: {
    request(ctx: CatalogAuthContext, page: string): CatalogHttpRequest;
    read(json: unknown, ctx: CatalogAuthContext): IntegrationProviderItem[];
    /** The service's own mark for the page after `page`, empty after the last one. */
    next(json: unknown, page: string): string;
  } }
  /** A list whose pages only go together: the questions depend on the moment or on an answer before them. */
  | { collect(ctx: CatalogAuthContext, http: CatalogHttp): Promise<IntegrationProviderItem[]> };

export interface CatalogConnectorSpec {
  readonly id: string;
  readonly title: string;
  /** Localized display title when the service name differs by language (e.g. Feishu, WeCom). */
  display_title?(locale?: string | null): string;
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
  /** The reads this service takes by POST, the identity request included: `readPost` in `catalog-entry.ts` writes each. */
  readonly read_posts?: readonly SourceReadPost[];
  /** What in a project says the person works with it, for the project's automation suggestions. */
  readonly project_hints?: PluginServiceProjectHints;
  /** A web search service: it has no Feed, and answers the platform's web search when it is the default source. */
  readonly web_search?: CatalogWebSearch;
  identity: CatalogEndpoint<string>;
  /**
   * The stable id of the account, read from the identity answer and the connection's context the way an OAuth declaration writes it. It is the
   * service's one statement of it: its OAuth method takes it from here.
   */
  readonly account_id?: OAuthIdentityDeclaration["account_id"];
  /** The part of the identity answer `account_id` is read from, for a service that answers a list. */
  account_entry?(json: unknown, ctx: CatalogAuthContext): unknown;
  /** Reads what the feed's address needs beyond the identity answer, into the context. */
  prepare?(ctx: CatalogAuthContext, http: CatalogHttp): Promise<void>;
  /** Its identity request takes only a pasted token, so a source shows the account's saved name instead of asking. */
  readonly identity_needs_token?: true;
  feed: CatalogFeed;
  /** What of it can be waited for: the feed gives these items their `message`. */
  readonly messages?: readonly PluginMessageDeclaration[];
  /** What else of the service can be waited for. */
  readonly things?: CatalogThings;
}

/** What of a service can be waited for that its feed does not tell (S-97): a source of its own (`<service>-things`), which nobody is offered in Feed. */
export interface CatalogThings {
  readonly messages: readonly PluginMessageDeclaration[];
  readonly read_posts?: readonly SourceReadPost[];
  /** What became of them since `cursor`, which is none as somebody begins to wait: only what happened from `since` on is news to them. `settings`: which kind, and which one of it. */
  read(ctx: CatalogAuthContext, http: CatalogHttp, asked: { readonly cursor: unknown; readonly since: string; readonly settings: Readonly<Record<string, unknown>>; readonly now: Date }):
    Promise<{ readonly items: IntegrationProviderItem[]; readonly cursor: unknown; readonly more?: boolean }>;
}

/** What a service's worker reads of its entry: the catalog's own entry for it, before the setup links its Manifest declares are added. */
export type CatalogServiceSpec = Omit<CatalogConnectorSpec, "setup_links">;

/** One result of a web search, as every search service's answer is read. */
export interface CatalogWebResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly site?: string;
  readonly published?: string;
}

interface CatalogWebSearch {
  readonly max_query_characters?: number;
  /** The most results the service's own API returns for one request, as its documentation says; a larger request is asked at this. */
  readonly max_results?: number;
  readonly read_method: "GET" | "POST";
  request(query: { readonly q: string; readonly count: number }): CatalogHttpRequest;
  read(json: unknown): CatalogWebResult[];
}

export const USER_AGENT = "molis-work-feed-connector";

const TOO_LARGE = "catalog.error.too-large";

// These failures stay inside the reader. Its health and sync ports take the localized next step as a string.
const steps = {
  needs_auth: "catalog.error.reconnect",
  provider: "catalog.error.retry",
  network: "catalog.error.network",
  rate_limited: "catalog.error.rate-limited",
  configuration: "catalog.error.configuration",
  stale_history: "catalog.error.stale-position",
} as const;

export class CatalogLiveError extends Error {
  constructor(
    readonly kind: keyof typeof steps,
    readonly status?: number,
    message: string = kind,
    readonly retryAfterAt?: string,
    readonly text_key: string = retryAfterAt ? "catalog.error.retry-at" : steps[kind],
    /** What the service itself called it. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "CatalogLiveError";
  }

  get action(): string { return this.actionIn(activeUiLocale()); }

  /** The answer was more than the Host reads at once. */
  get tooLarge(): boolean { return this.text_key === TOO_LARGE; }

  actionIn(locale?: string | null): string {
    return catalogFallback(this.text_key, this.retryAfterAt ? { at: dateArg(this.retryAfterAt, "datetime-with-seconds") } : undefined, locale);
  }
}

export function tokenContext(raw: string, extra: Record<string, string> = {}): CatalogAuthContext {
  return { raw, accessToken: raw.trim(), extra };
}

export function bearer(ctx: CatalogAuthContext, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${ctx.accessToken}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
    ...extra,
  };
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  if (!record) return [];
  for (const key of ["value", "items", "results", "entries", "data", "channels", "guilds", "files", "events", "issues", "projects", "zones"]) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  const nested = asRecord(record.data);
  if (nested) {
    for (const key of ["value", "items", "results", "nodes", "viewer", "me"]) {
      if (Array.isArray(nested[key])) return nested[key] as unknown[];
    }
  }
  return [];
}

export function text(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

export function nestedText(record: Record<string, unknown> | null, path: string[]): string {
  let current: unknown = record;
  for (const key of path) {
    if (Array.isArray(current)) {
      current = current[Number(key)];
      continue;
    }
    const next = asRecord(current);
    if (!next) return "";
    current = next[key];
  }
  return text(current);
}

/** JSON whose whole numbers past 2^53 (Box's stream position, an id) keep their digits, as text. */
function exactJson(body: string): unknown {
  return JSON.parse(body, function (_key, value, context?: { source?: string }) {
    return typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value) && /^-?\d+$/u.test(context?.source ?? "") ? context!.source : value;
  } as (key: string, value: unknown) => unknown);
}

/** `signal` is the caller's own: a request it ends stops at once (no undocumented wall-clock kill). */
export function createCatalogHttp(fetchImpl: CatalogFetch, now: () => Date, signal?: AbortSignal): CatalogHttp {
  return {
    async json(request: CatalogHttpRequest) {
      let response: Response;
      try {
        response = await fetchImpl(request.url, {
          method: request.method ?? "GET",
          headers: request.headers,
          redirect: "error",
          ...(signal ? { signal } : {}),
          body: request.body === undefined
            ? undefined
            : typeof request.body === "string"
              ? request.body
              : JSON.stringify(request.body),
        });
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) throw error;
        const refused = hostRefusal(error);
        if (refused === "too_large") throw new CatalogLiveError("provider", undefined, "Catalog answer exceeds the size limit", undefined, TOO_LARGE);
        if (refused === "reconnect") throw new CatalogLiveError("needs_auth", undefined, "Account is unavailable to this request");
        if (refused) throw new CatalogLiveError("configuration", undefined, "Request refused before it was sent", undefined, "catalog.error.host-refused");
        throw new CatalogLiveError("network", undefined, "Catalog request failed");
      }
      const refusal = await serviceRefusal(response);
      if (refusal === "rate_limited") {
        const at = now().getTime(), asked = parseRetryAfter(response.headers.get("retry-after"), at);
        const retryAfterAt = new Date(asked !== undefined && asked > at ? asked : at + 60_000).toISOString();
        throw new CatalogLiveError("rate_limited", response.status, "Catalog request rate limited", retryAfterAt);
      }
      if (refusal === "service_disabled") {
        throw new CatalogLiveError("configuration", response.status, "Catalog API is not enabled", undefined, "catalog.error.api-disabled");
      }
      if (refusal) throw new CatalogLiveError("needs_auth", response.status, "Catalog credentials refused");
      if (!response.ok) {
        const said = asRecord(await response.json().catch(() => undefined));
        throwIfProviderPayloadFailed(said, response.status);
        throw new CatalogLiveError("provider", response.status, "Catalog request returned a failure status", undefined, undefined, text(said?.error, said?.code) || undefined);
      }
      let json: unknown;
      try { json = exactJson(await response.text()); }
      catch { throw new CatalogLiveError("provider", response.status, "Invalid catalog response JSON"); }
      if (!json || typeof json !== "object") throw new CatalogLiveError("provider", response.status, "Expected a catalog response object");
      throwIfProviderPayloadFailed(json, response.status);
      return { status: response.status, json, headers: response.headers };
    },
  };
}

function throwIfProviderPayloadFailed(json: unknown, status: number): void {
  const record = asRecord(json);
  if (!record) return;
  const refused = (auth: boolean) => new CatalogLiveError(auth ? "needs_auth" : "provider", status,
    auth ? "Catalog credentials refused" : "Provider reported a failure", undefined, undefined, text(record.error, record.code) || undefined);
  if (record.ok === false) {
    if (record.error === "ratelimited") throw new CatalogLiveError("rate_limited", status, "Provider reported a rate limit");
    throw refused(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "missing_scope", "not_allowed_token_type"].includes(text(record.error)));
  }
  if (typeof record.errcode === "number" && record.errcode !== 0) {
    throw refused([40014, 40001, 42001, 41001].includes(record.errcode));
  }
  if (typeof record.code === "number" && record.code !== 0 && ("msg" in record || "tenant_access_token" in record)) {
    // Feishu and Lark: asked too often, and a sign-in that is over.
    if (record.code === 99991400) throw new CatalogLiveError("rate_limited", status, "Provider reported a rate limit");
    throw refused([99991661, 99991663, 99991668, 99991677].includes(record.code));
  }
  if (record.success === false || (Array.isArray(record.errors) && record.errors.length > 0 && record.data == null)) throw refused(false);
}
