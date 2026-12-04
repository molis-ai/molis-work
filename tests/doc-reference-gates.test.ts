import assert from "node:assert/strict";
import test from "node:test";
import {
  allowlist, append, baseAllowed, branch, commit, contractsManifest, descriptor, gate,
  git, lines, put, refreshApiSnapshots, scratch, smallLimits,
} from "./fixtures/doc-reference-gates.js";

test("the clean base passes: archive/ links, fenced and inline code, globs, placeholders and non-owner tokens are not problems", () => {
  git("checkout", "-q", "-f", "main");
  assert.equal(gate("--update").code, 0);
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
  // The summary lists the counts of every gate in the order the gates are registered, so each count is matched on its own.
  for (const count of [/2 root strays/, /6 \.impeccable files/]) assert.match(run.out, count);
  assert.equal(gate().code, 0, "and so does the quick check against the committed baseline");
});

test("changes that shrink things pass against the merge-base, and say what got smaller", () => {
  branch("tidy", () => {
    git("rm", "-q", "-r", "leftover.md", "outputs", ".impeccable/review/set-b/1.png");
  });
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
  for (const count of [/0 root strays/, /5 \.impeccable files/]) assert.match(run.out, count);
  assert.match(run.out, /Lower than the merge-base: rootStrays, impeccable;/);
  assert.equal(gate("--update", "--base", "main").code, 0);
});

test("replacing a screenshot in place keeps the .impeccable count", () => {
  branch("refresh", () => put(".impeccable/review/set-a/1.png", "a refreshed screenshot"));
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
});

test("a new root entry named in the allow-list with a reason is a decision made in the open, and passes", () => {
  branch("named", () => {
    put("NOTES.md", "# notes\n");
    put("tooling/gates/root-allowlist.json", allowlist({ ...baseAllowed, "NOTES.md": "scratch notes for the fixture" }));
  });
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
});

test("descriptor-only subpaths that something uses, or that carry types, are not placeholders", () => {
  branch("used", () => {
    put("packages/contracts/package.json", contractsManifest(["platform/real", "platform/used", "platform/wired", "platform/idle", "platform/imported", "platform/named", "platform/typed"]));
    put("packages/contracts/src/platform/imported.ts", descriptor("imported"));
    put("apps/host/src/more.ts", lines('import type { importedContract } from "@molis-ai/molis-work-contracts/platform/imported";', "export type More = typeof importedContract;"));
    put("packages/contracts/src/platform/named.ts", descriptor("named"));
    put("packages/other/package.json", JSON.stringify({ "molis-work": { contract: "@molis-ai/molis-work-contracts/platform/named" } }));
    put("packages/contracts/src/platform/typed.ts", descriptor("typed") + "export interface Typed { id: string }\n");
    put("packages/contracts/src/platform/idle.ts", descriptor("idle") + "export const idleValue = 1;\n");
    refreshApiSnapshots();
  });
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
});

test("--report lists the new counts", () => {
  branch("report", () => append("docs/guide.md", "\nmore\n"));
  const text = gate("--report").out;
  assert.match(text, /Root entries outside the allow-list \(tracked files\): 4 in 2 root entries\n  count  entry/);
  assert.match(text, /Tracked \.impeccable files: 6 in 5 groups\n  count  group/);
});

test("the run that introduces the allow-list has nothing to compare it with, and passes", () => {
  scratch("first", () => {
    put("tooling/gates/limits.json", smallLimits);
    put("README.md", "# x\n");
    put("stray.txt", "s\n");
    commit("base without an allow-list");
    git("checkout", "-q", "-b", "adds-allowlist");
    put("tooling/gates/root-allowlist.json", allowlist({ "README.md": "front page" }));
    commit("the allow-list arrives");
    const run = gate("--base", "main");
    assert.equal(run.code, 0, run.out);
    assert.match(run.out, /2 root strays/);
  });
});

test("a repository without docs, specs or an allow-list has nothing for the document gates to say", () => {
  scratch("bare", () => {
    put("tooling/gates/limits.json", smallLimits);
    put("packages/alpha/src/index.ts", "export const alpha = 1;\n");
    commit("base");
    git("checkout", "-q", "-b", "later");
    put("packages/alpha/src/index.ts", "export const alpha = 2;\n");
    commit("later");
    const run = gate("--base", "main");
    assert.equal(run.code, 0, run.out);
  });
});
