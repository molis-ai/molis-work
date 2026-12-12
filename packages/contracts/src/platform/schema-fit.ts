/**
 * Whether an owner's schema keeps a protocol's shape, read for meaning rather than bytes: key order, added descriptions and annotations,
 * extra optional fields and an omitted optional `output_schema` do not matter. One check for the SDK (on a Manifest) and the platform's
 * services (on a directory), so every owner is held to the same reading.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// A reader accepts every protocol argument and guarantees the common result fields. Owners may describe more fields or annotations.
function schemaFits(actual: unknown, expected: Record<string, unknown>, input: boolean): boolean {
  if (!isRecord(actual)) return false;
  if (expected.const !== undefined && actual.const !== expected.const) return false;
  if (Array.isArray(expected.enum)) {
    if (!Array.isArray(actual.enum)) return false;
    const expectedSet = new Set(expected.enum);
    const actualSet = new Set(actual.enum);
    if (input ? !expected.enum.every(v => actualSet.has(v)) : !actual.enum.every(v => expectedSet.has(v))) return false;
  }
  if (expected.type !== undefined) {
    const declared = Array.isArray(actual.type) ? actual.type : [actual.type];
    const types = Array.isArray(expected.type) ? expected.type : [expected.type];
    if (!declared.length || !(input ? types.every(type => declared.includes(type)) : declared.every(type => types.includes(type)))) return false;
  }
  if (isRecord(expected.items) && !schemaFits(actual.items, expected.items, input)) return false;
  if (!isRecord(expected.properties)) return true;
  const properties = actual.properties;
  if (!isRecord(properties)) return false;
  const required = Array.isArray(expected.required) ? expected.required : [];
  const guaranteed = Array.isArray(actual.required) ? actual.required : [];
  if (input ? guaranteed.some(key => !required.includes(key)) : required.some(key => !guaranteed.includes(key))) return false;
  return Object.entries(expected.properties).every(([key, field]) => isRecord(field)
    && (!input && !required.includes(key) && !(key in properties) || schemaFits(properties[key], field, input)));
}

/** Structural protocol schema check: tolerates added descriptions/annotations and omitted optional `output_schema`. */
export function protocolSchemaFits(actual: unknown, expected: Record<string, unknown>, input: boolean): boolean {
  if (!input && actual === undefined) return true;
  return schemaFits(actual, expected, input);
}

