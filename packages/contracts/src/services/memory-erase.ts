/** What stands where words were erased from a memory. */
export const ERASED_MARK = "••••";

/** A stretch of a memory's words: one that stays, or one that goes because of `passage`. */
export interface ErasedPart { readonly text: string; readonly from: number; readonly passage?: string }

/**
 * What erasing these passages takes out of the words. A password is gone wherever it stands, inside a longer word too, and the longest
 * passage goes first, so that none of them hides part of another. The page shows exactly this before the person agrees.
 */
export function erasedParts(text: string, passages: readonly string[]): ErasedPart[] {
  let parts: ErasedPart[] = [{ text, from: 0 }];
  for (const passage of [...passages].sort((a, b) => b.length - a.length)) if (passage) parts = parts.flatMap(part => {
    if (part.passage !== undefined) return [part];
    const cut: ErasedPart[] = [];
    let at = 0;
    for (let found = part.text.indexOf(passage); found >= 0; found = part.text.indexOf(passage, at)) {
      if (found > at) cut.push({ text: part.text.slice(at, found), from: part.from + at });
      cut.push({ text: passage, from: part.from + found, passage });
      at = found + passage.length;
    }
    return at < part.text.length ? [...cut, { text: part.text.slice(at), from: part.from + at }] : cut;
  });
  return parts;
}

export const withoutPassages = (text: string, passages: readonly string[]): string =>
  erasedParts(text, passages).map(part => part.passage === undefined ? part.text : ERASED_MARK).join("");
