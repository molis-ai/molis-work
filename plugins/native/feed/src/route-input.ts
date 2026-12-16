import { feedErrors } from "./contract/feed.js";

export function requireParam(value: string | undefined, field: string): string {
  if (!value) throw feedErrors.item_not_found(`Missing Feed route parameter ${field}`, { key: "common.error.not-found" });
  return value;
}
