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
    problems.push(`${path}.label 必须是非空单行文字（不含控制字符或 Unicode 换行）`);
  } else if (typeof label !== "string" && (textRefProblems(label).length || isRecord(label) && ("args" in label || "fallback" in label))) {
    problems.push(`${path}.label 必须是无参词键或非空单行文字`);
  }
  if (value.order !== undefined && (typeof value.order !== "number" || !Number.isSafeInteger(value.order))) problems.push(`${path}.order 必须是整数`);
  return problems;
}

/** `databases.partition.deletion`: only what the confirmation says and where its step runs; the platform removes the whole library. */
export function partitionDeletionProblems(path: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return [`${path} 必须为对象`];
  const unknown = Object.keys(value).filter(field => field !== "label" && field !== "order");
  return [...unknown.length > 0 ? [`${path} 不认这些字段：${unknown.join(", ")}`] : [], ...deletionLineProblems(path, value)];
}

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
