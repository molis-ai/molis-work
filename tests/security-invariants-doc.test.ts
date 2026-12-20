// S-20 / CCR-08 / SLIM-02 / SLIM-16: independent records retain every Bucket C refusal check, PR-blocking CI coverage, and slimmed health guardrails.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SECURITY_DOC, SECURITY_RECORDS, extractMacosCiCoverage, extractMacosCiTokens, securityInvariantProblems } from "../scripts/gates/security-invariants.mjs";
import { runParallel } from "../scripts/run-tests/pool.mjs";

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
const altered = (changes: Record<string, string | null>, extraFiles: string[] = []) => {
  const hasDeletions = Object.values(changes).some(value => value === null);
  const files = !hasDeletions && extraFiles.length === 0
    ? FILES
    : [...(hasDeletions ? FILES.filter(file => changes[file] !== null) : FILES), ...extraFiles];
  return {
    files,
    read: (file: string) => file in changes ? changes[file]! : read(file),
  };
};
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

test("S-20 both runners keep the first failure of a file cited in either test column", async (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), "molis-invariant-retries-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(path.join(repo, SECURITY_RECORDS), { recursive: true });
  mkdirSync(path.join(repo, "tests"));
  mkdirSync(path.join(repo, "node_modules"));
  symlinkSync(path.join(root, "node_modules/tsx"), path.join(repo, "node_modules/tsx"));

  const ci = "tests/authority.test.mjs", local = "tests/local.test.mjs", other = "tests/i18n.test.ts";
  const files = [ci, local, other];
  writeFileSync(path.join(repo, SECURITY_RECORDS, "S-fixture.md"),
    `| S-fixture | refusal | \`${other}\` | \`${ci}\`「refusal」 | \`${local}\`「refusal」 |\n`);
  for (const file of files) {
    // A cited file would pass on its first retry. The ordinary file needs both requested retries.
    writeFileSync(path.join(repo, file), `import test from "node:test";
import { appendFileSync, readFileSync } from "node:fs";
test("refusal", () => {
  const counter = ${JSON.stringify(file + ".attempts")};
  appendFileSync(counter, "x");
  if (readFileSync(counter, "utf8").length <= ${file === other ? 2 : 1}) throw new Error("first attempts fail");
});`);
  }
  const counter = (file: string) => path.join(repo, file + ".attempts");
  const attempts = () => files.map(file => readFileSync(counter(file), "utf8").length);
  const exitCode = await runParallel(repo, files.map(file => path.join(repo, file)),
    { jobs: 1, browserJobs: 1, timeoutSeconds: 30, retries: 2, testArgs: [], verbose: false });
  assert.equal(exitCode, 1);
  assert.deepEqual(attempts(), [1, 1, 3]);

  for (const file of files) rmSync(counter(file));
  const smokes = ["a", "b", "c"].map(name => `tests/${name}.e2e.test.mjs`);
  for (const file of smokes) writeFileSync(path.join(repo, file), "");
  writeFileSync(path.join(repo, "tests/ci-product-subset.txt"), [...files, ...smokes].join("\n"));
  writeFileSync(path.join(repo, "tests/quarantine.json"), JSON.stringify({ entries: [] }));
  const out = path.join(repo, "out");
  const subset = spawnSync(process.execPath, [path.join(root, "scripts/ci-product-subset.mjs"),
    "--root", repo, "--out", out, "--only", "authority|local|i18n", "--retries", "2"],
    { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } });
  assert.equal(subset.status, 1, subset.stdout + subset.stderr);
  assert.deepEqual(attempts(), [1, 1, 3]);
  const report = JSON.parse(readFileSync(path.join(out, "report.json"), "utf8"));
  assert.equal(report.totals.failing, 2);
  assert.deepEqual(report.files.map(({ file, status }: { file: string; status: string }) => [file, status]),
    [[ci, "fail"], [local, "fail"], [other, "flaky"]]);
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
    `${extra}:1: S-extra names 「${nobodyWrote}」 in tests/security-invariants-local-entry.test.ts, which has no matching test title`,
  ]);
});

test("A10 DOC-06 tests-09 rejects comment-only/non-title test fragments and missing code-column symbols", () => {
  const commentFile = "tests/security-invariants-comment-fixture.test.ts";
  const realTitle = "a real refusal test title";
  const commentOnly = "COMMENT_ONLY_FRAGMENT_NOT_A_TITLE";
  const nonTitleString = "NON_TITLE_BODY_LITERAL";
  const source = [
    `// ${commentOnly}`,
    `import test from "node:test";`,
    `test("${realTitle}", () => { const msg = "${nonTitleString}"; void msg; });`,
  ].join("\n") + "\n";

  // Real test title passes; comment-only fragment and body-only literal both fail.
  assert.deepEqual(securityInvariantProblems(altered({
    [commentFile]: source,
    [extra]: `| S-extra | x | code | | \`${commentFile}\`「${realTitle}」 |\n`,
  }, [commentFile, extra])), []);
  for (const bogus of [commentOnly, nonTitleString]) {
    const problems = securityInvariantProblems(altered({
      [commentFile]: source,
      [extra]: `| S-extra | x | code | | \`${commentFile}\`「${bogus}」 |\n`,
    }, [commentFile, extra]));
    assert.ok(
      problems.some((problem: string) => problem.includes(`names 「${bogus}」 in ${commentFile}, which has no matching test title`)),
      `${bogus}: ${JSON.stringify(problems)}`,
    );
  }

  // Code-column symbol verification: real symbol passes, deleted/missing symbol fails.
  const codeFile = "packages/contracts/src/services/materials.ts";
  const missingSym = "deletedNonexistentSymbol";
  const badSymbol = securityInvariantProblems(altered({
    [commentFile]: source,
    [extra]: `| S-extra | x | \`${codeFile}\` \`${missingSym}\` | | \`${commentFile}\`「${realTitle}」 |\n`,
  }, [commentFile, extra]));
  assert.ok(
    badSymbol.some((problem: string) => problem.includes(`names \`${missingSym}\` in \`${codeFile}\`, which does not appear in that file`)),
    JSON.stringify(badSymbol),
  );
  const badParenSymbol = securityInvariantProblems(altered({
    [commentFile]: source,
    [extra]: `| S-extra | x | \`${codeFile}\` (\`MaterialSource\` and \`${missingSym}\`) | | \`${commentFile}\`「${realTitle}」 |\n`,
  }, [commentFile, extra]));
  assert.ok(
    badParenSymbol.some((problem: string) => problem.includes(`names \`${missingSym}\` in \`${codeFile}\`, which does not appear in that file`)),
    JSON.stringify(badParenSymbol),
  );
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

test("F-TEST-01 darwin-only tests distinguish PR-blocking vs nightly macOS jobs by parsing ci.yml if: conditions", () => {
  const darwinHeaderFile = "tests/security-invariants-darwin-only-fixture.test.ts";
  const darwinHeaderTitle = "darwin header only refusal";
  const darwinSkipFile = "tests/security-invariants-darwin-skip-fixture.test.ts";
  const darwinSkipTitle = "darwin inline skip refusal";
  const darwinOnly = (snapshot: ReturnType<typeof altered>, file: string) =>
    securityInvariantProblems(snapshot).some((problem: string) => problem.includes(file) && problem.includes("darwin-only (skipped on Linux)"));
  const ciYml = read(".github/workflows/ci.yml")!;
  assert.match(ciYml, / --with-macos-cases /, "the macOS step runs the files with macOS-only tests");

  // P0-04: security-invariants-macos is gated by `github.event_name != 'pull_request'`, so extractMacosCiTokens must NOT
  // certify it as PR-blocking coverage (only PR-blocking macOS jobs like native-checks qualify), while extractMacosCiCoverage
  // records security-invariants-macos separately as nightlyOnly.
  const prMacosTokens = extractMacosCiTokens(ciYml, packageJson.scripts);
  assert.ok(!prMacosTokens.includes("tests/security-invariants-computer-gesture.test.ts"), "a job gated off pull_request is not PR-blocking macOS coverage");
  assert.ok(prMacosTokens.includes("tests/native-checks.test.mjs"), "PR-blocking macOS jobs (native-checks) still qualify");
  const coverage = extractMacosCiCoverage(ciYml, packageJson.scripts);
  assert.deepEqual(coverage.prBlocking, prMacosTokens);
  assert.ok(coverage.nightlyOnly.includes("tests/security-invariants-computer-gesture.test.ts"), "the nightly macOS job is still tracked separately as nightlyOnly");

  const withoutCases = { ".github/workflows/ci.yml": ciYml.replaceAll(" --with-macos-cases", "") };
  const prOnlyCiYml = ciYml.replace(/github\.event_name != 'pull_request' && /g, "");
  assert.ok(!extractMacosCiTokens(prOnlyCiYml, packageJson.scripts).includes("tests/security-invariants-computer-gesture.test.ts"), "a job still gated off merge_group is not PR-blocking");
  const prBlockingCiYml = prOnlyCiYml.replace(/github\.event_name != 'merge_group' && /g, "");
  assert.ok(extractMacosCiTokens(prBlockingCiYml, packageJson.scripts).includes("tests/security-invariants-computer-gesture.test.ts"), "removing both pull_request and merge_group exclusions promotes the macOS job to PR-blocking");

  const header = {
    [extra]: `| S-extra | x | code | \`${darwinHeaderFile}\`「${darwinHeaderTitle}」 | |\n`,
    [darwinHeaderFile]: `// @requires-platform darwin\nimport test from "node:test";\ntest("${darwinHeaderTitle}", () => {});\n`,
  };
  const headerNightly = {
    ...header,
    [extra]: `| S-extra | x | code | \`${darwinHeaderFile}\`「${darwinHeaderTitle}」 (nightly macOS only) | |\n`,
  };
  const skip = {
    [extra]: `| S-extra | x | code | \`${darwinSkipFile}\`「${darwinSkipTitle}」 | |\n`,
    [darwinSkipFile]: `import test from "node:test";\ntest("${darwinSkipTitle}", { skip: process.platform !== "darwin" }, () => {});\n`,
  };
  const skipNightly = {
    ...skip,
    [extra]: `| S-extra | x | code | \`${darwinSkipFile}\`「${darwinSkipTitle}」 (nightly macOS) | |\n`,
  };

  // Unmarked darwin-only tests in the CI column MUST fail under the nightly-only macOS job (no silent PR fake-green).
  assert.ok(darwinOnly(altered(header, [extra, darwinHeaderFile]), darwinHeaderFile), "unmarked header darwin-only test cannot claim PR-blocking coverage from a non-PR macOS job");
  assert.ok(darwinOnly(altered(skip, [extra, darwinSkipFile]), darwinSkipFile), "unmarked inline darwin-only test cannot claim PR-blocking coverage from a non-PR macOS job");

  // Explicitly marked nightly macOS-only entries pass when covered by the nightly macOS job, and fail if removed from it.
  assert.equal(darwinOnly(altered(headerNightly, [extra, darwinHeaderFile]), darwinHeaderFile), false, "explicitly marked nightly macOS header test is accepted");
  assert.equal(darwinOnly(altered(skipNightly, [extra, darwinSkipFile]), darwinSkipFile), false, "explicitly marked nightly macOS inline-skip test is accepted");
  assert.ok(darwinOnly(altered({ ...withoutCases, ...headerNightly }, [extra, darwinHeaderFile]), darwinHeaderFile), "nightly header test fails when no macOS job runs it");
  assert.ok(darwinOnly(altered({ ...withoutCases, ...skipNightly }, [extra, darwinSkipFile]), darwinSkipFile), "nightly inline-skip test fails when no macOS job runs it");

  // Removing a darwin-only file from test:security:macos without --with-macos-cases fails even if marked nightly macOS-only.
  const withoutMacos = { ...packageJson, scripts: { ...packageJson.scripts, "test:security:macos": packageJson.scripts["test:security:macos"]!.replace(" tests/security-invariants-computer-gesture.test.ts", "") } };
  assert.ok(
    darwinOnly(altered({ ...withoutCases, "package.json": JSON.stringify(withoutMacos) }), "tests/security-invariants-computer-gesture.test.ts"),
    "dropping a darwin-only invariant from test:security:macos fails the gate when --with-macos-cases is absent",
  );
  assert.equal(darwinOnly(altered({ "package.json": JSON.stringify(withoutMacos) }), "tests/security-invariants-computer-gesture.test.ts"), false,
    "with --with-macos-cases, an explicitly marked nightly macOS invariant stays covered");

  // If the macOS job is made PR-blocking in ci.yml, even unmarked darwin-only entries are certified as PR-blocking.
  assert.equal(darwinOnly(altered({ ".github/workflows/ci.yml": prBlockingCiYml, ...header }, [extra, darwinHeaderFile]), darwinHeaderFile), false);
  assert.equal(darwinOnly(altered({ ".github/workflows/ci.yml": prBlockingCiYml, ...skip }, [extra, darwinSkipFile]), darwinSkipFile), false);

  // A plain Linux file no CI list names is refused as before, with --with-macos-cases or without it.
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

    // Non-blocking advisory when AGENTS.md exceeds 16,384 bytes (exits 0 with warning).
    writeFileSync(path.join(repo, "AGENTS.md"), "a".repeat(17_000));
    git("add", "AGENTS.md");
    const warned = gate();
    assert.equal(warned.code, 0, warned.out);
    assert.match(warned.out, /Warning: AGENTS\.md is 17000 bytes \(recommended <= 16384 bytes; non-blocking advisory\)/);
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
