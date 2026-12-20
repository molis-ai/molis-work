import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { controlledConnectorFetch } from "@molis-ai/molis-work-plugin-sdk";
import {
  integrationLiveFailure,
  type IntegrationProviderItem,
  type IntegrationProviderPort,
  type IntegrationProviderSyncResult,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { activeUiLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogFallback } from "./fallback-text.js";
import { getCatalogSpec } from "./catalog.js";
import { CatalogLiveError, createCatalogHttp, tokenContext, asRecord, asList, text, nestedText } from "./http.js";
import type { CatalogAuthContext, CatalogFetch, CatalogHttp, CatalogServiceSpec } from "./types.js";

export type CatalogWhoamiResult =
  | { ok: true; login: string; account_id?: string }
  | {
      ok: false;
      failure: "needs_auth" | "network" | "provider" | "rate_limited" | "configuration";
      message: string;
      http_status?: number;
      /** When the service asked to be retried (HTTP 429 `Retry-After`, or a minute when it did not say). */
      retryAfterAt?: string;
    };

function classify(error: unknown, locale: string | null = activeUiLocale()): Extract<IntegrationProviderSyncResult, { ok: false }> {
  if (error instanceof CatalogLiveError) {
    return integrationLiveFailure(error.kind, error.message, {
      action: error.actionIn(locale),
      httpStatus: error.status,
      retryAfterAt: error.retryAfterAt,
    });
  }
  return integrationLiveFailure("network", "Catalog network failure", { action: catalogFallback("catalog.error.network", undefined, locale) });
}

function context(token: string, extra?: Record<string, string>, locale?: string): CatalogAuthContext {
  return { ...tokenContext(token, extra), ...(locale ? { locale } : {}) };
}

async function readIdentity(
  spec: CatalogServiceSpec,
  ctx: CatalogAuthContext,
  http: CatalogHttp,
): Promise<string> {
  const request = await spec.identity.request(ctx);
  const result = await http.json(request);
  const label = spec.identity.read(result.json, ctx).trim();
  if (!label) throw new CatalogLiveError("provider", result.status, "Account response has no identity");
  const record = asRecord(result.json);
  const id = text(spec.id === "monday" ? nestedText(record, ["data", "me", "id"]) : undefined, record?.id, record?.sub, record?.user_id, record?.portalId, record?.account_id, record?.accountId, record?.uuid, record?.gotrue_id,
    nestedText(record, ["team_user", "user_id"]),
    nestedText(record, ["data", "open_id"]), nestedText(record, ["data", "id"]),
    nestedText(record, ["data", "gid"]), nestedText(record, ["user", "id"]),
    nestedText(record, ["user", "permissionId"]), nestedText(record, ["data", "viewer", "id"]),
    nestedText(record, ["data", "me", "id"]), spec.id === "sentry" ? undefined : asRecord(asList(result.json)[0])?.id);
  if (id) ctx.extra.account_id = `${text(record?.team_id, nestedText(record, ["data", "me", "account", "id"]), record?.organization_id, nestedText(record, ["app", "id_code"]), nestedText(record, ["team_user", "team_id"]), ctx.extra.workspace_id, ctx.extra.cloud_id, ctx.extra.team_id)}:${id}`;
  return label;
}

const MAX_SEEN_IDS = 100;

async function readFeed(
  spec: CatalogServiceSpec,
  ctx: CatalogAuthContext,
  http: CatalogHttp,
  stopAtIds?: ReadonlySet<string>,
): Promise<IntegrationProviderItem[]> {
  if ("collect" in spec.feed) return spec.feed.collect(ctx, http);
  const request = await spec.feed.request(ctx);
  const items = new Map<string, IntegrationProviderItem>();
  const seen = new Set<string>();
  let url = request.url;
  while (true) {
    if (seen.has(url)) throw new CatalogLiveError("provider", undefined, "Catalog pagination returned a repeated URL");
    seen.add(url);
    const result = await http.json({ ...request, url });
    const page = spec.feed.read(result.json, ctx);
    if (!spec.feed.nextPage) return page;
    let reachedSeen = false;
    for (const item of page) {
      if (stopAtIds?.has(item.externalId)) {
        reachedSeen = true;
        continue;
      }
      if (!items.has(item.externalId)) items.set(item.externalId, item);
    }
    if (reachedSeen) return [...items.values()];
    const more = spec.feed.nextPage(result.json, result.headers);
    if (!more) return [...items.values()];
    const next = new URL(request.url);
    for (const [key, value] of Object.entries(more)) next.searchParams.set(key, value);
    url = next.href;
  }
}

interface CatalogWhoamiInput {
  token: string;
  authExtras?: Record<string, string>;
  fetchImpl?: CatalogFetch;
  now?: () => Date;
}

export async function catalogWhoami(input: CatalogWhoamiInput & { connectorId: string }): Promise<CatalogWhoamiResult> {
  return catalogServiceWhoami(getCatalogSpec(input.connectorId), input);
}

/** The account a service's credentials belong to, read the way its catalog entry says. */
export async function catalogServiceWhoami(spec: CatalogServiceSpec, input: CatalogWhoamiInput): Promise<CatalogWhoamiResult> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  if (!fetchImpl) return { ok: false, failure: "network", message: "Catalog fetch unavailable" };
  const http = createCatalogHttp(fetchImpl, input.now ?? (() => new Date()));
  try {
    const ctx = context(input.token, input.authExtras);
    const login = await readIdentity(spec, ctx, http);
    return { ok: true, login, ...(ctx.extra.account_id ? { account_id: ctx.extra.account_id } : {}) };
  } catch (error) {
    const failure = classify(error);
    return {
      ok: false,
      failure: failure.failure === "stale_history" ? "provider" : failure.failure,
      message: failure.message,
      ...(failure.httpStatus != null ? { http_status: failure.httpStatus } : {}),
      ...(failure.retryAfterAt ? { retryAfterAt: failure.retryAfterAt } : {}),
    };
  }
}

interface CatalogProviderOptions {
  token?: string;
  authExtras?: Record<string, string> | (() => Record<string, string> | undefined);
  /** Async call-scoped auth extras (e.g. tenant origin from `control.account.describe()` inside ExtensionHost). */
  resolveAuthExtras?: (control: ConnectorCallControl) => Promise<Record<string, string> | undefined>;
  resolveToken?: (forceRefresh: boolean, control: ConnectorCallControl) => string | null | undefined | Promise<string | null | undefined>;
  fetchImpl?: CatalogFetch;
  /** Call-scoped transport adapter (e.g. ExtensionHost `control.account.request`). */
  fetchForCall?: (control: ConnectorCallControl) => CatalogFetch;
  now?: () => Date;
  locale?: string;
}

export function createCatalogProvider(opts: CatalogProviderOptions & { connectorId: string }): IntegrationProviderPort {
  return createCatalogServiceProvider(getCatalogSpec(opts.connectorId), opts);
}

/** A service's Feed and health, read the way its catalog entry says. */
export function createCatalogServiceProvider(spec: CatalogServiceSpec, opts: CatalogProviderOptions): IntegrationProviderPort {
  const resolveToken = async (control: ConnectorCallControl, forceRefresh = false) => opts.token ?? await opts.resolveToken?.(forceRefresh, control) ?? undefined;
  const defaultFetch = opts.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  const now = opts.now ?? (() => new Date());
  const readExtras = async (control: ConnectorCallControl) => {
    if (opts.resolveAuthExtras) return opts.resolveAuthExtras(control);
    return typeof opts.authExtras === "function" ? opts.authExtras() : opts.authExtras;
  };

  async function withLiveContext<T>(control: ConnectorCallControl, run: (ctx: CatalogAuthContext, http: CatalogHttp) => Promise<T>): Promise<T> {
    control.current();
    const token = await resolveToken(control);
    await control.beforeEffect(); control.current();
    if (!token) throw new CatalogLiveError("needs_auth", undefined, "Catalog credentials missing", undefined, "catalog.error.connect");
    const fetchImpl = opts.fetchForCall?.(control) ?? defaultFetch;
    if (!fetchImpl) throw new CatalogLiveError("provider", undefined, "Catalog fetch unavailable");
    const http = createCatalogHttp(controlledConnectorFetch(fetchImpl, control), now);
    const extras = await readExtras(control);
    try {
      const result = await run(context(token, extras, opts.locale), http);
      await control.beforeEffect(); control.current();
      return result;
    } catch (error) {
      await control.beforeEffect(); control.current();
      if (opts.fetchForCall || extras?.auth_method !== "oauth" || !opts.resolveToken || !(error instanceof CatalogLiveError) || error.kind !== "needs_auth" || error.status === 403) throw error;
      const renewed = await resolveToken(control, true);
      if (!renewed) throw error;
      const result = await run(context(renewed, await readExtras(control), opts.locale), http);
      await control.beforeEffect(); control.current();
      return result;
    }
  }

  // Cloudflare verifies pasted tokens and OAuth identities separately at connection time.
  // A source can check both kinds of account by reading its zones once.
  async function sourceAccount(control: ConnectorCallControl, ctx: CatalogAuthContext, http: CatalogHttp) {
    if (spec.id === "cloudflare") return { items: await readFeed(spec, ctx, http), login: (await control.account?.describe())?.display_name };
    return { login: await readIdentity(spec, ctx, http) };
  }

  return {
    type: spec.id,
    async health(control) {
      control.current();
      try {
        const { login } = await withLiveContext(control, (ctx, http) => sourceAccount(control, ctx, http));
        return { ok: true, status: "connected", message: login ? `${spec.title} live as ${login}` : spec.title };
      } catch (error) {
        await control.beforeEffect(); control.current();
        const failure = classify(error, opts.locale);
        return {
          ok: false,
          status: failure.failure === "needs_auth" ? "needs_auth" : "error",
          message: failure.message,
          action: failure.action,
        };
      }
    },
    async sync({ cursor, mode }, control) {
      control.current();
      if (spec.source_available === false) return integrationLiveFailure("configuration", "Catalog service has no REST feed", {
        action: catalogFallback("catalog.error.no-feed", { service: spec.title }, opts.locale ?? activeUiLocale()),
      });
      const rebuild = mode === "rebuild_cursor";
      const previous = rebuild ? null : catalogCursor(cursor, spec.id);
      const syncAt = now();
      if (previous && Date.parse(previous.next_poll_at) > syncAt.getTime()) {
        return { ok: true, mode: "live", items: [], cursor: previous };
      }
      const isIncrementalFeed = !("collect" in spec.feed) && Boolean(spec.feed.nextPage);
      const stopAtIds = isIncrementalFeed && previous?.seen_ids?.length ? new Set(previous.seen_ids) : undefined;
      try {
        const { login, items } = await withLiveContext(control, async (ctx, http) => {
          const account = await sourceAccount(control, ctx, http);
          return { login: account.login, items: account.items ?? await readFeed(spec, ctx, http, stopAtIds) };
        });
        const nextSeenIds = isIncrementalFeed
          ? [...new Set([...items.map(item => item.externalId), ...(previous?.seen_ids ?? [])])].slice(0, MAX_SEEN_IDS)
          : undefined;
        return {
          ok: true,
          mode: "live",
          items,
          cursor: {
            v: 1,
            provider: spec.id,
            mode: "live",
            account_login: login,
            poll_interval_seconds: 60,
            next_poll_at: new Date(syncAt.getTime() + 60_000).toISOString(),
            synced_at: syncAt.toISOString(),
            ...(nextSeenIds?.length ? { seen_ids: nextSeenIds } : {}),
          },
        };
      } catch (error) {
        await control.beforeEffect(); control.current();
        return classify(error, opts.locale);
      }
    },
  };
}

interface CatalogCursor {
  v: 1;
  provider: string;
  mode: "live";
  account_login?: string;
  poll_interval_seconds: number;
  next_poll_at: string;
  synced_at: string;
  /** High-water mark of recently seen immutable event IDs for paginated event feeds (GitLab, Stripe). */
  seen_ids?: string[];
}

function catalogCursor(value: unknown, provider: string): CatalogCursor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const cursor = value as Partial<CatalogCursor>;
  if (
    cursor.v !== 1
    || cursor.provider !== provider
    || cursor.mode !== "live"
    || typeof cursor.next_poll_at !== "string"
    || !Number.isFinite(Date.parse(cursor.next_poll_at))
  ) return null;
  const seenIds = Array.isArray(cursor.seen_ids)
    ? cursor.seen_ids.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, MAX_SEEN_IDS)
    : undefined;
  return {
    v: 1,
    provider,
    mode: "live",
    ...(typeof cursor.account_login === "string" ? { account_login: cursor.account_login } : {}),
    poll_interval_seconds: 60,
    next_poll_at: cursor.next_poll_at,
    synced_at: typeof cursor.synced_at === "string" ? cursor.synced_at : cursor.next_poll_at,
    ...(seenIds?.length ? { seen_ids: seenIds } : {}),
  };
}

export function catalogAccountPresentation(cursor: unknown, currentAccountLabel: string | null, locale: string | null = activeUiLocale()) {
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return null;
  const record = cursor as Record<string, unknown>;
  if (record.mode !== "live" || typeof record.provider !== "string") return null;
  const accountLabel = typeof record.account_login === "string" && record.account_login.trim()
    ? record.account_login.trim()
    : currentAccountLabel;
  return {
    account_label: accountLabel,
    scope: catalogFallback("catalog.account.readonly-scope", { provider: record.provider }, locale),
  };
}
