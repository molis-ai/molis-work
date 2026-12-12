import { textRefProblems } from "./ui/text-ref.js";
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
