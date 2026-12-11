import { createHash } from "node:crypto";
import { feedErrors } from "./contract/feed.js";
export function normalizeIdempotencyKey(value: string): string {
  const key = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9:_-]{7,127}$/u.test(key)) {
    throw feedErrors.source_idempotency_required("同步需要 8–128 位幂等键");
  }
  return key;
}

/** The query as the person typed it, only its leading/trailing whitespace trimmed (decision 91). */
export function checkedQuery(value: string): string {
  const query = value.trim();
  if (!query) {
    throw feedErrors.source_query_invalid("网页查询至少需要 1 个字符");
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
