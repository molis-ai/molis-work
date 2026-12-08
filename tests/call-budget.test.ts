import { refreshedOverview } from "./fixtures/overview-read.js";
import type { OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

const zeroCounts = () => ({
  prepareContext: 0, inspectActions: 0, discover: 0, discoverScenes: 0, projectPluginReads: 0, sqliteOpens: 0,
  actionDirectoryRows: 0, sceneDirectoryRows: 0, ownerResolutions: 0, shippedRegistrationRows: 0,
});
type Counts = ReturnType<typeof zeroCounts>;
const counters = Object.keys(zeroCounts()) as Array<keyof Counts>;
const startedAt = Date.parse("2026-11-09T18:00:00Z");
const samples = 3;

async function callMeter(t: TestContext) {
  let counts: Counts | undefined;
  const count = (key: keyof Counts) => { if (counts) counts[key]++; };
  const rows = <T>(key: keyof Counts, directory: T[]): T[] => new Proxy(directory, {
    get(target, property, receiver) {
      if (typeof property === "string" && /^(?:0|[1-9][0-9]*)$/u.test(property)) count(key);
      return Reflect.get(target, property, receiver);
    },
  });
  // Observe lexical calls as well as imports of the resolver. Keep the probe in the test process,
  // and count visits to the same registration array used by the real lookups, indexing and enumeration.
  const owner = new URL("../apps/local-host/dist/project-action-availability.js", import.meta.url).href;
  const registration = new URL("../apps/local-host/dist/plugin-registry.generated.js", import.meta.url).href;
  const probeName = "molis-work.call-budget";
  const probe = `globalThis[Symbol.for("${probeName}")]`;
  Reflect.set(globalThis, Symbol.for(probeName), { owner: () => count("ownerResolutions"), rows });
  const hook = registerHooks({ load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url !== owner && url !== registration) return result;
    const source = typeof result.source === "string" ? result.source : new TextDecoder().decode(result.source!);
    if (url === owner) {
      const entry = /^export function reachEntry\([^)]*\) \{/mu.exec(source)?.[0];
      assert.ok(entry, "the loaded Host contains the measured reach resolver");
      return { ...result, source: source.replace(entry, `${entry} ${probe}.owner();`) };
    }
    const declaration = "export const PLATFORM_PLUGIN_REGISTRATIONS = [";
    assert.ok(source.includes(declaration) && source.includes("\n];"), "the loaded Host contains the measured catalog");
    return { ...result, source: source.replace(declaration, `export const PLATFORM_PLUGIN_REGISTRATIONS = ${probe}.rows("shippedRegistrationRows", [`).replace("\n];", "\n]);") };
  } });
  t.after(() => { hook.deregister(); Reflect.deleteProperty(globalThis, Symbol.for(probeName)); });

  // Replace the built-in's constructor before its ESM facade (and thus the Host) first loads. Every open still uses native SQLite.
  const sqlite = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: typeof import("node:sqlite").DatabaseSync };
  const nativeDatabase = sqlite.DatabaseSync;
  sqlite.DatabaseSync = new Proxy(nativeDatabase, {
    construct(target, args, newTarget) {
      count("sqliteOpens");
      return Reflect.construct(target, args, newTarget);
    },
  });
  t.after(() => { sqlite.DatabaseSync = nativeDatabase; });
  const { DatabaseSync } = await import("node:sqlite");
  assert.equal(DatabaseSync, sqlite.DatabaseSync, "the same constructor must reach the Host's ESM imports");

  const { LocalHost, MolisWorkLocalHost, MolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-local-host");
  const { ActionService } = await import("@molis-ai/molis-work-kernel");
  const prepare = MolisWorkLocalHost.prototype.inspectPreparedActionMetadata;
  t.mock.method(MolisWorkLocalHost.prototype, "inspectPreparedActionMetadata", function (this: typeof MolisWorkLocalHost.prototype, ...args: Parameters<typeof prepare>) {
    count("prepareContext");
    return prepare.apply(this, args);
  });
  const inspect = LocalHost.prototype.inspectActions;
  t.mock.method(LocalHost.prototype, "inspectActions", function (this: typeof LocalHost.prototype, ...args: Parameters<typeof inspect>) {
    count("inspectActions");
    return inspect.apply(this, args);
  });
  const discover = ActionService.prototype.discover;
  t.mock.method(ActionService.prototype, "discover", function (this: typeof ActionService.prototype, ...args: Parameters<typeof discover>) {
    count("discover");
    const directory = discover.apply(this, args);
    return counts ? rows("actionDirectoryRows", directory) : directory;
  });
  const discoverAsync = ActionService.prototype.discoverAsync;
  t.mock.method(ActionService.prototype, "discoverAsync", async function (this: typeof ActionService.prototype, ...args: Parameters<typeof discoverAsync>) {
    count("discover");
    const directory = await discoverAsync.apply(this, args);
    return counts ? rows("actionDirectoryRows", directory) : directory;
  });
  const scenes = ActionService.prototype.discoverScenes;
  t.mock.method(ActionService.prototype, "discoverScenes", function (this: typeof ActionService.prototype, ...args: Parameters<typeof scenes>) {
    count("discoverScenes");
    const directory = scenes.apply(this, args);
    return counts ? rows("sceneDirectoryRows", directory) : directory;
  });
  const scenesAsync = ActionService.prototype.discoverScenesAsync;
  t.mock.method(ActionService.prototype, "discoverScenesAsync", async function (this: typeof ActionService.prototype, ...args: Parameters<typeof scenesAsync>) {
    count("discoverScenes");
    const directory = await scenesAsync.apply(this, args);
    return counts ? rows("sceneDirectoryRows", directory) : directory;
  });
  const membership = MolisWorkProjectCatalog.prototype.projectPluginMembership;
  t.mock.method(MolisWorkProjectCatalog.prototype, "projectPluginMembership", function (this: typeof MolisWorkProjectCatalog.prototype, ...args: Parameters<typeof membership>) {
    count("projectPluginReads");
    return membership.apply(this, args);
  });
  const plugins = MolisWorkProjectCatalog.prototype.listProjectPlugins;
  t.mock.method(MolisWorkProjectCatalog.prototype, "listProjectPlugins", function (this: typeof MolisWorkProjectCatalog.prototype, ...args: Parameters<typeof plugins>) {
    count("projectPluginReads");
    return plugins.apply(this, args);
  });
  return async (request: () => Promise<void>): Promise<Counts> => {
    const measured = zeroCounts();
    counts = measured;
    try { await request(); } finally { counts = undefined; }
    return measured;
  };
}

function median(runs: readonly Counts[]): Counts {
  const result = zeroCounts();
  for (const key of counters) result[key] = runs.map(run => run[key]).sort((a, b) => a - b)[Math.floor(runs.length / 2)]!;
  return result;
}

// S-partition-wake-scope (G4, batch 108, specs/unified-partition-plugins §6.1): the personal overview reads the Home's overview index,
// never the projects. With 20 projects of which 19 sleep, it opens no project, starts no plugin instance and opens as many databases
// as it does with two; a backlog of dirty sources opens at most one in the foreground and rebuilds each exactly once in the background.
// 113-2 (user 2026-12-06): this is the security part of the former per-request call budget; the other request counts went with
// tooling/gates/call-budget.json, because a number that may only fall is not a CI check any more.
test("S-partition-wake-scope · the personal overview opens no sleeping project, starts no plugin instance and opens nothing per project", { timeout: 120_000 }, async t => {
  const measure = await callMeter(t);
  // Move Date past request caches without running intervals or deferred search and knowledge refreshes.
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: startedAt });
  const { openTestHome } = await import("./fixtures/test-home.js");
  const home = await openTestHome(t, { host: { clock: () => new Date() } });
  await home.createProject("Overview wake scope", ["goals", "pages"]);
  let now = startedAt;
  const { OVERVIEW_PROVIDER_ID, overviewReadAction } = await import("@molis-ai/molis-work-contracts/platform/plugin");
  const { existingPartitionPluginHost } = await import("@molis-ai/molis-work-app-local-host");
  const overviewRead = { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID };
  const overviewPerson = { actor_id: "web-user", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null } as const;
  const readPage = () => home.host.homeActionClient().invoke(overviewPerson, overviewRead, {}) as Promise<OverviewReadResult>;
  const readOverview = async () => { assert.ok(Array.isArray((await readPage()).items)); };
  const overviewCounts = async () => {
    await refreshedOverview(readPage);
    const runs: Counts[] = [];
    for (let sample = 0; sample < samples; sample++) { t.mock.timers.setTime(now += 60_000); runs.push(await measure(readOverview)); }
    return median(runs);
  };
  const { todoManifest } = await import("@molis-ai/molis-work-plugin-todo");
  const { openTodoStore } = await import("./fixtures/plugin-home-stores.js");
  const { openMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const { installIdentity } = await import("@molis-ai/molis-work-plugin-runtime");
  const { execFileSync } = await import("node:child_process");
  const dormantIds: string[] = [];
  const withFew = await overviewCounts();
  // Seed the real owner databases while the projects sleep. Bringing up 19 workbenches just to
  // arrange the sample dominated this test on Linux runners.
  await home.host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home.home }, async (catalog: MolisWorkProjectCatalog) => {
    for (let index = 0; index < 19; index++) {
      const { project_id } = await catalog.createProject({ display_name: `Dormant ${index}`, actor_id: overviewPerson.actor_id });
      catalog.addProjectPlugin({ project_id, plugin_id: "todo", actor_id: overviewPerson.actor_id });
      const todo = openTodoStore(home.home, undefined, project_id);
      try { todo.create({ title: "G4 " + index }, { actor: "user", actorId: overviewPerson.actor_id }); }
      finally { todo.close(); }
      dormantIds.push(project_id);
    }
  });
  const service = existingPartitionPluginHost(home.home)!;
  await service.assembly.stopPlugin(todoManifest.plugin_uuid);
  assert.equal((await home.host.partitions()).length >= 20, true, "twenty projects, the personal space besides");
  const open = home.host.projects().length, instances = existingPartitionPluginHost(home.home)?.assembly.instances().length ?? 0;
  const withMany = await overviewCounts();
  // Which plugins each partition has enabled is judged in memory (`ownerResolutions`, one per partition and overview plugin); nothing else grows.
  const { ownerResolutions: _few, shippedRegistrationRows: _fewRows, ...fewOpens } = withFew;
  const { ownerResolutions: _many, shippedRegistrationRows: _manyRows, ...manyOpens } = withMany;
  assert.deepEqual(manyOpens, fewOpens, "the overview opens, prepares and discovers the same with 20 projects as with 2: nothing per project");
  assert.equal(withMany.sqliteOpens, 0, "the measured reads open no database: the index is read on the Host's own connection");
  assert.equal(withMany.projectPluginReads, 0, "and read no project's plugin list");
  assert.equal(home.host.projects().length, open, "reading the overview opens no sleeping project");
  assert.equal(existingPartitionPluginHost(home.home)?.assembly.instances().length ?? 0, instances, "and starts no plugin instance in one");
  const children = () => execFileSync("ps", ["-axo", "pid=,ppid=,comm="], { encoding: "utf8" }).split("\n")
    .map(line => line.trim().split(/\s+/u)).filter(([, parent, command]) => parent === String(process.pid) && !/(?:^|\/)ps$/u.test(command)).map(([pid]) => pid).sort();
  const initialChildren = children(), install = installIdentity(todoManifest);
  for (const dirty of [1, dormantIds.length]) {
    for (const id of dormantIds.slice(0, dirty)) service.services!.overview.markDirty(id, install);
    const populated = () => home.host.homeActionClient().invoke(overviewPerson, overviewRead, { kinds: ["task"], page_size: 100 }) as Promise<OverviewReadResult>;
    const countTasks = (result: OverviewReadResult) => result.items.filter(row => String(row.fields.title).startsWith("G4 ")).length;
    const first = await measure(async () => {
      const page = await populated();
      assert.equal(countTasks(page), dirty === 1 ? dormantIds.length : dormantIds.length - dirty);
      assert.equal(Boolean(page.updating), dirty > 1);
    });
    assert.equal(first.sqliteOpens, dirty === 1 ? 1 : 0, "a backlog opens no source in the foreground");
    const background = await measure(async () => {
      assert.equal(countTasks(await refreshedOverview(populated)), dormantIds.length);
    });
    assert.equal(background.sqliteOpens, dirty === 1 ? 0 : dirty, "each dirty source is rebuilt exactly once");
    const cached = await measure(async () => { assert.equal(countTasks(await populated()), dormantIds.length); });
    assert.equal(cached.sqliteOpens, 0);
    assert.equal(home.host.projects().length, open);
    assert.equal(service.assembly.instances().length, instances);
    assert.deepEqual(children(), initialChildren);
  }
});
