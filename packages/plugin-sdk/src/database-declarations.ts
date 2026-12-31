import type { PluginDeclarationProblem, PluginManifest, RowMove } from "@molis-ai/molis-work-contracts/platform/plugin";
import { textRefProblems } from "./ui/text-lookup.js";
import { isRecord } from "./json-value.js";

export const projectDeletionLine = (label: string): boolean =>
  label.trim().length > 0 && !/[\p{Cc}\u2028\u2029]/u.test(label);

/** The confirmation line and step order a project's deletion shows for a partition library (`deletion`). */
function deletionLineProblems(path: string, value: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const label = value.label;
  const literal = typeof label === "string" ? label : isRecord(label) && typeof label.literal === "string" ? label.literal : undefined;
  if (literal !== undefined && !projectDeletionLine(literal)) {
    problems.push(`${path}.label must be non-empty single-line text (no control characters or Unicode line breaks)`);
  } else if (typeof label !== "string" && (textRefProblems(label).length || isRecord(label) && ("args" in label || "fallback" in label))) {
    problems.push(`${path}.label must be a text key without arguments or non-empty single-line text`);
  }
  if (value.order !== undefined && (typeof value.order !== "number" || !Number.isSafeInteger(value.order))) problems.push(`${path}.order must be an integer`);
  return problems;
}

/** `databases.partition.deletion`: only what the confirmation says and where its step runs; the platform removes the whole library. */
export function partitionDeletionProblems(path: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return [`${path} must be an object`];
  const unknown = Object.keys(value).filter(field => field !== "label" && field !== "order");
  return [...unknown.length > 0 ? [`${path} does not accept these fields: ${unknown.join(", ")}`] : [], ...deletionLineProblems(path, value)];
}

const SCOPES = ["partition"] as const;

const DECLARATION_FIELDS = new Set(["version", "schema", "read_permission", "write_permission"]);

/** A partition's own library may declare what a project's deletion says of it, and which of its tables' rows go to another table. */
const PARTITION_FIELDS = new Set([...DECLARATION_FIELDS, "deletion", "moved"]);

const MOVE_FIELDS = ["from", "key", "to", "to_key"] as const satisfies readonly (keyof RowMove)[];

/** SQLite folds only ASCII letters when it compares names. */
const fold = (name: string) => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());

const stepPath = (index: number) => `databases.partition.moved[${index}]`;

/** Every table a sync collection names, whatever for: sync follows the table it was declared with. */
function syncedTables(sync: PluginManifest["sync"]): ReadonlySet<string> {
  return new Set((sync?.collections ?? []).flatMap(({ sections, tracking, aggregates, approval_outcomes }) => [
    ...(sections?.business ?? []).flatMap(({ tables }) => tables.flatMap(({ name, parent }) => [name, parent?.table])),
    ...(tracking ?? []).flatMap(({ table, lookup, revision, existsAny }) => [table, lookup?.table, revision?.table, ...(existsAny ?? []).map(other => other.table)]),
    ...(aggregates ?? []).flatMap(({ table, children }) => [table, ...children.map(child => child.table)]),
    ...(approval_outcomes ?? []).flatMap(({ table, subjects }) => [table, subjects.table]),
  ]).flatMap(table => table === undefined ? [] : [fold(table)]));
}

/** What `databases.partition.moved` says that can be told without its schema (`movedSchemaProblems`). The sync declaration was read before. */
export function movedDeclarationProblems({ databases, sync }: Pick<PluginManifest, "databases" | "sync">): PluginDeclarationProblem[] {
  const moved: unknown = databases?.partition?.moved;
  if (moved === undefined) return [];
  const malformed = (path: string): PluginDeclarationProblem => ({ path, code: "plugin.declaration.moved_invalid", reason: `${path}: each step names ${MOVE_FIELDS.join(", ")}, a table or a column each, and nothing else`,
    text_key: "common.plugin-declaration.moved-invalid", text_args: { path } });
  if (!Array.isArray(moved)) return [malformed("databases.partition.moved")];
  const synced = syncedTables(sync), seen = new Set<string>();
  return moved.flatMap((step: unknown, index): PluginDeclarationProblem[] => {
    const path = stepPath(index);
    if (!isRecord(step) || Object.keys(step).length !== MOVE_FIELDS.length || !MOVE_FIELDS.every(field => typeof step[field] === "string" && step[field] !== "")) return [malformed(path)];
    const { from, to } = step as unknown as RowMove, hop = `${fold(from)}:${fold(to)}`, again = seen.has(hop), problems: PluginDeclarationProblem[] = [];
    seen.add(hop);
    if (fold(from) === fold(to)) problems.push({ path, code: "plugin.declaration.moved_same_table", reason: `${path} moves rows from ${from} to itself`, text_key: "common.plugin-declaration.moved-same-table", text_args: { path, table: from } });
    if (again) problems.push({ path, code: "plugin.declaration.moved_repeated", reason: `${path} repeats the step from ${from} to ${to}`, text_key: "common.plugin-declaration.moved-repeated", text_args: { path, from, to } });
    for (const table of new Set([from, to])) if (synced.has(fold(table))) {
      problems.push({ path, code: "plugin.declaration.moved_synced", reason: `${path} names ${table}, which a sync collection uses: keep that table and put what is new in one of its own`, text_key: "common.plugin-declaration.moved-synced", text_args: { path, table } });
    }
    return problems;
  });
}

/** How SQLite keeps a value put into a column declared with this type (https://sqlite.org/datatype3.html, 3.1, in its order). */
function affinity(type: string): "integer" | "text" | "blob" | "real" | "numeric" {
  const declared = type.toUpperCase(), has = (...parts: string[]) => parts.some(part => declared.includes(part));
  return has("INT") ? "integer" : has("CHAR", "CLOB", "TEXT") ? "text" : has("BLOB") || declared === "" ? "blob" : has("REAL", "FLOA", "DOUB") ? "real" : "numeric";
}

/** A problem said by its code and the declared names it is about. */
export interface NamedDeclarationProblem<Code extends string = string> extends PluginDeclarationProblem {
  readonly code: Code;
  readonly text_key: string;
  readonly text_args: Readonly<Record<string, string>>;
}

/** Whether no two rows of a table can have the same value there. */
function tellsRowsApart(tables: Parameters<typeof movedSchemaProblems>[1], table: string, column: string): boolean {
  const { columns, indexes } = Object.entries(tables).find(([name]) => fold(name) === fold(table))![1], keys = columns.filter(({ pk }) => pk);
  return keys.length === 1 && fold(keys[0]!.name) === fold(column) || indexes.some(index => index.unique && index.where === null && index.columns.length === 1 && fold(index.columns[0]!) === fold(column));
}

/** What `moved` says that the schema beside it does not bear out. `tables` is that schema as SQLite read it. */
export function movedSchemaProblems(moved: readonly RowMove[] | undefined, tables: Readonly<Record<string, { readonly columns: readonly { readonly name: string; readonly type: string; readonly pk: number }[]; readonly indexes: readonly { readonly unique: boolean; readonly columns: readonly string[]; readonly where: string | null }[] }>>):
  NamedDeclarationProblem<`plugin.declaration.moved_${"table_missing" | "column_missing" | "key_type" | "key_repeats"}`>[] {
  const declared = new Map(Object.entries(tables).map(([name, { columns }]) => [fold(name), new Map(columns.map(column => [fold(column.name), column.type]))]));
  return (moved ?? []).flatMap(({ from, key, to, to_key }, index) => {
    const path = stepPath(index), problems: ReturnType<typeof movedSchemaProblems> = [];
    const typeOf = (table: string, column: string): string | undefined => {
      const columns = declared.get(fold(table)), type = columns?.get(fold(column));
      if (!columns) problems.push({ path, code: "plugin.declaration.moved_table_missing", reason: `${path} names the table ${table}, which databases.partition.schema does not declare`, text_key: "common.plugin-declaration.moved-table-missing", text_args: { path, table } });
      else if (type === undefined) problems.push({ path, code: "plugin.declaration.moved_column_missing", reason: `${path} names the column ${column}, which the table ${table} does not have`, text_key: "common.plugin-declaration.moved-column-missing", text_args: { path, table, column } });
      return type;
    };
    const old = typeOf(from, key), now = typeOf(to, to_key);
    for (const [table, column, type] of [[from, key, old], [to, to_key, now]] as const) if (type !== undefined && !tellsRowsApart(tables, table, column)) {
      problems.push({ path, code: "plugin.declaration.moved_key_repeats", reason: `${path}: two rows of ${table} may have the same ${column}, and only one of them would arrive. Name a column that is the primary key by itself, or alone in a UNIQUE index`, text_key: "common.plugin-declaration.moved-key-repeats", text_args: { path, table, column } });
    }
    if (old !== undefined && now !== undefined && affinity(old) !== affinity(now)) {
      problems.push({ path, code: "plugin.declaration.moved_key_type", reason: `${path}: ${from}.${key} is ${old || "untyped"} and ${to}.${to_key} is ${now || "untyped"}, so a row would not keep its id`, text_key: "common.plugin-declaration.moved-key-type", text_args: { path, key: `${from}.${key}`, to_key: `${to}.${to_key}` } });
    }
    return problems;
  });
}

/** [L5] Physical/DoS bounds for plugin library schema declarations (`databases.partition.schema`). */
export const PARTITION_SCHEMA_LIMITS = Object.freeze({ bytes: 256 * 1024, statements: 128 });

const SQL_NAME = String.raw`(?:Q|[A-Za-z_\u0080-\u{10FFFF}][\w$\u0080-\u{10FFFF}]*)`;

const PARTITION_CREATE_TABLE = new RegExp(String.raw`^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${SQL_NAME}\s*\(`, "iu");

const PARTITION_CREATE_INDEX = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?${SQL_NAME}\s+ON\s+${SQL_NAME}\s*\(`, "iu");

export function databaseDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["databases must be an object"];
  const scopes = Object.keys(value).filter(scope => !(SCOPES as readonly string[]).includes(scope));
  if (scopes.length > 0) return [`databases can only declare partition (the per-partition database), not ${scopes.join(", ")}`];
  return value.partition === undefined ? [] : declarationProblems(value.partition, permissions);
}

function declarationProblems(declaration: unknown, permissions: ReadonlySet<string>): string[] {
  const path = "databases.partition";
  if (!isRecord(declaration)) return [`${path} must be an object`];
  const problems: string[] = [];
  const unknown = Object.keys(declaration).filter(field => !PARTITION_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`${path} does not accept these fields: ${unknown.join(", ")}`);
  if (typeof declaration.version !== "number" || !Number.isSafeInteger(declaration.version) || declaration.version < 1) {
    problems.push(`${path}.version must be a positive integer`);
  }
  if (typeof declaration.schema !== "string" || declaration.schema.trim().length === 0) problems.push(`${path}.schema must contain the table creation statements`);
  else problems.push(...partitionSchemaProblems(path, declaration.schema));
  for (const field of ["read_permission", "write_permission"] as const) {
    const permission = declaration[field];
    if (typeof permission !== "string" || !permissions.has(permission)) problems.push(`${path}.${field} must be a permission this Manifest declares in permissions`);
  }
  problems.push(...partitionDeletionProblems(`${path}.deletion`, declaration.deletion));
  return problems;
}

/** Pure lexical SQL safety check for `databases.partition.schema` (shared SSOT with `plugin-runtime`). */
export function partitionSchemaProblems(path: string, schema: string): string[] {
  if (new TextEncoder().encode(schema).byteLength > PARTITION_SCHEMA_LIMITS.bytes) {
    return [`${path}.schema can be at most ${PARTITION_SCHEMA_LIMITS.bytes} UTF-8 bytes`];
  }
  const found: Array<{ text: string; masked: string }> = [];
  let masked = "";
  let start = 0;
  let index = 0;
  const end = (at: number) => {
    if (masked.trim()) {
      found.push({ text: schema.slice(start, at).trim(), masked: masked.replace(/\s+/gu, " ").trim() });
    }
    masked = "";
    start = at + 1;
  };
  while (index < schema.length) {
    const char = schema[index];
    const next = schema[index + 1];
    if (char === "-" && next === "-") {
      const line = schema.indexOf("\n", index);
      index = line < 0 ? schema.length : line + 1;
      masked += " ";
    } else if (char === "/" && next === "*") {
      const close = schema.indexOf("*/", index + 2);
      if (close < 0) return [`${path}.schema has an unclosed comment`];
      index = close + 2;
      masked += " ";
    } else if (char === "'" || char === "\"" || char === "`" || char === "[") {
      const closing = char === "[" ? "]" : char;
      let close = schema.indexOf(closing, index + 1);
      while (close >= 0 && closing !== "]" && schema[close + 1] === closing) {
        close = schema.indexOf(closing, close + 2);
      }
      if (close < 0) return [`${path}.schema has an unclosed quote`];
      index = close + 1;
      masked += char === "'" ? "''" : "Q";
    } else if (char === ";") {
      end(index);
      index += 1;
    } else {
      masked += char;
      index += 1;
    }
  }
  end(schema.length);
  if (found.length === 0) return [`${path}.schema has no table creation statement`];
  if (found.length > PARTITION_SCHEMA_LIMITS.statements) {
    return [`${path}.schema can have at most ${PARTITION_SCHEMA_LIMITS.statements} explicit CREATE TABLE or CREATE INDEX statements`];
  }
  const problems: string[] = [];
  for (const part of found) {
    let depth = 0;
    let ok = true;
    for (const char of part.masked) {
      if (char === "(") {
        depth += 1;
      } else if (char === ")" && --depth < 0) {
        ok = false;
        break;
      }
    }
    if (!ok || depth !== 0 || !(PARTITION_CREATE_TABLE.test(part.masked) || PARTITION_CREATE_INDEX.test(part.masked)) || /\bAS\s+SELECT\b/iu.test(part.masked)) {
      problems.push(`${path}.schema can only create tables and indexes, names carry no database name, and tables cannot be created from a query: ${part.text.slice(0, 80)}`);
    }
  }
  return problems;
}
