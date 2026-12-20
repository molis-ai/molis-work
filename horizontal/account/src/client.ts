import type { AccountCallControl, AccountCredentialReference, AccountEnvelope, AccountEnvironmentConfig, AccountOperationInput, AccountService, AccountView, SessionView, UserView } from "@molis-ai/molis-work-contracts/services/account";
import { parseAccountEnvironment } from "./config.js";
import { accountErrors } from "./errors.js";
import { accountOperation, isRecord, prepareOperation } from "./operations.js";
import { sendOperation } from "./transport.js";
import { validateNamed } from "./tolerant-validate.js";

export interface AccountServicePorts {
  readonly currentCredential: () => AccountCredentialReference | null | Promise<AccountCredentialReference | null>;
  /** Resolve only the current Host's credential store; never delegate this port to plugins. */
  readonly resolveSecret: (reference: string) => Promise<string | null>;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
}

function checkpoint(control: AccountCallControl): void {
  if (control.signal?.aborted) throw accountErrors.cancelled("Account call was cancelled", { key: "common.error.cancelled" });
  control.assertCurrent();
}
function sameReference(left: AccountCredentialReference | null, right: AccountCredentialReference | null): boolean {
  return left === null || right === null ? left === right
    : left.secretRef === right.secretRef && left.issuer === right.issuer && left.environmentId === right.environmentId
      && left.applicationId === right.applicationId && left.clientId === right.clientId && left.userId === right.userId && left.sessionId === right.sessionId;
}

/** This service is owned by a Host instance. It contains no session persistence or module-global identity. */
export function createAccountService(config: AccountEnvironmentConfig, ports: AccountServicePorts): AccountService {
  return new CentralAccountService(parseAccountEnvironment(config), {
    currentCredential: ports.currentCredential.bind(ports), resolveSecret: ports.resolveSecret.bind(ports), fetch: ports.fetch ?? globalThis.fetch,
    now: ports.now ?? Date.now, requestTimeoutMs: ports.requestTimeoutMs,
  });
}

class CentralAccountService implements AccountService {
  constructor(private readonly config: AccountEnvironmentConfig, private readonly ports: Omit<Required<AccountServicePorts>, "requestTimeoutMs"> & Pick<AccountServicePorts, "requestTimeoutMs">) {}

  private async credential(control: AccountCallControl): Promise<AccountCredentialReference | null> {
    checkpoint(control);
    let original: AccountCredentialReference | null;
    try { original = await this.ports.currentCredential(); }
    catch { throw accountErrors.unavailable("Account credential store is unavailable", { key: "common.error.account-credential-store" }, { reason: "credential_store" }); }
    checkpoint(control);
    if (original === null) return null;
    const value = Object.freeze({ secretRef: original.secretRef, issuer: original.issuer, environmentId: original.environmentId,
      applicationId: original.applicationId, clientId: original.clientId, userId: original.userId, sessionId: original.sessionId });
    if (value.issuer !== this.config.authOrigin || value.environmentId !== this.config.environmentId
      || value.clientId !== this.config.clientId || value.applicationId !== this.config.applicationId
      || !validateNamed("Id", value.userId) || !validateNamed("Id", value.sessionId)
      || typeof value.secretRef !== "string" || !value.secretRef || value.secretRef.length > 2048) throw accountErrors.forbidden("Account credential belongs to another context", { key: "common.error.forbidden" });
    return value;
  }

  private async recheck(reference: AccountCredentialReference | null, control: AccountCallControl): Promise<void> {
    checkpoint(control);
    if (!sameReference(reference, await this.credential(control))) throw accountErrors.conflict("Current account changed during the operation", { key: "workbench.account.account-state-changed-go-back-reload-before-continuing" }, { reason: "changed" });
    checkpoint(control);
  }

  private async secret(reference: string, control: AccountCallControl): Promise<string> {
    checkpoint(control);
    let value: string | null;
    try { value = await this.ports.resolveSecret(reference); }
    catch { throw accountErrors.unavailable("Account credential store is unavailable", { key: "common.error.account-credential-store" }, { reason: "credential_store" }); }
    checkpoint(control);
    if (!validateNamed("OpaqueSecret", value)) throw accountErrors.login_required("Account credential is unavailable", { key: "workbench.account.error.sign-in-required" });
    return String(value);
  }

  async invoke(operationId: string, input: AccountOperationInput, control: AccountCallControl): Promise<AccountEnvelope> {
    const credential = await this.credential(control);
    if (operationId === "listLoginMethods" || operationId === "getCurrentSession") {
      // Auth owns both profile and presentation policy; this action only projects its snapshot.
      const result = await this.execute("getMe", input, control, credential);
      if (!isRecord(result.data) || !isRecord(result.data.user)) throw accountErrors.upstream_invalid("Invalid account profile", { key: "common.error.upstream" });
      if (operationId === "getCurrentSession") return { ...result, data: result.data.session };
      return { ...result, data: { loginMethods: result.data.loginMethods, version: result.data.user.version } };
    }
    return this.execute(operationId, input, control, credential);
  }

  private async execute(operationId: string, input: AccountOperationInput, control: AccountCallControl, credential: AccountCredentialReference | null): Promise<AccountEnvelope> {
    checkpoint(control);
    const operation = accountOperation(operationId);
    let snapshot: AccountOperationInput;
    try { snapshot = structuredClone(input); }
    catch { throw accountErrors.invalid_request("Invalid account operation input", { key: "common.error.invalid" }); }
    const prepared = prepareOperation(this.config, operation, snapshot);
    if (prepared.requiresSession && !credential) throw accountErrors.login_required("Account login is required", { key: "workbench.account.error.sign-in-required" });
    const headers: Record<string, string> = { Accept: "application/json", Origin: this.config.productOrigin };
    if (snapshot.body !== undefined) headers["Content-Type"] = "application/json";
    if (credential) headers.Authorization = `Bearer ${await this.secret(credential.secretRef, control)}`;
    if (snapshot.idempotencyKey) headers["Idempotency-Key"] = snapshot.idempotencyKey;
    if (prepared.requiresInitiator) {
      if (!control.initiatorProofRef) throw accountErrors.forbidden("Account initiator proof is required", { key: "common.error.forbidden" });
      headers["X-Auth-Initiator-Proof"] = await this.secret(control.initiatorProofRef, control);
    } else if (control.initiatorProofRef !== undefined) throw accountErrors.invalid_request("Unexpected account initiator proof", { key: "common.error.invalid" });
    await control.beforeEffect?.();
    await this.recheck(credential, control);
    let result: AccountEnvelope;
    try {
      result = await sendOperation(this.ports.fetch, prepared.url, operation, { method: operation.method, headers, ...(control.signal ? { signal: control.signal } : {}),
        ...(snapshot.body === undefined ? {} : { body: JSON.stringify(snapshot.body) }) }, this.ports.requestTimeoutMs);
    } finally {
      await this.recheck(credential, control);
    }
    this.validateIdentity(result.data, credential);
    return result;
  }

  private validateIdentity(data: unknown, credential: AccountCredentialReference | null): void {
    if (!isRecord(data)) return;
    if (typeof data.loginSessionId === "string" && credential && data.loginSessionId !== credential.sessionId)
      throw accountErrors.forbidden("Account session does not match this Host", { key: "common.error.forbidden" });
    const session = validateNamed("SessionView", data) ? data : data.session;
    if (isRecord(session) && (session.clientId !== this.config.clientId || session.applicationId !== this.config.applicationId
      || (credential && session.loginSessionId !== credential.sessionId))) throw accountErrors.forbidden("Account session does not match this Host", { key: "common.error.forbidden" });
    if (isRecord(session) && (Date.parse(String(session.idleExpiresAt)) <= this.ports.now() || Date.parse(String(session.absoluteExpiresAt)) <= this.ports.now())) throw accountErrors.login_required("Account session has expired", { key: "common.error.account-session-expired" });
    const user = "userId" in data && "issuer" in data ? data : data.user;
    if (isRecord(user) && (user.issuer !== this.config.authOrigin || (credential && user.userId !== credential.userId))) throw accountErrors.forbidden("Account user does not match the current session", { key: "common.error.forbidden" });
    if (typeof data.browserStartUrl === "string") {
      const url = new URL(data.browserStartUrl);
      if (url.origin !== this.config.authOrigin || !/^\/api\/v1\/auth\/external\/(google|github)\/browser-start$/u.test(url.pathname)
        || url.username || url.password || url.hash) throw accountErrors.upstream_invalid("Account provider start URL is not trusted", { key: "common.error.upstream" });
    }
  }

  async readSession(control: AccountCallControl): Promise<AccountView> {
    const credential = await this.credential(control);
    if (!credential) { await this.recheck(null, control); return { state: "ANONYMOUS" }; }
    const result = await this.execute("getMe", {}, control, credential);
    if (!isRecord(result.data)) throw accountErrors.upstream_invalid("Invalid account profile", { key: "common.error.upstream" });
    const view = { state: "AUTHENTICATED", user: result.data.user, session: result.data.session, capabilities: result.data.platformCapabilities };
    if (!validateNamed("AccountView", view)) throw accountErrors.upstream_invalid("Invalid account view", { key: "common.error.upstream" });
    return { state: "AUTHENTICATED", user: view.user as UserView, session: view.session as SessionView,
      capabilities: view.capabilities as Extract<AccountView, { state: "AUTHENTICATED" }>["capabilities"] };
  }
}
