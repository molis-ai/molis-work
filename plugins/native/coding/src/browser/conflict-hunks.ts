/**
 * The conflict blocks of a merged text, as the integration editor reads them. One block is main's lines, the original
 * base, then the subtask's; taking a side rewrites only that block, like accept current/incoming/both. Only a complete
 * `<<<<<<<` … `=======` … `>>>>>>>` block is a conflict: a lone marker-shaped line, such as a Markdown `=======` setext
 * underline, is content (BP coding/git conflict markers). Pure, so a test can bundle it alone.
 */
const HUNKS = /^<{7}(?:[ \t\r][^\n]*)?\n([\s\S]*?)(?:^\|{7}(?:[ \t\r][^\n]*)?\n[\s\S]*?)?^={7}(?:[ \t\r][^\n]*)?\n([\s\S]*?)^>{7}(?:[ \t\r][^\n]*)?(?:\n|$)/gm;

export type Side = "ours" | "theirs" | "both";

export const hunks = (text: string) => [...text.matchAll(HUNKS)].map(match => ({ ours: match[1], theirs: match[2] }));

export const take = (text: string, index: number, how: Side) => {
  let at = 0;
  return text.replace(HUNKS, (all, ours: string, theirs: string) => at++ !== index ? all : how === "ours" ? ours : how === "theirs" ? theirs : ours + theirs);
};
