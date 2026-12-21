import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { localWebActionContext } from "./local-web-actions.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { AccountCallControl, AccountView } from "@molis-ai/molis-work-contracts/services/account";
import { withControlChecks, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { accountActions, ACCOUNT_PERMISSIONS, accountErrors, createAccountAuthentication, createAccountSessionManager, parseAccountEnvironment, validateAccountContract, matchAccountManagementRoute,
  type AccountSessionManager, type AccountSessionStorage } from "@molis-ai/molis-work-service-account";
import { retainHomeStorageResources } from "./home-storage-lifetime.js";
import { createHostAccountStorage } from "./account-session-storage.js";
import { configuredAccountEnvironment } from "./active-release-profile.js";
import { handleAccountAuthenticationHttp } from "./account-auth-http.js";
import { handleAccountCallbackHttp } from "./account-callback-http.js";
import { readLocalWebBody, requestHost, sendLocalWebJson } from "./web-http.js";

/** Trusted startup inputs, never browser request fields. Default storage is the Home's SecretStore. */
export interface AccountHostOptions {
  readonly environment: unknown;
  readonly session?: AccountSessionManager;
  readonly storage?: AccountSessionStorage;
  readonly fetch?: typeof fetch;
}

export interface AccountHostBinding {
  readonly home: string;
  readonly configuration: string | undefined;
  readonly storage: AccountSessionStorage | undefined;
  readonly fetch: typeof fetch | undefined;
  readonly assertAccountCurrent: (() => void) | undefined;
  readonly borrowedSession?: AccountSessionManager;
  session(): AccountSessionManager;
  matchesNativeCallback(url: URL, origin?: string): boolean;
  manage(origin: string, operation: "profile" | "methods" | ActionDefinition, input: unknown, signal: AbortSignal): Promise<unknown>;
  authenticate<T>(origin: string, signal: AbortSignal, operation: (auth: ReturnType<typeof createAccountAuthentication>, control: AccountCallControl) => Promise<T>): Promise<T>;
  read(origin: string, signal: AbortSignal): Promise<AccountView>;
  run<T>(origin: string, signal: AbortSignal, operation: (manager: AccountSessionManager, control: AccountCallControl) => Promise<T>): Promise<T>;
}
const accounts = new WeakMap<HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, AccountHostBinding>();
function encodeConfiguration(input: unknown): string | undefined {
  if (input === undefined || typeof input === "string") return input;
  try { return JSON.stringify(input) ?? ""; }
  catch { return ""; } // Refuse invalid embedding input at the account entry, not Host startup.
}

/** The trusted authentication service uses this port; HTTP never installs browser-supplied Tokens. */
export function accountSessionForHost(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects): AccountSessionManager {
  const binding = accounts.get(host);
  if (!binding) throw accountErrors.invalid_configuration("Account Host is not configured", { key: "common.error.account-config-incomplete" });
  return binding.session();
}

/** One session authority per owning Host, shared by borrowed Web and desktop transports. */
export function bindAccountHost(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, home: string, options?: AccountHostOptions, assertAccountCurrent?: () => void): AccountHostBinding {
  const configuration = encodeConfiguration(options ? options.environment : configuredAccountEnvironment());
  const storage = options?.storage, fetcher = options?.fetch, existing = accounts.get(host);
  if (existing) {
    if (existing.home !== home || existing.configuration !== configuration || existing.storage !== storage || existing.fetch !== fetcher
      || existing.assertAccountCurrent !== assertAccountCurrent || existing.borrowedSession !== options?.session)
      throw accountErrors.invalid_configuration("Account configuration must match the owning Host", { key: "common.error.account-config-incomplete" });
    return existing;
  }
  const stop = new AbortController(), pending = new Set<Promise<unknown>>();
  let authentication: ReturnType<typeof createAccountAuthentication> | undefined;
  let manager: AccountSessionManager | undefined, productOrigin: string | undefined;
  const assertCurrent = () => {
    if (stop.signal.aborted || host.lifecycle() !== "running") throw accountErrors.cancelled("Account Host is closing", { key: "common.error.cancelled" });
    try { assertAccountCurrent?.(); }
    catch { throw accountErrors.cancelled("Account Home is no longer current", { key: "common.error.account-changed" }); }
  };
  const session = () => {
    assertCurrent();
    if (!manager) {
      if (configuration === undefined) throw accountErrors.invalid_configuration("Account environment is not configured", { key: "common.error.account-config-incomplete" });
      const config = parseAccountEnvironment(configuration);
      productOrigin = config.productOrigin;
      manager = options?.session ?? createAccountSessionManager(config, { storage: storage ?? createHostAccountStorage(home, config), ...(fetcher ? { fetch: fetcher } : {}) });
      authentication = createAccountAuthentication(config, manager, fetcher);
    }
    return manager;
  };
  const track = <T>(result: Promise<T>): Promise<T> => {
    pending.add(result);
    void result.finally(() => pending.delete(result)).catch(() => { /* The original promise carries the refusal. */ });
    return result;
  };
  const run = <T>(origin: string, signal: AbortSignal, operation: (owner: AccountSessionManager, control: AccountCallControl) => Promise<T>) => track((async () => {
    const owner = session();
    if (origin !== productOrigin) throw accountErrors.forbidden("Account request belongs to another product origin", { key: "common.error.forbidden" });
    const requestSignal = AbortSignal.any([stop.signal, signal]);
    const check = () => {
      if (requestSignal.aborted) throw accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" });
      assertCurrent();
    };
    check();
    const result = await operation(owner, { assertCurrent: check, signal: requestSignal });
    check();
    return result;
  })());
  const binding: AccountHostBinding = { borrowedSession: options?.session, home, configuration, storage, fetch: fetcher, assertAccountCurrent, session, run, manage: (origin, operation, input, signal) => run(origin, signal, async (_owner, control) => {
    const caller = await localWebActionContext(host, undefined, ACCOUNT_PERMISSIONS, control.signal);
    control.assertCurrent();
    const authority = withControlChecks(caller, {
      beforeEffect: async () => control.assertCurrent(),
      assert_authority_current: control.assertCurrent,
    });
    return host.homeActionClient().invoke({ ...caller, ...authority }, typeof operation === "string" ? accountActions[operation] : operation, input);
  }), authenticate: (origin, signal, operation) => run(origin, signal, (_owner, control) => operation(options?.session ? {
    ...authentication!,
    create: (input, guard) => {
      // S-unified-account-borrowed-home: the installation entry owns login and switching; this Home only re-verifies.
      if (!input || typeof input !== "object" || !("purpose" in input) || !["BIND", "REPLACE"].includes(String(input.purpose))) {
        throw accountErrors.conflict("Use the installation account menu", { key: "workbench.account.error.installation" });
      }
      return authentication!.create(input, guard);
    },
    loginPassword: () => {
      throw accountErrors.conflict("Use the installation account menu", { key: "workbench.account.error.installation" });
    },
    sendVerification: () => {
      throw accountErrors.conflict("Use the installation account menu", { key: "workbench.account.error.installation" });
    },
    loginCode: () => {
      throw accountErrors.conflict("Use the installation account menu", { key: "workbench.account.error.installation" });
    },
  } : authentication!, control)), matchesNativeCallback: (url, origin) => {
    if (!authentication) return false;
    try { assertCurrent(); return authentication.matchesNativeCallback(url, origin); }
    catch { return false; }
  }, read: (origin, signal) => {
    // The contract AccountView is the canonical identity projection; the page status uses the same UserView
    // fields through `personalIdentity` in personal-auth.ts, never a second user record.
    if (configuration !== undefined) return run(origin, signal, (owner, control) => owner.readSession(control));
    return track((async () => {
      assertCurrent();
      if (signal.aborted) throw accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" });
      if (storage || fetcher) throw accountErrors.invalid_configuration("Account ports require an explicit environment", { key: "common.error.account-config-incomplete" });
      return { state: "ANONYMOUS" } as const;
    })());
  } };
  retainHomeStorageResources(host, async () => { stop.abort(); authentication?.close(); if (!options?.session) await manager?.close(); await Promise.allSettled([...pending]); });
  accounts.set(host, binding);
  return binding;
}

/** Credential/session protocol only. Management capabilities use the existing action gateway. */
export async function handleAccountHttp(request: IncomingMessage, response: ServerResponse, url: URL, account: AccountHostBinding,
  isNativeAccountRequest?: (request: IncomingMessage) => boolean): Promise<boolean> {
  if (await handleAccountCallbackHttp(request, response, url, account)) return true;
  if (url.pathname !== "/api/account" && !url.pathname.startsWith("/api/account/")) return false;
  const managementRoute = matchAccountManagementRoute(request.method ?? "", url);
  if (request.headers.authorization || request.headers["x-auth-initiator-proof"] || (url.search && !managementRoute))
    throw accountErrors.invalid_request("Unexpected account request parameters", { key: "common.error.invalid" });
  if (await handleAccountAuthenticationHttp(request, response, url, account, isNativeAccountRequest)) return true;
  const profile = url.pathname === "/api/account/profile" && request.method === "PATCH";
  const methods = url.pathname === "/api/account/login-methods" && request.method === "GET";
  const read = url.pathname === "/api/account/session" && request.method === "GET";
  const activity = url.pathname === "/api/account/activity" && request.method === "POST";
  const logout = url.pathname === "/api/account/logout" && request.method === "POST";
  // S-unified-account-borrowed-home: signing out needs the installation's preparation barrier, not this Home's request.
  if(logout&&account.borrowedSession)throw accountErrors.conflict("Use the installation account menu", { key: "workbench.account.error.installation" });
  if (!read && !activity && !logout && !profile && !methods && !managementRoute) throw accountErrors.not_found("Account operation is not available", { key: "common.error.not-found" });
  if ((read || methods || (managementRoute && !managementRoute.write)) && (request.headers["transfer-encoding"] || (request.headers["content-length"] && request.headers["content-length"] !== "0")))
    throw accountErrors.invalid_request("Account session reads do not accept a body", { key: "common.error.invalid" });
  const stop = new AbortController(), origin = `http://${requestHost(request)}`;
  const disconnected = () => { if (!response.writableEnded) stop.abort(); };
  response.once("close", disconnected);
  try {
    let data: unknown;
    if (managementRoute) {
      const key = request.headers["idempotency-key"];
      if (managementRoute.idempotency && (typeof key !== "string" || !/^[\x20-\x7e]{16,128}$/u.test(key))) throw accountErrors.invalid_request("Invalid account idempotency key", { key: "common.error.invalid" });
      if (!managementRoute.idempotency && key !== undefined) throw accountErrors.invalid_request("Unexpected account idempotency key", { key: "common.error.invalid" });
      const input = { ...managementRoute.input, ...(managementRoute.write ? { body: await readLocalWebBody(request, 16384), ...(managementRoute.idempotency ? { idempotencyKey: key } : {}) } : {}) };
      data = await account.manage(origin, managementRoute.action, input, stop.signal);
    } else if (profile || methods) {
      const body = profile ? await readLocalWebBody(request, 200 * 1024) : {};
      const key = request.headers["idempotency-key"];
      if (profile && (typeof key !== "string" || !/^[\x20-\x7e]{16,128}$/u.test(key))) throw accountErrors.invalid_request("Invalid account idempotency key", { key: "common.error.invalid" });
      if (profile && !validateAccountContract("ProfileUpdateRequest", body)) throw accountErrors.invalid_request("Invalid profile input", { key: "common.error.invalid" });
      data = await account.manage(origin, profile ? "profile" : "methods", profile ? { ...body, idempotencyKey: key } : body, stop.signal);
    }
    else if (read) data = await account.read(origin, stop.signal);
    else {
      const body = await readLocalWebBody(request, 4096);
      if (!validateAccountContract(activity ? "ActivityRequest" : "ProductLogoutRequest", body)) throw accountErrors.invalid_request("Invalid account request", { key: "common.error.invalid" });
      if (activity) data = await account.run(origin, stop.signal, (owner, control) => owner.activity(body, control));
      else {
        const key = request.headers["idempotency-key"];
        if (typeof key !== "string" || key.length < 16 || key.length > 128) throw accountErrors.invalid_request("Invalid account idempotency key", { key: "common.error.invalid" });
        const scope = body.scope as "CURRENT_LOGIN" | "ALL_MOLIS_PRODUCTS";
        data = await account.run(origin, stop.signal, (owner, control) => owner.logout(scope, key, control));
      }
    }
    if (stop.signal.aborted) throw accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" });
    sendLocalWebJson(response, 200, { data, requestId: randomUUID() });
  } finally { response.off("close", disconnected); }
  return true;
}
