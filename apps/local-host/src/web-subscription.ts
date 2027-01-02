import { errorCode } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dropHomeTable, existingHomeTable, homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { managedAccountLease, managedSpaceOf } from "@molis-ai/molis-work-service-models";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import { writeNativePluginJsonResponse } from "./native-plugin-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { resolveConfiguredHome } from "./product-home.js";
import { readLocalWebBody } from "./web-http.js";
import type { webEffectControl } from "./authorization-settings-control.js";

const routes = new Set(["subscriptions", "catalog/plans", "credits/balance", "credits/ledger", "orders"]);

type Lease = NonNullable<ReturnType<typeof managedAccountLease>>;
type Success = { data: Record<string, unknown>; ownerId: string; ownerKind: "USER" | "TENANT"; spaceId?: string };
type Reply = Success | { error: "login"; expired?: true } | { error: "offline" | "forbidden" | "rejected" };
type ReadEntry = { path: string } & (
  | { value: Success; expiresAt: number }
  | { pending: Promise<Reply>; fresh: boolean; callers: number }
);
interface Scope {
  key: string;
  signal: AbortSignal;
  assertBound(): void;
  release(): void;
  reads: Map<string, ReadEntry>;
}

const subscriptions = homeSlot<{ current?: Scope }>("subscription-reads", () => ({}), {
  release: holder => holder.current?.release(),
});

function scopeFor(home: string, lease: Lease, key: string): Scope {
  const holder = homeTable(home, subscriptions);
  const previous = holder.current;
  if (previous) {
    if (previous.signal === lease.signal && previous.key === key) {
      // Lookup returns a new wrapper. Even rebinding the same signal ends the previous authority.
      try {
        previous.assertBound();
        return previous;
      } catch {
        lease.assertCurrent();
      }
    }
    previous.release();
  }
  const onAbort = () => dropHomeTable(home, subscriptions, holder);
  const reads = new Map<string, ReadEntry>();
  lease.signal.addEventListener("abort", onAbort, { once: true });
  holder.current = {
    key, signal: lease.signal, assertBound: lease.assertCurrent, reads,
    release() {
      lease.signal.removeEventListener("abort", onAbort);
      reads.clear();
    },
  };
  return holder.current;
}

function invalidateOrderReads(home: string) {
  const reads = existingHomeTable(home, subscriptions)?.current?.reads;
  if (!reads) return;
  for (const [key, entry] of reads) if (entry.path !== "catalog/plans") reads.delete(key);
}

function billingSubject(home: string, lease: Lease) {
  const { space, teamId, ownerKind, spaceKind } = managedSpaceOf(home);
  const spaceId = space && space.kind !== "local"
    && (space.kind === "team" ? space.teamId === teamId : space.ownerUserId === lease.userId)
    && space.applicationId === lease.applicationId && space.issuer === lease.authOrigin ? space.spaceId : undefined;
  const ownerId = teamId ?? lease.userId;
  const endpoint = cloudServiceEndpoint()?.endpoint;
  const key = JSON.stringify([lease.userId, lease.applicationId, lease.authOrigin, spaceKind, space?.spaceId,
    space?.ownerUserId, space?.applicationId, space?.issuer, ownerKind, ownerId, endpoint]);
  return { key, endpoint, teamId, ownerKind, ownerId, spaceId };
}

function classifyAccessTokenError(error: unknown): { error: "login"; expired?: true } | { error: "forbidden" | "offline" } {
  const code = errorCode(error) ?? "";
  const details = error && typeof error === "object" && "details" in error ? (error as { details?: unknown }).details : undefined;
  const reason = details && typeof details === "object" && "reason" in details ? (details as { reason?: unknown }).reason : undefined;
  if (code === "account.timeout" || code === "account.rate_limited" || code === "account.upstream_invalid") return { error: "offline" };
  if (code === "account.unavailable" && reason !== "credential_store") return { error: "offline" };
  if (code === "account.forbidden") return { error: "forbidden" };
  return code === "account.login_required" ? { error: "login", expired: true } : { error: "login" };
}

async function billing(
  lease: Lease, subject: ReturnType<typeof billingSubject>, path: string, target: URL, assertCurrent: () => void,
  order?: { key: string; body: string },
): Promise<Reply> {
  const { ownerKind, ownerId, spaceId } = subject;
  const signal = AbortSignal.any([lease.signal, AbortSignal.timeout(15_000)]);
  const check = () => {
    assertCurrent();
    signal.throwIfAborted();
  };
  const readToken = async (rejected?: string): Promise<{ token: string } | { error: "login"; expired?: true } | { error: "forbidden" | "offline" }> => {
    check();
    try {
      const token = await lease.accessToken(rejected);
      check();
      return { token };
    } catch (error) {
      assertCurrent();
      if (signal.aborted) return { error: "offline" };
      return classifyAccessTokenError(error);
    }
  };
  const send = (token: string) => {
    check();
    const headers = new Headers({ Authorization: "Bearer " + token });
    if (order) {
      headers.set("Idempotency-Key", order.key);
      headers.set("Content-Type", "application/json");
    }
    return fetch(target, { method: order ? "POST" : "GET", body: order?.body, headers, signal, redirect: "error", credentials: "omit" });
  };
  const initial = await readToken();
  if ("error" in initial) return initial;
  try {
    let result = await send(initial.token);
    if (result.status === 401) {
      void result.body?.cancel().catch(() => {});
      const refreshed = await readToken(initial.token);
      if ("error" in refreshed) return refreshed;
      result = await send(refreshed.token);
    }
    check();
    if (result.status === 401) return { error: "login", expired: true };
    if (result.status === 403) return { error: "forbidden" };
    if (!result.ok) return { error: order && result.status >= 400 && result.status < 500 ? "rejected" : "offline" };
    const { data, error } = await result.json() as { data?: Record<string, unknown>; error?: unknown };
    check();
    if (error != null || !data) return { error: "offline" };
    const matches = (row: Record<string, unknown>) => row?.product === "WORK" && row.ownerKind === ownerKind && row.ownerId === ownerId;
    if (path === "subscriptions" || path === "credits/balance" || order) {
      if (!matches(data)) return { error: "forbidden" };
    } else if (!Array.isArray(data.items) || (path === "orders" && !data.items.every(matches))) return { error: "offline" };
    return { data, ownerId, ownerKind, spaceId };
  } catch {
    assertCurrent();
    return { error: "offline" };
  }
}

// Each entry is a generation. Superseded reads can neither publish nor remove their successors.
async function readBilling(
  reads: Scope["reads"], path: string, cursor: string | null, fresh: boolean,
  start: () => Promise<Reply>, assertCurrent: () => void,
): Promise<Reply> {
  const key = JSON.stringify([path, cursor]);
  const entry = reads.get(key);
  if (!fresh && entry && "value" in entry && entry.expiresAt > Date.now()) {
    assertCurrent();
    return entry.value;
  }
  const flight = entry && "pending" in entry && (!fresh || entry.fresh)
    ? entry : { path, pending: start(), fresh, callers: 0 };
  reads.set(key, flight);
  flight.callers++;
  try {
    const result = await flight.pending;
    // A disconnected caller cannot populate the cache or prevent a current peer from doing so.
    assertCurrent();
    if (!cursor && "data" in result && reads.get(key) === flight) {
      const ttl = path === "catalog/plans" ? 300_000 : 15_000;
      reads.set(key, { path, value: result, expiresAt: Date.now() + ttl });
    }
    return result;
  } finally {
    if (--flight.callers === 0 && reads.get(key) === flight) reads.delete(key);
  }
}

export async function subscriptionSettings(
  request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined,
  control: ReturnType<typeof webEffectControl>,
) {
  // The standard web JSON writer replaces any pre-set Cache-Control header.
  const reply = (body: Reply) => writeNativePluginJsonResponse(response, {
    status: 200, body, headers: { "cache-control": "private, no-store" },
  });
  if (pluginPageRequest(request) || request.headers["x-molis-plugin-page"] !== undefined
    || request.headers["x-molis-context-page"] !== undefined) return reply({ error: "forbidden" });
  const path = url.pathname.slice("/api/settings/subscription/".length);
  const write = request.method === "POST";
  if (!routes.has(path) || (write ? path !== "orders" : request.method !== "GET")) return reply({ error: "forbidden" });
  control.assertCurrent();
  const home = homeDirectory ?? resolveConfiguredHome();
  if (write) invalidateOrderReads(home);
  try {
    const lease = managedAccountLease(home);
    if (!lease || lease.signal.aborted) {
      dropHomeTable(home, subscriptions);
      return reply({ error: "login" });
    }
    const subject = billingSubject(home, lease);
    const { endpoint, teamId } = subject;
    const scope = scopeFor(home, lease, subject.key);
    if (!endpoint) return reply({ error: "offline" });
    const assertSubject = () => {
      lease.assertCurrent();
      lease.signal.throwIfAborted();
      const holder = existingHomeTable(home, subscriptions);
      if (holder?.current !== scope) throw new Error("Subscription subject changed");
      if (billingSubject(home, lease).key !== scope.key) {
        dropHomeTable(home, subscriptions, holder);
        throw new Error("Subscription subject changed");
      }
    };
    const assertCurrent = () => {
      control.assertCurrent();
      assertSubject();
    };
    const target = new URL("/v1/billing/" + path, endpoint);
    if (teamId) target.searchParams.set("teamId", teamId);
    let result: Reply;
    if (write) {
      const input = await readLocalWebBody(request);
      assertCurrent();
      if (teamId || input.ownerId !== lease.userId || typeof input.planId !== "string"
        || (input.interval !== "MONTH" && input.interval !== "YEAR")
        || typeof input.key !== "string" || !/^[a-f0-9-]{36}$/iu.test(input.key)) return reply({ error: "forbidden" });
      const body = JSON.stringify({ planId: input.planId, interval: input.interval,
        billingTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(input.cloudHistoryDisclosureAccepted === true && { cloudHistoryDisclosureAccepted: true }) });
      result = await billing(lease, subject, path, target, assertCurrent, { key: input.key, body });
    } else {
      const cursor = url.searchParams.get("cursor") || null;
      if (cursor) target.searchParams.set("cursor", cursor);
      result = await readBilling(scope.reads, path, cursor, url.searchParams.get("fresh") === "1",
        () => billing(lease, subject, path, target, assertSubject), assertCurrent);
    }
    assertCurrent();
    reply(result);
  } finally {
    if (write) invalidateOrderReads(home);
  }
}
