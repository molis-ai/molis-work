import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { readOriginalFile, registerOriginalFile, releaseOriginalFile } from "@molis-ai/molis-work-service-materials";
import { DEMO_PROJECT_ID, projectDeletedHooksFor } from "@molis-ai/molis-work-app-local-host/testing";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { startService } from "./fixtures/integration-plugins.js";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";

// Decision 70 / SLIM-03 (S-45, S-71, RAC-472): original-file registrations and account bindings are lasting authorizations
// keyed by plugin UUID (`install_id === plugin_uuid`). Uninstall (whether keeping or discarding private data) and reinstall
// of the same UUID preserve them; only explicit user revocation/unbind or project deletion clears them. Files and accounts stay.
async function rows(t: test.TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "installation-records-")));
  let close: () => void | Promise<void> = () => {};
  t.after(async () => { try { await close(); } finally { rmSync(home, { recursive: true, force: true }); } });
  const file = join(home, "chosen.txt"), content = "the person's file";
  writeFileSync(file, content);
  await startService(home, "github");
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: randomUUID() }));
  type Original = { plugin_id: string; install_id: string; project_id: string | null; record_key: string };
  const original = (key: Original) => registerOriginalFile(home, key, file, async () => {});
  const release = (key: Original) => releaseOriginalFile(home, key, async () => {});
  const readable = async (key: Original) => readOriginalFile(home, key, {}).then(() => true, (error: { code?: string }) => {
    assert.equal(error.code, "material.original.not_registered"); return false;
  });
  const bind = (pluginId: string, scope: string, slot: string) =>
    withConnectorConnections(home, store => store.bind({ scopeId: scope, pluginId, slotId: slot, serviceId: "github", connectionId: connection.connection_id }));
  const unbind = (pluginId: string, scope: string, slot: string) =>
    withConnectorConnections(home, store => store.unbind(scope, pluginId, slot));
  const bound = (pluginId: string, scope: string, slot: string) => withConnectorConnections(home, store => store.binding(scope, pluginId, slot)) !== null;
  const contentsUnchanged = () => {
    assert.equal(readFileSync(file, "utf8"), content, "clearing a registration never deletes or alters the person's file");
    assert.deepEqual(withConnectorConnections(home, store => store.get(connection.connection_id)), connection, "the account and its credential remain");
  };
  return { home, original, release, readable, bind, unbind, bound, contentsUnchanged, closeBeforeRemove: (operation: () => void | Promise<void>) => { close = operation; } };
}

/** Fail any DELETE on `plugin_original_files` or `connector_bindings` to prove uninstall/reinstall executes zero deletes on them. */
function refuseAuthorizationDelete(t: test.TestContext, home: string, point: "original" | "binding") {
  const file = homeSqlitePath(home, "home");
  const table = point === "original" ? "plugin_original_files" : "connector_bindings";
  const execute = (sql: string) => { const db = new DatabaseSync(file); try { db.exec(sql); } finally { db.close(); } };
  execute(`CREATE TRIGGER refuse_authorization_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'unexpected authorization delete during uninstall/reinstall'); END`);
  let active = true;
  const release = () => { if (active && existsSync(file)) execute("DROP TRIGGER refuse_authorization_delete"); active = false; };
  t.after(release);
  return release;
}

/** BL-588: the unsigned in-process definitions these tests install into a Home Host by hand are the test's own objects, so the Host is told which. */
const installedByHand = new Set<PluginDefinition>();
const admit = (definition: PluginDefinition): PluginDefinition => { installedByHand.add(definition); return definition; };

for (const execution of ["native", "sandbox"] as const) {
  test(`S-45 S-71 SLIM-03 RAC-472 uninstall and reinstall of the same UUID preserve original file registrations and account bindings while explicit revoke or project deletion clears them (${execution})`, { timeout: 60_000 }, async t => {
    const r = await rows(t), probe = ownerFilesProbe("recordsproject" + execution, "project"), other = ownerFilesProbe("recordsother" + execution, "project");
    if (execution === "sandbox") { probe.sandboxed(); other.sandboxed(); }
    const valuesOnStart: unknown[] = [], marker = "kept private record";
    probe.behavior.start = context => {
      const storage = context.services!.storage!, previous = storage.get("private-marker");
      valuesOnStart.push(previous);
      if (previous === null || previous === undefined) storage.set("private-marker", marker);
    };
    const project = ownerFilesProject(r.home);
    r.closeBeforeRemove(() => project.close());
    const runtime = project.platform.runtime, definition = probe.withoutFiles();
    const install = async () => {
      const record = runtime.install({ definition: { ...definition }, deployment: "local", grants: probe.permissions }).install;
      await runtime.start(record.install_id); return record;
    };
    const install_id = (await install()).install_id;
    assert.equal(install_id, probe.id, "installation identity is the plugin UUID");
    const otherInstall = runtime.install({ definition: other.withoutFiles(), deployment: "local", grants: other.permissions }).install.install_id;
    const mine = { plugin_id: probe.id, install_id, project_id: DEMO_PROJECT_ID, record_key: "doc" };
    const kept = [{ ...mine, project_id: DEMO_PROJECT_ID + "0" }, { ...mine, project_id: "x" + DEMO_PROJECT_ID }, { ...mine, project_id: null },
      { ...mine, install_id: install_id + "0" }, { plugin_id: other.id, install_id: otherInstall, project_id: DEMO_PROJECT_ID, record_key: "doc" }];
    const record = pluginBindingScope({ install_id, project_id: DEMO_PROJECT_ID, record_key: "src-1" });
    const installationSlot = pluginBindingScope({ install_id });
    const otherProjectBindings: Array<[string, string, string]> = [
      ...[DEMO_PROJECT_ID + "0", "x" + DEMO_PROJECT_ID].map(project_id => [probe.id, pluginBindingScope({ install_id, project_id, record_key: "src-1" }), "feed"] as [string, string, string]),
      [probe.id, installationSlot, "account"],
    ];
    const neighbourBindings: Array<[string, string, string]> = [
      [probe.id, pluginBindingScope({ install_id: install_id + "0", project_id: DEMO_PROJECT_ID, record_key: "src-1" }), "feed"],
      [other.id, pluginBindingScope({ install_id: otherInstall, project_id: DEMO_PROJECT_ID, record_key: "src-1" }), "feed"],
    ];
    await r.original(mine);
    r.bind(probe.id, record, "feed");
    for (const key of kept) await r.original(key);
    for (const [pluginId, scope, slot] of [...otherProjectBindings, ...neighbourBindings]) r.bind(pluginId, scope, slot);
    const allPreserved = async (when: string) => {
      assert.equal(await r.readable(mine), true, `${when}: original file registration stays readable`);
      assert.equal(r.bound(probe.id, record, "feed"), true, `${when}: per-record binding stays bound`);
      for (const [pluginId, scope, slot] of [...otherProjectBindings, ...neighbourBindings]) {
        assert.equal(r.bound(pluginId, scope, slot), true, `${when}: ${scope} stays bound`);
      }
      for (const key of kept) assert.equal(await r.readable(key), true, `${when}: ${JSON.stringify(key)} stays readable`);
      r.contentsUnchanged();
    };

    // 1. Retaining uninstall + reinstall of the same UUID preserves private KV, original files, and account bindings.
    await runtime.uninstall(install_id, { retain_private_data: true });
    await allPreserved("after retaining uninstall");
    assert.equal((await install()).install_id, install_id);
    assert.equal(valuesOnStart.at(-1), marker, "the kept private KV still belongs to the reinstall");
    await allPreserved("after retaining reinstall of same UUID");

    // 2. Non-retaining uninstall + reinstall discards private KV, while still preserving original files and account bindings.
    await runtime.uninstall(install_id, { retain_private_data: false });
    await allPreserved("after non-retaining uninstall");
    assert.equal((await install()).install_id, install_id);
    assert.equal(valuesOnStart.at(-1), null, "non-retaining uninstall still discards private KV");
    await allPreserved("after non-retaining reinstall of same UUID");

    // 3. Explicit user revocation/release clears ONLY the revoked registration / unbound slot.
    await r.release(mine);
    assert.equal(await r.readable(mine), false, "explicit release removes the original file registration");
    r.unbind(probe.id, record, "feed");
    assert.equal(r.bound(probe.id, record, "feed"), false, "explicit unbind removes the per-record binding");
    assert.equal(r.bound(probe.id, installationSlot, "account"), true, "unbinding per-record slot leaves installation slot");
    r.unbind(probe.id, installationSlot, "account");
    assert.equal(r.bound(probe.id, installationSlot, "account"), false, "explicit unbind removes the installation slot");
    r.contentsUnchanged();

    // 4. Re-seed and verify project deletion clears THIS project's original files and per-record bindings, leaving other projects & installation slot intact.
    await r.original(mine);
    r.bind(probe.id, record, "feed");
    r.bind(probe.id, installationSlot, "account");
    assert.equal(await projectDeletedHooksFor(r.home).clear("plugin-originals", DEMO_PROJECT_ID), true);
    assert.equal(await projectDeletedHooksFor(r.home).clear("plugin-connections", DEMO_PROJECT_ID), true);
    assert.equal(await r.readable(mine), false, "project deletion clears this project's original file registrations");
    assert.equal(r.bound(probe.id, record, "feed"), false, "project deletion clears this project's per-record bindings");
    assert.equal(r.bound(probe.id, installationSlot, "account"), true, "project deletion leaves installation slot intact");
    assert.equal(await r.readable(kept[0]!), true, "project deletion leaves other projects' original files");
    assert.equal(r.bound(probe.id, otherProjectBindings[0]![1], "feed"), true, "project deletion leaves other projects' per-record bindings");
    r.contentsUnchanged();
  });

  // Batch 113-4 ① removed HomePluginHost: all plugin installations and uninstallations run in project partitions (RAC-472).
}

for (const execution of ["native", "sandbox"] as const) {
  const scope = "project" as const;
  const points: Array<"original" | "binding"> = ["original", "binding"];
  // Each title is written out in full, so the security table can name it (the S-20 gate reads a title's literal text).
  const title = `S-45 S-71 SLIM-03 RAC-472 uninstall and reinstall never delete original file registrations or account bindings in the same and a new Runtime (${scope}, ${execution})`;
  for (const point of points) test(`${title} ${point}`, { timeout: 60_000 }, async t => {
    const r = await rows(t), probe = ownerFilesProbe(`persist${scope}${execution}${point}`, scope);
    if (execution === "sandbox") probe.sandboxed();
    const valuesOnStart: unknown[] = [], marker = "private data and authorizations survive uninstall and reinstall";
    probe.behavior.start = context => {
      const storage = context.services!.storage!, previous = storage.get("private-marker");
      valuesOnStart.push(previous);
      if (previous === null || previous === undefined) storage.set("private-marker", marker);
    };
    let project: ReturnType<typeof ownerFilesProject> | undefined, projectFile: string | undefined;
    const open = async () => {
      project = ownerFilesProject(r.home, projectFile ? { file: projectFile } : {}); projectFile = project.file; return project.platform.runtime;
    };
    const close = async () => { if (project) { await project.close(); project = undefined; } };
    r.closeBeforeRemove(close);
    let runtime = await open();
    const definition = probe.withoutFiles(), install = () => runtime.install({ definition: admit({ ...definition }), deployment: "local", grants: probe.permissions }).install;
    const first = install(), install_id = first.install_id;
    await runtime.start(install_id);
    const mine = { plugin_id: probe.id, install_id, project_id: DEMO_PROJECT_ID, record_key: "doc" };
    const kept = { ...mine, project_id: DEMO_PROJECT_ID + "0" };
    await r.original(mine); await r.original(kept);
    const ownRecord = pluginBindingScope({ install_id, project_id: DEMO_PROJECT_ID, record_key: "doc" });
    r.bind(probe.id, ownRecord, "feed");
    const sharedBindings = [pluginBindingScope({ install_id }), pluginBindingScope({ install_id, project_id: DEMO_PROJECT_ID + "0", record_key: "doc" })];
    for (const binding of sharedBindings) r.bind(probe.id, binding, "account");

    // Any DELETE against the authorization table would abort the SQL statement; uninstall and reinstall must perform zero deletes.
    refuseAuthorizationDelete(t, r.home, point);
    await runtime.uninstall(install_id, { retain_private_data: true });
    assert.equal(runtime.get(install_id).state, "uninstalled");
    assert.equal(await r.readable(mine), true, "uninstall does not delete original file registration");
    assert.equal(r.bound(probe.id, ownRecord, "feed"), true, "uninstall does not delete per-record binding");

    // Reinstall in a freshly reopened Runtime succeeds without touching authorizations.
    await close(); runtime = await open();
    const again = install();
    assert.equal(again.install_id, install_id); assert.notEqual(again.installation_generation, first.installation_generation);
    await runtime.start(install_id);
    assert.equal(valuesOnStart.at(-1), marker, "kept private KV survives across Runtime restart and reinstall");
    assert.equal(await r.readable(mine), true, "reinstalled same UUID keeps reading the original file");
    assert.equal(await r.readable(kept), true);
    assert.equal(r.bound(probe.id, ownRecord, "feed"), true, "reinstalled same UUID keeps its per-record binding");
    for (const binding of sharedBindings) assert.equal(r.bound(probe.id, binding, "account"), true, "reinstalled same UUID keeps its installation slot and other project bindings");
    r.contentsUnchanged();
  });
}
