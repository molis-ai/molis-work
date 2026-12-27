import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineArtifactPreviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry, effectivePluginManifests, installedPluginDeclarations, artifactProducerSources, artifactTypeDeclarationKey, artifactTypeDeclarations, existingPartitionPluginHost, DEMO_PROJECT_ID, isPreinstalledDefinition, LocalProjectDatabase, createPluginPlatform, molisWorkHostProjectReference, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { uninstallConnectionServices } from "@molis-ai/molis-work-service-connectors";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// W3-06 D0: the plumbing the Home-level services stand on. A plugin platform takes a position on its Home (the Home it can
// reach in process, or `null`, which says it reaches none), and a Host can be given plugins that exist only for a test or a
// probe (`pluginFixtures`). The services themselves (`services.homeStore`, `services.model`) come in D and E.

const PROBE = "b3184d49-a3d0-416e-9fa8-a4858e3076f6";
const SECOND = "db095889-db11-4a62-b8fa-bc8dcf85eac6";
const SHIPPED = "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb";

const shape = { scope: "project" as const, audiences: ["user" as const], subject_kinds: [], input_schema: { type: "object" } };
function hello(id: string): ActionDefinition<Record<string, never>, string> {
  return { capability_id: `${id}.hello`, operation: "query",
    action: { ...shape, title: "问候", description: "夹具插件的一个只读动作", kind: "query", effect: "read", permissions: [], output_schema: { type: "string" } } };
}

/** A plugin that exists only for the test: one read-only action, no permissions, no services. */
function probe(options: { pluginId?: string; execution?: "sandbox"; author?: string } = {}): PluginDefinition {
  const { pluginId = PROBE, execution, author = "fixture-probe" } = options;
  const action = hello(pluginId);
  const manifest: PluginManifest = { plugin_uuid: pluginId, name: pluginId,
    publisher: { publisher_id: author }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action] };
  return { manifest, ...(execution ? { execution } : {}),
    async start() { return { views: [], actions: [{ ...action, handle: async () => `hello from ${pluginId}` }] }; },
    async stop() {} };
}

function withDirectory(run: (directory: string) => Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "plugin-platform-home-"));
    try { await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
  };
}

/** A new Home with one project per name, each a real project database the Host can open. */
async function homeWithProjects(directory: string, ...names: string[]) {
  const home = mkdtempSync(join(directory, "home-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    const projects = [];
    for (const name of names) {
      const project = await catalog.createProject({ display_name: name, actor_id: "web-user" });
      projects.push(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
    }
    return { home, projects };
  } finally { catalog.close(); }
}

const asUser = (projectId: string): ActionCallContext => ({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });
const pluginsSeen = async (host: MolisWorkLocalHost, reference: { project_id: string; storage_key: string }, ...ids: string[]) =>
  (await host.actionClient(reference).discover(asUser(reference.project_id))).filter(row => ids.includes(row.provider.plugin_id ?? ""));
const fixtured = (home: string, ...project: PluginDefinition[]) => new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project } });

/** Everything `createPluginPlatform` needs except what the test is about: its Home. */
function platformParts(directory: string, reference?: { project_id: string; storage_key: string }) {
  const file = reference?.storage_key ?? join(mkdtempSync(join(directory, "board-")), "board.db");
  if (!reference) seedDemoBoard(file);
  const projectId = reference?.project_id ?? DEMO_PROJECT_ID;
  const store = new LocalProjectDatabase(file);
  const options = { actions: pluginActions(store, projectId), project_id: projectId, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) };
  return { store, options };
}

test("BFTC-02 BFTC-03 a project's database closed on its own leaves the shared artifact directory readable and the other project's installation usable",
  withDirectory(async directory => {
    const { home, projects } = await homeWithProjects(directory, "先关库", "仍开放");
    assert.notEqual(projects[0]!.project_id, projects[1]!.project_id);
    const inProject = (id: string) => artifactTypeDeclarations(artifactProducerSources(id, home));
    const installed = (id: string) => installedPluginDeclarations(home).some(entry => entry.plugin_id === id);
    const items = projects.map((reference, index) => {
      const parts = platformParts(directory, reference), pluginId = index === 0 ? PROBE : SECOND;
      const typeId = `example.project-${index}`, action = hello(pluginId);
      const preview = defineArtifactPreviewAction(`${pluginId}.preview`, "预览", []);
      const original = probe({ pluginId });
      const definition: PluginDefinition = { ...original,
        manifest: { ...original.manifest, actions: [action, preview],
          artifacts: { produces: [{ artifact_type_id: typeId, schema_version: 1, title: typeId,
            preview: { capability_id: preview.capability_id } }], consumes: [] } },
        async start() { return { views: [], actions: [
          { ...action, handle: async () => `hello from ${pluginId}` },
          { ...preview, handle: async () => ({ media_type: "text/plain", text: pluginId }) },
        ] }; } };
      const platform = createPluginPlatform({ ...parts.options, home: testPluginPlatformHome(home, () => undefined) });
      return { ...parts, platform, definition, pluginId, typeId, action };
    });
    try {
      for (const item of items) {
        const report = await item.platform.start([{ definition: item.definition }]);
        assert.deepEqual(report.failed, []);
        assert.deepEqual(report.running, [item.pluginId]);
        assert.equal(item.platform.runtime.list().find(record => record.plugin_id === item.pluginId)?.state, "running");
        assert.equal(inProject(item.options.project_id).get(artifactTypeDeclarationKey(item.pluginId, item.typeId))?.plugin_id, item.pluginId);
        assert.equal(installed(item.pluginId), true);
      }
      const [closed, open] = items as [typeof items[number], typeof items[number]];
      closed.store.close(); // Deliberately leave platform coordination alive: this must exercise db.open, not the normal close flag.
      assert.equal(closed.store.db.open, false);
      assert.equal(open.store.db.open, true);
      assert.equal(inProject(closed.options.project_id).has(artifactTypeDeclarationKey(closed.pluginId, closed.typeId)), false);
      assert.equal(inProject(open.options.project_id).get(artifactTypeDeclarationKey(open.pluginId, open.typeId))?.plugin_id, open.pluginId);
      assert.equal(effectivePluginManifests(open.options.project_id, home).some(manifest => manifest.plugin_uuid === closed.pluginId), false);
      // Its installation is the Home's (one install table, batch 109): still known to the open project, though nothing of it is in effect there.
      assert.equal(installed(closed.pluginId), true);
      assert.equal(installed(open.pluginId), true);
      assert.equal(await open.options.actions.client.invoke(asUser(open.options.project_id), open.action, {}), `hello from ${open.pluginId}`);
    } finally {
      const cleanup = await Promise.allSettled(items.map(async item => {
        try {
          await item.platform.closeCoordination();
          if (item.store.db.open) for (const record of item.platform.runtime.list()) {
            if (record.state === "running") await item.platform.runtime.stop(record.install_id);
          }
        } finally { item.store.close(); }
      }));
      for (const result of cleanup) if (result.status === "rejected") throw result.reason;
    }
    for (const item of items) assert.ok(!inProject(item.options.project_id).has(artifactTypeDeclarationKey(item.pluginId, item.typeId)));
  }));

// Decision 97: a plugin's name is its own word in the reader's language, whoever built it; the Manifest's `name` only where it gave none.
test("a plugin that is not built in is named by its own words in each language, as the artifact library lists its producers",
  withDirectory(async directory => {
    const { home, projects: [reference] } = await homeWithProjects(directory, "名字");
    const parts = platformParts(directory, reference), original = probe();
    const words = { zh: "幻灯片 Pro", en: "Slides Pro", ja: "スライド Pro" } as const;
    const manifest: PluginManifest = { ...original.manifest, name: words.zh, name_text: { key: "slides-pro.directory.name" },
      ui: { ...original.manifest.ui, locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "slides-pro" } } };
    const localePacks = () => pluginLocaleReader(manifest, path => {
      const locale = /locales\/(\w+)\.json$/u.exec(path)?.[1] as keyof typeof words | undefined;
      return locale && words[locale] ? JSON.stringify({ format_version: 1, owner: PROBE, locale, messages: { "slides-pro.directory.name": words[locale] } }) : null;
    });
    const platform = createPluginPlatform({ ...parts.options, home: testPluginPlatformHome(home, () => undefined) });
    try {
      assert.deepEqual((await platform.start([{ definition: { ...original, manifest }, localePacks }])).failed, []);
      for (const locale of ["zh", "en", "ja"] as const) {
        const source = runWithLocale(locale, () => artifactProducerSources(reference!.project_id, home).find(row => row.plugin_id === PROBE));
        assert.equal(source?.name, words[locale], locale);
      }
    } finally {
      await platform.closeCoordination();
      for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
      parts.store.close();
    }
  }));

test("a plugin platform takes a position on its Home: a Home it reaches or null; a caller that says nothing is refused, and the Home is not called while a plugin starts",
  withDirectory(async directory => {
    const silent = platformParts(directory);
    try {
      assert.throws(() => createPluginPlatform(silent.options as never), /Home/);
    } finally { silent.store.close(); }

    let asked = 0;
    const homes: Array<[string, Parameters<typeof createPluginPlatform>[0]["home"]]> = [
      ["null", null], ["a Home", testPluginPlatformHome(directory, () => { asked += 1; return undefined; })]];
    for (const [name, home] of homes) {
      const item = platformParts(directory);
      try {
        const platform = createPluginPlatform({ ...item.options, home });
        assert.deepEqual((await platform.start([{ definition: probe() }])).running, [PROBE], `a platform whose Home is ${name} runs a plugin`);
      } finally { item.store.close(); }
    }
    assert.equal(asked, 0, "the model injection is read when a call needs it, not when a plugin starts");
  }));

test("a plugin id may appear once in a start list: a fixture cannot stand in for a plugin the Host ships, and nothing of a refused list starts",
  withDirectory(async directory => {
    const item = platformParts(directory);
    try {
      const platform = createPluginPlatform({ ...item.options, home: null });
      await assert.rejects(platform.start([preinstalledEntry(platform, probe()), { definition: probe({ author: "a-second-copy" }) }]),
        new RegExp(PROBE.replaceAll(".", "\\.")));
      assert.deepEqual(platform.supervisor.states(), []);
    } finally { item.store.close(); }
  }));

test("a fixture given to a Host starts in the project's platform beside the shipped plugins, answers through the Host's action client, and is not a shipped plugin",
  withDirectory(async directory => {
    const { home, projects: [reference] } = await homeWithProjects(directory, "夹具");
    const fixture = probe(), host = fixtured(home, fixture);
    try {
      const rows = await pluginsSeen(host, reference!, PROBE, SHIPPED);
      const own = rows.filter(row => row.provider.plugin_id === PROBE);
      assert.deepEqual(own.map(row => [row.capability_id, row.availability.available]), [[`${PROBE}.hello`, true]]);
      assert.ok(rows.some(row => row.provider.plugin_id === SHIPPED), "the shipped plugins still start");
      // Not a preinstalled plugin (S-75 ⑥ admits it only as the test's own object). Like every in-process installation it answers as its
      // plugin id (`resolveActionProviderId`), which no preinstalled plugin can share (`assertInstallIdentity`).
      assert.equal(isPreinstalledDefinition(fixture), false);
      assert.equal(own[0]!.provider.provider_id, PROBE);
      assert.equal(await host.actionClient(reference!).invoke(asUser(reference!.project_id), hello(PROBE), {}), `hello from ${PROBE}`);
    } finally { await host.close(); }
  }));

test("fixtures belong to the Home of the Host that was given them: another Home's Host does not get them, and neither does the Host that comes after one that closed",
  withDirectory(async directory => {
    const { home: first, projects: [a1, a2, a3] } = await homeWithProjects(directory, "甲一", "甲二", "甲三");
    const { home: second, projects: [b1] } = await homeWithProjects(directory, "乙一");
    const ids = async (host: MolisWorkLocalHost, reference: { project_id: string; storage_key: string }) =>
      [...new Set((await pluginsSeen(host, reference, PROBE, SECOND)).map(row => row.provider.plugin_id))];
    const hostB = fixtured(second);
    try {
      const hostA = fixtured(first, probe());
      try {
        assert.deepEqual(await ids(hostA, a1!), [PROBE]);
        assert.deepEqual(await ids(hostB, b1!), [], "another Home's Host was not given it");
      } finally { await hostA.close(); }
      const hostC = fixtured(first, probe({ pluginId: SECOND, author: "fixture-second" }));
      try {
        assert.deepEqual(await ids(hostC, a2!), [SECOND], "the Host that follows has its own fixtures, not those of the one that closed");
      } finally { await hostC.close(); }
      const hostD = fixtured(first);
      try {
        assert.deepEqual(await ids(hostD, a3!), [], "a Host given none does not inherit the fixtures of one that closed");
      } finally { await hostD.close(); }
    } finally { await hostB.close(); }
  }));

test("a fixture that cannot run the way the Host runs a plugin stops the project's platform, instead of the test going on without the plugin it asked for",
  withDirectory(async directory => {
    const { home, projects: [named, sandboxed] } = await homeWithProjects(directory, "同名", "沙箱");
    let impostorStarts = 0;
    const impostorBase = probe({ pluginId: SHIPPED, author: "an-unsigned-copy" });
    const impostor: PluginDefinition = { ...impostorBase, async start(context) { impostorStarts += 1; return impostorBase.start(context); } };
    const shipping = fixtured(home, impostor);
    try {
      // RAC-565 / S-08 / S-15: a fixture sharing a shipped built-in's UUID neither replaces nor blocks the built-in and never starts.
      const seen = await pluginsSeen(shipping, named!, PROBE, SHIPPED);
      assert.equal(impostorStarts, 0, "the impostor fixture never starts");
      assert.equal(seen.some(row => row.capability_id === `${SHIPPED}.hello`), false, "the impostor fixture's action is never registered");
      assert.ok(seen.some(row => row.provider.plugin_id === SHIPPED), "the shipped built-in keeps running unblocked");
    } finally { await shipping.close(); }
    const unsupported = probe({ pluginId: SECOND, execution: "sandbox" });
    const partitionFixture: PluginDefinition = { ...unsupported, manifest: { ...unsupported.manifest,
      permissions: ["storage:private", "notes:read", "notes:write"].map(permission => ({ permission, reason: "访问测试笔记" })),
      databases: { partition: { version: 1,
        schema: "CREATE TABLE notes (id TEXT PRIMARY KEY);", read_permission: "notes:read", write_permission: "notes:write" } } } };
    const sandbox = fixtured(home, probe({ execution: "sandbox" }), partitionFixture);
    try {
      // B2R-02: cold reminder discovery keeps working without admitting unsupported project fixtures.
      const declared = existingPartitionPluginHost(home)!.plugins();
      assert.ok(declared.includes("e09bb1cc-e709-492a-a1f8-b27ed89514c8"));
      assert.ok(!declared.includes(SECOND));
      // A definition marked `execution: "sandbox"` is an installed code package, not a plugin the Host runs itself: assembling the
      // project's plugins refuses it with its reason (W3-06-F-01).
      await assert.rejects(pluginsSeen(sandbox, sandboxed!, PROBE, SECOND, SHIPPED), new RegExp(PROBE + ".*sandbox", "u"));
    } finally {
      // The Host cannot assemble that project's plugins to release them either; it says so, with the same reason.
      await assert.rejects(sandbox.close(), (error: unknown) => {
        const said = [error, ...(error instanceof AggregateError ? error.errors : [])].map(item => item instanceof Error ? item.message : String(item)).join(" ");
        assert.match(said, new RegExp(PROBE + ".*sandbox", "u"));
        return true;
      });
    }
  }));

function serviceProbe(pluginId: string): PluginDefinition {
  const definition = probe({ pluginId });
  definition.manifest.connection_services = [{
    service_id: "claimed", title: "Fixture", group_id: "work", summary: "A service", auth_kind: "token",
    auth: { methods: [{ kind: "token", label: "Token" }] }, capabilities: [{ label: "Read", fulfillment: "live" }],
  }];
  return definition;
}

function servicePlatform(directory: string) {
  const { options, store } = platformParts(directory);
  const platform = createPluginPlatform({ ...options, home: testPluginPlatformHome(directory) });
  return { ...platform, actions: options.actions.client, registry: options.actions.registry.registry, async close() {
    try {
      await platform.closeCoordination();
      for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id);
    } finally { platform.closeOwnedStores(); store.close(); }
  } };
}

test("RAC-490 restarting a plugin after its released service was claimed refuses the conflict without leaving its action or instance",
  withDirectory(async directory => {
    const platform = servicePlatform(directory), registry = await homeIntegrationRegistry(directory);
    let stopped = 0;
    const first = serviceProbe(PROBE);
    first.stop = async () => { stopped++; };
    try {
      assert.deepEqual((await platform.start([{ definition: first }])).running, [PROBE]);
      platform.supervisor.revoke(PROBE);
      assert.equal(registry.connectionService("claimed")?.owner, PROBE);
      uninstallConnectionServices(directory, PROBE);
      assert.equal(registry.connectionService("claimed"), undefined);
      await platform.start([{ definition: serviceProbe(SECOND) }]);
      assert.equal(registry.connectionService("claimed")?.owner, SECOND);
      const state = await platform.supervisor.enable(PROBE);
      assert.equal(state.status, "failed");
      assert.equal(state.code, "plugin.integration_declaration_conflict");
      assert.equal(platform.runtime.get(PROBE).state, "crashed");
      assert.equal(platform.runtime.get(PROBE).last_error_code, state.code);
      assert.equal(stopped, 2);
      assert.equal(platform.runtime.contribution(PROBE), null);
      assert.equal((await platform.actions.discover(asUser(DEMO_PROJECT_ID))).some(row => row.provider.plugin_id === PROBE), false);
      assert.equal(registry.connectionService("claimed")?.owner, SECOND);
      assert.equal(await platform.actions.invoke(asUser(DEMO_PROJECT_ID), hello(SECOND), {}), "hello from " + SECOND);
    } finally { await platform.close(); }
  }));

test("RAC-490 unresolved service words refuse only that start and the other activation reaches its listeners",
  withDirectory(async directory => {
    const platform = servicePlatform(directory), registry = await homeIntegrationRegistry(directory);
    const bad = serviceProbe(PROBE), seen: string[] = [];
    const prefix = pluginTextOwner(bad.manifest).prefix;
    bad.manifest.ui = { contributions: [], locales: { default: "en", available: ["en"], text_prefix: prefix } };
    let stopped = false;
    bad.stop = async () => { stopped = true; };
    platform.supervisor.observeActivation(id => seen.push(id));
    try {
      const result = await platform.start([{ definition: bad }, { definition: probe({ pluginId: SECOND }) }]);
      assert.deepEqual(result.running, [SECOND]);
      assert.equal(platform.supervisor.state(PROBE)?.code, "plugin.declaration_invalid");
      assert.equal(platform.runtime.get(PROBE).state, "crashed");
      assert.equal(stopped, true);
      assert.equal(registry.connectionService("claimed"), undefined);
      assert.deepEqual(seen, [SECOND]);
      assert.equal(await platform.actions.invoke(asUser(DEMO_PROJECT_ID), hello(SECOND), {}), "hello from " + SECOND);
    } finally { await platform.close(); }
  }));

test("RAC-490 revoking an old activation cannot detach the new instance in the same partition",
  withDirectory(async directory => {
    const prior = servicePlatform(directory), next = servicePlatform(directory), registry = await homeIntegrationRegistry(directory);
    try {
      for (const platform of [prior, next]) assert.deepEqual((await platform.start([{ definition: serviceProbe(PROBE) }])).running, [PROBE]);
      prior.supervisor.revoke(PROBE);
      assert.equal(registry.connectionService("claimed")?.owner, PROBE);
    } finally { await prior.close(); await next.close(); }
  }));

test("RAC-490 closing platform coordination keeps the service claim in the Home",
  withDirectory(async directory => {
    const platform = servicePlatform(directory), registry = await homeIntegrationRegistry(directory);
    try {
      await platform.start([{ definition: serviceProbe(PROBE) }]);
      assert.equal(registry.connectionService("claimed")?.owner, PROBE);
      const generation = registry.connectionService("claimed")!.generation;
      await platform.closeCoordination();
      assert.equal(registry.connectionService("claimed")?.owner, PROBE);
      assert.equal(registry.connectionService("claimed")?.generation, generation);
    } finally { await platform.close(); }
  }));

test("a service plugin still starting while its platform closes is stopped, not recorded as crashed",
  withDirectory(async directory => {
    const platform = servicePlatform(directory), registry = await homeIntegrationRegistry(directory);
    const starting = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
    const slow = serviceProbe(PROBE), start = slow.start.bind(slow);
    slow.start = async context => { starting.resolve(); await ready.promise; return start(context); };
    let stopped = 0;
    slow.stop = async () => { stopped++; };
    try {
      const started = platform.start([{ definition: slow }]);
      await starting.promise;
      assert.equal(registry.connectionService("claimed"), undefined);
      await platform.closeCoordination();
      ready.resolve();
      await started;
      assert.equal(registry.connectionService("claimed"), undefined);
      assert.equal(platform.runtime.get(PROBE).last_error_code, null);
    } finally { await platform.close(); }
    assert.equal(stopped, 1);
  }));

test("a stop that interrupts a start after its code ran still stops that code",
  withDirectory(async directory => {
    const platform = servicePlatform(directory), registry = await homeIntegrationRegistry(directory);
    const slow = serviceProbe(PROBE);
    const offered = () => platform.registry.descriptors().some(row => row.capability_id === hello(PROBE).capability_id);
    let stopped = 0, stopping: Promise<unknown> | undefined;
    slow.stop = async () => { stopped++; };
    platform.runtime.install({ definition: slow, deployment: "local", grants: slow.manifest.permissions.map(item => item.permission) });
    try {
      await assert.rejects(platform.runtime.start(PROBE, { beforeEffect: async () => {
        if (offered()) {
          assert.equal(registry.connectionService("claimed"), undefined);
          stopping = platform.runtime.stop(PROBE);
        }
      } }), { code: "plugin.state_invalid" });
      assert.ok(stopping);
      await stopping;
      assert.equal(stopped, 1);
      assert.equal(offered(), false);
      assert.equal(registry.connectionService("claimed"), undefined);
      assert.equal(platform.runtime.get(PROBE).last_error_code, null);
      assert.equal(platform.runtime.get(PROBE).state, "disabled");
    } finally { await platform.close(); }
  }));

test("RAC-490 reopening a partition gives the older installation the contested service even when its UUID sorts last",
  withDirectory(async directory => {
    const { home, projects: [reference] } = await homeWithProjects(directory, "先装的服务");
    const first = fixtured(home, serviceProbe(SECOND));
    try {
      await pluginsSeen(first, reference!, SECOND);
      assert.equal((await homeIntegrationRegistry(home)).connectionService("claimed")?.owner, SECOND);
    } finally { await first.close(); }
    const both = fixtured(home, serviceProbe(PROBE), serviceProbe(SECOND));
    try {
      await pluginsSeen(both, reference!, PROBE, SECOND);
      assert.equal((await homeIntegrationRegistry(home)).connectionService("claimed")?.owner, SECOND);
      assert.equal(existingPartitionPluginHost(home)?.failure(PROBE, reference!.project_id)?.code, "plugin.integration_declaration_conflict");
    } finally { await both.close(); }
  }));
