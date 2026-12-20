import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { pluginSyncNamespace } from "@molis-ai/molis-work-app-local-host";
import { ActionError, type ActionCallContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { fixedVersionRows, openSqliteConnection } from "@molis-ai/molis-work-storage";
import { partitionLibraryFile } from "./plugin-home-stores.js";
import { openTestHome } from "./test-home.js";

interface PinOwner {
  slug: string;
  table: string;
  field: string;
  manifest: PluginManifest;
  kept?: { kind: string; update: ActionReference };
  actions: { create: ActionReference; get: ActionReference; promote: ActionReference; artifactPin: ActionReference };
}

/** Interrupt the actual writes of each pin path, before its commit. */
export async function checkCreativePinAuthority(t: TestContext, owner: PinOwner): Promise<void> {
  // A5 keys project membership by the plugin's manifest UUID.
  const h = await openTestHome(t), project = await h.createProject("Pin authority", [owner.manifest.plugin_uuid]);
  const person = await h.host.localPersonContext(project.reference), client = h.host.actionClient(project.reference);
  const read = (id: string) => client.invoke(person, owner.actions.get, { id });
  const created = await client.invoke(person, owner.actions.create, { title: "Authority" }) as Record<string, { id: string; version: number }>;
  const original = created[owner.field]!, id = original.id;
  const artifactId = owner.kept ? ownerLineId(owner.manifest.plugin_uuid, owner.kept.kind, id) : owner.slug + "-" + id;
  const versions = () => h.host.withProject(project.reference, ({ artifacts }) => artifacts.query.listArtifactVersions(project.project_id, artifactId));
  const keptVersions = () => {
    if (!owner.kept) return [];
    const library = openSqliteConnection(partitionLibraryFile(h.home, project.project_id, owner.manifest.plugin_uuid), { readonly: true });
    try { return fixedVersionRows(library).list(owner.kept.kind, id); }
    finally { library.close(); }
  };
  const archive = () => h.host.withProject(project.reference, ({ artifacts, store }) => [
    artifacts.query.listArtifactVersions(project.project_id, artifactId),
    store.eventCursor(project.project_id),
    (store.db.prepare("SELECT count(*) AS n FROM artifacts_replica_changes").get() as { n: number } | undefined)?.n,
  ]);
  const changes = () => {
    const library = openSqliteConnection(partitionLibraryFile(h.home, project.project_id, owner.manifest.plugin_uuid), { readonly: true });
    const namespace = pluginSyncNamespace(owner.manifest, owner.manifest.sync!.collections[0]!.id);
    try { return (library.prepare(`SELECT count(*) AS n FROM ${namespace}_replica_changes`).get() as { n: number } | undefined)?.n; }
    finally { library.close(); }
  };
  const before = await read(id), artifactsBefore = await archive(), homeChanges = changes();
  const probe = new DatabaseSync(":memory:");
  const statements = Object.getPrototypeOf(probe.prepare("SELECT 1")) as Pick<StatementSync, "run">;
  probe.close();
  const run = statements.run;
  let afterWrite: ((sql: string) => void) | undefined;
  t.mock.method(statements, "run", function(this: StatementSync, ...parameters: Parameters<StatementSync["run"]>) {
    const result = Reflect.apply(run, this, parameters);
    afterWrite?.(this.sourceSQL);
    return result;
  });

  // Pages writes the blob first, then its own immutable row. The library indexes it only after that commit.
  const stageSql = owner.kept
    ? { pinned: /^\s*INSERT INTO asset_blobs\b/iu, associated: /^\s*INSERT INTO molis_fixed_versions\b/iu }
    : { pinned: /^\s*INSERT INTO artifact_versions\b/iu, associated: /^\s*UPDATE\b/iu };
  // Refuse through the original caller guard. A separate Host test replaces the installation generation.
  for (const [stage, sql] of Object.entries(stageSql)) for (const change of ["cancel", "revoke", "replace"] as const) {
    const controller = new AbortController(), label = stage + " " + change;
    let stale = false;
    const caller: ActionCallContext = { ...person, signal: controller.signal, assert_authority_current() {
      person.assert_authority_current?.();
      if (stale) throw new ActionError(change === "replace" ? "actions.provider_changed" : "actions.forbidden", label, { text_key: "" });
    } };
    afterWrite = statement => {
      if (!sql.test(statement) || stage === "associated" && !owner.kept && !statement.includes(owner.table)) return;
      afterWrite = undefined;
      if (change === "cancel") controller.abort();
      else stale = true;
    };
    const action = stage === "pinned" ? owner.actions.promote : owner.actions.artifactPin;
    const input = stage === "pinned" ? { id } : { subject_id: id };
    await assert.rejects(client.invoke(caller, action, input),
      change === "cancel" ? { name: "AbortError" } : { code: change === "replace" ? "actions.provider_changed" : "actions.forbidden" });
    assert.equal(afterWrite, undefined, label + " hit the real SQLite write");
    assert.deepEqual(await read(id), before, label);
    assert.deepEqual(await archive(), artifactsBefore, label);
    assert.equal(changes(), homeChanges, label);
    if (owner.kept) {
      assert.deepEqual(keptVersions(), [], label);
      assert.deepEqual(readdirSync(join(h.home, "blobs"), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()), [], label);
    }
  }
  const artifact = await client.invoke(person, owner.actions.artifactPin, { subject_id: id });
  const first = await versions();
  assert.deepEqual(first.map(row => row.version), [1]);
  assert.deepEqual(artifact, { artifact: { version_uuid: first[0]!.version_uuid }, recovered: false });
  // On Pages both calls see the same edit and must agree on a single new version.
  if (owner.kept) await client.invoke(person, owner.kept.update, { id, title: "Edited" });
  const results = await Promise.all([
    client.invoke(person, owner.actions.promote, { id }), client.invoke(person, owner.actions.promote, { id }),
  ]);
  const indexed = await versions();
  if (owner.kept) {
    assert.deepEqual(indexed.map(row => row.version), [1, 2]);
    assert.deepEqual(keptVersions().map(row => row.version_uuid), [indexed[1]!.version_uuid, first[0]!.version_uuid]);
    const pins = results as { artifact: { version_uuid: string }; ordinal: number; recovered: boolean }[];
    assert.deepEqual(pins.map(pin => [pin.ordinal, pin.artifact.version_uuid]), [[2, indexed[1]!.version_uuid], [2, indexed[1]!.version_uuid]]);
    assert.deepEqual(pins.map(pin => pin.recovered).sort(), [false, true]);
    await client.invoke(person, owner.kept.update, { id, title: "Edited again" });
    const third = await client.invoke(person, owner.actions.promote, { id }) as typeof pins[number];
    const all = await versions();
    assert.deepEqual(all.map(row => row.version), [1, 2, 3]);
    assert.deepEqual([third.ordinal, third.artifact.version_uuid, third.recovered], [3, all[2]!.version_uuid, false]);
    assert.deepEqual(keptVersions().map(row => row.version_uuid), all.map(row => row.version_uuid).reverse());
  } else {
    assert.deepEqual(results.map(result => (result as { artifact: { version: number } }).artifact.version).sort(), [2, 3]);
    assert.deepEqual(indexed.map(version => version.version), [1, 2, 3]);
  }
}
