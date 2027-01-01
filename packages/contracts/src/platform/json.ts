/** A JSON value: what crosses every boundary that carries plugin data as data (settings, blueprints, declarations, stored rows). */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

interface JsonSchemaKeywords {
  description?: string;
  enum?: JsonValue[];
  const?: JsonValue;
}

/**
 * Deliberately bounded JSON Schema subset. Unknown keywords are rejected. One branch per `type`, with the keywords the SDK's
 * `assertJsonSchema` accepts for it: an array names its `items`, and an object names its `properties` and its `required` list
 * (empty when every field is optional), so a schema that compiles is one the check accepts.
 */
export type JsonSchema =
  | (JsonSchemaKeywords & { type: 'null' | 'boolean' })
  | (JsonSchemaKeywords & { type: 'number' | 'integer'; minimum?: number; maximum?: number })
  | (JsonSchemaKeywords & { type: 'string'; minLength?: number; maxLength?: number; format?: 'date' | 'date-time' | 'uri' })
  | (JsonSchemaKeywords & { type: 'array'; items: JsonSchema; minItems?: number; maxItems?: number })
  | (JsonSchemaKeywords & { type: 'object'; properties: Record<string, JsonSchema>; required: string[]; additionalProperties?: false })
  | (JsonSchemaKeywords & { anyOf: readonly JsonSchema[] });

/** Matches a non-null object that is not an array. Prototype and own keys are not restricted. Contracts own it so their own
 * readers and every package above them use one copy; the SDK re-exports it. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Keep record entries in order, including repeated references. */
export function recordItems(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Keep string entries in order, including empty strings and repeats. */
export function stringItems(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** JSON for script text. Escape only the character that can start an HTML tag, preserving the other bytes. */
export function jsonForScriptText(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

/** Raw text, including whitespace. The optional limit counts UTF-16 code units. */
export function isNonEmptyString(value: unknown, max?: number): value is string {
  return typeof value === "string" && value.length > 0 && (max === undefined || value.length <= max);
}

/** For JSON records with a list of distinct required fields. */
export function hasExactOwnKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && !keys.some(key => !Object.hasOwn(value, key));
}

/** Do not trim the caller's value. Whitespace counts only when deciding whether it is blank. */
export function isNonBlankText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Raw UTF-16 code unit order, the same on every host whatever its language. Anything that ends up in a digest, a
 * signature or a stored comparison sorts with this; `localeCompare` is only for what a person reads. The SDK re-exports it. */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
