import openapi from "./upstream/openapi.json" with { type: "json" };
import schemas from "./upstream/schemas.json" with { type: "json" };
import { parseResponseNamed, validateNamed, validateWithDocument, type Schema } from "./tolerant-validate.js";
import { accountErrors } from "./errors.js";
import type { AccountEnvironmentConfig, AccountOperationInput } from "@molis-ai/molis-work-contracts/services/account";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";

interface Parameter { readonly name: string; readonly in: string; readonly required?: boolean; readonly schema: Schema }
interface Media { readonly content: { readonly "application/json": { readonly schema: { readonly $ref: string } } } }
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
  .flatMap(([path, methods]) => Object.entries(methods).map(([method, declaration]) => ({ id: declaration.operationId, method: method.toUpperCase(), path, declaration })));

export function accountOperation(id: string): AccountOperation {
  const operation = operations.find(value => value.id === id);
  if (!operation) throw accountErrors.invalid_request("Unknown account operation", { key: "common.error.invalid" });
  return operation;
}

export const IDEMPOTENCY_KEY_PATTERN = /^[ -~]{16,128}$/u;
const SIMPLE_PARAM_KEYWORDS = new Set(["type", "minLength", "maxLength", "minimum", "maximum", "enum", "const", "pattern", "format", "default", "description", "title"]);
function validDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === (value.length === 20 ? value.replace("Z", ".000Z") : value);
}
function compileParameterValidator(schema: Schema): (value: unknown) => boolean {
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref.split("/").at(-1)!;
    return value => validateNamed(ref, value);
  }
  const simple = Object.keys(schema).every(key => SIMPLE_PARAM_KEYWORDS.has(key))
    && (schema.type === undefined || ["string", "integer", "number", "boolean", "null"].includes(String(schema.type)))
    && (schema.format === undefined || schema.format === "date-time");
  if (simple) {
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
    return value => {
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
          if (match === null || (patternSource!.endsWith("$") && match.index + match[0].length !== value.length)) return false;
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
  const document = { ...schemas, $defs: { ...schemas.$defs, ParameterInput: schema } };
  return value => validateWithDocument(document, "ParameterInput", value);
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
  if (typeof entry.$ref === "string") return expandAccountSchema((schemas.$defs as Record<string, unknown>)[entry.$ref.split("/").at(-1)!]);
  return Object.fromEntries(Object.entries(entry).map(([key, child]) => [key, expandAccountSchema(child)]));
}

function schemaName(media: Media): string { return media.content["application/json"].schema.$ref.split("/").at(-1)!; }
function validParameter(schema: Schema, value: unknown): boolean {
  let validator = parameterValidators.get(schema);
  if (!validator) {
    validator = compileParameterValidator(schema);
    parameterValidators.set(schema, validator);
  }
  return validator(value);
}
export { isRecord };

/** Every URL segment/query/header comes from a fixed contract declaration. */
export function prepareOperation(config: AccountEnvironmentConfig, operation: AccountOperation, input: AccountOperationInput) {
  if (!isRecord(input) || Object.keys(input).some(key => !["params", "query", "body", "idempotencyKey"].includes(key))) throw accountErrors.invalid_request("Unexpected account operation input", { key: "common.error.invalid" });
  const { declaration } = operation, params = input.params ?? {}, query = input.query ?? {};
  if (!isRecord(params) || !isRecord(query)) throw accountErrors.invalid_request("Invalid account operation parameters", { key: "common.error.invalid" });
  for (const [values, location] of [[params, "path"], [query, "query"]] as const) {
    const declared = declaration.parameters.filter(parameter => parameter.in === location);
    if (Object.keys(values).some(key => !declared.some(parameter => parameter.name === key))) throw accountErrors.invalid_request("Unknown account operation parameter", { key: "common.error.invalid" });
    for (const parameter of declared) {
      const value = values[parameter.name];
      if ((value === undefined && parameter.required) || (value !== undefined && !validParameter(parameter.schema, value))) throw accountErrors.invalid_request("Invalid account operation parameter", { key: "common.error.invalid" });
    }
  }
  const key = declaration.parameters.find(parameter => parameter.name === "Idempotency-Key");
  if (key ? (typeof input.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey) || !validParameter(key.schema, input.idempotencyKey)) : input.idempotencyKey !== undefined) throw accountErrors.invalid_request("Invalid account idempotency key", { key: "common.error.invalid" });
  if (declaration.requestBody ? !validateNamed(schemaName(declaration.requestBody), input.body) : input.body !== undefined) throw accountErrors.invalid_request("Invalid account operation body", { key: "common.error.invalid" });
  if (isRecord(input.body)) {
    if ("clientId" in input.body && input.body.clientId !== config.clientId) throw accountErrors.forbidden("Account client does not match this Host", { key: "common.error.forbidden" });
    if ("redirectUri" in input.body && !config.redirectAllowlist.includes(String(input.body.redirectUri))) throw accountErrors.forbidden("Account callback is not registered", { key: "common.error.forbidden" });
  }
  const path = operation.path.replace(/\{([^}]+)\}/gu, (_, key: string) => encodeURIComponent(String(params[key])));
  const url = new URL(path, config.authOrigin);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  const requiresSession = declaration.security.length > 0 && !declaration.security.some(item => Object.keys(item).length === 0)
    || (isRecord(input.body) && declaration["x-session-required-purposes"]?.includes(String(input.body.purpose))) === true;
  return { url, requiresSession, requiresInitiator: declaration.parameters.some(parameter => parameter.name === "X-Auth-Initiator-Proof") };
}

export function parseOperationResponse(operation: AccountOperation, status: number, body: unknown): Record<string, unknown> | null {
  const media = operation.declaration.responses[String(status)];
  if (media?.content === undefined) return null;
  const parsed = parseResponseNamed(schemaName(media), body);
  return parsed.ok && isRecord(parsed.value) ? parsed.value : null;
}

export function validateOperationResponse(operation: AccountOperation, status: number, body: unknown): boolean {
  return parseOperationResponse(operation, status, body) !== null;
}

/** Noncredential product mappings are derived from the same frozen operation directory. */
export function centralAccountOperationForProduct(productOperationId: string): string {
  const direct: Readonly<Record<string, string>> = { productUpdateProfile: "updateProfile", productListLoginMethods: "listLoginMethods", productActivity: "recordActivity" };
  const id = productOperationId.startsWith("product_") ? productOperationId.slice("product_".length) : direct[productOperationId];
  if (!id) throw accountErrors.invalid_request("This product operation requires private authentication orchestration", { key: "common.error.invalid" });
  accountOperation(id);
  if (!Object.values(paths).some(methods => Object.values(methods).some(operation => operation.operationId === productOperationId))) throw accountErrors.invalid_request("Unknown product account operation", { key: "common.error.invalid" });
  return id;
}
