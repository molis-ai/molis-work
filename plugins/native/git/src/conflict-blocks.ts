/**
 * Merge-conflict blocks in a file's text, read the same way by the page and by the Host. Only a complete
 * `<<<<<<<` … `=======` … `>>>>>>>` block is a conflict: a lone marker-shaped line, such as a Markdown `=======`
 * setext underline, is ordinary content (BP coding/git conflict markers).
 */
export interface ConflictBlock { start: number; end: number; ours: string[]; base: string[]; theirs: string[] }

/** The conflicts in a file's text: where each starts and ends, and the lines of each side. */
export function conflictBlocks(text: string): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  const lines = text.split("\n");
  // A literal marker of another width in a file must not restart the actual conflict.
  // Keep offsets only, so an unfinished example cannot multiply the stored file contents.
  const pending = new Map<number, { start: number; base?: number; divider?: number }>();
  lines.forEach((line, index) => {
    const marker = /^(?:<+|\|+|=+|>+)(?=\s|$)/u.exec(line)?.[0]; // Git marker syntax, including conflict-marker-size.
    if (!marker) return;
    const width = marker.length;
    if (marker[0] === "<") {
      pending.set(width, { start: index });
      return;
    }
    const block = pending.get(width);
    if (!block) return;
    if (block.divider === undefined) {
      if (marker[0] === "|") block.base ??= index;
      if (marker[0] === "=") block.divider = index;
      return;
    }
    if (marker[0] !== ">") return;
    const { start, base, divider } = block;
    blocks.push({
      start, end: index,
      ours: lines.slice(start + 1, base ?? divider),
      base: base === undefined ? [] : lines.slice(base + 1, divider),
      theirs: lines.slice(divider + 1, index),
    });
    pending.clear();
  });
  return blocks;
}

/** Whether any complete conflict block is still in the text. */
export const hasConflictBlock = (text: string): boolean => conflictBlocks(text).length > 0;
