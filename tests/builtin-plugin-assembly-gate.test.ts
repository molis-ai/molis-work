import assert from "node:assert/strict";
import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MolisWorkLocalHost, PLATFORM_PLUGIN_REGISTRATIONS, molisWorkHostProjectReference, openHomePluginStore } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseImports } from "../scripts/test-imports/parse.mjs";
import { BUILTIN_PLUGIN_CATALOG, HOST_FRAMED_SURFACES } from "@molis-ai/molis-work-app-workbench";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

/**
 * Built-in plugins reach the product one way: a supervisor starts them from their registration's `runtime` (the Home) or
 * `project_runtime` (each project, PG-067), and they get install records, upgrade checks, crash recovery and per-install
 * private storage. A new built-in plugin is its own package plus those declarations; there is no second path (AGENTS.md).
 *
 * Two plugins are still wired by hand at build time (a `registerProvider(...)` in the Host, Host files named after them), and
 * only because the user approved them as exceptions: APPROVED_BUILD_TIME_EXCEPTIONS below, each with where the decision is
 * written (W6-01, BL-377). Any other catalog entry that no supervisor starts fails here. An exception leaves when its plugin is
 * redone on the Plugin Runtime; none joins.
 *
 * The lists match the disk exactly, both ways: a name that is no longer there has to leave the list, and a plugin the
 * Runtime starts has to be on the Runtime list (specs/archive/repository-anti-corruption W1-05). The numbers that cannot be gamed
 * by editing this file (plugin-named Host files, registerProvider lines, hybrid plugins, names of a plugin outside its
 * package) are compared with the merge-base by `pnpm health:check` (scripts/gates/assembly.mjs).
 */
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Each project's registrations that declare `project_runtime`, read from the generated platform registry (PG-067). */
const PROJECT_RUNTIME_ENTRIES = PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => entry.project_runtime);

/**
 * The workbench files that read the list of shipped plugins directly. Everything else reads the registration it needs through them
 * (`manifestFor`, `builtinPluginDirectory`, the runtime directory), so what a page knows about plugins is what is installed, shipped or not.
 * `plugin-workbench.ts` and `stage-renderers.ts` are the trust boundary of in-page code (scripts/check-package-boundaries.mjs): only a
 * shipped package's renderer runs in the page itself.
 */
const SHIPPED_LIST_READERS = ["host-surfaces.ts", "plugin-catalog.ts", "plugin-workbench.ts", "stage-renderers.ts"];

test("PSD-04 the list of shipped plugins is read by four workbench files and no other", async () => {
  const root = join(repoRoot, "apps", "workbench", "src"), readers: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name === "builtin-plugins.ts") continue;
    const path = join(entry.parentPath, entry.name);
    // The package's own index hands the list to the tests and the Host's checks; it does not read it.
    if (/\bBUILTIN_PLUGIN_CATALOG\b/u.test(await readFile(path, "utf8")) && path !== join(root, "index.ts")) readers.push(path.slice(root.length + 1));
  }
  assert.deepEqual(readers.sort(), SHIPPED_LIST_READERS);
  for (const dir of ["apps/local-host/src", "apps/desktop/src", "packages/ui-host/src"]) {
    for (const entry of await readdir(join(repoRoot, dir), { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".ts")) assert.doesNotMatch(await readFile(join(entry.parentPath, entry.name), "utf8"), /\bBUILTIN_PLUGIN_CATALOG\b/u, `${dir}/${entry.name}`);
    }
  }
});

/** Started by `createPluginPlatform` in each project: the declared project instances, and nothing written by hand (BL-616). */
const RUNTIME_ASSEMBLED: ReadonlyMap<string, string> = new Map(
  PROJECT_RUNTIME_ENTRIES.map(entry => [entry.project_plugin_id, entry.project_runtime!.package_name] as const));

const HOME_RUNTIME_ENTRIES = BUILTIN_PLUGIN_CATALOG.filter(entry => entry.manifest.runtime?.scope === "home");
const HOME_RUNTIME_IDS = new Set(HOME_RUNTIME_ENTRIES.map(entry => entry.project_plugin_id));

/**
 * Built-in plugins assembled by hand at build time, each with the decision that keeps it, the user's date and the open BACKLOG
 * row that redoes it (RAC-2650). None: the old Alchemist, the last one, was deleted in 44B (decision 66, D2), so every built-in
 * plugin is started by a supervisor (PSD-02).
 */
const APPROVED_BUILD_TIME_EXCEPTIONS: ReadonlyMap<string, string> = new Map();

/**
 * `apps/local-host/src/<name>-native-plugin-http.ts` files that exist, each with why it is there (RAC-2651). One named for a
 * built-in plugin belongs to an approved build-time exception (RAC-2811). None since 44B.
 */
const NATIVE_PLUGIN_HTTP_FILES: ReadonlyMap<string, string> = new Map();

test("RAC-2650 every built-in catalog entry is started by a supervisor or is the build-time exception the user approved", async () => {
  const buildTime = BUILTIN_PLUGIN_CATALOG.map(entry => entry.project_plugin_id as string)
    .filter(id => !RUNTIME_ASSEMBLED.has(id) && !HOME_RUNTIME_IDS.has(id)).sort();
  assert.deepEqual(buildTime, [...APPROVED_BUILD_TIME_EXCEPTIONS.keys()].sort(),
    `New built-in plugins must be started by the Plugin Runtime (declare runtime or project_runtime in the plugin's registration); only the approved exceptions are assembled at build time. Assembled at build time: ${buildTime.join(", ")}`);
  for (const [id, why] of APPROVED_BUILD_TIME_EXCEPTIONS) {
    assert.match(why, /\buser 20\d\d-\d\d-\d\d\b/, `${id}: the exception names the user's decision and its date`);
    const row = /\bBL-(?:\d+|[a-z][a-z0-9-]*)\b/.exec(why)?.[0];
    assert.ok(row, `${id}: the exception names the BACKLOG row that redoes it`);
    // CCR-08: the open item lives in its independent record, and a deleted record still fails.
    const backlog = await readFile(join(repoRoot, "specs/backlog", `${row}.md`), "utf8");
    assert.match(backlog, new RegExp(`^\\| ${row} \\|`, "m"),
      `${id}: ${row} has to be open in specs/backlog/; once it is done the plugin runs on the Runtime and leaves APPROVED_BUILD_TIME_EXCEPTIONS`);
  }
});

test("a plugin listed as Runtime-assembled really is started by the supervisor", async () => {
  // RAC-2530 (BL-616) made Files a declared project instance like the others; batch 06 retired it (its snapshots, selections and
  // reading position are the platform's materials service now), so no registration of any kind names it any more.
  assert.equal(BUILTIN_PLUGIN_CATALOG.some(entry => entry.project_plugin_id === "files" || entry.manifest.plugin_uuid === "4d58cf59-d69d-4fb8-8bfe-246a66520f93"), false,
    "the retired Files plugin is not registered");
  // A declared project instance is the factory its package ships, under the registration's own Manifest.
  for (const entry of PROJECT_RUNTIME_ENTRIES) {
    const declaration = entry.project_runtime!;
    const module = await import(declaration.package_name);
    assert.equal(module[declaration.factory_export], declaration.create, `${entry.project_plugin_id}: ${declaration.factory_export} is what the package exports`);
    assert.deepEqual(declaration.create().manifest, entry.manifest, `${entry.project_plugin_id}: its project instance runs the registration's Manifest`);
  }
  const overlap = [...RUNTIME_ASSEMBLED.keys(), ...HOME_RUNTIME_IDS].filter(id => APPROVED_BUILD_TIME_EXCEPTIONS.has(id));
  assert.deepEqual(overlap, [], "an id cannot be on both lists");
});

test("no new <plugin>-native-plugin-http.ts route file appears in the Host", async () => {
  const files = await readdir(join(repoRoot, "apps/local-host/src"));
  const names = files
    .filter(name => name.endsWith("-native-plugin-http.ts"))
    .map(name => name.slice(0, -"-native-plugin-http.ts".length));
  const added = names.filter(name => !NATIVE_PLUGIN_HTTP_FILES.has(name));
  assert.deepEqual(added, [],
    `Plugin HTTP belongs to the plugin's own Manifest routes (served under /api/plugins/<plugin_id>/), not a hand-written Host file: ${added.join(", ")}`);
});

test("RAC-2651 a Host route file named for a built-in plugin belongs to an approved build-time exception", async () => {
  const catalogIds = new Set(BUILTIN_PLUGIN_CATALOG.map(entry => entry.project_plugin_id as string));
  const files = await readdir(join(repoRoot, "apps/local-host/src"));
  for (const name of files.filter(file => file.endsWith("-native-plugin-http.ts")).map(file => file.slice(0, -"-native-plugin-http.ts".length))) {
    // A plural plugin directory may have had a singular Host file (artifact-… for artifacts), so both spellings are checked.
    const plugin = [name, `${name}s`].find(id => catalogIds.has(id));
    if (plugin) assert.ok(APPROVED_BUILD_TIME_EXCEPTIONS.has(plugin), `${name}-native-plugin-http.ts is named for ${plugin}, which is not an approved build-time exception`);
  }
  // RAC-2746, RAC-2747, RAC-2748: a platform route's exception needs an independent, still-open BACKLOG row; plugin exceptions use RAC-2650.
  for (const [name, why] of NATIVE_PLUGIN_HTTP_FILES) {
    assert.ok(why.length >= 20, `${name}-native-plugin-http.ts: say why it is there`);
    if ([name, `${name}s`].some(id => catalogIds.has(id))) continue;
    const row = /\bBL-(?:\d+|[a-z][a-z0-9-]*)\b/.exec(why)?.[0];
    assert.ok(row, `${name}-native-plugin-http.ts: the platform route exception must name its BACKLOG row`);
    // CCR-08: the open item lives in its independent record, and a deleted record still fails.
    const backlog = await readFile(join(repoRoot, "specs/backlog", `${row}.md`), "utf8");
    assert.match(backlog, new RegExp(`^\\| ${row} \\|`, "m"),
      `${name}-native-plugin-http.ts: ${row} must still be open in specs/backlog/; once done, rename the platform route file and remove it from NATIVE_PLUGIN_HTTP_FILES`);
  }
});

const hostSourceFiles = async (): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(join(repoRoot, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(`${dir}/${entry.name}`);
      else if (entry.name.endsWith(".ts")) out.push(`${dir}/${entry.name}`);
    }
  };
  await walk("apps/local-host/src");
  return out.sort();
};

test("the lists name exactly what exists: no id, route file or Runtime plugin is missing or left behind", async () => {
  const catalogIds = new Set(BUILTIN_PLUGIN_CATALOG.map(entry => entry.project_plugin_id as string));
  const listed = [...RUNTIME_ASSEMBLED.keys(), ...HOME_RUNTIME_IDS, ...APPROVED_BUILD_TIME_EXCEPTIONS.keys()];
  assert.deepEqual(listed.filter(id => !catalogIds.has(id)), [],
    "an id on the Runtime or build-time list has no catalog entry any more; delete it from the list (the lists match the disk exactly)");

  const files = await readdir(join(repoRoot, "apps/local-host/src"));
  const onDisk = new Set(files.filter(name => name.endsWith("-native-plugin-http.ts")).map(name => name.slice(0, -"-native-plugin-http.ts".length)));
  assert.deepEqual([...NATIVE_PLUGIN_HTTP_FILES.keys()].filter(name => !onDisk.has(name)), [],
    "a <name>-native-plugin-http.ts route file was deleted or renamed; delete its name from NATIVE_PLUGIN_HTTP_FILES");

  // RAC-571, RAC-2530: project-plugins.ts starts no plugin by hand and names no plugin package, so every project instance is its
  // registration's project_runtime and the supervisor's file does not change for a new one.
  const supervisor = await readFile(join(repoRoot, "apps/local-host/src/project-plugins.ts"), "utf8");
  const started = new Set([...supervisor.matchAll(/"(@molis-ai\/molis-work-plugin-[a-z0-9-]+)",\s*"create[A-Za-z]+Plugin"/g)].map(match => match[1]));
  assert.deepEqual([...started], [], "project-plugins.ts starts no plugin by hand");
  const named = new Set([...supervisor.matchAll(/["'](@molis-ai\/molis-work-plugin-(?!runtime\b|sdk\b|sandbox\b)[a-z0-9-]+)/g)].map(match => match[1]));
  assert.deepEqual([...named], [], "project-plugins.ts names no plugin package");
});

/**
 * Plugins that the Runtime starts and the Host ALSO assembles by hand: a `<plugin>-native-plugin-http.ts` route file, a
 * `<plugin>…ActionProvider` registered in project-host.ts, or Host files named after the plugin. A hybrid is neither the
 * Runtime shape (declarations only) nor the build-time shape of the approved exceptions, and the name list above cannot see it. Frozen on
 * 2026-10-08; a plugin leaves this list when its Host code is gone, and none joins.
 * PG-036 C9: Coding left with coding-surface.ts. Its page and its Git/Diff companion stages are the plugins' own
 * contributions, which the Host draws through the generic stage channel (project-plugin-stages.ts).
 * W5-01-GIT-04: Git left with G5; since batch 109-2 the Host's workspace Git service is gone too (the Git plugin runs git through the
 * platform's vcs executor); the next test pins that nothing is left.
 * RAC-70: Characters left with CHR-1: it is no plugin any more; its handlers are in modules/characters and its page is a section of
 * the Host's Settings.
 * Shelf left with S4: its actions, model calls and routes are the plugin's Runtime instances (S2, S3), and the demo puts its sample
 * back through `shelf.sample.seed` instead of opening Shelf's files in the Host.
 * Goals left with batch 44 audit fixes: `goal-callers.ts` was removed, and since 44B no plugin declares management actions (the management
 * entries serve only the platform's review operations); the Host carries zero Goals-specific callers or hybrid assembly files.
 */
const HYBRID_RUNTIME_PLUGINS: ReadonlySet<string> = new Set<string>();

/**
 * Host files written for a Runtime plugin that do not start with its id: a rename must not hide them from the check below.
 * Empty now that every Runtime plugin is assembled solely from its declarations.
 */
const HOST_FILES_NAMED_FOR: ReadonlyMap<string, readonly string[]> = new Map();

test("Runtime plugins that the Host also assembles by hand are named, and no plugin joins them", async () => {
  const sources = await hostSourceFiles();
  const projectHost = await readFile(join(repoRoot, "apps/local-host/src/project-host.ts"), "utf8");
  const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
  const hybrid = [...RUNTIME_ASSEMBLED.keys()].filter(id => {
    const named = sources.some(file => {
      const base = file.slice(file.lastIndexOf("/") + 1);
      return base.startsWith(`${id}-`) || base === `${id}.ts` || (HOST_FILES_NAMED_FOR.get(id) ?? []).includes(base);
    });
    const registered = new RegExp(`registerProvider\\(\\s*${camel(id)}[A-Za-z]*Provider\\(`).test(projectHost);
    return named || registered;
  }).sort();
  assert.deepEqual(hybrid, [...HYBRID_RUNTIME_PLUGINS].sort(),
    `Runtime plugins with hand-written Host code. A new one joins nothing: put the code in the plugin package. One that is clean leaves HYBRID_RUNTIME_PLUGINS.`);
});

// Git's exit from the hybrid list (G5, privileges.md PG-035, PG-044, PG-061, PG-099): the Host runs git for plugins as the platform's
// workspace Git service and keeps no Git wiring of its own. The hybrid check above sees only file names and providers; these see the
// imports, the supervisor entry and the typed registry.
test("W5-01-GIT-01..03: the Host keeps no Git wiring of its own and no workspace Git service; Git's actions are the plugin's", async () => {
  const sources = await hostSourceFiles();
  const text = new Map(await Promise.all(sources.map(async file => [file, await readFile(join(repoRoot, file), "utf8")] as const)));
  // W5-01-GIT-01: only the project supervisor starts Git, from its registration's project_runtime (PG-067); its companion stage in
  // Coding's page is Git's own contribution (PG-036 C9). The generated platform registry imports its registration only.
  const gitPackage = "@molis-ai/molis-work-plugin-git";
  const importsGit = sources.filter(file => parseImports(file, text.get(file)!, { deep: true }).some(({ spec }) =>
    (spec === gitPackage || spec.startsWith(gitPackage + "/"))
    && !(file === "apps/local-host/src/plugin-registry.generated.ts" && spec === gitPackage + "/registration")));
  assert.deepEqual(importsGit, [], "a Host file imports the Git plugin; Git is started by the supervisor and reached through its declarations");
  const git = PLATFORM_PLUGIN_REGISTRATIONS.find(entry => entry.project_plugin_id === "git")?.project_runtime;
  assert.equal(git?.factory_export, "createGitPlugin", "the supervisor starts Git from its declared factory");
  assert.equal(git!.create.length, 0, "with no Host ports");
  assert.deepEqual(sources.filter(file => /\bgitPorts\b|observeGitOperations/.test(text.get(file)!)), [], "no Host-written Git port");
  // W5-01-GIT-02: since batch 109-2 the Host has no workspace Git service: the repository code is the Git plugin's, run through the
  // platform's `vcs` executor and `reviews` queue (git-plugin-contract-design §1). No Host file is one of its old files.
  assert.deepEqual(sources.filter(file => /\/workspace-git[a-z-]*\.ts$/.test(file)), [], "a workspace Git file is back in the Host");
  // W5-01-GIT-03: the Host registers no Git action and none of the old projects.workspace.git.* / .writers.* ids; Git's own are its
  // Runtime's, and the writer and integration ones only plugins call.
  const home = await mkdtemp(join(tmpdir(), "git-host-wiring-")), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    const registered = host.status().capabilities;
    assert.deepEqual(registered.filter(row => /^(git\.|projects\.workspace\.(git|writers)\.)/.test(row.capability_id)).map(row => row.capability_id), [],
      "the Host registers a Git action of its own");
    for (const definition of [gitActions.writersList, gitActions.writersPrepare, gitActions.integrationRead, gitActions.integrationPrepare, gitActions.integrationResults])
      assert.deepEqual(definition.action.audiences, ["plugin"], `${definition.capability_id} is an action only plugins call`);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-44 (Cognia moved to a Home Runtime, specs/archive/repository-anti-corruption; since batch 108 one instance per partition,
// specs/unified-partition-plugins §4.2): Cognia reaches the product only through its catalog entry's project_runtime declaration and
// the public plugin contract; the old Host wiring is gone and none comes back.
// The hybrid check above reads the project supervisor's list only, so the Host side is asserted here for Cognia: no Host
// file named after it, no provider registered for it, no Host source that imports its package. That it really starts
// from the declaration is the next test.
test("RAC-44: the Host keeps no Cognia wiring of its own; Cognia is assembled only from its partition Runtime declaration", async () => {
  const cognia = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === "cognia"), runtime = cognia?.project_runtime;
  assert.ok(runtime, "Cognia's catalog entry declares the Runtime each partition starts");
  assert.equal(cognia?.runtime, undefined, "no Home Runtime");
  assert.equal(cognia?.manifest.runtime?.scope, undefined, "where it runs is its Manifest's: no Home scope");
  assert.ok(cognia?.manifest.databases?.partition, "a library in each partition");
  assert.equal(runtime.package_name, "@molis-ai/molis-work-plugin-cognia");
  assert.ok(!APPROVED_BUILD_TIME_EXCEPTIONS.has("cognia") && !NATIVE_PLUGIN_HTTP_FILES.has("cognia"));
  const sources = await hostSourceFiles();
  assert.deepEqual(sources.filter(file => file.slice(file.lastIndexOf("/") + 1).startsWith("cognia")), [], "no Host file is named after Cognia");
  // The platform's copy of the catalog (W5-02 PR-B) imports every plugin's registration; it is generated, never written by hand.
  const importing: string[] = [];
  for (const file of sources) if ((await readFile(join(repoRoot, file), "utf8")).includes("@molis-ai/molis-work-plugin-cognia")) importing.push(file);
  assert.deepEqual(importing, ["apps/local-host/src/plugin-registry.generated.ts"],
    "no Host source imports the Cognia package; it is reached through the catalog and the Runtime");
  assert.match(await readFile(join(repoRoot, "apps/local-host/src/plugin-registry.generated.ts"), "utf8"),
    /import \{ registration as cogniaRegistration \} from "@molis-ai\/molis-work-plugin-cognia\/registration";/u, "and only its registration");
  assert.doesNotMatch(await readFile(join(repoRoot, "apps/local-host/src/project-host.ts"), "utf8"), /registerProvider\(\s*cognia/i);
});

// A hosted surface's Home code only counts as Runtime assembly when the real Home supervisor activates its exact factory (no catalog plugin
// names Home code since batch 109-3).
test("Home Runtime declarations resolve shipped factories and start once without a project", async () => {
  assert.deepEqual(HOME_RUNTIME_ENTRIES, [], "no catalog plugin runs in the Home");
  const home = await mkdtemp(join(tmpdir(), "home-assembly-")), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    const platform = await host.homePlugins!.ready();
    for (const entry of HOST_FRAMED_SURFACES.filter(surface => surface.runtime)) {
      const declaration = entry.runtime!;
      const module = await import(declaration.package_name);
      assert.equal(module[declaration.factory_export], declaration.create);
      assert.deepEqual(declaration.create().manifest, entry.manifest);
      assert.equal(platform.supervisor.state(entry.manifest.plugin_uuid)?.status, "running");
      assert.equal(host.homePlugins!.installations().filter(row => row.plugin_id === entry.manifest.plugin_uuid).length, 1);
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-571 (W5-02 PR-B4, PG-067), RAC-2530 (BL-616): each project's Runtime starts every declared project instance
// from the registration alone, one installation each, under the Host's build trust.
test("RAC-571 a project's Runtime installs every registration's project_runtime, once each", { timeout: 90_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "project-assembly-"));
  const project = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "装配", actor_id: "owner" }));
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    await host.localPersonContext(reference);
    const records = await host.withProject(reference, runtime => installRecordsOf(runtime.store.db).list());
    // A plugin with a library in each partition (batch 107) is installed once in the Home's install table, and runs in each partition.
    const installs = openHomePluginStore(home);
    const homeRecords = (() => { try { return new SqlitePluginRuntimeRepository(installs.db).list(); } finally { installs.db.close(); } })();
    for (const [id, packageName] of RUNTIME_ASSEMBLED) {
      const manifest = BUILTIN_PLUGIN_CATALOG.find(entry => entry.project_plugin_id === id)!.manifest, pluginId = manifest.plugin_uuid;
      const installed = (manifest.databases?.partition ? homeRecords : records).filter(record => record.plugin_id === pluginId && record.state !== "uninstalled");
      assert.equal(installed.length, 1, `${id} (${packageName}) is installed once in the project`);
      assert.equal(installed[0]!.install_id, pluginId, `${id} is installed under its own plugin UUID`);
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("PEQ-03 platform directories never import native plugin packages outside generated registries, §3 whitelist and explicit migration exceptions", async () => {
  const { WORKSPACE_PACKAGES } = await import("../scripts/workspace-packages.mjs");
  const { checkPlatformNoPluginPackageImports, MIGRATION_PLUGIN_IMPORT_EXCEPTIONS } = await import("../scripts/gates/platform-plugin-imports.mjs");
  assert.deepEqual(checkPlatformNoPluginPackageImports(repoRoot, WORKSPACE_PACKAGES), [], "PEQ-03: real tree has zero disallowed platform imports of native plugins");
  assert.deepEqual(MIGRATION_PLUGIN_IMPORT_EXCEPTIONS, [], "PEQ-03: migration exception list is empty after pre-release v1 reset");
  const disallowed = checkPlatformNoPluginPackageImports(repoRoot, WORKSPACE_PACKAGES, {
    files: [
      { file: "apps/local-host/src/web-project-pages.ts", source: 'import { goalsActions } from "@molis-ai/molis-work-plugin-goals";\n' },
      { file: "packages/design-system/src/index.ts", source: 'import { FEED_STYLES } from "@molis-ai/molis-work-plugin-feed";\n' },
      { file: "apps/local-host/src/plugin-registry.generated.ts", source: 'import { goalsActions } from "@molis-ai/molis-work-plugin-goals";\n' },
      { file: "modules/local-collab/src/index.ts", source: 'import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";\n' },
      { file: "apps/workbench/src/scripts/client/bootstrap.ts", source: 'import x from "../../../../../plugins/native/goals/src/index.js";\n' },
      { file: "horizontal/observation/src/index.ts", source: 'const m = await import("@molis-ai/molis-work-plugin-goals");\n' },
      { file: "modules/projects/src/index.ts", source: 'const c = require("@molis-ai/molis-work-plugin-feed");\n' },
      { file: "server/src/routes.ts", source: 'const d = await import(`@molis-ai/molis-work-plugin-${name}`);\n' },
      // A specifier put together with `+` names no single specifier, and an absolute path names the folder by another spelling.
      { file: "horizontal/mainline/src/index.ts", source: 'const e = await import("@molis-ai/molis-work-plugin-goals/" + part);\n' },
      { file: "apps/local-host/src/goals-bridge.ts", source: 'import f from "/work/repo/plugins/native/goals/src/index.js";\n' },
      { file: "modules/projects/src/goals-bridge.ts", source: 'const w = require("C:\\\\work\\\\plugins\\\\native\\\\goals\\\\dist\\\\index.js");\n' },
      // Not a plugin: a local file put together with `+`, and an absolute path to a platform package.
      { file: "apps/local-host/src/local-parts.ts", source: 'const g = await import("./parts/" + name + ".js");\nimport h from "/work/repo/packages/kernel/src/index.js";\n' },
    ],
  });
  assert.equal(disallowed.length, 11, disallowed.join("\n"));
  assert.match(disallowed[0]!, /web-project-pages\.ts.*PEQ-03/);
  assert.match(disallowed[1]!, /design-system\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[2]!, /generated registry may only import.*\/registration/);
  assert.match(disallowed[3]!, /modules\/local-collab\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[4]!, /bootstrap\.ts.*plugins\/native\/goals.*PEQ-03/);
  assert.match(disallowed[5]!, /observation\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[6]!, /projects\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[7]!, /server\/src\/routes\.ts.*dynamically import.*PEQ-03/);
  assert.match(disallowed[8]!, /mainline\/src\/index\.ts.*dynamically import native plugin via concatenation.*PEQ-03/);
  assert.match(disallowed[9]!, /local-host\/src\/goals-bridge\.ts.*\/work\/repo\/plugins\/native\/goals.*PEQ-03/);
  assert.match(disallowed[10]!, /projects\/src\/goals-bridge\.ts.*C:.*PEQ-03/);
});
