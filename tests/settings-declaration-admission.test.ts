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
import { createPluginRuntimeReleaseArtifact, PluginRuntime, SqlitePluginRuntimeReleaseArtifactRepository, SqlitePluginRuntimeRepository, UNSIGNED_TRUST } from "@molis-ai/molis-work-plugin-runtime";
import { bindActionHandler, defineSettingsActions, parsePluginManifest, parsePluginPackageManifest } from "@molis-ai/molis-work-plugin-sdk";

const conflict = (key: string) => (error: unknown) =>
  error instanceof ActionError && error.code === "plugin.definition_conflict" && error.message.includes(`设置键 ${key} 已由`);

function definition(name: string, key: string, options: {
  next?: true; link?: string; start?(): Promise<void>; preflight?(): Promise<void>;
} = {}): PluginDefinition {
  const plugin_id = `com.example.admission.${name}`;
  const action = (operation: string) => ({ capability_id: `${plugin_id}.settings.${operation}`, version: 1, title: operation, description: operation, permissions: [] });
  const { read, write } = defineSettingsActions({ scope: "project", read: action("read"), write: action("write") });
  return {
    manifest: { schema_version: 1, host_api_version: 1, kind: "app", plugin_id, name, version: options.next ? "2.0.0" : "1.0.0",
      publisher: { publisher_id: "admission", signature: "settings-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "index.js" }],
      permissions: [], capabilities: { provides: [], consumes: [] }, ui: { contributions: [] },
      artifacts: { produces: [], consumes: [], ...(options.link ? { links: [{ kind: options.link, role: "output" as const }] } : {}) },
      actions: [read, write], settings_entries: { entries: [{ key, title: { key: `${name}.settings.title` }, layers: ["project"], schema: { type: "string" } }],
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
// partition that enables it. A settings key therefore has one owner across the Home, whichever partition's Runtime installs or starts the
// plugin. The per-project install tables and the Home Runtime for ordinary plugins these cases were first written over are gone, so "the
// project and the Home" became two partitions over the one table.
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

test("SPC-C01 109-3: a settings key has one owner across the Home's one install table, whichever partition installs it; the same installation in another partition is not its own rival", { timeout: 60_000 }, async t => {
  const world = await setup(t), a = await world.partition(0), b = await world.partition(1);
  const first = definition("alpha", "sample.shared", { link: "sample.output" });
  const second = definition("beta", "sample.shared");
  const record = a.install(first);
  assert.equal(record.state, "installed");
  assert.equal(b.install(first).install_id, record.install_id, "installed again from another partition, it is the same installation");
  assert.throws(() => b.install(second), conflict("sample.shared"), "another plugin cannot take the key from another partition");
  assert.throws(() => a.install(second), conflict("sample.shared"));

  await a.runtime.stop(record.install_id);
  assert.equal(a.runtime.get(record.install_id).state, "disabled");
  assert.throws(() => b.install(second), conflict("sample.shared"), "disabled keeps the key");
  await a.runtime.uninstall(record.install_id, { retain_private_data: true });
  assert.equal(b.runtime.get(record.install_id).retain_private_data, true, "both partitions read the one installation's row");
  assert.equal(b.install(second).state, "installed", "uninstall frees settings while preserving private data");
  assert.throws(() => a.install(first), conflict("sample.shared"), "the new owner holds the key in every partition");
  assert.throws(() => b.install(definition("other-link", "sample.distinct", { link: "sample.output" })),
    { code: "plugin.definition_conflict", message: /链接种类 sample\.output 已由/ }, "an artifact link keeps the Home-wide retained-data rule");
});

test("SPC-C01 109-3: starting rechecks installed settings, and an unreadable partition library does not stop another partition's install", { timeout: 60_000 }, async t => {
  const world = await setup(t), a = await world.partition(0), b = await world.partition(1);
  const first = definition("owner", "sample.enable"), earlier = definition("earlier", "sample.enable");
  const firstRecord = a.install(first);
  await a.runtime.stop(firstRecord.install_id);
  // An installation written straight into the Home's table, past every admission check, takes the key while the first is off.
  world.archive(earlier);
  const existing = usingDb(world.installs, db => new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, { hostIds: new Set() })
    .install(installInput(earlier)).install);
  await assert.rejects(a.runtime.start(firstRecord.install_id), conflict("sample.enable"));
  assert.equal(a.runtime.get(firstRecord.install_id).state, "disabled");

  // A retained record can have a damaged release. Settings ignore it before trying to decode the archive.
  usingDb(world.installs, db => db.prepare("UPDATE plugin_runtime_release_artifacts SET artifact_json = '{}' WHERE plugin_id = ?").run(earlier.manifest.plugin_id));
  await a.runtime.uninstall(existing.install_id, { retain_private_data: true });
  assert.equal((await a.runtime.start(firstRecord.install_id)).install.state, "running");

  // A partition's library holds no installation: one that cannot be opened is not read, and installs elsewhere go on.
  const aside = b.library + ".unavailable";
  await rename(b.library, aside);
  try {
    assert.equal(a.install(definition("local", "sample.local")).state, "installed");
    assert.throws(() => a.install(definition("again", "sample.local")), conflict("sample.local"), "and the key is still checked across the Home");
  } finally { await rename(aside, b.library); }
});

test("SPC-C01: a racing installation wins the new key during async upgrade preflight", { timeout: 60_000 }, async t => {
  const world = await setup(t), project = await world.partition(0), rival = await world.partition(1);
  const first = definition("first", "sample.original"), entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const upgraded = definition("first", "sample.contested", { next: true, async preflight() { entered.resolve(); await resume.promise; } });
  const previous = project.install(first);
  await project.runtime.start(previous.install_id);
  world.archive(upgraded);
  // A start-time refusal could also restore the old row. Fail if the candidate reaches the actual write at all: the trigger is on the Home's
  // one install table itself, so it holds for the Host's own connection to it as well.
  usingDb(world.installs, db => db.exec(`
    CREATE TRIGGER reject_candidate_save BEFORE UPDATE ON plugin_runtime_installs
    WHEN json_extract(NEW.record_json, '$.plugin_id') = 'com.example.admission.first'
      AND json_extract(NEW.record_json, '$.version') = '2.0.0'
    BEGIN
      SELECT RAISE(ABORT, 'candidate installation was written before settings admission');
    END
  `));
  const attempt = project.runtime.upgrade({ install_id: previous.install_id, definition: upgraded });
  const upgrading = assert.rejects(attempt, conflict("sample.contested"));
  try {
    await Promise.race([entered.promise, attempt.then(() => assert.fail("upgrade skipped preflight"))]);
    assert.equal(project.runtime.get(previous.install_id).version, "1.0.0");
    assert.equal(rival.install(definition("rival", "sample.contested")).state, "installed", "another partition's install takes the key first");
  } finally { resume.resolve(); await upgrading; usingDb(world.installs, db => db.exec("DROP TRIGGER IF EXISTS reject_candidate_save")); }
  assert.equal(project.runtime.get(previous.install_id).version, "1.0.0");
  assert.equal(project.runtime.get(previous.install_id).state, "running");
});

for (const outcome of ["success", "failure", "cancel"] as const) {
  test(`SPC-C01: an async candidate start holds the old key across partitions through ${outcome}`, { timeout: 60_000 }, async t => {
    const world = await setup(t), a = await world.partition(0), b = await world.partition(1);
    const [owner, rival] = outcome === "success" ? [a, b] as const : [b, a] as const;
    const original = definition("switch", "sample.old");
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const target = definition("switch", "sample.new", { next: true, async start() {
      entered.resolve();
      await resume.promise;
      if (outcome === "failure") throw new Error("candidate start failed");
    } });
    const record = owner.install(original);
    await owner.runtime.start(record.install_id);
    owner.archive(target);
    const cancellation = new AbortController();
    const before = owner.runtime.get(record.install_id);
    const candidate = owner.runtime.upgrade({ install_id: record.install_id, definition: target, assertCurrent: () => cancellation.signal.throwIfAborted() });
    const settled = outcome === "success" ? candidate : assert.rejects(candidate, outcome === "failure" ? { code: "plugin.executor_failed" } : { name: "AbortError" });
    const claimant = definition("new-owner", "sample.old");
    try {
      await Promise.race([entered.promise, candidate.then(() => assert.fail("upgrade skipped candidate start"))]);
      assert.equal(owner.runtime.get(record.install_id).version, "2.0.0", "candidate is actually saved");
      assert.throws(() => rival.install(claimant), conflict("sample.old"), "old key still has its original owner");
      if (outcome === "cancel") {
        cancellation.abort();
        assert.throws(() => rival.install(claimant), conflict("sample.old"), "request cancellation does not release a key while restoration can still happen");
      }
    } finally { resume.resolve(); await settled; }
    const after = owner.runtime.get(record.install_id);
    assert.equal(after.state, "running");
    assert.equal(after.installation_generation, before.installation_generation);
    if (outcome === "success") {
      assert.equal(after.version, "2.0.0");
      assert.equal(rival.install(claimant).state, "installed", "a successful activation frees the old key");
    } else {
      assert.equal(after.version, "1.0.0");
      assert.equal(after.manifest_digest, before.manifest_digest);
      assert.throws(() => rival.install(claimant), conflict("sample.old"), "the restored record owns the old key");
      assert.equal(rival.install(definition("candidate-key", "sample.new")).state, "installed");
    }
  });
}
