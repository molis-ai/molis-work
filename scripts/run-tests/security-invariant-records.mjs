// The health gate checks every test reference. The Node runners use the same rows to set a per-file retry budget.
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";

export const SECURITY_RECORDS = "docs/system/security-invariants/";
export const ROW = /^\|\s*(S-(?:\d+|[a-z][a-z0-9-]*))\s*\|/;
export const EXPECTED_COLUMNS = 5;
const NODE_TEST = String.raw`tests\/[^\`\s]+\.test\.(?:ts|mjs)`;
const ANY_NODE_TEST_BACKTICK = /`((?:tests|apps|examples|horizontal|modules|packages|plugins|scripts|server|tooling)\/[^`\s]+\.test\.(?:ts|mts|mjs))`/g;
const SECURITY_TEST_BASENAME = /^(?:security-invariants-.+|.+[-_.]security(?:\.[^.]+)?)\.test\.(?:ts|mts|mjs)$/i;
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

/** Every Node test file cited in a security-invariant record's test columns or prose notes (excluding table Code columns). */
export function parseInvariantProseTests(raw) {
  const files = new Set();
  for (const line of raw.split("\n")) {
    if (ROW.test(line)) {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      if (cells.length === EXPECTED_COLUMNS) {
        for (const cell of [cells[3], cells[4]]) {
          for (const match of cell.matchAll(ANY_NODE_TEST_BACKTICK)) files.add(match[1]);
        }
      }
      continue;
    }
    for (const match of line.matchAll(ANY_NODE_TEST_BACKTICK)) files.add(match[1]);
  }
  return files;
}

function readPackageSecurityTests(root) {
  const pkgPath = path.join(root, "package.json");
  if (!existsSync(pkgPath)) return [];
  let command = "";
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    command = typeof pkg?.scripts?.["test:security"] === "string" ? pkg.scripts["test:security"] : "";
  } catch {
    return [];
  }
  const files = [];
  for (const token of command.split(/\s+/)) {
    if (!/^(?:tests|apps|examples|horizontal|modules|packages|plugins|scripts|server|tooling)\//.test(token)) continue;
    if (!/\.test\.(?:ts|mts|mjs)$/.test(token)) continue;
    if (token.includes("*")) {
      for (const expanded of globSync(token, { cwd: root })) files.push(expanded.replaceAll("\\", "/"));
    } else {
      files.push(token);
    }
  }
  return files;
}

/** Decision 88 / D15: a failure in a named file counts on its first attempt, whichever job scheduled it. */
export function readTestRetryPolicy(root, retries) {
  if (!retries) return () => 0;
  const cited = new Set(readPackageSecurityTests(root));
  for (const file of globSync(`${SECURITY_RECORDS}S-*.md`, { cwd: root })) {
    const raw = readFileSync(path.join(root, file), "utf8");
    for (const { ci, local } of parseInvariantRows(raw)) {
      for (const ref of [...ci, ...local]) cited.add(ref.file);
    }
    for (const ref of parseInvariantProseTests(raw)) cited.add(ref);
  }
  return (file) => {
    const normalized = String(file).replaceAll("\\", "/");
    return cited.has(normalized) || SECURITY_TEST_BASENAME.test(path.basename(normalized)) ? 0 : retries;
  };
}
