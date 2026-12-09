/** A JSON value: what crosses every boundary that carries plugin data as data (settings, blueprints, declarations, stored rows). */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Deliberately bounded JSON Schema subset. Unknown keywords are rejected. */
export interface JsonSchema {
  type: 'null' | 'boolean' | 'number' | 'integer' | 'string' | 'array' | 'object';
  description?: string;
  enum?: JsonValue[];
  const?: JsonValue;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: false;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  format?: 'date' | 'date-time' | 'uri';
  minimum?: number;
  maximum?: number;
}

/** Matches a non-null object that is not an array. Prototype and own keys are not restricted. Contracts own it so their own
 * readers and every package above them use one copy; the SDK re-exports it. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Raw UTF-16 code unit order, the same on every host whatever its language. Anything that ends up in a digest, a
 * signature or a stored comparison sorts with this; `localeCompare` is only for what a person reads. The SDK re-exports it. */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
