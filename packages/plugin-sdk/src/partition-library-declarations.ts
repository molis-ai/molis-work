import { textRefProblems } from "./ui/text-ref.js";
import { isRecord } from "./json-value.js";
// The shape of what a partition library (`databases.partition`) says beyond its tables: the line a project's deletion shows for it and
// the table its pinned 成果 versions are recorded on. Only what can be read from the declaration is checked here; whether the columns exist
// is for the platform, which builds the schema in SQLite before it starts the plugin. `databaseDeclarationProblems` is the one caller.

/** A table or column name as the platform writes it into a statement: plain, unqualified, never chosen by an argument. */
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/u;
const JOIN_COLUMNS = ["id_column", "version_column", "artifact_id_column", "artifact_version_column"] as const;
const JOIN_FIELDS = new Set(["table", ...JOIN_COLUMNS, "write_columns", "pending_column"]);
const LABEL_LIMIT = 200;
export const projectDeletionLine = (label: string): boolean =>
  label.trim().length > 0 && label.length <= LABEL_LIMIT && !/[\p{Cc}\u2028\u2029]/u.test(label);
const CREATED_TABLE = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([A-Za-z_][A-Za-z0-9_.]*)/giu;

/** The confirmation line and step order a project's deletion shows for a partition library (`deletion`). */
function deletionLineProblems(path: string, value: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const label = value.label;
  const literal = typeof label === "string" ? label : isRecord(label) && typeof label.literal === "string" ? label.literal : undefined;
  if (literal !== undefined && !projectDeletionLine(literal)) {
    problems.push(`${path}.label 必须是不超过 ${LABEL_LIMIT} 字的非空单行文字（不含控制字符或 Unicode 换行）`);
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

/**
 * `databases.partition.pinned_rows`: the table of the partition library whose rows record the 成果 version pinned from them. It names a table
 * its own `schema` creates; whether the columns are there with the right types is for the platform, which checks the built schema.
 */
export function pinnedRowsProblems(path: string, value: unknown, schema: unknown): string[] {
  if (!isRecord(value)) return [`${path} 必须为对象`];
  const problems = pinnedShapeProblems(path, value);
  if (typeof value.table !== "string" || !IDENTIFIER.test(value.table) || !createdTables(typeof schema === "string" ? schema : "").has(value.table)) {
    problems.push(`${path}.table 必须是这份库自己的 schema 建的一张表`);
  }
  return problems;
}

function pinnedShapeProblems(path: string, value: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !JOIN_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`${path} 不认这些字段：${unknown.join("、")}`);
  const names = [...JOIN_COLUMNS.map(field => value[field]), ...value.pending_column === undefined ? [] : [value.pending_column]];
  if (!Array.isArray(value.write_columns)) problems.push(`${path}.write_columns 必须为数组`);
  else names.push(...value.write_columns);
  if (names.some(name => typeof name !== "string" || !IDENTIFIER.test(name))) problems.push(`${path} 的列必须是不带库名的小写标识符`);
  if (new Set(names).size !== names.length) {
    problems.push(`${path} 的列必须互不重复`);
  }
  return problems;
}

/** The tables a schema creates, lower-cased; a qualified name (`main.t`) is kept whole, so it never matches a plain table. */
function createdTables(schema: string): Set<string> {
  return new Set([...schema.matchAll(CREATED_TABLE)].map(match => match[1]!.toLowerCase()));
}
