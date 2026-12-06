// S-20 / CCR-08: independent records retain every test reference and refusal check.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SECURITY_DOC, SECURITY_RECORDS, securityInvariantProblems } from "../scripts/gates/security-invariants.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const records = readdirSync(`${root}${SECURITY_RECORDS}`).filter(name => /^S-.*\.md$/.test(name)).map(name => SECURITY_RECORDS + name);
// The tracked tree, as the health gate reads it: the code column is checked against every tracked file.
const FILES = execFileSync("git", ["-c", "core.quotepath=off", "ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter(Boolean);
const sourceCache = new Map<string, string | null>();
const read = (file: string): string | null => {
  if (!sourceCache.has(file)) { try { sourceCache.set(file, readFileSync(`${root}${file}`, "utf8")); } catch { sourceCache.set(file, null); } }
  return sourceCache.get(file)!;
};
const real = { files: FILES, read };
const altered = (changes: Record<string, string | null>, extraFiles: string[] = []) => ({
  files: [...FILES.filter(file => changes[file] !== null), ...extraFiles],
  read: (file: string) => file in changes ? changes[file]! : read(file),
});
const packageJson = JSON.parse(read("package.json")!) as { scripts: Record<string, string> };
const extra = `${SECURITY_RECORDS}S-extra.md`;
const row = (cells: string) => altered({ [extra]: `| S-extra | ${cells} |\n` }, [extra]);
const namedEntry = "`tests/security-invariants-local-entry.test.ts`「a mutation without the Origin, the token or the one-time key is refused before any handler runs」";
const nobodyWrote = ["a", "title", "nobody", "wrote", "twice"].join(" ");

test("S-20 the table is checked: each way it can stop being true is caught", () => {
  assert.deepEqual(securityInvariantProblems(real), [], "the repository as it is");
  assert.ok(records.length >= 20, "the document has its records");
  const expectProblem = (what: string, snapshot: ReturnType<typeof altered>, pattern: RegExp) => {
    const problems = securityInvariantProblems(snapshot);
    assert.ok(problems.some(problem => pattern.test(problem)), `${what}: ${JSON.stringify(problems)}`);
  };
  expectProblem("the document is gone", altered({ [SECURITY_DOC]: null }), /is missing/);
  expectProblem("a row names no test", row("an invariant with nothing behind it | somewhere | |"), /S-extra names no test/);
  expectProblem("a row names a missing test", row("x | y | `tests/no-such-file.test.ts` |"), /tests\/no-such-file\.test\.ts, which does not exist/);
  let count = 0;
  for (const file of records) {
    const text = read(file)!;
    for (const match of text.split("\n").filter(line => /^\| S-/.test(line)).join("\n").matchAll(/「([^」]+)」/g)) {
      count++;
      expectProblem(`「${match[1]}」 was renamed`, altered({ [file]: text.replace(match[0], `「${nobodyWrote}」`) }), new RegExp(`names 「${nobodyWrote}」`));
    }
  }
  assert.ok(count >= 50, "all title fragments retain mutation coverage");
  const unscheduled = "tests/rss-custom-feeds.test.ts";
  const unscheduledTitle = "this test exists in the snapshot";
  expectProblem("a CI test that CI does not run", altered({
    [extra]: `| S-extra | x | y | \`${unscheduled}\`「${unscheduledTitle}」 | |\n`,
    [unscheduled]: `import test from "node:test";\ntest("${unscheduledTitle}", () => {});\n`,
  }, [extra, unscheduled]), /do not run it/);
  const duplicate = `${SECURITY_RECORDS}S-duplicate.md`;
  expectProblem("an ID is used twice", altered({ [duplicate]: read(`${SECURITY_RECORDS}S-06.md`)! }, [duplicate]), /S-06 is on two rows/);
  expectProblem("filename and ID differ", altered({ [`${SECURITY_RECORDS}S-07.md`]: read(`${SECURITY_RECORDS}S-06.md`)! }), /must match its filename/);
  expectProblem("empty record", altered({ [`${SECURITY_RECORDS}S-07.md`]: "# S-07\n" }), /expected exactly one/);
  expectProblem("an unmapped invariant test", altered({ "tests/security-invariants-extra.test.ts": "" }, ["tests/security-invariants-extra.test.ts"]), /security-invariants-extra\.test\.ts is named by no row/);
  const trimmed = { ...packageJson, scripts: { ...packageJson.scripts, "test:security": packageJson.scripts["test:security"]!.replace(" tests/memory-service.test.ts", "") } };
  expectProblem("a test removed from test:security", altered({ "package.json": JSON.stringify(trimmed) }), /tests\/memory-service\.test\.ts as run by CI/);
  const independent = row(`new boundary | code | ${namedEntry} |`);
  assert.deepEqual(securityInvariantProblems(independent), [], "semantic IDs need no shared sequence");
});

const unnamed = `${namedEntry}; \`tests/memory-service.test.ts\``;
for (const [label, column, ci, local] of [
  ["a missing CI title", "CI", unnamed, ""],
  ["a missing local title", "local", "", unnamed],
  ["an empty title", "CI", `${unnamed}「」`, ""],
  ["a title of only whitespace", "local", "", `${unnamed}「   」`],
]) {
  test(`NSEC-02 rejects ${label} beside a named test`, () => {
    assert.deepEqual(securityInvariantProblems(row(`new boundary | code | ${ci} | ${local}`)), [
      `${extra}:1: S-extra lists tests/memory-service.test.ts in the ${column} column without a non-blank test title fragment`,
    ]);
  });
}

test("NSEC-03 each title fragment in one reference must be present", () => {
  assert.deepEqual(securityInvariantProblems(row(`new boundary | code | | ${namedEntry}「a refused mutation does not use up its key」`)), []);
  assert.deepEqual(securityInvariantProblems(row(`new boundary | code | | ${namedEntry}「${nobodyWrote}」`)), [
    `${extra}:1: S-extra names 「${nobodyWrote}」 in tests/security-invariants-local-entry.test.ts, which says nothing of the sort`,
  ]);
});

test("B27G-01 the code column names tracked files written from the root, whatever has the same name elsewhere", () => {
  const record = `${SECURITY_RECORDS}S-onboarding-secret-hold.md`, text = read(record)!;
  const named = "packages/contracts/src/services/materials.ts";
  assert.ok(text.includes("`" + named + "`") && FILES.includes("plugins/native/coding/src/materials.ts"), "the fixture names a file whose name another package shares");
  const reported = (snapshot: ReturnType<typeof altered>, code: string) =>
    assert.ok(securityInvariantProblems(snapshot).some(problem => problem.startsWith(`${record}:`) && problem.includes(`names \`${code}\` in its code column`)), code);
  reported({ files: FILES.filter(file => file !== named), read }, named);
  reported(altered({ [record]: text.replace("`" + named + "`", "`materials.ts`") }), "materials.ts");
  reported(altered({ [record]: text.replace("`" + named + "`", "`../packages/contracts/src/services/materials.ts:12`") }), "../packages/contracts/src/services/materials.ts");
  reported(altered({ [record]: text.replace("`" + named + "`", "`services/materials.ts`") }), "services/materials.ts");
  assert.deepEqual(securityInvariantProblems(altered({ [record]: text.replace("`" + named + "`", "`" + named + ":40-52`") })), [], "a line range is not checked");
  const upstream = read(`${SECURITY_RECORDS}S-38.md`)!;
  assert.match(upstream, /\[packages\/sdk\/src\/host\/plugin\/node-command-env\.ts\]\(https:\/\/github\.com\//, "an upstream source is a link, not a code path");
});

test("B27G-02 a browser security test is mapped like any other, and its tree without the table is the table deleted", () => {
  const e2e = "tests/security-invariants-extra.e2e.test.ts";
  const title = "an extra browser refusal is asserted";
  const source = `import test from "node:test";\ntest("${title}", () => {});\n`;
  const only = { files: [e2e], read: (file: string) => file === e2e ? source : null };
  assert.deepEqual(securityInvariantProblems(only), [`${SECURITY_DOC} is missing: it maps every security invariant to its code and its tests`]);
  const unmapped = altered({ [e2e]: source }, [e2e]);
  assert.ok(securityInvariantProblems(unmapped).some(problem => problem === `${e2e} is named by no row of ${SECURITY_DOC}; add the invariant it holds, or the row that cites it`));
  const mapped = altered({ [e2e]: source, [extra]: `| S-extra | x | code | | \`${e2e}\`「${title}」 |\n` }, [e2e, extra]);
  assert.deepEqual(securityInvariantProblems(mapped), [], "named by a row, with its real title, in the local column");
});

test("B27G-03 an unquarantined entry of a valid product subset plan is CI evidence; leaving the list or entering quarantine is not", () => {
  const list = read("tests/ci-product-subset.txt")!, quarantine = read("tests/quarantine.json")!;
  const settled = "tests/web-mutation-key-settle.test.ts";
  assert.ok(list.split("\n").includes(settled) && !(packageJson.scripts["test:security"] ?? "").includes(settled), "S-03 cites it through the subset alone");
  const notRun = /S-03 lists tests\/web-mutation-key-settle\.test\.ts as run by CI/;
  const problems = (changes: Record<string, string | null>) => securityInvariantProblems(altered(changes));
  assert.ok(problems({ "tests/ci-product-subset.txt": list.split("\n").filter(line => line !== settled).join("\n") }).some(problem => notRun.test(problem)), "left the list");
  const held = JSON.parse(quarantine) as { entries: unknown[] };
  held.entries.push({ file: settled, owner: "@example", since: "2026-11-01", expires: "2026-11-20", reason: "fixture: a flaky refusal seen in the Linux probe" });
  assert.ok(problems({ "tests/quarantine.json": JSON.stringify(held) }).some(problem => notRun.test(problem)), "quarantined");
  assert.ok(problems({ "tests/ci-product-subset.txt": `${list}\nnot a test path\n` }).some(problem => notRun.test(problem)), "a plan with a problem of its own counts for nothing");
});

test("F-btd-w3-02 every invariant row must have strictly 5 columns (unescaped '|' fails)", () => {
  const shifted = row("contains unescaped `host | none` pipe | code | " + namedEntry + " |");
  const problems = securityInvariantProblems(shifted);
  assert.ok(problems.some((problem: string) => problem.includes("row must have exactly 5 columns")), JSON.stringify(problems));
});

test("F-TEST-01 darwin-only tests in the CI column require a blocking macOS job in ci.yml", () => {
  const darwinHeaderFile = "tests/security-invariants-darwin-only-fixture.test.ts";
  const darwinHeaderTitle = "darwin header only refusal";
  const darwinSkipFile = "tests/security-invariants-darwin-skip-fixture.test.ts";
  const darwinSkipTitle = "darwin inline skip refusal";
  const darwinOnly = (snapshot: ReturnType<typeof altered>, file: string) =>
    securityInvariantProblems(snapshot).some((problem: string) => problem.includes(file) && problem.includes("darwin-only (skipped on Linux)"));
  // The macOS step's `--with-macos-cases` runs every file with a macOS-only test (scripts/run-tests.mjs). Taken out, only the
  // hand-kept test:security:macos list counts, and the three refusals below are the ones from before it.
  const ciYml = read(".github/workflows/ci.yml")!;
  assert.match(ciYml, / --with-macos-cases /, "the blocking macOS step runs the files with macOS-only tests");
  const withoutCases = { ".github/workflows/ci.yml": ciYml.replaceAll(" --with-macos-cases", "") };
  const header = {
    [extra]: `| S-extra | x | code | \`${darwinHeaderFile}\`「${darwinHeaderTitle}」 | |\n`,
    [darwinHeaderFile]: `// @requires-platform darwin\nimport test from "node:test";\ntest("${darwinHeaderTitle}", () => {});\n`,
  };
  const skip = {
    [extra]: `| S-extra | x | code | \`${darwinSkipFile}\`「${darwinSkipTitle}」 | |\n`,
    [darwinSkipFile]: `import test from "node:test";\ntest("${darwinSkipTitle}", { skip: process.platform !== "darwin" }, () => {});\n`,
  };
  // Matched by test:security glob (`tests/security-invariants-*.test.ts`), NOT in test:security:macos -> must fail!
  assert.ok(darwinOnly(altered({ ...withoutCases, ...header }, [extra, darwinHeaderFile]), darwinHeaderFile), "header-marked darwin test fails without macOS CI coverage");
  assert.ok(darwinOnly(altered({ ...withoutCases, ...skip }, [extra, darwinSkipFile]), darwinSkipFile), "darwin-skipped test fails without macOS CI coverage");
  // Removing a darwin-only file from test:security:macos causes existing macOS CI invariants to fail.
  const withoutMacos = { ...packageJson, scripts: { ...packageJson.scripts, "test:security:macos": packageJson.scripts["test:security:macos"]!.replace(" tests/security-invariants-computer-gesture.test.ts", "") } };
  assert.ok(
    darwinOnly(altered({ ...withoutCases, "package.json": JSON.stringify(withoutMacos) }), "tests/security-invariants-computer-gesture.test.ts"),
    "dropping a darwin-only invariant from test:security:macos fails the gate",
  );

  // With it, the macOS job runs them: the same two files and the dropped entry are covered without a hand-kept line.
  assert.equal(darwinOnly(altered(header, [extra, darwinHeaderFile]), darwinHeaderFile), false, "the macOS job runs a header-marked file");
  assert.equal(darwinOnly(altered(skip, [extra, darwinSkipFile]), darwinSkipFile), false, "the macOS job runs a file with a darwin-skipped case");
  assert.equal(darwinOnly(altered({ "package.json": JSON.stringify(withoutMacos) }), "tests/security-invariants-computer-gesture.test.ts"), false,
    "the macOS job runs a darwin-only file the hand-kept list no longer names");
  // It reaches only files with a macOS-only test: a plain file no CI list names is refused as before, with the option or without it.
  const plainFile = "tests/plain-linux-fixture.test.ts", plainTitle = "a plain refusal no CI list names";
  const plain = {
    [extra]: `| S-extra | x | code | \`${plainFile}\`「${plainTitle}」 | |\n`,
    [plainFile]: `import test from "node:test";\ntest("${plainTitle}", () => {});\n`,
  };
  for (const [with_, changes] of [["with", plain], ["without", { ...withoutCases, ...plain }]] as const) {
    assert.ok(securityInvariantProblems(altered(changes, [extra, plainFile])).some((problem: string) => problem.includes(plainFile) && problem.includes("do not run it")),
      `a plain file in the CI column that nothing runs is refused ${with_} --with-macos-cases`);
  }
});

test("S-20 pnpm health:check runs this check: a scratch tree whose only fault is a security one fails with the problem printed", () => {
  // Through the real entry (scripts/check-health-gates.mjs --root), so dropping its call to securityInvariantProblems turns this red.
  const repo = mkdtempSync(path.join(tmpdir(), "health-security-wiring-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=gates", "-c", "user.email=gates@example.invalid", ...args],
      { cwd: repo, encoding: "utf8", stdio: "pipe" });
    const gate = () => {
      const run = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/check-health-gates.mjs", import.meta.url)), "--root", repo], { encoding: "utf8" });
      return { code: run.status, out: `${run.stdout}${run.stderr}` };
    };
    git("init", "-q", "-b", "main");
    mkdirSync(path.join(repo, "tests"));
    const unmapped = "tests/security-invariants-extra.test.ts";
    writeFileSync(path.join(repo, unmapped), `import test from "node:test";\ntest("an extra refusal is asserted", () => {});\n`);
    git("add", "-A");
    const failed = gate();
    assert.equal(failed.code, 1, failed.out);
    assert.match(failed.out, /Guardrails failed:\nsecurity invariants:\n {2}- docs\/system\/SECURITY-INVARIANTS\.md is missing: it maps every security invariant to its code and its tests/);

    // The same tree without the security test passes, so the failure above came from this check and nothing else.
    git("mv", unmapped, "tests/extra.test.ts");
    const passed = gate();
    assert.equal(passed.code, 0, passed.out);
    assert.match(passed.out, /Guardrails passed: security invariants,/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("S-20 a Rust test of the desktop crate is named by its #[test] fn, and in the CI column only while CI runs cargo test", () => {
  const rust = "apps/desktop/adapters/tauri/src/context_directory_files.rs";
  const ci = (fn: string) => row(`x | code | \`${rust}\`「${fn}」 | `);
  assert.deepEqual(securityInvariantProblems(ci("file_rule_matches_the_hosts")), [], "a #[test] fn the native-checks job runs");
  const noFn = /S-extra names 「(.+)」 in apps\/desktop\/adapters\/tauri\/src\/context_directory_files\.rs, which has no #\[test\] fn of that name/;
  for (const fn of ["a_test_nobody_wrote", "file_skip_reason", "file_rule_matches", "file rule matches the hosts"]) {
    assert.ok(securityInvariantProblems(ci(fn)).some(problem => noFn.test(problem)), `${fn}: missing, not a test, a prefix or not a name`);
  }
  // Without a blocking job that runs `native-checks.mjs rust`, the CI column is refused; the local column still names it.
  const ciYml = read(".github/workflows/ci.yml")!;
  assert.ok(ciYml.includes("node scripts/gates/native-checks.mjs rust"));
  const withoutCargo = { ".github/workflows/ci.yml": ciYml.replaceAll("node scripts/gates/native-checks.mjs rust", "node scripts/gates/native-checks.mjs swift") };
  const inCi = altered({ ...withoutCargo, [extra]: `| S-extra | x | code | \`${rust}\`「file_rule_matches_the_hosts」 | |\n` }, [extra]);
  assert.ok(securityInvariantProblems(inCi).some(problem => problem.includes("no blocking job in .github/workflows/ci.yml runs `node scripts/gates/native-checks.mjs rust`")));
  const local = altered({ ...withoutCargo, [extra]: `| S-extra | x | code | | \`${rust}\`「file_rule_matches_the_hosts」 |\n` }, [extra]);
  // Only the row made here: real records that list Rust tests in their CI column are refused too once no job runs cargo test.
  assert.deepEqual(securityInvariantProblems(local).filter((problem: string) => problem.includes("S-extra")), [], "the local column needs only the fn");
  // A Rust file outside the crate cargo test runs is not a test reference at all.
  assert.ok(securityInvariantProblems(row("x | code | `server/src/sync/protocol.rs`「anything」 | ")).some(problem => problem.includes("S-extra names no test")));
});
