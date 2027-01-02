import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before, describe } from "node:test";
import { fileURLToPath } from "node:url";
import { vendoredProvenanceProblems } from "../scripts/gates/vendored-provenance.mjs";

// specs/archive/repository-anti-corruption, decision 2026-10-08 "Prologue SDK 收敛与私有包" (W1-23): every vendored package archive has
// a `.sha256` and a `.provenance.json` that match it, and vendor/prologue-sdk/patch-history.json records the patches deleted
// from that folder. The rule lives in scripts/gates/vendored-provenance.mjs and is an absolute refusal of
// scripts/check-health-gates.mjs; each rule is mutation-verified on a small scratch repository: one violation added on a branch
// makes `check-health-gates.mjs --root <repo>` fail.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(repoRoot, "scripts/check-health-gates.mjs");
let repo = "";

const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=gates", "-c", "user.email=gates@example.invalid", ...args],
  { cwd: repo, encoding: "utf8", stdio: "pipe" });
const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); };
const drop = (file: string) => rmSync(path.join(repo, file), { force: true });
const read = (file: string) => readFileSync(path.join(repo, file), "utf8");
const commit = (message: string) => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); };
const gate = () => {
  const run = spawnSync(process.execPath, [script, "--root", repo], { encoding: "utf8" });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
};
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const edit = (file: string, change: (json: any) => void) => { const json = JSON.parse(read(file)); change(json); put(file, `${JSON.stringify(json, null, 2)}\n`); };

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const BLOB = "d".repeat(40);
const CURRENT = "vendor/prologue-sdk/prologue-sdk-0.0.0-rc.1-current.tgz";
const OTHER = "vendor/other/other-1.0.0.tgz";
const PATCH = "vendor/prologue-sdk/current.patch";
const HISTORY = "vendor/prologue-sdk/patch-history.json";

/** An archive with the records the gate wants beside it. */
const archive = (file: string, content: string, extra: Record<string, unknown> = {}) => {
  const name = path.basename(file);
  put(file, content);
  put(`${file}.sha256`, `${sha256(content)}  ${name}\n`);
  put(`${file}.provenance.json`, `${JSON.stringify({
    schema: "test-provenance-v1",
    source: { commit: COMMIT_A, dirty: false },
    artifact: { file: name, bytes: Buffer.byteLength(content), sha256: sha256(content), integrity: `sha512-${createHash("sha512").update(content).digest("base64")}` },
    ...extra,
  }, null, 2)}\n`);
};
const history = () => ({
  schema: "prologue-sdk-patch-history-v1",
  retrieval: { commitWithAllPatches: COMMIT_C },
  upstream: { mainHead: COMMIT_C, commitsChecked: [COMMIT_A, COMMIT_B, COMMIT_C] },
  patches: [
    { file: "one.patch", bytes: 10, diffEntries: 1, sha256: sha256("one"), gitBlob: BLOB, base: COMMIT_A, commit: COMMIT_B, sourceKind: "upstream-commit", source: "branch one", summary: "does one", package: { file: "one.tgz", bytes: 5, sha256: sha256("one.tgz"), gitBlob: BLOB } },
    { file: "two.patch", bytes: 20, diffEntries: 2, sha256: sha256("two"), gitBlob: BLOB, base: COMMIT_A, commit: null, sourceKind: "uncommitted-worktree", source: "a work tree", summary: "does two", package: { file: "two.tgz", bytes: 6, sha256: sha256("two.tgz"), gitBlob: BLOB } },
  ],
  packagesWithoutPatch: [{ file: "three.tgz", bytes: 7, sha256: sha256("three.tgz"), gitBlob: BLOB, commit: COMMIT_B, description: "a package" }],
});

// Fixture: the current Prologue package (with an alternative patch it names), the patch history, and one package of another
// vendor folder; all records consistent.
before(() => {
  repo = mkdtempSync(path.join(tmpdir(), "molis-vendor-provenance-"));
  git("init", "-q", "-b", "main");
  put("packages/alpha/src/index.ts", "export const alpha = 1;\n");
  put("specs/demo/spec.md", "# Demo\n\n状态：进行中\n");
  put(PATCH, "the patch\n");
  archive(CURRENT, "current archive", { alsoBuildableFrom: { patch: { file: "current.patch", bytes: Buffer.byteLength("the patch\n"), sha256: sha256("the patch\n") } } });
  archive(OTHER, "other archive");
  put(HISTORY, `${JSON.stringify(history(), null, 2)}\n`);
  commit("base");
});
after(() => { if (repo) rmSync(repo, { recursive: true, force: true }); });

const branch = (name: string, mutate: () => void) => {
  git("checkout", "-q", "-f", "main");
  git("clean", "-fdq");
  git("checkout", "-q", "-B", name);
  mutate();
  commit(name);
};

describe("the gate on a scratch repository", () => {
  test("consistent records pass", () => {
    git("checkout", "-q", "-f", "main");
    const run = gate();
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(vendoredProvenanceProblems(repo), []);
  });

  const cases: Array<{ name: string; mutate: () => void; expect: RegExp[] }> = [
    { name: "an archive that changed while its records did not", mutate: () => put(CURRENT, "a longer archive"), expect: [/current\.tgz\.sha256 says/, /artifact\.bytes is 15, the archive has 16/, /artifact\.sha256 is/, /artifact\.integrity does not match/] },
    { name: "an archive without a .sha256", mutate: () => drop(`${CURRENT}.sha256`), expect: [/no prologue-sdk-0\.0\.0-rc\.1-current\.tgz\.sha256 beside it/] },
    { name: "an archive in another vendor folder without a .sha256", mutate: () => drop(`${OTHER}.sha256`), expect: [/vendor\/other\/other-1\.0\.0\.tgz: no other-1\.0\.0\.tgz\.sha256 beside it/] },
    { name: "an archive without provenance", mutate: () => drop(`${CURRENT}.provenance.json`), expect: [/no prologue-sdk-0\.0\.0-rc\.1-current\.tgz\.provenance\.json beside it/] },
    { name: "a new archive that brings no records at all", mutate: () => put("vendor/new/new-2.0.0.tgz", "new"), expect: [/new-2\.0\.0\.tgz: no new-2\.0\.0\.tgz\.sha256/, /new-2\.0\.0\.tgz: no new-2\.0\.0\.tgz\.provenance\.json/] },
    { name: "a .sha256 that names another file", mutate: () => put(`${OTHER}.sha256`, `${sha256("other archive")}  renamed.tgz\n`), expect: [/other-1\.0\.0\.tgz\.sha256 says/] },
    { name: "provenance with another byte count", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.artifact.bytes += 1; }), expect: [/artifact\.bytes is 16, the archive has 15/] },
    { name: "provenance with another SHA-256", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.artifact.sha256 = sha256("x"); }), expect: [/artifact\.sha256 is/] },
    { name: "provenance with another integrity string", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.artifact.integrity = "sha512-AAAA"; }), expect: [/artifact\.integrity does not match/] },
    { name: "provenance for another file name", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.artifact.file = "older.tgz"; }), expect: [/artifact\.file is "older\.tgz"/] },
    { name: "provenance with a short commit", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.source.commit = "9fc3b173"; }), expect: [/source\.commit must be a full 40-character commit/] },
    { name: "provenance of a dirty source tree", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.source.dirty = true; }), expect: [/source\.dirty must be false/] },
    { name: "provenance that is not JSON", mutate: () => put(`${CURRENT}.provenance.json`, "{"), expect: [/provenance\.json: not readable JSON/] },
    { name: "records left behind by a replaced package", mutate: () => drop(OTHER), expect: [/other-1\.0\.0\.tgz\.sha256: its archive is gone/, /other-1\.0\.0\.tgz\.provenance\.json: its archive is gone/] },
    { name: "an alternative patch that was deleted without the sentence", mutate: () => drop(PATCH), expect: [/alsoBuildableFrom\.patch names "current\.patch", which is not in the folder/] },
    { name: "an alternative patch with other bytes", mutate: () => put(PATCH, "a different patch\n"), expect: [/alsoBuildableFrom\.patch current\.patch has other bytes or SHA-256/] },
    { name: "a patch history of another schema", mutate: () => edit(HISTORY, (json) => { json.schema = "v0"; }), expect: [/schema must be prologue-sdk-patch-history-v1/] },
    { name: "a patch history that is not JSON", mutate: () => put(HISTORY, "["), expect: [/patch-history\.json: not readable JSON/] },
    { name: "a recorded patch without a SHA-256", mutate: () => edit(HISTORY, (json) => { json.patches[0].sha256 = "abc"; }), expect: [/patches\[0\]\.sha256 must be 64 hex characters/] },
    { name: "a recorded patch without its git blob", mutate: () => edit(HISTORY, (json) => { delete json.patches[1].gitBlob; }), expect: [/patches\[1\]\.gitBlob must be 40 hex characters/] },
    { name: "a recorded patch without a base", mutate: () => edit(HISTORY, (json) => { json.patches[0].base = "a7e785b8"; }), expect: [/patches\[0\]\.base must be a full 40-character commit/] },
    { name: "a recorded patch listed twice", mutate: () => edit(HISTORY, (json) => { json.patches[1].file = "one.patch"; }), expect: [/patches\[1\]\.file one\.patch appears twice/] },
    { name: "a recorded patch with an unknown source kind", mutate: () => edit(HISTORY, (json) => { json.patches[0].sourceKind = "somewhere"; }), expect: [/patches\[0\]\.sourceKind must be one of/] },
    { name: "a recorded work-tree patch that names a commit", mutate: () => edit(HISTORY, (json) => { json.patches[1].commit = COMMIT_B; }), expect: [/patches\[1\]\.commit must be set exactly for the sourceKind upstream-commit/] },
    { name: "a recorded upstream-commit patch without its commit", mutate: () => edit(HISTORY, (json) => { json.patches[0].commit = null; }), expect: [/patches\[0\]\.commit must be set exactly for the sourceKind upstream-commit/] },
    { name: "a recorded patch without a source", mutate: () => edit(HISTORY, (json) => { json.patches[0].source = " "; }), expect: [/patches\[0\]\.source must say where the patch came from/] },
    { name: "a commit the upstream check does not list", mutate: () => edit(HISTORY, (json) => { json.patches[0].commit = "e".repeat(40); }), expect: [/patches\[0\]\.commit names e{40}, which upstream\.commitsChecked does not list/] },
    { name: "a package record without bytes", mutate: () => edit(HISTORY, (json) => { json.patches[0].package.bytes = 0; }), expect: [/patches\[0\]\.package\.bytes must be a positive integer/] },
    { name: "a package recorded twice", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch[0].file = "one.tgz"; }), expect: [/packagesWithoutPatch\[0\]\.file one\.tgz appears twice/] },
    { name: "a tgz-less package without a commit", mutate: () => edit(HISTORY, (json) => { delete json.packagesWithoutPatch[0].commit; }), expect: [/packagesWithoutPatch\[0\]\.commit must be a full 40-character commit/] },
    { name: "an empty upstream check", mutate: () => edit(HISTORY, (json) => { json.upstream.commitsChecked = []; }), expect: [/upstream\.commitsChecked must list full 40-character commits/] },
    { name: "a deleted patch that comes back", mutate: () => put("vendor/prologue-sdk/two.patch", "back"), expect: [/two\.patch is recorded as deleted but is back in vendor\/prologue-sdk\//] },

    // The rest pins every remaining check of the gate to a case of its own. The file is checked by changing
    // scripts/gates/vendored-provenance.mjs one place at a time on a scratch copy (each `problems.push` removed, each `&&`, `||`,
    // `===`, `!==` swapped for its opposite): every one of those changes has to turn a case red. Do the same after changing the
    // gate; a case that passes is not evidence that the check it was written for still runs.
    { name: "provenance without an artifact object", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { delete json.artifact; }), expect: [/current\.tgz\.provenance\.json: no "artifact" object/] },
    { name: "provenance without a source object", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { delete json.source; }), expect: [/current\.tgz\.provenance\.json: no "source" object/] },
    { name: "provenance that is a list instead of an object", mutate: () => put(`${CURRENT}.provenance.json`, "[]"), expect: [/no "artifact" object/, /no "source" object/] },
    { name: "an alternative patch recorded as null", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.alsoBuildableFrom.patch = null; }), expect: [/alsoBuildableFrom\.patch names null, which is not in the folder/] },
    { name: "an alternative patch whose file is not a name", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.alsoBuildableFrom.patch.file = 5; }), expect: [/alsoBuildableFrom\.patch names 5, which is not in the folder/] },
    { name: "an alternative patch recorded with another byte count only", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.alsoBuildableFrom.patch.bytes += 1; }), expect: [/alsoBuildableFrom\.patch current\.patch has other bytes or SHA-256/] },
    { name: "an alternative patch recorded with another SHA-256 only", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.alsoBuildableFrom.patch.sha256 = sha256("x"); }), expect: [/alsoBuildableFrom\.patch current\.patch has other bytes or SHA-256/] },
    { name: "an alternative patch recorded as a bare string", mutate: () => edit(`${CURRENT}.provenance.json`, (json) => { json.alsoBuildableFrom.patch = "current.patch"; }), expect: [/alsoBuildableFrom\.patch names "current\.patch", which is not in the folder/] },
    { name: "a patch history that is a list instead of an object", mutate: () => put(HISTORY, "[]"), expect: [/patch-history\.json: must be an object/] },
    { name: "a patch history without the commit that holds the patches", mutate: () => edit(HISTORY, (json) => { delete json.retrieval; }), expect: [/retrieval\.commitWithAllPatches must be a full 40-character commit/] },
    { name: "a patch history with a short retrieval commit", mutate: () => edit(HISTORY, (json) => { json.retrieval.commitWithAllPatches = "e4bdeb12"; }), expect: [/retrieval\.commitWithAllPatches must be a full 40-character commit/] },
    { name: "a patch history without the upstream head", mutate: () => edit(HISTORY, (json) => { delete json.upstream.mainHead; }), expect: [/upstream\.mainHead must be a full 40-character commit/] },
    { name: "a patch history with a short upstream head", mutate: () => edit(HISTORY, (json) => { json.upstream.mainHead = "4f7110fe"; }), expect: [/upstream\.mainHead must be a full 40-character commit/] },
    { name: "an upstream check that lists a short commit", mutate: () => edit(HISTORY, (json) => { json.upstream.commitsChecked.push("9fc3b173"); }), expect: [/upstream\.commitsChecked must list full 40-character commits/] },
    { name: "an upstream check that is not a list", mutate: () => edit(HISTORY, (json) => { json.upstream.commitsChecked = COMMIT_A; }), expect: [/upstream\.commitsChecked must list full 40-character commits/] },
    { name: "a patch history without a patch list", mutate: () => edit(HISTORY, (json) => { json.patches = []; }), expect: [/patches must be a non-empty list/] },
    { name: "a patch history whose patches are not a list", mutate: () => edit(HISTORY, (json) => { json.patches = {}; }), expect: [/patches must be a non-empty list/] },
    { name: "a recorded patch that is not an object", mutate: () => edit(HISTORY, (json) => { json.patches[0] = "one.patch"; }), expect: [/patches\[0\] must be an object/] },
    { name: "a recorded patch whose name is not a .patch name", mutate: () => edit(HISTORY, (json) => { json.patches[0].file = "one.txt"; }), expect: [/patches\[0\]\.file must be a \.patch name/] },
    { name: "a recorded patch whose name climbs out of the folder", mutate: () => edit(HISTORY, (json) => { json.patches[1].file = "../two.patch"; }), expect: [/patches\[1\]\.file must be a \.patch name/] },
    { name: "a recorded patch without bytes", mutate: () => edit(HISTORY, (json) => { json.patches[0].bytes = 0; }), expect: [/patches\[0\]\.bytes must be a positive integer/] },
    { name: "a recorded patch with a fractional byte count", mutate: () => edit(HISTORY, (json) => { json.patches[1].bytes = 20.5; }), expect: [/patches\[1\]\.bytes must be a positive integer/] },
    { name: "a recorded patch without diff entries", mutate: () => edit(HISTORY, (json) => { delete json.patches[1].diffEntries; }), expect: [/patches\[1\]\.diffEntries must be a positive integer/] },
    { name: "a recorded patch with a base the upstream check does not list", mutate: () => edit(HISTORY, (json) => { json.patches[1].base = "e".repeat(40); }), expect: [/patches\[1\]\.base names e{40}, which upstream\.commitsChecked does not list/] },
    { name: "a recorded upstream-commit patch with a short commit", mutate: () => edit(HISTORY, (json) => { json.patches[0].commit = "9fc3b173"; }), expect: [/patches\[0\]\.commit must be a full 40-character commit or null/] },
    { name: "a recorded patch without a summary", mutate: () => edit(HISTORY, (json) => { json.patches[1].summary = ""; }), expect: [/patches\[1\]\.summary must say what the patch did/] },
    { name: "a recorded patch without the package it made", mutate: () => edit(HISTORY, (json) => { json.patches[0].package = null; }), expect: [/patches\[0\]\.package must be an object/] },
    { name: "a package record whose file is not a .tgz", mutate: () => edit(HISTORY, (json) => { json.patches[0].package.file = "one.zip"; }), expect: [/patches\[0\]\.package\.file must be a \.tgz name/] },
    { name: "a package record without a file", mutate: () => edit(HISTORY, (json) => { delete json.patches[1].package.file; }), expect: [/patches\[1\]\.package\.file must be a \.tgz name/] },
    { name: "a package record without a SHA-256", mutate: () => edit(HISTORY, (json) => { json.patches[0].package.sha256 = "abc"; }), expect: [/patches\[0\]\.package\.sha256 must be 64 hex characters/] },
    { name: "a package record without a git blob", mutate: () => edit(HISTORY, (json) => { delete json.patches[1].package.gitBlob; }), expect: [/patches\[1\]\.package\.gitBlob must be 40 hex characters/] },
    { name: "a tgz-less package list that is not a list", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch = {}; }), expect: [/packagesWithoutPatch must be a list/] },
    { name: "a tgz-less package that is not an object", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch[0] = "three.tgz"; }), expect: [/packagesWithoutPatch\[0\] must be an object/] },
    { name: "a tgz-less package without a file", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch[0].file = "three"; }), expect: [/packagesWithoutPatch\[0\]\.file must be a \.tgz name/] },
    { name: "a tgz-less package without a SHA-256", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch[0].sha256 = "abc"; }), expect: [/packagesWithoutPatch\[0\]\.sha256 must be 64 hex characters/] },
    { name: "a tgz-less package without a git blob", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch[0].gitBlob = "d".repeat(39); }), expect: [/packagesWithoutPatch\[0\]\.gitBlob must be 40 hex characters/] },
    { name: "a tgz-less package with a commit the upstream check does not list", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch[0].commit = "e".repeat(40); }), expect: [/packagesWithoutPatch\[0\]\.commit names e{40}, which upstream\.commitsChecked does not list/] },
    { name: "a tgz-less package without a description", mutate: () => edit(HISTORY, (json) => { json.packagesWithoutPatch[0].description = " "; }), expect: [/packagesWithoutPatch\[0\]\.description must say where the package came from/] },
  ];
  for (const { name, mutate, expect } of cases) {
    test(`fails on ${name}`, () => {
      branch("mutation", mutate);
      const attempt = gate();
      assert.equal(attempt.code, 1, attempt.out);
      for (const pattern of expect) assert.match(attempt.out, pattern);
    });
  }

  test("a repository without any vendored archive or patch history has nothing to complain about", () => {
    branch("empty", () => { rmSync(path.join(repo, "vendor"), { recursive: true, force: true }); });
    assert.deepEqual(vendoredProvenanceProblems(repo), []);
  });
});

describe("the records of this repository", () => {
  const file = (relative: string) => readFileSync(path.join(repoRoot, relative), "utf8");
  const json = (relative: string) => JSON.parse(file(relative));
  const folder = "vendor/prologue-sdk";
  const current = "prologue-sdk-0.1.0-rc.4.tgz";

  test("every vendored archive matches its .sha256 and provenance", () => {
    assert.deepEqual(vendoredProvenanceProblems(repoRoot), []);
  });

  test("the current Prologue package is official main 05cc1245a8 (Prologue PRs #320 to #322)", () => {
    const provenance = json(`${folder}/${current}.provenance.json`);
    assert.equal(provenance.artifact.file, current);
    assert.equal(json("horizontal/agent-host/package.json").dependencies["@prologue/sdk"], `file:../../${folder}/${current}`);
    assert.equal(provenance.source.commit, "05cc1245a86b4041f1c82b4bafd8169972e4d22c");
    assert.match(provenance.source.note, /Official main commit 05cc1245a8/);
    assert.equal(provenance.artifact.bytes, 2_174_898);
    assert.equal(provenance.artifact.sha256, "35f86aa45c9a59fd2f8d9ac1ffdfde8d5b0d7208bc137bd7b142a7c655b47880");
    const replacedMain319 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "7b3ddaa1532352c73c85c5552f841f605bd74b40");
    assert.ok(replacedMain319, "the #319 package remains recoverable under its commit");
    assert.equal(replacedMain319.bytes, 2_144_180);
    assert.equal(replacedMain319.sha256, "60e478db77508c66471f68082808d618da6f747414bac27b0771c959463014e6");
    assert.equal(replacedMain319.gitBlob, "0da9414e45ac17a15560f2113d3c8a12ef861f53");
    const replacedMain318 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "1cb254fd160de14476227ea76434493de1e4e887");
    assert.ok(replacedMain318, "the #318 package remains recoverable under its commit");
    assert.equal(replacedMain318.bytes, 2_144_005);
    assert.equal(replacedMain318.sha256, "f8ab13fab0481dad07dc0b66a7e90eaeb8cc2f28d5a3da7600209a305bc9f801");
    assert.equal(replacedMain318.gitBlob, "1b72f79a5067bebb53c9b90350022c8db64d6430");
    const replacedMain313 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "aa92d8fc3c0708bbbd38717e35d673857e654fe4");
    assert.ok(replacedMain313, "the #313 package remains recoverable under its commit");
    assert.equal(replacedMain313.bytes, 2_141_487);
    assert.equal(replacedMain313.sha256, "a019ec58d8dfe33eb3d0db7a2bd093bfcedb4c24ed408bf4f046bdd977a1f361");
    assert.equal(replacedMain313.gitBlob, "13bd84fb4880a74601af174b14b9affe8b8056bf");
    const replacedMain306 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "bbefe8b6b43f0d5a270b4d1274f75aa3c260a062");
    assert.ok(replacedMain306, "the #306 package remains recoverable under its commit");
    assert.equal(replacedMain306.bytes, 2_105_851);
    assert.equal(replacedMain306.sha256, "4f9fb8b63c82906bc416c4edd360c97e091590adb833fd44fb234f19b4819028");
    assert.equal(replacedMain306.gitBlob, "e9a31e3a9634b0ec1669e59fb109fddc9ade57cd");
    const replacedMain302 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "741bac5c7cc709749cd72883d1198c0918699757");
    assert.ok(replacedMain302, "the #302 package remains recoverable under its commit");
    assert.equal(replacedMain302.bytes, 2_104_551);
    assert.equal(replacedMain302.sha256, "ceaf70971c5e2cf8c28a034b4d680a1f1c03e84bd44880fd55c62815b6933834");
    assert.equal(replacedMain302.gitBlob, "d450dbbe6841bcf81b521931fda4485f6eb3f30c");
    const replacedMain297 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "7d4b471c1288479b3d3eb5c5246bae51e1d9762b");
    assert.ok(replacedMain297, "the #297 package remains recoverable under its commit");
    assert.equal(replacedMain297.bytes, 2_102_149);
    assert.equal(replacedMain297.sha256, "a915e55f810a5a012743dbb6473f70eb8cbcf96aa2568dc9c0144419950a0f1f");
    assert.equal(replacedMain297.gitBlob, "d828b34ef4f12884708ba9b33891986e0810e35f");
    const replacedMain294 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "a89454233c371a1b5cb8aa7a1e83cabc883c6cdc");
    assert.ok(replacedMain294, "the #294 package remains recoverable under its commit");
    assert.equal(replacedMain294.bytes, 2_100_908);
    assert.equal(replacedMain294.sha256, "07787d0230716933149b73ffadc8a59266735acb98ea86530296dfe7dbc47b7a");
    assert.equal(replacedMain294.gitBlob, "67b4a71fdd80b5b555e97a48d5bb87a65d3ffaa6");
    const replacedMain287 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "654115d8280d1aefe64ec27f1a79730feb25c058");
    assert.ok(replacedMain287, "the #287 package remains recoverable under its commit");
    assert.equal(replacedMain287.bytes, 2_082_228);
    assert.equal(replacedMain287.sha256, "da607ce5770d6b2d1ac3f19af9ba3d1a26dbb9b91302f7d7281ea43e6dbe30ef");
    assert.equal(replacedMain287.gitBlob, "14e6f3f9151a30cead5245caa0038cd827f2e4d6");
    const replacedMain280 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "b727b752fa628d3eee1298ac755526014ddd6883");
    assert.ok(replacedMain280, "the #280 package remains recoverable under its commit");
    assert.equal(replacedMain280.bytes, 2_076_889);
    assert.equal(replacedMain280.sha256, "2446a8d55a08ffd67cf1fcfe863e24ba27ae0c4416aee16bc9145d3583e7994e");
    assert.equal(replacedMain280.gitBlob, "0046e69106a59fde5d17c2ceb811fd7f0a53bdaf");
    const replacedMain278 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "e104d7c2e6efbc11f556fba1ed6b994f08f5dc2f");
    assert.ok(replacedMain278, "the #278 package remains recoverable under its commit");
    assert.equal(replacedMain278.bytes, 2_042_659);
    assert.equal(replacedMain278.sha256, "6c432e565b50a7c4cab4cd8df44b17c54faa94d79f055732f1abe28755623596");
    assert.equal(replacedMain278.gitBlob, "0716fd6bec43bd24e09609ab29ff79535875823a");
    const replacedMain276 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "893c5f120f303ac4ef37ae24688e8e31c9e9fab6");
    assert.ok(replacedMain276, "the #276 package remains recoverable under its commit");
    assert.equal(replacedMain276.bytes, 2_021_288);
    assert.equal(replacedMain276.sha256, "83a441d50552718f41bc4acfb4f95d228ca60a75b136838e08301913ea00eeca");
    assert.equal(replacedMain276.gitBlob, "d9ff415c4e9758519f01313a8c2694b39d197df4");
    const replacedMain274 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "31344d61c8c0232d1dbd13a5f13200b059c4f86c");
    assert.ok(replacedMain274, "the #274 package remains recoverable under its commit");
    assert.equal(replacedMain274.bytes, 2_012_120);
    assert.equal(replacedMain274.sha256, "67fffa9e502e27628a4c53cbf7cafbb9ac887c7be329f5d26c296102f6a9505f");
    assert.equal(replacedMain274.gitBlob, "3a29e76bf72e31e667dae240a8b9f6e5b518f763");
    const replacedMain272 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "2578a0a4bd83d54295f8bafaa6c174ddc1939a76");
    assert.ok(replacedMain272, "the #272 package remains recoverable under its commit");
    assert.equal(replacedMain272.bytes, 2_011_091);
    assert.equal(replacedMain272.sha256, "49cc78a05452c54aea59fda5eafac6d190398cf683cfbd651d9104312bcb2e2c");
    assert.equal(replacedMain272.gitBlob, "28027946f7fa1010a5c27c92606b026a342fbd71");
    const replacedMain269 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "f4d29264231674f9016d507fa5e504f0fa4253a4");
    assert.ok(replacedMain269, "the #269 package remains recoverable under its commit");
    assert.equal(replacedMain269.bytes, 2_005_624);
    assert.equal(replacedMain269.sha256, "b65468a57b5779c5b3b4c0a4828c79c8d3e6acb943c683cd848c9157dfee6804");
    assert.equal(replacedMain269.gitBlob, "fc732f2e9655f745eccdf189908fb62366754c96");
    const replacedMain268 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "f7d36512441283cc32fcb84278d260c9ae8f9974");
    assert.ok(replacedMain268, "the #268 package remains recoverable under its commit");
    assert.equal(replacedMain268.bytes, 2_005_120);
    assert.equal(replacedMain268.sha256, "93732b3b78be7206622193faed21f1e62de3223d247d319bc513b96cd6fc51fd");
    assert.equal(replacedMain268.gitBlob, "8af343e1568565239538d62e8fe2657f997b2e3b");
    const replacedMain264 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "400809db58c8e7ebf5a210e8262ad117d3575415");
    assert.ok(replacedMain264, "the #264 package remains recoverable under its commit");
    assert.equal(replacedMain264.bytes, 2_008_107);
    assert.equal(replacedMain264.sha256, "9fce79bf77cd80814ccee47194f5d8163a4f257cc8793b562cca5fbcd274c7ca");
    assert.equal(replacedMain264.gitBlob, "d2502cc4e7dec0a15e5a2d08008d580c773f44f0");
    const replacedMain263 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "f6428c388a75fd18b8fc7e24b1537bf79bacf850");
    assert.ok(replacedMain263, "the #263 package remains recoverable under its commit");
    assert.equal(replacedMain263.bytes, 1_995_924);
    assert.equal(replacedMain263.sha256, "e9545a5d5097a96f92d57368952687729302fa34188193448930d1b70690a6e9");
    assert.equal(replacedMain263.gitBlob, "0d4447f67238e21226590ccf647f8b7b3934cd58");
    const replacedMain262 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "531ca84b7f181a6f12edd0eb692d845e1dfa92dd");
    assert.ok(replacedMain262, "the #262 package remains recoverable under its commit");
    assert.equal(replacedMain262.bytes, 1_995_028);
    assert.equal(replacedMain262.sha256, "ba02d8045e731f46cbc877b59b6653fd8de8b7ca089173c04b259883d6dfc0dd");
    assert.equal(replacedMain262.gitBlob, "237d00f5493072d87696c3e2dd51c7f15f0228d9");
    const replacedMain260 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "5e258a0b0dc3bd9f03cfb0989bf3982b10e29457");
    assert.ok(replacedMain260, "the #260 package remains recoverable under its commit");
    assert.equal(replacedMain260.bytes, 1_990_213);
    assert.equal(replacedMain260.sha256, "62c691b1cbcea4ebe7481e3a6c0ae7ff3b960b8dea1565ccf4d3e67102b183e7");
    assert.equal(replacedMain260.gitBlob, "508b9834effe44ae9ba0d4a11d6b1725529f97de");
    const replacedMain259 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "de052c46ae8bff0d553120b00446616057857516");
    assert.ok(replacedMain259, "the #259 package remains recoverable under its commit");
    assert.equal(replacedMain259.bytes, 1_989_975);
    assert.equal(replacedMain259.sha256, "a43d0d7f31d9a4044a93f34cedcc43b66cfae04c7bdd59172d9343a96a63e5e0");
    assert.equal(replacedMain259.gitBlob, "421c1bc60ca43b90dbffe6a9b73f32554aa906e0");
    const replacedMain257 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "ba95126191cd903f1fa446171de7eeabf43a436c");
    assert.ok(replacedMain257, "the #257 package remains recoverable under its commit");
    assert.equal(replacedMain257.bytes, 1_984_794);
    assert.equal(replacedMain257.sha256, "66363c108695be80a27554a12685d2b3453ec847414492fc150a6ed1a0400ad3");
    assert.equal(replacedMain257.gitBlob, "a328390fab83c0a0b53fde45074a8cf73bdc9cbd");
    const replacedMain255 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "409884d5848a390fd00802213e3889e887726902");
    assert.ok(replacedMain255, "the #255 package remains recoverable under its commit");
    assert.equal(replacedMain255.bytes, 1_986_108);
    assert.equal(replacedMain255.sha256, "87cc07386e2218fd854a37899a7abecc6df83a78d86756201d2eb1f0e2086894");
    assert.equal(replacedMain255.gitBlob, "9745f6d349c035b1620c2c3c51fbf4c9648d2636");
    assert.equal(provenance.source.candidateUpstream, undefined);
    assert.deepEqual(provenance.source.patches, []);
    assert.equal(provenance.source.dirty, false);
    // The audit must list the commit the current artifact was packed from (not just its length).
    assert.ok(json(`${folder}/patch-history.json`).upstream.commitsChecked.includes(provenance.source.commit),
      "the upstream audit lists the current package's source commit");
    const replacedMain248 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "0838792be19686ce2a2eeb7b737ba05fd385cda9");
    assert.ok(replacedMain248, "the #248 package remains recoverable under its commit");
    assert.equal(replacedMain248.bytes, 1_833_662);
    assert.equal(replacedMain248.sha256, "1a46767ba572206cf5452863206bc7f1696dc5f686ce5408b6601a87bfd4d58a");
    assert.equal(replacedMain248.gitBlob, "275908d9f6edea85db23023cfa4f55ec738e90f7");
    const replacedMain246 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "8c2d29367760b31708682413b6dcdaffba5e6541");
    assert.ok(replacedMain246, "the previous official main package remains recoverable under its commit");
    assert.equal(replacedMain246.bytes, 1_832_836);
    assert.equal(replacedMain246.sha256, "b3de8282a4677680e4ad2e4f52d2fa12b46eacb9302b8697030a951dc19125cb");
    assert.equal(replacedMain246.gitBlob, "7a71971180f9d4b900347ef003b36944afa5673c");
    const replacedMain247 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "4d5cd8c7685612664c1275f0f0c28b40b00e8403");
    assert.ok(replacedMain247, "the #247 package remains recoverable under its commit");
    assert.equal(replacedMain247.bytes, 1_833_051);
    assert.equal(replacedMain247.sha256, "18ab04ea85bcab2a91dcc170426bcdd312ba4223bac083942a8e85037cc0b2e5");
    assert.equal(replacedMain247.gitBlob, "beb9d36aa31277389db4c395fa6caf26149075f9");
    const replacedMain244 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "8f9ce6495785f32ce271c0bea2abaf8881489911");
    assert.ok(replacedMain244, "the previous official main package remains recoverable under its commit");
    assert.equal(replacedMain244.bytes, 1_829_226);
    assert.equal(replacedMain244.sha256, "98bd042ecd1a6371d4bb022b64c02d6d5ffa460a33d0950f7548b3571bb320f9");
    assert.equal(replacedMain244.gitBlob, "94a61b01d3562900246d351d695c4c225396a519");
    const replacedMain240 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { commit: string }) => one.commit === "cd6db35d22e23e2c3635c0e83c260aa2128d5e9d");
    assert.ok(replacedMain240, "the previous official main package remains recoverable under its commit");
    assert.equal(replacedMain240.bytes, 1_803_522);
    assert.equal(replacedMain240.sha256, "5d8aad9c32078f2fbfe62327cdfc827f684d2d7898fce73cf1d18ee8072f1464");
    assert.equal(replacedMain240.gitBlob, "2b1c953f1d8d643b1eb74316f62052b3d425fd18");
    // Batch 113's third swap replaced the 16d157178c build, which had the same file name; it is recorded under its commit.
    const replacedMain238 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.1.0-rc.4-main-16d157178c.tgz");
    assert.ok(replacedMain238, "the replaced 0.1.0-rc.4 official main 16d157178c build is recorded after replacement");
    assert.equal(replacedMain238.bytes, 1_802_391);
    assert.equal(replacedMain238.sha256, "a75362cc3155900c2a5507acffd6ae4863eb6058c67ff04ef7f83484ba1e5a1a");
    assert.equal(replacedMain238.gitBlob, "e85e3752751b6a43007afb70bbda58a237e71c80");
    assert.equal(replacedMain238.commit, "16d157178c312e2604506bbea6e2b3b1a5689de6");
    // Batch 113's second swap replaced the 73e69c1e build, which had the same file name; it is recorded under its commit.
    const replacedMain237 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.1.0-rc.4-main-73e69c1e.tgz");
    assert.ok(replacedMain237, "the replaced 0.1.0-rc.4 official main 73e69c1e build is recorded after replacement");
    assert.equal(replacedMain237.bytes, 1_795_562);
    assert.equal(replacedMain237.sha256, "0e5ec2135fbe61bba38af2fa2c87cd0a2fd292b6aef461adc131969c39347058");
    assert.equal(replacedMain237.gitBlob, "06a5d10c5fa82d96b1fd25560c89be766e136c5a");
    assert.equal(replacedMain237.commit, "73e69c1e91a35aa1970d8dc0503355910887c884");
    // Batch 113 replaced the 8c80bab3 build, which had the same file name; it is recorded under its commit.
    const replacedRc4 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.1.0-rc.4-main-8c80bab3.tgz");
    assert.ok(replacedRc4, "the replaced 0.1.0-rc.4 official main 8c80bab3 build is recorded after replacement");
    assert.equal(replacedRc4.bytes, 1_514_408);
    assert.equal(replacedRc4.sha256, "6cfa39ce90e2c38f15fce3b90988bbe203778a618986f6162ecf3f97a03d5039");
    assert.equal(replacedRc4.gitBlob, "9489566df45cd77611ff6ae344b3773a67e4cff3");
    assert.equal(replacedRc4.commit, "8c80bab37a8c63c3a4bd461c7e67b413322b3179");
    const replacedRc3 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.1.0-rc.3-main-65c1722b.tgz");
    assert.ok(replacedRc3, "the replaced 0.1.0-rc.3 official main build is recorded after replacement");
    assert.equal(replacedRc3.bytes, 1_497_231);
    assert.equal(replacedRc3.sha256, "211d8b032acafa52b8a05f8a227d5283680c3117842d1afcce5b4e42fab5d651");
    assert.equal(replacedRc3.gitBlob, "9ea386a5954c21a0a1763d26838412dd077ce263");
    assert.equal(replacedRc3.commit, "65c1722b14f9c0b18599d2614ddf48e654ae3af0");
    const replacedRc2 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.1.0-rc.2-main-ae163997.tgz");
    assert.ok(replacedRc2, "the replaced 0.1.0-rc.2 official main build is recorded after replacement");
    assert.equal(replacedRc2.bytes, 1_496_047);
    assert.equal(replacedRc2.sha256, "4dda9ec9700cdb90a59fb43e62d642f46db17637319d479a3abfb6328ee13b3e");
    assert.equal(replacedRc2.gitBlob, "baf7cc96c4d93fb804f63344b3b821ea0d2a02f5");
    assert.equal(replacedRc2.commit, "ae1639977e73f51114e2dd673ddaf1086142629c");
    const replacedRc1 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.1.0-rc.1-main-cfb842e4.tgz");
    assert.ok(replacedRc1, "the replaced 0.1.0-rc.1 official main build is recorded after replacement");
    assert.equal(replacedRc1.bytes, 1_494_922);
    assert.equal(replacedRc1.sha256, "ddf44202aca998473acf0d1757f6cd5e6831cc33cf99acab13b426849bbe2580");
    assert.equal(replacedRc1.gitBlob, "703d2dfe1adc528a5d755ddfcee2553110b8e2c8");
    assert.equal(replacedRc1.commit, "cfb842e411ff446d06ca00d0c3875c6b4bbace85");
    // The official main 3825662d package it replaced is recorded under its commit, and so is the 4a4d1d3c branch build before it.
    const replacedBatch32 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-main-02a11ac5.tgz");
    assert.ok(replacedBatch32, "the batch-32 official main build is recorded after replacement");
    assert.equal(replacedBatch32.gitBlob, "d3c44b5042efac0b74ffeeaee700405d80d26e00");
    assert.equal(replacedBatch32.commit, "02a11ac5a566eab4afe15e5562240fdd11f5c9a4");
    const replacedOfficial = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-main-3825662d.tgz");
    assert.ok(replacedOfficial, "the batch-31 official main build is recorded after replacement");
    assert.equal(replacedOfficial.gitBlob, "8cbec7f6a80fa7d2c756990924becca78a660467");
    assert.equal(replacedOfficial.commit, "3825662d16e04f8f1163bb840f2ce1eefc3d6d43");
    const p1 = json(`${folder}/patch-history.json`).packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-b31-4a4d1d3c.tgz");
    assert.ok(p1, "the batch-31 Memory P1 branch build is recorded after replacement");
    assert.equal(p1.sha256, "1264b32b65e66adce32ae83c935abc85c46bcae4b77520470d2e265bab87c8bb");
    assert.equal(p1.gitBlob, "7d21c4f8f8df74d9f61401e58b141dfe9bd2a535");
    assert.equal(p1.commit, "4a4d1d3c8cc5840f4abe522e748abaee588db7de");
    // The custom window package it replaced is recorded, not silently gone.
    const replaced = json(`${folder}/patch-history.json`).packagesWithoutPatch;
    const window = replaced.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-window31.tgz");
    assert.ok(window, "the Slice-31 window package is recorded after replacement");
    assert.equal(window.gitBlob, "a1a3eda65c30cfe1723254ac0e69ee5cc4ae45fb");
    // Batch 28 replaced the 5cbf2601 official build, which had the same file name; it is recorded under its commit.
    const official = replaced.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-main-5cbf2601.tgz");
    assert.ok(official, "the batch-31 official build is recorded after replacement");
    assert.equal(official.sha256, "2715d3c90530282fb7f8cc5cf0638a07a7b3b3ff90aeae0e6bde59b41d2d4cd5");
    assert.equal(official.gitBlob, "53551b18f610e40dba509295880e7a8435137d60");
    assert.equal(official.commit, "5cbf26015895138c63f6a22e18bf6086a79223b3");
    const batch28 = replaced.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-main-c764d970.tgz");
    assert.ok(batch28, "the batch-28 official build is recorded after replacement");
    assert.equal(batch28.sha256, "1cafead30e065c7e12d41dc7b684210b3021f3900e4cc8ce89351fff16ea8207");
    assert.equal(batch28.gitBlob, "66562127d5ca05593e3ee8c2fa440089bf2417d8");
    assert.equal(batch28.commit, "c764d970b9ab934e9621bc5d38ae2471a440749a");
    const b31Branch = replaced.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-b31-4a4d1d3c.tgz");
    assert.ok(b31Branch, "the #2081 branch build is recorded after replacement by official main 3825662d");
    assert.equal(b31Branch.sha256, "1264b32b65e66adce32ae83c935abc85c46bcae4b77520470d2e265bab87c8bb");
    assert.equal(b31Branch.gitBlob, "7d21c4f8f8df74d9f61401e58b141dfe9bd2a535");
    assert.equal(b31Branch.commit, "4a4d1d3c8cc5840f4abe522e748abaee588db7de");
  });

  test("RAC-109-S-09: the replaced LKG and the package before it are recorded in patch-history, not left in the folder", () => {
    const record = json(`${folder}/patch-history.json`);
    const lkg = record.packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-final103-bridge.tgz");
    assert.ok(lkg, "the reviewed finalized103 transition is recorded after replacement");
    assert.equal(lkg.sha256, "884295c966ad85ee8be46c5bc6f162c3fa892217aa43a404e600adea7253a834");
    assert.equal(lkg.gitBlob, "2015c18df41b95d2d7035ea2ca886bb765b57e3f");
    assert.equal(existsSync(path.join(repoRoot, folder, lkg.file)), false);
    assert.notEqual(json("horizontal/agent-host/package.json").dependencies["@prologue/sdk"], `file:../../${folder}/${lkg.file}`);
    const previous = record.packagesWithoutPatch.find((one: { file: string }) => one.file === "prologue-sdk-0.0.0-rc.1-memory-p0-107.tgz");
    assert.ok(previous, "the package replaced by the window is recorded too");
    assert.equal(previous.sha256, "6893801bb36df43630c0ea1cfe44eb08c2fcd0b57ae0b0abbffab42623ad5a78");
    assert.equal(previous.gitBlob, "0c7e8e75d8729017e415faba443e5f72118ddc99");
    assert.equal(existsSync(path.join(repoRoot, folder, previous.file)), false);
    // The upstream audit keeps every commit it checked; batch 31 added 7e2de40b, 018947ae, 4493a5eb, 4a4d1d3c, 188d9f6c and 3825662d,
    // batch 32 e0625b62, 0a0dfdfa and 02a11ac5, and moved mainHead to 02a11ac5.
    const upstream = record.upstream;
    assert.equal(upstream.mainHead, "05cc1245a86b4041f1c82b4bafd8169972e4d22c");
    assert.equal(upstream.commitsChecked.length, 257);
    assert.deepEqual(upstream.commitsChecked.slice(-80), [
      "8c2d29367760b31708682413b6dcdaffba5e6541",
      "4d5cd8c7685612664c1275f0f0c28b40b00e8403",
      "0838792be19686ce2a2eeb7b737ba05fd385cda9",
      "15f901deb75b3f8f29e312a1bf3b6be9bb361448",
      "8197b0ff68a65bc59e703dcee7ad50b27eb22d76",
      "0fa3f798baead75e9459b18de24248c63d6c6f30",
      "1753f6d9f6882f11a589b78610a268504d3f406c",
      "f742c6ad02ad55cf6170416c9478e58e6d3edfe4",
      "807d2637a6a9fb28a8df752772e7d2d9e3ab6a71",
      "898b6199f5e72f1633f3044a9fcf97c09286fb2c",
      "409884d5848a390fd00802213e3889e887726902",
      "7772113e8f82d8287df69d9933cc4a8a6f008378",
      "ba95126191cd903f1fa446171de7eeabf43a436c",
      "2506a45b742ee842076ab763feaedf81e96b62df",
      "de052c46ae8bff0d553120b00446616057857516",
      "5e258a0b0dc3bd9f03cfb0989bf3982b10e29457",
      "531ca84b7f181a6f12edd0eb692d845e1dfa92dd",
      "f6428c388a75fd18b8fc7e24b1537bf79bacf850",
      "400809db58c8e7ebf5a210e8262ad117d3575415",
      "50ebde19c9e9d8555954e920cfa4f99e6f10c0c0",
      "65abeb66482a52bd9c485332b0ec9bb9cda00efa",
      "af7f3168a4a03ecab0ab585b2d159566da6bc1fe",
      "f7d36512441283cc32fcb84278d260c9ae8f9974",
      "f4d29264231674f9016d507fa5e504f0fa4253a4",
      "abd9d7c30d826e0a84d55e5a0850edd12ed29047",
      "b7d53fbfdc09716abb213a105295490bc2cc2b3c",
      "2578a0a4bd83d54295f8bafaa6c174ddc1939a76",
      "14ab7cc818b153ad07eae83d4375471da61e5690",
      "31344d61c8c0232d1dbd13a5f13200b059c4f86c",
      "ac6da11727ca1205f74f6c9235bbf9e737daec20",
      "893c5f120f303ac4ef37ae24688e8e31c9e9fab6",
      "809dd744a08ebeef6c875c5ae3a2386acb1cd627",
      "e104d7c2e6efbc11f556fba1ed6b994f08f5dc2f",
      "5be7ea81dbedeb43006206fc08bac4a4e28cc934",
      "b727b752fa628d3eee1298ac755526014ddd6883",
      "a86a6856c9b4265c4482fc0757b262eefc43bec6",
      "5dbb4552b90055078fc725eb3f98225de3b4facd",
      "111f4dac67f36af619160058fe56ca326cde8ac4",
      "32305a3e1d10446b66d4c0fc6e00a2ba1bd90f55",
      "3c4f55d5a2ef137239e131031867969b54cf1372",
      "eb807fac107035c1c20ee80ca8b70bff5c7f2211",
      "654115d8280d1aefe64ec27f1a79730feb25c058",
      "c3065671a9efd18d58f722d05097fd082ad9bd11",
      "9334d28de66562bd9b67938e5c9c8ab0e65315ff",
      "9b7fdf8403d2c1a3179eba74da61cbec7e07de10",
      "f74249d288e8dab1132079bbd93720efdf7789dd",
      "0934d9ba0860292a5add1b19821f8d5203d863d0",
      "9de057dc9e41757cfe4b9885a9f48dba03483bb5",
      "a89454233c371a1b5cb8aa7a1e83cabc883c6cdc",
      "619d1c239812815a4c4ec23335eda5c5d83669ea",
      "7d4b471c1288479b3d3eb5c5246bae51e1d9762b",
      "c32b314600af3dfdd3e1090a8ee90ef3dec6dd57",
      "741bac5c7cc709749cd72883d1198c0918699757",
      "020bdcb7d7a461def31747abf9f20ff1d2062da3",
      "bbefe8b6b43f0d5a270b4d1274f75aa3c260a062",
      "eb3845ed5270c7404aa606a5e9f5748882078e1e",
      "ee82f2fb9789672629ddb49ca106c3c6b3c5b5e2",
      "cfd3e8073cd076032d64baaa9e8e0a01e043eae0",
      "76755eb0f4ded4d99d70060b4e63bda75a7a4565",
      "d92859d9626d0d48c2f9e05596d58f9329450a5f",
      "5b3ceae232c118f15b1c7db8dc99b3b4e6458870",
      "f67e179431eda6d5877396b50740703a3a8a94a1",
      "d434f13072abd77d4715924e81b5e628d5b0f14c",
      "5acf3ebf7cafe13a480244a27b517b48343ce98d",
      "12b1f3e99b2c556403be0a88564ec401caa563bc",
      "77d5d41a08f37ad54f918b0a70cf295b0f5c4cc2",
      "aa92d8fc3c0708bbbd38717e35d673857e654fe4",
      "0a7b8ff30da378b8c52ade18c4d05fd994fc2f88",
      "9bbf6fc7a14d8050f35c7f7dcd3530caa7837b15",
      "55b72b1a94a068376b884431908526a40f9f479f",
      "91a8a51e5611371ca15879f3e478a936ecedf951",
      "1cb254fd160de14476227ea76434493de1e4e887",
      "7b3ddaa1532352c73c85c5552f841f605bd74b40",
      "7e7b115ef62a22aaed9f0f680f0ab93b8ecd1023",
      "b5c7ca201cc27da8db8fc8685e2a5c3974a21c1c",
      "1781fb397d59fe840fa94d748e3fb1105c3a27d3",
      "8fa26564a231d27dc56c1c92706261fd297f8ee0",
      "436bc2a565949e38c7adf179fd7c52db81978bd8",
      "67cb3a927701cb3f0e0494ff40d3e9aaf097724d",
      "05cc1245a86b4041f1c82b4bafd8169972e4d22c",
    ]);
    assert.ok(upstream.commitsChecked.includes("cd6db35d22e23e2c3635c0e83c260aa2128d5e9d"));
    assert.ok(upstream.commitsChecked.includes("2b6a3b69b69ca3815b66b2d9870d0eb792577b69"));
    assert.ok(upstream.commitsChecked.includes("16d157178c312e2604506bbea6e2b3b1a5689de6"));
    assert.ok(upstream.commitsChecked.includes("73e69c1e91a35aa1970d8dc0503355910887c884"));
    assert.ok(upstream.commitsChecked.includes("ece9bfce4892aa9627fabce6c7a164cf74e5ed12"));
    assert.ok(upstream.commitsChecked.includes("7b2aa81febe99e527be40b94a086f10bdc293186"));
    assert.ok(upstream.commitsChecked.includes("bc1ab8622b58e10e71d4f4eaa244d43d569e3602"));
    assert.ok(upstream.commitsChecked.includes("8c80bab37a8c63c3a4bd461c7e67b413322b3179"));
    assert.ok(upstream.commitsChecked.includes("69f05e128cd0793f3a86910adba2d8770eb3d389"));
    assert.ok(upstream.commitsChecked.includes("9859b93fa4254137ee8be9ae66bfdbe7b733c343"));
    assert.ok(upstream.commitsChecked.includes("188381900bd99f119be0b9ec4e189524abb0fafc"));
    assert.ok(upstream.commitsChecked.includes("96d2ee91106c7146b33835a8e5f814f780349fb5"));
    assert.ok(upstream.commitsChecked.includes("65c1722b14f9c0b18599d2614ddf48e654ae3af0"));
    assert.ok(upstream.commitsChecked.includes("ae1639977e73f51114e2dd673ddaf1086142629c"));
    assert.ok(upstream.commitsChecked.includes("ba7e49426a641ea532cc0d7f91ca38719ccf621d"));
    assert.ok(upstream.commitsChecked.includes("cfb842e411ff446d06ca00d0c3875c6b4bbace85"));
    assert.ok(upstream.commitsChecked.includes("02a11ac5a566eab4afe15e5562240fdd11f5c9a4"));
    assert.ok(upstream.commitsChecked.includes("0a0dfdfa507f463efdce14611dcbfbf1506ac5d2"));
    assert.ok(upstream.commitsChecked.includes("e0625b62e349f49b31d70adcd631e885683c9724"));
    assert.ok(upstream.commitsChecked.includes("3825662d16e04f8f1163bb840f2ce1eefc3d6d43"));
    assert.ok(upstream.commitsChecked.includes("188d9f6ce33b26905494fc57508d10b8015af857"));
    assert.ok(upstream.commitsChecked.includes("4a4d1d3c8cc5840f4abe522e748abaee588db7de"));
    assert.ok(upstream.commitsChecked.includes("4493a5eb418af29a253d38499682dc2be99697b1"));
    assert.ok(upstream.commitsChecked.includes("018947ae588ae8995af4809733f2c15f88a672af"));
    assert.ok(upstream.commitsChecked.includes("7e2de40bcaa5066877837b90dc2866e866668589"));
    assert.ok(upstream.commitsChecked.includes("14e13911a69a02acce1e7e74fc2d079cc55b9708"));
    assert.ok(upstream.commitsChecked.includes("ba75c9f8437018904b24dabeaaef6ded8054add5"));
    assert.ok(upstream.commitsChecked.includes("2c7feba5a6ea85e81e4a263671fb5e68f536d86a"));
  });

  test("only the patch the provenance names is left in vendor/prologue-sdk", () => {
    const named = json(`${folder}/${current}.provenance.json`).alsoBuildableFrom?.patch?.file;
    const patches = readdirSync(path.join(repoRoot, folder)).filter((name) => name.endsWith(".patch"));
    assert.deepEqual(patches, named ? [named] : []);
  });

  test("AGENT_RUNTIME.version stays aligned with the vendored Prologue provenance package.version", () => {
    const provenanceFiles = readdirSync(path.join(repoRoot, folder)).filter((name) => name.endsWith(".provenance.json"));
    assert.deepEqual(provenanceFiles, [`${current}.provenance.json`]);
    const provenance = json(`${folder}/${provenanceFiles[0]}`);
    const catalog = file("horizontal/agent-host/src/tool-catalog.ts");
    const match = catalog.match(/export const AGENT_RUNTIME = \{\s*package:\s*"@prologue\/sdk",\s*version:\s*"([^"]+)"\s*\} as const;/);
    assert.ok(match, "AGENT_RUNTIME declaration must remain parseable in horizontal/agent-host/src/tool-catalog.ts");
    assert.equal(match[1], provenance.package.version);
  });

  test("patch-history.json holds the 26 deleted patches and the 85 packages that never had one", () => {
    const record = json(`${folder}/patch-history.json`);
    assert.equal(record.patches.length, 26);
    assert.equal(record.packagesWithoutPatch.length, 85);
    const historical = record.packagesWithoutPatch.slice(0, -44);
    assert.deepEqual(record.packagesWithoutPatch.slice(-44).map((one: { file: string }) => one.file), ["prologue-sdk-0.0.0-rc.1-main-f279024a.tgz","prologue-sdk-0.0.0-rc.1-main-ce40e40a.tgz","prologue-sdk-0.0.0-rc.1-main-e7582079.tgz","prologue-sdk-0.0.0-rc.1-main-71662135.tgz","prologue-sdk-0.0.0-rc.1-main-0afbe2c3.tgz","prologue-sdk-0.0.0-rc.1-main-46d8920b.tgz","prologue-sdk-0.0.0-rc.1-main-97ee6617.tgz","prologue-sdk-0.0.0-rc.1-main-e4f1c01e.tgz","prologue-sdk-0.0.0-rc.1-main-64e5aaf4.tgz","prologue-sdk-0.0.0-rc.1-main-66c404c7.tgz","prologue-sdk-0.1.0-rc.1-main-cfb842e4.tgz","prologue-sdk-0.1.0-rc.2-main-ae163997.tgz","prologue-sdk-0.1.0-rc.3-main-65c1722b.tgz","prologue-sdk-0.1.0-rc.4-main-8c80bab3.tgz","prologue-sdk-0.1.0-rc.4-main-73e69c1e.tgz","prologue-sdk-0.1.0-rc.4-main-16d157178c.tgz","prologue-sdk-0.1.0-rc.4-main-cd6db35d22.tgz","prologue-sdk-0.1.0-rc.4-main-8f9ce64957.tgz","prologue-sdk-0.1.0-rc.4-main-8c2d293677.tgz","prologue-sdk-0.1.0-rc.4-main-4d5cd8c768.tgz","prologue-sdk-0.1.0-rc.4-main-0838792be1.tgz","prologue-sdk-0.1.0-rc.4-main-898b6199f5.tgz","prologue-sdk-0.1.0-rc.4-main-409884d584.tgz","prologue-sdk-0.1.0-rc.4-main-ba95126191.tgz","prologue-sdk-0.1.0-rc.4-main-de052c46ae.tgz","prologue-sdk-0.1.0-rc.4-main-5e258a0b0d.tgz","prologue-sdk-0.1.0-rc.4-main-531ca84b7f.tgz","prologue-sdk-0.1.0-rc.4-main-f6428c388a.tgz","prologue-sdk-0.1.0-rc.4-main-400809db58.tgz","prologue-sdk-0.1.0-rc.4-main-f7d3651244.tgz","prologue-sdk-0.1.0-rc.4-main-f4d2926423.tgz","prologue-sdk-0.1.0-rc.4-main-2578a0a4bd.tgz","prologue-sdk-0.1.0-rc.4-main-31344d61c8.tgz","prologue-sdk-0.1.0-rc.4-main-893c5f120f.tgz","prologue-sdk-0.1.0-rc.4-main-e104d7c2e6.tgz", "prologue-sdk-0.1.0-rc.4-main-b727b752fa.tgz","prologue-sdk-0.1.0-rc.4-main-654115d828.tgz","prologue-sdk-0.1.0-rc.4-main-a89454233c.tgz","prologue-sdk-0.1.0-rc.4-main-7d4b471c12.tgz","prologue-sdk-0.1.0-rc.4-main-741bac5c7c.tgz","prologue-sdk-0.1.0-rc.4-main-bbefe8b6b4.tgz","prologue-sdk-0.1.0-rc.4-main-aa92d8fc3c.tgz","prologue-sdk-0.1.0-rc.4-main-1cb254fd16.tgz","prologue-sdk-0.1.0-rc.4-main-7b3ddaa153.tgz"]);
    assert.equal(historical.at(-1).file, "prologue-sdk-0.0.0-rc.1-main-02a11ac5.tgz");
    assert.equal(historical.at(-1).sha256, "7f2ba8e9495bfca7412827c330197efc3cf53604232401a04099a67463d33bcb");
    assert.equal(historical.at(-2).file, "prologue-sdk-0.0.0-rc.1-main-3825662d.tgz");
    assert.equal(historical.at(-3).file, "prologue-sdk-0.0.0-rc.1-b31-4a4d1d3c.tgz");
    assert.equal(historical.at(-4).file, "prologue-sdk-0.0.0-rc.1-main-c764d970.tgz");
    assert.equal(historical.at(-5).file, "prologue-sdk-0.0.0-rc.1-main-5cbf2601.tgz");
    assert.equal(historical.at(-6).file, "prologue-sdk-0.0.0-rc.1-window31.tgz");
    assert.equal(historical.at(-7).file, "prologue-sdk-0.0.0-rc.1-final103-bridge.tgz");
    assert.equal(historical.at(-8).file, "prologue-sdk-0.0.0-rc.1-memory-p0-107.tgz");
    // main #2020 used the second artifact with the same file name; both versions are recorded, not just the older one.
    const second = record.packagesWithoutPatch.find((one: { file: string; sha256: string }) => one.file === "prologue-sdk-0.0.0-rc.1-memory-p0.tgz");
    assert.ok(second, "the memory-p0 second version (main #2020) is recorded after replacement");
    assert.equal(second.bytes, 1_428_464);
    assert.equal(second.sha256, "723b07ebf42d03150284352752951288e1ce0db2555c21653ffea4daca49f44c");
    assert.equal(second.gitBlob, "236eb11f584e9b0f9e7e771a3b1a2ee168878494");
    assert.equal(second.commit, "770a2e27bd96f51377842d289d18a0678c84e408");
    assert.ok(record.upstream.commitsChecked.includes(second.commit), "the second version's upstream source is in the audit");
    assert.ok(record.packagesWithoutPatch.every((one: { gitBlob: string; sha256: string }) => /^[0-9a-f]{40}$/.test(one.gitBlob) && /^[0-9a-f]{64}$/.test(one.sha256)));
    assert.equal(record.patches.reduce((sum: number, patch: { bytes: number }) => sum + patch.bytes, 0), 2_791_897);
    const kinds = record.patches.reduce((count: Record<string, number>, patch: { sourceKind: string }) => ({ ...count, [patch.sourceKind]: (count[patch.sourceKind] ?? 0) + 1 }), {});
    assert.deepEqual(kinds, { "upstream-commit": 8, "uncommitted-worktree": 17, "molis-repo": 1 });
    // Every patch made a package; the one the old README had no hash for (network-dispatch) is recorded with the hash its
    // README carried at d4a2f41b, which is also the SHA-256 of the tgz blob in that commit.
    const networkDispatch = record.patches.find((patch: { file: string }) => patch.file === "network-dispatch.patch");
    assert.equal(networkDispatch.package.sha256, "7ee09e00ef074b761c0d44a86a7d357e11485ea26868f3e77fb99ed757ae384e");
    assert.equal(networkDispatch.package.file, "prologue-sdk-0.0.0-rc.1-network-dispatch.tgz");
    assert.equal(record.upstream.commitsChecked.length, 257);
    // The commit named for retrieval is one that is known to hold every patch; it is not "the last one" (every later commit
    // on main up to the deletion holds them too), so the key must not say so.
    assert.deepEqual(Object.keys(record.retrieval).filter((key) => /^last/i.test(key)), []);
    assert.match(record.retrieval.commitWithAllPatches, /^[0-9a-f]{40}$/);
    for (const patch of record.patches) assert.ok(!existsSync(path.join(repoRoot, folder, patch.file)), patch.file);
  });

  test("the README states what the records hold and no longer carries what they showed to be false", () => {
    const readme = file(`${folder}/README.md`);
    const record = json(`${folder}/patch-history.json`);
    assert.ok(readme.includes("26 份补丁（合计 2,791,897 字节）"));
    assert.match(readme, new RegExp(`${record.upstream.commitsChecked.length}\\s*个\\s*Prologue\\s*提交`), "the README states how many Prologue commits the record checked");
    assert.ok(readme.includes(record.upstream.mainHead.slice(0, 8)), "the README names the upstream main head the record checked against");
    assert.ok(readme.includes(json(`${folder}/${current}.provenance.json`).source.commit));
    // Statements the dependency plan (specs/archive/repository-anti-corruption/dependencies-and-sdk-plan.md §4.1) showed to be wrong:
    // the source commits are pushed (merged upstream as PR #3), the network-dispatch hash was recorded.
    assert.doesNotMatch(readme, /暂未推到|没有推到 molis-ai\/prologue|当时没有记录|未记录/);
    assert.doesNotMatch(readme, /最后一次含有它们的提交/);
    assert.equal(existsSync(path.join(repoRoot, "specs/backlog/BL-024.md")), false, "the completed item must not remain in the independent backlog records");
  });
});
