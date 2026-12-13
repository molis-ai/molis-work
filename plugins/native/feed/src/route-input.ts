import { feedErrors } from "./contract/feed.js";

export function requireParam(value: string | undefined, message: string): string {
  if (!value) throw feedErrors.item_not_found(message);
  return value;
}
