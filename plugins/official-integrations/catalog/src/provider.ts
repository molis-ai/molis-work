import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { controlledConnectorFetch, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import {
  integrationLiveFailure,
  type AccountIdentity,
  type IntegrationProviderItem,
  type IntegrationProviderPort,
  type IntegrationProviderSyncResult,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OAuthValueSource } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { activeUiLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogFallback } from "./fallback-text.js";
import {
  CatalogLiveError, createCatalogHttp, nestedText, text, asRecord, tokenContext,
  type CatalogAuthContext, type CatalogFetch, type CatalogHttp, type CatalogServiceSpec,
} from "./http.js";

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

/** What one source of an account id holds: a place in the identity answer, or a value the sign-in kept. */
function sourceValue(source: OAuthValueSource, answer: unknown, ctx: CatalogAuthContext): string {
  if (source.startsWith("identity:/")) return nestedText({ answer }, ["answer", ...source.slice("identity:/".length).split("/")]);
  if (source.startsWith("context:")) return text(ctx.extra[source.slice("context:".length)]);
  return source.slice("literal:".length);
}

/**
 * The account's stable id as the service declares it. A pasted token has no sign-in to have kept anything, so of the parts after the first only
 * those the service itself answers count. Without one of them there is no id.
 */
function accountId(spec: CatalogServiceSpec, json: unknown, ctx: CatalogAuthContext): string | undefined {
  if (!spec.account_id) return undefined;
  const signedIn = ctx.extra.auth_method === "oauth";
  const answer = spec.account_entry ? spec.account_entry(json, ctx) : json;
  const parts: string[] = [];
  for (const [index, sources] of spec.account_id.entries()) {
    const value = sources.map(source => sourceValue(source, answer, ctx)).find(Boolean) ?? "";
    if (index > 0 && !signedIn && !sources.some(source => source.startsWith("identity:"))) continue;
    if (!value && (index > 0 || spec.account_id.length === 1)) return undefined;
    parts.push(value);
  }
  return parts.join(":");
}

async function readIdentity(
  spec: CatalogServiceSpec,
  ctx: CatalogAuthContext,
  http: CatalogHttp,
): Promise<{ login: string; account_id?: string }> {
  const { status, json } = await http.json(await spec.identity.request(ctx));
  const login = spec.identity.read(json, ctx).trim();
  if (!login) throw new CatalogLiveError("provider", status, "Account response has no identity");
  const account_id = accountId(spec, json, ctx);
  return { login, ...(account_id ? { account_id } : {}) };
}

/** The account a service's credentials belong to, read the way its catalog entry says. */
export async function catalogServiceIdentity(spec: CatalogServiceSpec, extras: Record<string, string> | undefined, fetchImpl: CatalogFetch): Promise<AccountIdentity> {
  try {
    return { ok: true, ...await readIdentity(spec, tokenContext("host-account", { ...extras }), createCatalogHttp(fetchImpl, () => new Date())) };
  } catch (error) {
    const { failure, message, httpStatus, retryAfterAt } = classify(error);
    return { ok: false, failure, message, ...(httpStatus != null ? { http_status: httpStatus } : {}), ...(retryAfterAt ? { retryAfterAt } : {}) };
  }
}

/** How far a source has read. */
interface FeedProgress {
  /** The newest time a finished pull has read, by the service's own clock. */
  since?: string;
  /** Between the pages of one pull: the service's mark for the next page, and the newest time met so far. */
  page?: string;
  newest?: string;
  /** Only a feed of changes: the service's own position. */
  position?: string;
  more?: true;
}

/** A page a service refuses sooner than this after it named it was not forgotten, and beginning again would only be refused the same way. */
const PAGE_KEPT_MS = 60 * 60 * 1_000;

/**
 * One page of a source, and where the next one goes on. A pull that finds more than a page of new entries reads on batch by batch, each stored
 * with its position, so a long absence loses nothing and an interruption keeps what was read.
 */
async function readBatch(spec: CatalogServiceSpec, ctx: CatalogAuthContext, http: CatalogHttp, progress: FeedProgress, synced_at: string | undefined, now: Date):
  Promise<{ items: IntegrationProviderItem[]; progress: FeedProgress }> {
  const { feed } = spec;
  await spec.prepare?.(ctx, http);
  // A mark kept over a long break may be unknown to the service by now. What was read is stored, and the rest is found again from the first page.
  const paged = async (page: string, read: (page: string) => ReturnType<CatalogHttp["json"]>) => {
    try { return { page, ...await read(page) }; }
    catch (error) {
      if (!page || !(error instanceof CatalogLiveError) || error.kind !== "provider" || ![200, 400, 404, 410].includes(error.status ?? 0)
        || now.getTime() - Date.parse(synced_at ?? "") < PAGE_KEPT_MS) throw error;
      return { page: "", ...await read("") };
    }
  };
  if ("collect" in feed) return { items: await feed.collect(ctx, http), progress: {} };
  if ("list" in feed) {
    const { page, json } = await paged(progress.page ?? "", page => http.json(feed.list.request(ctx, page)));
    const next = feed.list.next(json, page);
    if (next && next === page) throw new CatalogLiveError("provider", undefined, "Catalog pagination returned a repeated page");
    return { items: feed.list.read(json, ctx), progress: next ? { page: next, more: true } : {} };
  }
  if ("changes" in feed) {
    const position = progress.position ?? "";
    let json: unknown;
    try { ({ json } = await http.json(feed.changes.request(ctx, position))); }
    catch (error) {
      if (position && error instanceof CatalogLiveError && (error.status === 409 || error.status === 410)) {
        throw new CatalogLiveError("stale_history", error.status, "Catalog position is no longer kept");
      }
      throw error;
    }
    const next = feed.changes.next(json);
    if (!next.position || next.more && next.position === position) throw new CatalogLiveError("provider", undefined, "Catalog answered no usable position");
    return { items: feed.changes.read(json, ctx), progress: { position: next.position, ...(next.more ? { more: true } : {}) } };
  }

  const since = progress.since ?? feed.start?.(now);
  const at = since ? { since } : {};
  let page = progress.page ?? "", answer: Awaited<ReturnType<CatalogHttp["json"]>> | undefined;
  while (!answer) {
    try { ({ page, ...answer } = await paged(page, page => http.json(feed.request(ctx, { page, ...at })))); }
    catch (error) {
      const smaller = error instanceof CatalogLiveError && error.tooLarge && feed.smaller?.(page, { ...at, now });
      if (!smaller) throw error;
      page = smaller;
    }
  }
  const { json, headers } = answer;
  // The service's clock, not this computer's. An entry dated ahead of it must not hide what comes in until then.
  const clock = Date.parse(headers.get("date") ?? "") || now.getTime();
  // Each pull lists the newest page again.
  const items = feed.read(json, ctx).map(entry => entry.message ? { ...entry, message: { ...entry.message, listed: true as const } } : entry);
  const times = items.map(entry => Date.parse(entry.occurredAt ?? "")).filter(Number.isFinite);
  const met = progress.newest ? [Date.parse(progress.newest), ...times] : times;
  const latest = met.length ? new Date(Math.min(Math.max(...met), clock)).toISOString() : undefined;
  const next = feed.next(json, headers, page);
  if (next && next === page) throw new CatalogLiveError("provider", undefined, "Catalog pagination returned a repeated page");
  // A page may be empty with more behind it. Entries without a time cannot say where the last pull ended, so the pages stop there.
  if (next && (items.length === 0 || since && times.length > 0 && !times.some(time => time < Date.parse(since)))) {
    return { items, progress: { ...(since ? { since } : {}), page: next, ...(latest ? { newest: latest } : {}), more: true } };
  }
  return { items, progress: { since: latest ?? since ?? new Date(clock).toISOString() } };
}

/** What the account holds, for a preview. It keeps no position. */
async function readListing(spec: CatalogServiceSpec, ctx: CatalogAuthContext, http: CatalogHttp, now: Date): Promise<IntegrationProviderItem[]> {
  const { feed } = spec;
  if (!("changes" in feed)) return (await readBatch(spec, ctx, http, {}, undefined, now)).items;
  await spec.prepare?.(ctx, http);
  return feed.changes.listed((await http.json(feed.changes.listing(ctx))).json, ctx);
}

interface CatalogProviderOptions {
  resolveToken(control: ConnectorCallControl): string | null;
  /** The sign-in context and tenant site of the call's account. */
  resolveAuthExtras(control: ConnectorCallControl): Promise<Record<string, string> | undefined>;
  /** Every request goes through the call's own `control.account`: the Host holds, sends and refreshes the credential. */
  fetchForCall(control: ConnectorCallControl): CatalogFetch;
}

const now = () => new Date();
/** Asks the service with the call's own account, as long as the call may. */
const liveContext = (opts: CatalogProviderOptions) => async <T>(control: ConnectorCallControl, run: (ctx: CatalogAuthContext, http: CatalogHttp) => Promise<T>): Promise<T> => {
  control.current();
  const token = opts.resolveToken(control);
  await control.beforeEffect(); control.current();
  if (!token) throw new CatalogLiveError("needs_auth", undefined, "Catalog credentials missing", undefined, "catalog.error.connect");
  const http = createCatalogHttp(controlledConnectorFetch(opts.fetchForCall(control), control), now);
  try { return await run({ ...tokenContext(token, { ...await opts.resolveAuthExtras(control) }), locale: activeUiLocale() }, http); }
  finally { await control.beforeEffect(); control.current(); }
};

/** What of a service is only waited for (`CatalogThings`). */
export function createCatalogThings(spec: CatalogServiceSpec & Required<Pick<CatalogServiceSpec, "things">>, opts: CatalogProviderOptions, settings: Readonly<Record<string, unknown>>): IntegrationProviderPort {
  const withLiveContext = liveContext(opts);
  return {
    type: spec.id,
    async health() { return { ok: true, status: "connected", message: "" }; },
    async sync({ cursor, since }, control) {
      const at = now();
      try {
        const { items, cursor: after, more } = await withLiveContext(control, (ctx, http) => spec.things.read(ctx, http, { cursor, since: since ?? at.toISOString(), settings, now: at }));
        return { ok: true, mode: "live", items, cursor: after, ...(more ? { more } : {}) };
      } catch (error) {
        await control.beforeEffect(); control.current();
        return classify(error);
      }
    },
  };
}

/** A service's Feed and health, read the way its catalog entry says. */
export function createCatalogServiceProvider(spec: CatalogServiceSpec, opts: CatalogProviderOptions): IntegrationProviderPort {
  const withLiveContext = liveContext(opts);

  /** The name the source shows for its account. Some entries read what the feed's address needs (an organization, a user id) from the same answer. */
  const accountOf = async (control: ConnectorCallControl, ctx: CatalogAuthContext, http: CatalogHttp): Promise<{ login?: string; account_id?: string }> => spec.identity_needs_token
    ? { login: (await control.account?.describe())?.display_name } : await readIdentity(spec, ctx, http);

  return {
    type: spec.id,
    async health(control) {
      control.current();
      try {
        const login = await withLiveContext(control, async (ctx, http) => {
          const { login: name } = await accountOf(control, ctx, http);
          // The saved name proves nothing: a page of the feed does.
          if (spec.identity_needs_token) await readBatch(spec, ctx, http, {}, undefined, now());
          return name;
        });
        return { ok: true, status: "connected", message: login ? `${spec.title} live as ${login}` : spec.title };
      } catch (error) {
        await control.beforeEffect(); control.current();
        const failure = classify(error);
        return {
          ok: false,
          status: failure.failure === "needs_auth" ? "needs_auth" : "error",
          message: failure.message,
          action: failure.action,
        };
      }
    },
    async sync({ cursor, mode, since }, control) {
      control.current();
      if (spec.source_available === false) {
        const locale = activeUiLocale();
        return integrationLiveFailure("configuration", "Catalog service has no REST feed", {
          action: catalogFallback("catalog.error.no-feed", { service: spec.display_title?.(locale) ?? spec.title }, locale),
        });
      }
      const previous = catalogCursor(cursor, spec.id);
      const syncAt = now();
      if (previous && mode !== "rebuild_cursor" && !previous.more && Date.parse(previous.next_poll_at) > syncAt.getTime()) {
        return { ok: true, mode: "live", items: [], cursor: previous };
      }
      try {
        if (mode === "preview") {
          const items = await withLiveContext(control, async (ctx, http) => {
            await accountOf(control, ctx, http);
            return readListing(spec, ctx, http, syncAt);
          });
          return { ok: true, mode: "live", items, cursor: {} };
        }
        const { login, account_id, batch } = await withLiveContext(control, async (ctx, http) => {
          const account = await accountOf(control, ctx, http);
          // Another account's position says nothing of this one: its entries would be skipped, and its marks refused.
          const same = previous && (previous.account_id && account.account_id ? previous.account_id === account.account_id : previous.account_login === account.login);
          // Rebuilding drops a mark or position the service no longer takes. What was read stays read.
          const progress: FeedProgress = !previous || !same ? since ? { since } : {} : mode === "rebuild_cursor" ? { ...(previous.since ? { since: previous.since } : {}) } : previous;
          return { ...account, batch: await readBatch(spec, ctx, http, progress, previous?.synced_at, syncAt) };
        });
        return {
          ok: true,
          mode: "live",
          items: batch.items,
          cursor: {
            v: 1,
            provider: spec.id,
            mode: "live",
            account_login: login,
            ...(account_id ? { account_id } : {}),
            poll_interval_seconds: 60,
            next_poll_at: new Date(syncAt.getTime() + 60_000).toISOString(),
            synced_at: syncAt.toISOString(),
            ...batch.progress,
          } satisfies CatalogCursor,
          ...(batch.progress.more ? { more: true } : {}),
        };
      } catch (error) {
        await control.beforeEffect(); control.current();
        return classify(error);
      }
    },
  };
}

interface CatalogCursor extends FeedProgress {
  v: 1;
  provider: string;
  mode: "live";
  account_login?: string;
  account_id?: string;
  poll_interval_seconds: number;
  next_poll_at: string;
  synced_at: string;
}

function catalogCursor(value: unknown, provider: string): CatalogCursor | null {
  const cursor = asRecord(value) as Partial<CatalogCursor> | null;
  if (
    cursor?.v !== 1
    || cursor.provider !== provider
    || cursor.mode !== "live"
    || typeof cursor.next_poll_at !== "string"
    || !Number.isFinite(Date.parse(cursor.next_poll_at))
  ) return null;
  const mark = (name: "since" | "page" | "newest" | "position") => typeof cursor[name] === "string" && cursor[name] ? { [name]: cursor[name] } : {};
  return {
    v: 1,
    provider,
    mode: "live",
    ...(typeof cursor.account_login === "string" ? { account_login: cursor.account_login } : {}),
    ...(typeof cursor.account_id === "string" ? { account_id: cursor.account_id } : {}),
    poll_interval_seconds: 60,
    next_poll_at: cursor.next_poll_at,
    synced_at: typeof cursor.synced_at === "string" ? cursor.synced_at : cursor.next_poll_at,
    ...mark("since"), ...mark("page"), ...mark("newest"), ...mark("position"),
    ...(cursor.more === true ? { more: true } : {}),
  };
}

export function catalogAccountPresentation(cursor: unknown, currentAccountLabel: string | null, locale: string | null = activeUiLocale(), providerTitle?: string) {
  if (!isRecord(cursor)) return null;
  const record = cursor as Record<string, unknown>;
  if (record.mode !== "live" || typeof record.provider !== "string") return null;
  const accountLabel = typeof record.account_login === "string" && record.account_login.trim()
    ? record.account_login.trim()
    : currentAccountLabel;
  return {
    account_label: accountLabel,
    scope: catalogFallback("catalog.account.readonly-scope", { provider: providerTitle ?? record.provider }, locale),
  };
}
