import { createHash, randomUUID } from "node:crypto";
import type { AccountCallControl, AccountCredentialReference, AccountEnvelope, AccountEnvironmentConfig, AccountOperationInput, AccountService, AccountView, SessionView, UserView } from "@molis-ai/molis-work-contracts/services/account";
import { createAccountService } from "./client.js";
import { parseAccountEnvironment } from "./config.js";
import { accountErrors } from "./errors.js";
import { IDEMPOTENCY_KEY_PATTERN, centralAccountOperationForProduct, isRecord } from "./operations.js";
import { AccountSessionState, checkAccountControl, sessionTokens, validSession } from "./session-state.js";
import { identifyAccountTokens, latestAccountSession, privateAccountRequest, sameLogin } from "./session-protocol.js";
import { AccountRefreshJob } from "./session-refresh.js";
import { validateNamed } from "./tolerant-validate.js";
import type { AccountLoginAttempt, AccountLogoutResult, AccountLogoutScope, AccountSessionManager, AccountSessionManagerPorts, ActiveAccount, LogoutReceipt, SessionTokens } from "./session-types.js";

interface PendingLogin { readonly attempt: AccountLoginAttempt; readonly controller: AbortController; readonly epoch: number; used: boolean }
interface EndingLogin { readonly scope: AccountLogoutScope; readonly keyDigest: string; readonly snapshot?: ActiveAccount; readonly rotation?: AccountRefreshJob; readonly participants: Set<AccountCallControl>; promise?: Promise<AccountLogoutResult> }
const readOnlyControl = (control: AccountCallControl): AccountCallControl => {
  if (control.beforeEffect === undefined) return control;
  const { beforeEffect: _ignored, ...rest } = control;
  return rest;
};
const code = (error: unknown) => isRecord(error) ? error.code : undefined;
const offline = (error: unknown) => ["account.unavailable", "account.timeout"].includes(String(code(error)));
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const signOutKey = (ending: EndingLogin | undefined) => !ending ? "workbench.account.error.sign-out-first"
  : ending.promise ? "workbench.account.error.signing-out" : "workbench.account.error.sign-out-incomplete";

export function createAccountSessionManager(config: AccountEnvironmentConfig, ports: AccountSessionManagerPorts): AccountSessionManager {
  return new HostAccountSessions(parseAccountEnvironment(config), ports);
}

class HostAccountSessions implements AccountSessionManager {
  private readonly state: AccountSessionState;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number | undefined;
  private readonly tokenTimeoutMs: number | undefined;
  private readonly lifetime = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly attempts = new WeakMap<AccountLoginAttempt, PendingLogin>();
  private login?: PendingLogin;
  private rotation?: AccountRefreshJob;
  private ending?: EndingLogin;
  private readonly client: AccountService;
  constructor(private readonly config: AccountEnvironmentConfig, ports: AccountSessionManagerPorts) {
    this.state = new AccountSessionState(config, ports.storage); this.fetcher = ports.fetch ?? fetch; this.now = ports.now ?? Date.now;
    this.requestTimeoutMs = ports.requestTimeoutMs; this.tokenTimeoutMs = ports.tokenTimeoutMs;
    this.client = createAccountService(config, {
      currentCredential: () => {
        const current = this.state.load(), saved = current.state === "ACTIVE" ? current : this.rotation?.base;
        if (this.ending || !saved) return null;
        return { secretRef: "current-access", issuer: config.authOrigin, environmentId: config.environmentId, applicationId: config.applicationId,
          clientId: config.clientId, userId: saved.user.userId, sessionId: saved.tokens.session.loginSessionId } satisfies AccountCredentialReference;
      },
      resolveSecret: async reference => {
        const current = this.state.load(), saved = current.state === "ACTIVE" ? current : this.rotation?.base;
        return reference === "current-access" && !this.ending && saved ? saved.tokens.accessToken : null;
      }, fetch: this.fetcher, now: this.now, ...(this.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: this.requestTimeoutMs }),
    });
  }
  async accessToken(control: AccountCallControl, rejectedToken?: string): Promise<string> {
    checkAccountControl(control);
    this.state.load(); // Restore the durable epoch before binding this request to it.
    const guarded = this.guard(control);
    const active = await this.fresh(guarded, rejectedToken);
    checkAccountControl(guarded);
    return active.tokens.accessToken;
  }
  private track<T>(operation: () => Promise<T>): Promise<T> {
    const pending = operation(); this.pending.add(pending);
    void pending.finally(() => this.pending.delete(pending)).catch(() => { /* The original caller observes the rejection. */ });
    return pending;
  }
  private guard(control: AccountCallControl, epoch = this.state.epoch): AccountCallControl {
    const signal = AbortSignal.any([this.state.controller.signal, this.lifetime.signal, ...(control.signal ? [control.signal] : [])]);
    return { signal, beforeEffect: control.beforeEffect, assertCurrent: () => { checkAccountControl(control); this.state.assertEpoch(epoch); } };
  }
  /** Auth answers every ended login alike (401 SESSION_EXPIRED: past its time, revoked on another device, account disabled or deleted,
   * signed out everywhere). Only this computer's record tells them apart: refused at or after the login's own end time, it simply ran
   * out and its person stays; refused before it, someone ended it and the person leaves this computer's space (BLIND-10). */
  private expire(user: UserView, session: SessionView): void {
    const ranOut = Math.min(Date.parse(session.idleExpiresAt), Date.parse(session.absoluteExpiresAt)) <= this.now();
    this.state.invalidate(); this.state.write(ranOut ? { state: "EXPIRED", user } : { state: "EXPIRED" });
  }
  private active(): ActiveAccount {
    const saved = this.state.load();
    if (this.ending || saved.state !== "ACTIVE") throw accountErrors.login_required("Account login is required", { key: "workbench.account.error.sign-in-required" });
    if (Math.min(Date.parse(saved.tokens.session.idleExpiresAt), Date.parse(saved.tokens.session.absoluteExpiresAt)) <= this.now()) {
      this.expire(saved.user, saved.tokens.session); throw accountErrors.login_required("Account session has expired", { key: "common.error.account-session-expired" });
    }
    return saved;
  }
  private async refresh(control: AccountCallControl): Promise<void> {
    if (this.rotation) return this.rotation.wait(control);
    const base = this.active(), job = new AccountRefreshJob(base), epoch = this.state.epoch;
    job.participants.add(control); this.rotation = job;
    job.promise = this.rotate(job, epoch).finally(() => { if (this.rotation === job) this.rotation = undefined; });
    void job.promise.catch(() => { /* Every waiter and close() separately observe this owned task. */ });
    this.pending.add(job.promise); void job.promise.finally(() => this.pending.delete(job.promise)).catch(() => undefined);
    return job.wait(control);
  }
  private async rotate(job: AccountRefreshJob, epoch: number): Promise<void> {
    job.assertParticipant(); this.state.assertEpoch(epoch);
    this.state.write({ state: "REFRESHING", user: job.base.user, session: job.base.tokens.session });
    try {
      const result = await privateAccountRequest(this.config, this.fetcher, "exchangeToken", {
        body: { grantType: "refresh_token", clientId: this.config.clientId, refreshToken: job.base.tokens.refreshToken },
      }, AbortSignal.any([this.state.controller.signal, job.controller.signal]), undefined, this.tokenTimeoutMs ?? this.requestTimeoutMs);
      job.produced = sessionTokens(this.config, result.data);
      if (!sameLogin(job.base.tokens.session, job.produced.session)) throw accountErrors.forbidden("Account refresh changed its login", { key: "common.error.forbidden" });
      this.state.assertEpoch(epoch); job.assertParticipant();
      this.state.write({ state: "ACTIVE", user: job.base.user, tokens: job.produced });
    } catch (error) {
      if (!this.state.closed && this.state.epoch === epoch && code(error) === "account.login_required" && job.hasActiveParticipant()) {
        this.expire(job.base.user, job.base.tokens.session);
      }
      throw error;
    }
  }
  private async fresh(control: AccountCallControl, rejectedToken?: string): Promise<ActiveAccount> {
    checkAccountControl(control); this.state.load();
    if (!this.rotation) {
      const active = this.active();
      if (active.tokens.accessToken !== rejectedToken && Date.parse(active.tokens.accessExpiresAt) > this.now() + 30_000)
        return active;
    }
    await this.refresh(control);
    checkAccountControl(control);
    return this.active();
  }
  private async verified(control: AccountCallControl): Promise<Extract<AccountView, { state: "AUTHENTICATED" }>> {
    const readControl = readOnlyControl(control);
    await this.fresh(readControl);
    const accessBeforeRead = this.active().tokens.accessToken;
    let view: AccountView;
    try { view = await this.client.readSession(readControl); }
    catch (error) {
      if (code(error) !== "account.login_required") throw error;
      // A delayed 401 may refer to the previous token after another reader already rotated it.
      if (!this.rotation && this.state.load().state !== "ACTIVE") throw accountErrors.unavailable("Account refresh did not complete", { key: "common.error.unavailable" });
      if (this.rotation || this.active().tokens.accessToken === accessBeforeRead) await this.refresh(readControl);
      view = await this.client.readSession(readControl); // Exactly one read-only recovery; writes are never replayed.
    }
    checkAccountControl(control);
    if (view.state !== "AUTHENTICATED") throw accountErrors.login_required("Account login is required", { key: "workbench.account.error.sign-in-required" });
    if (this.rotation) await this.rotation.wait(control);
    const active = this.active();
    if (!sameLogin(active.tokens.session, view.session)) throw accountErrors.forbidden("Account verification changed its login", { key: "common.error.forbidden" });
    const user = active.user.version > view.user.version ? active.user : view.user;
    const session = latestAccountSession(active.tokens.session, view.session);
    if (JSON.stringify(active.user) !== JSON.stringify(user) || JSON.stringify(active.tokens.session) !== JSON.stringify(session))
      this.state.write({ state: "ACTIVE", user, tokens: { ...active.tokens, session } });
    return { ...view, user, session };
  }
  localOwner(): UserView | null {
    const saved = this.state.load();
    return saved.state === "EMPTY" || !saved.user ? null : structuredClone(saved.user);
  }
  /**
   * After an uncertain refresh burned the single-use refresh token (UAS-09), durable storage holds no tokens (`OFFLINE` or idle `REFRESHING`).
   * While Auth stays unreachable, keep returning `OFFLINE_CACHED` with the cached person. Once Auth answers an unauthenticated read-only
   * reachability probe (`getLoginCapabilities`), never replay the consumed token; transition cleanly to `EXPIRED` while preserving `localOwner()`
   * (BLIND-10) so the UI reveals "Sign in again" and lets the person re-authenticate in place without signing out.
   */
  private async recoverOffline(user: UserView, control: AccountCallControl): Promise<AccountView> {
    const epoch = this.state.epoch, guarded = this.guard(control, epoch);
    const probe = createAccountService(this.config, { currentCredential: () => null, resolveSecret: async () => null, fetch: this.fetcher, now: this.now,
      ...(this.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: this.requestTimeoutMs }) });
    try {
      await probe.invoke("getLoginCapabilities", { query: { clientId: this.config.clientId } }, readOnlyControl(guarded));
    } catch {
      checkAccountControl(control); this.state.assertOpen();
      if (this.state.epoch !== epoch) {
        if (this.state.load().state === "EXPIRED") return { state: "EXPIRED" };
        throw accountErrors.conflict("Current account changed during the operation", { key: "workbench.account.account-state-changed-go-back-reload-before-continuing" }, { reason: "changed" });
      }
      return { state: "OFFLINE_CACHED", user };
    }
    checkAccountControl(control); this.state.assertOpen();
    if (this.state.epoch !== epoch) {
      if (this.state.load().state === "EXPIRED") return { state: "EXPIRED" };
      throw accountErrors.conflict("Current account changed during the operation", { key: "workbench.account.account-state-changed-go-back-reload-before-continuing" }, { reason: "changed" });
    }
    this.state.invalidate();
    this.state.write({ state: "EXPIRED", user });
    return { state: "EXPIRED" };
  }
  readSession(control: AccountCallControl): Promise<AccountView> {
    return this.track(async () => {
      checkAccountControl(control); const saved = this.state.load();
      if (this.ending || saved.state === "EMPTY") return { state: "ANONYMOUS" };
      if (saved.state === "EXPIRED") return { state: "EXPIRED" };
      if (saved.state === "OFFLINE" || (saved.state === "REFRESHING" && !this.rotation)) {
        if (saved.state === "REFRESHING"
          && Math.min(Date.parse(saved.session.idleExpiresAt), Date.parse(saved.session.absoluteExpiresAt)) <= this.now()) {
          this.expire(saved.user, saved.session);
          return { state: "EXPIRED" };
        }
        return this.recoverOffline(saved.user, control);
      }
      const epoch = this.state.epoch, guarded = this.guard(control, epoch);
      try { return await this.verified(guarded); }
      catch (error) {
        checkAccountControl(control); this.state.assertOpen();
        if (this.state.epoch !== epoch) {
          if (this.state.load().state === "EXPIRED") return { state: "EXPIRED" };
          throw accountErrors.conflict("Current account changed during the operation", { key: "workbench.account.account-state-changed-go-back-reload-before-continuing" }, { reason: "changed" });
        }
        const latest = this.state.load();
        if (code(error) === "account.login_required") {
          const user = latest.state !== "EMPTY" && latest.user ? latest.user : saved.user;
          const session = latest.state === "ACTIVE" ? latest.tokens.session
            : latest.state === "REFRESHING" ? latest.session
            : saved.state === "ACTIVE" ? saved.tokens.session : saved.session;
          this.expire(user, session);
          return { state: "EXPIRED" };
        }
        if (offline(error)) return { state: "OFFLINE_CACHED", user: latest.state !== "EMPTY" && latest.user ? latest.user : saved.user };
        throw error;
      }
    });
  }
  invoke(operationId: string, input: AccountOperationInput, control: AccountCallControl): Promise<AccountEnvelope> {
    return this.track(async () => {
      const product = operationId === "updateProfile" ? "productUpdateProfile" : operationId === "listLoginMethods" ? "productListLoginMethods" : `product_${operationId}`;
      if (centralAccountOperationForProduct(product) !== operationId) throw accountErrors.invalid_request("Unknown account management operation", { key: "common.error.invalid" });
      checkAccountControl(control); this.state.load(); const guarded = this.guard(control);
      await this.verified(guarded);
      return this.client.invoke(operationId, input, guarded);
    });
  }
  async authentication(control: AccountCallControl) {
    checkAccountControl(control); this.state.load(); const bound = this.guard(control);
    await this.verified(bound);
    return { signal: bound.signal!, assertCurrent: bound.assertCurrent, invoke: (id: string, input: AccountOperationInput, request: AccountCallControl, proof?: { reference: string; value: string }) => this.track(async () => {
      if (!["createTransaction", "createReauthentication", "getTransaction", "createChallenge", "verifyChallenge", "verifyPassword", "completeTransaction", "startGoogle", "startGitHub", "bindMethod", "replaceMethod", "unlinkMethod", "changePassword"].includes(id)) throw accountErrors.invalid_request("Unknown sensitive account operation", { key: "common.error.invalid" });
      const guarded = this.guard({ ...request, assertCurrent: () => { bound.assertCurrent(); request.assertCurrent(); } });
      await this.verified(guarded);
      const currentSaved = (): ActiveAccount | undefined => {
        if (this.ending) return undefined;
        const current = this.state.load();
        return current.state === "ACTIVE" ? current : this.rotation?.base;
      };
      const client = createAccountService(this.config, {
        currentCredential: () => {
          const saved = currentSaved();
          if (!saved) return null;
          return { secretRef: "current-access", issuer: this.config.authOrigin, environmentId: this.config.environmentId, applicationId: this.config.applicationId, clientId: this.config.clientId, userId: saved.user.userId, sessionId: saved.tokens.session.loginSessionId };
        },
        resolveSecret: async ref => {
          if (ref === "current-access") return currentSaved()?.tokens.accessToken ?? null;
          return !this.ending && proof?.reference === ref ? proof.value : null;
        }, fetch: this.fetcher, now: this.now, ...(this.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: this.requestTimeoutMs }),
      });
      return client.invoke(id, input, { ...guarded, ...(proof ? { initiatorProofRef: proof.reference } : {}) });
    }) };
  }
  activity(input: unknown, control: AccountCallControl): Promise<SessionView> {
    return this.track(async () => {
      if (!validateNamed("ActivityRequest", input)) throw accountErrors.invalid_request("Invalid account activity", { key: "common.error.invalid" });
      checkAccountControl(control); this.state.load(); const guarded = this.guard(control);
      await this.verified(guarded);
      const response = await this.client.invoke("recordActivity", { body: input }, guarded);
      checkAccountControl(guarded);
      if (!validSession(this.config, response.data)) throw accountErrors.upstream_invalid("Invalid account activity result", { key: "common.error.upstream" });
      const active = this.active();
      if (!sameLogin(active.tokens.session, response.data)) throw accountErrors.forbidden("Account activity changed its login", { key: "common.error.forbidden" });
      const session = latestAccountSession(active.tokens.session, response.data);
      if (session !== active.tokens.session)
        this.state.write({ state: "ACTIVE", user: active.user, tokens: { ...active.tokens, session } });
      return response.data;
    });
  }
  beginLogin(control: AccountCallControl): AccountLoginAttempt {
    checkAccountControl(control); const saved = this.state.load();
    if (this.ending || this.rotation || saved.state === "ACTIVE") throw accountErrors.conflict("End the current login before starting another", { key: signOutKey(this.ending) });
    this.login?.controller.abort(); this.state.invalidate();
    const epoch = this.state.epoch, controller = new AbortController();
    const attempt: AccountLoginAttempt = Object.freeze({ id: randomUUID(), signal: AbortSignal.any([controller.signal, this.state.controller.signal, ...(control.signal ? [control.signal] : [])]),
      assertCurrent: () => { checkAccountControl(control); this.state.assertEpoch(epoch); if (this.login?.attempt !== attempt || controller.signal.aborted) throw accountErrors.cancelled("Account login attempt ended", { key: "common.error.cancelled" }); } });
    this.login = { attempt, controller, epoch, used: false }; this.attempts.set(attempt, this.login); return attempt;
  }
  completeLogin(attempt: AccountLoginAttempt, tokenSet: unknown, control: AccountCallControl): Promise<AccountView> {
    return this.track(async () => {
      // Only a real attempt may claim issued material, once. Keep this identity after cancellation for cleanup.
      const login = this.attempts.get(attempt);
      if (!login || login.used) throw accountErrors.invalid_request("Account login attempt is not available", { key: "workbench.account.error.login-ended" });
      login.used = true;
      const issued = sessionTokens(this.config, tokenSet);
      try {
        checkAccountControl(control);
        if (this.login !== login) throw accountErrors.invalid_request("Account login attempt is not available", { key: "workbench.account.error.login-ended" });
        attempt.assertCurrent();
        const identity = await identifyAccountTokens(this.config, this.fetcher, issued, AbortSignal.any([attempt.signal, ...(control.signal ? [control.signal] : [])]), this.requestTimeoutMs);
        checkAccountControl(control); attempt.assertCurrent();
        if (Math.min(Date.parse(identity.tokens.session.idleExpiresAt), Date.parse(identity.tokens.session.absoluteExpiresAt), Date.parse(identity.tokens.accessExpiresAt)) <= this.now())
          throw accountErrors.login_required("Account session has expired", { key: "common.error.account-session-expired" });
        const view = { state: "AUTHENTICATED" as const, user: identity.user, session: identity.tokens.session, capabilities: identity.capabilities };
        if (!validateNamed("AccountView", view)) throw accountErrors.upstream_invalid("Invalid account view", { key: "common.error.upstream" });
        this.state.write({ state: "ACTIVE", tokens: identity.tokens, user: identity.user }); this.login = undefined;
        return view as Extract<AccountView, { state: "AUTHENTICATED" }>;
      } catch (error) {
        // Revoke only this issued login. A newer attempt that adopted the same login must remain untouched.
        const current = this.state.closed ? undefined : this.state.load();
        const adoptedSession = current?.state === "ACTIVE" ? current.tokens.session : current?.state === "REFRESHING" ? current.session : undefined;
        if (adoptedSession?.loginSessionId !== issued.session.loginSessionId) await this.revoke("CURRENT_LOGIN", randomUUID(), issued);
        throw error;
      }
    });
  }
  cancelLogin(attempt: AccountLoginAttempt): void {
    this.state.assertOpen();
    if (this.login?.attempt !== attempt) throw accountErrors.invalid_request("Account login attempt is not available", { key: "workbench.account.error.login-ended" });
    this.login.controller.abort(); this.login = undefined; this.state.invalidate();
  }
  logout(scope: AccountLogoutScope, idempotencyKey: string, control: AccountCallControl): Promise<AccountLogoutResult> {
    return this.track(async () => {
      if (!validateNamed("ProductLogoutRequest", { scope }) || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) throw accountErrors.invalid_request("Invalid account logout request", { key: "common.error.invalid" });
      checkAccountControl(control); const saved = this.state.load(), keyDigest = digest(idempotencyKey);
      if (!this.ending && saved.state === "EMPTY" && saved.receipt?.scope === scope && saved.receipt.keyDigest === keyDigest) return { localCleared: true, remoteRevocation: saved.receipt.remoteRevocation };
      if (this.ending) {
        if (this.ending.scope !== scope || this.ending.keyDigest !== keyDigest) throw accountErrors.conflict("Account logout is already in progress", { key: signOutKey(this.ending) }, { reason: "busy" });
      } else {
        this.ending = { scope, keyDigest, snapshot: saved.state === "ACTIVE" ? saved : this.rotation?.base, rotation: this.rotation, participants: new Set() };
        this.login?.controller.abort(); this.login = undefined; this.state.invalidate();
      }
      const ending = this.ending;
      if (!ending.promise) ending.promise = this.finishLogout(ending, idempotencyKey).catch(error => { ending.promise = undefined; throw error; });
      return this.waitLogout(ending, control);
    });
  }
  private async waitLogout(ending: EndingLogin, control: AccountCallControl): Promise<AccountLogoutResult> {
    checkAccountControl(control);
    const promise = ending.promise!;
    ending.participants.add(control);
    let stop: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
      stop = () => reject(accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" }));
      control.signal?.addEventListener("abort", stop, { once: true });
    });
    try {
      const result = await Promise.race([promise, cancelled]);
      checkAccountControl(control);
      return result;
    } finally {
      ending.participants.delete(control);
      if (stop) control.signal?.removeEventListener("abort", stop);
    }
  }
  private async finishLogout(ending: EndingLogin, key: string): Promise<AccountLogoutResult> {
    const epoch = this.state.epoch;
    const receipt: LogoutReceipt = { scope: ending.scope, keyDigest: ending.keyDigest, remoteRevocation: "UNCONFIRMED" };
    this.state.write({ state: "EMPTY", receipt });
    let confirmed = false;
    if (ending.snapshot) confirmed = await this.revoke(ending.scope, key, ending.snapshot.tokens);
    if (!confirmed && ending.rotation) {
      await ending.rotation.promise.catch(() => undefined);
      if (ending.rotation.produced) confirmed = await this.revoke(ending.scope, key, ending.rotation.produced);
    }
    this.state.assertEpoch(epoch);
    const remoteRevocation = confirmed ? "CONFIRMED" : "UNCONFIRMED";
    this.state.write({ state: "EMPTY", receipt: { ...receipt, remoteRevocation } });
    if (this.ending === ending) this.ending = undefined;
    return { localCleared: true, remoteRevocation };
  }
  private async revoke(scope: AccountLogoutScope, key: string, tokens: SessionTokens): Promise<boolean> {
    const operation = scope === "CURRENT_LOGIN" ? "logoutCurrent" : "logoutAll";
    const access = Date.parse(tokens.accessExpiresAt) > this.now() ? tokens.accessToken : undefined;
    try {
      const result = await privateAccountRequest(this.config, this.fetcher, operation, { idempotencyKey: key,
        body: access ? {} : { refreshProof: { clientId: this.config.clientId, refreshToken: tokens.refreshToken } } }, this.lifetime.signal, access, this.requestTimeoutMs);
      return isRecord(result.data) && (scope === "ALL_MOLIS_PRODUCTS" || result.data.loginSessionId === tokens.session.loginSessionId);
    } catch (error) {
      if (!access || code(error) !== "account.login_required") return false;
      try {
        const result = await privateAccountRequest(this.config, this.fetcher, operation, { idempotencyKey: key,
          body: { refreshProof: { clientId: this.config.clientId, refreshToken: tokens.refreshToken } } }, this.lifetime.signal, undefined, this.requestTimeoutMs);
        return isRecord(result.data) && (scope === "ALL_MOLIS_PRODUCTS" || result.data.loginSessionId === tokens.session.loginSessionId);
      } catch { return false; }
    }
  }
  async close(): Promise<void> {
    if (!this.state.closed) { this.login?.controller.abort(); this.login = undefined; this.state.close(); this.lifetime.abort(); }
    await Promise.allSettled([...this.pending]);
  }
}
