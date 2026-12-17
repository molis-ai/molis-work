import { createHash } from "node:crypto";
import { feedErrors } from "./contract/feed.js";
/** The query as the person typed it, only its leading/trailing whitespace trimmed (decision 91). */
export function checkedQuery(value: string): string {
  const query = value.trim();
  if (!query) {
    throw feedErrors.source_query_invalid("Web query is empty", { key: "feed.error.query-required" });
  }
  return query;
}

export function stableId(prefix: string, value: string): string {
  return `${prefix}-${sha256(value).slice(0, 32)}`;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sameHttpsUrl(left: string, right: string): boolean {
  try {
    const a = new URL(left);
    const b = new URL(right);
    a.hash = "";
    b.hash = "";
    return a.protocol === "https:" && b.protocol === "https:" && a.toString() === b.toString();
  } catch {
    return false;
  }
}
