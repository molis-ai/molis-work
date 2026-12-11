// The health gate checks every test reference. The Node runners use the same rows to set a per-file retry budget.
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

export const SECURITY_RECORDS = "docs/system/security-invariants/";
export const ROW = /^\|\s*(S-(?:\d+|[a-z][a-z0-9-]*))\s*\|/;
export const EXPECTED_COLUMNS = 5;
const NODE_TEST = String.raw`tests\/[^\`\s]+\.test\.(?:ts|mjs)`;
const NIGHTLY_MACOS_MARK = /仅夜间\s*macOS|夜间\s*macOS|nightly\s+macOS/iu;

// The gate also checks the desktop Rust crate's #[test] names. Node runners only schedule the Node test references.
export function parseInvariantRows(raw, rustRoot) {
  const testFile = rustRoot ? String.raw`(?:${NODE_TEST}|${rustRoot}/[^\`\s]+\.rs)` : NODE_TEST;
  const reference = new RegExp(String.raw`\`(${testFile})\`([\s\S]*?)(?=\`${testFile}\`|$)`, "g");
  const references = (cell) => [...cell.matchAll(reference)].map((match) => ({
    file: match[1],
    fragments: [...match[2].matchAll(/「([^」]+)」/g)].map((fragment) => fragment[1]),
    nightlyMacos: NIGHTLY_MACOS_MARK.test(match[2]),
  }));

  const rows = [];
  for (const [index, line] of raw.split("\n").entries()) {
    const match = line.match(ROW);
    if (!match) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    const row = { id: match[1], lineNumber: index + 1, columnCount: cells.length };
    if (cells.length !== EXPECTED_COLUMNS) rows.push({ ...row, codeCell: "", ci: [], local: [] });
    else rows.push({ ...row, codeCell: cells[2], ci: references(cells[3]), local: references(cells[4]) });
  }
  return rows;
}

/** Decision 88 / D15: a failure in a named file counts on its first attempt, whichever job scheduled it. */
export function readTestRetryPolicy(root, retries) {
  if (!retries) return () => 0;
  const cited = new Set();
  for (const file of globSync(`${SECURITY_RECORDS}S-*.md`, { cwd: root })) {
    for (const { ci, local } of parseInvariantRows(readFileSync(path.join(root, file), "utf8"))) {
      for (const ref of [...ci, ...local]) cited.add(ref.file);
    }
  }
  return (file) => cited.has(file) || path.basename(file).startsWith("security-invariants-") ? 0 : retries;
}
