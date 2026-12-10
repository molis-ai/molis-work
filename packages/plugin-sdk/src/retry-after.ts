/** The latest time a JavaScript date can hold; a `Retry-After` past it names no time at all. */
const LATEST_TIME = 8.64e15;

/**
 * When a service asked to be retried (`Retry-After`, RFC 9110 §10.2.3), in milliseconds since the epoch: delay-seconds counted from `now`,
 * or an HTTP date. Absent, unreadable or past any date it is undefined, and the caller keeps its own wait.
 */
export function parseRetryAfter(header: string | null | undefined, now: number): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  const at = /^\d+$/u.test(value) ? now + Number(value) * 1_000 : Date.parse(value);
  return Number.isFinite(at) && Math.abs(at) <= LATEST_TIME ? at : undefined;
}
