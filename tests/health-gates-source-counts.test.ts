import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error the gate modules are plain .mjs
import { countFile, countNonTsOldNames, countPackedStatements, countPartitionPathScans, countPartitionProjectIdSql, countPlatformPluginNames, findStringAssertMatchers, pluginIdsOf } from "../scripts/gates/source-counts.mjs";
import { SOURCE_COUNT_RULES } from "../scripts/gates/source-counts.mjs";
import { countZeroDualTrack, zeroDualTrackRetiredProblems } from "../scripts/gates/zero-dual-track.mjs";

// specs/archive/repository-anti-corruption §4.13/§4.16 (W1-04): per-file counts of the old names (goalboard, board_id) and of empty
// catch blocks inside browser programs written as string and template literals, which may only fall. The definitions are
// written in scripts/gates/source-counts.mjs. (The empty catch blocks and `as unknown as` casts of real TypeScript code are
// counted by the static checks since W1-09; tests/health-gates-lint.test.ts holds their definitions and mutations.) Here
// each rule is mutation-verified on a scratch repository, in the style of tests/health-gates-merge-base.test.ts: one
// violation added on a branch makes `--base main` fail, and `--update` (the laundering move) neither hides it nor is
// accepted when it is given the merge-base. And what the definitions leave out is shown to pass.
const script = fileURLToPath(new URL("../scripts/check-health-gates.mjs", import.meta.url));
let repo = "";

const gitAt = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=gates", "-c", "user.email=gates@example.invalid", ...args],
  { cwd: dir, encoding: "utf8", stdio: "pipe" });
const git = (...args: string[]) => gitAt(repo, ...args);
const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); };
const read = (file: string) => readFileSync(path.join(repo, file), "utf8");
const commit = (message: string) => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); };
const gate = (...args: string[]) => {
  const run = spawnSync(process.execPath, [script, "--root", repo, ...args], { encoding: "utf8" });
  return { code: run.status, stdout: run.stdout, out: `${run.stdout}${run.stderr}` };
};

// The definitions, one snippet each. Everything the header of source-counts.mjs says is counted, and what it says is not.
type Counts = { emptyCatchesInScripts?: number; oldNames?: number; scriptConstants?: number; directEllipsisCuts?: number; curveLiterals?: number };
// The fourth element says whether the snippet is a source file (default: a test file).
const definitions: Array<[string, string, Counts, boolean?]> = [
  ["an empty catch inside a template-literal browser script", "export const SCRIPT = `try { f(); } catch (e) {}\\n`;", { emptyCatchesInScripts: 1 }, true],
  ["an empty catch in the part of a template after an interpolation", "export const SCRIPT = `${a} try { f(); } catch {} ${b}`;", { emptyCatchesInScripts: 1 }, true],
  ["an empty catch in a string literal", "export const SCRIPT = 'try{f()}catch(_){}';", { emptyCatchesInScripts: 1 }, true],
  ["a commented catch in a template literal", "export const SCRIPT = `try { f(); } catch (e) { /* offline */ }`;", {}, true],
  ["real code and a script in one file: only the script is counted here", "try { f(); } catch {}\nexport const SCRIPT = `try { g(); } catch {}`;", { emptyCatchesInScripts: 1 }, true],
  ["the old product name in any case", "const a = 'GoalBoard'; const b = 'goalboard-v1-demo'; const c = process.env.GOALBOARD_HOME;", { oldNames: 3 }, true],
  ["retired PG-097 platform names", "const a = process.env.MOLIS_JELLY_WHISPER_HELPER; const b = resolveFeedSecurityDirectory();", { oldNames: 2 }, true],
  ["retired CPK-08 capability-pack symbols", "const a = 'molis-coding-method'; const b = 'agent.skills.discover'; const c = 'agent.skills.install'; type D = AgentSkillLibrary | AgentRoleSkillsDeclaration | AgentSkillsCapability; const e = UNREGISTERED_MODEL_CALLS;", { oldNames: 7 }, true],
  ["retired WMD-13 Files plugin id in ordinary source", "export const id = 'io.molis.work.files';", { oldNames: 1 }, true],
  ["board_id in its spellings", "const a = x.board_id; const b = boardId; const c = existing_board_id; const d = listBoardId; const e = BOARD_ID; const f = boardIds;", { oldNames: 6 }, true],
  ["names that merely contain board", "const a = dashboard_id; const b = dashboardId; const c = keyboardId; const d = boardIdentity; const e = DASHBOARD_ID; const f = KEYBOARD_IDS;", {}, true],
  ["BOARD_ID as the tail of an upper-case name", "const a = CONFLICTING_BOARD_ID; const b = BOARD_IDS;", { oldNames: 2 }, true],
  ["goal-board (the kanban class) and GOAL_BOARDS_SCHEMA_SQL are neither of the two counted spellings", "const css = '.goal-board-switch'; export const GOAL_BOARDS_SCHEMA_SQL = 1;", {}, true],
  ["old names are not read in tests", "const a = 'goalboard'; const b = board_id;", {}, false],
  ["a catch in a string is not a script in a test file (a fixture)", "export const fixture = 'try { f(); } catch {}';", {}, false],
  // W4-04: browser programs kept as text in *_SCRIPT constants.
  ["*_SCRIPT constants written as a template, a string, a joined or a wrapped literal", "export const A_SCRIPT = `go();`; const B_SCRIPT = 'go();'; const C_SCRIPT = \"a\" + `b${x}`; const D_SCRIPT = (`go();`) as const;", { scriptConstants: 4 }, true],
  ["a *_SCRIPT read from a bundle, built by a call, or a name without the suffix is not text here", "export const A_SCRIPT = readFileSync(new URL('./a.js', import.meta.url), 'utf8').trim(); const B_SCRIPT = build(); const SCRIPT = `go();`; const A_SCRIPTS = `go();`;", {}, true],
  ["*_SCRIPT constants are not read in tests", "export const A_SCRIPT = `go();`;", {}, false],
  ["BSH-10 direct ellipsis concatenation and template suffixes", 'const a = text.slice(0, 12) + "…"; const b = `${(text["slice"](0, 12))} ... tail`;', { directEllipsisCuts: 2 }, true],
  ["BSH-10 parenthesized ellipsis after a direct slice", 'const a = text.slice(0, 3) + (("…"));', { directEllipsisCuts: 1 }, true],
  ["BSH-10 leading template ellipsis after a direct slice", 'const a = text.slice(0, 3) + ` … ${n}`;', { directEllipsisCuts: 1 }, true],
  ["BSH-10 computed and non-leading ellipses stay outside the direct check", [
    'const a = text.slice(0, 3) + (suffix);',
    'const b = text.slice(0, 3) + `${n}…`;',
    'const c = text.slice(0, 3) + `prefix ${n}…`;',
    'const d = text.slice(0, 3).trim() + ("…");',
  ].join("\n"), {}, true],
  ["BSH-10 ordinary slices, other suffixes, chained calls and quoted source", 'const a = text.slice(0, 12); const b = a + "…"; const c = `${text.slice(0, 12)} words`; const d = text.slice(0, 12).trim() + "…"; const sample = \'text.slice(0, 2) + "…"\';', {}, true],
  ["BSH-10 direct ellipsis in a test fixture is outside the source gate", 'const a = text.slice(0, 12) + "…";', {}, false],
  ["POLISH-33 a curve written out with its numbers, in code, in a style and in a comment", 'const ease = "cubic-bezier(.16, 1, .3, 1)"; const css = `a { transition: opacity 1s cubic-bezier( 0.2,1,.4,1); }`; // cubic-bezier(-.1, 0, 1, 1)', { curveLiterals: 3 }, true],
  ["POLISH-33 the token, the resolver that writes the function from the baseline and a keyword are not literals", 'const css = `a { transition: opacity 1s var(--ease-quint); }`; const made = `cubic-bezier(${numbers.join(", ")})`; const word = "ease-out";', {}, true],
  ["POLISH-33 a curve in a test is outside the source gate", 'const ease = "cubic-bezier(.16, 1, .3, 1)";', {}, false],
];
for (const [name, text, expected, inSource] of definitions) {
  test(`definition: ${name}`, () => {
    const found = countFile("snippet.ts", text, { inSource: inSource ?? false });
    assert.deepEqual(found, { emptyCatchesInScripts: 0, oldNames: 0, scriptConstants: 0, directEllipsisCuts: 0, curveLiterals: 0, ...expected });
  });
}

// G1 (specs/plugin-specials-demotion §5.1): plugin names in the platform's sources, the ids read from the plugin directories.
test("44B G1 definition: platform sources count plugin ids, packages, quoted short ids, classes, attributes and files named after a plugin", () => {
  const ids = pluginIdsOf(["plugins/native/goals/package.json", "plugins/content/methods/package.json", "plugins/official-integrations/catalog/package.json", "plugins/native/goals/src/a.ts"]);
  assert.deepEqual(ids, { plugins: ["goals", "methods"], integrations: ["catalog"] });
  const named = 'import x from "@molis-ai/molis-work-plugin-goals"; const id = "io.molis.work.goals"; q("goals"); const css = ".goals-row [data-goals-id]";';
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", named, ids), 5);
  assert.equal(countPlatformPluginNames("modules/x/src/goals-link.ts", "", ids), 1, "a file named after a plugin");
  assert.equal(countPlatformPluginNames("packages/x/src/a.ts", 'import y from "@molis-ai/molis-work-integration-catalog"; io.molis.work.catalog', ids), 2);
  // Not counted: a plugin's own code, the generated registries, an integration's short id (a platform word), and look-alikes.
  assert.equal(countPlatformPluginNames("plugins/native/goals/src/a.ts", named, ids), 0);
  assert.equal(countPlatformPluginNames("apps/local-host/src/plugin-registry.generated.ts", named, ids), 0);
  assert.equal(countPlatformPluginNames("apps/local-host/src/catalog-commit.ts", 'const kind = "catalog";', ids), 0);
  assert.equal(countPlatformPluginNames("apps/local-host/src/b.ts", 'const b = "subgoals"; const c = ".x.goals-y"; const d = "io.molis.work.goalsx"; const e = "goalsx.read";', ids), 0);
  // P-08 (user 2026-11-24): a plugin's permission, type or action id, and a prefix test on it, name the plugin too.
  assert.equal(countPlatformPluginNames("apps/local-host/src/c.ts", 'const a = "goals:read"; const b = `methods:write`; const c = "goals.goal.v1"; const d = id.startsWith("goals.");', ids), 4);
});

test("UPP G3 path half definition: a platform source counts direct listings of projects/ and loops over listProjects(), nothing else", () => {
  const file = "apps/local-host/src/a.ts";
  assert.equal(countPartitionPathScans(file, 'readdirSync(join(home, "projects")); readdir(projectsDirectory); readdirSync(projects, { withFileTypes: true });'), 3);
  assert.equal(countPartitionPathScans(file, "for (const project of catalog.listProjects()) go(project); catalog.listProjects().forEach(go); x.listProjects().flatMap(f);"), 3);
  // What a partition loop should write, and the person's own list of projects, are not counted.
  assert.equal(countPartitionPathScans(file, "for (const partition of catalog.listPartitions()) open(partitionRoot(home, partition.project_id)); const shown = catalog.listProjects();"), 0);
  assert.equal(countPartitionPathScans(file, 'readdirSync(join(home, "plugin-files")); readdirSync(projectRoot);'), 0, "another directory, or one project's own root");
  assert.equal(countPartitionPathScans("plugins/native/todo/src/a.ts", 'readdirSync(join(home, "projects"));'), 0, "a plugin is not a platform source");
  assert.equal(countPartitionPathScans("modules/projects/src/project-paths.ts", 'readdirSync(projects, { withFileTypes: true });'), 0, "the owner of the partition layout is where it is listed");
  assert.equal(countPartitionPathScans("modules/projects/src/project-catalog.ts", 'readdirSync(projects, { withFileTypes: true });'), 1, "only that one file, not its package");
});

test("UPP G3 SQL half definition: a plugin source counts project_id filters on a bound value and project_id columns, nothing else", () => {
  const file = "plugins/native/todo/src/store.ts";
  assert.equal(countPartitionProjectIdSql(file, "db.prepare('SELECT * FROM todos WHERE project_id = ? AND id = ?'); `DELETE FROM t WHERE project_id IN (?, ?)`; 'WHERE project_id=:project'; 'project_id = @p';"), 4);
  assert.equal(countPartitionProjectIdSql(file, "CREATE TABLE todos (id TEXT PRIMARY KEY, project_id TEXT NOT NULL); CREATE TABLE n (project_id integer);"), 2);
  // A project id the call carries, a value in a row, and SQL on other columns are not counted.
  assert.equal(countPartitionProjectIdSql(file, "const project_id = context.project_id; row.project_id === id; ({ project_id: text }); 'WHERE todo_id = ?'; 'SELECT project_id FROM x';"), 0);
  assert.equal(countPartitionProjectIdSql("apps/local-host/src/a.ts", "'WHERE project_id = ?'"), 0, "the platform's own tables are not a plugin's business SQL");
});

test("UAD-G3 the SQL half is absolute since batch 109-3: one project_id filter or column in a plugin's SQL fails whatever the merge-base says", () => {
  const rule = SOURCE_COUNT_RULES.find(item => item.id === "partitionProjectIdSql");
  assert.ok(rule?.absolute, "partitionProjectIdSql has an absolute check");
  assert.deepEqual(rule.absolute({}), []);
  assert.match(rule.absolute({ "plugins/native/todo/src/store.ts": 1 })[0]!, /^partitionProjectIdSql: plugins\/native\/todo\/src\/store\.ts has 1 project_id filter/u);
});

test("UAD-G2 zero dual track: a retired name fails anywhere in a source, the pending list is empty, and other words are not counted", () => {
  const file = "apps/local-host/src/a.ts";
  assert.equal(countZeroDualTrack(file, "const dual_instance = 1; x.dualInstance; type DualInstance = 1; 'dual-instance'; installOtherHalf(); permissionBound;", "retired"), 6);
  assert.equal(countZeroDualTrack(file, "library.project_rows; rows.artifact_join; 'projects:reach'", "retired"), 3);
  // Longer identifiers that only contain a name, and other words, are not counted.
  assert.equal(countZeroDualTrack(file, "dualInstances; isDualPackaged; dual_instance_x; individual; outside_projects", "retired"), 0);
  // A plugin's Manifest declaring the Home scope counts under retired; the same text on a Host surface does not.
  assert.equal(countZeroDualTrack("plugins/native/todo/src/manifest.ts", 'runtime: { scope: "home" }', "retired"), 1);
  assert.equal(countZeroDualTrack("modules/shelf/src/surface/manifest.ts", 'runtime: { scope: "home" }', "retired"), 0);
  // Batch 109-3 took the personal skeleton, hiding and the Home package road out: their names are retired, and nothing is pending.
  assert.equal(countZeroDualTrack(file, "listHiddenPlugins(); kind: 'project_reach'; import './plugin-scope-entries.js'; HomeInstalledPlugins", "retired"), 4);
  assert.equal(countZeroDualTrack(file, "listHiddenPlugins(); isPersonalPlugin; outsideBuild", "pending"), 0, "a retired name is not pending");
  assert.equal(countZeroDualTrack(file, "project_rows", "pending"), 0, "a retired name is not pending");
  assert.equal(countZeroDualTrack(file, "dual_instance", "pending"), 0, "a retired name is not pending");
  assert.deepEqual(zeroDualTrackRetiredProblems({}), []);
  assert.match(zeroDualTrackRetiredProblems({ [file]: 2 })[0]!, /^zeroDualTrackRetired: apps\/local-host\/src\/a\.ts names a mechanism batch 109-3 deleted 2 times/u);
  const pending = SOURCE_COUNT_RULES.find(item => item.id === "zeroDualTrackPending"), retired = SOURCE_COUNT_RULES.find(item => item.id === "zeroDualTrackRetired");
  assert.ok(retired?.absolute && pending && !pending.absolute, "retired is absolute; pending only falls against the merge-base");
});

before(() => {
  repo = mkdtempSync(path.join(tmpdir(), "molis-health-counts-"));
  gitAt(repo, "init", "-q", "-b", "main");
  put("tooling/gates/limits.json", JSON.stringify({ file: 400, classLines: 300, classMethods: 25, functionLines: 150, vendoredPrologueSdk: 2 }, null, 2) + "\n");
  put("packages/alpha/src/index.ts", "export const alpha = 1;\n");
  // One of everything already exists in the base, so growth in a file that has a record is tested as well as in a new file.
  put("packages/alpha/src/script.ts", "export const SCRIPT = `try { send(); } catch (e) {}`;\n");
  put("packages/alpha/src/named.ts", "export const old = 'GoalBoard';\n");
  put("packages/alpha/src/kept.ts", "export const KEPT_SCRIPT = `keep();`;\n");
  put("packages/alpha/src/ellipses.ts", 'export const a = (s: string) => s.slice(0, 10) + "…";\n');
  put("packages/alpha/src/packed.ts", "export const p1 = 1; export const p2 = 2;\n");
  put("plugins/native/demo/package.json", "{\"name\":\"@molis-ai/molis-work-plugin-demo\"}\n");
  put("packages/alpha/src/plugin-named.ts", "export const id = 'io.molis.work.demo';\n");
  // Since batch 109-3 a plugin's SQL has no project_id at all (absolute), so the base has none.
  put("plugins/native/demo/src/store.ts", "export const read = 'SELECT * FROM items WHERE id = ?';\n");
  // Not violations: look-alike names (and code the static checks, not these counts, look at).
  put("packages/alpha/src/clean.ts", [
    "export const a = () => { try { run(); } catch { /* the file may not exist yet */ } };",
    "export const b = () => { try { run(); } catch (error) { console.warn(error); } };",
    "export const c = (v: object) => v as unknown;", "export const d = (v: object) => v as any as string;",
    "export const e = { dashboard_id: 1, dashboardId: 2, 'goal-board': 3 };", "declare const run: () => void;", ""].join("\n"));
  put("specs/demo/spec.md", "# Demo\n\n状态：进行中\n");
  gitAt(repo, "add", "-A");
  assert.equal(gate("--update").code, 0);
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

type Scenario = { name: string; mutate: () => void; expect: RegExp[] };
const violations: Scenario[] = [
  { name: "an empty catch in a browser script", mutate: () => put("packages/alpha/src/script.ts", read("packages/alpha/src/script.ts") + "export const OTHER = `try { go(); } catch (_) {}`;\n"),
    expect: [/empty catch blocks in a browser script in packages\/alpha\/src\/script\.ts 1 → 2/] },
  { name: "an empty catch in a browser script of a new file", mutate: () => put("packages/alpha/src/script2.ts", "export const S = `try { go(); } catch {}`;\n"),
    expect: [/empty catch blocks in a browser script in packages\/alpha\/src\/script2\.ts 0 → 1/] },
  { name: "the old product name in new code", mutate: () => put("packages/alpha/src/goalboard-home.ts", "export const home = process.env.GOALBOARD_HOME;\n"), expect: [/uses of an old name \(goalboard, board_id\) in packages\/alpha\/src\/goalboard-home\.ts 0 → 1/] },
  { name: "the old product name once more in a file that has it", mutate: () => put("packages/alpha/src/named.ts", read("packages/alpha/src/named.ts") + "export const more = 'goalboard';\n"), expect: [/in packages\/alpha\/src\/named\.ts 1 → 2/] },
  { name: "board_id in new code", mutate: () => put("packages/alpha/src/row.ts", "export interface Row { board_id: string }\n"), expect: [/in packages\/alpha\/src\/row\.ts 0 → 1/] },
  { name: "boardId as a parameter name", mutate: () => put("packages/alpha/src/param.ts", "export const f = (boardId: string) => boardId;\n"), expect: [/in packages\/alpha\/src\/param\.ts 0 → 2/] },
  { name: "a browser program kept as text in a new file", mutate: () => put("packages/alpha/src/page.ts", "export const PAGE_SCRIPT = `render();`;\n"),
    expect: [/browser programs kept as text in a \*_SCRIPT constant in packages\/alpha\/src\/page\.ts 0 → 1/] },
  { name: "a second browser program kept as text in a file that has one", mutate: () => put("packages/alpha/src/kept.ts", read("packages/alpha/src/kept.ts") + "export const MORE_SCRIPT = 'more();';\n"),
    expect: [/browser programs kept as text in a \*_SCRIPT constant in packages\/alpha\/src\/kept\.ts 1 → 2/] },
  { name: "BSH-10 a new direct ellipsis cut", mutate: () => put("packages/alpha/src/new-cut.ts", 'export const cut = (s: string) => s.slice(0, 4) + "...";\n'),
    expect: [/direct ellipsis cuts in packages\/alpha\/src\/new-cut\.ts 0 → 1/] },
  { name: "BSH-10 a second direct ellipsis cut in a file with one", mutate: () => put("packages/alpha/src/ellipses.ts", read("packages/alpha/src/ellipses.ts") + "export const b = (s: string) => `${s.slice(0, 8)}…`;\n"),
    expect: [/direct ellipsis cuts in packages\/alpha\/src\/ellipses\.ts 1 → 2/] },
  { name: "BSH-10 parenthesized ellipsis in a new file", mutate: () => put("packages/alpha/src/parenthesized-cut.ts", 'export const cut = (s: string) => s.slice(0, 3) + ("…");\n'),
    expect: [/direct ellipsis cuts in packages\/alpha\/src\/parenthesized-cut\.ts 0 → 1/] },
  { name: "BSH-10 leading template ellipsis in a file with one", mutate: () => put("packages/alpha/src/ellipses.ts", read("packages/alpha/src/ellipses.ts") + 'export const b = (s: string, n: number) => s.slice(0, 3) + `… ${n}`;\n'),
    expect: [/direct ellipsis cuts in packages\/alpha\/src\/ellipses\.ts 1 → 2/] },
  { name: "BoardId as the tail of a longer name", mutate: () => put("packages/alpha/src/tail.ts", "export type ExistingBoardId = string;\n"), expect: [/in packages\/alpha\/src\/tail\.ts 0 → 1/] },
  { name: "44B G1 a plugin named in a new platform file", mutate: () => put("packages/alpha/src/wiring.ts", "export const page = '.demo-row';\n"),
    expect: [/plugin names in a platform source in packages\/alpha\/src\/wiring\.ts 0 → 1/] },
  { name: "44B G1 a plugin named once more in a platform file that names it", mutate: () => put("packages/alpha/src/plugin-named.ts", read("packages/alpha/src/plugin-named.ts") + "export const short = \"demo\";\n"),
    expect: [/plugin names in a platform source in packages\/alpha\/src\/plugin-named\.ts 1 → 2/] },
  { name: "UPP G3 a platform loop that lists projects/ in a new file", mutate: () => put("packages/alpha/src/walk.ts", "export const walk = (home: string) => readdirSync(join(home, \"projects\"));\n"),
    expect: [/platform loops over partitions that list projects\/ or iterate listProjects\(\) in packages\/alpha\/src\/walk\.ts 0 → 1/] },
  { name: "Batch 100-2 packed sibling statements in a new file", mutate: () => put("packages/alpha/src/new-packed.ts", "export function f() { const a = 1; return a; }\n"), expect: [/multiple sibling statements on one line in packages\/alpha\/src\/new-packed\.ts 0 → 1/] },
  { name: "Batch 100-2 another packed sibling statement in an existing file", mutate: () => put("packages/alpha/src/packed.ts", read("packages/alpha/src/packed.ts") + "export const p3 = 3; export const p4 = 4;\n"), expect: [/multiple sibling statements on one line in packages\/alpha\/src\/packed\.ts 1 → 2/] },
  { name: "PG-097 retired name in Rust source", mutate: () => put("apps/desktop/adapters/tauri/src/probe.rs", 'const ENV: &str = "MOLIS_JELLY_WHISPER";\n'), expect: [/uses of an old name \(goalboard, board_id\) in apps\/desktop\/adapters\/tauri\/src\/probe\.rs 0 → 1/] },
  { name: "PG-097 retired name in Swift source", mutate: () => put("apps/local-host/native/materials/Probe.swift", 'let dir = "resolveFeedSecurityDirectory"\n'), expect: [/in apps\/local-host\/native\/materials\/Probe\.swift 0 → 1/] },
  { name: "PG-097 GoalBoard backflow in shell installer", mutate: () => put("scripts/install-macos-app.sh", 'APP="GoalBoard.app"\n'), expect: [/in scripts\/install-macos-app\.sh 0 → 1/] },
  { name: "PG-097 retired name in workflow YAML and Makefile", mutate: () => {
    put(".github/workflows/probe.yml", "env:\n  MOLIS_JELLY_MODE: on\n");
    put("Makefile", "all:\n\techo resolveFeedSecurityDirectory\n");
  }, expect: [/in \.github\/workflows\/probe\.yml 0 → 1/, /in Makefile 0 → 1/] },
  { name: "CPK-08 deleted symbol and skill-selection.ts backflow", mutate: () => {
    put("packages/alpha/src/cpk.ts", "export const name = 'molis-coding-method';\n");
    put("packages/alpha/src/skill-selection.ts", "export const pick = 1;\n");
  }, expect: [/in packages\/alpha\/src\/cpk\.ts 0 → 1/, /in packages\/alpha\/src\/skill-selection\.ts 0 → 1/] },
  { name: "WMD-13 retired Files plugin id and directory backflow", mutate: () => {
    put("apps/workbench/src/files-ref.ts", "export const id = 'io.molis.work.files';\n");
    put("plugins/native/files/package.json", '{"name":"@molis-ai/molis-work-plugin-files"}\n');
  }, expect: [/in apps\/workbench\/src\/files-ref\.ts 0 → 1/, /in plugins\/native\/files\/package\.json 0 → 1/] },
];

for (const scenario of violations) {
  test(`${scenario.name} fails against the merge-base, and --update does not hide it`, () => {
    branch("violation", scenario.mutate);
    const caught = gate("--base", "main");
    assert.equal(caught.code, 1, caught.out);
    for (const pattern of scenario.expect) assert.match(caught.out, pattern);

    // The laundering move: lift the committed baseline to the head's numbers in the same branch.
    const refused = gate("--update", "--base", "main");
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /Baseline not written/);
    assert.equal(git("status", "--porcelain"), "", "a refused --update leaves baseline.json alone");
    assert.equal(gate("--update").code, 0);
    commit("update baseline");
    assert.equal(gate().code, 0, "the local check against the committed baseline is satisfied by the rewrite");
    const still = gate("--base", "main");
    assert.equal(still.code, 1, still.out);
    for (const pattern of scenario.expect) assert.match(still.out, pattern);
  });
}

test("POLISH-33 a timing curve written out in new code fails against the merge-base, with --update and alone: the count is absolutely zero", () => {
  branch("curve", () => {
    put("packages/alpha/src/move.ts", 'export const EASE = "cubic-bezier(.16, 1, .3, 1)";\n');
    // The token, and a curve a test writes to check one, are not literals of the product's sources.
    put("packages/alpha/src/token.ts", "export const css = `a { transition: opacity 1s var(--ease-quint); }`;\n");
    put("tests/curve.test.ts", 'export const expected = "cubic-bezier(.22, 1, .36, 1)";\n');
  });
  const said = /curveLiterals: packages\/alpha\/src\/move\.ts writes 1 cubic-bezier literal; the curves are written only in packages\/design-system\/resources\//;
  for (const args of [["--base", "main"], ["--update", "--base", "main"], ["--update"], []]) {
    const run = gate(...args);
    assert.equal(run.code, 1, `${args.join(" ")}: ${run.out}`);
    assert.match(run.out, said, args.join(" "));
    assert.doesNotMatch(run.out, /token\.ts|curve\.test\.ts/, args.join(" "));
  }
  assert.equal(git("status", "--porcelain"), "", "a refused --update leaves baseline.json alone");
});

test("UAD-G2 UAD-G3 a retired dual-track name and a project_id in a plugin's SQL fail with --base, with --update and alone: both are absolutely zero", () => {
  branch("absolute-g2-g3", () => {
    put("packages/alpha/src/half.ts", "export const mark = { dual_instance: true };\n");
    put("plugins/native/demo/src/notes.ts", "export const ddl = 'CREATE TABLE notes (id TEXT, project_id TEXT NOT NULL)';\n");
    put("plugins/native/demo/src/store.ts", read("plugins/native/demo/src/store.ts") + "export const drop = 'DELETE FROM items WHERE project_id = ?';\n");
    // A test may name what it proves is gone.
    put("tests/half.test.ts", "export const gone = 'dual_instance';\n");
  });
  const said = [/zeroDualTrackRetired: packages\/alpha\/src\/half\.ts names a mechanism batch 109-3 deleted 1 time/,
    /partitionProjectIdSql: plugins\/native\/demo\/src\/notes\.ts has 1 project_id filter or column/,
    /partitionProjectIdSql: plugins\/native\/demo\/src\/store\.ts has 1 project_id filter or column/];
  for (const args of [["--base", "main"], ["--update", "--base", "main"], ["--update"], []]) {
    const run = gate(...args);
    assert.equal(run.code, 1, `${args.join(" ")}: ${run.out}`);
    for (const pattern of said) assert.match(run.out, pattern, args.join(" "));
    assert.doesNotMatch(run.out, /half\.test\.ts/, args.join(" "));
  }
  assert.equal(git("status", "--porcelain"), "", "a refused --update leaves baseline.json alone");
});

test("what the definitions leave out passes against the merge-base", () => {
  branch("allowed", () => {
    put("packages/alpha/src/ok.ts", [
      "declare const run: () => void;",
      "declare const value: object;",
      "export const a = () => { try { run(); } catch { /* the file may not exist yet */ } };",
      "export const b = () => { try { run(); } catch (error) { throw new Error(String(error)); } };",
      "export const c = () => Promise.resolve().catch(() => {});",
      "export const d = value as unknown;",
      "export const e = value as any as string;",
      "export const f = { dashboard_id: 1, dashboardId: 2, keyboardId: 3, 'goal-board': 4, GOAL_BOARDS_SCHEMA_SQL: 5 };",
      "export const text = 'value as unknown as string';",
      "export const cut = (s: string) => s.slice(0, 4);",
      "export const loop = () => { for (let i = 0; i < 3; i++) run(); };",
      "// try { run(); } catch {}",
      "",
    ].join("\n"));
    // Old names and packed statements are not read in tests.
    put("tests/refuses.test.ts", "export const refused = ['goalboard', 'board_id', 'GoalBoard']; const x = 1; const y = 2;\n");
    put("tests/fixtures/refuses.ts", "export const refused = ['goalboard', 'board_id'];\n");
  });
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
  assert.doesNotMatch(run.out, /Lower than/, "nothing went down either");
});

test("WMD-13 and PG-097 definition: retired io.molis.work.files and non-TS helpers behave as documented", () => {
  assert.equal(countFile("apps/local-host/src/host-plugin-ids.ts", 'export const IDS = new Set(["io.molis.work.files"]);\n', { inSource: true }).oldNames, 1);
  assert.equal(countFile("packages/design-system/src/primitives/catalog-skill-selection.ts", "export const ok = 1;\n", { inSource: true }).oldNames, 0);
  assert.equal(countFile("packages/design-system/src/primitives/catalog-skill-selection.mts", "export const ok = 1;\n", { inSource: true }).oldNames, 0);
  assert.equal(countFile("packages/alpha/src/skill-selection.ts", "export const bad = 1;\n", { inSource: true }).oldNames, 1);
  assert.equal(countFile("packages/alpha/src/skill-selection.mts", "export const bad = 1;\n", { inSource: true }).oldNames, 1);
  // Leading word boundaries prevent false matches on prefixed identifiers while still catching quoted literals.
  assert.equal(countFile("packages/alpha/src/quoted.ts", 'const a = "io.molis.work.files"; const b = "agent.skills.discover"; const c = \'agent.skills.install\';\n', { inSource: true }).oldNames, 3);
  assert.equal(countFile("packages/alpha/src/prefixed.ts", 'const a = "studio.molis.work.files"; const b = "my_agent.skills.discover"; const c = "xagent.skills.install";\n', { inSource: true }).oldNames, 0);
  assert.equal(countNonTsOldNames("apps/desktop/adapters/tauri/src/main.rs", "const OLD: &str = \"GoalBoard\";\n"), 1);
  assert.equal(countNonTsOldNames("packages/alpha/src/contest/run.sh", "echo GoalBoard\n"), 1);
  assert.equal(countNonTsOldNames("packages/alpha/src/distribution/Makefile", "all:\n\techo MOLIS_JELLY_X\n"), 1);
  assert.equal(countNonTsOldNames("pnpm-lock.yaml", "goalboard MOLIS_JELLY_X\n"), 0);
  assert.equal(countNonTsOldNames("docs/history.yaml", "goalboard MOLIS_JELLY_X\n"), 0);
  assert.equal(countNonTsOldNames("specs/demo/sample.yml", "goalboard MOLIS_JELLY_X\n"), 0);
  // Nested tests/test/dist/node_modules directories are excluded at any depth.
  assert.equal(countNonTsOldNames("tests/fixture.sh", "echo GoalBoard\n"), 0);
  assert.equal(countNonTsOldNames("packages/alpha/tests/fixture.rs", "const X: &str = \"GoalBoard\";\n"), 0);
  assert.equal(countNonTsOldNames("packages/alpha/test/fixture.sh", "echo MOLIS_JELLY_X\n"), 0);
  assert.equal(countNonTsOldNames("apps/local-host/dist/bundle.sh", "echo GoalBoard\n"), 0);
  assert.equal(countNonTsOldNames("packages/alpha/node_modules/dep/Makefile", "all:\n\techo GoalBoard\n"), 0);
  assert.equal(countNonTsOldNames("plugins/native/files/src/index.ts", "export const x = 1;\n"), 1);
});

test("Batch 100-2 definition: packedStatements counts sibling statements on the same line across blocks", () => {
  assert.equal(countPackedStatements("a.ts", "const a = 1;\nconst b = 2;\n"), 0);
  assert.equal(countPackedStatements("b.ts", "const a = 1; const b = 2;\n"), 1);
  assert.equal(countPackedStatements("c.ts", "function f(x: number) { if (x) { return 1; } return 2; }\n"), 1);
  assert.equal(countPackedStatements("d.ts", "function f(x: number) {\n  try { return x; } catch { return 0; }\n}\n"), 0);
  assert.equal(countPackedStatements("e.ts", "function f(x: number) {\n  switch (x) {\n    case 1: const a = 1; return a;\n    default: return 0;\n  }\n}\n"), 1);
  assert.equal(countPackedStatements("f.ts", "for (let i = 0; i < 10; i++) {\n  console.log(i);\n}\n"), 0);
});

test("changes that lower the counts, or only move them, pass against the merge-base", () => {
  branch("tidy", () => {
    git("mv", "packages/alpha/src/script.ts", "packages/alpha/src/script-renamed.ts"); // a moved file keeps its record
    put("packages/alpha/src/script-renamed.ts", "export const SCRIPT = `try { send(); } catch (e) { console.warn(e); }`;\n"); // one fewer
    put("packages/alpha/src/named.ts", "export const old = 'Molis Work';\n"); // one fewer
    put("packages/alpha/src/ellipses.ts", "export const a = (s: string) => s;\n");
    // The program moves into TypeScript that a bundle is built from; the constant reads the bundle.
    put("packages/alpha/package.json", JSON.stringify({ name: "@test/alpha", scripts: { build: "tsc && esbuild src/browser/kept.ts --bundle --outfile=dist/kept-client.js" } }));
    put("packages/alpha/src/browser/kept.ts", "declare const keep: () => void;\nkeep();\n");
    put("packages/alpha/src/kept.ts", "import { readFileSync } from 'node:fs';\nexport const KEPT_SCRIPT = readFileSync(new URL('./kept-client.js', import.meta.url), 'utf8');\n");
  });
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /Lower than the merge-base: emptyCatchesInScripts, oldNames, scriptConstants/);
  assert.match(run.out, /Lower than the merge-base: [^\n]*directEllipsisCuts/);
  assert.equal(gate("--update", "--base", "main").code, 0, "lowering the baseline with the merge-base given is accepted");
});

test("the report lists each count per file, next to the merge-base's", () => {
  git("checkout", "-q", "-f", "main");
  const text = gate("--report", "--base", "main").out;
  assert.match(text, /Empty catch blocks \(browser scripts in string and template literals\): 1 in 1 files/);
  assert.match(text, /Old names \(goalboard, board_id\) in sources: 1 in 1 files/);
  const report = gate("--report", "--json", "--base", "main");
  assert.equal(report.code, 0, report.out);
  const json = JSON.parse(report.stdout);
  assert.deepEqual(json.head.emptyCatchesInScripts, { "packages/alpha/src/script.ts": 1 });
  assert.deepEqual(json.head.oldNames, { "packages/alpha/src/named.ts": 1 });
  assert.deepEqual(json.head.scriptConstants, { "packages/alpha/src/kept.ts": 1 });
  assert.deepEqual(json.head.directEllipsisCuts, { "packages/alpha/src/ellipses.ts": 1 });
  assert.deepEqual(json.head, json.base);
});

// 44C (user 2026-11-25): G1's count is unchanged, and every platform source it finds has one row in the named-exception list; the
// list and the disk agree both ways.
test("44C PSD-02 G1 named exceptions: an unlisted file, a stale row, a wrong count and a bad row each fail; the real list matches the tree", async () => {
  // @ts-expect-error the gate modules are plain .mjs
  const { pluginNameExceptionProblems, sameWordExceptionFiles, PLUGIN_NAME_EXCEPTIONS_FILE } = await import("../scripts/gates/plugin-name-exceptions.mjs");
  const row = { count: 2, kind: "same-word", reason: "`form` 是 HTML 表单元素，不是同名插件", decided: "2026-11-25" };
  const snapshot = (files: Record<string, unknown> | null) => ({ read: (file: string) => file === PLUGIN_NAME_EXCEPTIONS_FILE && files ? JSON.stringify({ files }) : null });
  assert.deepEqual(pluginNameExceptionProblems(snapshot({ "a.ts": row }), { "a.ts": 2 }, { required: true }), []);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": row }), { "a.ts": 2, "b.ts": 1 }, { required: true }).join("\n"), /b\.ts names a plugin 1 time and has no row/);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": row }), {}, { required: true }).join("\n"), /a\.ts: the file names no plugin any more/);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": row }), { "a.ts": 1 }, { required: true }).join("\n"), /"count" is 2 but the file measures 1/);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": { ...row, kind: "because" } }), { "a.ts": 2 }, { required: true }).join("\n"), /"kind" must be one of/);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": { ...row, kind: "batches-106-109" } }), { "a.ts": 2 }, { required: true }).join("\n"), /"kind" must be one of/);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": { ...row, kind: "upgrade-step" } }), { "a.ts": 2 }, { required: true }).join("\n"), /"kind" must be one of/);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": { ...row, reason: "ok" } }), { "a.ts": 2 }, { required: true }).join("\n"), /"reason" needs/);
  assert.match(pluginNameExceptionProblems(snapshot({ "a.ts": { ...row, decided: "today" } }), { "a.ts": 2 }, { required: true }).join("\n"), /"decided" is the date/);
  assert.match(pluginNameExceptionProblems(snapshot({ "b.ts": row, "a.ts": row }), { "a.ts": 2, "b.ts": 2 }, { required: true }).join("\n"), /sorted order/);
  assert.match(pluginNameExceptionProblems(snapshot(null), { "a.ts": 2 }, { required: true }).join("\n"), /is missing/);
  assert.deepEqual(pluginNameExceptionProblems(snapshot(null), { "a.ts": 2 }, { required: false }), []);
  assert.deepEqual(pluginNameExceptionProblems(snapshot(null), {}, { required: true }), [], "a tree with no plugin name needs no list");
  // User 2026-11-28 (batch 109): only `same-word` rows leave the merge-base growth check; their count is pinned by the row instead.
  assert.deepEqual([...sameWordExceptionFiles(snapshot({ "a.ts": row, "b.ts": { ...row, kind: "vendor-name" } }))], ["a.ts"]);
  assert.deepEqual([...sameWordExceptionFiles(snapshot(null))], [], "no list exempts nothing");

  // The real list against the real tree, counted the way the gate counts.
  const root = fileURLToPath(new URL("../", import.meta.url));
  // @ts-expect-error the gate modules are plain .mjs
  const { isSource } = await import("../scripts/gates/giant-units.mjs");
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 1e8 }).trim().split("\n");
  const present = files.filter(file => { try { readFileSync(path.join(root, file)); return true; } catch { return false; } });
  const ids = pluginIdsOf(present), counts: Record<string, number> = {};
  for (const file of present) {
    if (!isSource(file)) continue;
    const count = countPlatformPluginNames(file, readFileSync(path.join(root, file), "utf8"), ids);
    if (count) counts[file] = count;
  }
  const real = { read: (file: string) => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } } };
  assert.deepEqual(pluginNameExceptionProblems(real, counts, { required: true }), []);

  // PR #2 PLAT-26: G1 also catches `_`-separated plugin compounds and targeted legacy tokens.
  const sampleIds = { plugins: ["pages", "goals", "feed", "inbox"], integrations: [] };
  assert.equal(countPlatformPluginNames("packages/contracts/src/a.ts", 'const k = "pages_document";', sampleIds), 1);
  assert.equal(countPlatformPluginNames("packages/contracts/src/a.ts", 'const a = "goal_id"; const b = "goal_ids"; const c = "feed_item"; const d = "inbox_entry";', sampleIds), 4);
  assert.equal(countPlatformPluginNames("packages/plugin-sdk/src/a.ts", 'x.replaceAll("<UNTRUSTED_FEED_ITEM_DATA>", "")', sampleIds), 1);
});

test("F-TEST-03 testAssertMatcherProblems forbids 2-arg string/undefined assert.throws and assert.rejects in tests/**", () => {
  const file = "tests/example.test.ts";
  assert.equal(findStringAssertMatchers(file, 'assert.throws(() => f(), "should fail");').length, 1);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), `bad ${x}`);").length, 1);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), "a" + b);').length, 1);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), undefined);").length, 1);
  assert.equal(findStringAssertMatchers(file, "assert.throws(() => f(), JSON.stringify(x));").length, 1);
  assert.equal(findStringAssertMatchers(file, 'assert.throws(() => f(), /bad/, "should fail");').length, 0);
  assert.equal(findStringAssertMatchers(file, 'await assert.rejects(p(), { code: "ENOENT" }, "missing");').length, 0);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p(), (err: unknown) => err instanceof Error, label);").length, 0);
  assert.equal(findStringAssertMatchers(file, "await assert.rejects(p());").length, 0);
  assert.equal(findStringAssertMatchers("packages/alpha/src/index.ts", 'assert.throws(() => f(), "not a test file");').length, 0);
  branch("bad-assert-matcher", () => {
    put("tests/bad-matcher.test.ts", 'import assert from "node:assert/strict";\nassert.throws(() => { throw new Error("x"); }, "forgot matcher");\n');
  });
  const bad = gate("--base", "main");
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /tests\/bad-matcher\.test\.ts:2: assert\.throws\(\) with 2 arguments passes a string or undefined as validateError/);
});
