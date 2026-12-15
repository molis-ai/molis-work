/** One date the quick entry found in a line, as the page shows it: a chip the person can drop before saving. */
export interface TodoQuickPart {
  /** Which field the words fill. */
  readonly field: "due_date" | "planned_date" | "remind_at";
  /** The words as the person wrote them; they stay in the title, the date only fills its own field. */
  readonly phrase: string;
  readonly date: string;
  /** HH:MM when a time came with it. */
  readonly time: string | null;
  /** Why the words could also mean another day, as the model said it; null when they are plain. */
  readonly note: string | null;
}

export interface TodoQuickRead {
  readonly parts: readonly TodoQuickPart[];
  readonly raw_reply?: string;
  readonly json_invalid?: true;
  readonly truncated?: true;
}
