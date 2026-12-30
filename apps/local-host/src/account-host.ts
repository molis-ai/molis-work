import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { HostPersonEntry } from "./project-host-ports.js";
import { localWebActionContext } from "./local-web-actions.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { realpathSync } from "node:fs";
import type { AccountCallControl, AccountEnvironmentConfig, AccountView } from "@molis-ai/molis-work-contracts/services/account";
import { ActionError, withControlChecks, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  accountActions, ACCOUNT_PERMISSIONS, accountErrors, createAccountAuthentication, createAccountSessionManager,
  parseAccountEnvironment, validateAccountContract, matchAccountManagementRoute,
  type AccountSessionManager, type AccountSessionStorage,
} from "@molis-ai/molis-work-service-account";
import { createLazyFileSecretStore } from "@molis-ai/molis-work-storage";
import type { PersonalAccountLease } from "./personal-auth.js";
import { retainHomeStorageResources } from "./home-storage-lifetime.js";
import { configuredAccountEnvironment, localAccountGeneration } from "./active-release-profile.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { resolveWebLocale } from "./web-locale.js";
import { readLocalWebBody, requestHost, sendLocalWebJson } from "./web-http.js";

/** One encrypted record; the storage owner supplies locking, encryption and atomic replacement. */
export function createHostAccountStorage(home: string, config: AccountEnvironmentConfig): AccountSessionStorage {
  const binding = [realpathSync(home), config.environmentId, config.authOrigin, config.applicationId, config.clientId, config.productOrigin];
  const generation = localAccountGeneration();
  if (generation) binding.push(generation);
  const reference = `molis.account.session.${sha256Json(binding)}`;
  const secrets = createLazyFileSecretStore(home);
  return {
    read() {
      try {
        const text = secrets.get(reference);
        if (text === null) return null;
        if (text.length > 64_000) throw new Error("Account session storage is invalid");
        return JSON.parse(text);
      } catch {
        throw accountErrors.unavailable("Account session storage could not be read", { key: "common.error.account-credential-store" }, { reason: "credential_store" });
      }
    },
    write(record) {
      try {
        const text = JSON.stringify(record);
        if (text === undefined || text.length > 64_000) throw new Error("Account session storage is invalid");
        secrets.put(reference, text);
      } catch {
        throw accountErrors.unavailable("Account session storage could not be saved", { key: "common.error.account-credential-store" }, { reason: "credential_store" });
      }
    },
  };
}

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
const accounts = new WeakMap<object, AccountHostBinding>();
function encodeConfiguration(input: unknown): string | undefined {
  if (input === undefined || typeof input === "string") return input;
  try { return JSON.stringify(input) ?? ""; }
  catch { return ""; } // Refuse invalid embedding input at the account entry, not Host startup.
}

async function withResponseAbort<T>(response: ServerResponse, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const disconnected = () => { if (!response.writableEnded) stop.abort(); };
  response.once("close", disconnected);
  try {
    return await run(stop.signal);
  } finally {
    response.off("close", disconnected);
  }
}

/** The trusted authentication service uses this port; HTTP never installs browser-supplied Tokens. */
export function accountSessionForHost(host: HostPersonEntry): AccountSessionManager {
  const binding = accounts.get(host);
  if (!binding) throw accountErrors.invalid_configuration("Account Host is not configured", { key: "common.error.account-config-incomplete" });
  return binding.session();
}

/** One session authority per owning Host, shared by borrowed Web and desktop transports. */
export function bindAccountHost(host: HostPersonEntry, home: string, options?: AccountHostOptions, assertAccountCurrent?: () => void): AccountHostBinding {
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
    const result = await operation(owner, { assertCurrent: check, authority: assertCurrent, signal: requestSignal });
    check();
    return result;
  })());
  const binding: AccountHostBinding = {
    borrowedSession: options?.session, home, configuration, storage, fetch: fetcher, assertAccountCurrent, session, run,
    manage: (origin, operation, input, signal) => run(origin, signal, async (owner, control) => {
      await owner.accessToken(control); // A due renewal belongs to the login; inside the action it would end with the page.
      const caller = await localWebActionContext(host, undefined, ACCOUNT_PERMISSIONS, control.signal);
      control.assertCurrent();
      const authority = withControlChecks(caller, {
        beforeEffect: async () => control.assertCurrent(),
        assert_authority_current: control.assertCurrent,
      });
      return host.homeActionClient().invoke({ ...caller, ...authority }, typeof operation === "string" ? accountActions[operation] : operation, input);
    }),
    authenticate: (origin, signal, operation) => run(origin, signal, (_owner, control) => operation(options?.session ? {
      ...authentication!,
      create: (input, guard) => {
        // S-unified-account-borrowed-home: the installation entry owns login and switching; this Home only re-verifies.
        if (!input || typeof input !== "object" || !("purpose" in input) || typeof input.purpose !== "string" || !["BIND", "REPLACE"].includes(input.purpose)) {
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
    } : authentication!, control)),
    matchesNativeCallback: (url, origin) => {
      if (!authentication) return false;
      try { assertCurrent(); return authentication.matchesNativeCallback(url, origin); }
      catch { return false; }
    },
    read: (origin, signal) => {
      // The contract AccountView is the canonical identity projection; the page status uses the same UserView
      // fields through `personalIdentity` in personal-auth.ts, never a second user record.
      if (configuration !== undefined) return run(origin, signal, (owner, control) => owner.readSession(control));
      return track((async () => {
        assertCurrent();
        if (signal.aborted) throw accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" });
        if (storage || fetcher) throw accountErrors.invalid_configuration("Account ports require an explicit environment", { key: "common.error.account-config-incomplete" });
        return { state: "ANONYMOUS" } as const;
      })());
    },
  };
  retainHomeStorageResources(host, async () => { stop.abort(); authentication?.close(); if (!options?.session) await manager?.close(); await Promise.allSettled([...pending]); });
  accounts.set(host, binding);
  return binding;
}

/** Narrow credential routes; the outer local-entry guard supplies control Token, Origin and one-time key. */
export async function handleAccountAuthenticationHttp(request: IncomingMessage, response: ServerResponse, url: URL, account: AccountHostBinding,
  isNativeAccountRequest?: (request: IncomingMessage) => boolean): Promise<boolean> {
  const login = ({ "/api/account/auth/login/password": "loginPassword", "/api/account/auth/verification-codes": "sendVerification", "/api/account/auth/login/code": "loginCode" } as Record<string, "loginPassword" | "sendVerification" | "loginCode" | undefined>)[url.pathname];
  const capabilities = url.pathname === "/api/account/auth/capabilities";
  const provider = /^\/api\/account\/auth\/providers\/(GOOGLE|GITHUB)\/start$/u.exec(url.pathname)?.[1];
  const create = url.pathname === "/api/account/auth/transactions" && request.method === "POST";
  const reset = url.pathname === "/api/account/password/reset" && request.method === "POST";
  const reauth = url.pathname === "/api/account/reauthentications";
  const sensitive = /^\/api\/account\/(password\/change|login-methods\/(bind|([a-zA-Z0-9_-]+)\/(replace|unlink)))$/u.exec(url.pathname);
  const match = /^\/api\/account\/auth\/transactions\/([a-zA-Z0-9_-]+)(?:\/(submit|resend|cancel|wait))?$/u.exec(url.pathname);
  if (!provider && !capabilities && !login && !create && !reset && !reauth && !sensitive && !match) return false;
  if (["cross-site", "same-site"].includes(String(request.headers["sec-fetch-site"] ?? ""))) throw accountErrors.forbidden("Authentication requires a same-origin request", { key: "common.error.forbidden" });
  const operation = provider ? "provider" : capabilities ? "get" : login ?? (create ? "create" : reset ? "reset" : reauth ? "reauthenticate" : sensitive ? "mutate" : match![2] ?? "get"), handle = match?.[1] ?? "";
  if (request.method !== (operation === "get" || operation === "wait" ? "GET" : "POST")) throw accountErrors.invalid_request("Invalid authentication method", { key: "common.error.invalid" });
  // S-unified-account-borrowed-home: the installation entry owns login and switching; a borrowed Home refuses direct login endpoints.
  if ((login || provider) && account.borrowedSession) throw accountErrors.conflict("Use the installation account menu", { key: "workbench.account.error.installation" });
  await withResponseAbort(response, async signal => {
    const body = request.method === "GET" ? undefined : await readLocalWebBody(request, 4096);
    if (request.method === "GET" && (request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0)) throw accountErrors.invalid_request("Authentication reads do not accept a body", { key: "common.error.invalid" });
    if ((provider || operation === "resend" || operation === "cancel") && !validateAccountContract("Empty", body)) throw accountErrors.invalid_request("Unexpected authentication fields", { key: "common.error.invalid" });
    const data = await account.authenticate(`http://${requestHost(request)}`, signal, async (auth, control) => {
      if (capabilities) return auth.capabilities(control);
      if (operation === "reauthenticate") return auth.reauthenticate(body, control);
      if (operation === "mutate") {
        const key = request.headers["idempotency-key"];
        if (typeof key !== "string") throw accountErrors.invalid_request("Idempotency key required", { key: "common.error.invalid" });
        const action = sensitive![1] === "password/change" ? "password" : sensitive![2] === "bind" ? "bind" : sensitive![4] as "replace" | "unlink";
        return auth.mutate(action, body, key, control, sensitive![3]);
      }
      if (provider) {
        const tx = await auth.create({ purpose: "LOGIN", method: provider }, control);
        try {
          const started = await auth.submit(tx.handle, { step: "START_PROVIDER" }, control, isNativeAccountRequest?.(request) === true);
          if (!started || typeof started !== "object" || !("browserStartUrl" in started)) throw accountErrors.upstream_invalid("Provider start failed", { key: "common.error.upstream" });
          return { handle: tx.handle, browserStartUrl: started.browserStartUrl };
        } catch (error) {
          await auth.cancel(tx.handle, control).catch(() => undefined);
          throw error;
        }
      }
      if (login) return auth[login](body, control);
      if (operation === "create") return auth.create(body, control);
      if (operation === "reset") return auth.reset(body, control);
      if (operation === "submit") return auth.submit(handle, body, control, body?.step === "START_PROVIDER" && isNativeAccountRequest?.(request) === true);
      if (operation === "resend") return auth.resend(handle, control);
      if (operation === "cancel") return auth.cancel(handle, control);
      return auth.get(handle, control, operation === "wait");
    });
    if (signal.aborted) throw accountErrors.cancelled("Authentication request cancelled", { key: "common.error.cancelled" });
    sendLocalWebJson(response, 200, { data, requestId: randomUUID() });
  });
  return true;
}

/** Navigation callback, after the loopback Host guard. State and the Host-held attempt replace page control proof here only. */
export async function handleAccountCallbackHttp(request: IncomingMessage, response: ServerResponse, url: URL, account: AccountHostBinding): Promise<boolean> {
  if (url.pathname !== "/account/callback") return false;
  if (request.method !== "GET" || request.headers.authorization || request.headers["x-auth-initiator-proof"] ||
      request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0 ||
      (request.headers["sec-fetch-mode"] && request.headers["sec-fetch-mode"] !== "navigate") ||
      (request.headers["sec-fetch-dest"] && request.headers["sec-fetch-dest"] !== "document"))
    throw accountErrors.forbidden("Invalid account callback navigation", { key: "common.error.forbidden" });
  const origin = `http://${requestHost(request)}`;
  await withResponseAbort(response, async signal => {
    const result = await account.authenticate(origin, signal, (auth, control) =>
      auth.callback(new URL(url.pathname + url.search, origin), request.headers.origin, control));
    response.writeHead(200, {
      "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'", "x-content-type-options": "nosniff",
    });
    const locale = resolveWebLocale(request.headers["accept-language"]);
    const statusText = "account" in result || "operationReady" in result
      ? readWorkbenchText("workbench.account.callback.complete", locale)
      : result.status === "FAILED"
        ? readWorkbenchText("workbench.account.callback.failed", locale)
        : readWorkbenchText("workbench.account.callback.cancelled", locale);
    const promptText = readWorkbenchText("workbench.account.callback.return-prompt", locale);
    response.end(`Molis Work\n\n${statusText}\n${promptText}\n`);
  });
  return true;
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
  if (logout && account.borrowedSession) throw accountErrors.conflict("Use the installation account menu", { key: "workbench.account.error.installation" });
  if (!read && !activity && !logout && !profile && !methods && !managementRoute) throw accountErrors.not_found("Account operation is not available", { key: "common.error.not-found" });
  if ((read || methods || (managementRoute && !managementRoute.write)) && (request.headers["transfer-encoding"] || (request.headers["content-length"] && request.headers["content-length"] !== "0")))
    throw accountErrors.invalid_request("Account session reads do not accept a body", { key: "common.error.invalid" });
  const origin = `http://${requestHost(request)}`;
  await withResponseAbort(response, async signal => {
    let data: unknown;
    if (managementRoute) {
      const key = request.headers["idempotency-key"];
      if (managementRoute.idempotency && (typeof key !== "string" || !/^[\x20-\x7e]{16,128}$/u.test(key))) throw accountErrors.invalid_request("Invalid account idempotency key", { key: "common.error.invalid" });
      if (!managementRoute.idempotency && key !== undefined) throw accountErrors.invalid_request("Unexpected account idempotency key", { key: "common.error.invalid" });
      const input = { ...managementRoute.input, ...(managementRoute.write ? { body: await readLocalWebBody(request, 16384), ...(managementRoute.idempotency ? { idempotencyKey: key } : {}) } : {}) };
      data = await account.manage(origin, managementRoute.action, input, signal);
    } else if (profile || methods) {
      const body = profile ? await readLocalWebBody(request, 200 * 1024) : {};
      const key = request.headers["idempotency-key"];
      if (profile && (typeof key !== "string" || !/^[\x20-\x7e]{16,128}$/u.test(key))) throw accountErrors.invalid_request("Invalid account idempotency key", { key: "common.error.invalid" });
      if (profile && !validateAccountContract("ProfileUpdateRequest", body)) throw accountErrors.invalid_request("Invalid profile input", { key: "common.error.invalid" });
      data = await account.manage(origin, profile ? "profile" : "methods", profile ? { ...body, idempotencyKey: key } : body, signal);
    } else if (read) {
      data = await account.read(origin, signal);
    } else {
      const body = await readLocalWebBody(request, 4096);
      if (!validateAccountContract(activity ? "ActivityRequest" : "ProductLogoutRequest", body)) throw accountErrors.invalid_request("Invalid account request", { key: "common.error.invalid" });
      if (activity) data = await account.run(origin, signal, (owner, control) => owner.activity(body, control));
      else {
        const key = request.headers["idempotency-key"];
        if (typeof key !== "string" || key.length < 16 || key.length > 128) throw accountErrors.invalid_request("Invalid account idempotency key", { key: "common.error.invalid" });
        const scope = body.scope as "CURRENT_LOGIN" | "ALL_MOLIS_PRODUCTS";
        data = await account.run(origin, signal, (owner, control) => owner.logout(scope, key, control));
      }
    }
    if (signal.aborted) throw accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" });
    sendLocalWebJson(response, 200, { data, requestId: randomUUID() });
  });
  return true;
}

type Lease = Pick<PersonalAccountLease, "signal" | "assertCurrent">;
type Intent = "switch" | "logout";
export interface AccountRefreshPreparation { id: string; ownerPageId: string; intent: Intent; ready: boolean }
export interface AccountRefreshPageEvent { type: "prepare" | "changed" | "cancelled" | "revoked"; preparation: AccountRefreshPreparation | null; reason?: string }
interface Page {
  binding: string; departed: boolean; lease: Lease; listeners: Set<(event: AccountRefreshPageEvent) => void>; abort(): void;
  /** Set when this document opened the event stream; a page that never did may still be waiting to join. */
  subscribedAt: number | undefined;
  disconnectedAt: number | undefined;
  /** A stream that died and did not come back cannot acknowledge; it must not block a later preparation forever. */
  stale: boolean;
}
interface Preparation extends AccountRefreshPreparation { lease: Lease; required: Set<string>; acknowledged: Set<string>; committing: boolean; timer: NodeJS.Timeout }
const diagnostics = channel("molis-work.account-pages");
const refused = () => new ActionError("actions.forbidden", "Account switch preparation expired", { text_key: "workbench.account.account-state-changed-go-back-reload-before-continuing" });
/**
 * An event stream that has been gone this long is a closed or crashed document, not a page that is about to
 * reconnect: EventSource backs off at most 10 s in `account-event-stream.ts`. Pages that never subscribed stay
 * required (a page opened before its stream finished connecting), and an immediate disconnect stays required
 * until the current preparation times out, so a live page that lost one connection can still save its drafts
 * (ASR-04). A crashed tab can delay one preparation and is then dropped instead of blocking every retry. A page that
 * registered but never subscribed is kept required on purpose (a slow load must not lose drafts); a document that
 * crashes before its stream opens can therefore cost one timeout per preparation until it is gone. That trade is
 * deliberate: dropping on age alone would hurt a genuinely slow page more than one extra 30 s wait.
 */
const CRASHED_AFTER_MS = 15_000;

/** Ephemeral page coordination only. Identity and revocation remain the original account lease's facts. */
export class AccountRefreshPages {
  private readonly pages = new Map<string, Page>();
  private preparation: Preparation | null = null;
  constructor(private readonly timeoutMs = 30_000, private readonly onCancel: () => void = () => {}, private readonly now: () => number = Date.now) {}

  register(pageId: string, lease: Lease): string {
    lease.assertCurrent();
    if (!pageId || pageId.length > 128) throw refused();
    const existing = this.pages.get(pageId);
    if (existing?.lease.signal === lease.signal) {
      if (existing.departed) throw refused();
      existing.stale = false; // A status read proves this document is alive again.
      return existing.binding;
    }
    if (this.preparation?.committing && this.preparation.lease.signal === lease.signal) throw refused();
    if (existing) this.remove(pageId, existing);
    const page: Page = {
      binding: randomUUID(), departed: false, stale: false, subscribedAt: undefined, disconnectedAt: undefined, lease, listeners: new Set(),
      abort: () => {
        this.emit(page, { type: "revoked", preparation: null });
        if (this.preparation?.lease.signal === lease.signal) this.clear("revoked");
        this.remove(pageId, page);
      },
    };
    this.pages.set(pageId, page);
    diagnostics.publish({ event: "registered", pageId });
    lease.signal.addEventListener("abort", page.abort, { once: true });
    const preparation = this.preparation;
    if (preparation?.lease.signal === lease.signal) {
      preparation.required.add(pageId);
      preparation.ready = false;
      this.broadcast("prepare");
    }
    return page.binding;
  }

  connection(pageId: string, lease: Lease, binding: string): void {
    if (!binding || this.page(pageId, lease).binding !== binding) throw refused();
  }

  subscribe(pageId: string, send: (event: AccountRefreshPageEvent) => void): () => void {
    const page = this.pages.get(pageId);
    if (!page || page.departed) throw refused();
    page.lease.assertCurrent();
    page.listeners.add(send);
    page.subscribedAt ??= this.now();
    page.disconnectedAt = undefined;
    if (page.stale) {
      // The stream came back after this page was dropped as crashed; it is a live participant again and must
      // acknowledge drafts with everyone else in the current preparation.
      page.stale = false;
      const preparation = this.preparation;
      if (preparation?.lease.signal === page.lease.signal && !preparation.required.has(pageId)) {
        preparation.required.add(pageId);
        preparation.ready = false;
        this.broadcast("prepare");
      }
    }
    diagnostics.publish({ event: "connected", pageId });
    try { send({ type: this.preparation ? "prepare" : "changed", preparation: this.snapshot(page.lease) }); }
    catch (error) {
      page.listeners.delete(send);
      if (!page.listeners.size) page.disconnectedAt = this.now();
      if (this.preparation?.required.has(pageId)) this.clear("cancelled", "delivery-failed");
      throw error;
    }
    return () => {
      page.listeners.delete(send);
      diagnostics.publish({ event: "disconnected", pageId });
      const preparation = this.preparation;
      if (!page.listeners.size) page.disconnectedAt = this.now();
      if (this.pages.get(pageId) === page && !page.listeners.size && preparation?.lease.signal === page.lease.signal && preparation.required.has(pageId)) this.clear("cancelled", "connection-lost");
    };
  }

  snapshot(lease: Lease): AccountRefreshPreparation | null {
    lease.assertCurrent();
    const current = this.preparation;
    return current?.lease.signal === lease.signal
      ? { id: current.id, ownerPageId: current.ownerPageId, intent: current.intent, ready: current.ready } : null;
  }

  /** A subscribed page whose stream has been gone beyond the reconnect window, or was dropped by a timed-out preparation. */
  private crashed(page: Page): boolean {
    return !page.stale && page.subscribedAt !== undefined && page.listeners.size === 0
      && page.disconnectedAt !== undefined && this.now() - page.disconnectedAt > CRASHED_AFTER_MS;
  }

  start(pageId: string, lease: Lease, intent: Intent): AccountRefreshPreparation {
    this.page(pageId, lease);
    if (intent !== "switch" && intent !== "logout") throw refused();
    if (this.preparation) {
      const current = this.snapshot(lease);
      if (!current || current.intent !== intent) throw refused();
      return current;
    }
    // A closed or crashed tab cannot acknowledge; dropping it here keeps a later retry from waiting for it again.
    for (const page of this.pages.values()) if (page.lease.signal === lease.signal && !page.departed && this.crashed(page)) page.stale = true;
    const required = new Set([...this.pages].filter(([, page]) => page.lease.signal === lease.signal && !page.departed && !page.stale).map(([id]) => id));
    const timer = setTimeout(() => { if (!this.preparation?.committing) this.clear("cancelled", "timeout"); }, this.timeoutMs);
    timer.unref();
    this.preparation = { id: randomUUID(), ownerPageId: pageId, intent, ready: false, lease, required, acknowledged: new Set(), committing: false, timer };
    this.broadcast("prepare");
    const snapshot = this.snapshot(lease);
    if (!snapshot) throw refused();
    return snapshot;
  }

  acknowledge(pageId: string, lease: Lease, id: string): AccountRefreshPreparation {
    const current = this.current(pageId, lease, id);
    if (current.committing) throw refused();
    current.acknowledged.add(pageId);
    current.ready = [...current.required].every(page => current.acknowledged.has(page));
    this.broadcast("changed");
    const snapshot = this.snapshot(lease);
    if (!snapshot) throw refused();
    return snapshot;
  }

  requirePrepared(pageId: string, lease: Lease, id: string, intent: Intent): void {
    const current = this.current(pageId, lease, id);
    if (!current.ready || current.ownerPageId !== pageId || current.intent !== intent || current.committing) throw refused();
    current.committing = true;
    clearTimeout(current.timer);
  }

  cancel(pageId: string, lease: Lease, id?: string): void {
    this.page(pageId, lease);
    if (this.preparation && (id === undefined || this.preparation.id === id) && this.preparation.lease.signal === lease.signal) this.clear("cancelled");
  }

  /**
   * A page nobody looks at and with nothing unsaved lets its stream go, so a person's other pages have the connection. Nothing of it can be
   * lost in an account change: it is not waited for until its stream comes back, and takes part again from then. Refused while a preparation
   * waits for it.
   */
  rest(pageId: string, lease: Lease): void {
    const page = this.page(pageId, lease);
    if (this.preparation?.required.has(pageId)) throw refused();
    page.stale = true;
    diagnostics.publish({ event: "resting", pageId });
  }

  leave(pageId: string, lease: Lease): void {
    lease.assertCurrent();
    const existing = this.pages.get(pageId);
    if (existing?.lease.signal === lease.signal && existing.departed) return;
    // pagehide can arrive before an in-flight initial status request registers this document.
    if (!existing) this.register(pageId, lease);
    const page = this.page(pageId, lease);
    if (this.preparation?.required.has(pageId)) this.clear("cancelled", "page-left");
    page.departed = true;
    page.listeners.clear();
    diagnostics.publish({ event: "left", pageId });
  }

  /** A Home change retires page bindings within the same Auth lease. */
  revokeSpace(lease: Lease): void {
    lease.assertCurrent();
    const prepared = this.preparation?.lease.signal === lease.signal ? this.preparation.required : undefined;
    if (prepared) this.clear("revoked");
    for (const [id, page] of this.pages) {
      if (page.lease.signal !== lease.signal) continue;
      if (!prepared?.has(id)) this.emit(page, { type: "revoked", preparation: null });
      this.remove(id, page);
    }
  }

  close(): void {
    this.clear("revoked");
    for (const [id, page] of this.pages) this.remove(id, page);
  }

  private page(pageId: string, lease: Lease): Page {
    lease.assertCurrent();
    const page = this.pages.get(pageId);
    if (!page || page.departed || page.lease.signal !== lease.signal) throw refused();
    page.lease.assertCurrent();
    return page;
  }
  private current(pageId: string, lease: Lease, id: string): Preparation {
    this.page(pageId, lease);
    const current = this.preparation;
    if (!current || current.id !== id || current.lease.signal !== lease.signal || !current.required.has(pageId)) throw refused();
    return current;
  }
  private emit(page: Page, event: AccountRefreshPageEvent): boolean {
    let delivered = true;
    for (const send of page.listeners) {
      try { send(event); } catch { page.listeners.delete(send); delivered = false; }
    }
    return delivered;
  }
  private broadcast(type: AccountRefreshPageEvent["type"]): void {
    const current = this.preparation;
    if (!current) return;
    const preparation = this.snapshot(current.lease);
    let delivered = true;
    for (const pageId of current.required) { const page = this.pages.get(pageId); if (page && !this.emit(page, { type, preparation })) delivered = false; }
    if (!delivered) this.clear("cancelled", "delivery-failed");
  }
  private clear(type: "cancelled" | "revoked", reason: string = type): void {
    const current = this.preparation;
    if (!current) return;
    // Invalidate the original OAuth attempt before any old page is allowed to resume editing.
    if (type === "cancelled" && current.committing) this.onCancel();
    clearTimeout(current.timer);
    this.preparation = null;
    diagnostics.publish({ event: type, reason, pageId: current.ownerPageId });
    for (const id of current.required) { const page = this.pages.get(id); if (page) this.emit(page, { type, reason, preparation: null }); }
    // Only a preparation that timed out may have waited on a page whose stream never came back. A connection-lost
    // cancellation keeps that page required for the immediate retry (a network blip must not skip its drafts):
    // the next start's `crashed()` window decides it once the stream has been gone long enough.
    if (type === "cancelled" && reason === "timeout") {
      for (const id of current.required) {
        const page = this.pages.get(id);
        if (page && page.subscribedAt !== undefined && page.listeners.size === 0) page.stale = true;
      }
    }
  }
  private remove(id: string, page: Page): void { page.lease.signal.removeEventListener("abort", page.abort); this.pages.delete(id); }
}
