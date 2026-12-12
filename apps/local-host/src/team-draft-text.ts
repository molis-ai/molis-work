import { diff } from "node:util";

/** Keep authored additions without copying unchanged shared words between two separate edits. */
export function insertedText(next: string, previous: string): string {
  if (!previous) return next;
  if (previous.includes(next)) return "";
  // Character-level diff can match letters from a new word on either side of an
  // intact shared phrase. Prefer that contiguous match when its position is clear.
  const at = next.indexOf(previous);
  if (at >= 0 && at === next.lastIndexOf(previous)) return next.slice(0, at) + next.slice(at + previous.length);
  const current = Array.from(next), original = Array.from(previous);
  let first = 0, end = current.length, oldEnd = original.length;
  while (first < end && first < oldEnd && current[first] === original[first]) first++;
  while (end > first && oldEnd > first && current[end - 1] === original[oldEnd - 1]) { end--; oldEnd--; }
  const middle = current.slice(first, end);
  if (oldEnd === first) return middle.join("");
  return diff(middle, original.slice(first, oldEnd)).filter(([operation]) => operation === 1).map(([, char]) => char).join("");
}
