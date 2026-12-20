import { openPluginTestDatabase } from "./fixtures/plugin-test-database.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { PluginRuntime, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { declarationManifest } from "./fixtures/declaration-manifest.js";
import type { PluginPrivateStorage, PluginDefinition, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
/** The kind each Runtime refusal carries (P1-20): a denied grant is forbidden, a definition clash a conflict, the rest invalid. */
const runtimeRefusalKind = (code: string) => code === "plugin.grant_denied" ? "forbidden" : code === "plugin.definition_conflict" ? "conflict" : "invalid";

const storageManifest = parsePluginManifest(declarationManifest({
  permissions: [{ permission: "storage:private", reason: "Save drafts" }],
}));

test("Plugin private storage persists opaque values, isolates installations and rejects revoked or missing grants", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-private-"));
  const file = join(directory, "private.db");
  let db = openPluginTestDatabase(file);
  let owner = new SqlitePluginPrivateStorage(db);
  // Decision 70: an installation is its plugin UUID, so another plugin is the one place private values must not reach.
  const ORIGINAL = storageManifest.plugin_uuid, OTHER = "7d0c1f4e-2b8a-4c3d-9e6f-5a1b2c3d4e5f";
  async function install(pluginId: string, grant = true) {
    const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
    let storage!: PluginPrivateStorage;
    const manifest = { ...storageManifest, plugin_uuid: pluginId };
    const definition: PluginDefinition = { manifest, async start(context) {
      storage = owner.forPlugin(context, manifest);
      return {};
    } };
    const result = runtime.install({ definition, deployment: "local",
      grants: grant ? ["storage:private"] : [] });
    await runtime.start(result.install.install_id);
    return { runtime, storage, installId: result.install.install_id };
  }
  try {
    const original = await install(ORIGINAL);
    const other = await install(OTHER);
    const denied = await install(ORIGINAL, false);
    const value = JSON.stringify({ note: "一条私人记录", custom: ["'", "<p>", null, 17] });
    original.storage.set("../../outside", value);
    assert.equal(original.storage.get("../../outside"), value);
    assert.equal(existsSync(join(directory, "outside")), false, "keys are data, not file paths");
    assert.equal(other.storage.get("../../outside"), null);
    other.storage.set("../../outside", "another plugin");
    assert.throws(() => denied.storage.get("../../outside"), (error: unknown) => (error instanceof ActionError && error.kind === "forbidden")
      && error.code === "plugin.grant_denied");
    assert.throws(() => denied.storage.set("../../outside", "overwrite"), (error: unknown) => (error instanceof ActionError && ["plugin.manifest_invalid","plugin.definition_missing","plugin.definition_conflict","plugin.entrypoint_missing","plugin.grant_denied","plugin.state_invalid","plugin.install_replaced","plugin.executor_failed","plugin.contribution_unredeemed","plugin.quarantined","plugin.upgrade_required","plugin.kept_data_incompatible","plugin.upgrade_validation_missing"].includes(error.code) && error.kind === runtimeRefusalKind(error.code)));
    assert.equal(original.storage.get("../../outside"), value);
    await original.runtime.uninstall(original.installId);
    assert.throws(() => original.storage.set("../../outside", "stale"), (error: unknown) => (error instanceof ActionError && ["plugin.manifest_invalid","plugin.definition_missing","plugin.definition_conflict","plugin.entrypoint_missing","plugin.grant_denied","plugin.state_invalid","plugin.install_replaced","plugin.executor_failed","plugin.contribution_unredeemed","plugin.quarantined","plugin.upgrade_required","plugin.kept_data_incompatible","plugin.upgrade_validation_missing"].includes(error.code) && error.kind === runtimeRefusalKind(error.code)));
    db.close();
    db = openTestSqlite(file);
    owner = new SqlitePluginPrivateStorage(db);
    const recovered = await install(ORIGINAL);
    assert.equal(recovered.installId, original.installId);
    assert.equal(recovered.storage.get("../../outside"), value);
    assert.equal(recovered.storage.delete("absent"), false);
    assert.equal(recovered.storage.delete("../../outside"), true);
    assert.equal(recovered.storage.get("../../outside"), null);
    const stillOther = await install(OTHER);
    assert.equal(stillOther.storage.get("../../outside"), "another plugin");
    await stillOther.runtime.uninstall(stillOther.installId, { retain_private_data: false });
    owner.deleteInstallationData(stillOther.installId);
    const cleared = await install(OTHER);
    assert.equal(cleared.storage.get("../../outside"), null);
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("startup never replaces an installation with other content; an explicit replacement preserves private drafts", async () => {
  const { MemoryPluginRuntimeRepository } = await import("@molis-ai/molis-work-plugin-runtime");
  const repository = new MemoryPluginRuntimeRepository();
  const db = openPluginTestDatabase(":memory:");
  const owner = new SqlitePluginPrivateStorage(db);
  let storage!: PluginPrivateStorage;
  const make = (content: string): PluginDefinition => {
    const manifest = { ...storageManifest, summary: content };
    return {
      manifest,
      async start(context) { storage = owner.forPlugin(context, manifest); return {}; },
    };
  };
  const old = make("first content"), next = make("other content");
  const grants = ["storage:private"];
  try {
    const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
    const first = runtime.install({ definition: old, deployment: "local", grants });
    await runtime.start(first.install.install_id);
    storage.set("draft:one", "未发送的需求");
    const restarted = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
    assert.throws(() => restarted.install({ definition: next, deployment: "local" }), { code: "plugin.upgrade_required", text_key: "workbench.plugin-runtime.error.confirm-replacement" });
    assert.equal(restarted.get(first.install.install_id).manifest_digest, first.install.manifest_digest);
    assert.equal(restarted.get(first.install.install_id).grants.join(","), grants.join(","));
    const changed = await restarted.upgrade({ install_id: first.install.install_id, definition: next });
    assert.equal(changed.operation, "upgrade");
    assert.equal(changed.install.install_id, first.install.install_id);
    assert.notEqual(changed.install.manifest_digest, first.install.manifest_digest);
    assert.equal(storage.get("draft:one"), "未发送的需求");
    const freshRuntime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS });
    const changedAgain = { ...next, manifest: { ...next.manifest, name: "Different manifest" } };
    assert.throws(() => freshRuntime.install({ definition: changedAgain, deployment: "local", grants }), { code: "plugin.upgrade_required", text_key: "workbench.plugin-runtime.error.confirm-replacement" });
    await restarted.stop(changed.install.install_id);
  } finally { db.close(); }
});

test("failed candidate startup restores private data and leaves the previous installation usable for retry", async () => {
  const { MemoryPluginRuntimeRepository } = await import("@molis-ai/molis-work-plugin-runtime");
  const { PluginSupervisor } = await import("@molis-ai/molis-work-plugin-runtime");
  const repository = new MemoryPluginRuntimeRepository();
  const db = openPluginTestDatabase(":memory:");
  const owner = new SqlitePluginPrivateStorage(db);
  const oldManifest = { ...storageManifest, summary: "first content" };
  let oldStorage!: PluginPrivateStorage;
  let targetStorage!: PluginPrivateStorage;
  let failStart = true;
  const old: PluginDefinition = { manifest: oldManifest, async start(context) {
    oldStorage = owner.forPlugin(context, oldManifest);
    return {};
  } };
  const targetManifest = { ...storageManifest, summary: "other content" };
  const target: PluginDefinition = { manifest: targetManifest, async start(context) {
    targetStorage = owner.forPlugin(context, targetManifest);
    if (failStart) {
      throw new Error("target startup failed");
    }
    return {};
  } };
  const executor = {
    async start(definition: PluginDefinition, context: PluginStartContext) {
      return { contribution: await definition.start(context) };
    },
    async stop(definition: PluginDefinition, context: PluginStartContext) { await definition.stop?.(context); },
  };
  try {
    const runtime = new PluginRuntime(repository, executor, { owners: ISOLATED_OWNERS });
    const supervisor = new PluginSupervisor(runtime);
    const grants = ["storage:private"];
    await supervisor.start([{ definition: old, grants }]);
    const installed = runtime.list()[0]!;
    oldStorage.set("draft:one", "原始草稿");

    // Decision 70 (`SLIM-14`): no same-UUID rollback engine; a failed candidate startup marks the install crashed while preserving private data for retry.
    const failedUpgrade = await supervisor.upgrade(oldManifest.plugin_uuid, target);
    assert.equal(failedUpgrade.status, "failed");
    assert.equal(failedUpgrade.code, "plugin.executor_failed");
    assert.equal(runtime.get(installed.install_id).state, "crashed");
    assert.equal(supervisor.state(oldManifest.plugin_uuid)?.status, "failed");
    assert.deepEqual(owner.readInstallationData(installed.install_id), [{ item_key: "draft:one", item_value: "原始草稿" }]);

    failStart = false;
    const retried = await supervisor.upgrade(oldManifest.plugin_uuid, target);
    assert.equal(retried.status, "running");
    assert.notEqual(runtime.get(installed.install_id).manifest_digest, installed.manifest_digest);
    assert.equal(targetStorage.get("draft:one"), "原始草稿");
  } finally { db.close(); }
});

test("persisted running state rehydrates a plugin contribution after process restart", async () => {
  const { MemoryPluginRuntimeRepository } = await import("@molis-ai/molis-work-plugin-runtime");
  const repository = new MemoryPluginRuntimeRepository();
  const { createCodingPlugin, CODING_DATABASE } = await import("@molis-ai/molis-work-plugin-coding");
  const { memoryPluginDatabase } = await import("./fixtures/plugin-database.js");
  // Coding keeps its sessions in its own library the Host lends it in each partition (`services.database`) and does not start without
  // it. This bare Runtime has no Host, so the test lends one of its own; nothing else about the start changes.
  const library = memoryPluginDatabase(CODING_DATABASE.schema, ["project-rehydrate"]);
  const coding = createCodingPlugin();
  const definition: PluginDefinition = { ...coding, start: context => coding.start({ ...context, services: { ...context.services!, database: library } }) };
  // Coding redeems its declared actions at start, so each process has its own action registry. Both installs name no grants: install means
  // grant (batch 109, user decision 2026-11-28), so the first holds every permission Coding's Manifest declares and the replay keeps what the
  // record holds. (Naming a list here went stale when Git's review kinds left Coding's Manifest in batch 109-2.)
  const { ActionService } = await import("@molis-ai/molis-work-kernel");
  // Coding declares presentations (batch 15); a real Host checks them against its action directory, which is not what this test is about.
  const process = () => ({ actions: { registry: new ActionService(), project_id: "project-rehydrate" }, assertPresentation: () => undefined });
  const first = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS, ...process() });
  const installed = first.install({ definition,deployment:"local"});
  await first.start(installed.install.install_id);
  // A new Runtime models a new process; the database still records running.
  const reopened = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS, ...process() });
  const replayedInstall = reopened.install({ definition,deployment:"local"});
  assert.equal(replayedInstall.replayed,true);
  assert.equal(reopened.contribution(installed.install.install_id),null);
  const started = await reopened.start(installed.install.install_id);
  assert.equal(started.replayed,false);
  assert.ok(reopened.contribution(installed.install.install_id));
  assert.equal((await reopened.start(installed.install.install_id)).replayed,true);
  await reopened.stop(installed.install.install_id);
  library.close();
});

test("atomic private storage rejects stale writers across connections without overwriting the winner", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-cas-"));
  const file = join(directory, "private.db");
  const firstDb = openPluginTestDatabase(file), secondDb = openTestSqlite(file);
  let permitted = true;
  const manifest = {plugin_uuid:"1b343d83-c45b-4ca2-80eb-6dcbca65aeb8",
    permissions:[{permission:"storage:private",reason:"test"}]} as PluginManifest;
  const context = {plugin_id:manifest.plugin_uuid,install_id:"one",
    requireGrant(){if(!permitted)throw new Error("revoked");}} as unknown as PluginStartContext;
  try {
    const owner = new SqlitePluginPrivateStorage(firstDb);
    const first = owner.forPlugin(context, manifest);
    const second = new SqlitePluginPrivateStorage(secondDb).forPlugin(context, manifest);
    const other = owner.forPlugin({...context,install_id:"another"}, manifest);
    assert.equal(typeof first.compareAndSet, "function", "host must provide atomic comparison, not get then set");
    assert.equal(first.compareAndSet!("state", null, "revision-one"), true);
    assert.equal(second.compareAndSet!("state", null, "overwrite"), false);
    const stale = second.get("state");
    assert.equal(first.compareAndSet!("state", "revision-one", "revision-two"), true);
    assert.equal(second.compareAndSet!("state", stale, "lost-update"), false);
    assert.equal(second.get("state"), "revision-two");
    assert.equal(other.compareAndSet!("state", null, "another-install"), true);
    assert.equal(first.get("state"), "revision-two");
    assert.throws(() => first.compareAndSet!("", null, "invalid"), { code: "plugin.storage_input_invalid" });
    assert.throws(() => first.compareAndSet!("state", undefined as unknown as string, "invalid"), { code: "plugin.storage_input_invalid" });
    assert.throws(() => first.compareAndSet!("state", "revision-two", null as unknown as string), { code: "plugin.storage_input_invalid" });
    permitted = false;
    assert.throws(() => first.compareAndSet!("state", "revision-two", "revoked-write"), /revoked/);
    permitted = true;
    assert.equal(second.get("state"), "revision-two");
    assert.equal(first.compareAndSet!("empty-string", null, ""), true);
    assert.equal(second.compareAndSet!("empty-string", "", "updated"), true);
  } finally { firstDb.close(); secondDb.close(); rmSync(directory, {recursive:true,force:true}); }
});

test("P1-09 private storage get() checks assertPluginReadCurrent for active invocation scope", async () => {
  const { runInPluginAction } = await import("@molis-ai/molis-work-plugin-runtime");
  const db = openPluginTestDatabase(":memory:");
  try {
    const owner = new SqlitePluginPrivateStorage(db);
    const manifest = { ...storageManifest, plugin_uuid: "1b343d83-c45b-4ca2-80eb-6dcbca65aeb8" } as PluginManifest;
    const context = {
      plugin_id: manifest.plugin_uuid,
      install_id: "inst-1",
      installation_generation: "gen-1",
      requireGrant() {},
    } as unknown as PluginStartContext;
    const storage = owner.forPlugin(context, manifest);
    storage.set("secret", "value");

    const controller = new AbortController();
    let revoked = false;
    const scope = {
      install_id: "inst-1",
      installation_generation: "gen-1",
      definition: { capability_id: "example.read", operation: "query", action: { kind: "query", permissions: [], allowed_effects: ["none"] } },
      caller: {
        actor_id: "tester",
        project_id: "p1",
        audience: "user",
        permissions: [],
        signal: controller.signal,
        assert_authority_current() {
          if (revoked) throw new ActionError("actions.forbidden", "read revoked", { text_key: "common.error.forbidden" });
        },
        beforeEffect: async () => {},
      },
    } as unknown as Parameters<typeof runInPluginAction>[0];

    assert.equal(runInPluginAction(scope, () => storage.get("secret")), "value");
    revoked = true;
    // Different invocation scope object avoids same-turn read cache.
    assert.throws(
      () => runInPluginAction({ ...scope }, () => storage.get("secret")),
      { code: "actions.forbidden" },
    );
    revoked = false;
    controller.abort(new ActionError("actions.cancelled", "cancelled", { text_key: "common.error.cancelled" }));
    assert.throws(
      () => runInPluginAction({ ...scope }, () => storage.get("secret")),
      { code: "actions.cancelled" },
    );
    const liveCaller = { ...scope.caller, signal: new AbortController().signal };
    assert.throws(
      () => runInPluginAction({ ...scope, caller: liveCaller, install_id: "other-install" }, () => storage.get("secret")),
      { code: "actions.forbidden" },
    );
  } finally {
    db.close();
  }
});
