export const excerpt = (body: string) => [...body.replace(/\s+/gu, " ").trim()].slice(0, 200).join("");

/** A note's name as lists show it: its title, else its whole first line with the Markdown marks rendered away; CSS shortens the row. */
export const noteName = (note: { title: string; body?: string; excerpt?: string }): string =>
  note.title.trim() ||
  (note.body ?? note.excerpt ?? "")
    .trim()
    .split("\n", 1)[0]!
    .replace(/^#+\s*|[*`>_]/gu, "");
