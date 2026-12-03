import assert from "node:assert/strict";
import { docGateProblems } from "../../scripts/gates/doc-gates.mjs";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

// specs/archive/repository-anti-corruption §4.12–§4.14 (W1-06): the documentation and repository-shape gates of `pnpm health:check`
// (scripts/gates/README.md). Each rule is mutation-verified here on a small scratch repository, the way
// tests/health-gates-merge-base.test.ts does the numeric ones: the base is clean, one violation is added on a branch, and
// `--base main` must fail with the rule's message. For the counts that may only fall (root strays, .impeccable files)
// the laundering move, rewriting the committed baseline in the same branch, must not help.
const script = fileURLToPath(new URL("../../scripts/check-health-gates.mjs", import.meta.url));
const apiScript = fileURLToPath(new URL("../../scripts/gates/api-snapshot.mjs", import.meta.url));
let repo = "";
const quickBaseline = ".git/molis-health-baseline.json";
let cleanBaseline = "";

const gitAt = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=gates", "-c", "user.email=gates@example.invalid", ...args],
  { cwd: dir, encoding: "utf8", stdio: "pipe" });
const git = (...args: string[]) => gitAt(repo, ...args);
const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); };
const read = (file: string) => readFileSync(path.join(repo, file), "utf8");
const append = (file: string, text: string) => put(file, read(file) + text);
const commit = (message: string) => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); };
// TSA-05. Read the tracked scratch tree that the health CLI passes to its absolute document rules.
function documentProblems(): string {
  const files = git("ls-files", "-z").split("\0").filter(Boolean);
  const contents = new Map(files.map(file => [file, read(file)]));
  return docGateProblems({ files, read: (file: string) => contents.get(file) ?? null }).join("\n");
}

const gate = (...args: string[]) => {
  const run = spawnSync(process.execPath, [script, "--root", repo, ...args], { encoding: "utf8" });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
};

// The fixture's contracts package is a public API too (scripts/gates/api-snapshot.mjs), and that rule runs in the same
// `check-health-gates.mjs`: its snapshots are written with the real script, and a mutation that changes the contracts exports
// refreshes them in the same commit, so the only rule that can fail is the one the case is about.
const refreshApiSnapshots = () => {
  const run = spawnSync(process.execPath, [apiScript, "--update", "--root", repo], { encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
};

// A vendored archive with the records the vendored-provenance rule wants beside it (scripts/gates/vendored-provenance.mjs):
// `<file>.sha256` and `<file>.provenance.json`, written the way tests/vendor-provenance.test.ts and the real ones are.
const vendoredArchive = (file: string, content: string) => {
  const name = path.basename(file);
  const sha256 = createHash("sha256").update(content).digest("hex");
  put(file, content);
  put(`${file}.sha256`, `${sha256}  ${name}\n`);
  put(`${file}.provenance.json`, `${JSON.stringify({
    schema: "fixture-provenance-v1",
    source: { commit: "a".repeat(40), dirty: false },
    artifact: { file: name, bytes: Buffer.byteLength(content), sha256, integrity: `sha512-${createHash("sha512").update(content).digest("base64")}` },
  }, null, 2)}\n`);
};

const lines = (...parts: string[]) => `${parts.join("\n")}\n`;
const descriptor = (name: string) => lines(
  'import type { ContractDescriptor } from "./package.js";',
  `export const ${name}Contract = { contractId: "io.molis.work.platform.${name}.v1", kind: "platform", schemaVersion: 1, maturity: "contract-only", ssot: "docs/guide.md" } as const satisfies ContractDescriptor;`);
const allowlist = (entries: Record<string, string>) => JSON.stringify({ note: "fixture", allowed: entries }, null, 2) + "\n";
const baseAllowed: Record<string, string> = {
  ".gitignore": "ignore rules", ".impeccable": "evidence", "AGENTS.md": "rules", "README.md": "front page", apps: "apps", docs: "docs",
  "package.json": "root manifest", packages: "packages", plugins: "plugins", skills: "skills", specs: "specs", tests: "tests", tooling: "tooling", vendor: "vendored",
};
// `docsJsonBytes` bounds a .json under docs/ (scripts/gates/doc-raw-data.mjs); the base holds one exactly at the limit.
const baseLimits = { file: 200, classLines: 100, classMethods: 30, functionLines: 80, vendoredPrologueSdk: 2, docsJsonBytes: 64 };
const contractsManifest = (subpaths: string[]) => JSON.stringify({ name: "@molis-ai/molis-work-contracts",
  exports: Object.fromEntries([[".", { import: "./dist/index.js" }], ...subpaths.map((subpath) => [`./${subpath}`, { import: `./dist/${subpath}.js` }])]) }, null, 2) + "\n";

before(() => {
  repo = mkdtempSync(path.join(tmpdir(), "molis-doc-gates-"));
  git("init", "-q", "-b", "main");
  put("tooling/gates/limits.json", JSON.stringify(baseLimits, null, 2) + "\n");
  put("tooling/gates/root-allowlist.json", allowlist(baseAllowed));
  put("package.json", JSON.stringify({ name: "fixture", scripts: { build: "tsc", "health:check": "node scripts/check-health-gates.mjs" } }) + "\n");
  put(".gitignore", "dist/\n.impeccable/qa/\n");
  put("leftover.md", "# Leftover\n\nA stray that is already there; a stray file is no documentation either: [gone](missing.md).\n");
  for (const name of ["a", "b", "c"]) put(`outputs/${name}.md`, `# ${name}\n\nA stray folder is not documentation: [gone](missing.md).\n`);
  vendoredArchive("vendor/prologue-sdk/a.tgz", "a");

  put("README.md", "# Fixture\n\nStart with [the guide](docs/guide.md#setup-steps).\n");
  put("AGENTS.md", lines("# Agents", "",
    "Read `docs/guide.md`, then `skills/dev/SKILL.md`. Run `pnpm health:check`. The old test is `tests/old.test.ts`.",
    "Archive per `specs/README.md`. Actions live in `plugins/native/<name>/src/actions.ts`.",
    "A stray folder starts no cited path: `outputs/gone.txt`."));
  put("tests/old.test.ts", "export const old = 1; // A test may still say /Users/someone/notes; the rule reads docs/ only.\n");
  put("docs/guide.md", lines("# Guide", "", "## Setup steps", "",
    "[next](next.md) [anchor](#setup-steps) [up](../README.md#fixture) [dir](../packages/) [encoded](./%E6%96%87.md) [outside](https://example.com/x) [mail](mailto:a@b.c)",
    "", "```", "[inside a fence](nowhere.md)", "```", "", "An inline span `[inside code](nowhere.md)` is not a link either."));
  put("docs/next.md", "# Next\n");
  // None of these is a path on someone's machine: placeholders, a bare /Users/, a home/ folder inside a repository-relative path,
  // a path under ~, a URL whose path has a home segment. A path on a machine outside docs/ is not this rule's either.
  put("docs/paths.md", lines("# Paths", "", "Write `/Users/<name>/` or `/home/$USER/` or `/home/*/`, never a bare `/Users/` with a name after it.",
    "The view is `apps/web/home/view.ts`; notes live in `~/home/notes`; https://example.com/news/home/2026/ is a link."));
  put("docs/design/record.json", `{"a":"${"x".repeat(55)}"}\n`);
  put("docs/文.md", "# 文\n");
  put("docs/reviews/README.md", "# Reviews\n\n- [old](old.md)\n");
  put("docs/reviews/old.md", "# Old review\n");
  put("docs/design/README.md", "# Design\n\n- [one](one/README.md)\n");
  put("docs/design/one/README.md", "# One\n");
  put("docs/archive/old.md", "[gone](missing.md)\n");
  put("skills/dev/SKILL.md", lines("# Dev", "",
    "Call `alpha.run`, `alpha.sub.do` or `alpha.content.receive`; `ui.views` and `services.events` are manifest fields, not ids.",
    "The MCP tool is `molis_work_v1_action_alpha.run__v1`.",
    "Write `specs/{slug}/spec.md`, keep `packages/*/package.json` honest, screenshots land in `.impeccable/qa/review/`.",
    "Build with `pnpm build`; `pnpm --filter x run y` is not read.", "", "```", "`packages/gone.ts` and `alpha.nothing` in a fence", "```"));
  put("plugins/native/alpha/src/actions.ts", lines("declare const define: (id: string) => unknown;",
    'export const run = define("alpha.run");', 'export const sub = define("sub.do");',
    "export const content = (station: string, role: string) => `${station}.content.${role}`;",
    // No fixed segment: the gate must not let this template stand for every two-part id (the real repo has dozens).
    "export const joined = (owner: string, name: string) => `${owner}.${name}`;",
    // Only the owner is fixed (the real repo has `pages.${name}`, `todo.${name}`, `shelf.${recipe}.${optionId}`): such a template
    // would accept every misspelling and every removed id of its owner, so the gate ignores it.
    "export const named = (name: string) => `alpha.${name}`;",
    "export const deeper = (recipe: string, option: string) => `alpha.${recipe}.${option}`;",
    // A fixed segment after the owner: kept, and matched by shape only (the real repo has `feed.sources.${suffix}` and `${kind}.published`).
    "export const source = (suffix: string) => `alpha.sources.${suffix}`;",
    "export const published = (kind: string) => `${kind}.published`;"));

  put("specs/README.md", lines("# 规格书怎么放", "", "## 在做的", "", "- [alpha](alpha/spec.md)：in progress", "",
    "## 现行规范", "", "- [beta](beta/spec.md)：a norm", "", "## 还没做的事", "", "都在 [BACKLOG.md](BACKLOG.md)。"));
  put("specs/alpha/spec.md", "# Alpha\n\n状态：执行中（2026-10-08）。\n");
  put("specs/beta/spec.md", "# Beta\n\n状态：现行规范（2026-10-08）。\n");
  put("specs/archive/old/spec.md", "[gone](../../missing.md)\n");
  put("specs/BACKLOG.md", "# 统一待办清单\n");
  put("specs/backlog/BL-001.md", "| BL-001 | 试用首页 | spec | 待你验收 | next | none | 中 | Codex |\n");
  put("specs/backlog/BL-002.md", "| BL-002 | 做一件事 | spec | 未实现 | next | none | 中 | Codex |\n");

  put("packages/contracts/package.json", contractsManifest(["platform/real", "platform/used", "platform/wired"]));
  put("packages/contracts/src/index.ts", "export {};\n");
  put("packages/contracts/src/platform/real.ts", lines('import type { ContractDescriptor } from "./package.js";', "export interface Real { id: string }",
    'export const realContract = { contractId: "io.molis.work.platform.real.v1", kind: "platform", schemaVersion: 1, maturity: "partial", ssot: "docs/guide.md" } as const satisfies ContractDescriptor;'));
  for (const name of ["used", "wired"]) put(`packages/contracts/src/platform/${name}.ts`, descriptor(name));
  put("apps/host/src/use.ts", lines('import { usedContract } from "@molis-ai/molis-work-contracts/platform/used";', "export const used = usedContract;"));
  put("packages/kernel/package.json", JSON.stringify({ name: "@molis-ai/molis-work-kernel", "molis-work": { contract: "@molis-ai/molis-work-contracts/platform/wired" } }) + "\n");

  for (const file of [".impeccable/review/set-a/1.png", ".impeccable/review/set-a/2.png", ".impeccable/review/set-b/1.png", ".impeccable/review/loose.png",
    ".impeccable/design.json", "docs/design/.impeccable/ref.png"]) put(file, file);
  refreshApiSnapshots();
  git("add", "-A");
  const baseline = gate("--update");
  assert.equal(baseline.code, 0, baseline.out);
  cleanBaseline = read(quickBaseline);
  commit("base");
});
after(() => { if (repo) rmSync(repo, { recursive: true, force: true }); });

// Start a branch from the base, add one change, commit it.
const branch = (name: string, mutate: () => void) => {
  git("checkout", "-q", "-f", "main");
  // Each mutation starts with the quick baseline measured on main.
  put(quickBaseline, cleanBaseline);
  git("clean", "-fdq");
  git("checkout", "-q", "-B", name);
  mutate();
  commit(name);
};

// absolute: a rule with no baseline; ratchet: a count that may only fall, where rewriting the committed baseline must not help.
// `localCheck`: a ratchet whose rewritten baseline still leaves the quick local check red, and why.
type Scenario = { name: string; mutate: () => void; expect: RegExp[]; kind: "absolute" | "cli" | "ratchet"; localCheck?: RegExp[] };
const violations: Scenario[] = [
  // ---- the root allow-list file ----
  { kind: "absolute", name: "an allow-list entry without a reason", mutate: () => put("tooling/gates/root-allowlist.json", allowlist({ ...baseAllowed, "leftover.md": "" })),
    expect: [/root allow-list: tooling\/gates\/root-allowlist\.json: "leftover\.md" needs a reason/] },
  { kind: "absolute", name: "an allow-list entry for something that is not at the root any more", mutate: () => put("tooling/gates/root-allowlist.json", allowlist({ ...baseAllowed, Gone: "old" })),
    expect: [/"Gone" is not at the repository root any more; delete the entry/] },
  { kind: "absolute", name: "an allow-list that is not valid JSON", mutate: () => put("tooling/gates/root-allowlist.json", "<<<<<<< ours\n"),
    expect: [/root-allowlist\.json is not valid JSON/] },

  // ---- root strays (ratchet) ----
  { kind: "ratchet", name: "a new file at the repository root", mutate: () => put("notes.txt", "scratch\n"),
    expect: [/tracked files at the repository root outside the allow-list in notes\.txt 0 → 1/] },
  { kind: "ratchet", name: "a new folder at the repository root", mutate: () => { put("scratch/a.md", "a"); put("scratch/b.md", "b"); },
    expect: [/in scratch 0 → 2/] },
  { kind: "ratchet", name: "more files in a stray folder that is already there", mutate: () => put("outputs/d.md", "d"),
    expect: [/in outputs 3 → 4/] },
  // With no list nothing is a stray, so the document gates read every folder, the stray outputs/ among them.
  { kind: "ratchet", name: "the allow-list deleted to get around the rule", mutate: () => git("rm", "-q", "tooling/gates/root-allowlist.json"),
    expect: [/in \(tooling\/gates\/root-allowlist\.json is missing\) 0 → 1/], localCheck: [/broken link: outputs\/a\.md:\d+: link missing\.md points at outputs\/missing\.md/] },

  // ---- .impeccable (ratchet) ----
  { kind: "ratchet", name: "a new screenshot in an existing review set", mutate: () => put(".impeccable/review/set-a/3.png", "3"),
    expect: [/tracked files under \.impeccable in \.impeccable\/review\/set-a 2 → 3/] },
  { kind: "ratchet", name: "a new review set", mutate: () => put(".impeccable/review/set-c/1.png", "1"),
    expect: [/in \.impeccable\/review\/set-c 0 → 1/] },
  { kind: "ratchet", name: "a new loose file in .impeccable/review", mutate: () => put(".impeccable/review/other.png", "o"),
    expect: [/in \.impeccable\/review 1 → 2/] },
  { kind: "ratchet", name: "a new file in a nested .impeccable folder", mutate: () => put("docs/design/.impeccable/more.png", "m"),
    expect: [/in docs\/design\/\.impeccable 1 → 2/] },
  { kind: "ratchet", name: "a screenshot moved from one set to another (total unchanged)", mutate: () => {
    git("rm", "-q", ".impeccable/review/set-b/1.png");
    put(".impeccable/review/set-a/9.png", "9");
  }, expect: [/in \.impeccable\/review\/set-a 2 → 3/] },

  // ---- raw captures and developer paths in docs/ (no baseline, user 2026-10-18) ----
  { kind: "absolute", name: "a .json under docs/ one byte over docsJsonBytes", mutate: () => put("docs/research/capture.json", `{"a":"${"x".repeat(56)}"}\n`),
    expect: [/raw data in docs: docs\/research\/capture\.json is 65 bytes, over the 64 a \.json under docs\/ may hold/] },
  { kind: "absolute", name: "a developer path in an archived handoff", mutate: () => put("docs/archive/handoff.md", "cd /Users/someone/repo\n"),
    expect: [/raw data in docs: docs\/archive\/handoff\.md:1: \/Users\/someone is a path on a developer's machine/] },
  { kind: "absolute", name: "a /home path inside a .json under docs/", mutate: () => put("docs/design/detector.json", '{"file":"/home/dev/x.css"}\n'),
    expect: [/raw data in docs: docs\/design\/detector\.json:1: \/home\/dev is a path/] },
  { kind: "absolute", name: "a file URL into a home folder", mutate: () => append("docs/guide.md", "\nSee file:///Users/someone/shot.png and HOME=/home/dev.\n"),
    expect: [/docs\/guide\.md:\d+: \/Users\/someone is a path/, /docs\/guide\.md:\d+: \/home\/dev is a path/] },
  { kind: "cli", name: "the docs .json limit loosened", mutate: () => put("tooling/gates/limits.json", JSON.stringify({ ...baseLimits, docsJsonBytes: 1 << 20 }, null, 2) + "\n"),
    expect: [/limit "docsJsonBytes" loosened 64 → 1048576/] },
  { kind: "cli", name: "the docs .json limit removed to switch the rule off", mutate: () => {
    const { docsJsonBytes: _dropped, ...rest } = baseLimits;
    put("tooling/gates/limits.json", JSON.stringify(rest, null, 2) + "\n");
  }, expect: [/limit "docsJsonBytes" removed from tooling\/gates\/limits\.json \(it was 64\)/,
    /raw data in docs: tooling\/gates\/limits\.json has no positive "docsJsonBytes", and docs\/ holds 1 \.json file/] },

  // ---- placeholder contract subpaths (no baseline: the six that existed went in W2-01) ----
  { kind: "absolute", name: "a new descriptor-only, unused contracts subpath", mutate: () => {
    put("packages/contracts/package.json", contractsManifest(["platform/real", "platform/used", "platform/wired", "platform/fresh"]));
    put("packages/contracts/src/platform/fresh.ts", descriptor("fresh"));
    refreshApiSnapshots();
  }, expect: [/contract placeholder: descriptor-only, unused contracts subpath in \.\/platform\/fresh;/] },
  { kind: "absolute", name: "a descriptor-only subpath that lost its last importer", mutate: () => {
    put("apps/host/src/use.ts", "export const used = 1;\n");
  }, expect: [/contract placeholder: .* in \.\/platform\/used;/] },
  { kind: "absolute", name: "a descriptor-only subpath that no package declares as its contract any more", mutate: () => {
    put("packages/kernel/package.json", JSON.stringify({ name: "@molis-ai/molis-work-kernel" }) + "\n");
  }, expect: [/contract placeholder: .* in \.\/platform\/wired;/] },
];

export function testDocumentViolations(partition: 0 | 1) {
  // Every mutation has its own branch from the fixture base.
  for (const [index, scenario] of violations.entries()) {
    if (index % 2 !== partition) continue;
    if (scenario.kind === "absolute") {
      test(scenario.name, () => {
        branch("violation", scenario.mutate);
        const problems = documentProblems();
        for (const pattern of scenario.expect) assert.match(problems, pattern);
      });
      continue;
    }
    test(`${scenario.name} fails against the merge-base${scenario.kind === "ratchet" ? ", and --update does not hide it" : ""}`, () => {
      branch("violation", scenario.mutate);
      const caught = gate("--base", "main");
      assert.equal(caught.code, 1, caught.out);
      for (const pattern of scenario.expect) assert.match(caught.out, pattern);

      if (scenario.kind === "ratchet") {
        const refused = gate("--update", "--base", "main");
        assert.equal(refused.code, 1, refused.out);
        assert.match(refused.out, /Baseline not written/);
        assert.equal(git("status", "--porcelain"), "", "a refused --update leaves baseline.json alone");
      }
      // The laundering move: lift the committed baseline to the head's numbers in the same branch.
      assert.equal(gate("--update").code, 0);
      commit("update baseline");
      if (scenario.kind === "ratchet") {
        const local = gate();
        if (scenario.localCheck) {
          assert.equal(local.code, 1, local.out);
          for (const pattern of scenario.localCheck) assert.match(local.out, pattern);
        } else assert.equal(local.code, 0, local.out);
      }
      const still = gate("--base", "main");
      assert.equal(still.code, 1, still.out);
      for (const pattern of scenario.expect) assert.match(still.out, pattern);
    });
  }
}

const scratch = (name: string, body: () => void) => {
  const dir = mkdtempSync(path.join(tmpdir(), `molis-doc-gates-${name}-`));
  const saved = repo;
  repo = dir;
  try { git("init", "-q", "-b", "main"); body(); } finally { repo = saved; rmSync(dir, { recursive: true, force: true }); }
};
const smallLimits = JSON.stringify({ file: 200, classLines: 100, classMethods: 30, functionLines: 80, vendoredPrologueSdk: 2 }) + "\n";

export { allowlist, append, baseAllowed, branch, commit, contractsManifest, descriptor, gate, git, lines, put, read, refreshApiSnapshots, scratch, smallLimits };
