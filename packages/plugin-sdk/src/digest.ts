import { createHash } from "node:crypto";

/** Hash the exact bytes or UTF-8 text supplied by the caller. No JSON encoding or normalization. */
export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
