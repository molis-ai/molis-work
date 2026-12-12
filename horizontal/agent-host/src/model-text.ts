/**
 * Preview model-facing material whose full text is available at `readRef`.
 * The caller budgets source Unicode code points. The notice is additional context.
 * A person's own input goes whole or as an on-demand material (decision 91).
 */
export function truncateForModel(text: string, maxContentCharacters: number, readRef: string): string {
  if (!Number.isSafeInteger(maxContentCharacters) || maxContentCharacters < 0) {
    throw new RangeError("Invalid model text preview length");
  }
  if (text.length <= maxContentCharacters) return text;

  let count = 0, end = 0;
  for (const character of text) {
    if (count < maxContentCharacters) end += character.length;
    count++;
  }
  if (end === text.length) return text;
  if (!readRef.trim()) throw new TypeError("A truncated preview needs a reference to the full text");

  // R8 product convention (P4, §9 Q2): one English omission notice with a count and a readable reference.
  return `${text.slice(0, end)}\n[… ${count - maxContentCharacters} characters omitted. Read the full text via ${readRef}.]`;
}
