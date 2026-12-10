/**
 * The one spelling of a UUID the platform checks (sweep-20): lowercase RFC 9562, version 1 to 8, standard variant. Every UUID the platform
 * mints comes from `crypto.randomUUID()` (version 4), so a call id, a plugin, an asset, a draft or a connection id all pass the same check.
 * Uppercase and the nil UUID are refused, so one id has one spelling everywhere it is a key.
 */
export const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";

const UUID = new RegExp(UUID_PATTERN, "u");

/** Whether a value is spelled as a UUID (`UUID_PATTERN`). */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Whether a value is `prefix` followed by a UUID, as an id minted `prefix + randomUUID()` is (`project-onboarding-<uuid>`). */
export function isPrefixedUuid(value: unknown, prefix: string): boolean {
  return typeof value === "string" && value.startsWith(prefix) && isUuid(value.slice(prefix.length));
}
