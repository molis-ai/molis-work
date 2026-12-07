import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginRuntimeDatabase } from "./repository.js";

/** The SQLite version the Host's runtime payload and authorizer boundaries are verified against (matches `.nvmrc` Node 24.15.0). */
export const PLUGIN_STATEMENT_SQLITE_VERSION = "3.51.3";

export const pluginProjectDatabaseErrors = defineErrorCodes("plugin.project_database", {
  declaration_invalid: "invalid",
  object_taken: "conflict",
  version_mismatch: "conflict",
  store_too_new: "conflict",
  shape_mismatch: "conflict",
  statement_refused: "forbidden",
});

/** One entry of a database's schema table, as storage's `listSqliteObjects` gives it. */
export interface PluginSchemaObject { readonly type: string; readonly name: string; readonly table: string; readonly automatic: boolean }
/** The structure of a database's tables, as storage's `describeSqliteSchema` gives it; compared whole, read here only for foreign keys. */
export interface PluginSchemaShape {
  readonly tables: Readonly<Record<string, { readonly foreign_keys: ReadonlyArray<{ readonly table: string; readonly to: string | null }> }>>;
}
/** What the Host lends: an empty in-memory database to try a declaration on (closed after), and storage's two descriptions. */
export interface PluginProjectSchemaInspector {
  scratch(): PluginRuntimeDatabase & { close(): void };
  objects(db: PluginRuntimeDatabase): readonly PluginSchemaObject[];
  shape(db: PluginRuntimeDatabase): PluginSchemaShape;
}

export interface PluginProjectDatabaseRecord {
  readonly plugin_id: string;
  readonly version: number;
  /** The tables and indexes the declaration made, by name; SQLite's own indexes for keys are not listed. */
  readonly objects: readonly string[];
  readonly created_at: string;
}

/** What a declaration makes, tried on an empty database: its tables, its objects by name, and their shape. */
interface DeclaredSchema { readonly tables: readonly string[]; readonly objects: readonly string[]; readonly shape: PluginSchemaShape["tables"] }

const NAME = String.raw`(?:Q|[A-Za-z_\u0080-\u{10FFFF}][\w$\u0080-\u{10FFFF}]*)`;
const CREATE_TABLE = new RegExp(String.raw`^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}\s*\(`, "iu");
const CREATE_INDEX = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}\s+ON\s+${NAME}\s*\(`, "iu");
const invalid = (message: string) => pluginProjectDatabaseErrors.declaration_invalid(message);
/** SQLite folds only ASCII letters when it compares names. */
const fold = (name: string) => name.replace(/[A-Z]/gu, letter => letter.toLowerCase());

function statements(schema: string): Array<{ text: string; masked: string }> {
  const found: Array<{ text: string; masked: string }> = [];
  let masked = "", start = 0, index = 0;
  const end = (at: number) => {
    if (masked.trim()) found.push({ text: schema.slice(start, at).trim(), masked: masked.replace(/\s+/gu, " ").trim() });
    masked = ""; start = at + 1;
  };
  while (index < schema.length) {
    const char = schema[index], next = schema[index + 1];
    if (char === "-" && next === "-") {
      const line = schema.indexOf("\n", index);
      index = line < 0 ? schema.length : line + 1; masked += " ";
    } else if (char === "/" && next === "*") {
      const close = schema.indexOf("*/", index + 2);
      if (close < 0) throw invalid("建表语句里有没闭合的注释");
      index = close + 2; masked += " ";
    } else if (char === "'" || char === "\"" || char === "`" || char === "[") {
      const closing = char === "[" ? "]" : char;
      let close = schema.indexOf(closing, index + 1);
      while (close >= 0 && closing !== "]" && schema[close + 1] === closing) close = schema.indexOf(closing, close + 2);
      if (close < 0) throw invalid("建表语句里有没闭合的引号");
      index = close + 1; masked += char === "'" ? "''" : "Q";
    } else if (char === ";") {
      end(index); index += 1;
    } else {
      masked += char; index += 1;
    }
  }
  end(schema.length);
  return found;
}

function balanced(masked: string): boolean {
  let depth = 0;
  for (const char of masked) {
    if (char === "(") depth += 1;
    else if (char === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

/** Bounds for plugin library schema declarations (`databases.home` and `databases.partition`). */
export const PLUGIN_HOME_SCHEMA_LIMITS = Object.freeze({ bytes: 256 * 1024, statements: 128 });

/** Pure, bounded lexical validation. The package reader uses this without executing any SQLite. */
export function assertPluginHomeSchema(schema: string): void {
  if (new TextEncoder().encode(schema).byteLength > PLUGIN_HOME_SCHEMA_LIMITS.bytes) {
    throw invalid(`Home 库声明最多 ${PLUGIN_HOME_SCHEMA_LIMITS.bytes} 个 UTF-8 字节`);
  }
  assertSchemaStatements(schema, PLUGIN_HOME_SCHEMA_LIMITS.statements);
}

/** Validates a plugin library schema on an empty scratch database. */
export function inspectPluginHomeSchema(declaration: PluginDatabaseDeclaration, inspector: PluginProjectSchemaInspector): DeclaredSchema {
  assertPluginHomeSchema(declaration.schema);
  return inspectSchema(declaration.schema, inspector);
}

function assertSchemaStatements(schema: string, maximum?: number): void {
  const parts = statements(schema);
  if (parts.length === 0) throw invalid("插件库声明没有建表语句");
  if (maximum !== undefined && parts.length > maximum) throw invalid(`Home 库声明最多 ${maximum} 条显式 CREATE TABLE 或 CREATE INDEX 语句`);
  for (const part of parts) {
    if (!balanced(part.masked) || !(CREATE_TABLE.test(part.masked) || CREATE_INDEX.test(part.masked)) || /\bAS\s+SELECT\b/iu.test(part.masked)) {
      throw invalid(`插件库声明只能建表和索引，名字不带库名，不能从查询建表：${part.text.slice(0, 80)}`);
    }
  }
}

function inspectSchema(schema: string, inspector: PluginProjectSchemaInspector): DeclaredSchema {
  const scratch = inspector.scratch();
  let objects: readonly PluginSchemaObject[], shape: PluginSchemaShape;
  try {
    try { scratch.exec(schema); } catch (error) { throw invalid(`建表语句在空库里执行失败：${error instanceof Error ? error.message : String(error)}`); }
    objects = inspector.objects(scratch);
    shape = inspector.shape(scratch);
  } finally { scratch.close(); }
  for (const object of objects) {
    if (object.type !== "table" && object.type !== "index") throw invalid(`插件库声明只能建表和索引，不能建 ${object.type} ${object.name}`);
    if (fold(object.name) === "sqlite_sequence") throw invalid("插件库声明不能用 AUTOINCREMENT：它用的 sqlite_sequence 是全库共用的");
    if (!object.automatic && fold(object.name).startsWith("sqlite_")) throw invalid(`插件库声明不能用 sqlite_ 开头的名字：${object.name}`);
  }
  const tables = objects.filter(object => object.type === "table").map(object => object.name);
  const own = new Set(tables.map(fold));
  for (const [table, described] of Object.entries(shape.tables)) {
    for (const key of described.foreign_keys) {
      if (!own.has(fold(key.table))) {
        throw invalid(`表 ${table} 的外键只能指向本插件自己的表，不能指向 ${key.table}`);
      }
    }
  }
  return { tables, objects: objects.filter(object => !object.automatic).map(object => object.name).sort(), shape: shape.tables };
}
