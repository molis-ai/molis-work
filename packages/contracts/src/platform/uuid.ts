/**
 * The one spelling of a UUID the platform checks (sweep-20): lowercase RFC 9562, version 1 to 8, standard variant. Every UUID the platform
 * mints comes from `crypto.randomUUID()` (version 4), so a call id, a plugin, an asset, a draft or a connection id all pass the same check; a
 * UUID that must come out the same wherever it is worked out is spelled from a digest of what names it (`uuidFromDigest`, version 5).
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

/**
 * A UUID spelled from a SHA-256 digest (hex) of what names it, as version 5: the same name gives the same UUID on every device, so two
 * devices that work it out apart agree. Only for ids that must be the same everywhere; a new thing gets `crypto.randomUUID()`.
 */
export function uuidFromDigest(hex: string): string {
  if (!/^[0-9a-f]{32,}$/u.test(hex)) throw new Error("uuidFromDigest needs at least 32 lowercase hex digits");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${(8 | (parseInt(hex[16]!, 16) & 3)).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
