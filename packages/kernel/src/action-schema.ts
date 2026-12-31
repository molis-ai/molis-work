import { isDeepStrictEqual } from "node:util";
import { isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { Ajv, type AnySchemaObject, type ErrorObject, type ValidateFunction } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { ActionError, inputMismatchTextKey, type ActionInputMismatch, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";

/** A contract's validator. Its schema is known to compile; the validating code is built the first time it validates. */
export interface ActionValidator {
  (value: unknown): boolean;
  errors?: ErrorObject[] | null;
}

/**
 * An action's input keeps only the fields its schema declares (batch 113 W1-b). Objects are open, so an undeclared field is ignored, never
 * refused; it also never reaches the handler, which keeps identity and owner fields out of a handler that copies its input on (C-05).
 * A field counts as declared when the object, one of its `allOf` branches, or an `anyOf`/`oneOf` branch the value satisfies names it:
 * a field only another branch declares is dropped too, so a handler that tells the branches apart by which fields are present still
 * sees the branch that was checked. A field more than one of them names is kept as it came; a map, an explicitly open object, a
 * `$ref`, or an object whose `anyOf`/`oneOf` no branch fits is left as it came (so the check refuses what it would have refused).
 */
export function withoutUndeclared(schema: unknown, value: unknown, dialect?: unknown): unknown {
  if (!isRecord(schema)) return value;
  const $schema = dialect ?? schema.$schema;
  if (Array.isArray(value)) {
    // A tuple checks each place with its own schema and the rest with the remainder: draft-07 writes `items` as a list with
    // `additionalItems`, a 2020-12 schema `prefixItems` with `items`.
    const tuple = Array.isArray(schema.prefixItems) ? schema.prefixItems as unknown[] : Array.isArray(schema.items) ? schema.items as unknown[] : null;
    const rest = tuple ? (Array.isArray(schema.prefixItems) ? schema.items : schema.additionalItems) : schema.items;
    // A list described only by its `oneOf`/`anyOf`/`allOf` branches (a value that is text, a number or a list of picks, say) keeps what
    // the one branch it satisfies declares; with more than one, nothing tells which, and it is kept as given.
    if (!tuple && !isRecord(rest)) {
      const branches = [...(Array.isArray(schema.allOf) ? schema.allOf as unknown[] : []),
        ...[schema.anyOf, schema.oneOf].flatMap(list => Array.isArray(list) ? list.filter(branch => satisfies(branch, value, $schema)) : [])];
      return branches.length === 1 ? withoutUndeclared(branches[0], value, $schema) : value;
    }
    return value.map((item, index) => tuple && index < tuple.length ? withoutUndeclared(tuple[index], item, $schema)
      : isRecord(rest) ? withoutUndeclared(rest, item, $schema) : item);
  }
  if (!isRecord(value)) return value;
  const shapes = declaredShapes(schema, value, $schema);
  if (!shapes || (shapes.size === 0 && !isRecord(schema.properties))) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => shapes.has(key))
    .map(([key, item]) => {
      const shape = shapes.get(key);
      return [key, shape === undefined ? item : withoutUndeclared(shape, item, $schema)];
    }));
}

/**
 * Where `withoutUndeclared` left fields out: each as a path of field names (`a.b`, `items[].c`), never a value. A developer reads it in the
 * diagnostic call log to find a misspelled field; nothing refuses or shows it.
 */
export function undeclaredFields(given: unknown, kept: unknown, path = ""): string[] {
  if (Array.isArray(given) && Array.isArray(kept)) return [...new Set(given.flatMap((item, index) => undeclaredFields(item, kept[index], `${path}[]`)))];
  if (!isRecord(given) || !isRecord(kept) || given === kept) return [];
  return Object.keys(given).flatMap(key => Object.hasOwn(kept, key) ? undeclaredFields(given[key], kept[key], path ? `${path}.${key}` : key) : [path ? `${path}.${key}` : key]);
}

/**
 * Each declared field and its one schema (`undefined` when more than one names it); `null` when the object takes fields it does not name or
 * says what to do with them. `additionalProperties: false` is that author's choice to refuse an undeclared field rather than drop it (C-08:
 * a write whose narrowing fields are optional would otherwise run on "all" after a misspelled one is dropped), so it is left to the check.
 */
function declaredShapes(schema: Record<string, unknown>, value: Record<string, unknown>, $schema: unknown): Map<string, unknown> | null {
  if (schema.additionalProperties !== undefined || Object.hasOwn(schema, "patternProperties") || Object.hasOwn(schema, "$ref")) return null;
  // A condition can depend on a field declared only in the test. Dropping it could flip the branch before validation.
  if (["if", "dependentSchemas", "dependencies", "unevaluatedProperties"].some(key => Object.hasOwn(schema, key))) return null;
  const shapes = new Map<string, unknown>();
  if (isRecord(schema.properties)) for (const [key, shape] of Object.entries(schema.properties)) shapes.set(key, shape);
  const { anyOf, oneOf } = branchesOf(schema);
  const anyMatched = anyOf.filter(branch => satisfies(branch, value, $schema));
  const oneMatched = oneOf.filter(branch => satisfies(branch, value, $schema));
  // No branch fits: dropping fields here could turn a value the schema refuses into one it accepts (a field only the right branch
  // declares, dropped along with the wrong one's), so the value is kept as it came and the check refuses it.
  if ((anyOf.length && !anyMatched.length) || (oneOf.length && !oneMatched.length)) return null;
  const branches = [...(Array.isArray(schema.allOf) ? schema.allOf as unknown[] : []), ...anyMatched, ...oneMatched];
  for (const branch of branches) {
    if (!isRecord(branch)) return null;
    const inner = declaredShapes(branch, value, $schema);
    // A branch that is any object at all lets every field through.
    if (!inner || (inner.size === 0 && branch.type === "object" && !isRecord(branch.properties))) return null;
    for (const [key, shape] of inner) shapes.set(key, shapes.has(key) && shapes.get(key) !== shape ? undefined : shape);
  }
  return shapes;
}

/**
 * Objects are open (W1-b), so `oneOf` or `anyOf` branches told apart only by which fields are present would overlap: a half-pinned material
 * would pass as a plain one, a state could borrow another state's fields. Each object branch therefore also requires the fields only a
 * sibling declares to be absent: the same split as before, while a field no branch declares stays free. A field the enclosing object
 * declares itself is shared, not a sibling's: branches that only narrow it (`anyOf` "at least one of the counts is above zero") still overlap.
 */
function exclusiveBranches(branches: readonly unknown[], shared: Iterable<string> = []): unknown[] {
  const common = new Set(shared);
  const keys = branches.map(branch => isRecord(branch) && isRecord(branch.properties) ? Object.keys(branch.properties) : null);
  return branches.map((branch, index) => {
    const own = keys[index];
    if (!own || !isRecord(branch)) return branch;
    const others = [...new Set(keys.flatMap((names, at) => at === index || !names ? [] : names.filter(name => !own.includes(name) && !common.has(name))))];
    return others.length ? { allOf: [branch, { not: { anyOf: others.map(name => ({ required: [name] })) } }] } : branch;
  });
}

/** The schema as it is compiled: every `oneOf` and `anyOf` of objects made exclusive, nothing else changed. */
function withExclusiveBranches(schema: unknown, key?: string): unknown {
  if (key === "const" || key === "enum" || key === "default" || key === "examples") return schema;
  if (Array.isArray(schema)) return schema.map(item => withExclusiveBranches(item));
  if (!isRecord(schema)) return schema;
  const out = Object.fromEntries(Object.entries(schema).map(([name, item]) => [name, key === "properties" ? withExclusiveBranches(item) : withExclusiveBranches(item, name)]));
  const shared = isRecord(out.properties) ? Object.keys(out.properties) : [];
  return {
    ...out,
    ...(Array.isArray(out.oneOf) ? { oneOf: exclusiveBranches(out.oneOf, shared) } : {}),
    ...(Array.isArray(out.anyOf) ? { anyOf: exclusiveBranches(out.anyOf, shared) } : {}),
  };
}

/**
 * A registered contract's `anyOf`/`oneOf` as `declaredShapes` reads them, each made exclusive once: the kernel's clone of a contract never
 * changes (`freezeActionDeclaration`), so neither do they, and their checks are kept with them (review 10: no per-call rebuild or
 * re-serialising of a branch on the call path). A schema the kernel did not freeze is read afresh each time.
 */
const branchesMade = new WeakMap<object, { anyOf: unknown[]; oneOf: unknown[] }>();
const madeBranches = new WeakSet<object>();
function branchesOf(schema: Record<string, unknown>): { anyOf: unknown[]; oneOf: unknown[] } {
  const made = branchesMade.get(schema);
  if (made) return made;
  const shared = isRecord(schema.properties) ? Object.keys(schema.properties) : [];
  const branches = { anyOf: Array.isArray(schema.anyOf) ? exclusiveBranches(schema.anyOf, shared) : [], oneOf: Array.isArray(schema.oneOf) ? exclusiveBranches(schema.oneOf, shared) : [] };
  if (immutableDeclarations.has(schema)) {
    for (const branch of [...branches.anyOf, ...branches.oneOf]) if (isRecord(branch)) madeBranches.add(branch);
    branchesMade.set(schema, branches);
  }
  return branches;
}

/** The check of each branch that never changes, by the dialect it was read in (`null`: it does not compile alone). */
const branchChecks = new WeakMap<object, Map<unknown, ValidateFunction | null>>();

/** A branch that cannot be checked on its own (it refers elsewhere) counts as satisfied, so its fields are kept rather than lost. */
function satisfies(branch: unknown, value: unknown, $schema: unknown): boolean {
  if (!isRecord(branch)) return true;
  const kept = immutableDeclarations.has(branch) || madeBranches.has(branch);
  let checks = kept ? branchChecks.get(branch) : undefined;
  let validate = checks?.get($schema);
  if (validate === undefined) {
    try { validate = compileActionSchema(($schema === undefined ? branch : { ...branch, $schema }) as ActionSchema); }
    catch { validate = null; }
    if (kept) {
      if (!checks) branchChecks.set(branch, checks = new Map());
      checks.set($schema, validate);
    }
  }
  return validate === null || validate(value) === true;
}

/** No coercion/default injection: callers must send the data the handler receives. */
export function compileActionSchema(schema: ActionSchema): ValidateFunction {
  return schemaCompiler().compile(schema);
}

/**
 * Schemas known to compile, by dialect and exact schema text, with their validator once one is built. Every project registers the
 * same built-in contracts again (Goals alone is about 350 KB of schema), so each is checked once per process. A schema compiles alone
 * (its references are removed after it), so whether it compiles, and its validator, depend on nothing but this text: a changed
 * contract is another key, and a failed compile is not kept.
 */
interface CheckedSchema { validate?: ValidateFunction }
const known = new Map<string, CheckedSchema>();
const checkedSnapshots = new WeakMap<ActionSchema, CheckedSchema>();
type ActionContracts = readonly { action: { input_schema: ActionSchema; output_schema?: ActionSchema } }[];
const actionSchemas = (definitions: ActionContracts) =>
  definitions.flatMap(({ action }) => action.output_schema ? [action.input_schema, action.output_schema] : [action.input_schema]);
const dialectOf = (schema: ActionSchema) => schema.$schema === "https://json-schema.org/draft/2020-12/schema" ? "2020" as const : "draft7" as const;
const schemaKey = (schema: ActionSchema) => dialectOf(schema) + JSON.stringify(schema);
const KNOWN_LIMIT = 4096;
/** What a checked schema's generated code is replaced with: the check needs the generation (where a schema is refused), not the function. */
const CHECKED = "return function validate() { return true; }";

/**
 * Reuse dialect metadata within one registration, never another business schema's references. A schema is checked here, by
 * generating its validating code, which is where Ajv refuses a schema that does not compile; the validator itself is built the first
 * time it validates, since most of a Host's contracts are never called in a session.
 */
export function createActionSchemaCompiler(): (schema: ActionSchema) => ActionValidator {
  return schemaCompiler().check;
}

/** The build checks the exact JSON it ships, with the same compiler as a live registration. */
export function checkCatalogActionSchemas(definitions: ActionContracts): string {
  const schemas = actionSchemas(definitions);
  const check = createActionSchemaCompiler();
  for (const schema of schemas) check(schema);
  return sha256Json(schemas);
}

/** Only the Host's build supplies the check result. Changed contents go through the ordinary registration check. */
export function freezeCatalogActions(definitions: ActionContracts, checkedDigest: string): void {
  freezeActionDeclaration(definitions);
  const schemas = actionSchemas(definitions);
  if (sha256Json(schemas) !== checkedDigest) return;
  for (const schema of schemas) checkedSnapshots.set(schema, {});
}

/** The schemas of the Host's own contracts the build checked, by the digest of their key. */
const shipped = new Set<string>();

/** For the build: checks the Host's own contracts as a registration would, and names each schema that passed by its digest. */
export function checkedSchemaDigests(definitions: ActionContracts): string[] {
  const check = createActionSchemaCompiler();
  return [...new Set(actionSchemas(definitions).map(schema => { check(schema); return sha256Json(schemaKey(schema)); }))].sort();
}

/**
 * What the build checked of the Host's own contracts (`checkedSchemaDigests`), so that a start compiles none of them again. A schema with
 * any other text, a person's rule or an installed plugin's among them, goes through the ordinary check.
 */
export function trustCheckedSchemas(digests: readonly string[]): void { for (const digest of digests) shipped.add(digest); }

/** The entry of a schema already known to compile, in this process or by the build. */
function checkedEntry(key: string): CheckedSchema | undefined {
  const entry = known.get(key);
  return entry ?? (shipped.size && shipped.has(sha256Json(key)) ? remember(key, {}) : undefined);
}

function remember(key: string, entry: CheckedSchema): CheckedSchema {
  known.set(key, entry);
  if (known.size > KNOWN_LIMIT) known.delete(known.keys().next().value!);
  return entry;
}

/** Keep the checked contract, not the registration's Ajv instance and its code generation scope. */
function lazyValidator(schema: ActionSchema, entry: CheckedSchema): ActionValidator {
  const validator: ActionValidator = value => {
    const validate = entry.validate ??= compileActionSchema(schema);
    const valid = validate(value);
    validator.errors = validate.errors;
    return valid;
  };
  return validator;
}

function schemaCompiler(): { check(schema: ActionSchema): ActionValidator; compile(schema: ActionSchema): ValidateFunction } {
  let checking: ActionSchema | undefined;
  // Ajv's optimiser only rewrites the generated code, for the same results; it costs about half of a compile. Only the schema being
  // checked gets the placeholder: a meta schema or another root it refers to is compiled in full and kept by this instance.
  // `strict: false` also turns off `strictNumbers`, and then an `integer` takes Infinity (JSON reads `1e400` as that).
  const options = { allErrors: true, strict: false, strictSchema: true, strictNumbers: true, validateFormats: true,
    code: { optimize: false, process: (source: string, env?: { root: { schema: unknown } }) => env && env.root.schema === checking ? CHECKED : source } };
  const instances: Partial<Record<"draft7" | "2020", Ajv | Ajv2020>> = {};
  return {
    check(schema) {
      const immutable = immutableDeclarations.has(schema);
      const checked = immutable && checkedSnapshots.get(schema);
      if (checked) return lazyValidator(schema, checked);
      const key = schemaKey(schema);
      let entry = checkedEntry(key);
      if (!entry) {
        checking = schema;
        try { compileFresh(schema); } finally { checking = undefined; }
        entry = remember(key, {});
      }
      if (immutable) checkedSnapshots.set(schema, entry);
      return lazyValidator(schema, entry);
    },
    compile(schema) {
      const key = schemaKey(schema), entry = known.get(key);
      if (entry?.validate) return entry.validate;
      const validate = compileFresh(schema);
      if (entry) entry.validate = validate; else remember(key, { validate });
      return validate;
    },
  };
  function compileFresh(schema: ActionSchema): ValidateFunction {
    const dialect = dialectOf(schema);
    let ajv = instances[dialect];
    if (!ajv) {
      ajv = dialect === "2020" ? new Ajv2020(options) : new Ajv(options);
      addFormats.default(ajv);
      // What a field is called in its declarer's own dictionary: for the person's page only, so it says nothing about the value.
      ajv.addKeyword({ keyword: "title_text", metaSchema: TEXT_REF_SCHEMA });
      // AJV installs this built-in alias as a string reference, which removeSchema()
      // would discard. Register its original meta schema under the same public key
      // so cleanup retains it and business schemas still cannot claim that identity.
      const metaAlias = "http://json-schema.org/schema";
      const meta = ajv.getSchema(metaAlias)!;
      ajv.removeSchema(metaAlias);
      ajv.addMetaSchema(meta.schema as AnySchemaObject, metaAlias, false);
      instances[dialect] = ajv;
    }
    const compiled = withExclusiveBranches(schema) as ActionSchema;
    // The placeholder is chosen by identity: point it at the schema Ajv really gets.
    if (checking === schema) checking = compiled;
    try { return ajv.compile(compiled); }
    catch (error) { throw new ActionError("actions.schema_invalid", "Action schema compilation failed", { text_key: "common.error.invalid", cause: error }); }
    finally { ajv.removeSchema(); }
  }
}

/**
 * Check a set of definitions' contracts ahead of their registration, yielding after each fresh compile, so that registering
 * them (which checks synchronously, and refuses an invalid schema there) finds them checked. A schema that does not compile is
 * left for that registration to refuse.
 */
export async function precompileActionSchemas(definitions: ActionContracts): Promise<void> {
  const compile = createActionSchemaCompiler();
  for (const schema of actionSchemas(definitions)) {
    try {
      if (checkedSnapshots.has(schema) || checkedEntry(schemaKey(schema))) continue;
      compile(schema);
    } catch { /* The registration that uses it refuses it. */ }
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

export function validateActionValue(validate: ActionValidator, value: unknown, side: "input" | "output", classify?: (errors: readonly ErrorObject[]) => void): void {
  if (validate(value)) return;
  const violations = validate.errors ?? [];
  classify?.(violations);
  // Report paths and constraints, never the user's values or credentials.
  const detail = violations.map(e => `${e.instancePath || "/"} ${e.keyword}`).join(", ");
  // An input is the caller's to fix, so it also names the shared words that say which field and why (a mismatch of the whole input, the
  // kind's own sentence), and an exit reads those, never this sentence; a result that does not fit is ours.
  const inputError = side === "input" ? violations.find(row => !GATHERING_KEYWORDS.has(row.keyword)) ?? violations[0] : undefined;
  const words = side === "input" ? inputMismatchWords(inputError) ?? { text_key: "common.error.invalid" } : { text_key: "common.error.internal" };
  // For an input, the fields that broke which rule as data (paths and keywords only, at most three, each once, a branch's own rule
  // before the keywords that only gather branches), so no reader parses `detail`.
  const fields = [...violations.filter(row => !GATHERING_KEYWORDS.has(row.keyword)), ...violations.filter(row => GATHERING_KEYWORDS.has(row.keyword))]
    .map(row => ({ path: row.instancePath || "/", rule: row.keyword }))
    .filter((field, index, all) => all.findIndex(other => other.path === field.path && other.rule === field.rule) === index).slice(0, 3);
  throw new ActionError(`actions.${side}_invalid`, `Action ${side} failed validation: ${detail}`, {
    ...words, ...(inputError ? { details: { instance_path: inputError.instancePath, fields } } : {}),
  });
}

/** The rules a person can be told about by name; any other is `other`. */
const INPUT_MISMATCH_RULES: Readonly<Record<string, ActionInputMismatch>> = {
  required: "required", dependentRequired: "required", type: "type", maxLength: "too_long", minLength: "too_short", maxItems: "too_many",
  minItems: "too_few", maximum: "at_most", minimum: "at_least", exclusiveMaximum: "below", exclusiveMinimum: "above", enum: "not_allowed",
  const: "not_allowed", format: "format", pattern: "format",
};
const BOUNDED_RULES: ReadonlySet<ActionInputMismatch> = new Set(["too_long", "too_short", "too_many", "too_few", "at_most", "at_least", "below", "above"]);
/** Keywords that only gather their branches' errors: a branch's own error says more. */
const GATHERING_KEYWORDS: ReadonlySet<string> = new Set(["anyOf", "oneOf", "allOf", "not", "if", "then", "else"]);

/**
 * The shared words for an input that does not fit (batch 113 B-14): the first field that does not fit, by its path in the input, and the
 * rule it breaks with the schema's bound. A mismatch of the whole input names no field: undefined, and the caller names the kind's own sentence.
 */
function inputMismatchWords(error: ErrorObject | undefined): { text_key: string; text_args: Record<string, string | number> } | undefined {
  if (!error) return undefined;
  const path = error.instancePath.split("/").slice(1).map(segment => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
  const named = Object.hasOwn(INPUT_MISMATCH_RULES, error.keyword) ? INPUT_MISMATCH_RULES[error.keyword]! : "other";
  const { missingProperty, limit } = error.params as { missingProperty?: unknown; limit?: unknown };
  if (named === "required" && typeof missingProperty === "string") path.push(missingProperty);
  if (!path.length) return undefined;
  const bounded = typeof limit === "number" && Number.isFinite(limit);
  const rule = BOUNDED_RULES.has(named) && !bounded ? "other" : named;
  return { text_key: inputMismatchTextKey(rule), text_args: { field: path.join(" › "), ...(BOUNDED_RULES.has(rule) ? { limit: limit as number } : {}) } };
}

/**
 * Which parts of the schema the last value `validate` checked did not fit, for a record someone else reads later: the schema's own paths
 * and constraints, never the value's (a key of a record can be what a person typed), so nothing of the value reaches it.
 */
export function schemaMismatch(validate: ActionValidator): string[] {
  return [...new Set((validate.errors ?? []).map(e => `${e.schemaPath} ${e.keyword}`))];
}

/** Check an input the way the action service does: undeclared fields dropped, then the schema. Answers what the handler would get. */
export function assertActionInput(schema: ActionSchema, value: unknown): unknown {
  const kept = withoutUndeclared(schema, value);
  validateActionValue(compileActionSchema(schema), kept, "input");
  return kept;
}

const frozenSchemaAccepts = new WeakMap<object, WeakMap<object, boolean>>();
const immutableDeclarations = new WeakSet<object>();

const snapshots = new WeakMap<object, object>();

export function isActionSnapshot(value: object): boolean { return immutableDeclarations.has(value); }

/** An author can reuse a declaration across providers, and can also edit it between registrations. */
export function snapshotActionDeclaration<T extends object>(value: T): T {
  if (immutableDeclarations.has(value)) return value;
  const previous = snapshots.get(value);
  if (previous && isDeepStrictEqual(previous, value)) return previous as T;
  const snapshot = freezeActionDeclaration(structuredClone(value));
  snapshots.set(value, snapshot);
  return snapshot;
}

/** Freeze and track the kernel's private clones, including every nested schema. */
export function freezeActionDeclaration<T>(value: T): T {
  if (value && typeof value === "object" && !immutableDeclarations.has(value)) {
    Object.freeze(value);
    immutableDeclarations.add(value);
    for (const child of Object.values(value)) freezeActionDeclaration(child);
  }
  return value;
}

/** Conservative assignability. Unsupported relations require an explicit conversion. */
export function actionSchemaAccepts(target: ActionSchema, source: ActionSchema): boolean {
  const immutable = immutableDeclarations.has(target) && immutableDeclarations.has(source);
  if (immutable) {
    const hit = frozenSchemaAccepts.get(target)?.get(source);
    if (hit !== undefined) return hit;
  }
  const accepted = computeSchemaAccepts(target, source);
  if (immutable) {
    let bySource = frozenSchemaAccepts.get(target);
    if (!bySource) frozenSchemaAccepts.set(target, bySource = new WeakMap());
    bySource.set(source, accepted);
  }
  return accepted;
}

function computeSchemaAccepts(target: ActionSchema, source: ActionSchema): boolean {
  if (isDeepStrictEqual(target, source) || Object.keys(target).length === 0) return true;
  const supported = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "const", "$schema", "description", "title", "default", "examples"]);
  if ([...Object.keys(target), ...Object.keys(source)].some(k => !supported.has(k))) return false;
  const targetTypes = Array.isArray(target.type) ? target.type : [target.type];
  const sourceTypes = Array.isArray(source.type) ? source.type : [source.type];
  if (sourceTypes.some(t => !targetTypes.includes(t) && !(t === "integer" && targetTypes.includes("number")))) return false;
  const values = "const" in source ? [source.const] : Array.isArray(source.enum) ? source.enum : undefined;
  if ("const" in target && (!values || values.some(v => !isDeepStrictEqual(v, target.const)))) return false;
  if (Array.isArray(target.enum) && (!values || values.some(v => !(target.enum as unknown[]).some(t => isDeepStrictEqual(v, t))))) return false;
  if (sourceTypes.includes("object")) {
    const targetProps = record(target.properties), sourceProps = record(source.properties);
    const required = Array.isArray(target.required) ? target.required : [];
    const supplied = Array.isArray(source.required) ? source.required : [];
    if (required.some(k => !supplied.includes(k))) return false;
    for (const [key, shape] of Object.entries(targetProps)) {
      if (key in sourceProps && (!isRecord(shape) || !isRecord(sourceProps[key]) || !actionSchemaAccepts(shape, sourceProps[key]))) return false;
    }
    if (isRecord(target.additionalProperties)) return false;
  }
  if (sourceTypes.includes("array") && target.items !== undefined) {
    if (!isRecord(target.items) || !isRecord(source.items) || !actionSchemaAccepts(target.items, source.items)) return false;
  }
  return true;
}

function record(v: unknown): Record<string, unknown> { return isRecord(v) ? v : {}; }
