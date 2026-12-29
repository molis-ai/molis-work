import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { PREINSTALLED_LIST, molisWorkHostProjectReference, openHomePluginStore } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseImports } from "../scripts/test-imports/parse.mjs";
import { SHIPPED_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { createShelfPart, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { installRecordsOf } from "./fixtures/plugin-installations.js";

// Compare independent evidence: workspace inputs, the release's packages and actual installation records.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("PSD-04 the shell reads only installed declarations, with no shipped plugin list", async () => {
  for (const dir of ["apps/workbench/src", "apps/local-host/src", "horizontal/connectors/src", "horizontal/models/src", "horizontal/sessions/src", "horizontal/assistant/src", "apps/desktop/src", "packages/ui-host/src"]) {
    for (const entry of await readdir(join(repoRoot, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const path = join(entry.parentPath, entry.name);
      const source = await readFile(path, "utf8");
      assert.doesNotMatch(source, /\b(?:BUILTIN_PLUGIN_CATALOG|BUILTIN_PLUGIN_WORKBENCH|PLATFORM_PLUGIN_REGISTRATIONS)\b/u, path);
      if (dir === "apps/workbench/src") assert.doesNotMatch(source, /\bPREINSTALLED_LIST\b/u, path);
    }
  }
});

/** Started by `createPluginPlatform` in each project: the declared project instances, and nothing written by hand (BL-616). */
const RUNTIME_ASSEMBLED: ReadonlySet<string> = new Set(PREINSTALLED_LIST.map(entry => entry.manifest.plugin_uuid));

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
  const buildTime = SHIPPED_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid as string)
    .filter(id => !RUNTIME_ASSEMBLED.has(id)).sort();
  assert.deepEqual(buildTime, [...APPROVED_BUILD_TIME_EXCEPTIONS.keys()].sort(),
    `New built-in plugins must be started by the Plugin Runtime (declare its factory in the plugin's registration); only the approved exceptions are assembled at build time. Assembled at build time: ${buildTime.join(", ")}`);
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
  assert.equal(SHIPPED_REGISTRATIONS.some(entry => entry.manifest.plugin_uuid === "files" || entry.manifest.plugin_uuid === "4d58cf59-d69d-4fb8-8bfe-246a66520f93"), false,
    "the retired Files plugin is not registered");
  // A declared project instance is the factory its package ships, under the registration's own Manifest.
  for (const declaration of SHIPPED_REGISTRATIONS) {
    const entry = PREINSTALLED_LIST.find(item => item.manifest.plugin_uuid === declaration.manifest.plugin_uuid)!;
    const module = await import(pathToFileURL(join(declaration.directory, "dist", "plugin.js")).href);
    const factory = module[declaration.factory_export];
    assert.equal(typeof factory, "function", `${entry.plugin_uuid}: the package exports its factory`);
    if (declaration.workbench) assert.equal(factory, declaration.create, `${entry.plugin_uuid}: the page plugin uses its declared factory`);
    else assert.deepEqual(JSON.parse(JSON.stringify(factory(declaration.manifest).manifest)), entry.manifest, entry.plugin_uuid);
    assert.deepEqual(JSON.parse(JSON.stringify(declaration.create().manifest)), entry.manifest, `${entry.manifest.plugin_uuid}: its project instance runs the registration's Manifest`);
  }
  const overlap = [...RUNTIME_ASSEMBLED].filter(id => APPROVED_BUILD_TIME_EXCEPTIONS.has(id));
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
  const catalogPackages = new Map(SHIPPED_REGISTRATIONS.map(entry => [entry.package_name, entry.manifest.plugin_uuid]));
  const files = await readdir(join(repoRoot, "apps/local-host/src"));
  for (const name of files.filter(file => file.endsWith("-native-plugin-http.ts")).map(file => file.slice(0, -"-native-plugin-http.ts".length))) {
    // A plural plugin directory may have had a singular Host file (artifact-… for artifacts), so both spellings are checked.
    const plugin = [name, `${name}s`].map(name => catalogPackages.get(`@molis-ai/molis-work-plugin-${name}`)).find(Boolean);
    if (plugin) assert.ok(APPROVED_BUILD_TIME_EXCEPTIONS.has(plugin), `${name}-native-plugin-http.ts is named for ${plugin}, which is not an approved build-time exception`);
  }
  // RAC-2746, RAC-2747, RAC-2748: a platform route's exception needs an independent, still-open BACKLOG row; plugin exceptions use RAC-2650.
  for (const [name, why] of NATIVE_PLUGIN_HTTP_FILES) {
    assert.ok(why.length >= 20, `${name}-native-plugin-http.ts: say why it is there`);
    if ([name, `${name}s`].some(name => catalogPackages.has(`@molis-ai/molis-work-plugin-${name}`))) continue;
    const row = /\bBL-(?:\d+|[a-z][a-z0-9-]*)\b/.exec(why)?.[0];
    assert.ok(row, `${name}-native-plugin-http.ts: the platform route exception must name its BACKLOG row`);
    // CCR-08: the open item lives in its independent record, and a deleted record still fails.
    const backlog = await readFile(join(repoRoot, "specs/backlog", `${row}.md`), "utf8");
    assert.match(backlog, new RegExp(`^\\| ${row} \\|`, "m"),
      `${name}-native-plugin-http.ts: ${row} must still be open in specs/backlog/; once done, rename the platform route file and remove it from NATIVE_PLUGIN_HTTP_FILES`);
  }
});

/** The Host's assembly: `project-host.ts` and the `project-host-*.ts` files its parts live in (62-4B-2e), read as one text. */
const projectHostAssembly = async (): Promise<string> => {
  const directory = join(repoRoot, "apps/local-host/src");
  const names = (await readdir(directory)).filter(name => /^project-host.*\.ts$/.test(name)).sort();
  return (await Promise.all(names.map(name => readFile(join(directory, name), "utf8")))).join("\n");
};

const hostSourceFiles = async (): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(join(repoRoot, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(`${dir}/${entry.name}`);
      else if (entry.name.endsWith(".ts")) out.push(`${dir}/${entry.name}`);
    }
  };
  // The Assistant was the Host's own until it got a package; it is held to the same rules.
  for (const dir of ["apps/local-host/src", "horizontal/assistant/src"]) await walk(dir);
  return out.sort();
};

test("the lists name exactly what exists: no id, route file or Runtime plugin is missing or left behind", async () => {
  const catalogIds = new Set(SHIPPED_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid as string));
  const listed = [...RUNTIME_ASSEMBLED, ...APPROVED_BUILD_TIME_EXCEPTIONS.keys()];
  assert.deepEqual(listed.filter(id => !catalogIds.has(id)), [],
    "an id on the Runtime or build-time list has no catalog entry any more; delete it from the list (the lists match the disk exactly)");

  const files = await readdir(join(repoRoot, "apps/local-host/src"));
  const onDisk = new Set(files.filter(name => name.endsWith("-native-plugin-http.ts")).map(name => name.slice(0, -"-native-plugin-http.ts".length)));
  assert.deepEqual([...NATIVE_PLUGIN_HTTP_FILES.keys()].filter(name => !onDisk.has(name)), [],
    "a <name>-native-plugin-http.ts route file was deleted or renamed; delete its name from NATIVE_PLUGIN_HTTP_FILES");

  // RAC-571, RAC-2530: project-plugins.ts starts no plugin by hand and names no plugin package, so every project instance is its
  // registration's factory and the supervisor's file does not change for a new one.
  const supervisor = await readFile(join(repoRoot, "apps/local-host/src/project-plugins.ts"), "utf8");
  const started = new Set([...supervisor.matchAll(/"(@molis-ai\/molis-work-plugin-[a-z0-9-]+)",\s*"create[A-Za-z]+Plugin"/g)].map(match => match[1]));
  assert.deepEqual([...started], [], "project-plugins.ts starts no plugin by hand");
  const named = new Set([...supervisor.matchAll(/["'](@molis-ai\/molis-work-plugin-(?!runtime\b|sdk\b|sandbox\b)[a-z0-9-]+)/g)].map(match => match[1]));
  assert.deepEqual([...named], [], "project-plugins.ts names no plugin package");
});

/**
 * Plugins that the Runtime starts and the Host ALSO assembles by hand: a `<plugin>-native-plugin-http.ts` route file, a
 * `<plugin>…ActionProvider` registered in the Host's assembly (`project-host*.ts`), or Host files named after the plugin. A hybrid is neither the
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

function hybridRuntimePlugins(
  registrations: readonly { readonly manifest: { readonly plugin_uuid: string }; readonly package_name: string }[],
  sources: readonly string[],
  projectHost: string,
): string[] {
  const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
  return registrations.filter(({ manifest: { plugin_uuid: id }, package_name }) => {
    const name = package_name.replace(/^@molis-ai\/molis-work-(?:plugin-)?/u, "");
    const named = sources.some(file => {
      const base = file.slice(file.lastIndexOf("/") + 1);
      return base.startsWith(`${name}-`) || base === `${name}.ts` || (HOST_FILES_NAMED_FOR.get(id) ?? []).includes(base);
    });
    const registered = new RegExp(`registerProvider\\(\\s*${camel(name)}[A-Za-z]*Provider\\(`).test(projectHost);
    return named || registered;
  }).map(entry => entry.manifest.plugin_uuid).sort();
}

test("Runtime plugins that the Host also assembles by hand are named, and no plugin joins them", async () => {
  const sources = await hostSourceFiles();
  const projectHost = await projectHostAssembly();
  const hybrid = hybridRuntimePlugins(SHIPPED_REGISTRATIONS, sources, projectHost);
  assert.deepEqual(hybrid, [...HYBRID_RUNTIME_PLUGINS].sort(),
    `Runtime plugins with hand-written Host code. A new one joins nothing: put the code in the plugin package. One that is clean leaves HYBRID_RUNTIME_PLUGINS.`);

  const coding = SHIPPED_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("coding"));
  assert.ok(coding, "coding registration is present for the hybrid-gate negative check");
  assert.deepEqual(
    hybridRuntimePlugins([coding], ["apps/local-host/src/coding-extra.ts"], ""),
    [coding.manifest.plugin_uuid],
    "a Host file named <plugin>-extra.ts must be flagged as hybrid assembly",
  );
  assert.deepEqual(
    hybridRuntimePlugins([coding], [], "registerProvider(codingExtraProvider())"),
    [coding.manifest.plugin_uuid],
    "a registerProvider(<plugin>…Provider()) call must be flagged as hybrid assembly",
  );
});

// Git's exit from the hybrid list (G5, privileges.md PG-035, PG-044, PG-061, PG-099): the Host runs git for plugins as the platform's
// workspace Git service and keeps no Git wiring of its own. The hybrid check above sees only file names and providers; these see the
// imports, the supervisor entry and the typed registry.
test("W5-01-GIT-01..03: the Host keeps no Git wiring of its own and no workspace Git service; Git's actions are the plugin's", async () => {
  const sources = await hostSourceFiles();
  const text = new Map(await Promise.all(sources.map(async file => [file, await readFile(join(repoRoot, file), "utf8")] as const)));
  // W5-01-GIT-01: only the project supervisor starts Git, from its registration's factory (PG-067); its companion stage in
  // Coding's page is Git's own contribution (PG-036 C9).
  const gitPackage = "@molis-ai/molis-work-plugin-git";
  const importsGit = sources.filter(file => parseImports(file, text.get(file)!, { deep: true }).some(({ spec }) =>
    spec === gitPackage || spec.startsWith(gitPackage + "/")));
  assert.deepEqual(importsGit, [], "a Host file imports the Git plugin; Git is started by the supervisor and reached through its declarations");
  const git = SHIPPED_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("git"));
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
    for (const definition of [gitActions.writersList, gitActions.writersPrepare, gitActions.integrationRead, gitActions.integrationPrepare])
      assert.deepEqual(definition.action.audiences, ["plugin"], `${definition.capability_id} is an action only plugins call`);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-44 (Cognia moved to a Home Runtime, specs/archive/repository-anti-corruption; since batch 108 one instance per partition,
// specs/unified-partition-plugins §4.2): Cognia reaches the product only through its catalog entry's factory declaration and
// the public plugin contract; the old Host wiring is gone and none comes back.
// The hybrid check above reads the project supervisor's list only, so the Host side is asserted here for Cognia: no Host
// file named after it, no provider registered for it, no Host source that imports its package. That it really starts
// from the declaration is the next test.
test("RAC-44: the Host keeps no Cognia wiring of its own; Cognia is assembled only from its partition Runtime declaration", async () => {
  const cognia = SHIPPED_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("cognia")), runtime = cognia;
  assert.ok(runtime, "Cognia's catalog entry declares the Runtime each partition starts");
  assert.equal("runtime" in cognia!, false, "no Home Runtime");
  assert.equal(cognia?.manifest.runtime?.scope, undefined, "where it runs is its Manifest's: no Home scope");
  assert.ok(cognia?.manifest.databases?.partition, "a library in each partition");
  assert.equal(runtime.package_name, "@molis-ai/molis-work-plugin-cognia");
  assert.ok(!APPROVED_BUILD_TIME_EXCEPTIONS.has(builtinPluginUuid("cognia")) && !NATIVE_PLUGIN_HTTP_FILES.has("cognia"));
  const sources = await hostSourceFiles();
  assert.deepEqual(sources.filter(file => file.slice(file.lastIndexOf("/") + 1).startsWith("cognia")), [], "no Host file is named after Cognia");
  const importing: string[] = [];
  for (const file of sources) if ((await readFile(join(repoRoot, file), "utf8")).includes("@molis-ai/molis-work-plugin-cognia")) importing.push(file);
  assert.deepEqual(importing, [], "the Host does not import Cognia, including its build entry");
  assert.doesNotMatch(await projectHostAssembly(), /registerProvider\(\s*cognia/i);
});

// Shelf is mounted directly by the Host as a fixed platform part.
test("Home Runtime declarations resolve shipped factories and start once without a project", async () => {
  const home = await mkdtemp(join(tmpdir(), "home-assembly-")), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    await host.shelf!.ready();
    assert.deepEqual(createShelfPart().manifest, shelfManifest);
    assert.equal(host.shelf!.installation(shelfManifest.plugin_uuid)?.state, "running");
    assert.equal(host.shelf!.records().filter(row => row.plugin_id === shelfManifest.plugin_uuid).length, 1);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// RAC-571 (W5-02 PR-B4, PG-067), RAC-2530 (BL-616): each project's Runtime starts every declared project instance
// from the registration alone, one installation each, under the Host's build trust.
test("RAC-571 a project's Runtime installs every registration's factory, once each", { timeout: 90_000 }, async () => {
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
    for (const id of RUNTIME_ASSEMBLED) {
      const manifest = PREINSTALLED_LIST.find(entry => entry.manifest.plugin_uuid === id)!.manifest, pluginId = manifest.plugin_uuid;
      const installed = (manifest.databases?.partition ? homeRecords : records).filter(record => record.plugin_id === pluginId && record.state !== "uninstalled");
      assert.equal(installed.length, 1, `${id} (${manifest.name}) is installed once in the project`);
      assert.equal(installed[0]!.install_id, pluginId, `${id} is installed under its own plugin UUID`);
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("PEQ-03 platform directories never import native plugin packages including at the former registry paths", async () => {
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
      { file: "apps/workbench/src/browser/shell/initialization.ts", source: 'import x from "../../../../../plugins/native/goals/src/index.js";\n' },
      { file: "horizontal/observation/src/index.ts", source: 'const m = await import("@molis-ai/molis-work-plugin-goals");\n' },
      { file: "modules/projects/src/index.ts", source: 'const c = require("@molis-ai/molis-work-plugin-feed");\n' },
      { file: "server/src/routes.ts", source: 'const d = await import(`@molis-ai/molis-work-plugin-${name}`);\n' },
      // A specifier put together with `+` names no single specifier, and an absolute path names the folder by another spelling.
      { file: "horizontal/mainline/src/index.ts", source: 'const e = await import("@molis-ai/molis-work-plugin-goals/" + part);\n' },
      { file: "apps/local-host/src/goals-bridge.ts", source: 'import f from "/work/repo/plugins/native/goals/src/index.js";\n' },
      { file: "modules/projects/src/goals-bridge.ts", source: 'const w = require("C:\\\\work\\\\plugins\\\\native\\\\goals\\\\dist\\\\index.js");\n' },
      { file: "apps/workbench/src/builtin-plugins.ts", source: 'import { registration } from "@molis-ai/molis-work-plugin-feed/registration";' },
      { file: "apps/local-host/src/service.ts", source: 'import { registration } from "@molis-ai/molis-work-integration-catalog/registration";' },
      { file: "apps/workbench/src/service.ts", source: 'import service from "../../../plugins/official-integrations/catalog/src/index.js";' },
      // Not a plugin: a local file put together with `+`, and an absolute path to a platform package.
      { file: "apps/local-host/src/local-parts.ts", source: 'const g = await import("./parts/" + name + ".js");\nimport h from "/work/repo/packages/kernel/src/index.js";\n' },
    ],
  });
  assert.equal(disallowed.length, 14, disallowed.join("\n"));
  assert.match(disallowed[0]!, /web-project-pages\.ts.*PEQ-03/);
  assert.match(disallowed[1]!, /design-system\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[2]!, /plugin-registry\.generated\.ts.*PEQ-03/);
  assert.match(disallowed[3]!, /modules\/local-collab\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[4]!, /initialization\.ts.*plugins\/native\/goals.*PEQ-03/);
  assert.match(disallowed[5]!, /observation\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[6]!, /projects\/src\/index\.ts.*PEQ-03/);
  assert.match(disallowed[7]!, /server\/src\/routes\.ts.*dynamically import.*PEQ-03/);
  assert.match(disallowed[8]!, /mainline\/src\/index\.ts.*dynamically import native plugin via concatenation.*PEQ-03/);
  assert.match(disallowed[9]!, /local-host\/src\/goals-bridge\.ts.*\/work\/repo\/plugins\/native\/goals.*PEQ-03/);
  assert.match(disallowed[11]!, /builtin-plugins\.ts.*feed\/registration.*PEQ-03/);
  assert.match(disallowed[12]!, /service\.ts.*integration-catalog\/registration.*PEQ-03/);
  assert.match(disallowed[13]!, /service\.ts.*official-integrations\/catalog.*PEQ-03/);
  assert.match(disallowed[10]!, /projects\/src\/goals-bridge\.ts.*C:.*PEQ-03/);
});
