import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { countFile, countPartitionPathScans, countPartitionProjectIdSql, countPlatformPluginNames, findStringAssertMatchers, pluginIdsOf, SOURCE_COUNT_RULES } from "../scripts/gates/source-counts.mjs";
import { countZeroDualTrack, zeroDualTrackRetiredProblems } from "../scripts/gates/zero-dual-track.mjs";

// Per-file source counts (scripts/gates/source-counts.mjs): plugin names in the platform, partition scans, zero dual track
// and the timing curves. Each rule is mutation-verified on a scratch repository, in the style of
// tests/health-gates-merge-base.test.ts: one violation added on a branch makes `--base main` fail, and `--update` (the
// laundering move) neither hides it nor is accepted when it is given the merge-base. And what the definitions leave out is
// shown to pass. Batch 113-2 deleted the number locks that guarded only form (old names, empty catches and `*_SCRIPT`
// constants in browser programs, direct ellipsis cuts, raw fetch, packed statements) together with their cases here.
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
type Counts = { curveLiterals?: number };
// The fourth element says whether the snippet is a source file (default: a test file).
const definitions: Array<[string, string, Counts, boolean?]> = [
  ["POLISH-33 a curve written out with its numbers, in code, in a style and in a comment", 'const ease = "cubic-bezier(.16, 1, .3, 1)"; const css = `a { transition: opacity 1s cubic-bezier( 0.2,1,.4,1); }`; // cubic-bezier(-.1, 0, 1, 1)', { curveLiterals: 3 }, true],
  ["POLISH-33 the token, the resolver that writes the function from the baseline and a keyword are not literals", 'const css = `a { transition: opacity 1s var(--ease-quint); }`; const made = `cubic-bezier(${numbers.join(", ")})`; const word = "ease-out";', {}, true],
  ["POLISH-33 a curve in a test is outside the source gate", 'const ease = "cubic-bezier(.16, 1, .3, 1)";', {}, false],
];
for (const [name, text, expected, inSource] of definitions) {
  test(`definition: ${name}`, () => {
    const found = countFile("snippet.ts", text, { inSource: inSource ?? false });
    assert.deepEqual(found, { curveLiterals: 0, ...expected });
  });
}

// G1 (specs/plugin-specials-demotion §5.1): plugin names in the platform's sources, the ids read from the plugin directories.
test("44B G1 definition: platform sources count plugin ids, packages, quoted short ids, classes, attributes and files named after a plugin", () => {
  const ids = pluginIdsOf(["plugins/native/goals/package.json", "plugins/content/methods/package.json", "plugins/official-integrations/catalog/package.json", "plugins/native/goals/src/a.ts"]);
  assert.deepEqual(ids, { plugins: ["goals", "methods"], integrations: ["catalog"], uuids: [], hostPermissions: [] });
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
  // §5.9 item 109 (user 2026-12-05): a short id as the element name a page creates is an HTML tag, not a plugin; anywhere else it counts.
  assert.equal(countPlatformPluginNames("apps/workbench/src/d.ts", 'document.createElement("goals"); doc.createElement( \'methods\' ); document.createElementNS(SVG_NS, "goals");', ids), 0);
  assert.equal(countPlatformPluginNames("apps/workbench/src/e.ts", 'q("goals"); el.querySelector("goals"); createElement(kind, "goals"); const tag = "goals"; document.createElement(tag);', ids), 4);
});

// §5.9 item 109 (user 2026-12-05): a permission the Host's own plugin service checks is the platform's word, read from its owner
// file in the same snapshot; a plugin's own permission, type or action id still counts (P-08).
test("44B G1 definition: a Host plugin-service permission, read from its owner file, is not a plugin name", () => {
  const owner = "apps/local-host/src/plugin-service-permissions.ts";
  const files: Record<string, string> = {
    "plugins/native/goals/package.json": "{}",
    "plugins/content/methods/package.json": "{}",
    [owner]: 'export const SERVICE = { list: "goals:list", run: "methods:run" }; const note = "goals";',
  };
  const ids = pluginIdsOf(Object.keys(files), file => files[file]);
  assert.deepEqual(ids.hostPermissions, ["goals:list", "methods:run"]);
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", 'const a = "goals:list"; const b = `methods:run`; const c = \'goals:list\';', ids), 0);
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", 'const a = "goals:read"; const b = "goals:listx"; const c = "goals.list"; const d = "methods:run.x";', ids), 4, "any other permission, type or action id of a plugin");
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", 'const a = "goals:list";', pluginIdsOf(Object.keys(files).filter(file => file !== owner), file => files[file])), 1, "without the owner file nothing is read");
});

// Batch 113 W1-c (user 2026-12-01): a plugin's identity is its plugin_uuid, read from its Manifest, and naming it counts as its id did.
test("44B G1 definition: a plugin's UUID, read from its Manifest, counts wherever platform sources name it", () => {
  const goals = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", pack = "4848c7e1-507f-4622-9885-a525bdb07220", github = "07f1ab23-3499-4e60-b804-8c6150d9c277";
  const adobe = "c5b11601-93ec-42d1-beb8-81e810e673de", box = "a5800eba-d0ac-4438-9cd8-d206aee04a44", stray = "9a07a30c-cc00-432b-aba5-d6939e1392c3";
  const files = {
    "plugins/native/goals/package.json": "{}",
    // A Manifest whose plugin_uuid is a constant imported from another file of the plugin; the plugin ships no language files.
    "plugins/native/goals/src/identity.ts": `export const GOALS_PLUGIN_ID = "${goals}";`,
    "plugins/native/goals/src/manifest.ts": `import { GOALS_PLUGIN_ID } from "./identity.js";\nexport const manifest = { plugin_uuid: GOALS_PLUGIN_ID, name: "Goals" };`,
    "plugins/content/pack/pack-content.json": JSON.stringify({ plugin_uuid: pack }),
    // A service's Manifest in the one integrations package, beside the catalog's own.
    "plugins/official-integrations/catalog/src/services/github/index.ts": `export const githubIntegrationManifest = { plugin_uuid: "${github}", name: "GitHub" };`,
    // A Manifest built per connector by a function: each UUID the table it reads holds counts.
    "plugins/official-integrations/catalog/src/plugin-uuids.ts": `export const UUIDS = { adobe: "${adobe}", box: "${box}" };\nexport function uuidOf(id) { return UUIDS[id]; }`,
    "plugins/official-integrations/catalog/src/index.ts": `import { uuidOf } from "./plugin-uuids.js";\nexport const manifestOf = (id) => ({ plugin_uuid: uuidOf(id), name: id });`,
    // What a language file names as its owner is not where a plugin's identity is declared.
    "plugins/native/goals/locales/zh.json": JSON.stringify({ owner: stray }),
    "plugins/native/goals/manifest.json": "{",
  };
  const ids = pluginIdsOf(Object.keys(files), file => files[file as keyof typeof files]);
  assert.deepEqual(ids.uuids, [github, goals, pack, box, adobe].sort());
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", `const id = "${goals}"; const path = \`/api/plugins/${goals}/x\`; const t = "${goals}.run-updated";`, ids), 3);
  assert.equal(countPlatformPluginNames("apps/local-host/src/a.ts", `const other = "${goals}0"; const another = "0${goals}";`, ids), 0, "a longer hex run is another value");
  assert.equal(countPlatformPluginNames("plugins/native/goals/src/a.ts", `const id = "${goals}";`, ids), 0, "a plugin's own code");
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
  // A plugin name already exists in the base, so growth in a file that has a record is tested as well as in a new file.
  put("plugins/native/demo/package.json", "{\"name\":\"@molis-ai/molis-work-plugin-demo\"}\n");
  put("packages/alpha/src/plugin-named.ts", "export const id = 'io.molis.work.demo';\n");
  // Since batch 109-3 a plugin's SQL has no project_id at all (absolute), so the base has none.
  put("plugins/native/demo/src/store.ts", "export const read = 'SELECT * FROM items WHERE id = ?';\n");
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
  { name: "44B G1 a plugin named in a new platform file", mutate: () => put("packages/alpha/src/wiring.ts", "export const page = '.demo-row';\n"),
    expect: [/plugin names in a platform source in packages\/alpha\/src\/wiring\.ts 0 → 1/] },
  { name: "44B G1 a plugin named once more in a platform file that names it", mutate: () => put("packages/alpha/src/plugin-named.ts", read("packages/alpha/src/plugin-named.ts") + "export const short = \"demo\";\n"),
    expect: [/plugin names in a platform source in packages\/alpha\/src\/plugin-named\.ts 1 → 2/] },
  { name: "UPP G3 a platform loop that lists projects/ in a new file", mutate: () => put("packages/alpha/src/walk.ts", "export const walk = (home: string) => readdirSync(join(home, \"projects\"));\n"),
    expect: [/platform loops over partitions that list projects\/ or iterate listProjects\(\) in packages\/alpha\/src\/walk\.ts 0 → 1/] },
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
      "export const css = `a { transition: opacity 1s var(--ease-quint); }`;",
      "export const made = (numbers: number[]) => `cubic-bezier(${numbers.join(\", \")})`;",
      "export const rows = (home: string) => home;",
      "",
    ].join("\n"));
    // Tests are not read by the source counts.
    put("tests/refuses.test.ts", "export const refused = ['io.molis.work.demo', 'cubic-bezier(.16, 1, .3, 1)', 'dual_instance'];\n");
  });
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
  assert.doesNotMatch(run.out, /Lower than/, "nothing went down either");
});

test("changes that lower the counts, or only move them, pass against the merge-base", () => {
  branch("tidy", () => {
    git("mv", "packages/alpha/src/plugin-named.ts", "packages/alpha/src/plugin-renamed.ts"); // a moved file keeps its record
    put("packages/alpha/src/plugin-renamed.ts", "export const id = 'io.molis.work.other';\n"); // one fewer
  });
  const run = gate("--base", "main");
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /Lower than the merge-base: [^\n]*platformPluginNames/);
  assert.equal(gate("--update", "--base", "main").code, 0, "lowering the baseline with the merge-base given is accepted");
});

test("the report lists each count per file, next to the merge-base's", () => {
  git("checkout", "-q", "-f", "main");
  const text = gate("--report", "--base", "main").out;
  assert.match(text, /Plugin names in platform sources \(G1\): 1 in 1 files/);
  const report = gate("--report", "--json", "--base", "main");
  assert.equal(report.code, 0, report.out);
  const json = JSON.parse(report.stdout);
  assert.deepEqual(json.head.platformPluginNames, { "packages/alpha/src/plugin-named.ts": 1 });
  assert.deepEqual(json.head, json.base);
});

test("PLAT-26 G1 also counts `_`-separated plugin compounds and targeted legacy tokens", () => {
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
