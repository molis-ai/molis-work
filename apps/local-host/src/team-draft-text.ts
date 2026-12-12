import { diff } from "node:util";

const words = new Intl.Segmenter(undefined, { granularity: "word" });
const tokens = (text: string) => Array.from(words.segment(text), part => part.segment);

/** Keep unchanged words between edits as anchors. A character diff across the whole sentence
 * can match "work" to "workshop" on the other side of an unchanged shared word. */
function additions(next: string, previous: string): Uint8Array {
  const added = new Uint8Array(next.length);
  const at = next.indexOf(previous);
  if (at >= 0 && at === next.lastIndexOf(previous)) {
    return added.fill(1, 0, at).fill(1, at + previous.length);
  }

  let start = 0, end = 0, removed = "";
  function markRun() {
    if (!removed) added.fill(1, start, end);
    else if (end > start) {
      // Punctuation may simply split a shared word. Only mark genuinely added code points.
      let offset = start;
      for (const [operation, point] of diff(Array.from(next.slice(start, end)), Array.from(removed))) {
        if (operation === -1) continue;
        if (operation === 1) added.fill(1, offset, offset + point.length);
        offset += point.length;
      }
    }
    removed = "";
  }
  for (const [operation, token] of diff(tokens(next), tokens(previous))) {
    if (operation === -1) removed += token;
    else if (operation === 1) end += token.length;
    else {
      markRun();
      end += token.length;
      start = end;
    }
  }
  markRun();
  return added;
}

/** Use complete word boundaries even for one inserted letter. Separators keep only the new characters. */
export function insertedText(next: string, previous: string): string {
  if (!previous) return next;
  if (previous.includes(next)) return "";
  const added = additions(next, previous);
  let kept = "";
  for (const { segment, index, isWordLike } of words.segment(next)) {
    if (isWordLike) {
      if (added.subarray(index, index + segment.length).includes(1)) kept += segment;
    } else {
      for (let i = 0; i < segment.length; i++) if (added[index + i]) kept += segment[i];
    }
  }
  return kept;
}
