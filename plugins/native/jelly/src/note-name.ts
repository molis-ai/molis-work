export const excerpt = (body: string) => [...body.replace(/\s+/gu, " ").trim()].slice(0, 200).join("");

/** A line without the marks Markdown opens it with (heading, quote, list, task box) or puts around its words. */
const plain = (line: string): string =>
  line.trim().replace(/^(?:#+\s*|>\s*|[-+*]\s+)+/u, "").replace(/^\[[ xX]\]\s+/u, "").replace(/[*`>_]/gu, "");

/** A note's name as lists show it: its title, else its whole first line with the Markdown marks rendered away; CSS shortens the row. */
export const noteName = (note: { title: string; body: string }): string =>
  note.title.trim() || plain(note.body.trim().split("\n", 1)[0]!);

/** What follows the name in a note's excerpt, so a list row never says the same words twice. */
export const noteRest = (note: { name: string; excerpt: string }): string => {
  const text = plain(note.excerpt), name = note.name.replace(/\s+/gu, " ");
  return plain(text.startsWith(name) ? text.slice(name.length) : text).replace(/(^|\s)\[[ xX]\]\s/gu, "$1");
};
