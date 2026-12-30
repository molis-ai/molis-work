import { createHash, randomUUID } from "node:crypto";
import type {
  AccountCallControl,
  AccountCredentialReference,
  AccountEnvironmentConfig,
  AccountService,
  AccountView,
  SessionView,
  UserView,
} from "@molis-ai/molis-work-contracts/services/account";
import {
  IDEMPOTENCY_KEY_PATTERN,
  accountErrors,
  accountFail,
  centralAccountOperationForProduct,
  checkAccountControl,
  createAccountService,
  fetchLoginCapabilities,
  isRecord,
  parseAccountEnvironment,
} from "./client.js";
import {
  type AccountLoginAttempt,
  type AccountLogoutResult,
  type AccountLogoutScope,
  type AccountRefreshJob,
  type AccountRefreshWaiter,
  type AccountSessionManager,
  type AccountSessionManagerPorts,
  type AccountSessionState,
  type ActiveAccount,
  type LogoutReceipt,
  type SessionTokens,
  createRefreshJob,
  createSessionState,
  identifyAccountTokens,
  isSessionExpired,
  latestAccountSession,
  privateAccountRequest,
  raceWithControl,
  sameLogin,
  sessionTokens,
  validSession,
} from "./session-state.js";
import { validateNamed } from "./upstream/validate.js";

interface PendingLogin {
  readonly attempt: AccountLoginAttempt;
  readonly controller: AbortController;
  readonly epoch: number;
  used: boolean;
}
interface EndingLogin {
  readonly scope: AccountLogoutScope;
  readonly keyDigest: string;
  readonly snapshot?: ActiveAccount;
  readonly rotation?: AccountRefreshJob;
  promise?: Promise<AccountLogoutResult>;
}
interface SessionCtx {
  readonly config: AccountEnvironmentConfig;
  readonly state: AccountSessionState;
  readonly fetcher: typeof fetch;
  readonly now: () => number;
  readonly requestTimeoutMs: number | undefined;
  readonly tokenTimeoutMs: number | undefined;
  readonly lifetime: AbortController;
  readonly pending: Set<Promise<unknown>>;
  readonly attempts: WeakMap<AccountLoginAttempt, PendingLogin>;
  readonly client: AccountService;
  login?: PendingLogin;
  rotation?: AccountRefreshJob;
  ending?: EndingLogin;
}

const SENSITIVE_OPS = new Set([
  "createTransaction",
  "createReauthentication",
  "getTransaction",
  "createChallenge",
  "verifyChallenge",
  "verifyPassword",
  "completeTransaction",
  "startGoogle",
  "startGitHub",
  "bindMethod",
  "replaceMethod",
  "unlinkMethod",
  "changePassword",
]);

const readOnlyControl = <T extends AccountCallControl>(control: T): Omit<T, "beforeEffect"> => {
  if (control.beforeEffect === undefined) return control;
  const { beforeEffect: _ignored, ...rest } = control;
  return rest;
};
const errorCode = (error: unknown) => (isRecord(error) ? error.code : undefined);
const isOffline = (error: unknown) => ["account.unavailable", "account.timeout"].includes(String(errorCode(error)));
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const signOutKey = (ending: EndingLogin | undefined) =>
  !ending
    ? "workbench.account.error.sign-out-first"
    : ending.promise
      ? "workbench.account.error.signing-out"
      : "workbench.account.error.sign-out-incomplete";

const currentSaved = (ctx: SessionCtx): ActiveAccount | undefined => {
  if (ctx.ending) return undefined;
  const saved = ctx.state.load();
  return saved.state === "ACTIVE" ? saved : ctx.rotation?.base;
};

const credentialRef = (config: AccountEnvironmentConfig, saved: ActiveAccount): AccountCredentialReference => ({
  secretRef: "current-access",
  issuer: config.authOrigin,
  environmentId: config.environmentId,
  applicationId: config.applicationId,
  clientId: config.clientId,
  userId: saved.user.userId,
  sessionId: saved.tokens.session.loginSessionId,
});

function track<T>(ctx: SessionCtx, operation: Promise<T>): Promise<T> {
  ctx.pending.add(operation);
  void operation
    .finally(() => ctx.pending.delete(operation))
    .catch(() => {
      /* The original caller observes the rejection. */
    });
  return operation;
}

function guard(ctx: SessionCtx, control: AccountCallControl, epoch = ctx.state.epoch): AccountRefreshWaiter {
  const signal = AbortSignal.any([
    ctx.state.controller.signal,
    ctx.lifetime.signal,
    ...(control.signal ? [control.signal] : []),
  ]);
  return {
    signal,
    beforeEffect: control.beforeEffect,
    assertCurrent: () => {
      checkAccountControl(control);
      ctx.state.assertEpoch(epoch);
    },
    authority: () => {
      (control.authority ?? control.assertCurrent)();
      ctx.state.assertEpoch(epoch);
    },
  };
}

function checkEpoch(ctx: SessionCtx, epoch: number, control: AccountCallControl): AccountView | undefined {
  checkAccountControl(control);
  ctx.state.assertOpen();
  if (ctx.state.epoch === epoch) return undefined;
  if (ctx.state.load().state === "EXPIRED") return { state: "EXPIRED" };
  throw accountFail.changed();
}

/** Auth answers every ended login alike (401 SESSION_EXPIRED: past its time, revoked on another device, account disabled or deleted,
 * signed out everywhere). Only this computer's record tells them apart: refused at or after the login's own end time, it simply ran
 * out and its person stays; refused before it, someone ended it and the person leaves this computer's space (BLIND-10). */
function expire(ctx: SessionCtx, user: UserView, session: SessionView): void {
  const ranOut = isSessionExpired(session, ctx.now());
  ctx.state.invalidate();
  ctx.state.write(ranOut ? { state: "EXPIRED", user } : { state: "EXPIRED" });
}

function active(ctx: SessionCtx): ActiveAccount {
  const saved = ctx.state.load();
  if (ctx.ending || saved.state !== "ACTIVE") throw accountFail.loginRequired();
  if (isSessionExpired(saved.tokens.session, ctx.now())) {
    expire(ctx, saved.user, saved.tokens.session);
    throw accountFail.expired();
  }
  return saved;
}

async function rotate(ctx: SessionCtx, job: AccountRefreshJob, epoch: number): Promise<void> {
  ctx.state.write({ state: "REFRESHING", user: job.base.user, session: job.base.tokens.session });
  try {
    const result = await privateAccountRequest(
      ctx.config,
      ctx.fetcher,
      "exchangeToken",
      {
        body: { grantType: "refresh_token", clientId: ctx.config.clientId, refreshToken: job.base.tokens.refreshToken },
      },
      AbortSignal.any([ctx.state.controller.signal, job.controller.signal]),
      undefined,
      ctx.tokenTimeoutMs ?? ctx.requestTimeoutMs,
    );
    job.produced = sessionTokens(ctx.config, result.data);
    if (!sameLogin(job.base.tokens.session, job.produced.session)) {
      throw accountFail.forbidden("Account refresh changed its login");
    }
    ctx.state.assertEpoch(epoch);
    if (!job.authorized()) throw accountFail.cancelled("Account refresh has no authorized request");
    ctx.state.write({ state: "ACTIVE", user: job.base.user, tokens: job.produced });
  } catch (error) {
    if (
      !ctx.state.closed &&
      ctx.state.epoch === epoch &&
      errorCode(error) === "account.login_required" &&
      job.authorized()
    ) {
      expire(ctx, job.base.user, job.base.tokens.session);
    }
    throw error;
  }
}

async function refresh(ctx: SessionCtx, control: AccountRefreshWaiter): Promise<void> {
  if (ctx.rotation) return ctx.rotation.wait(control);
  checkAccountControl(control);
  const job = createRefreshJob(active(ctx));
  const epoch = ctx.state.epoch;
  ctx.rotation = job;
  job.promise = track(
    ctx,
    rotate(ctx, job, epoch).finally(() => {
      if (ctx.rotation === job) ctx.rotation = undefined;
    }),
  );
  return job.wait(control);
}

async function fresh(ctx: SessionCtx, control: AccountRefreshWaiter, rejectedToken?: string): Promise<ActiveAccount> {
  checkAccountControl(control);
  ctx.state.load();
  if (!ctx.rotation) {
    const current = active(ctx);
    if (
      current.tokens.accessToken !== rejectedToken &&
      Date.parse(current.tokens.accessExpiresAt) > ctx.now() + 30_000
    ) {
      return current;
    }
  }
  await refresh(ctx, control);
  checkAccountControl(control);
  return active(ctx);
}

async function verified(
  ctx: SessionCtx,
  control: AccountRefreshWaiter,
): Promise<Extract<AccountView, { state: "AUTHENTICATED" }>> {
  const readControl = readOnlyControl(control);
  await fresh(ctx, readControl);
  const accessBeforeRead = active(ctx).tokens.accessToken;
  let view: AccountView;
  try {
    view = await ctx.client.readSession(readControl);
  } catch (error) {
    if (errorCode(error) !== "account.login_required") throw error;
    // A delayed 401 may refer to the previous token after another reader already rotated it.
    if (!ctx.rotation && ctx.state.load().state !== "ACTIVE")
      throw accountFail.unavailable("Account refresh did not complete");
    if (ctx.rotation || active(ctx).tokens.accessToken === accessBeforeRead) await refresh(ctx, readControl);
    view = await ctx.client.readSession(readControl); // Exactly one read-only recovery; writes are never replayed.
  }
  checkAccountControl(control);
  if (view.state !== "AUTHENTICATED") throw accountFail.loginRequired();
  if (ctx.rotation) await ctx.rotation.wait(control);
  const current = active(ctx);
  if (!sameLogin(current.tokens.session, view.session))
    throw accountFail.forbidden("Account verification changed its login");
  const user = current.user.version > view.user.version ? current.user : view.user;
  const session = latestAccountSession(current.tokens.session, view.session);
  if (
    JSON.stringify(current.user) !== JSON.stringify(user) ||
    JSON.stringify(current.tokens.session) !== JSON.stringify(session)
  ) {
    ctx.state.write({ state: "ACTIVE", user, tokens: { ...current.tokens, session } });
  }
  return { ...view, user, session };
}

/**
 * After an uncertain refresh burned the single-use refresh token (UAS-09), durable storage holds no tokens (`OFFLINE` or idle `REFRESHING`).
 * While Auth stays unreachable, keep returning `OFFLINE_CACHED` with the cached person. Once Auth answers an unauthenticated read-only
 * reachability probe (`getLoginCapabilities`), never replay the consumed token; transition cleanly to `EXPIRED` while preserving `localOwner()`
 * (BLIND-10) so the UI reveals "Sign in again" and lets the person re-authenticate in place without signing out.
 */
async function recoverOffline(ctx: SessionCtx, user: UserView, control: AccountCallControl): Promise<AccountView> {
  const epoch = ctx.state.epoch;
  try {
    await fetchLoginCapabilities(
      ctx.config,
      ctx.fetcher,
      ctx.now,
      readOnlyControl(guard(ctx, control, epoch)),
      ctx.requestTimeoutMs,
    );
  } catch {
    return checkEpoch(ctx, epoch, control) ?? { state: "OFFLINE_CACHED", user };
  }
  const changed = checkEpoch(ctx, epoch, control);
  if (changed) return changed;
  ctx.state.invalidate();
  ctx.state.write({ state: "EXPIRED", user });
  return { state: "EXPIRED" };
}

async function revokeOnce(
  ctx: SessionCtx,
  scope: AccountLogoutScope,
  key: string,
  tokens: SessionTokens,
  accessToken?: string,
): Promise<boolean> {
  const result = await privateAccountRequest(
    ctx.config,
    ctx.fetcher,
    scope === "CURRENT_LOGIN" ? "logoutCurrent" : "logoutAll",
    {
      idempotencyKey: key,
      body: accessToken ? {} : { refreshProof: { clientId: ctx.config.clientId, refreshToken: tokens.refreshToken } },
    },
    ctx.lifetime.signal,
    accessToken,
    ctx.requestTimeoutMs,
  );
  return (
    isRecord(result.data) &&
    (scope === "ALL_MOLIS_PRODUCTS" || result.data.loginSessionId === tokens.session.loginSessionId)
  );
}

async function revoke(
  ctx: SessionCtx,
  scope: AccountLogoutScope,
  key: string,
  tokens: SessionTokens,
): Promise<boolean> {
  const access = Date.parse(tokens.accessExpiresAt) > ctx.now() ? tokens.accessToken : undefined;
  try {
    return await revokeOnce(ctx, scope, key, tokens, access);
  } catch (error) {
    if (!access || errorCode(error) !== "account.login_required") return false;
    try {
      return await revokeOnce(ctx, scope, key, tokens);
    } catch {
      return false;
    }
  }
}

async function finishLogout(ctx: SessionCtx, currentEnding: EndingLogin, key: string): Promise<AccountLogoutResult> {
  const epoch = ctx.state.epoch;
  const receipt: LogoutReceipt = {
    scope: currentEnding.scope,
    keyDigest: currentEnding.keyDigest,
    remoteRevocation: "UNCONFIRMED",
  };
  ctx.state.write({ state: "EMPTY", receipt });
  let confirmed = currentEnding.snapshot
    ? await revoke(ctx, currentEnding.scope, key, currentEnding.snapshot.tokens)
    : false;
  if (!confirmed && currentEnding.rotation) {
    await currentEnding.rotation.promise?.catch(() => undefined);
    if (currentEnding.rotation.produced)
      confirmed = await revoke(ctx, currentEnding.scope, key, currentEnding.rotation.produced);
  }
  ctx.state.assertEpoch(epoch);
  const remoteRevocation = confirmed ? "CONFIRMED" : "UNCONFIRMED";
  ctx.state.write({ state: "EMPTY", receipt: { ...receipt, remoteRevocation } });
  if (ctx.ending === currentEnding) ctx.ending = undefined;
  return { localCleared: true, remoteRevocation };
}

async function runReadSession(ctx: SessionCtx, control: AccountCallControl): Promise<AccountView> {
  checkAccountControl(control);
  const saved = ctx.state.load();
  if (ctx.ending || saved.state === "EMPTY") return { state: "ANONYMOUS" };
  if (saved.state === "EXPIRED") return { state: "EXPIRED" };
  if (saved.state === "OFFLINE" || (saved.state === "REFRESHING" && !ctx.rotation)) {
    if (saved.state === "REFRESHING" && isSessionExpired(saved.session, ctx.now())) {
      expire(ctx, saved.user, saved.session);
      return { state: "EXPIRED" };
    }
    return recoverOffline(ctx, saved.user, control);
  }
  const epoch = ctx.state.epoch;
  try {
    return await verified(ctx, guard(ctx, control, epoch));
  } catch (error) {
    const changed = checkEpoch(ctx, epoch, control);
    if (changed) return changed;
    const latest = ctx.state.load();
    const fallbackUser = latest.state !== "EMPTY" && latest.user ? latest.user : saved.user;
    if (errorCode(error) === "account.login_required") {
      const session =
        latest.state === "ACTIVE"
          ? latest.tokens.session
          : latest.state === "REFRESHING"
            ? latest.session
            : saved.state === "ACTIVE"
              ? saved.tokens.session
              : saved.session;
      expire(ctx, fallbackUser, session);
      return { state: "EXPIRED" };
    }
    if (isOffline(error)) return { state: "OFFLINE_CACHED", user: fallbackUser };
    throw error;
  }
}

async function runCompleteLogin(
  ctx: SessionCtx,
  attempt: AccountLoginAttempt,
  tokenSet: unknown,
  control: AccountCallControl,
): Promise<AccountView> {
  // Only a real attempt may claim issued material, once. Keep this identity after cancellation for cleanup.
  const pendingLogin = ctx.attempts.get(attempt);
  if (!pendingLogin || pendingLogin.used) {
    throw accountErrors.invalid_request("Account login attempt is not available", {
      key: "workbench.account.error.login-ended",
    });
  }
  pendingLogin.used = true;
  const issued = sessionTokens(ctx.config, tokenSet);
  try {
    checkAccountControl(control);
    if (ctx.login !== pendingLogin) {
      throw accountErrors.invalid_request("Account login attempt is not available", {
        key: "workbench.account.error.login-ended",
      });
    }
    attempt.assertCurrent();
    const identity = await identifyAccountTokens(
      ctx.config,
      ctx.fetcher,
      issued,
      AbortSignal.any([attempt.signal, ...(control.signal ? [control.signal] : [])]),
      ctx.requestTimeoutMs,
    );
    checkAccountControl(control);
    attempt.assertCurrent();
    if (
      isSessionExpired(identity.tokens.session, ctx.now()) ||
      Date.parse(identity.tokens.accessExpiresAt) <= ctx.now()
    ) {
      throw accountFail.expired();
    }
    const view = {
      state: "AUTHENTICATED" as const,
      user: identity.user,
      session: identity.tokens.session,
      capabilities: identity.capabilities,
    };
    if (!validateNamed("AccountView", view)) throw accountFail.upstream("Invalid account view");
    ctx.state.write({ state: "ACTIVE", tokens: identity.tokens, user: identity.user });
    ctx.login = undefined;
    return view as Extract<AccountView, { state: "AUTHENTICATED" }>;
  } catch (error) {
    // Revoke only this issued login. A newer attempt that adopted the same login must remain untouched.
    const current = ctx.state.closed ? undefined : ctx.state.load();
    const adopted =
      current?.state === "ACTIVE"
        ? current.tokens.session
        : current?.state === "REFRESHING"
          ? current.session
          : undefined;
    if (adopted?.loginSessionId !== issued.session.loginSessionId)
      await revoke(ctx, "CURRENT_LOGIN", randomUUID(), issued);
    throw error;
  }
}

async function runLogout(
  ctx: SessionCtx,
  scope: AccountLogoutScope,
  idempotencyKey: string,
  control: AccountCallControl,
): Promise<AccountLogoutResult> {
  if (!validateNamed("ProductLogoutRequest", { scope }) || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw accountFail.invalid("Invalid account logout request");
  }
  checkAccountControl(control);
  const saved = ctx.state.load();
  const keyDigest = digest(idempotencyKey);
  if (
    !ctx.ending &&
    saved.state === "EMPTY" &&
    saved.receipt?.scope === scope &&
    saved.receipt.keyDigest === keyDigest
  ) {
    return { localCleared: true, remoteRevocation: saved.receipt.remoteRevocation };
  }
  if (ctx.ending) {
    if (ctx.ending.scope !== scope || ctx.ending.keyDigest !== keyDigest) {
      throw accountErrors.conflict(
        "Account logout is already in progress",
        { key: signOutKey(ctx.ending) },
        { reason: "busy" },
      );
    }
  } else {
    ctx.ending = {
      scope,
      keyDigest,
      snapshot: saved.state === "ACTIVE" ? saved : ctx.rotation?.base,
      rotation: ctx.rotation,
    };
    ctx.login?.controller.abort();
    ctx.login = undefined;
    ctx.state.invalidate();
  }
  const currentEnding = ctx.ending;
  if (!currentEnding.promise) {
    currentEnding.promise = finishLogout(ctx, currentEnding, idempotencyKey).catch((error) => {
      currentEnding.promise = undefined;
      throw error;
    });
  }
  return raceWithControl(currentEnding.promise, control);
}

async function runInvoke(
  ctx: SessionCtx,
  operationId: string,
  input: Parameters<AccountSessionManager["invoke"]>[1],
  control: AccountCallControl,
) {
  const product =
    operationId === "updateProfile"
      ? "productUpdateProfile"
      : operationId === "listLoginMethods"
        ? "productListLoginMethods"
        : `product_${operationId}`;
  if (centralAccountOperationForProduct(product) !== operationId)
    throw accountFail.invalid("Unknown account management operation");
  checkAccountControl(control);
  ctx.state.load();
  const guarded = guard(ctx, control);
  await verified(ctx, guarded);
  return ctx.client.invoke(operationId, input, guarded);
}

async function runAuthentication(ctx: SessionCtx, control: AccountCallControl) {
  checkAccountControl(control);
  ctx.state.load();
  const bound = guard(ctx, control);
  await verified(ctx, bound);
  const timeoutOpt = ctx.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: ctx.requestTimeoutMs };
  return {
    signal: bound.signal!,
    assertCurrent: bound.assertCurrent,
    invoke: (
      id: string,
      input: Parameters<AccountSessionManager["invoke"]>[1],
      request: AccountCallControl,
      proof?: { reference: string; value: string },
    ) =>
      track(
        ctx,
        (async () => {
          if (!SENSITIVE_OPS.has(id)) throw accountFail.invalid("Unknown sensitive account operation");
          const guarded = guard(ctx, {
            ...request,
            assertCurrent: () => {
              bound.assertCurrent();
              request.assertCurrent();
            },
          });
          await verified(ctx, guarded);
          const scoped = createAccountService(ctx.config, {
            currentCredential: () => {
              const saved = currentSaved(ctx);
              return saved ? credentialRef(ctx.config, saved) : null;
            },
            resolveSecret: async (ref) =>
              ref === "current-access"
                ? (currentSaved(ctx)?.tokens.accessToken ?? null)
                : !ctx.ending && proof?.reference === ref
                  ? proof.value
                  : null,
            fetch: ctx.fetcher,
            now: ctx.now,
            ...timeoutOpt,
          });
          return scoped.invoke(id, input, { ...guarded, ...(proof ? { initiatorProofRef: proof.reference } : {}) });
        })(),
      ),
  };
}

async function runActivity(ctx: SessionCtx, input: unknown, control: AccountCallControl): Promise<SessionView> {
  if (!validateNamed("ActivityRequest", input)) throw accountFail.invalid("Invalid account activity");
  checkAccountControl(control);
  ctx.state.load();
  const guarded = guard(ctx, control);
  await verified(ctx, guarded);
  const response = await ctx.client.invoke("recordActivity", { body: input }, guarded);
  checkAccountControl(guarded);
  if (!validSession(ctx.config, response.data)) throw accountFail.upstream("Invalid account activity result");
  const current = active(ctx);
  if (!sameLogin(current.tokens.session, response.data))
    throw accountFail.forbidden("Account activity changed its login");
  const session = latestAccountSession(current.tokens.session, response.data);
  if (session !== current.tokens.session) {
    ctx.state.write({ state: "ACTIVE", user: current.user, tokens: { ...current.tokens, session } });
  }
  return response.data;
}

function runBeginLogin(ctx: SessionCtx, control: AccountCallControl): AccountLoginAttempt {
  checkAccountControl(control);
  const saved = ctx.state.load();
  if (ctx.ending || ctx.rotation || saved.state === "ACTIVE") {
    throw accountErrors.conflict("End the current login before starting another", { key: signOutKey(ctx.ending) });
  }
  ctx.login?.controller.abort();
  ctx.state.invalidate();
  const epoch = ctx.state.epoch;
  const controller = new AbortController();
  const attempt: AccountLoginAttempt = Object.freeze({
    id: randomUUID(),
    signal: AbortSignal.any([
      controller.signal,
      ctx.state.controller.signal,
      ...(control.signal ? [control.signal] : []),
    ]),
    assertCurrent: () => {
      checkAccountControl(control);
      ctx.state.assertEpoch(epoch);
      if (ctx.login?.attempt !== attempt || controller.signal.aborted)
        throw accountFail.cancelled("Account login attempt ended");
    },
  });
  ctx.login = { attempt, controller, epoch, used: false };
  ctx.attempts.set(attempt, ctx.login);
  return attempt;
}

export function createAccountSessionManager(
  rawConfig: AccountEnvironmentConfig,
  ports: AccountSessionManagerPorts,
): AccountSessionManager {
  const config = parseAccountEnvironment(rawConfig);
  const fetcher = ports.fetch ?? fetch;
  const now = ports.now ?? Date.now;
  const timeoutOpt = ports.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: ports.requestTimeoutMs };
  const ctx: SessionCtx = {
    config,
    state: createSessionState(config, ports.storage),
    fetcher,
    now,
    requestTimeoutMs: ports.requestTimeoutMs,
    tokenTimeoutMs: ports.tokenTimeoutMs,
    lifetime: new AbortController(),
    pending: new Set(),
    attempts: new WeakMap(),
    client: createAccountService(config, {
      currentCredential: () => {
        const saved = currentSaved(ctx);
        return saved ? credentialRef(config, saved) : null;
      },
      resolveSecret: async (ref) => (ref === "current-access" ? (currentSaved(ctx)?.tokens.accessToken ?? null) : null),
      fetch: fetcher,
      now,
      ...timeoutOpt,
    }),
  };

  return {
    async accessToken(control, rejectedToken) {
      checkAccountControl(control);
      ctx.state.load(); // Restore the durable epoch before binding this request to it.
      const guarded = guard(ctx, control);
      const current = await fresh(ctx, guarded, rejectedToken);
      checkAccountControl(guarded);
      return current.tokens.accessToken;
    },
    localOwner() {
      const saved = ctx.state.load();
      return saved.state === "EMPTY" || !saved.user ? null : structuredClone(saved.user);
    },
    readSession: (control) => track(ctx, runReadSession(ctx, control)),
    invoke: (operationId, input, control) => track(ctx, runInvoke(ctx, operationId, input, control)),
    authentication: (control) => runAuthentication(ctx, control),
    activity: (input, control) => track(ctx, runActivity(ctx, input, control)),
    beginLogin: (control) => runBeginLogin(ctx, control),
    completeLogin: (attempt, tokenSet, control) => track(ctx, runCompleteLogin(ctx, attempt, tokenSet, control)),
    cancelLogin(attempt) {
      ctx.state.assertOpen();
      if (ctx.login?.attempt !== attempt) {
        throw accountErrors.invalid_request("Account login attempt is not available", {
          key: "workbench.account.error.login-ended",
        });
      }
      ctx.login.controller.abort();
      ctx.login = undefined;
      ctx.state.invalidate();
    },
    logout: (scope, idempotencyKey, control) => track(ctx, runLogout(ctx, scope, idempotencyKey, control)),
    async close() {
      if (!ctx.state.closed) {
        ctx.login?.controller.abort();
        ctx.login = undefined;
        ctx.state.close();
        ctx.lifetime.abort();
      }
      await Promise.allSettled([...ctx.pending]);
    },
  };
}
