import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  AccountCallControl,
  AccountEnvironmentConfig,
  AccountOperationInput,
  AccountView,
} from "@molis-ai/molis-work-contracts/services/account";
import { accountErrors, accountFail, createAccountService, isRecord } from "./client.js";
import type { AccountAuthenticationSession, AccountLoginAttempt, AccountSessionManager } from "./session-state.js";
import { validateNamed } from "./upstream/validate.js";

export interface AuthenticationTransaction {
  handle: string;
  id: string;
  purpose: string;
  method: string;
  state: string;
  proof: string;
  verifier: string;
  expiresAt: string;
  status: string;
  nextStep: string;
  busy: boolean;
  finished?: boolean;
  address?: string;
  attempt?: AccountLoginAttempt;
  binding?: AccountAuthenticationSession;
  parent?: AuthenticationTransaction;
  operation?: string;
  target?: Record<string, unknown>;
  bindingId?: string;
  challenge?: { handle: string; id: string };
  verification?: string;
  reset?: string;
  operationProof?: string;
  identityProof?: string;
  receipt?: { digest: string; key: string; result: unknown };
}

export function accountProviderStartUrl(config: AccountEnvironmentConfig, method: string, input: unknown): string {
  const url = new URL(String(input));
  if (
    url.origin !== config.authOrigin ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== `/api/v1/auth/external/${method.toLowerCase()}/browser-start` ||
    [...url.searchParams.keys()].join() !== "ticket" ||
    !url.searchParams.get("ticket")
  ) {
    throw accountFail.upstream("Invalid provider start URL");
  }
  return url.href;
}

interface ProviderAttempt {
  id: string;
  state: string;
  purpose: string;
  method: string;
  nextStep: string;
}

export function assertAccountProviderCallback<T extends ProviderAttempt>(
  config: AccountEnvironmentConfig,
  url: URL,
  origin: string | undefined,
  attempt: T | undefined,
): asserts attempt is T {
  const params = url.searchParams;
  if (
    url.origin + url.pathname !== config.redirectAllowlist[0] ||
    url.hash ||
    url.username ||
    url.password ||
    (origin !== undefined && origin !== config.authOrigin && origin !== config.productOrigin) ||
    [...params.keys()].sort().join() !== "result,state,transactionId" ||
    !["VERIFIED", "CANCELLED", "FAILED"].includes(params.get("result") ?? "") ||
    !attempt ||
    attempt.id !== params.get("transactionId") ||
    attempt.state !== params.get("state") ||
    !["LOGIN", "REAUTH", "BIND", "REPLACE"].includes(attempt.purpose) ||
    !["GOOGLE", "GITHUB"].includes(attempt.method) ||
    attempt.nextStep !== "WAIT_PROVIDER"
  ) {
    throw accountFail.forbidden("Invalid account callback");
  }
}

const secret = () => randomBytes(32).toString("base64url");
export const authenticationDigest = (value: string) => createHash("sha256").update(value).digest("base64url");
export const authenticationView = (t: AuthenticationTransaction) => ({
  handle: t.handle,
  status: t.status === "CONSUMED" && t.purpose === "LOGIN" && !t.finished ? "PENDING" : t.status,
  nextStep: t.status === "CONSUMED" && t.purpose === "LOGIN" && !t.finished ? "WAIT_PROVIDER" : t.nextStep,
  expiresAt: t.expiresAt,
});

export function validAuthentication(name: string, value: unknown): asserts value is Record<string, unknown> {
  if (!validateNamed(name, value) || !isRecord(value)) throw accountFail.invalid("Invalid authentication input");
}

export function newAuthentication(
  purpose: string,
  method: string,
  now: () => number = Date.now,
): AuthenticationTransaction {
  return {
    handle: randomUUID(),
    id: "",
    purpose,
    method,
    state: secret(),
    proof: secret(),
    verifier: secret(),
    expiresAt: new Date(now() + 600_000).toISOString(),
    status: "PENDING",
    nextStep: "NONE",
    busy: true,
  };
}

export function assertAuthentication(t: AuthenticationTransaction, now: () => number = Date.now): void {
  t.binding?.assertCurrent();
  t.attempt?.assertCurrent();
  if (["CANCELLED", "EXPIRED"].includes(t.status) || Date.parse(t.expiresAt) <= now()) throw accountFail.restart();
  if (t.parent) assertAuthentication(t.parent, now);
}

interface ProtocolCtx {
  readonly config: AccountEnvironmentConfig;
  readonly sessions: AccountSessionManager;
  readonly fetcher?: typeof fetch;
  readonly now: () => number;
  readonly requestTimeoutMs?: number;
  readonly tokenTimeoutMs?: number;
}

function protocolService(ctx: ProtocolCtx, t: AuthenticationTransaction, timeoutMs = ctx.requestTimeoutMs) {
  return createAccountService(ctx.config, {
    currentCredential: () => null,
    resolveSecret: async (ref) => (ref === t.handle ? t.proof : null),
    ...(ctx.fetcher ? { fetch: ctx.fetcher } : {}),
    now: ctx.now,
    ...(timeoutMs === undefined ? {} : { requestTimeoutMs: timeoutMs }),
  });
}

export function authenticationCheck(ctx: Pick<ProtocolCtx, "now">, t: AuthenticationTransaction, control: AccountCallControl, identity?: AuthenticationTransaction) {
  return () => {
    control.assertCurrent();
    assertAuthentication(t, ctx.now);
    if (identity) assertAuthentication(identity, ctx.now);
  };
}

async function protocolCall(
  ctx: ProtocolCtx,
  t: AuthenticationTransaction,
  operation: string,
  body: unknown,
  control: AccountCallControl,
  challengeId?: string,
) {
  assertAuthentication(t, ctx.now);
  if (!["PENDING", "VERIFIED"].includes(t.status)) throw accountFail.restart();
  const input: AccountOperationInput = {
    params: { transactionId: t.id, ...(challengeId ? { challengeId } : {}) },
    ...(body === undefined ? {} : { body }),
  };
  const guarded = { ...control, assertCurrent: authenticationCheck(ctx, t, control) };
  const reply = t.binding
    ? await t.binding.invoke(operation, input, guarded, { reference: t.handle, value: t.proof })
    : await protocolService(ctx, t).invoke(operation, input, { ...guarded, initiatorProofRef: t.handle });
  if (!isRecord(reply.data)) throw accountFail.upstream("Invalid authentication result");
  return reply.data;
}

async function protocolSync(ctx: ProtocolCtx, t: AuthenticationTransaction, control: AccountCallControl) {
  const data = await protocolCall(ctx, t, "getTransaction", undefined, control);
  t.status = String(data.status);
  t.nextStep = String(data.nextStep);
  return authenticationView(t);
}

async function protocolSend(ctx: ProtocolCtx, t: AuthenticationTransaction, control: AccountCallControl) {
  if (!t.address || t.status !== "PENDING" || t.verification) {
    throw accountErrors.invalid_request("Challenge cannot be sent", { key: "workbench.account.error.code-not-sent" });
  }
  const data = await protocolCall(
    ctx,
    t,
    "createChallenge",
    { channel: t.method === "PHONE_OTP" ? "SMS" : "EMAIL", address: t.address },
    control,
  );
  t.challenge = { handle: t.challenge?.handle ?? randomUUID(), id: String(data.challengeId) };
  t.nextStep = "VERIFY_CHALLENGE";
  return {
    challengeHandle: t.challenge.handle,
    expiresAt: data.expiresAt,
    retryAfterSeconds: data.retryAfterSeconds,
    nextStep: "VERIFY_CHALLENGE",
  };
}

async function protocolAcceptLogin(
  ctx: ProtocolCtx,
  t: AuthenticationTransaction,
  data: Record<string, unknown>,
  control: AccountCallControl,
): Promise<{ account: AccountView }> {
  if (data.kind !== "LOGIN_CODE" || data.state !== t.state || !t.attempt)
    throw accountFail.upstream("Invalid login result");
  t.status = "CONSUMED";
  t.nextStep = "NONE";
  const { initiatorProofRef: _proof, ...tokenControl } = control;
  const tokens = await protocolService(ctx, t, ctx.tokenTimeoutMs ?? ctx.requestTimeoutMs).invoke(
    "exchangeToken",
    {
      body: {
        grantType: "authorization_code",
        clientId: ctx.config.clientId,
        code: data.code,
        redirectUri: ctx.config.redirectAllowlist[0],
        codeVerifier: t.verifier,
      },
    },
    tokenControl,
  );
  const account = await ctx.sessions.completeLogin(t.attempt, tokens.data, tokenControl);
  t.finished = true;
  return { account };
}

async function protocolComplete(
  ctx: ProtocolCtx,
  t: AuthenticationTransaction,
  control: AccountCallControl,
): Promise<{ account: AccountView } | { operationReady: true }> {
  const data = await protocolCall(ctx, t, "completeTransaction", {}, control);
  if (t.binding || t.purpose === "PASSWORD_RESET") {
    const kind =
      t.purpose === "REAUTH"
        ? "OPERATION_PROOF"
        : t.purpose === "PASSWORD_RESET"
          ? "RESET_PROOF"
          : "NEW_IDENTITY_PROOF";
    if (data.kind !== kind) throw accountFail.upstream("Invalid verification result");
    if (kind === "OPERATION_PROOF") t.operationProof = String(data.operationProof);
    else if (kind === "RESET_PROOF") t.reset = String(data.resetProof);
    else t.identityProof = String(data.newIdentityProof);
    t.expiresAt = new Date(Math.min(Date.parse(t.expiresAt), Date.parse(String(data.expiresAt)))).toISOString();
    t.nextStep = "NONE";
    t.status = "CONSUMED";
    return { operationReady: true as const };
  }
  return protocolAcceptLogin(ctx, t, data, control);
}

async function protocolSubmit(
  ctx: ProtocolCtx,
  t: AuthenticationTransaction,
  input: Record<string, unknown>,
  control: AccountCallControl,
): Promise<unknown> {
  const step = input.step;
  if (step !== t.nextStep) {
    throw accountErrors.invalid_request("Unexpected authentication step", {
      key: "workbench.account.error.restart-verification",
    });
  }
  if (step === "REQUEST_CHALLENGE") {
    if (!["PHONE_OTP", "EMAIL_CODE"].includes(t.method)) throw accountFail.invalid("Unexpected authentication method");
    validAuthentication("ChallengeRequest", {
      channel: t.method === "PHONE_OTP" ? "SMS" : "EMAIL",
      address: input.address,
    });
    t.address = String(input.address);
    return protocolSend(ctx, t, control);
  }
  if (step === "START_PROVIDER") {
    if (!["GOOGLE", "GITHUB"].includes(t.method)) throw accountFail.invalid("Invalid provider");
    const result = await protocolCall(ctx, t, t.method === "GOOGLE" ? "startGoogle" : "startGitHub", {}, control);
    const browserStartUrl = accountProviderStartUrl(ctx.config, t.method, result.browserStartUrl);
    t.nextStep = "WAIT_PROVIDER";
    return { browserStartUrl };
  }
  if (step === "VERIFY_CHALLENGE") {
    if (!t.challenge || input.challengeHandle !== t.challenge.handle) {
      throw accountErrors.forbidden("Challenge does not belong to this transaction", {
        key: "workbench.account.error.restart-verification",
      });
    }
    const result = await protocolCall(
      ctx,
      t,
      "verifyChallenge",
      { credential: input.credential },
      control,
      t.challenge.id,
    );
    t.verification = String(result.verificationProof);
    return protocolSync(ctx, t, control);
  }
  if (step === "PASSWORD_LOGIN") {
    const body =
      "identifier" in input
        ? { identifier: input.identifier, password: input.password }
        : { email: input.email, password: input.password };
    await protocolCall(ctx, t, "verifyPassword", body, control);
  } else if (step === "EMAIL_SIGNUP") {
    if (!t.verification || String(input.email).trim().toLowerCase() !== t.address?.trim().toLowerCase()) {
      throw accountErrors.forbidden("Email does not match the verified address", {
        key: "workbench.account.error.verify-email",
      });
    }
    await protocolCall(
      ctx,
      t,
      "signUpEmail",
      { email: input.email, password: input.password, verificationProof: t.verification },
      control,
    );
    t.verification = undefined;
  } else if (step === "CODE_LOGIN" || step === "PHONE_LOGIN") {
    if (!t.verification) {
      throw t.method === "EMAIL_CODE"
        ? accountErrors.forbidden("Email verification is required", { key: "workbench.account.error.verify-code" })
        : accountErrors.forbidden("Phone verification is required", { key: "workbench.account.error.verify-phone" });
    }
    await protocolCall(
      ctx,
      t,
      step === "PHONE_LOGIN" ? "signInPhone" : "signInCode",
      { verificationProof: t.verification },
      control,
    );
    t.verification = undefined;
  } else if (step === "COMPLETE") {
    return protocolComplete(ctx, t, control);
  } else {
    throw accountFail.invalid("Authentication step not supported");
  }
  return protocolSync(ctx, t, control);
}

/** Shared central verification steps; only opaque handles cross the Host boundary. */
export function createAuthenticationProtocol(
  config: AccountEnvironmentConfig,
  sessions: AccountSessionManager,
  fetcher?: typeof fetch,
  now: () => number = Date.now,
  requestTimeoutMs?: number,
  tokenTimeoutMs?: number,
) {
  const ctx: ProtocolCtx = { config, sessions, fetcher, now, requestTimeoutMs, tokenTimeoutMs };
  return {
    service: (t: AuthenticationTransaction, timeoutMs?: number) => protocolService(ctx, t, timeoutMs),
    sync: (t: AuthenticationTransaction, control: AccountCallControl) => protocolSync(ctx, t, control),
    send: (t: AuthenticationTransaction, control: AccountCallControl) => protocolSend(ctx, t, control),
    complete: (t: AuthenticationTransaction, control: AccountCallControl) => protocolComplete(ctx, t, control),
    acceptLogin: (t: AuthenticationTransaction, data: Record<string, unknown>, control: AccountCallControl) =>
      protocolAcceptLogin(ctx, t, data, control),
    submit: (t: AuthenticationTransaction, input: Record<string, unknown>, control: AccountCallControl) =>
      protocolSubmit(ctx, t, input, control),
  };
}
