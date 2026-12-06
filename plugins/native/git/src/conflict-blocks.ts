/**
 * Merge-conflict blocks in a file's text, read the same way by the page and by the Host. Only a complete
 * `<<<<<<<` … `=======` … `>>>>>>>` block is a conflict: a lone marker-shaped line, such as a Markdown `=======`
 * setext underline, is ordinary content (BP coding/git conflict markers).
 */
export interface ConflictBlock { start: number; end: number; ours: string[]; base: string[]; theirs: string[] }

const hasMark = (line: string, mark: string): boolean => {
  const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
  return clean === mark || (clean.startsWith(mark) && /\s/u.test(clean[mark.length]!));
};

/** The conflicts in a file's text: where each starts and ends, and the lines of each side. */
export function conflictBlocks(text: string): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  let block: ConflictBlock | null = null, part: "ours" | "base" | "theirs" = "ours";
  text.split("\n").forEach((line, index) => {
    if (hasMark(line, "<<<<<<<")) { block = { start: index, end: index, ours: [], base: [], theirs: [] }; part = "ours"; return; }
    if (!block) return;
    if (part !== "theirs" && hasMark(line, "|||||||")) { part = "base"; return; }
    if (part !== "theirs" && hasMark(line, "=======")) { part = "theirs"; return; }
    if (part === "theirs" && hasMark(line, ">>>>>>>")) { block.end = index; blocks.push(block); block = null; return; }
    block[part].push(line);
  });
  return blocks;
}

/** Whether any complete conflict block is still in the text. */
export const hasConflictBlock = (text: string): boolean => conflictBlocks(text).length > 0;
