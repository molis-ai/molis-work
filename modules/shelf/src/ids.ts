import { randomBytes } from "node:crypto";

/** The shelf's one id maker (items, jobs, clipboard entries, shortcuts): a kind prefix, the time and crypto-random bytes. */
export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}
