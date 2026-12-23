import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUILD_CACHE_REL_DIR,
  buildDraftPrBody,
  canReuseBuildCache,
  DEFAULT_FROM_REF,
  parseArgs,
  planWorktree,
  validateClaimId,
  validateLaneName,
  WORKTREES_REL_DIR,
} from "../scripts/worktree-new.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts/worktree-new.mjs");

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function makeScratchDir(prefix = "molis-wt-new-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initScratchGitRepo() {
  const repo = makeScratchDir("molis-wt-git-");
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test User"]);
  writeFiles(repo, {
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "tsconfig.json": '{"extends": "./tsconfig.base.json"}\n',
    "tsconfig.base.json": '{"compilerOptions": {"strict": true}}\n',
    "README.md": "# scratch\n",
  });
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "init"]);
  // Seed a warm build cache in source checkout
  writeFiles(repo, {
    [`${BUILD_CACHE_REL_DIR}/records.json`]: JSON.stringify({ pkgA: { input: "abc", output: "def" } }),
  });
  return repo;
}

function runCli(args, cwd = REPO_ROOT, env = process.env) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
}

test("parseArgs parses positional lane name, stacked --from, --branch, --filter, --no-install, --no-cache, and --help", () => {
  const basic = parseArgs(["110-1"]);
  assert.equal(basic.laneName, "110-1");
  assert.equal(basic.from, DEFAULT_FROM_REF);
  assert.equal(basic.branch, null);
  assert.equal(basic.filter, null);
  assert.equal(basic.install, true);
  assert.equal(basic.cache, true);
  assert.equal(basic.help, false);

  const full = parseArgs([
    "wave0-contracts",
    "--from",
    "lane/base-1",
    "--branch=feat/custom",
    "--filter",
    "@molis-ai/molis-work-contracts",
    "--no-install",
    "--no-cache",
  ]);
  assert.equal(full.laneName, "wave0-contracts");
  assert.equal(full.from, "lane/base-1");
  assert.equal(full.branch, "feat/custom");
  assert.equal(full.filter, "@molis-ai/molis-work-contracts");
  assert.equal(full.install, false);
  assert.equal(full.cache, false);

  // Supports bare `--` forwarded by pnpm
  assert.equal(parseArgs(["--", "lane-a"]).laneName, "lane-a");
  assert.equal(parseArgs(["--help"]).help, true);

  // Refusals use regex matchers (no bare string matchers)
  assert.throws(() => parseArgs([]), /missing required <lane-name>/);
  assert.throws(() => parseArgs(["a", "b"]), /unexpected extra argument/);
  assert.throws(() => parseArgs(["lane-a", "--from"]), /--from requires a value/);
  assert.throws(() => parseArgs(["lane-a", "--unknown-flag"]), /unknown argument/);
});

test("validateLaneName accepts safe lane names and refuses traversal, separators, leading dashes, and empty values", () => {
  for (const good of ["110-1", "d85_efficiency", "lane.v2", "A1-b2_c3"]) {
    const res = validateLaneName(good);
    assert.equal(res.ok, true, `expected "${good}" to be valid`);
    assert.equal(res.lane, good);
  }

  for (const bad of ["", "   ", ".", "..", "../escape", "a/b", "a\\b", "-leading", ".hidden", "has space", "bad.lock", "bad.", "a".repeat(81)]) {
    const res = validateLaneName(bad);
    assert.equal(res.ok, false, `expected "${bad}" to be rejected`);
    assert.ok(res.error.length > 0);
  }
});

test("planWorktree builds default and stacked worktree plans with ready-to-run T0 commands", () => {
  const root = "/tmp/example-molis-work";
  const def = planWorktree(parseArgs(["110-1"]), root);
  assert.equal(def.branch, "lane/110-1");
  assert.equal(def.from, "origin/main");
  assert.equal(def.worktreePath, path.resolve(root, WORKTREES_REL_DIR, "110-1"));
  assert.deepEqual(def.gitArgs, ["worktree", "add", "-b", "lane/110-1", def.worktreePath, "origin/main"]);
  assert.ok(def.t0Commands.some((c) => c.includes("pnpm --filter <pkg> run build")));
  assert.ok(def.t0Commands.some((c) => c.includes("node --test")));
  assert.ok(def.t0Commands.some((c) => c.includes("pnpm dev:efficiency --hours 4")));

  const stacked = planWorktree(
    parseArgs(["110-2", "--from", "lane/110-1", "--branch", "stack/110-2", "--filter", "@molis-ai/molis-work-kernel"]),
    root,
  );
  assert.equal(stacked.branch, "stack/110-2");
  assert.equal(stacked.from, "lane/110-1");
  assert.deepEqual(stacked.gitArgs, ["worktree", "add", "-b", "stack/110-2", stacked.worktreePath, "lane/110-1"]);
  assert.ok(stacked.t0Commands.some((c) => c.includes("pnpm --filter @molis-ai/molis-work-kernel run build")));

  assert.throws(() => planWorktree({ laneName: "../evil" }, root), /path separators or "\.\."/);
  assert.throws(() => planWorktree({ laneName: "ok", branch: "bad..branch" }, root), /invalid git branch name/);
});

test("canReuseBuildCache allows reuse only when cache exists and pnpm-lock.yaml + all root tsconfig*.json match", () => {
  const src = makeScratchDir("wt-src-");
  const dst = makeScratchDir("wt-dst-");

  const baseFiles = {
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\nimporters: {}\n",
    "tsconfig.json": '{"extends": "./tsconfig.base.json"}\n',
    "tsconfig.base.json": '{"compilerOptions": {"target": "ES2023"}}\n',
    "tsconfig.package.json": '{"extends": "./tsconfig.base.json"}\n',
  };
  writeFiles(src, baseFiles);
  writeFiles(dst, baseFiles);

  // Missing source cache -> refuse
  const missingCache = canReuseBuildCache(src, dst);
  assert.equal(missingCache.ok, false);
  assert.match(missingCache.reason, /source build cache missing/);

  // Create source cache -> match!
  writeFiles(src, { [`${BUILD_CACHE_REL_DIR}/records.json`]: '{"a":1}\n' });
  const matched = canReuseBuildCache(src, dst);
  assert.equal(matched.ok, true);
  assert.deepEqual(matched.filesChecked, ["pnpm-lock.yaml", "tsconfig.base.json", "tsconfig.json", "tsconfig.package.json"]);

  // Lockfile mismatch -> refuse
  writeFiles(dst, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\nimporters: {changed: true}\n" });
  const lockDiff = canReuseBuildCache(src, dst);
  assert.equal(lockDiff.ok, false);
  assert.match(lockDiff.reason, /pnpm-lock\.yaml differs/);

  // Restore lockfile, mismatch tsconfig -> refuse
  writeFiles(dst, {
    "pnpm-lock.yaml": baseFiles["pnpm-lock.yaml"],
    "tsconfig.base.json": '{"compilerOptions": {"target": "ES2024"}}\n',
  });
  const tsDiff = canReuseBuildCache(src, dst);
  assert.equal(tsDiff.ok, false);
  assert.match(tsDiff.reason, /tsconfig\.base\.json differs/);

  // Extra tsconfig in worktree only -> refuse
  writeFiles(dst, {
    "tsconfig.base.json": baseFiles["tsconfig.base.json"],
    "tsconfig.extra.json": "{}\n",
  });
  const extraTs = canReuseBuildCache(src, dst);
  assert.equal(extraTs.ok, false);
  assert.match(extraTs.reason, /tsconfig\.extra\.json missing in source/);
});

test("real scratch git integration: creates worktree, reuses matching cache, respects stacked --from and --no-cache", () => {
  const repo = initScratchGitRepo();

  // 1. Create a stacked base branch with matching lockfile/tsconfig
  git(repo, ["checkout", "-b", "lane/base-contract"]);
  writeFiles(repo, { "contract.ts": "export const VERSION = 1;\n" });
  git(repo, ["add", "contract.ts"]);
  git(repo, ["commit", "-m", "add contract"]);
  git(repo, ["checkout", "main"]);

  // 2. Create stacked worktree from `lane/base-contract` with `--no-install` (cache SHOULD be copied!)
  const run1 = runCli(["stacked-child", "--from", "lane/base-contract", "--no-install", "--root", repo], repo);
  assert.equal(run1.status, 0, run1.stderr);
  assert.match(run1.stdout, /worktree:new ready/);
  assert.match(run1.stdout, /Branch:\s+lane\/stacked-child \(from lane\/base-contract\)/);
  assert.match(run1.stdout, /Build cache:\s+reused/);
  assert.match(run1.stdout, /pnpm dev:efficiency --hours 4/);

  const wt1 = path.join(repo, WORKTREES_REL_DIR, "stacked-child");
  assert.equal(existsSync(path.join(wt1, "contract.ts")), true, "stacked worktree must inherit base branch files");
  assert.equal(git(wt1, ["branch", "--show-current"]), "lane/stacked-child");
  const copiedCache = path.join(wt1, BUILD_CACHE_REL_DIR, "records.json");
  assert.equal(existsSync(copiedCache), true, "matching build cache must be copied");
  assert.equal(JSON.parse(readFileSync(copiedCache, "utf8")).pkgA.input, "abc");

  // 3. Branch with modified pnpm-lock.yaml -> cache reuse MUST be skipped safely
  git(repo, ["checkout", "-b", "lane/lock-changed"]);
  writeFiles(repo, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# updated\n" });
  git(repo, ["add", "pnpm-lock.yaml"]);
  git(repo, ["commit", "-m", "bump lockfile"]);
  git(repo, ["checkout", "main"]);

  const run2 = runCli(["lock-child", "--from", "lane/lock-changed", "--branch", "custom/lock-child", "--no-install", "--root", repo], repo);
  assert.equal(run2.status, 0, run2.stderr);
  assert.match(run2.stdout, /Branch:\s+custom\/lock-child \(from lane\/lock-changed\)/);
  assert.match(run2.stdout, /Build cache:\s+skipped \(pnpm-lock\.yaml differs/);
  const wt2 = path.join(repo, WORKTREES_REL_DIR, "lock-child");
  assert.equal(existsSync(path.join(wt2, BUILD_CACHE_REL_DIR)), false, "stale cache must NOT be copied when lockfile differs");

  // 4. --no-cache skips cache even when lockfile/tsconfig match
  const run3 = runCli(["nocache-child", "--from", "main", "--no-install", "--no-cache", "--root", repo], repo);
  assert.equal(run3.status, 0, run3.stderr);
  assert.match(run3.stdout, /Build cache:\s+skipped \(--no-cache\)/);
  assert.equal(existsSync(path.join(repo, WORKTREES_REL_DIR, "nocache-child", BUILD_CACHE_REL_DIR)), false);

  // 5. Duplicate lane name fails cleanly (exit 1) & missing base ref fails cleanly (exit 1)
  const dup = runCli(["stacked-child", "--from", "main", "--no-install", "--root", repo], repo);
  assert.equal(dup.status, 1);
  assert.match(dup.stderr, /already exists/);

  const badRef = runCli(["missing-ref-lane", "--from", "refs/does/not/exist", "--no-install", "--root", repo], repo);
  assert.equal(badRef.status, 1);
  assert.match(badRef.stderr, /base ref .* not found/);

  // 6. --help exits 0
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--from <ref>/);
  assert.match(help.stdout, /--claim <id>/);
  assert.match(help.stdout, /--no-cache/);
});

test("parseArgs, validateClaimId, planWorktree, and buildDraftPrBody support --claim and --title", () => {
  const claimed = parseArgs(["91-3-assistant", "--claim", "91-3", "--title", "助理流式回答"]);
  assert.equal(claimed.claim, "91-3");
  assert.equal(claimed.title, "助理流式回答");

  assert.throws(() => parseArgs(["91-3-assistant", "--title", "缺少 claim"]), /--title requires --claim/);
  assert.throws(() => parseArgs(["91-3-assistant", "--claim"]), /--claim requires a value/);

  for (const good of ["91-3", "91B-2", "62-4A", "62-4B-1", "62-2/3", "57", "76", "90", "REL-5", "SRV-1", "REL-2-1", "SRV-3-A"]) {
    assert.equal(validateClaimId(good).ok, true, `expected ${good} to be valid`);
  }
  for (const bad of ["", "91", "bad id", "../91-3", "--flag"]) {
    assert.equal(validateClaimId(bad).ok, false, `expected ${bad} to be rejected`);
  }

  const plan = planWorktree(claimed, "/tmp/fake-repo");
  assert.equal(plan.claim, "91-3");
  assert.equal(plan.draftPr?.title, "91-3 · 助理流式回答");
  assert.match(plan.draftPr?.body ?? "", /item: 91-3/);
  assert.match(buildDraftPrBody("91B-2", "工作插件"), /<!-- delivery/);

  assert.throws(() => planWorktree(parseArgs(["bad-lane", "--claim", "not-a-delivery"]), "/tmp/fake-repo"), /invalid claim delivery id/);
});

test("--claim exits 2 when gh is missing, exits 1 on git/gh failure with remote cleanup, and exits 0 on success", () => {
  const repo = initScratchGitRepo();
  const bareOrigin = makeScratchDir("molis-wt-origin-");
  git(bareOrigin, ["init", "--bare", "-b", "main"]);
  git(repo, ["remote", "add", "origin", bareOrigin]);
  git(repo, ["push", "-u", "origin", "main"]);

  // Build an isolated PATH dir containing git (but NO gh) to test missing gh -> exit 2.
  const gitBin = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const binNoGh = makeScratchDir("molis-wt-nogh-");
  symlinkSync(gitBin, path.join(binNoGh, "git"));

  const missingGh = runCli(
    ["claim-nogh", "--from", "main", "--claim", "91-3", "--title", "test", "--no-install", "--no-cache", "--root", repo],
    repo,
    { ...process.env, PATH: binNoGh },
  );
  assert.equal(missingGh.status, 2, `expected exit 2 when gh missing, got ${missingGh.status}: ${missingGh.stderr}`);
  assert.match(missingGh.stderr, /gh CLI not found/);
  assert.equal(git(bareOrigin, ["branch", "--list", "lane/claim-nogh"]), "", "missing gh must not push an empty remote branch");

  // Fake gh that succeeds on --version but fails on `pr create` -> exits 1 and cleans up the pushed remote branch.
  const binFailGh = makeScratchDir("molis-wt-failgh-");
  symlinkSync(gitBin, path.join(binFailGh, "git"));
  const failGhPath = path.join(binFailGh, "gh");
  writeFileSync(
    failGhPath,
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh version 2.0.0"; exit 0; fi\necho "auth required" >&2\nexit 1\n',
    "utf8",
  );
  chmodSync(failGhPath, 0o755);

  const failedGh = runCli(
    ["claim-failgh", "--from", "main", "--claim", "91-3", "--title", "test", "--no-install", "--no-cache", "--root", repo],
    repo,
    { ...process.env, PATH: binFailGh },
  );
  assert.equal(failedGh.status, 1, `expected exit 1 when gh pr create fails, got ${failedGh.status}`);
  assert.match(failedGh.stderr, /gh pr create failed/);
  assert.equal(git(bareOrigin, ["branch", "--list", "lane/claim-failgh"]), "", "failed gh pr create should remove freshly pushed claim branch");

  // Fake gh that succeeds on `pr create` -> exits 0 and prints PR URL.
  const binOkGh = makeScratchDir("molis-wt-okgh-");
  symlinkSync(gitBin, path.join(binOkGh, "git"));
  const okGhPath = path.join(binOkGh, "gh");
  writeFileSync(
    okGhPath,
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh version 2.0.0"; exit 0; fi\necho "https://github.com/molis-ai/molis-work/pull/9999"\nexit 0\n',
    "utf8",
  );
  chmodSync(okGhPath, 0o755);

  const okClaim = runCli(
    ["claim-ok", "--from", "main", "--claim", "91-3", "--title", "test", "--no-install", "--no-cache", "--root", repo],
    repo,
    { ...process.env, PATH: binOkGh },
  );
  assert.equal(okClaim.status, 0, okClaim.stderr);
  assert.match(okClaim.stdout, /Draft PR:\s+ok \(https:\/\/github\.com\/molis-ai\/molis-work\/pull\/9999\)/);
  assert.match(git(bareOrigin, ["branch", "--list", "lane/claim-ok"]), /lane\/claim-ok/);

  // Push failure (no origin remote) -> exits 1 cleanly.
  const repoNoOrigin = initScratchGitRepo();
  const pushFail = runCli(
    ["claim-nopush", "--from", "main", "--claim", "91-3", "--title", "test", "--no-install", "--no-cache", "--root", repoNoOrigin],
    repoNoOrigin,
    { ...process.env, PATH: binOkGh },
  );
  assert.equal(pushFail.status, 1, `expected exit 1 when git push fails, got ${pushFail.status}`);
  assert.match(pushFail.stderr, /git push failed/);
});
