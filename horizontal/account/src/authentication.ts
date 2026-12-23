import type {
  AccountCallControl,
  AccountEnvironmentConfig,
  AccountView,
} from "@molis-ai/molis-work-contracts/services/account";
import {
  type AuthenticationTransaction,
  assertAccountProviderCallback,
  assertAuthentication,
  authenticationDigest,
  authenticationView,
  createAuthenticationProtocol,
  newAuthentication,
  validAuthentication,
} from "./authentication-protocol.js";
import { IDEMPOTENCY_KEY_PATTERN, accountErrors, accountFail, fetchLoginCapabilities, isRecord } from "./client.js";
import type { AccountSessionManager } from "./session-state.js";

export interface AccountAuthenticationOptions {
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
  readonly tokenTimeoutMs?: number;
}

const MUTATION_META = {
  bind: { reauthOp: "BIND_METHOD", invokeOp: "bindMethod" },
  replace: { reauthOp: "REPLACE_METHOD", invokeOp: "replaceMethod" },
  unlink: { reauthOp: "UNLINK_METHOD", invokeOp: "unlinkMethod" },
  password: { reauthOp: "CHANGE_PASSWORD", invokeOp: "changePassword" },
} as const;

interface AuthCtx {
  readonly config: AccountEnvironmentConfig;
  readonly sessions: AccountSessionManager;
  readonly fetcher?: typeof fetch;
  readonly now: () => number;
  readonly requestTimeoutMs?: number;
  readonly pending: Map<string, AuthenticationTransaction>;
  readonly nativeCallbacks: WeakSet<AuthenticationTransaction>;
  readonly completed: WeakMap<AuthenticationTransaction, AccountView>;
  readonly listeners: WeakMap<AuthenticationTransaction, Set<() => void>>;
  readonly protocol: ReturnType<typeof createAuthenticationProtocol>;
  current?: AuthenticationTransaction;
}

const discard = (t: AuthenticationTransaction) => {
  t.status = "CANCELLED";
  t.nextStep = "NONE";
  t.operationProof = undefined;
  t.identityProof = undefined;
  t.reset = undefined;
  t.verification = undefined;
};

const notify = (ctx: AuthCtx, t: AuthenticationTransaction) => {
  for (const wake of ctx.listeners.get(t) ?? []) wake();
};

const evict = (ctx: AuthCtx, t: AuthenticationTransaction) => {
  notify(ctx, t);
  discard(t);
  ctx.pending.delete(t.handle);
  if (ctx.current === t) ctx.current = undefined;
};

const callbackAttempt = (ctx: AuthCtx, url: URL) =>
  [...ctx.pending.values()].find((item) => item.id === url.searchParams.get("transactionId"));

const baseBody = (config: AccountEnvironmentConfig, t: AuthenticationTransaction) => ({
  clientId: config.clientId,
  redirectUri: config.redirectAllowlist[0],
  state: t.state,
  codeChallenge: authenticationDigest(t.verifier),
  codeChallengeMethod: "S256",
  initiatorChallenge: authenticationDigest(t.proof),
});

const guardedProofControl = (ctx: AuthCtx, t: AuthenticationTransaction, control: AccountCallControl) => ({
  ...control,
  initiatorProofRef: t.handle,
  assertCurrent: () => {
    control.assertCurrent();
    assertAuthentication(t, ctx.now);
  },
});

function keepTransaction(ctx: AuthCtx, t: AuthenticationTransaction): void {
  for (const old of [...ctx.pending.values()]) {
    if (Date.parse(old.expiresAt) <= ctx.now() || ["CANCELLED", "EXPIRED"].includes(old.status)) evict(ctx, old);
  }
  // R8 L5: cap in-memory pending authentication transactions to prevent unbounded Host memory growth.
  if (ctx.pending.size >= 32) {
    for (const old of [...ctx.pending.values()]) {
      if (old.finished === true) {
        evict(ctx, old);
        if (ctx.pending.size < 32) break;
      }
    }
  }
  if (ctx.pending.size >= 32) {
    throw accountErrors.conflict("Too many account verifications", {
      key: "workbench.account.error.too-many-verifications",
    });
  }
  ctx.pending.set(t.handle, t);
}

function lookupTransaction(ctx: AuthCtx, handle: string, control: AccountCallControl): AuthenticationTransaction {
  control.assertCurrent();
  if (control.signal?.aborted) throw accountFail.cancelled("Authentication request cancelled");
  const t = ctx.pending.get(handle);
  if (!t)
    throw accountErrors.not_found("Authentication transaction not found", {
      key: "workbench.account.error.restart-verification",
    });
  t.binding?.assertCurrent();
  if (!t.finished && !["CANCELLED", "EXPIRED"].includes(t.status) && Date.parse(t.expiresAt) <= ctx.now()) {
    discard(t);
    t.status = "EXPIRED";
    if (t.attempt) ctx.sessions.cancelLogin(t.attempt);
  }
  return t;
}

async function exclusive<T>(
  ctx: AuthCtx,
  handle: string,
  control: AccountCallControl,
  run: (t: AuthenticationTransaction) => Promise<T>,
): Promise<T> {
  const t = lookupTransaction(ctx, handle, control);
  assertAuthentication(t, ctx.now);
  if (t.busy) throw accountFail.busy();
  t.busy = true;
  try {
    return await run(t);
  } finally {
    t.busy = false;
  }
}

async function runNewAttempt<T>(
  ctx: AuthCtx,
  purpose: string,
  method: string,
  control: AccountCallControl,
  execute: (t: AuthenticationTransaction, attempt: NonNullable<AuthenticationTransaction["attempt"]>) => Promise<T>,
): Promise<T> {
  const attempt = ctx.sessions.beginLogin(control);
  const t = newAuthentication(purpose, method, ctx.now);
  t.attempt = attempt;
  try {
    if (ctx.current) evict(ctx, ctx.current);
    keepTransaction(ctx, t);
    ctx.current = t;
    return await execute(t, attempt);
  } catch (error) {
    ctx.sessions.cancelLogin(attempt);
    evict(ctx, t);
    throw error;
  } finally {
    t.busy = false;
  }
}

async function startLogin(ctx: AuthCtx, input: unknown, control: AccountCallControl, password: boolean) {
  validAuthentication(password ? "ProductLoginPasswordRequest" : "ProductSendVerificationRequest", input);
  const method = password ? "ACCOUNT_PASSWORD" : input.channel === "SMS" ? "PHONE_OTP" : "EMAIL_CODE";
  return runNewAttempt(ctx, "LOGIN", method, control, async (t) => {
    const guarded = guardedProofControl(ctx, t, control);
    const result = await ctx.protocol
      .service(t)
      .invoke(
        password ? "loginPassword" : "sendLoginVerification",
        { body: { ...input, ...baseBody(ctx.config, t) } },
        guarded,
      );
    if (!isRecord(result.data)) throw accountFail.upstream("Invalid login response");
    if (password) return await ctx.protocol.acceptLogin(t, result.data, guarded);
    t.id = String(result.data.verificationId);
    t.expiresAt = String(result.data.expiresAt);
    t.nextStep = "LOGIN_CODE";
    return { verificationId: t.handle, expiresAt: t.expiresAt, retryAfterSeconds: result.data.retryAfterSeconds };
  });
}

async function createManagement(
  ctx: AuthCtx,
  input: Record<string, unknown>,
  control: AccountCallControl,
  reauth = false,
) {
  const parent = reauth ? undefined : lookupTransaction(ctx, String(input.reauthHandle), control);
  if (parent) {
    assertAuthentication(parent, ctx.now);
    const type = input.method === "EMAIL_CODE" ? "EMAIL" : input.method === "PHONE_OTP" ? "PHONE" : input.method;
    if (
      !parent.operationProof ||
      parent.purpose !== "REAUTH" ||
      (input.purpose === "BIND"
        ? parent.operation !== "BIND_METHOD" || parent.target?.method !== type
        : parent.operation !== "REPLACE_METHOD" || parent.target?.bindingId !== input.bindingId)
    ) {
      throw accountErrors.forbidden("Verification does not match this operation", {
        key: "workbench.account.verify-current-account-again",
      });
    }
  }
  const binding = await ctx.sessions.authentication(control);
  const t = newAuthentication(reauth ? "REAUTH" : String(input.purpose), String(input.method), ctx.now);
  Object.assign(t, {
    binding,
    parent,
    ...(reauth ? { operation: input.operation, target: input.target } : { bindingId: input.bindingId }),
  });
  keepTransaction(ctx, t);
  try {
    const data = (
      await binding.invoke(
        reauth ? "createReauthentication" : "createTransaction",
        {
          body: {
            ...baseBody(ctx.config, t),
            method: t.method,
            ...(reauth
              ? {
                  operation: input.operation,
                  target: input.target,
                  ...(input.useSession === undefined ? {} : { useSession: input.useSession }),
                }
              : { purpose: input.purpose, ...(input.purpose === "REPLACE" ? { bindingId: input.bindingId } : {}) }),
          },
        },
        {
          ...control,
          assertCurrent: () => {
            control.assertCurrent();
            assertAuthentication(t, ctx.now);
          },
        },
      )
    ).data;
    if (!isRecord(data)) throw accountFail.upstream("Invalid authentication result");
    t.id = String(data.transactionId);
    t.expiresAt = String(data.expiresAt);
    t.nextStep = String(data.nextStep);
    return authenticationView(t);
  } catch (error) {
    evict(ctx, t);
    throw error;
  } finally {
    t.busy = false;
  }
}

async function mutateMethod(
  ctx: AuthCtx,
  action: keyof typeof MUTATION_META,
  input: unknown,
  key: string,
  control: AccountCallControl,
  bindingId?: string,
) {
  validAuthentication(
    action === "password"
      ? "ProductPasswordChangeRequest"
      : action === "unlink"
        ? "ProductUnlinkRequest"
        : "ProductBindRequest",
    input,
  );
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) throw accountFail.invalid("Invalid idempotency key");
  if (bindingId !== undefined && !/^[a-zA-Z0-9_-]{1,128}$/u.test(bindingId))
    throw accountFail.invalid("Invalid login method");
  const t = lookupTransaction(ctx, String(input.reauthHandle), control);
  assertAuthentication(t, ctx.now);
  const fingerprint = authenticationDigest(JSON.stringify({ action, bindingId, input }));
  if (t.busy) throw accountFail.busy();
  if (t.receipt) {
    if (t.receipt.key !== key || t.receipt.digest !== fingerprint)
      throw accountFail.conflict("Authentication receipt does not match");
    return t.receipt.result;
  }
  const meta = MUTATION_META[action];
  if (
    !t.binding ||
    !t.operationProof ||
    t.purpose !== "REAUTH" ||
    t.operation !== meta.reauthOp ||
    (bindingId && t.target?.bindingId !== bindingId)
  ) {
    throw accountErrors.forbidden("Verification does not match this operation", {
      key: "workbench.account.verify-current-account-again",
    });
  }
  const identity =
    "identityHandle" in input ? lookupTransaction(ctx, String(input.identityHandle), control) : undefined;
  if (identity) {
    assertAuthentication(identity, ctx.now);
    if (
      identity.busy ||
      !identity.identityProof ||
      identity.parent !== t ||
      identity.purpose !== (action === "bind" ? "BIND" : "REPLACE") ||
      identity.bindingId !== bindingId
    ) {
      throw accountErrors.forbidden("New identity verification does not match", {
        key: "workbench.account.error.verify-new-method",
      });
    }
  }
  t.busy = true;
  if (identity) identity.busy = true;
  try {
    const result = await t.binding.invoke(
      meta.invokeOp,
      {
        ...(bindingId ? { params: { bindingId } } : {}),
        idempotencyKey: key,
        body: {
          operationProof: t.operationProof,
          expectedVersion: input.expectedVersion,
          ...(identity ? { newIdentityProof: identity.identityProof } : {}),
          ...(action === "password" ? { newPassword: input.newPassword } : {}),
        },
      },
      {
        ...control,
        assertCurrent: () => {
          control.assertCurrent();
          assertAuthentication(t, ctx.now);
          if (identity) assertAuthentication(identity, ctx.now);
        },
      },
    );
    t.operationProof = undefined;
    if (identity) {
      identity.identityProof = undefined;
      identity.finished = true;
    }
    t.finished = true;
    t.receipt = { key, digest: fingerprint, result: result.data };
    return result.data;
  } finally {
    t.busy = false;
    if (identity) identity.busy = false;
  }
}

function matchCallback(ctx: AuthCtx, url: URL, origin: string | undefined, nativeOnly: boolean): boolean {
  const t = callbackAttempt(ctx, url);
  if (!t || (nativeOnly && !ctx.nativeCallbacks.has(t)) || t.busy || t.finished) return false;
  try {
    assertAccountProviderCallback(ctx.config, url, origin, t);
    assertAuthentication(t, ctx.now);
    return true;
  } catch {
    return false;
  }
}

async function runLoginCode(ctx: AuthCtx, input: unknown, control: AccountCallControl) {
  validAuthentication("LoginCodeRequest", input);
  return exclusive(ctx, String(input.verificationId), control, async (t) => {
    if (t.purpose !== "LOGIN" || t.nextStep !== "LOGIN_CODE") {
      throw accountErrors.forbidden("Verification is not for login", {
        key: "workbench.account.sign-was-not-completed-please-start-again",
      });
    }
    const guarded = guardedProofControl(ctx, t, control);
    const result = await ctx.protocol
      .service(t)
      .invoke("loginCode", { body: { verificationId: t.id, code: input.code } }, guarded);
    if (!isRecord(result.data)) throw accountFail.upstream("Invalid login response");
    return ctx.protocol.acceptLogin(t, result.data, guarded);
  });
}

async function runCreateTransaction(ctx: AuthCtx, input: unknown, control: AccountCallControl) {
  validAuthentication("ProductTransactionRequest", input);
  if (["BIND", "REPLACE"].includes(String(input.purpose))) return createManagement(ctx, input, control);
  return runNewAttempt(ctx, String(input.purpose), String(input.method), control, async (t, attempt) => {
    const result = await ctx.protocol.service(t).invoke(
      "createTransaction",
      { body: { ...baseBody(ctx.config, t), purpose: t.purpose, method: t.method } },
      {
        ...control,
        assertCurrent: () => {
          control.assertCurrent();
          attempt.assertCurrent();
        },
      },
    );
    if (!isRecord(result.data)) throw accountFail.upstream("Invalid authentication result");
    t.id = String(result.data.transactionId);
    t.expiresAt = String(result.data.expiresAt);
    t.nextStep = String(result.data.nextStep);
    return authenticationView(t);
  });
}

async function runCallback(
  ctx: AuthCtx,
  url: URL,
  origin: string | undefined,
  control: AccountCallControl,
  adopt?: (view: AccountView, handle: string) => Promise<AccountView>,
): Promise<{ account: AccountView } | { operationReady: true } | { status: "CANCELLED" | "FAILED" }> {
  const t = callbackAttempt(ctx, url);
  assertAccountProviderCallback(ctx.config, url, origin, t);
  return exclusive(ctx, t.handle, control, async (transaction) => {
    await ctx.protocol.sync(transaction, control);
    const result = url.searchParams.get("result");
    if (result !== "VERIFIED") {
      if (transaction.status !== "CANCELLED") {
        throw accountErrors.forbidden("Provider cancellation not confirmed", {
          key: "workbench.account.error.authorization-unconfirmed",
        });
      }
      if (transaction.attempt) ctx.sessions.cancelLogin(transaction.attempt);
      return { status: result === "FAILED" ? "FAILED" as const : "CANCELLED" as const };
    }
    if (transaction.status !== "VERIFIED") {
      throw accountErrors.forbidden("Provider verification not confirmed", {
        key: "workbench.account.error.authorization-unconfirmed",
      });
    }
    const completed = await ctx.protocol.complete(transaction, control);
    if ("account" in completed) {
      const account = adopt ? await adopt(completed.account, transaction.handle) : completed.account;
      control.assertCurrent();
      ctx.completed.set(transaction, account);
      return { account };
    }
    return completed;
  }).finally(() => notify(ctx, t));
}

async function runResetPassword(ctx: AuthCtx, input: unknown, control: AccountCallControl) {
  validAuthentication("ProductPasswordResetRequest", input);
  return exclusive(ctx, String(input.resetHandle), control, async (t) => {
    if (t.purpose !== "PASSWORD_RESET" || !t.reset || !t.attempt) {
      throw accountErrors.conflict("Password reset is not ready", {
        key: "workbench.account.error.verify-before-reset",
      });
    }
    const proof = t.reset;
    t.reset = undefined;
    const result = await ctx.protocol
      .service(t)
      .invoke(
        "resetPassword",
        { body: { transactionId: t.id, resetProof: proof, newPassword: input.newPassword } },
        guardedProofControl(ctx, t, control),
      );
    ctx.sessions.cancelLogin(t.attempt);
    t.finished = true;
    return result.data;
  });
}

/** Host-only credential protocol. All pending secrets are memory-only and expire on restart. */
export function createAccountAuthentication(
  config: AccountEnvironmentConfig,
  sessions: AccountSessionManager,
  fetcher?: typeof fetch,
  options?: AccountAuthenticationOptions,
) {
  const now = options?.now ?? Date.now;
  const ctx: AuthCtx = {
    config,
    sessions,
    fetcher,
    now,
    requestTimeoutMs: options?.requestTimeoutMs,
    pending: new Map(),
    nativeCallbacks: new WeakSet(),
    completed: new WeakMap(),
    listeners: new WeakMap(),
    protocol: createAuthenticationProtocol(
      config,
      sessions,
      fetcher,
      now,
      options?.requestTimeoutMs,
      options?.tokenTimeoutMs,
    ),
  };
  return {
    capabilities: (control: AccountCallControl) =>
      fetchLoginCapabilities(config, fetcher ?? globalThis.fetch, now, control, options?.requestTimeoutMs),
    loginPassword: (input: unknown, control: AccountCallControl) => startLogin(ctx, input, control, true),
    sendVerification: (input: unknown, control: AccountCallControl) => startLogin(ctx, input, control, false),
    loginCode: (input: unknown, control: AccountCallControl) => runLoginCode(ctx, input, control),
    create: (input: unknown, control: AccountCallControl) => runCreateTransaction(ctx, input, control),
    async reauthenticate(input: unknown, control: AccountCallControl) {
      validAuthentication("ProductReauthenticationRequest", input);
      return createManagement(ctx, input, control, true);
    },
    mutate: (
      action: keyof typeof MUTATION_META,
      input: unknown,
      key: string,
      control: AccountCallControl,
      bindingId?: string,
    ) => mutateMethod(ctx, action, input, key, control, bindingId),
    async get(handle: string, control: AccountCallControl, wait = false): Promise<ReturnType<typeof authenticationView> & { account?: AccountView }> {
      const t = lookupTransaction(ctx, handle, control);
      if (wait && !t.finished && t.nextStep === "WAIT_PROVIDER") {
        await new Promise<void>(resolve => {
          const queue = ctx.listeners.get(t) ?? new Set<() => void>();
          ctx.listeners.set(t, queue);
          const wake = () => {
            clearTimeout(timer);
            queue.delete(wake);
            control.signal?.removeEventListener("abort", wake);
            resolve();
          };
          const timer = setTimeout(wake, Math.min(15_000, Math.max(0, Date.parse(t.expiresAt) - now())));
          queue.add(wake);
          control.signal?.addEventListener("abort", wake, { once: true });
        });
      }
      const view = authenticationView(lookupTransaction(ctx, handle, control));
      const account = ctx.completed.get(t);
      if (view.status === "CONSUMED" && account?.state === "AUTHENTICATED" &&
          sessions.localOwner()?.userId === account.user.userId && Date.parse(t.expiresAt) > now()) {
        return { ...view, account };
      }
      return t.busy && t.purpose === "LOGIN" && !account ? { ...view, status: "PENDING" } : view;
    },
    matchesCallback: (url: URL, origin?: string) => matchCallback(ctx, url, origin, false),
    matchesNativeCallback: (url: URL, origin?: string) => matchCallback(ctx, url, origin, true),
    callback: (url: URL, origin: string | undefined, control: AccountCallControl, adopt?: (view: AccountView, handle: string) => Promise<AccountView>) =>
      runCallback(ctx, url, origin, control, adopt),
    async submit(handle: string, input: unknown, control: AccountCallControl, nativeCallback = false) {
      validAuthentication("ProductSubmitRequest", input);
      return exclusive(ctx, handle, control, async (t) => {
        const result = await ctx.protocol.submit(t, input, control);
        if (nativeCallback && input.step === "START_PROVIDER") {
          control.assertCurrent();
          assertAuthentication(t, now);
          ctx.nativeCallbacks.add(t);
        }
        return result;
      });
    },
    async resend(handle: string, control: AccountCallControl) {
      await exclusive(ctx, handle, control, (t) => ctx.protocol.send(t, control));
      return authenticationView(lookupTransaction(ctx, handle, control));
    },
    async cancel(handle: string, control: AccountCallControl) {
      const t = lookupTransaction(ctx, handle, control);
      if (t.finished || ["CANCELLED", "EXPIRED"].includes(t.status)) return authenticationView(t);
      discard(t);
      notify(ctx, t);
      if (t.attempt) sessions.cancelLogin(t.attempt);
      return authenticationView(t);
    },
    reset: (input: unknown, control: AccountCallControl) => runResetPassword(ctx, input, control),
    close() {
      for (const t of ctx.pending.values()) {
        notify(ctx, t);
        discard(t);
        if (t.attempt && !t.finished) {
          try {
            sessions.cancelLogin(t.attempt);
          } catch {
            /* A consumed or superseded attempt is already fenced by its session owner. */
          }
        }
      }
      ctx.pending.clear();
      ctx.current = undefined;
    },
  };
}
