import { timingSafeEqual } from "node:crypto";

/** Whether `actual` is the Home's control token, compared in constant time. */
export function controlTokenMatches(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || !actual) return false;
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}
