import type {
  IntegrationProviderItem,
  IntegrationProviderPort,
  IntegrationProviderSyncResult,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { controlledConnectorFetch, parseRetryAfter } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogAction } from "../../fallback-text.js";
import { hostRefusal } from "../../refusals.js";
import { githubSays, noticeText } from "./notification-words.js";

export const githubConnectionLinks = [
  { label: { key: "github.setup.create-a-personal-access-token" }, url: "https://github.com/settings/tokens/new?scopes=notifications,read:user&description=Molis%20Work" },
  { label: { key: "github.setup.register-an-oauth-app" }, url: "https://github.com/settings/applications/new" },
] as const;

export const githubConnectionGuide = [
  { kind: "oauth", support: "in_app", links: [{ label: { key: "github.guide.oauth-link" }, url: "https://github.com/settings/applications/new" }] },
  { kind: "cli", support: "external", note: { key: "common.connector.cli-external" }, links: [{ label: { key: "github.guide.cli-link" }, url: "https://cli.github.com/manual/gh_auth_login" }] },
  { kind: "token", support: "paste", note: { key: "github.guide.token-note" }, links: [githubConnectionLinks[0]] },
  { kind: "mcp", support: "external", note: { key: "common.connector.mcp-external" }, links: [{ label: { key: "github.guide.mcp-link" }, url: "https://github.com/github/github-mcp-server" }] },
] as const;

/** Non-sensitive identity returned by the authenticated GitHub /user endpoint. */
interface GithubAccountIdentity { login: string; account_id?: string }

function parseAccountIdentity(raw: unknown): GithubAccountIdentity | undefined {
  if (!raw || typeof raw !== "object" || !("login" in raw) || typeof raw.login !== "string" || !raw.login.trim()) return undefined;
  const id = "id" in raw && typeof raw.id === "number" && Number.isSafeInteger(raw.id) && raw.id > 0 ? String(raw.id) : undefined;
  return { login: raw.login.trim(), ...(id ? { account_id: id } : {}) };
}

function grantedScopes(response: Response): string[] {
  return (response.headers.get("x-oauth-scopes") ?? "").split(",").map(scope => scope.trim()).filter(Boolean).sort();
}

/** Interpret GitHub notification cursor identity and the read-only source-sync authorization shown to users. */
export function githubAccountPresentation(cursor: unknown, currentAccountLabel: string | null) {
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return null;
  const record = cursor as Record<string, unknown>;
  if (record.provider !== "github") return null;
  const accountLabel = typeof record.account_login === "string" && record.account_login.trim()
    ? `@${record.account_login.trim()}`
    : currentAccountLabel;
  const scopes = Array.isArray(record.granted_scopes)
    ? record.granted_scopes.filter((scope): scope is string => typeof scope === "string" && Boolean(scope.trim()))
    : [];
  const authorizationKind = record.authorization_kind === "classic_pat_or_oauth_repo"
    ? "classic_pat_or_oauth_repo"
    : record.authorization_kind === "classic_pat_or_oauth_notifications"
      ? "classic_pat_or_oauth_notifications"
      : "unknown";
  const scopeCopy = authorizationKind === "classic_pat_or_oauth_repo"
    ? githubSays("github.account.scope-repo")
    : authorizationKind === "classic_pat_or_oauth_notifications"
      ? githubSays("github.account.scope-notifications")
      : githubSays("github.account.scope-unknown");
  return {
    account_label: accountLabel,
    scope: scopeCopy,
    authorization: {
      provider: "github",
      kind: authorizationKind,
      granted_scopes: scopes,
      // Source sync reads only; separate write actions declare their own POST/PATCH scopes.
      molis_work_http_methods: ["GET"],
    },
  };
}

export type GithubFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

const GITHUB_API_VERSION = "2026-03-10";
const GITHUB_NOTIFICATIONS_URL = "https://api.github.com/notifications?all=false&participating=false&per_page=50";
// R8 single-batch pagination checkpoint size so large GitHub notification backlogs commit safely instead of throwing and discarding fetched items.
const GITHUB_NOTIFICATIONS_MAX_PAGES_PER_BATCH = 20;
const GITHUB_ATTENTION_REASONS = new Set([
  "approval_requested",
  "assign",
  "ci_activity",
  "mention",
  "review_requested",
  "security_alert",
  "team_mention",
]);

interface GithubNotificationCursor {
  v: 1;
  provider: "github";
  mode: "live";
  account_login?: string;
  account_id?: string;
  granted_scopes: string[];
  authorization_kind: "classic_pat_or_oauth_notifications" | "classic_pat_or_oauth_repo" | "unknown";
  last_modified?: string;
  /** Last-Modified captured on page 1 of a multi-batch walk; promoted to last_modified once the final page commits. */
  pending_last_modified?: string;
  /** Next GitHub notifications page to fetch when a previous pull checkpointed mid-walk. */
  next_page?: number;
  last_provider_updated_at?: string;
  poll_interval_seconds: number;
  next_poll_at: string;
  synced_at: string;
}

interface GithubIdentity extends GithubAccountIdentity {
  scopes: string[];
}

/** GitHub's notifications and the account that reads them. */
export function createGithubProvider(opts?: {
  token?: string;
  resolveToken?: (control: ConnectorCallControl) => Promise<string | null | undefined>;
  /** Injectable for tests — defaults to global fetch */
  fetchImpl?: GithubFetch;
  /** Call-scoped transport adapter (e.g. ExtensionHost `control.account.request`). */
  fetchForCall?: (control: ConnectorCallControl) => GithubFetch;
  /** Injectable clock for polling and retry tests. */
  now?: () => Date;
}): IntegrationProviderPort {
  const resolveToken = (control: ConnectorCallControl) =>
    opts?.token ?? opts?.resolveToken?.(control);
  const defaultFetch = opts?.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  const fetchFor = (control: ConnectorCallControl) => {
    const fn = opts?.fetchForCall?.(control) ?? defaultFetch;
    return fn ? controlledConnectorFetch(fn, control) : undefined;
  };
  const now = opts?.now ?? (() => new Date());

  return {
    type: "github",
    async health(control) {
      control.current();
      const fetchImpl = fetchFor(control);
      const token = await resolveToken(control);
      await control.beforeEffect(); control.current();
      if (!token) {
        return { ok: false, status: "disconnected", message: "GitHub credentials missing", action: catalogAction("catalog.error.connect") };
      }
      if (!fetchImpl) {
        return { ok: false, status: "error", failure: "network", message: "GitHub fetch unavailable", action: catalogAction("catalog.error.network") };
      }
      try {
        const identity = await fetchGithubIdentity(fetchImpl, token, now());
        await control.beforeEffect(); control.current();
        const scopeCopy = identity.scopes.length
          ? githubSays("github.health.scopes", { scopes: listArg(identity.scopes) })
          : githubSays("github.health.scope-pending");
        return {
          ok: true,
          status: "connected",
          message: githubSays("github.health.connected", { login: identity.login, access: scopeCopy }),
          account: { login: identity.login, ...(identity.account_id ? { account_id: identity.account_id } : {}) },
        };
      } catch (error) {
        await control.beforeEffect(); control.current();
        const failure = classifyGithubLiveError(error);
        return {
          ok: false,
          status: "error",
          message: failure.message,
          action: failure.action,
          failure: failure.failure,
          ...(failure.retryAfterAt ? { retryAfterAt: failure.retryAfterAt } : {}),
        };
      }
    },
    async sync({ cursor, mode }, control) {
      control.current();
      const fetchImpl = fetchFor(control);
      const token = await resolveToken(control);
      await control.beforeEffect(); control.current();
      if (!token) {
        return {
          ok: false, mode: "live", failure: "needs_auth",
          message: "GitHub credentials missing",
          action: catalogAction("catalog.error.connect"),
        };
      }
      if (!fetchImpl) {
        return {
          ok: false, mode: "live", failure: "provider",
          message: "GitHub fetch unavailable",
          action: catalogAction("catalog.error.network"),
        };
      }
      const previous = mode === "preview" || mode === "rebuild_cursor" ? null : githubCursor(cursor);
      const syncAt = now();
      if (previous && Date.parse(previous.next_poll_at) > syncAt.getTime()) {
        return { ok: true, mode: "live", items: [], cursor: previous };
      }
      try {
        const identity = await fetchGithubIdentity(fetchImpl, token, syncAt);
        if (
          identity.scopes.length > 0
          && !identity.scopes.includes("notifications")
          && !identity.scopes.includes("repo")
        ) {
          throw new GithubLiveError("needs_auth", 403, githubSays("github.error.notifications"));
        }
        if (previous?.account_id && !identity.account_id) {
          throw new GithubLiveError("provider", undefined, catalogAction("catalog.error.account-unknown"));
        }
        // A rename keeps the same account. A recycled login can belong to someone else.
        const same = previous && (previous.account_id || identity.account_id ? previous.account_id === identity.account_id
          : previous.account_login === identity.login);
        const synced = await liveSyncNotifications(fetchImpl, token, same ? previous : null, syncAt, mode === "preview");
        await control.beforeEffect(); control.current();
        if (mode === "preview") return { ok: true, mode: "live", items: synced.items, cursor: {} };
        const authorizationKind = identity.scopes.includes("repo")
          ? "classic_pat_or_oauth_repo"
          : identity.scopes.includes("notifications")
            ? "classic_pat_or_oauth_notifications"
            : "unknown";
        return {
          ok: true,
          mode: "live",
          items: synced.items,
          ...(synced.cursor.next_page !== undefined && { more: true }),
          cursor: {
            ...synced.cursor,
            account_login: identity.login,
            ...(identity.account_id && { account_id: identity.account_id }),
            granted_scopes: identity.scopes,
            authorization_kind: authorizationKind,
          } satisfies GithubNotificationCursor,
        };
      } catch (e) {
        await control.beforeEffect(); control.current();
        return classifyGithubLiveError(e);
      }
    },
  };
}

class GithubLiveError extends Error {
  constructor(
    readonly kind: "needs_auth" | "provider" | "network" | "rate_limited" | "configuration",
    readonly status?: number,
    readonly action?: string,
    readonly retryAfterAt?: string,
  ) {
    super(kind);
    this.name = "GithubLiveError";
  }
}

/** A request that brought no answer: the platform kept it back, or the network did. */
function unsentRequest(error: unknown): GithubLiveError {
  const refused = hostRefusal(error);
  return refused === "reconnect" ? new GithubLiveError("needs_auth", undefined, catalogAction("catalog.error.reconnect"))
    : new GithubLiveError(refused ? "configuration" : "network");
}

function classifyGithubLiveError(e: unknown): Extract<IntegrationProviderSyncResult, { ok: false }> {
  if (e instanceof GithubLiveError) {
    if (e.kind === "needs_auth") {
      return {
        ok: false, mode: "live", failure: "needs_auth",
        message: `GitHub reauth required HTTP ${e.status ?? 401}`,
        action: e.action || githubSays("github.error.notifications"),
        httpStatus: e.status,
      };
    }
    if (e.kind === "rate_limited") {
      return {
        ok: false, mode: "live", failure: "rate_limited",
        message: "GitHub polling rate limited",
        action: e.action || githubSays("github.error.auto-retry"),
        httpStatus: e.status,
        retryAfterAt: e.retryAfterAt,
      };
    }
    if (e.kind === "configuration") {
      return { ok: false, mode: "live", failure: "configuration", message: "GitHub request refused before it was sent", action: catalogAction("catalog.error.host-refused") };
    }
    if (e.kind === "provider") {
      return {
        ok: false, mode: "live", failure: "provider",
        message: e.status ? `GitHub notifications HTTP ${e.status}` : "GitHub notifications error",
        httpStatus: e.status,
        action: e.action || catalogAction("catalog.error.retry"),
      };
    }
  }
  return {
    ok: false, mode: "live", failure: "network",
    message: "GitHub notifications network error",
    action: catalogAction("catalog.error.network"),
  };
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    "User-Agent": "molis-work-feed-connector",
  };
}

function retryAfterAt(response: Response, at: Date): string {
  const resetSeconds = Number(response.headers.get("x-ratelimit-reset"));
  const candidates = [
    parseRetryAfter(response.headers.get("retry-after"), at.getTime()) ?? 0,
    Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1_000 : 0,
    at.getTime() + 60_000,
  ];
  return new Date(Math.max(...candidates)).toISOString();
}

function throwGithubResponseError(response: Response, at: Date): never {
  if (response.status === 401) throw new GithubLiveError("needs_auth", response.status);
  if (
    response.status === 429
    || (response.status === 403 && (
      response.headers.get("x-ratelimit-remaining") === "0"
      || response.headers.has("retry-after")
    ))
  ) {
    const retryAt = retryAfterAt(response, at);
    throw new GithubLiveError(
      "rate_limited",
      response.status,
      githubSays("github.error.auto-retry-at", { at: dateArg(retryAt, "datetime-with-seconds") }),
      retryAt,
    );
  }
  if (response.status === 403) {
    throw new GithubLiveError("needs_auth", response.status, githubSays("github.error.notifications"));
  }
  throw new GithubLiveError("provider", response.status);
}

export type GithubWhoamiResult =
  | ({ ok: true; scopes: string[] } & GithubAccountIdentity)
  | {
      ok: false;
      failure: "needs_auth" | "network" | "provider" | "rate_limited";
      message: string;
      http_status?: number;
      retryAfterAt?: string;
    };

/** Fulfilled outbound read: GET /user. Judgment must not call this. */
export async function githubWhoami(input: {
  token: string;
  fetchImpl?: GithubFetch;
  now?: () => Date;
}): Promise<GithubWhoamiResult> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  if (!fetchImpl) return { ok: false, failure: "network", message: "GitHub fetch unavailable" };
  try {
    const identity = await fetchGithubIdentity(fetchImpl, input.token, input.now?.() ?? new Date());
    return { ok: true, ...identity };
  } catch (error) {
    const failure = classifyGithubLiveError(error);
    return {
      ok: false,
      failure: failure.failure === "needs_auth" || failure.failure === "network"
        || failure.failure === "provider" || failure.failure === "rate_limited"
        ? failure.failure
        : "provider",
      message: failure.message,
      ...(failure.retryAfterAt ? { retryAfterAt: failure.retryAfterAt } : {}),
      ...(failure.httpStatus != null ? { http_status: failure.httpStatus } : {}),
    };
  }
}

async function fetchGithubIdentity(
  fetchImpl: GithubFetch,
  token: string,
  at: Date,
): Promise<GithubIdentity> {
  let res: Response;
  try {
    res = await fetchImpl("https://api.github.com/user", { headers: githubHeaders(token), redirect: "error" });
  } catch (error) {
    throw unsentRequest(error);
  }
  if (!res.ok) throwGithubResponseError(res, at);
  let raw: unknown;
  try { raw = await res.json(); } catch { throw new GithubLiveError("provider"); }
  const account = parseAccountIdentity(raw);
  if (!account) throw new GithubLiveError("provider", res.status);
  return { ...account, scopes: grantedScopes(res) };
}

function githubCursor(value: unknown): GithubNotificationCursor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const cursor = value as Partial<GithubNotificationCursor>;
  if (
    cursor.v !== 1
    || cursor.provider !== "github"
    || cursor.mode !== "live"
    || typeof cursor.next_poll_at !== "string"
    || !Number.isFinite(Date.parse(cursor.next_poll_at))
  ) return null;
  return {
    v: 1,
    provider: "github",
    mode: "live",
    ...(typeof cursor.account_login === "string" ? { account_login: cursor.account_login } : {}),
    ...(typeof cursor.account_id === "string" && cursor.account_id ? { account_id: cursor.account_id } : {}),
    granted_scopes: Array.isArray(cursor.granted_scopes)
      ? cursor.granted_scopes.filter((scope): scope is string => typeof scope === "string")
      : [],
    authorization_kind: cursor.authorization_kind === "classic_pat_or_oauth_notifications"
      || cursor.authorization_kind === "classic_pat_or_oauth_repo"
      ? cursor.authorization_kind
      : "unknown",
    ...(typeof cursor.last_modified === "string" ? { last_modified: cursor.last_modified } : {}),
    ...(typeof cursor.pending_last_modified === "string" ? { pending_last_modified: cursor.pending_last_modified } : {}),
    ...(Number.isSafeInteger(cursor.next_page) && Number(cursor.next_page) >= 2 ? { next_page: Number(cursor.next_page) } : {}),
    ...(typeof cursor.last_provider_updated_at === "string" ? { last_provider_updated_at: cursor.last_provider_updated_at } : {}),
    poll_interval_seconds: Number.isInteger(cursor.poll_interval_seconds) && Number(cursor.poll_interval_seconds) > 0
      ? Number(cursor.poll_interval_seconds)
      : 60,
    next_poll_at: cursor.next_poll_at,
    synced_at: typeof cursor.synced_at === "string" ? cursor.synced_at : cursor.next_poll_at,
  };
}

function pollIntervalSeconds(response: Response): number {
  const value = Number(response.headers.get("x-poll-interval"));
  return Number.isInteger(value) && value > 0 ? Math.min(value, 86_400) : 60;
}

function githubSubjectUrl(
  subjectUrl: unknown,
  subjectType: string,
  repositoryUrl: string,
): string {
  if (typeof subjectUrl !== "string") return repositoryUrl;
  try {
    const parsed = new URL(subjectUrl);
    if (parsed.origin !== "https://api.github.com") return repositoryUrl;
    const match = parsed.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/(issues|pulls|commits|discussions|releases)\/([^/]+)$/u);
    if (!match) return repositoryUrl;
    const [, owner, repo, resource, id] = match;
    const browserResource = subjectType === "PullRequest" || resource === "pulls" ? "pull" : resource === "commits" ? "commit" : resource;
    return `https://github.com/${owner}/${repo}/${browserResource}/${id}`;
  } catch {
    return repositoryUrl;
  }
}

function safeProviderTime(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return fallback;
  return new Date(value).toISOString();
}

function latestProviderTime(items: IntegrationProviderItem[], previous?: string): string | undefined {
  const values = [previous, ...items.map((item) => item.occurredAt)]
    .filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)));
  return values.sort((left, right) => Date.parse(right) - Date.parse(left))[0];
}

async function liveSyncNotifications(
  fetchImpl: GithubFetch,
  token: string,
  previous: GithubNotificationCursor | null,
  at: Date,
  preview: boolean,
): Promise<{ items: IntegrationProviderItem[]; cursor: GithubNotificationCursor }> {
  const resuming = typeof previous?.next_page === "number" && previous.next_page >= 2;
  const headers = githubHeaders(token);
  if (!resuming && previous?.last_modified) headers["If-Modified-Since"] = previous.last_modified;
  const syncedAt = at.toISOString();
  const items: IntegrationProviderItem[] = [];
  let first: Response | undefined;
  let page = resuming ? previous!.next_page! : 1;
  let fetchedPages = 0;
  let nextPage: number | undefined;
  for (;;) {
    const url = page === 1 ? GITHUB_NOTIFICATIONS_URL : GITHUB_NOTIFICATIONS_URL + "&page=" + page;
    let res: Response;
    try { res = await fetchImpl(url, { headers, redirect: "error" }); }
    catch (error) { throw unsentRequest(error); }
    first ??= res;
    if (res.status === 304) {
      if (page !== 1) throw new GithubLiveError("provider", res.status);
      break;
    }
    if (!res.ok) throwGithubResponseError(res, at);
    let raw: unknown;
    try { raw = await res.json(); } catch { throw new GithubLiveError("provider", res.status); }
    if (!Array.isArray(raw)) throw new GithubLiveError("provider", res.status);
    items.push(...notificationItems(raw, syncedAt, res.status));
    if (preview) break;
    fetchedPages += 1;
    const next = nextNotificationPage(res.headers.get("link"), page);
    if (next === null) break;
    if (fetchedPages >= GITHUB_NOTIFICATIONS_MAX_PAGES_PER_BATCH) {
      nextPage = next;
      break;
    }
    page = next;
    delete headers["If-Modified-Since"];
  }
  const pollSeconds = pollIntervalSeconds(first!);
  const walkLastModified = resuming ? previous?.pending_last_modified : (first!.headers.get("last-modified") ?? undefined);
  const lastModified = nextPage !== undefined ? previous?.last_modified
    : first!.status === 304 ? walkLastModified ?? previous?.last_modified : walkLastModified;
  const pendingLastModified = nextPage !== undefined ? walkLastModified : undefined;
  const providerTime = latestProviderTime(items, previous?.last_provider_updated_at);
  return { items, cursor: {
    v: 1, provider: "github", mode: "live", granted_scopes: previous?.granted_scopes ?? [],
    authorization_kind: previous?.authorization_kind ?? "unknown",
    poll_interval_seconds: pollSeconds,
    next_poll_at: nextPage !== undefined ? syncedAt : new Date(at.getTime() + pollSeconds * 1_000).toISOString(),
    synced_at: syncedAt,
    ...(previous?.account_login ? { account_login: previous.account_login } : {}),
    ...(lastModified ? { last_modified: lastModified } : {}),
    ...(pendingLastModified ? { pending_last_modified: pendingLastModified } : {}),
    ...(nextPage !== undefined ? { next_page: nextPage } : {}),
    ...(providerTime ? { last_provider_updated_at: providerTime } : {}),
  } };
}

/** Read only the next page number; dispatch always reconstructs the fixed official notifications endpoint. */
function nextNotificationPage(link: string | null, current: number): number | null {
  if (!link) return null;
  let next: number | null = null;
  for (const part of link.split(",")) {
    const match = /^\s*<([^>]+)>;\s*rel="([^"]+)"\s*$/u.exec(part);
    if (!match) throw new GithubLiveError("provider");
    if (!match[2]!.split(" ").includes("next")) continue;
    let url: URL;
    try { url = new URL(match[1]!); } catch { throw new GithubLiveError("provider"); }
    const keys = [...url.searchParams.keys()];
    const number = Number(url.searchParams.get("page"));
    if (next !== null || url.origin !== "https://api.github.com" || url.pathname !== "/notifications" || url.username || url.password || url.hash
      || new Set(keys).size !== keys.length || keys.some(key => !["page", "all", "participating", "per_page"].includes(key))
      || ["all", "participating"].some(key => url.searchParams.has(key) && url.searchParams.get(key) !== "false")
      || (url.searchParams.has("per_page") && url.searchParams.get("per_page") !== "50") || number !== current + 1) throw new GithubLiveError("provider");
    next = number;
  }
  return next;
}

function notificationItems(raw: unknown[], syncedAt: string, status: number): IntegrationProviderItem[] {
  return raw.map((value): IntegrationProviderItem => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new GithubLiveError("provider", status);
    }
    const notification = value as Record<string, unknown>;
    const repository = notification.repository && typeof notification.repository === "object"
      ? notification.repository as Record<string, unknown>
      : {};
    const subject = notification.subject && typeof notification.subject === "object"
      ? notification.subject as Record<string, unknown>
      : {};
    const threadId = typeof notification.id === "string" || typeof notification.id === "number"
      ? String(notification.id)
      : "";
    const repositoryName = typeof repository.full_name === "string" ? repository.full_name.trim() : "";
    const repositoryUrl = typeof repository.html_url === "string" && repository.html_url.startsWith("https://github.com/")
      ? repository.html_url
      : repositoryName ? `https://github.com/${repositoryName}` : "https://github.com/notifications";
    const subjectTitle = typeof subject.title === "string" ? subject.title.trim() : "";
    const subjectType = typeof subject.type === "string" ? subject.type.trim() : "Notification";
    const reason = typeof notification.reason === "string" ? notification.reason.trim() : "unknown";
    if (!threadId || !repositoryName || !subjectTitle) throw new GithubLiveError("provider", status);
    const occurredAt = safeProviderTime(notification.updated_at, syncedAt);
    const attention = GITHUB_ATTENTION_REASONS.has(reason)
      ? { reason: "source_rule" as const, detail: { provider_reason: reason, repository: repositoryName, rule: "github_direct_attention_v1" } }
      : false;
    const isPullRequest = subjectType === "PullRequest";
    const isMention = reason === "mention" || reason === "team_mention";
    const priority = ["approval_requested", "review_requested", "security_alert"].includes(reason)
      ? "high" as const
      : GITHUB_ATTENTION_REASONS.has(reason) ? "medium" as const : "low" as const;
    return {
      externalId: `github-notification-${threadId}`,
      title: `${repositoryName} · ${subjectTitle}`,
      ...noticeText(repositoryName, subjectType, reason, notification.unread),
      url: githubSubjectUrl(subject.url, subjectType, repositoryUrl),
      occurredAt,
      kind: isMention ? "mention" : isPullRequest ? "pr" : subjectType === "Issue" ? "issue" : "notification",
      priority,
      tags: ["github", `repository:${repositoryName}`, `reason:${reason}`, `subject:${subjectType.toLowerCase()}`],
      author: repositoryName.split("/")[0],
      attention,
    };
  });
}
