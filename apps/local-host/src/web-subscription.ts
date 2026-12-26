import type { IncomingMessage, ServerResponse } from "node:http";
import { managedAccountLease, managedSpaceOf } from "@molis-ai/molis-work-service-models";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { resolveConfiguredHome } from "./product-home.js";
import { readLocalWebBody, sendLocalWebJson } from "./web-http.js";
import type { webEffectControl } from "./authorization-settings-control.js";

const routes = new Set(["subscriptions", "catalog/plans", "credits/balance", "credits/ledger", "orders"]);

export async function subscriptionSettings(
  request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined,
  control: ReturnType<typeof webEffectControl>,
) {
  const fail = (error: string) => sendLocalWebJson(response, 200, { error });
  response.setHeader("Cache-Control", "private, no-store");
  if (pluginPageRequest(request) || request.headers["x-molis-plugin-page"] !== undefined
    || request.headers["x-molis-context-page"] !== undefined) return fail("forbidden");
  const path = url.pathname.slice("/api/settings/subscription/".length);
  const write = request.method === "POST";
  if (!routes.has(path) || (write ? path !== "orders" : request.method !== "GET")) return fail("forbidden");
  control.assertCurrent();
  const home = homeDirectory ?? resolveConfiguredHome();
  const lease = managedAccountLease(home);
  if (!lease) return fail("login");
  const { space, teamId, ownerKind } = managedSpaceOf(home);
  const spaceId = space && space.kind !== "local" && space.ownerUserId === lease.userId
    && space.applicationId === lease.applicationId && space.issuer === lease.authOrigin ? space.spaceId : undefined;
  const ownerId = teamId ?? lease.userId;
  const endpoint = cloudServiceEndpoint()?.endpoint;
  if (!endpoint) return fail("offline");
  const target = new URL("/v1/billing/" + path, endpoint);
  if (teamId) target.searchParams.set("teamId", teamId);
  const cursor = url.searchParams.get("cursor");
  if (cursor) target.searchParams.set("cursor", cursor);
  const headers = new Headers();
  let body: string | undefined;
  if (write) {
    const input = await readLocalWebBody(request);
    if (teamId || input.ownerId !== lease.userId || typeof input.planId !== "string"
      || (input.interval !== "MONTH" && input.interval !== "YEAR")
      || typeof input.key !== "string" || !/^[a-f0-9-]{36}$/iu.test(input.key)) return fail("forbidden");
    headers.set("Idempotency-Key", input.key);
    headers.set("Content-Type", "application/json");
    body = JSON.stringify({ planId: input.planId, interval: input.interval,
      billingTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  }
  const assertCurrent = () => {
    control.assertCurrent();
    lease.assertCurrent();
    if (managedSpaceOf(home).space?.spaceId !== space?.spaceId) throw new Error("Subscription subject changed");
  };
  const signal = AbortSignal.any([lease.signal, AbortSignal.timeout(15000)]);
  const send = (token: string) => {
    assertCurrent();
    headers.set("Authorization", "Bearer " + token);
    return fetch(target, { method: request.method, body, headers, signal, redirect: "error", credentials: "omit" });
  };
  try {
    const token = await lease.accessToken();
    let result = await send(token);
    if (!write && result.status === 401) {
      assertCurrent();
      result = await send(await lease.accessToken(token));
    }
    assertCurrent();
    if (result.status === 401) return fail("login");
    if (result.status === 403) return fail("forbidden");
    if (!result.ok) return fail(write && result.status >= 400 && result.status < 500 ? "rejected" : "offline");
    const { data } = await result.json() as { data?: Record<string, unknown> };
    assertCurrent();
    if (!data) return fail("offline");
    const matches = (row: Record<string, unknown>) => row.product === "WORK" && row.ownerKind === ownerKind && row.ownerId === ownerId;
    if (path === "subscriptions" || path === "credits/balance" || write) {
      if (!matches(data)) return fail("forbidden");
    } else if (!Array.isArray(data.items) || (path === "orders" && !data.items.every(matches))) return fail("offline");
    sendLocalWebJson(response, 200, { data, ownerId, ownerKind, spaceId });
  } catch {
    assertCurrent();
    fail("offline");
  }
}
