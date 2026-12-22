import { containsSensitiveKey, isSensitiveKey } from "@molis-ai/molis-work-contracts/platform/sensitive-keys";
import schemaDocument from "./upstream/schemas.json" with { type: "json" };
import type { Schema, SchemaDocument } from "./upstream/validate.js";
// Importing ./upstream/validate.js runs compileDocument(schemas.json) once at load time.
import "./upstream/validate.js";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const patternMatches = (pattern: string, value: string): boolean => {
  const match = new RegExp(pattern, "u").exec(value);
  // JS permits $ before a trailing line terminator; the shared subset uses strict end-of-input.
  return match !== null && (!pattern.endsWith("$") || match.index + match[0].length === value.length);
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export function validDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const parsed = new Date(value);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString() === (value.length === 20 ? value.replace("Z", ".000Z") : value)
  );
}

function validFormat(format: string, value: string): boolean {
  if (format === "date-time") return validDateTime(value);
  if (format === "email")
    return (
      /^[\x21-\x7e]+$/.test(value) &&
      !/[\r\n]/.test(value) &&
      /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(
        value,
      ) &&
      !value.startsWith(".") &&
      !value.includes("..") &&
      !value.includes(".@")
    );
  if (format === "local-path")
    return (
      value.startsWith("/") &&
      !value.startsWith("//") &&
      !/[\\\u0000-\u0020\u007f]/.test(value) &&
      !/%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)
    );
  if (format === "http-url" || format === "http-origin") {
    if (
      !/^https?:\/\//.test(value) ||
      [...value].some((c) => c.charCodeAt(0) < 33 || c.charCodeAt(0) > 126 || c === "\\") ||
      value.includes("*")
    )
      return false;
    try {
      const parsed = new URL(value);
      if (parsed.username || parsed.password || !parsed.hostname) return false;
      return format === "http-origin" ? value === parsed.origin : true;
    } catch {
      return false;
    }
  }
  return false;
}

type SanitizedMatch = { ok: true; value: unknown } | { ok: false };

function checkScalarsAndBounds(schema: Schema, value: unknown): boolean {
  if ("const" in schema && canonical(schema.const) !== canonical(value)) return false;
  if (schema.enum && !(schema.enum as unknown[]).some((item) => canonical(item) === canonical(value))) return false;
  if (schema.type) {
    const checks: Record<string, boolean> = {
      object: isObject(value),
      array: Array.isArray(value),
      string: typeof value === "string",
      integer: typeof value === "number" && Number.isSafeInteger(value),
      number: typeof value === "number" && Number.isFinite(value),
      boolean: typeof value === "boolean",
      null: value === null,
    };
    if (!checks[String(schema.type)]) return false;
  }
  if (typeof value === "string") {
    const length = [...value].length;
    if (length < Number(schema.minLength ?? 0) || length > Number(schema.maxLength ?? Infinity)) return false;
    if (schema.pattern && !patternMatches(String(schema.pattern), value)) return false;
    if (schema.format && !validFormat(String(schema.format), value)) return false;
  }
  if (
    typeof value === "number" &&
    (value < Number(schema.minimum ?? -Infinity) || value > Number(schema.maximum ?? Infinity))
  )
    return false;
  if (Array.isArray(value)) {
    if (value.length < Number(schema.minItems ?? 0) || value.length > Number(schema.maxItems ?? Infinity)) return false;
    if (schema.uniqueItems && new Set(value.map(canonical)).size !== value.length) return false;
  }
  return true;
}

function sanitizeValue(document: SchemaDocument, schema: Schema, value: unknown): SanitizedMatch {
  if (schema.$ref) {
    const refResult = sanitizeValue(document, document.$defs[String(schema.$ref).slice(8)], value);
    if (!refResult.ok) return { ok: false };
    value = refResult.value;
  }
  if (schema.oneOf) {
    const matched = (schema.oneOf as Schema[])
      .map((s) => sanitizeValue(document, s, value))
      .filter((r): r is { ok: true; value: unknown } => r.ok);
    if (matched.length !== 1) return { ok: false };
    value = matched[0].value;
  }
  if (schema.anyOf) {
    let first: { ok: true; value: unknown } | undefined;
    for (const s of schema.anyOf as Schema[]) {
      const candidate = sanitizeValue(document, s, value);
      if (candidate.ok) {
        first = candidate;
        break;
      }
    }
    if (!first) return { ok: false };
    value = first.value;
  }
  if (schema.allOf) {
    const merged: Record<string, unknown> = {};
    let sawObject = false;
    for (const s of schema.allOf as Schema[]) {
      const candidate = sanitizeValue(document, s, value);
      if (!candidate.ok) return { ok: false };
      if (isObject(candidate.value)) {
        sawObject = true;
        Object.assign(merged, candidate.value);
      }
    }
    if (sawObject) value = merged;
  }
  if (schema.not && sanitizeValue(document, schema.not as Schema, value).ok) return { ok: false };
  if (!checkScalarsAndBounds(schema, value)) return { ok: false };
  if (Array.isArray(value) && schema.items) {
    const items: unknown[] = [];
    for (const item of value) {
      const result = sanitizeValue(document, schema.items as Schema, item);
      if (!result.ok) return { ok: false };
      items.push(result.value);
    }
    return { ok: true, value: items };
  }
  if (isObject(value)) {
    const keys = Object.keys(value);
    if (schema.required && !(schema.required as string[]).every((key) => Object.hasOwn(value, key)))
      return { ok: false };
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (schema.propertyNames && !sanitizeValue(document, schema.propertyNames as Schema, key).ok)
        return { ok: false };
      if (Object.hasOwn(properties, key)) {
        const result = sanitizeValue(document, properties[key], value[key]);
        if (!result.ok) return { ok: false };
        out[key] = result.value;
      } else if (schema.additionalProperties === false) {
        // Response forward-compatibility (3C #1): block sensitive credential/proof keys, drop ordinary unknown keys.
        if (isSensitiveKey(key) || containsSensitiveKey(value[key])) return { ok: false };
      } else if (isObject(schema.additionalProperties)) {
        const result = sanitizeValue(document, schema.additionalProperties, value[key]);
        if (!result.ok) return { ok: false };
        out[key] = result.value;
      } else {
        out[key] = value[key];
      }
    }
    const outLength = Object.keys(out).length;
    if (outLength < Number(schema.minProperties ?? 0) || outLength > Number(schema.maxProperties ?? Infinity))
      return { ok: false };
    return { ok: true, value: out };
  }
  return { ok: true, value };
}

const document: SchemaDocument = schemaDocument;

/** Response validation that ignores and strips ordinary unknown fields while blocking sensitive keys (3C #1). */
export function parseResponseNamed(name: string, value: unknown): SanitizedMatch {
  if (!Object.hasOwn(document.$defs, name)) throw new Error(`contract: unknown schema ${name}`);
  return sanitizeValue(document, document.$defs[name], value);
}
