import { isRecord } from "./json-value.js";
// The shape of a Manifest's `databases` (PG-020, PG-022): which tables a plugin asks for in each scope. Only the shape is checked here;
// what the statements may create, and whether they agree with what a project's library already holds, is for the platform to check when
// it opens the library (packages/plugin-runtime `openPluginProjectDatabase`), and whether the Home's registry holds a `home` library
// as this plugin's own is for the Host to check when it starts the plugin. `parsePluginManifest` is the one caller.
import { partitionDeletionProblems } from "./partition-library-declarations.js";

const SCOPES = ["partition"] as const;
const DECLARATION_FIELDS = new Set(["version", "schema", "read_permission", "write_permission"]);
/** A partition's own library may declare what a project's deletion says of it. */
const PARTITION_FIELDS = new Set([...DECLARATION_FIELDS, "deletion"]);
/** [L5] Physical/DoS bounds for plugin library schema declarations (`databases.partition.schema`). */
export const PARTITION_SCHEMA_LIMITS = Object.freeze({ bytes: 256 * 1024, statements: 128 });
const SQL_NAME = String.raw`(?:Q|[A-Za-z_\u0080-\u{10FFFF}][\w$\u0080-\u{10FFFF}]*)`;
const PARTITION_CREATE_TABLE = new RegExp(String.raw`^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${SQL_NAME}\s*\(`, "iu");
const PARTITION_CREATE_INDEX = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?${SQL_NAME}\s+ON\s+${SQL_NAME}\s*\(`, "iu");

export function databaseDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["databases 必须为对象"];
  const scopes = Object.keys(value).filter(scope => !(SCOPES as readonly string[]).includes(scope));
  if (scopes.length > 0) return [`databases 只能声明 partition（分区独立库），不认 ${scopes.join(", ")}`];
  return value.partition === undefined ? [] : declarationProblems(value.partition, permissions);
}

function declarationProblems(declaration: unknown, permissions: ReadonlySet<string>): string[] {
  const path = "databases.partition";
  if (!isRecord(declaration)) return [`${path} 必须为对象`];
  const problems: string[] = [];
  const unknown = Object.keys(declaration).filter(field => !PARTITION_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`${path} 不认这些字段：${unknown.join("、")}`);
  if (typeof declaration.version !== "number" || !Number.isSafeInteger(declaration.version) || declaration.version < 1) {
    problems.push(`${path}.version 必须是正整数`);
  }
  if (typeof declaration.schema !== "string" || declaration.schema.trim().length === 0) problems.push(`${path}.schema 必须写出建表语句`);
  else problems.push(...partitionSchemaProblems(path, declaration.schema));
  for (const field of ["read_permission", "write_permission"] as const) {
    const permission = declaration[field];
    if (typeof permission !== "string" || !permissions.has(permission)) problems.push(`${path}.${field} 必须是这份 Manifest 在 permissions 里声明的权限`);
  }
  problems.push(...partitionDeletionProblems(`${path}.deletion`, declaration.deletion));
  return problems;
}

/** Pure lexical SQL safety check for `databases.partition.schema` (shared SSOT with `plugin-runtime`). */
export function partitionSchemaProblems(path: string, schema: string): string[] {
  if (new TextEncoder().encode(schema).byteLength > PARTITION_SCHEMA_LIMITS.bytes) {
    return [`${path}.schema 最多 ${PARTITION_SCHEMA_LIMITS.bytes} 个 UTF-8 字节`];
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
      if (close < 0) return [`${path}.schema 里有没闭合的注释`];
      index = close + 2;
      masked += " ";
    } else if (char === "'" || char === "\"" || char === "`" || char === "[") {
      const closing = char === "[" ? "]" : char;
      let close = schema.indexOf(closing, index + 1);
      while (close >= 0 && closing !== "]" && schema[close + 1] === closing) {
        close = schema.indexOf(closing, close + 2);
      }
      if (close < 0) return [`${path}.schema 里有没闭合的引号`];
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
  if (found.length === 0) return [`${path}.schema 没有建表语句`];
  if (found.length > PARTITION_SCHEMA_LIMITS.statements) {
    return [`${path}.schema 最多 ${PARTITION_SCHEMA_LIMITS.statements} 条显式 CREATE TABLE 或 CREATE INDEX 语句`];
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
      problems.push(`${path}.schema 只能建表和索引，名字不带库名，不能从查询建表：${part.text.slice(0, 80)}`);
    }
  }
  return problems;
}
