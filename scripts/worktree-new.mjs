#!/usr/bin/env node
// Pre-warmed worktree creator (Decision 85 Item #2).
// Creates `.claude/worktrees/<lane-name>` on `lane/<lane-name>` (or `--branch`) from `origin/main`
// (or stacked `--from <ref>`), runs offline-first `pnpm install`, safely reuses the source checkout's
// `node_modules/.cache/molis-work-build/` when `pnpm-lock.yaml` & `tsconfig*.json` match, optionally
// pre-builds a single package with `--filter <pkg>`, and prints ready-to-run T0 commands.
//
//   pnpm worktree:new <lane-name> [--from <ref>] [--branch <name>] [--filter <pkg>] [--claim <id>] [--title <text>] [--no-install] [--no-cache]
//
// Exit codes:
//   0  worktree created (or --help shown)
//   1  git/pnpm/gh operation failed
//   2  invalid CLI arguments, lane name, or missing required tool (e.g. gh for --claim)
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainScript } from "./script-paths.mjs";

export const DEFAULT_FROM_REF = "origin/main";
export const WORKTREES_REL_DIR = path.join(".claude", "worktrees");
export const BUILD_CACHE_REL_DIR = path.join("node_modules", ".cache", "molis-work-build");

const LANE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const CLAIM_ID_RE =
  /^(?:(?:[0-9]+[A-Za-z]?|(?:SRV|REL)-[0-9]+)-(?:[0-9]+[A-Za-z]?(?:[/-][0-9A-Za-z]+)?|[A-Za-z]+(?:-[0-9]+)?)|(?:57|76|90|REL-5|SRV-1))$/;
const TSCONFIG_FILE_RE = /^tsconfig(?:\.[^/\\]+)?\.json$/;

const USAGE = [
  "usage: worktree-new.mjs <lane-name> [--from <ref>] [--branch <name>] [--filter <pkg>] [--claim <delivery-id>] [--title <text>] [--no-install] [--no-cache]",
  "",
  "Options:",
  "  <lane-name>      Safe lane directory name under .claude/worktrees/<lane-name>",
  `  --from <ref>     Base git ref or stacked branch (default: ${DEFAULT_FROM_REF})`,
  "  --branch <name>  New branch name (default: lane/<lane-name>)",
  "  --filter <pkg>   Pre-build one package right away (pnpm --filter <pkg> run build)",
  "  --claim <id>     Push an empty commit and open a Draft PR into main right away (e.g. --claim 91-3)",
  "  --title <text>   Draft PR title suffix used with --claim (default: WIP)",
  "  --no-install     Skip pnpm install",
  "  --no-cache       Skip reusing node_modules/.cache/molis-work-build/",
  "  --root <dir>     Override repository root (optional; defaults to common git root)",
  "  --help, -h       Show this help message",
].join("\n");

// ---- Pure validation, arg parsing, planning & cache safety helpers ---------------------------------------------------------

/**
 * Validate `<lane-name>` so it cannot escape `.claude/worktrees/` or break git/shell paths.
 */
export function validateLaneName(rawName) {
  if (typeof rawName !== "string") {
    return { ok: false, error: "lane name must be a non-empty string" };
  }
  const lane = rawName.trim();
  if (!lane) {
    return { ok: false, error: "lane name must be non-empty" };
  }
  if (lane === "." || lane === ".." || lane.includes("..") || lane.includes("/") || lane.includes("\\")) {
    return { ok: false, error: `lane name "${lane}" must not contain path separators or ".."` };
  }
  if (lane.endsWith(".lock") || lane.endsWith(".")) {
    return { ok: false, error: `lane name "${lane}" must not end with "." or ".lock"` };
  }
  if (!LANE_NAME_RE.test(lane)) {
    return {
      ok: false,
      error: `lane name "${lane}" must start with a letter or digit and use only [A-Za-z0-9._-] (max 80 chars)`,
    };
  }
  return { ok: true, lane };
}

function validateBranchName(branch) {
  if (typeof branch !== "string" || !branch.trim()) {
    return { ok: false, error: "branch name must be a non-empty string" };
  }
  const b = branch.trim();
  if (
    b.startsWith("-") ||
    b.startsWith("/") ||
    b.endsWith("/") ||
    b.endsWith(".") ||
    b.endsWith(".lock") ||
    b.includes("..") ||
    b.includes("//") ||
    b.includes("@{") ||
    /[\s~^:?*[\\\x00-\x1f\x7f]/.test(b)
  ) {
    return { ok: false, error: `invalid git branch name "${b}"` };
  }
  return { ok: true, branch: b };
}

export function validateClaimId(rawClaim) {
  if (typeof rawClaim !== "string" || !rawClaim.trim()) {
    return { ok: false, error: "claim delivery id must be non-empty" };
  }
  const claim = rawClaim.trim();
  if (!CLAIM_ID_RE.test(claim)) {
    return { ok: false, error: `invalid claim delivery id "${claim}" (expected e.g. 91-3, 91B-2, 62-4A, REL-2-1)` };
  }
  return { ok: true, claim };
}

export function buildDraftPrBody(claimId, title) {
  const summary = title && title.trim() ? title.trim() : "开工占位（Draft PR）";
  return [
    "## 做了什么",
    "",
    `${claimId} · ${summary}（开工占位 Draft PR；完成后补充实现与验证，并填写下方交付回执后转 Ready）。`,
    "",
    "## 交付回执",
    "",
    "<!-- 转 Ready 合入前去掉下面代码块围栏并改写 status 与 note（无需手改 delivery-status.json）： -->",
    "",
    "```markdown",
    "<!-- delivery",
    "# status 可选：done（已合入）| partial（部分合入）| followup（已合入后的小修/文档）",
    `item: ${claimId}`,
    "status: done",
    "note: 本次完成内容（partial 时写清剩余项）",
    "-->",
    "```",
  ].join("\n");
}

/**
 * Parse CLI arguments for `worktree-new.mjs`. Throws an Error on invalid flags or missing values.
 */
export function parseArgs(argv) {
  const options = {
    laneName: null,
    from: DEFAULT_FROM_REF,
    branch: null,
    filter: null,
    claim: null,
    title: null,
    install: true,
    cache: true,
    root: null,
    help: false,
  };

  let positionalOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!positionalOnly && (raw === "--help" || raw === "-h")) {
      options.help = true;
      return options;
    }
    if (!positionalOnly && raw === "--") {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && raw.startsWith("-")) {
      const [flag, inline] = raw.split(/=(.*)/s);
      if (flag === "--no-install" && inline === undefined) {
        options.install = false;
      } else if (flag === "--no-cache" && inline === undefined) {
        options.cache = false;
      } else if (
        flag === "--from" ||
        flag === "--branch" ||
        flag === "--filter" ||
        flag === "--claim" ||
        flag === "--title" ||
        flag === "--root"
      ) {
        const value = inline ?? argv[++i];
        if (value === undefined || value === "" || (!inline && value.startsWith("--"))) {
          throw new Error(`${flag} requires a value\n${USAGE}`);
        }
        options[flag.slice(2)] = value;
      } else {
        throw new Error(`unknown argument "${raw}"\n${USAGE}`);
      }
      continue;
    }

    if (options.laneName !== null) {
      throw new Error(`unexpected extra argument "${raw}" (lane name "${options.laneName}" already set)\n${USAGE}`);
    }
    options.laneName = raw;
  }

  if (!options.laneName) {
    throw new Error(`missing required <lane-name>\n${USAGE}`);
  }
  if (options.title && !options.claim) {
    throw new Error(`--title requires --claim <delivery-id>\n${USAGE}`);
  }
  return options;
}

/**
 * Plan the worktree paths, git arguments, and ready-to-run T0 commands (pure, no I/O).
 */
export function planWorktree(options, repoRoot) {
  const laneCheck = validateLaneName(options?.laneName);
  if (!laneCheck.ok) {
    throw new Error(laneCheck.error);
  }
  const laneName = laneCheck.lane;
  const branchRaw = options.branch ?? `lane/${laneName}`;
  const branchCheck = validateBranchName(branchRaw);
  if (!branchCheck.ok) {
    throw new Error(branchCheck.error);
  }
  const branch = branchCheck.branch;
  const from = typeof options.from === "string" && options.from.trim() ? options.from.trim() : DEFAULT_FROM_REF;
  if (from.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(from)) {
    throw new Error(`invalid base ref "${from}"`);
  }

  const resolvedRoot = path.resolve(repoRoot);
  const worktreesDir = path.join(resolvedRoot, WORKTREES_REL_DIR);
  const worktreePath = path.resolve(worktreesDir, laneName);
  const relToBase = path.relative(worktreesDir, worktreePath);
  if (!relToBase || relToBase.startsWith("..") || path.isAbsolute(relToBase) || relToBase.includes(path.sep)) {
    throw new Error(`refusing worktree path outside ${WORKTREES_REL_DIR}: ${worktreePath}`);
  }

  const filter = typeof options.filter === "string" && options.filter.trim() ? options.filter.trim() : null;
  const install = options.install !== false;
  const cache = options.cache !== false;

  let claim = null;
  let draftPr = null;
  if (options.claim) {
    const claimCheck = validateClaimId(options.claim);
    if (!claimCheck.ok) {
      throw new Error(claimCheck.error);
    }
    claim = claimCheck.claim;
    const titleSuffix = typeof options.title === "string" && options.title.trim() ? options.title.trim() : "WIP";
    draftPr = {
      claim,
      title: `${claim} · ${titleSuffix}`,
      commitMessage: `${claim}: 开工占位（Draft PR）`,
      body: buildDraftPrBody(claim, titleSuffix),
    };
  }

  const pkgPlaceholder = filter ?? "<pkg>";
  return {
    laneName,
    branch,
    from,
    repoRoot: resolvedRoot,
    worktreesDir,
    worktreePath,
    install,
    cache,
    filter,
    claim,
    draftPr,
    gitArgs: ["worktree", "add", "-b", branch, worktreePath, from],
    t0Commands: [
      `cd ${worktreePath}`,
      `pnpm --filter ${pkgPlaceholder} run build`,
      "node --test <test-file>",
      "pnpm dev:efficiency --hours 4",
    ],
  };
}

function sha256File(filePath) {
  try {
    return createHash("sha256").update(readFileSync(filePath)).digest("hex");
  } catch {
    return null;
  }
}

function listRootTsconfigs(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && TSCONFIG_FILE_RE.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Determine whether `sourceRoot`'s `node_modules/.cache/molis-work-build/` can safely be copied into
 * `worktreeRoot`: requires the cache directory to exist AND both `pnpm-lock.yaml` and every root
 * `tsconfig*.json` file to match byte-for-byte.
 */
export function canReuseBuildCache(sourceRoot, worktreeRoot) {
  const srcRoot = path.resolve(sourceRoot);
  const dstRoot = path.resolve(worktreeRoot);
  const sourceCacheDir = path.join(srcRoot, BUILD_CACHE_REL_DIR);
  const targetCacheDir = path.join(dstRoot, BUILD_CACHE_REL_DIR);

  let st;
  try {
    st = statSync(sourceCacheDir);
  } catch {
    return { ok: false, reason: `source build cache missing (${BUILD_CACHE_REL_DIR})`, sourceCacheDir, targetCacheDir, filesChecked: [] };
  }
  if (!st.isDirectory()) {
    return { ok: false, reason: `source build cache is not a directory (${BUILD_CACHE_REL_DIR})`, sourceCacheDir, targetCacheDir, filesChecked: [] };
  }

  const srcTsconfigs = listRootTsconfigs(srcRoot);
  const dstTsconfigs = listRootTsconfigs(dstRoot);
  const filesToCompare = ["pnpm-lock.yaml", ...new Set([...srcTsconfigs, ...dstTsconfigs])].sort((a, b) =>
    a === "pnpm-lock.yaml" ? -1 : b === "pnpm-lock.yaml" ? 1 : a.localeCompare(b),
  );

  for (const relFile of filesToCompare) {
    const srcHash = sha256File(path.join(srcRoot, relFile));
    const dstHash = sha256File(path.join(dstRoot, relFile));
    if (srcHash === null || dstHash === null) {
      return {
        ok: false,
        reason: `${relFile} missing in ${srcHash === null ? "source" : "worktree"}`,
        sourceCacheDir,
        targetCacheDir,
        filesChecked: filesToCompare,
      };
    }
    if (srcHash !== dstHash) {
      return {
        ok: false,
        reason: `${relFile} differs between source checkout and new worktree`,
        sourceCacheDir,
        targetCacheDir,
        filesChecked: filesToCompare,
      };
    }
  }

  return {
    ok: true,
    reason: `matched ${filesToCompare.join(", ")}`,
    sourceCacheDir,
    targetCacheDir,
    filesChecked: filesToCompare,
  };
}

// ---- Git & pnpm orchestration ----------------------------------------------------------------------------------------------

function resolveCommonRepoRoot(startDir) {
  try {
    const commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: startDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (commonDir && path.basename(commonDir) === ".git") {
      return path.dirname(commonDir);
    }
  } catch {
    // Fall back to script parent directory below
  }
  return path.resolve(startDir);
}

function resolveCurrentCheckoutRoot(startDir) {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: startDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (top) return path.resolve(top);
  } catch {
    // Ignore
  }
  return path.resolve(startDir);
}

function runCommand(cmd, args, cwd) {
  const res = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

export function formatSummary(plan, status) {
  const lines = [
    `worktree:new ready -> ${plan.worktreePath}`,
    `  Branch:      ${plan.branch} (from ${plan.from})`,
    `  Install:     ${status.install}`,
    `  Build cache: ${status.cache}`,
    `  Pre-build:   ${status.prebuild}`,
    ...(status.draftPr ? [`  Draft PR:    ${status.draftPr}`] : []),
    "",
    "T0 fast loop commands:",
    ...plan.t0Commands.map((cmd) => `  ${cmd}`),
  ];
  return lines.join("\n");
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`worktree:new: ${error.message}`);
    process.exit(2);
  }

  if (options.help) {
    console.log(USAGE);
    process.exit(0);
  }

  const scriptRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const repoRoot = options.root ? path.resolve(options.root) : resolveCommonRepoRoot(scriptRepoRoot);
  const currentCheckout = options.root ? repoRoot : resolveCurrentCheckoutRoot(process.cwd());

  let plan;
  try {
    plan = planWorktree(options, repoRoot);
  } catch (error) {
    console.error(`worktree:new: ${error.message}`);
    process.exit(2);
  }

  if (existsSync(plan.worktreePath)) {
    console.error(`worktree:new: target worktree already exists: ${plan.worktreePath}`);
    process.exit(1);
  }

  // Verify base ref exists before mutating anything.
  const verifyRef = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${plan.from}^{commit}`], {
    cwd: plan.repoRoot,
    stdio: "ignore",
  });
  if (verifyRef.status !== 0) {
    console.error(`worktree:new: base ref "${plan.from}" not found. Run \`git fetch origin main\` or pass \`--from <ref>\`.`);
    process.exit(1);
  }

  mkdirSync(plan.worktreesDir, { recursive: true });
  const wtExit = runCommand("git", plan.gitArgs, plan.repoRoot);
  if (wtExit !== 0) {
    console.error(`worktree:new: git worktree add failed (exit ${wtExit})`);
    process.exit(wtExit);
  }

  const status = {
    install: "skipped (--no-install)",
    cache: "skipped (--no-cache)",
    prebuild: "none",
  };

  if (plan.install) {
    const offlineCode = runCommand("pnpm", ["install", "--frozen-lockfile", "--offline", "--prefer-offline"], plan.worktreePath);
    if (offlineCode === 0) {
      status.install = "ok (pnpm install --frozen-lockfile --offline --prefer-offline)";
    } else {
      console.error("worktree:new: offline store miss; falling back to `pnpm install --frozen-lockfile`...");
      const onlineCode = runCommand("pnpm", ["install", "--frozen-lockfile"], plan.worktreePath);
      if (onlineCode !== 0) {
        console.error(`worktree:new: pnpm install --frozen-lockfile failed (exit ${onlineCode})`);
        process.exit(onlineCode);
      }
      status.install = "ok (online fallback `pnpm install --frozen-lockfile`)";
    }
  }

  if (plan.cache) {
    // Prefer current checkout's build cache if present, else fall back to common repo root.
    const cacheSource = existsSync(path.join(currentCheckout, BUILD_CACHE_REL_DIR))
      ? currentCheckout
      : plan.repoRoot;
    const cacheCheck = canReuseBuildCache(cacheSource, plan.worktreePath);
    if (cacheCheck.ok) {
      mkdirSync(path.dirname(cacheCheck.targetCacheDir), { recursive: true });
      cpSync(cacheCheck.sourceCacheDir, cacheCheck.targetCacheDir, { recursive: true, force: true });
      status.cache = `reused from ${path.basename(cacheSource)} (${cacheCheck.reason})`;
    } else {
      status.cache = `skipped (${cacheCheck.reason})`;
    }
  }

  if (plan.filter) {
    const buildCode = runCommand("pnpm", ["--filter", plan.filter, "run", "build"], plan.worktreePath);
    if (buildCode !== 0) {
      console.error(`worktree:new: pre-build failed for --filter ${plan.filter} (exit ${buildCode})`);
      process.exit(buildCode);
    }
    status.prebuild = `ok (pnpm --filter ${plan.filter} run build)`;
  }

  let claimExitCode = 0;
  let claimError = null;
  if (plan.draftPr) {
    const ghProbe = spawnSync("gh", ["--version"], { cwd: plan.worktreePath, stdio: "ignore" });
    if (ghProbe.error?.code === "ENOENT") {
      status.draftPr = "failed (gh CLI not found; install GitHub CLI to use --claim)";
      claimExitCode = 2;
      claimError = "gh CLI not found (required for --claim)";
    } else {
      const commitCode = runCommand("git", ["commit", "--allow-empty", "-m", plan.draftPr.commitMessage], plan.worktreePath);
      if (commitCode !== 0) {
        status.draftPr = `failed (git commit failed, exit ${commitCode})`;
        claimExitCode = 1;
        claimError = `git commit failed during --claim (exit ${commitCode})`;
      } else {
        const pushCode = runCommand("git", ["push", "-u", "origin", plan.branch], plan.worktreePath);
        if (pushCode !== 0) {
          const quotedTitle = JSON.stringify(plan.draftPr.title);
          status.draftPr = `push failed (run \`git push -u origin ${plan.branch}\` and \`gh pr create --draft --base main --title ${quotedTitle}\` once online)`;
          claimExitCode = 1;
          claimError = `git push failed during --claim (exit ${pushCode})`;
        } else {
          const prRes = spawnSync(
            "gh",
            [
              "pr",
              "create",
              "--draft",
              "--base",
              "main",
              "--head",
              plan.branch,
              "--title",
              plan.draftPr.title,
              "--body",
              plan.draftPr.body,
            ],
            { cwd: plan.worktreePath, encoding: "utf8" },
          );
          if (!prRes.error && prRes.status === 0) {
            const url = (prRes.stdout || "").trim().split("\n").pop() || "created";
            status.draftPr = `ok (${url})`;
          } else {
            const detail = prRes.error
              ? prRes.error.message
              : (prRes.stderr || prRes.stdout || "").trim() || `exit ${prRes.status}`;
            // Best-effort cleanup of the freshly pushed empty claim branch so origin is not left dirty.
            const cleanupRes = spawnSync("git", ["push", "origin", "--delete", plan.branch], {
              cwd: plan.worktreePath,
              stdio: "ignore",
            });
            const cleanupNote = !cleanupRes.error && cleanupRes.status === 0
              ? "remote claim branch removed"
              : "remote branch remains pushed";
            status.draftPr = `gh pr create failed (${detail}; ${cleanupNote})`;
            claimExitCode = prRes.error?.code === "ENOENT" ? 2 : 1;
            claimError = `gh pr create failed (${detail})`;
          }
        }
      }
    }
  }

  console.log(`\n${formatSummary(plan, status)}`);
  if (claimExitCode !== 0) {
    console.error(`worktree:new: --claim failed: ${claimError}`);
    process.exit(claimExitCode);
  }
}

if (isMainScript(import.meta.url)) {
  main();
}
