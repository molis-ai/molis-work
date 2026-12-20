/**
 * Whether an owner's schema keeps a protocol's shape, read for meaning rather than bytes: key order, added descriptions and annotations,
 * extra optional fields and an omitted optional `output_schema` do not matter. One check for the SDK (on a Manifest) and the platform's
 * services (on a directory), so every owner is held to the same reading.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const branchesOf = (schema: Record<string, unknown>, key: "anyOf" | "oneOf" | "allOf"): Record<string, unknown>[] | undefined => {
  const value = schema[key];
  return Array.isArray(value) && value.length > 0 && value.every(isRecord) ? value : undefined;
};

const unionBranches = (schema: Record<string, unknown>): Record<string, unknown>[] | undefined =>
  branchesOf(schema, "anyOf") ?? branchesOf(schema, "oneOf");

function withCombinatorBase(base: Record<string, unknown>, branch: Record<string, unknown>, keys: readonly ("anyOf" | "oneOf" | "allOf")[]): Record<string, unknown> {
  const rest = { ...base };
  for (const key of keys) delete rest[key];
  return { ...rest, ...branch };
}

// A reader accepts every protocol argument and guarantees the common result fields. Owners may describe more fields or annotations.
function schemaFits(actual: unknown, expected: Record<string, unknown>, input: boolean): boolean {
  if (!isRecord(actual)) return false;
  const expUnion = unionBranches(expected);
  const actUnion = unionBranches(actual);
  if (expUnion) {
    if (input) {
      if (!expUnion.every(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["anyOf", "oneOf"]), true))) return false;
    } else if (actUnion) {
      if (!actUnion.every(actualBranch => {
        const mergedActual = withCombinatorBase(actual, actualBranch, ["anyOf", "oneOf"]);
        return expUnion.some(expectedBranch => schemaFits(mergedActual, withCombinatorBase(expected, expectedBranch, ["anyOf", "oneOf"]), false));
      })) return false;
    } else if (!expUnion.some(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["anyOf", "oneOf"]), false))) {
      return false;
    }
    return true;
  } else if (actUnion) {
    const merged = actUnion.map(branch => withCombinatorBase(actual, branch, ["anyOf", "oneOf"]));
    return input ? merged.some(branch => schemaFits(branch, expected, true)) : merged.every(branch => schemaFits(branch, expected, false));
  }
  const expAll = branchesOf(expected, "allOf");
  const actAll = branchesOf(actual, "allOf");
  if (expAll) {
    if (!input) {
      if (!expAll.every(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["allOf"]), false))) return false;
    } else if (actAll) {
      const mergedActual = actAll.map(branch => withCombinatorBase(actual, branch, ["allOf"]));
      const mergedExpected = expAll.map(branch => withCombinatorBase(expected, branch, ["allOf"]));
      if (!mergedActual.every(actualBranch => mergedExpected.some(expectedBranch => schemaFits(actualBranch, expectedBranch, true)))) return false;
    } else if (!expAll.some(branch => schemaFits(actual, withCombinatorBase(expected, branch, ["allOf"]), true))) {
      return false;
    }
    return true;
  } else if (actAll) {
    const merged = actAll.map(branch => withCombinatorBase(actual, branch, ["allOf"]));
    return input ? merged.every(branch => schemaFits(branch, expected, true)) : merged.some(branch => schemaFits(branch, expected, false));
  }
  // Every input accepted by the protocol must fit the owner. For results, the inclusion runs the other way.
  const [offered, accepted] = input ? [expected, actual] : [actual, expected];
  for (const key of ["maxLength", "maximum", "maxItems", "maxProperties"]) {
    const limit = accepted[key], bound = offered[key];
    if (typeof limit === "number" && (typeof bound !== "number" || bound > limit)) return false;
  }
  for (const key of ["minLength", "minimum", "minItems", "minProperties"]) {
    const limit = accepted[key], bound = offered[key] ?? (key === "minimum" ? undefined : 0);
    if (typeof limit === "number" && (typeof bound !== "number" || bound < limit)) return false;
  }
  if (accepted.pattern !== undefined && accepted.pattern !== offered.pattern) return false;
  if (accepted.const !== undefined && accepted.const !== offered.const) return false;
  if (input && Array.isArray(actual.enum) && !Array.isArray(expected.enum) && !actual.enum.includes(expected.const)) return false;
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

