import { createAccountService } from "./client.js";
import type { AccountCallControl, AccountEnvironmentConfig, AccountView } from "@molis-ai/molis-work-contracts/services/account";
import type { AccountSessionManager } from "./session-types.js";
import { assertAccountProviderCallback } from "./provider.js";
import { accountErrors } from "./errors.js";
import { isRecord } from "./operations.js";
import { createAuthenticationManagement } from "./authentication-management.js";
import { AuthenticationProtocol, assertAuthentication, authenticationDigest, authenticationView, newAuthentication, validAuthentication, type AuthenticationTransaction } from "./authentication-protocol.js";

export interface AccountAuthenticationOptions {
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
  readonly tokenTimeoutMs?: number;
}
/** Host-only credential protocol. All pending secrets are memory-only and expire on restart. */
export function createAccountAuthentication(config: AccountEnvironmentConfig, sessions: AccountSessionManager, fetcher?: typeof fetch, options?: AccountAuthenticationOptions) {
  const now = options?.now ?? Date.now;
  const requestTimeoutMs = options?.requestTimeoutMs;
  const tokenTimeoutMs = options?.tokenTimeoutMs;
  const pending = new Map<string, AuthenticationTransaction>(), protocol = new AuthenticationProtocol(config, sessions, fetcher, now, requestTimeoutMs, tokenTimeoutMs);
  const nativeCallbacks = new WeakSet<AuthenticationTransaction>();
  const callbackAttempt = (url: URL) => [...pending.values()].find(item => item.id === url.searchParams.get("transactionId"));
  let current: AuthenticationTransaction | undefined;
  const discard = (t: AuthenticationTransaction) => { t.status = "CANCELLED"; t.nextStep = "NONE"; t.operationProof = undefined; t.identityProof = undefined; t.reset = undefined; t.verification = undefined; };
  const remove = (handle: string) => { const old = pending.get(handle); pending.delete(handle); if (current === old) current = undefined; };
  const keep = (t: AuthenticationTransaction) => {
    for (const [key, old] of pending) if (Date.parse(old.expiresAt) <= now() || ["CANCELLED", "EXPIRED"].includes(old.status)) {
      discard(old);
      pending.delete(key);
      if (current === old) current = undefined;
    }
    // R8 L5: cap in-memory pending authentication transactions to prevent unbounded Host memory growth.
    if (pending.size >= 32) {
      for (const [key, old] of pending) {
        if (old.finished === true) {
          discard(old);
          pending.delete(key);
          if (current === old) current = undefined;
          if (pending.size < 32) break;
        }
      }
    }
    if (pending.size >= 32) throw accountErrors.conflict("Too many account verifications", { key: "workbench.account.error.too-many-verifications" });
    pending.set(t.handle, t);
  };
  const lookup = (handle: string, control: AccountCallControl) => {
    control.assertCurrent(); if (control.signal?.aborted) throw accountErrors.cancelled("Authentication request cancelled", { key: "common.error.cancelled" });
    const t = pending.get(handle);
    if (!t) throw accountErrors.not_found("Authentication transaction not found", { key: "workbench.account.error.restart-verification" });
    t.binding?.assertCurrent();
    if (!t.finished && !["CANCELLED", "EXPIRED"].includes(t.status) && Date.parse(t.expiresAt) <= now()) {
      discard(t); t.status = "EXPIRED"; if (t.attempt) sessions.cancelLogin(t.attempt);
    }
    return t;
  };
  const management = createAuthenticationManagement(config, sessions, { get: lookup, keep, discard, remove, now });
  async function exclusive<T>(handle: string, control: AccountCallControl, run: (t: AuthenticationTransaction) => Promise<T>) {
    const t = lookup(handle, control); assertAuthentication(t, now);
    if (t.busy) throw accountErrors.conflict("Authentication operation in progress", { key: "common.error.account-busy" }, { reason: "busy" });
    t.busy = true; try { return await run(t); } finally { t.busy = false; }
  }
  async function startLogin(input: unknown, control: AccountCallControl, password: boolean) {
    validAuthentication(password ? "ProductLoginPasswordRequest" : "ProductSendVerificationRequest", input);
    const attempt = sessions.beginLogin(control), t = newAuthentication("LOGIN", password ? "ACCOUNT_PASSWORD" : input.channel === "SMS" ? "PHONE_OTP" : "EMAIL_CODE", now);
    t.attempt = attempt;
    const guarded = { ...control, initiatorProofRef: t.handle, assertCurrent: () => { control.assertCurrent(); assertAuthentication(t, now); } };
    try {
      if (current) {
        discard(current);
        pending.delete(current.handle);
        current = undefined;
      }
      keep(t);
      current = t;
      const result = await protocol.service(t).invoke(password ? "loginPassword" : "sendLoginVerification", { body: {
        ...input, clientId: config.clientId, redirectUri: config.redirectAllowlist[0], state: t.state,
        codeChallenge: authenticationDigest(t.verifier), codeChallengeMethod: "S256", initiatorChallenge: authenticationDigest(t.proof),
      } }, guarded);
      if (!isRecord(result.data)) throw accountErrors.upstream_invalid("Invalid login response", { key: "common.error.upstream" });
      if (password) return await protocol.acceptLogin(t, result.data, guarded);
      t.id = String(result.data.verificationId); t.expiresAt = String(result.data.expiresAt); t.nextStep = "LOGIN_CODE";
      return { verificationId: t.handle, expiresAt: t.expiresAt, retryAfterSeconds: result.data.retryAfterSeconds };
    } catch (error) {
      sessions.cancelLogin(attempt);
      discard(t);
      pending.delete(t.handle);
      if (current === t) current = undefined;
      throw error;
    }
    finally { t.busy = false; }
  }
  return {
    async capabilities(control: AccountCallControl) {
      const service = createAccountService(config, { currentCredential: () => null, resolveSecret: async () => null, ...(fetcher ? { fetch: fetcher } : {}), now,
        ...(requestTimeoutMs === undefined ? {} : { requestTimeoutMs }) });
      return (await service.invoke("getLoginCapabilities", { query: { clientId: config.clientId } }, control)).data;
    },
    loginPassword: (input: unknown, control: AccountCallControl) => startLogin(input, control, true),
    sendVerification: (input: unknown, control: AccountCallControl) => startLogin(input, control, false),
    async loginCode(input: unknown, control: AccountCallControl) {
      validAuthentication("LoginCodeRequest", input);
      return exclusive(String(input.verificationId), control, async t => {
        if (t.purpose !== "LOGIN" || t.nextStep !== "LOGIN_CODE") throw accountErrors.forbidden("Verification is not for login", { key: "workbench.account.sign-was-not-completed-please-start-again" });
        const guarded = { ...control, initiatorProofRef: t.handle, assertCurrent: () => { control.assertCurrent(); assertAuthentication(t, now); } };
        const result = await protocol.service(t).invoke("loginCode", { body: { verificationId: t.id, code: input.code } }, guarded);
        if (!isRecord(result.data)) throw accountErrors.upstream_invalid("Invalid login response", { key: "common.error.upstream" });
        return protocol.acceptLogin(t, result.data, guarded);
      });
    },
    async create(input: unknown, control: AccountCallControl) {
      validAuthentication("ProductTransactionRequest", input);
      if (["BIND", "REPLACE"].includes(String(input.purpose))) return management.create(input, control);
      const attempt = sessions.beginLogin(control), t = newAuthentication(String(input.purpose), String(input.method), now);
      t.attempt = attempt;
      try {
        if (current) {
        discard(current);
        pending.delete(current.handle);
        current = undefined;
      }
        keep(t);
        current = t;
        const result = await protocol.service(t).invoke("createTransaction", { body: { clientId: config.clientId, redirectUri: config.redirectAllowlist[0], state: t.state,
          purpose: t.purpose, method: t.method, codeChallenge: authenticationDigest(t.verifier), codeChallengeMethod: "S256", initiatorChallenge: authenticationDigest(t.proof) } },
          { ...control, assertCurrent: () => { control.assertCurrent(); attempt.assertCurrent(); } });
        if (!isRecord(result.data)) throw accountErrors.upstream_invalid("Invalid authentication result", { key: "common.error.upstream" });
        t.id = String(result.data.transactionId); t.expiresAt = String(result.data.expiresAt); t.nextStep = String(result.data.nextStep); return authenticationView(t);
      } catch (error) {
      sessions.cancelLogin(attempt);
      discard(t);
      pending.delete(t.handle);
      if (current === t) current = undefined;
      throw error;
    } finally { t.busy = false; }
    },
    async reauthenticate(input: unknown, control: AccountCallControl) { validAuthentication("ProductReauthenticationRequest", input); return management.create(input, control, true); },
    mutate: management.mutate,
    async get(handle: string, control: AccountCallControl) { return authenticationView(lookup(handle, control)); },
    matchesCallback(url: URL, origin?: string): boolean {
      const t = callbackAttempt(url);
      if (!t || t.busy || t.finished) return false;
      try { assertAccountProviderCallback(config, url, origin, t); assertAuthentication(t, now); return true; }
      catch { return false; }
    },
    matchesNativeCallback(url: URL, origin?: string): boolean {
      const t = callbackAttempt(url);
      if (!t || !nativeCallbacks.has(t) || t.busy || t.finished) return false;
      try {
        assertAccountProviderCallback(config, url, origin, t);
        assertAuthentication(t, now);
        return true;
      } catch { return false; }
    },
    async callback(url: URL, origin: string | undefined, control: AccountCallControl): Promise<{ account: AccountView } | { operationReady: true } | { status: "CANCELLED" | "FAILED" }> {
      const t = callbackAttempt(url);
      assertAccountProviderCallback(config, url, origin, t);
      return exclusive(t.handle, control, async transaction => {
        await protocol.sync(transaction, control);
        const result = url.searchParams.get("result");
        if (result !== "VERIFIED") {
          if (transaction.status !== "CANCELLED") throw accountErrors.forbidden("Provider cancellation not confirmed", { key: "workbench.account.error.authorization-unconfirmed" });
          if (transaction.attempt) sessions.cancelLogin(transaction.attempt);
          return { status: result === "FAILED" ? "FAILED" : "CANCELLED" };
        }
        if (transaction.status !== "VERIFIED") throw accountErrors.forbidden("Provider verification not confirmed", { key: "workbench.account.error.authorization-unconfirmed" });
        return protocol.complete(transaction, control);
      });
    },
    async submit(handle: string, input: unknown, control: AccountCallControl, nativeCallback = false) {
      validAuthentication("ProductSubmitRequest", input);
      return exclusive(handle, control, async t => {
        const result = await protocol.submit(t, input, control);
        if (nativeCallback && input.step === "START_PROVIDER") {
          control.assertCurrent();
          assertAuthentication(t, now);
          nativeCallbacks.add(t);
        }
        return result;
      });
    },
    async resend(handle: string, control: AccountCallControl) { await exclusive(handle, control, t => protocol.send(t, control)); return authenticationView(lookup(handle, control)); },
    async cancel(handle: string, control: AccountCallControl) {
      const t = lookup(handle, control);
      if (t.finished || ["CANCELLED", "EXPIRED"].includes(t.status)) return authenticationView(t);
      discard(t); if (t.attempt) sessions.cancelLogin(t.attempt); return authenticationView(t);
    },
    async reset(input: unknown, control: AccountCallControl) {
      validAuthentication("ProductPasswordResetRequest", input);
      return exclusive(String(input.resetHandle), control, async t => {
        if (t.purpose !== "PASSWORD_RESET" || !t.reset || !t.attempt) throw accountErrors.conflict("Password reset is not ready", { key: "workbench.account.error.verify-before-reset" });
        const proof = t.reset; t.reset = undefined;
        const result = await protocol.service(t).invoke("resetPassword", { body: { transactionId: t.id, resetProof: proof, newPassword: input.newPassword } },
          { ...control, initiatorProofRef: t.handle, assertCurrent: () => { control.assertCurrent(); assertAuthentication(t, now); } });
        sessions.cancelLogin(t.attempt); t.finished = true; return result.data;
      });
    },
    close() { for (const t of pending.values()) {
      discard(t);
      if(t.attempt&&!t.finished)try{sessions.cancelLogin(t.attempt);}catch{ /* A consumed or superseded attempt is already fenced by its session owner. */ }
    } pending.clear(); current = undefined; },
  };
}
