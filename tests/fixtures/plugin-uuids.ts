import { createHash } from "node:crypto";

/**
 * A test plugin's UUID, derived from a name (batch 113 W1-c): a fixture can make as many plugins as it needs, and every file that names
 * the same test plugin gets the same UUID. The name is only a seed; nothing reads it back.
 */
export function testPluginUuid(name: string): string {
  const hash = createHash("sha256").update(`molis-work-test-plugin:${name}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-${"89ab"[parseInt(hash[16]!, 16) & 3]}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
