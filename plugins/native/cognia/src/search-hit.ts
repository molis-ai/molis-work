/** Match the catalog's literal search and return the range in the original text. */
export function searchHit(text: string, term: string): { start: number; end: number } | null {
  if (!term) return null;
  const lower = text.toLocaleLowerCase(), needle = term.toLocaleLowerCase();
  const at = lower.indexOf(needle);
  if (at < 0) return null;
  const until = at + needle.length;
  if (text.length === lower.length) return { start: at, end: until };
  // A capital such as İ can become two code points. Map the hit to the complete original characters.
  let offset = 0, folded = 0, start = 0;
  for (const letter of text) {
    if (folded <= at) start = offset;
    offset += letter.length;
    folded += letter.toLocaleLowerCase().length;
    if (folded >= until) return { start, end: offset };
  }
  return null;
}
