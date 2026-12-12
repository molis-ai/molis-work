import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, homelessInstallDatabase, seedDemoBoard, registerHostCode, HOST_CODE_OWNERS } from "@molis-ai/molis-work-app-local-host";
import { MemoryPluginRuntimeRepository, PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";

// Install means grant (user decision 2026-11-28, docs/releases/POLICY.md section 7.8): a plugin holds every permission its Manifest
// declares. A plugin that ships with the Host holds them at every start and every build it follows, whatever its record or its start
// entry says; a fresh install of any other plugin holds them too. Nothing narrows a record after install: the person's switch is kept in
// the permission service (perm-11b), so a narrower record below is one written straight into the install table.

const PLUGIN_ID = "12e73bbe-3d48-453a-a618-0f63331bafd7";
const CORE = { permission: "grants:core", reason: "插件没有它就不能运行" } as const;
const EXTRA = { permission: "grants:extra", reason: "插件的一部分功能要用它" } as const;
const NEWER = { permission: "grants:newer", reason: "只有新构建声明的能力" } as const;
const CALLER_PERMISSIONS = [CORE.permission, EXTRA.permission, NEWER.permission];

const USE_EXTRA: ActionDefinition<Record<string, never>, string> = {
  capability_id: "grants.use-extra", operation: "query",
  action: { title: "用那项权限", description: "安装持有那项权限才可用", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [EXTRA.permission],
    subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "string" } },
};

function build(version: string, permissions: PluginManifest["permissions"]): PluginDefinition {
  const manifest: PluginManifest = {
    plugin_uuid: PLUGIN_ID, name: `Bundled grants fixture ${version}`, kind: "app",
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions, capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [USE_EXTRA],
  };
  return { manifest, async start() { return { kind: "app", views: [], actions: [{ ...USE_EXTRA, handle: () => "used" }] }; }, async stop() {} };
}

/** A start-list entry for a plugin that ships with the Host, with the release adapter every such entry has, so each start archives its build. */
function bundled(definition: PluginDefinition, grants?: string[]) {
  return { definition: registerHostCode(definition), ...grants ? { grants } : {} };
}

/** One Host process over the project database in `directory`: the platform the way a start builds it. */
function hostProcess(directory: string) {
  const file = join(directory, "board.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  const platform = createPluginPlatform({
    actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
    ui: new UiHost(), home: null, privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
  });
  const grants = () => platform.runtime.list().find(record => record.plugin_id === PLUGIN_ID)!.grants;
  const installId = () => platform.runtime.list().find(record => record.plugin_id === PLUGIN_ID)!.install_id;
  /** Whether the action that needs EXTRA can be called, as the person's page would see it. */
  const availability = async () => (await actions.client.discover({ actor_id: "tester", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: CALLER_PERMISSIONS }))
    .find(row => row.capability_id === USE_EXTRA.capability_id)?.availability;
  return { store, platform, grants, installId, availability };
}

function withDirectory(run: (directory: string) => Promise<void>) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), "bundled-grants-"));
    try { await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
  };
}

test("a plugin is installed with every permission its Manifest declares, bundled or not, so an action that needs any of them works",
  withDirectory(async directory => {
    const bundled = hostProcess(directory);
    try {
      const report = await bundled.platform.start([{ definition: registerHostCode(build("1.0.0", [CORE, EXTRA])) }]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.deepEqual(bundled.grants(), [CORE.permission, EXTRA.permission]);
      assert.deepEqual(await bundled.availability(), { available: true });
    } finally { bundled.store.close(); }

    mkdirSync(join(directory, "other"));
    const other = hostProcess(join(directory, "other"));
    try {
      const report = await other.platform.start([{ definition: build("1.0.0", [CORE, EXTRA]) }]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.deepEqual(other.grants(), [CORE.permission, EXTRA.permission], "the consent at install allows every declared permission");
      assert.deepEqual(await other.availability(), { available: true });
    } finally { other.store.close(); }
  }));

/**
 * An installation record stored with fewer grants than its Manifest declares, which no Host path writes (install means grant): written
 * straight into the install table while the plugin is stopped, then started again.
 */
async function narrowTo(host: ReturnType<typeof hostProcess>, grants: string[]) {
  const installId = host.installId();
  await host.platform.runtime.stop(installId);
  // A platform without a Home keeps its install table beside its library (`homelessInstallDatabase`).
  const table = new SqlitePluginRuntimeRepository(homelessInstallDatabase(host.store.db));
  table.save({ ...table.get(installId)!, grants });
  await host.platform.runtime.start(installId);
}

test("a bundled record that lost a declared permission holds it again at the next start of the same build, which is not refused as a silent grant change",
  withDirectory(async directory => {
    const first = hostProcess(directory);
    try {
      await first.platform.start([bundled(build("1.0.0", [CORE, EXTRA]))]);
      await narrowTo(first, [CORE.permission]);
      assert.deepEqual(first.grants(), [CORE.permission]);
      assert.equal((await first.availability())?.available, false, "while the installation does not hold it the action that needs it is unavailable");
    } finally { first.store.close(); }

    for (let start = 2; start <= 4; start++) {
      const next = hostProcess(directory);
      try {
        const report = await next.platform.start([bundled(build("1.0.0", [CORE, EXTRA]))]);
        assert.deepEqual(report.failed, [], `start ${start}: plugin.state_invalid would be the refusal of a changed grant by a repeated install`);
        assert.deepEqual(report.running, [PLUGIN_ID]);
        assert.deepEqual(next.grants(), [CORE.permission, EXTRA.permission], `start ${start}: the Host build holds every declared permission`);
        assert.deepEqual(await next.availability(), { available: true });
      } finally { next.store.close(); }
    }
  }));

test("following a newer build holds every permission it declares, new ones included, and the install stays the same one",
  withDirectory(async directory => {
    const first = hostProcess(directory);
    let installId = "";
    try {
      await first.platform.start([bundled(build("1.0.0", [CORE, EXTRA]))]);
      installId = first.installId();
      await narrowTo(first, [CORE.permission]);
    } finally { first.store.close(); }

    const second = hostProcess(directory);
    try {
      const report = await second.platform.start([bundled(build("1.1.0", [CORE, EXTRA, NEWER]))]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.equal(second.installId(), installId, "the same installation, so its private data stays attached");
      assert.deepEqual(second.grants(), [CORE.permission, EXTRA.permission, NEWER.permission]);
      assert.deepEqual(await second.availability(), { available: true });
    } finally { second.store.close(); }
  }));

test("a permission a newer bundled build no longer declares is dropped, and the others stay held", withDirectory(async directory => {
  const first = hostProcess(directory);
  try {
    await first.platform.start([bundled(build("1.0.0", [CORE, EXTRA, NEWER]))]);
    assert.deepEqual(first.grants(), [CORE.permission, EXTRA.permission, NEWER.permission]);
  } finally { first.store.close(); }

  const second = hostProcess(directory);
  try {
    const report = await second.platform.start([bundled(build("1.1.0", [CORE, EXTRA]))]);
    assert.deepEqual(report.running, [PLUGIN_ID]);
    assert.deepEqual(second.grants(), [CORE.permission, EXTRA.permission]);
  } finally { second.store.close(); }
}));

// The list a Supervisor entry names for itself is not looked at when the entry is bundled: the Host build holds every declared permission.
test("a bundled entry that names fewer grants than its Manifest declares is installed with every declared permission", withDirectory(async directory => {
  const first = hostProcess(directory);
  try {
    const report = await first.platform.start([{ definition: registerHostCode(build("1.0.0", [CORE, EXTRA])), grants: [CORE.permission] }]);
    assert.deepEqual(report.failed, []);
    assert.deepEqual(report.running, [PLUGIN_ID]);
    assert.deepEqual(first.grants(), [CORE.permission, EXTRA.permission], "the entry's own list narrows nothing for a plugin that ships with the Host");
    assert.deepEqual(await first.availability(), { available: true });
  } finally { first.store.close(); }
}));

test("a bundled entry that names fewer grants than its Manifest declares starts again and again, not only the first two times", withDirectory(async directory => {
  const outcomes: Array<{ failed: Array<string | null | undefined>; running: string[]; grants: string[] }> = [];
  for (let start = 1; start <= 5; start++) {
    const host = hostProcess(directory);
    try {
      const report = await host.platform.start([{ definition: registerHostCode(build("1.0.0", [CORE, EXTRA])), grants: [CORE.permission] }]);
      outcomes.push({ failed: report.failed.map(failure => failure.code), running: report.running, grants: host.grants() });
    } finally { host.store.close(); }
  }
  const every = { failed: [], running: [PLUGIN_ID], grants: [CORE.permission, EXTRA.permission] };
  assert.deepEqual(outcomes, [every, every, every, every, every], "a repeated install is not a silent grant change (plugin.state_invalid), whichever start it is");
}));

test("PluginRuntime.install with host trust records every declared permission whatever grants it is given, and installing again replays; without it the install records what it is given, or every declared permission when it is given none",
  () => {
    const declared = [CORE.permission, EXTRA.permission];
    for (const given of [undefined, [], [CORE.permission], declared]) {
      const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
      const definition = build("1.0.0", [CORE, EXTRA]);
      const label = JSON.stringify(given);
      const installed = runtime.install({ definition: registerHostCode(definition), deployment: "local", ...(given ? { grants: given } : {}) });
      assert.deepEqual(installed.install.grants, declared, `grants ${label}: a plugin that ships with the Host holds what its Manifest declares`);
      for (const again of [undefined, [CORE.permission], declared]) {
        const repeated = runtime.install({ definition: registerHostCode(definition), deployment: "local", ...(again ? { grants: again } : {}) });
        assert.equal(repeated.replayed, true, `grants ${label}, then ${JSON.stringify(again)}: the same build again changes nothing`);
        assert.deepEqual(repeated.install.grants, declared);
      }
    }

    const other = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
    const definition = build("1.0.0", [CORE, EXTRA]);
    assert.deepEqual(other.install({ definition, deployment: "local", grants: [CORE.permission] }).install.grants, [CORE.permission], "any other plugin gets what it was given");
    assert.throws(() => other.install({ definition, deployment: "local", grants: declared }),
      (error: unknown) => (error as { code?: string }).code === "plugin.state_invalid", "and a repeated install that names other grants is still a silent grant change");
    const plain = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
    assert.deepEqual(plain.install({ definition, deployment: "local" }).install.grants, declared, "given none, it holds every declared permission");
  });

test("PluginRuntime.install with host trust gives a narrowed record every declared permission back, and following a build adds what the new build declares",
  () => {
    const repository = new MemoryPluginRuntimeRepository(), runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
    const definition = build("1.0.0", [CORE, EXTRA]);
    const installId = runtime.install({ definition: registerHostCode(definition), deployment: "local" }).install.install_id;
    // A record stored narrower than its Manifest declares (no Host path writes one): written straight into the install table.
    repository.save({ ...repository.get(installId)!, grants: [CORE.permission] });
    const again = runtime.install({ definition: registerHostCode(definition), deployment: "local" });
    assert.equal(again.install.install_id, installId);
    assert.deepEqual(again.install.grants, [CORE.permission, EXTRA.permission]);

    const followed = runtime.install({ definition: registerHostCode(build("1.1.0", [CORE, EXTRA, NEWER])), deployment: "local" });
    assert.equal(followed.install.install_id, installId);
    assert.deepEqual(followed.install.grants, [CORE.permission, EXTRA.permission, NEWER.permission]);
  });

// Every permission without asking is for code the Host ships (whether in-process or in the confined ExtensionHost without a
// `package_digest`). An installed package (carrying a `package_digest`) runs in isolation under what the person consented to at install,
// never a grant of everything by ownership. A packaged definition the Host registered as its own code (a mistake in the Host's own
// composition) is refused rather than honoured as a grant of everything.
test("a packaged sandboxed definition is never granted everything because the Host registered it as its own: the install is refused, with grants or without, and the supervisor records nothing",
  withDirectory(async directory => {
    const packaged = { ...build("1.0.0", [CORE, EXTRA]), execution: "sandbox" as const, package_digest: "a".repeat(64) };
    // Ownership is of the very object the Host registered: the registered one is a copy, so `packaged` itself stays unowned.
    const registered = registerHostCode({ ...packaged });
    const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
    for (const grants of [undefined, [], [CORE.permission], [CORE.permission, EXTRA.permission]]) {
      assert.throws(() => runtime.install({ definition: registered, deployment: "local", ...(grants ? { grants } : {}) }),
        (error: unknown) => (error as { code?: string }).code === "plugin.grant_denied", `grants ${JSON.stringify(grants)}`);
    }
    assert.deepEqual(runtime.list(), []);
    // Not registered as the Host's, with the grants the person confirmed: unchanged, and it holds exactly those.
    assert.deepEqual(runtime.install({ definition: packaged, deployment: "local", grants: [CORE.permission] }).install.grants, [CORE.permission]);

    const host = hostProcess(directory);
    try {
      const report = await host.platform.start([{ definition: registered, grants: [CORE.permission] }]);
      assert.deepEqual(report.running, []);
      assert.deepEqual(report.failed.map(failure => failure.code), ["plugin.grant_denied"]);
      assert.deepEqual(host.platform.runtime.list(), [], "nothing was installed, so nothing holds a permission");
    } finally { host.store.close(); }
  }));

test("SLIM-03 defaultGrants preserves held grants across uninstall and reinstall of the same UUID instead of resetting them",
  withDirectory(async directory => {
    const first = hostProcess(directory);
    const definition = build("1.0.0", [CORE, EXTRA]);
    try {
      const report = await first.platform.start([{ definition, grants: [CORE.permission] }]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.deepEqual(first.grants(), [CORE.permission]);
      await first.platform.runtime.uninstall(first.installId(), { retain_private_data: true });
      assert.equal(first.platform.runtime.get(first.installId()).state, "uninstalled");
    } finally { first.store.close(); }

    const second = hostProcess(directory);
    try {
      const report = await second.platform.start([{ definition }]);
      assert.deepEqual(report.running, [PLUGIN_ID]);
      assert.deepEqual(second.grants(), [CORE.permission], "reinstalling via supervisor without explicit grants preserves the uninstalled UUID's held grants");
    } finally { second.store.close(); }
  }));
