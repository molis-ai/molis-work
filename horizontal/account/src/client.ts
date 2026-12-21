import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import type {
  AccountCallControl,
  AccountCredentialReference,
  AccountEnvelope,
  AccountEnvironmentConfig,
  AccountOperationInput,
  AccountService,
  AccountView,
  SessionView,
  UserView,
} from "@molis-ai/molis-work-contracts/services/account";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { parseResponseNamed, validDateTime } from "./tolerant-validate.js";
import openapi from "./upstream/openapi.json" with { type: "json" };
import schemas from "./upstream/schemas.json" with { type: "json" };
import { type Schema, validateNamed, validateWithDocument } from "./upstream/validate.js";

export { isRecord };

export const accountErrors = defineErrorCodes("account", {
  invalid_request: "invalid",
  invalid_configuration: "invalid",
  forbidden: "forbidden",
  login_required: "forbidden",
  conflict: "conflict",
  not_found: "not_found",
  rate_limited: "rate_limited",
  unavailable: "unavailable",
  upstream_invalid: "upstream",
  cancelled: "cancelled",
  timeout: "timeout",
});

export const accountFail = {
  invalid: (msg: string) => accountErrors.invalid_request(msg, { key: "common.error.invalid" }),
  config: (msg: string) => accountErrors.invalid_configuration(msg, { key: "common.error.account-config-invalid-env" }),
  forbidden: (msg: string) => accountErrors.forbidden(msg, { key: "common.error.forbidden" }),
  loginRequired: (msg = "Account login is required") =>
    accountErrors.login_required(msg, { key: "workbench.account.error.sign-in-required" }),
  changed: () =>
    accountErrors.conflict(
      "Current account changed during the operation",
      { key: "workbench.account.account-state-changed-go-back-reload-before-continuing" },
      { reason: "changed" },
    ),
  busy: () =>
    accountErrors.conflict(
      "Authentication operation in progress",
      { key: "common.error.account-busy" },
      { reason: "busy" },
    ),
  conflict: (msg: string) => accountErrors.conflict(msg, { key: "common.error.conflict" }),
  unavailable: (msg: string, details?: Record<string, unknown>) =>
    accountErrors.unavailable(msg, { key: "common.error.unavailable" }, details),
  storeUnavailable: (msg: string) =>
    accountErrors.unavailable(msg, { key: "common.error.account-credential-store" }, { reason: "credential_store" }),
  upstream: (msg: string) => accountErrors.upstream_invalid(msg, { key: "common.error.upstream" }),
  cancelled: (msg = "Account request was cancelled") => accountErrors.cancelled(msg, { key: "common.error.cancelled" }),
  expired: () =>
    accountErrors.login_required("Account session has expired", {
      key: "common.error.account-session-expired",
    }),
  restart: (msg = "Authentication transaction has ended") =>
    accountErrors.conflict(msg, { key: "workbench.account.error.restart-verification" }),
};

export function checkAccountControl(control: AccountCallControl): void {
  if (control.signal?.aborted) throw accountFail.cancelled();
  control.assertCurrent();
}

/** Parse only trusted startup configuration. No defaults silently enroll a client or enable mock. */
export function parseAccountEnvironment(input: unknown): AccountEnvironmentConfig {
  let value: unknown;
  try {
    value = typeof input === "string" ? JSON.parse(input) : structuredClone(input);
  } catch {
    throw accountFail.config("Invalid account configuration");
  }
  if (!isRecord(value)) throw accountFail.config("Invalid account configuration");
  const { applicationId, ...client } = value;
  if (!validateNamed("Id", applicationId) || !validateNamed("ClientEnvironmentConfig", client)) {
    throw accountFail.config("Invalid account configuration");
  }
  const config = { ...client, applicationId } as AccountEnvironmentConfig;
  const auth = new URL(config.authOrigin);
  const product = new URL(config.productOrigin);
  if (
    auth.origin !== config.authOrigin ||
    product.origin !== config.productOrigin ||
    !isLoopbackHttpOrigin(product, { numeric: true }) ||
    (config.environmentKind === "LOCAL" ? !isLoopbackHttpOrigin(auth, { numeric: true }) : auth.protocol !== "https:")
  ) {
    throw accountFail.config("Account origins do not match the environment");
  }
  for (const redirect of config.redirectAllowlist) {
    const url = new URL(redirect);
    if (
      url.origin !== product.origin ||
      url.pathname !== "/account/callback" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      url.href !== redirect
    ) {
      throw accountFail.config("Account callback must be the exact registered product callback");
    }
  }
  Object.freeze(config.redirectAllowlist);
  return Object.freeze(config);
}

interface Parameter {
  readonly name: string;
  readonly in: string;
  readonly required?: boolean;
  readonly schema: Schema;
}
interface Media {
  readonly content: { readonly "application/json": { readonly schema: { readonly $ref: string } } };
}
interface Declaration {
  readonly operationId: string;
  readonly parameters: readonly Parameter[];
  readonly security: readonly Record<string, unknown>[];
  readonly requestBody?: Media;
  readonly responses: Readonly<Record<string, Media | { readonly content?: never; readonly description: string }>>;
  readonly "x-session-required-purposes"?: readonly string[];
}
export interface AccountOperation {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly declaration: Declaration;
}

const paths: Readonly<Record<string, Readonly<Record<string, Declaration>>>> = openapi.paths;
const operations: readonly AccountOperation[] = Object.entries(paths)
  .filter(([path]) => path.startsWith("/api/v1/"))
  .flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, declaration]) => ({
      id: declaration.operationId,
      method: method.toUpperCase(),
      path,
      declaration,
    })),
  );

export function accountOperation(id: string): AccountOperation {
  const operation = operations.find((value) => value.id === id);
  if (!operation) throw accountFail.invalid("Unknown account operation");
  return operation;
}

export const IDEMPOTENCY_KEY_PATTERN = /^[ -~]{16,128}$/u;
const SIMPLE_PARAM_KEYWORDS = new Set([
  "type",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "enum",
  "const",
  "pattern",
  "format",
  "default",
  "description",
  "title",
]);

function compileParameterValidator(schema: Schema): (value: unknown) => boolean {
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref.split("/").at(-1)!;
    return (value) => validateNamed(ref, value);
  }
  const simple =
    Object.keys(schema).every((key) => SIMPLE_PARAM_KEYWORDS.has(key)) &&
    (schema.type === undefined || ["string", "integer", "number", "boolean", "null"].includes(String(schema.type))) &&
    (schema.format === undefined || schema.format === "date-time");
  if (!simple) {
    const document = { ...schemas, $defs: { ...schemas.$defs, ParameterInput: schema } };
    return (value) => validateWithDocument(document, "ParameterInput", value);
  }
  const type = schema.type === undefined ? undefined : String(schema.type);
  const hasConst = Object.hasOwn(schema, "const");
  const constant = schema.const;
  const allowed = Array.isArray(schema.enum) ? new Set(schema.enum) : undefined;
  const minLength = schema.minLength === undefined ? undefined : Number(schema.minLength);
  const maxLength = schema.maxLength === undefined ? undefined : Number(schema.maxLength);
  const minimum = schema.minimum === undefined ? undefined : Number(schema.minimum);
  const maximum = schema.maximum === undefined ? undefined : Number(schema.maximum);
  const patternSource = typeof schema.pattern === "string" ? schema.pattern : undefined;
  const regex = patternSource === undefined ? undefined : new RegExp(patternSource, "u");
  const checkDateTime = schema.format === "date-time";
  return (value) => {
    if (hasConst && value !== constant) return false;
    if (allowed && !allowed.has(value)) return false;
    if (type === "string" && typeof value !== "string") return false;
    if (type === "integer" && (typeof value !== "number" || !Number.isSafeInteger(value))) return false;
    if (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return false;
    if (type === "boolean" && typeof value !== "boolean") return false;
    if (type === "null" && value !== null) return false;
    if (typeof value === "string") {
      if (minLength !== undefined || maxLength !== undefined) {
        const length = [...value].length;
        if (minLength !== undefined && length < minLength) return false;
        if (maxLength !== undefined && length > maxLength) return false;
      }
      if (regex) {
        const match = regex.exec(value);
        // Match validate.ts strict end-of-input semantics when pattern ends with $.
        if (match === null || (patternSource!.endsWith("$") && match.index + match[0].length !== value.length))
          return false;
      }
      if (checkDateTime && !validDateTime(value)) return false;
    }
    if (typeof value === "number") {
      if (minimum !== undefined && value < minimum) return false;
      if (maximum !== undefined && value > maximum) return false;
    }
    return true;
  };
}

const parameterValidators = new WeakMap<Schema, (value: unknown) => boolean>();
for (const operation of operations) {
  for (const parameter of operation.declaration.parameters) {
    parameterValidators.set(parameter.schema, compileParameterValidator(parameter.schema));
  }
}

export function expandAccountSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expandAccountSchema);
  if (!value || typeof value !== "object") return value;
  const entry = value as Record<string, unknown>;
  // Auth custom URL format is represented with standard action-schema keywords; the client also validates the exact frozen Auth schema.
  if (entry.format === "http-url") return { ...entry, format: "uri", pattern: "^https?://" };
  if (typeof entry.$ref === "string") {
    return expandAccountSchema((schemas.$defs as Record<string, unknown>)[entry.$ref.split("/").at(-1)!]);
  }
  return Object.fromEntries(Object.entries(entry).map(([key, child]) => [key, expandAccountSchema(child)]));
}

const schemaName = (media: Media): string => media.content["application/json"].schema.$ref.split("/").at(-1)!;
function validParameter(schema: Schema, value: unknown): boolean {
  let validator = parameterValidators.get(schema);
  if (!validator) {
    validator = compileParameterValidator(schema);
    parameterValidators.set(schema, validator);
  }
  return validator(value);
}

/** Every URL segment/query/header comes from a fixed contract declaration. */
export function prepareOperation(
  config: AccountEnvironmentConfig,
  operation: AccountOperation,
  input: AccountOperationInput,
) {
  if (!isRecord(input) || Object.keys(input).some((k) => !["params", "query", "body", "idempotencyKey"].includes(k))) {
    throw accountFail.invalid("Unexpected account operation input");
  }
  const { declaration } = operation;
  const params = input.params ?? {};
  const query = input.query ?? {};
  if (!isRecord(params) || !isRecord(query)) throw accountFail.invalid("Invalid account operation parameters");
  for (const [values, location] of [
    [params, "path"],
    [query, "query"],
  ] as const) {
    const declared = declaration.parameters.filter((p) => p.in === location);
    if (Object.keys(values).some((k) => !declared.some((p) => p.name === k))) {
      throw accountFail.invalid("Unknown account operation parameter");
    }
    for (const p of declared) {
      const value = values[p.name];
      if ((value === undefined && p.required) || (value !== undefined && !validParameter(p.schema, value))) {
        throw accountFail.invalid("Invalid account operation parameter");
      }
    }
  }
  const key = declaration.parameters.find((p) => p.name === "Idempotency-Key");
  if (
    key
      ? typeof input.idempotencyKey !== "string" ||
        !IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey) ||
        !validParameter(key.schema, input.idempotencyKey)
      : input.idempotencyKey !== undefined
  ) {
    throw accountFail.invalid("Invalid account idempotency key");
  }
  if (
    declaration.requestBody ? !validateNamed(schemaName(declaration.requestBody), input.body) : input.body !== undefined
  ) {
    throw accountFail.invalid("Invalid account operation body");
  }
  if (isRecord(input.body)) {
    if ("clientId" in input.body && input.body.clientId !== config.clientId) {
      throw accountFail.forbidden("Account client does not match this Host");
    }
    if ("redirectUri" in input.body && !config.redirectAllowlist.includes(String(input.body.redirectUri))) {
      throw accountFail.forbidden("Account callback is not registered");
    }
  }
  const path = operation.path.replace(/\{([^}]+)\}/gu, (_, name: string) => encodeURIComponent(String(params[name])));
  const url = new URL(path, config.authOrigin);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  const requiresSession =
    (declaration.security.length > 0 && !declaration.security.some((item) => Object.keys(item).length === 0)) ||
    (isRecord(input.body) && declaration["x-session-required-purposes"]?.includes(String(input.body.purpose))) === true;
  return {
    url,
    requiresSession,
    requiresInitiator: declaration.parameters.some((p) => p.name === "X-Auth-Initiator-Proof"),
  };
}

function parseOperationResponse(
  operation: AccountOperation,
  status: number,
  body: unknown,
): Record<string, unknown> | null {
  const media = operation.declaration.responses[String(status)];
  if (media?.content === undefined) return null;
  const parsed = parseResponseNamed(schemaName(media), body);
  return parsed.ok && isRecord(parsed.value) ? parsed.value : null;
}

/** Noncredential product mappings are derived from the same frozen operation directory. */
export function centralAccountOperationForProduct(productOperationId: string): string {
  const direct: Readonly<Record<string, string>> = {
    productUpdateProfile: "updateProfile",
    productListLoginMethods: "listLoginMethods",
    productActivity: "recordActivity",
  };
  const id = productOperationId.startsWith("product_")
    ? productOperationId.slice("product_".length)
    : direct[productOperationId];
  if (!id) throw accountFail.invalid("This product operation requires private authentication orchestration");
  accountOperation(id);
  if (
    !Object.values(paths).some((methods) => Object.values(methods).some((op) => op.operationId === productOperationId))
  ) {
    throw accountFail.invalid("Unknown product account operation");
  }
  return id;
}

// R8 L5: cap JSON account request/response payloads to protect Host memory from unbounded bodies.
const MAX_BYTES = 4 * 1024 * 1024;
// R8 L5: default wait for account calls so a hanging Auth service reads as offline instead of hanging forever; callers may override timeoutMs (for example on one-time exchangeToken).
const ACCOUNT_REQUEST_TIMEOUT_MS = 15_000;

export function buildAccountHeaders(
  config: AccountEnvironmentConfig,
  input: AccountOperationInput,
  accessToken?: string,
): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json", Origin: config.productOrigin };
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (input.idempotencyKey) headers["Idempotency-Key"] = input.idempotencyKey;
  return headers;
}

async function readBody(response: Response): Promise<unknown> {
  if (
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
    !response.body
  ) {
    throw accountFail.upstream("Invalid account service response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) throw accountFail.upstream("Account service response exceeds its limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw accountFail.upstream("Invalid account service response");
  }
}

// The status determines the local code. The validated Auth reason can be more specific about what to do.
const authWords: Readonly<Record<string, string>> = {
  SESSION_EXPIRED: "common.error.account-session-expired",
  INVALID_CREDENTIALS: "workbench.account.email-password-code-incorrect-please-try-again",
  FORBIDDEN: "workbench.account.do-not-have-permission-refresh-account-status",
  TENANT_DISABLED: "workbench.account.tenant-disabled-contact-platform-administrator",
  REAUTH_REQUIRED: "workbench.account.verify-current-account-again",
  VERSION_CONFLICT: "workbench.account.account-state-changed-go-back-reload-before-continuing",
  IDENTITY_IN_USE: "workbench.account.sign-method-belongs-another-account",
  LAST_LOGIN_METHOD: "workbench.account.keep-least-one-usable-sign-method-link-another",
  OWNER_TRANSFER_REQUIRED: "workbench.account.complete-ownership-transfer-before-leaving",
  PROOF_CONSUMED: "workbench.account.error.restart-verification",
  TRANSACTION_EXPIRED: "workbench.account.verification-expired-please-start-again",
};

function upstreamFailure(status: number, body: Record<string, unknown>): Error {
  const error = body.error as Record<string, unknown>;
  const details = {
    authCode: error.code,
    requestId: body.requestId,
    ...(error.fields === undefined ? {} : { fields: error.fields }),
    ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }),
  };
  const refusal =
    status === 400
      ? { raise: accountErrors.invalid_request, key: "common.error.invalid" }
      : status === 401
        ? { raise: accountErrors.login_required, key: "workbench.account.error.sign-in-required" }
        : status === 403
          ? { raise: accountErrors.forbidden, key: "common.error.forbidden" }
          : status === 404
            ? { raise: accountErrors.not_found, key: "workbench.account.record-unavailable-refresh-try-again" }
            : status === 409
              ? { raise: accountErrors.conflict, key: "common.error.conflict" }
              : status === 429
                ? { raise: accountErrors.rate_limited, key: "common.error.rate-limited" }
                : { raise: accountErrors.unavailable, key: "common.error.unavailable" };
  return refusal.raise(
    "Account service rejected the operation",
    { key: authWords[String(error.code)] ?? refusal.key },
    details,
  );
}

export async function sendOperation(
  fetcher: typeof fetch,
  url: URL,
  operation: AccountOperation,
  request: RequestInit,
  timeoutMs?: number,
): Promise<AccountEnvelope> {
  if (typeof request.body === "string" && new TextEncoder().encode(request.body).length > MAX_BYTES) {
    throw accountErrors.invalid_request("Account request exceeds its limit", { key: "common.error.too-large" });
  }
  const caller = request.signal ?? undefined;
  if (caller?.aborted) throw accountFail.cancelled();
  const waitMs =
    timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : ACCOUNT_REQUEST_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(waitMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const failed = (unavailable: string) =>
    caller?.aborted
      ? accountFail.cancelled()
      : timeout.aborted
        ? accountErrors.timeout("Account service timed out", { key: "common.error.timeout" })
        : accountErrors.unavailable(unavailable, { key: "common.error.account-service-unavailable" });
  let headers: Headers;
  try {
    headers = new Headers(request.headers);
  } catch {
    throw accountFail.invalid("Invalid account request headers");
  }
  headers.set("Cache-Control", "no-store");
  let response: Response;
  try {
    response = await fetcher(url, { ...request, headers, signal, redirect: "manual", credentials: "omit" });
  } catch {
    throw failed("Account service is unavailable");
  }
  if (
    response.redirected ||
    (response.url && response.url !== url.href) ||
    (response.status >= 300 && response.status < 400)
  ) {
    throw accountFail.upstream("Account service redirect rejected");
  }
  let body: unknown;
  try {
    body = await readBody(response);
  } catch (error) {
    if (isRecord(error) && error.code === "account.upstream_invalid") throw error;
    throw failed("Account service response could not be read");
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = parseOperationResponse(operation, response.status, body);
  } catch {
    parsed = null;
  }
  if (!parsed) throw accountFail.upstream("Account response does not match the contract");
  if (response.status !== 200) throw upstreamFailure(response.status, parsed);
  return { requestId: String(parsed.requestId), data: parsed.data };
}

export interface AccountServicePorts {
  readonly currentCredential: () => AccountCredentialReference | null | Promise<AccountCredentialReference | null>;
  /** Resolve only the current Host's credential store; never delegate this port to plugins. */
  readonly resolveSecret: (reference: string) => Promise<string | null>;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly requestTimeoutMs?: number;
}

interface ClientCtx {
  readonly config: AccountEnvironmentConfig;
  readonly currentCredential: AccountServicePorts["currentCredential"];
  readonly resolveSecret: AccountServicePorts["resolveSecret"];
  readonly fetcher: typeof fetch;
  readonly now: () => number;
  readonly requestTimeoutMs: number | undefined;
}

function sameReference(left: AccountCredentialReference | null, right: AccountCredentialReference | null): boolean {
  return left === null || right === null
    ? left === right
    : left.secretRef === right.secretRef &&
        left.issuer === right.issuer &&
        left.environmentId === right.environmentId &&
        left.applicationId === right.applicationId &&
        left.clientId === right.clientId &&
        left.userId === right.userId &&
        left.sessionId === right.sessionId;
}

async function withCredentialStore<T>(control: AccountCallControl, read: () => T | Promise<T>): Promise<T> {
  checkAccountControl(control);
  let value: T;
  try {
    value = await read();
  } catch {
    throw accountFail.storeUnavailable("Account credential store is unavailable");
  }
  checkAccountControl(control);
  return value;
}

async function readCredential(ctx: ClientCtx, control: AccountCallControl): Promise<AccountCredentialReference | null> {
  const original = await withCredentialStore(control, () => ctx.currentCredential());
  if (original === null) return null;
  const value = Object.freeze({
    secretRef: original.secretRef,
    issuer: original.issuer,
    environmentId: original.environmentId,
    applicationId: original.applicationId,
    clientId: original.clientId,
    userId: original.userId,
    sessionId: original.sessionId,
  });
  if (
    value.issuer !== ctx.config.authOrigin ||
    value.environmentId !== ctx.config.environmentId ||
    value.clientId !== ctx.config.clientId ||
    value.applicationId !== ctx.config.applicationId ||
    !validateNamed("Id", value.userId) ||
    !validateNamed("Id", value.sessionId) ||
    typeof value.secretRef !== "string" ||
    !value.secretRef ||
    value.secretRef.length > 2048
  ) {
    throw accountFail.forbidden("Account credential belongs to another context");
  }
  return value;
}

async function recheckCredential(
  ctx: ClientCtx,
  reference: AccountCredentialReference | null,
  control: AccountCallControl,
): Promise<void> {
  checkAccountControl(control);
  if (!sameReference(reference, await readCredential(ctx, control))) throw accountFail.changed();
  checkAccountControl(control);
}

async function readSecret(ctx: ClientCtx, reference: string, control: AccountCallControl): Promise<string> {
  const value = await withCredentialStore(control, () => ctx.resolveSecret(reference));
  if (!validateNamed("OpaqueSecret", value)) throw accountFail.loginRequired("Account credential is unavailable");
  return String(value);
}

function validateIdentity(ctx: ClientCtx, data: unknown, credential: AccountCredentialReference | null): void {
  if (!isRecord(data)) return;
  if (typeof data.loginSessionId === "string" && credential && data.loginSessionId !== credential.sessionId) {
    throw accountFail.forbidden("Account session does not match this Host");
  }
  const session = validateNamed("SessionView", data) ? data : data.session;
  if (
    isRecord(session) &&
    (session.clientId !== ctx.config.clientId ||
      session.applicationId !== ctx.config.applicationId ||
      (credential && session.loginSessionId !== credential.sessionId))
  ) {
    throw accountFail.forbidden("Account session does not match this Host");
  }
  if (
    isRecord(session) &&
    (Date.parse(String(session.idleExpiresAt)) <= ctx.now() ||
      Date.parse(String(session.absoluteExpiresAt)) <= ctx.now())
  ) {
    throw accountFail.expired();
  }
  const user = "userId" in data && "issuer" in data ? data : data.user;
  if (isRecord(user) && (user.issuer !== ctx.config.authOrigin || (credential && user.userId !== credential.userId))) {
    throw accountFail.forbidden("Account user does not match the current session");
  }
  if (typeof data.browserStartUrl === "string") {
    const url = new URL(data.browserStartUrl);
    if (
      url.origin !== ctx.config.authOrigin ||
      !/^\/api\/v1\/auth\/external\/(google|github)\/browser-start$/u.test(url.pathname) ||
      url.username ||
      url.password ||
      url.hash
    ) {
      throw accountFail.upstream("Account provider start URL is not trusted");
    }
  }
}

async function executeOperation(
  ctx: ClientCtx,
  operationId: string,
  input: AccountOperationInput,
  control: AccountCallControl,
  credential: AccountCredentialReference | null,
): Promise<AccountEnvelope> {
  checkAccountControl(control);
  const operation = accountOperation(operationId);
  let snapshot: AccountOperationInput;
  try {
    snapshot = structuredClone(input);
  } catch {
    throw accountFail.invalid("Invalid account operation input");
  }
  const prepared = prepareOperation(ctx.config, operation, snapshot);
  if (prepared.requiresSession && !credential) throw accountFail.loginRequired();
  const accessToken = credential ? await readSecret(ctx, credential.secretRef, control) : undefined;
  const headers = buildAccountHeaders(ctx.config, snapshot, accessToken);
  if (prepared.requiresInitiator) {
    if (!control.initiatorProofRef) throw accountFail.forbidden("Account initiator proof is required");
    headers["X-Auth-Initiator-Proof"] = await readSecret(ctx, control.initiatorProofRef, control);
  } else if (control.initiatorProofRef !== undefined) {
    throw accountFail.invalid("Unexpected account initiator proof");
  }
  await control.beforeEffect?.();
  await recheckCredential(ctx, credential, control);
  let result: AccountEnvelope;
  try {
    result = await sendOperation(
      ctx.fetcher,
      prepared.url,
      operation,
      {
        method: operation.method,
        headers,
        ...(control.signal ? { signal: control.signal } : {}),
        ...(snapshot.body === undefined ? {} : { body: JSON.stringify(snapshot.body) }),
      },
      ctx.requestTimeoutMs,
    );
  } finally {
    await recheckCredential(ctx, credential, control);
  }
  validateIdentity(ctx, result.data, credential);
  return result;
}

/** Shared anonymous reachability/capabilities query without creating credentials or borrowing a session. */
export async function fetchLoginCapabilities(
  config: AccountEnvironmentConfig,
  fetcher: typeof fetch,
  now: () => number,
  control: AccountCallControl,
  requestTimeoutMs?: number,
): Promise<unknown> {
  const service = createAccountService(config, {
    currentCredential: () => null,
    resolveSecret: async () => null,
    fetch: fetcher,
    now,
    ...(requestTimeoutMs === undefined ? {} : { requestTimeoutMs }),
  });
  return (await service.invoke("getLoginCapabilities", { query: { clientId: config.clientId } }, control)).data;
}

/** This service is owned by a Host instance. It contains no session persistence or module-global identity. */
export function createAccountService(
  rawConfig: AccountEnvironmentConfig,
  rawPorts: AccountServicePorts,
): AccountService {
  const ctx: ClientCtx = {
    config: parseAccountEnvironment(rawConfig),
    currentCredential: rawPorts.currentCredential.bind(rawPorts),
    resolveSecret: rawPorts.resolveSecret.bind(rawPorts),
    fetcher: rawPorts.fetch ?? globalThis.fetch,
    now: rawPorts.now ?? Date.now,
    requestTimeoutMs: rawPorts.requestTimeoutMs,
  };
  return {
    async invoke(operationId, input, control) {
      const credential = await readCredential(ctx, control);
      if (operationId === "listLoginMethods" || operationId === "getCurrentSession") {
        // Auth owns both profile and presentation policy; this action only projects its snapshot.
        const result = await executeOperation(ctx, "getMe", input, control, credential);
        if (!isRecord(result.data) || !isRecord(result.data.user)) {
          throw accountFail.upstream("Invalid account profile");
        }
        return operationId === "getCurrentSession"
          ? { ...result, data: result.data.session }
          : { ...result, data: { loginMethods: result.data.loginMethods, version: result.data.user.version } };
      }
      return executeOperation(ctx, operationId, input, control, credential);
    },
    async readSession(control): Promise<AccountView> {
      const credential = await readCredential(ctx, control);
      if (!credential) {
        await recheckCredential(ctx, null, control);
        return { state: "ANONYMOUS" };
      }
      const result = await executeOperation(ctx, "getMe", {}, control, credential);
      if (!isRecord(result.data)) throw accountFail.upstream("Invalid account profile");
      const view = {
        state: "AUTHENTICATED",
        user: result.data.user,
        session: result.data.session,
        capabilities: result.data.platformCapabilities,
      };
      if (!validateNamed("AccountView", view)) throw accountFail.upstream("Invalid account view");
      return {
        state: "AUTHENTICATED",
        user: view.user as UserView,
        session: view.session as SessionView,
        capabilities: view.capabilities as Extract<AccountView, { state: "AUTHENTICATED" }>["capabilities"],
      };
    },
  };
}
