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
  // Which characters of the changed span this member added: the rest is the team's and stays behind.
  const added = new Array<boolean>(middle.length).fill(false);
  let index = 0;
  for (const [operation] of diff(middle, original.slice(first, oldEnd))) {
    if (operation === -1) continue;
    if (operation === 1) added[index] = true;
    index++;
  }
  // A word they typed comes back whole (decision 91): a character diff can match a few of its letters to the word it replaced
  // ("Tuesday" against "Monday" left "Tues"). A word with nothing of theirs in it is still left out.
  let kept = "", position = 0;
  for (const { segment, isWordLike } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(middle.join(""))) {
    const length = Array.from(segment).length, mine = added.slice(position, position + length);
    if (isWordLike && mine.some(Boolean)) kept += segment;
    else kept += Array.from(segment).filter((_, index) => mine[index]).join("");
    position += length;
  }
  return kept;
}
