/** One date the quick entry found in a line, as the page shows it: a chip the person can drop before saving. */
export interface TodoQuickPart {
  /** Which field the words fill. */
  readonly field: "due_date" | "planned_date" | "remind_at";
  /** The words as the person wrote them; they leave the title when the date is taken. */
  readonly phrase: string;
  /** What of `phrase` stays in the title when the date is taken: a planned day's time, which has no field of its own. */
  readonly remains: string;
  readonly date: string;
  /** HH:MM when a time came with it. */
  readonly time: string | null;
  /** Why the words could also mean another day, as the model said it; null when they are plain. */
  readonly note: string | null;
}

export interface TodoQuickRead {
  /** The line without the words of the dates taken. */
  readonly title: string;
  readonly parts: readonly TodoQuickPart[];
}

/**
 * The title once these dates are taken: their words leave the line, a dropped date's words stay as written. Self-contained
 * (no imports), so the page's bundle takes it as it is.
 */
export function quickTitle(text: string, parts: readonly TodoQuickPart[]): string {
  let title = text;
  for (const part of parts) title = title.replace(part.phrase, part.remains);
  // Separators left dangling where the words were ("周四前，给王总回电话", "Call Lee, by Friday") go too.
  title = title.replace(/\s+/gu, " ").replace(/^[\s,，、:：;；]+|[\s,，、:：;；]+$/gu, "").trim();
  return title || text.trim();
}
