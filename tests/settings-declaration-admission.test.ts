import assert from "node:assert/strict";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, runningProjectPlatform } from "@molis-ai/molis-work-app-local-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginRuntimeReleaseArtifact, SqlitePluginRuntimeReleaseArtifactRepository, UNSIGNED_TRUST } from "@molis-ai/molis-work-plugin-runtime";
import { bindActionHandler, defineSettingsActions, parsePluginManifest, parsePluginPackageManifest } from "@molis-ai/molis-work-plugin-sdk";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

function definition(name: string, key: string, options: {
  next?: true; link?: string; start?(): Promise<void>; preflight?(): Promise<void>;
} = {}): PluginDefinition {
  const plugin_id = testPluginUuid(`com.example.admission.${name}`);
  const action = (operation: string) => ({ capability_id: `${plugin_id}.settings.${operation}`, version: 1, title: operation, description: operation, permissions: [] });
  const { read, write } = defineSettingsActions({ scope: "project", read: action("read"), write: { ...action("write"), effect: "local_write" } });
  return {
    manifest: { kind: "app", plugin_uuid: plugin_id, name, version: options.next ? "2.0.0" : "1.0.0",
      publisher: { publisher_id: "admission", signature: "settings-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "index.js" }],
      permissions: [], capabilities: { provides: [], consumes: [] }, ui: { contributions: [] },
      artifacts: { produces: [], consumes: [], ...(options.link ? { links: [{ kind: options.link, role: "output" as const }] } : {}) },
      actions: [read, write], settings_entries: { entries: [{ key, title: { key: `${plugin_id}.settings.title` }, layers: ["project"], schema: { type: "string" } }],
        read: { capability_id: read.capability_id, version: read.version }, write: { capability_id: write.capability_id, version: write.version } },
      ...(options.next ? { upgrade_compatibility: { compatible_from_versions: ["1.0.0"] } } : {}),
    },
    async start() {
      await options.start?.();
      return { kind: "app", actions: [bindActionHandler(read, () => ({ values: [] })), bindActionHandler(write, () => ({ values: [] }))] };
    },
    ...(options.preflight ? { validateUpgrade: options.preflight } : {}),
  };
}

const installInput = (definition: PluginDefinition) => ({ definition, deployment: "local" as const, grants: [], trust: UNSIGNED_TRUST });

test("SPC-C01: public Manifest parsing validates setting text, layers and the owner's exact action schema", () => {
  const { manifest } = definition("manifest", "sample.setting");
  assert.equal(parsePluginManifest(manifest), manifest);
  const pathOfRefusal = (path: string) => (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid"
    && (error.details as { problems: { path: string }[] }).problems.some(problem => problem.path === path);
  const changed = (change: (draft: PluginManifest) => void) => {
    const copy = structuredClone(manifest);
    change(copy);
    return () => parsePluginManifest(copy);
  };
  assert.throws(changed(draft => { draft.settings_entries!.read.version++; }), pathOfRefusal("settings_entries.read"));
  assert.throws(changed(draft => { draft.actions![1]!.action!.input_schema = { type: "object" }; }), pathOfRefusal("settings_entries.write"));
  // 113 W1-d: a settings write declares local_write or destructive; reading or starting a program is not a settings write.
  for (const effect of ["read", "exec", "external_send"] as const) {
    assert.throws(changed(draft => { Reflect.set(draft.actions![1]!.action!, "effect", effect); }), pathOfRefusal("settings_entries.write"), effect);
  }
  assert.throws(changed(draft => { Reflect.deleteProperty(draft.actions![1]!.action!, "effect"); }),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid" && /effect|效果/u.test(JSON.stringify(error.details ?? error.message)),
    "a settings write without an effect is refused, never read as a write");
  assert.doesNotThrow(changed(draft => { Reflect.set(draft.actions![1]!.action!, "effect", "destructive"); }), "a settings write that cannot be taken back declares destructive");
  assert.throws(changed(draft => { draft.settings_entries!.entries[0]!.title = { key: "somebody.else.title" }; }), pathOfRefusal("settings_entries.entries[0].title"));
  assert.throws(changed(draft => { Reflect.set(draft.settings_entries!.entries[0]!, "layers", ["task"]); }), pathOfRefusal("settings_entries.entries[0].layers"));
  assert.equal(parsePluginPackageManifest(manifest), manifest, "signed app packages accept valid settings_entries");
  assert.throws(() => parsePluginPackageManifest({ ...manifest, kind: "integration" }), pathOfRefusal("settings_entries"));
});

function usingDb<T>(path: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try { return run(db); } finally { db.close(); }
}

// Batch 109-3: every plugin is installed once, in the Home's one install table (`<Home>/plugin-runtime/plugin-runtime.db`), and runs in each
// partition that enables it. The per-project install tables and the Home Runtime for ordinary plugins these cases were first written over are
// gone, so "the project and the Home" became two partitions over the one table.
async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "molis-settings-admission-"));
  const projects = await withMolisWorkProjectCatalog({ homeDirectory: directory }, async catalog => [
    await catalog.createProject({ display_name: "A", actor_id: "owner" }),
    await catalog.createProject({ display_name: "B", actor_id: "owner" }),
  ]);
  const admitted = new Set<PluginDefinition>();
  const host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null, pluginFixtures: { installed: admitted } });
  t.after(async () => { try { await host.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  /** The Home's one install table, where every partition's installations and their archived releases are kept. */
  const installs = join(directory, "plugin-runtime", "plugin-runtime.db");
  const archive = (definition: PluginDefinition) => {
    admitted.add(definition);
    usingDb(installs, db => new SqlitePluginRuntimeReleaseArtifactRepository(db).save(createPluginRuntimeReleaseArtifact(definition.manifest, "export {}")));
  };
  return {
    installs, archive,
    /** The Runtime of a partition's main-library group, over the Home's install table. */
    async partition(index: number) {
      const project = projects[index]!;
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      await host.localPersonContext(reference);
      return host.withProject(reference, async running => {
        const platform = await runningProjectPlatform(running.store, running.project_id);
        assert.ok(platform);
        const runtime = platform.runtime;
        return { runtime, library: project.database_path, archive,
          install(definition: PluginDefinition) { archive(definition); return runtime.install(installInput(definition)).install; } };
      }, { activatePlugins: true });
    },
  };
}


// User decision 2026-11-28 (batch 109): a setting key is named under the plugin that declares it. Two different plugins may declare the same
// key, in one partition or in two, and neither stops the other installing, starting or changing version; only artifact names keep one owner
// across the Home (S-82). This replaces the earlier one-owner-per-key admission and its version claims.
test("SPC-C01 109: different plugins may declare the same setting key, in one partition or in two, and each installs and starts", { timeout: 60_000 }, async t => {
  const world = await setup(t), a = await world.partition(0), b = await world.partition(1);
  const first = definition("alpha", "sample.shared", { link: "sample.output" });
  const second = definition("beta", "sample.shared"), third = definition("gamma", "sample.shared");
  const record = a.install(first);
  assert.equal(record.state, "installed");
  assert.equal(b.install(first).install_id, record.install_id, "installed again from another partition, it is the same installation");
  const other = b.install(second);
  assert.equal(other.state, "installed", "another plugin declares the same key in another partition");
  const same = a.install(third);
  assert.equal(same.state, "installed", "and a third in the same partition");
  for (const [runtime, id] of [[a.runtime, record.install_id], [b.runtime, other.install_id], [a.runtime, same.install_id]] as const) {
    assert.equal((await runtime.start(id)).install.state, "running");
  }
  await a.runtime.stop(record.install_id);
  assert.equal((await a.runtime.start(record.install_id)).install.state, "running", "starting again is not refused by the others' keys");
  // Artifact names still have one owner across the Home: a second plugin with the same link kind is refused in either partition.
  for (const partition of [a, b]) {
    assert.throws(() => partition.install(definition("other-link", "sample.distinct", { link: "sample.output" })),
      { code: "plugin.definition_conflict", message: /链接种类 sample\.output 已由/ });
  }
  assert.throws(() => b.install(definition("delta", "sample.shared", { link: "sample.output" })), (error: unknown) =>
    error instanceof ActionError && error.code === "plugin.definition_conflict" && !error.message.includes("设置键"), "the refusal names the link kind, never the setting key");
});

test("SPC-C01 109: a version switch may add a key another plugin declares, and keeps working whatever the other does", { timeout: 60_000 }, async t => {
  const world = await setup(t), project = await world.partition(0), elsewhere = await world.partition(1);
  const first = definition("first", "sample.original"), upgraded = definition("first", "sample.contested", { next: true });
  const previous = project.install(first);
  await project.runtime.start(previous.install_id);
  const rival = elsewhere.install(definition("rival", "sample.contested"));
  await elsewhere.runtime.start(rival.install_id);
  world.archive(upgraded);
  const moved = await project.runtime.upgrade({ install_id: previous.install_id, definition: upgraded });
  assert.equal(moved.install.version, "2.0.0");
  assert.equal(project.runtime.get(previous.install_id).state, "running");
  assert.equal(elsewhere.runtime.get(rival.install_id).state, "running");
  const claimant = elsewhere.install(definition("claimant", "sample.original"));
  assert.equal(claimant.state, "installed", "the key the switch left behind was never anyone's to hold");
});

test("SPC-C01 109-3: an unreadable partition library does not stop another partition's install", { timeout: 60_000 }, async t => {
  const world = await setup(t), a = await world.partition(0), b = await world.partition(1);
  // A partition's library holds no installation: one that cannot be opened is not read, and installs elsewhere go on, artifact names included.
  const aside = b.library + ".unavailable";
  await rename(b.library, aside);
  try {
    assert.equal(a.install(definition("local", "sample.local")).state, "installed");
    assert.equal(a.install(definition("linked", "sample.linked", { link: "sample.unread" })).state, "installed");
    assert.throws(() => a.install(definition("again", "sample.local", { link: "sample.unread" })),
      { code: "plugin.definition_conflict", message: /链接种类 sample\.unread 已由/ }, "and artifact names are still checked across the Home");
  } finally { await rename(aside, b.library); }
});
