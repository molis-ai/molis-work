import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ActionDefinition, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_EVIDENCE_COLLECT_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { createEvidenceContentStore, createLazyFileSecretStore, EVIDENCE_HOME_TABLES, openEvidenceLedger, registerHomeTables, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { pluginEvidenceFor } from "../apps/local-host/dist/plugin-attention-service.js";
import { attentionOwnerPlugin } from "./fixtures/attention-owner-plugin.js";
import { grantPartitionFixture, person, serveHomeRuntime } from "./fixtures/home-runtime.js";

registerHomeTables(EVIDENCE_HOME_TABLES);

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "evidence-arguments-"));
  const store = runWithMolisWorkHome(home, () => createEvidenceContentStore({ secretStore: createLazyFileSecretStore(home) }));
  const ledger = openEvidenceLedger(home);
  t.after(() => { ledger.close(); rmSync(home, { recursive: true, force: true }); });
  const permissions = [PLUGIN_EVIDENCE_COLLECT_PERMISSION];
  const context: PluginStartContext = {
    install_id: "holder", installation_generation: "g1", provider_id: "holder", plugin_id: "owner",
    deployment: "local", grants: permissions, requireGrant(permission) { assert.equal(permission, PLUGIN_EVIDENCE_COLLECT_PERMISSION); },
  };
  const who = { partition_id: "project", owner_install: context.install_id, holder_key: "source" };
  const definition: ActionDefinition = { capability_id: "example.collect", operation: "command", action: {
    title: "Collect", description: "Collect", scope: "project", kind: "operation", effect: "local_write", subject_kinds: [],
    audiences: ["user"], permissions, scheduling: "concurrent", input_schema: { type: "object" },
  } };
  let stopped = false;
  const evidence = pluginEvidenceFor(context, who.partition_id, home, () => { if (stopped) throw new Error("stopped"); }, store)!;
  const call = <T>(run: () => Promise<T>, beforeEffect = async () => {}) =>
    runInPluginAction({ ...context, definition, caller: { ...person(permissions, who.partition_id), beforeEffect } }, run);
  const a = store.write("first").contentRef, b = store.write("second").contentRef;
  return { who, evidence, ledger, call, store, a, b, stop() { stopped = true; } };
}

for (const operation of ["reclaim", "release"] as const) {
  test(`evidence ${operation} collects only the original candidates if the plugin reuses its array`, async t => {
    const { who, evidence, ledger, call, store, a, b } = fixture(t);
    ledger.hold(who, [a, b]);
    const refs = [a];
    const pending = call(() => evidence[operation](who.holder_key, refs));
    refs[0] = b;
    const result = await pending;
    assert.deepEqual([store.has(a), store.has(b)], [false, true]);
    assert.equal(result.holds_released, operation === "release" ? 2 : 1);
    assert.equal(ledger.hold(who, [b]), operation === "release" ? 1 : 0);
  });
}

test("a hold registers the original batch even when called outside an action", async t => {
  const { who, evidence, ledger, a, b } = fixture(t);
  const refs = [a];
  const pending = evidence.hold(who.holder_key, refs);
  refs[0] = b;
  assert.equal((await pending).held, 1);
  assert.equal(ledger.hold(who, [a]), 0);
  assert.equal(ledger.hold(who, [b]), 1);
});

test("a stopped instance cannot complete a pending hold outside an action", async t => {
  const { who, evidence, ledger, a, stop } = fixture(t);
  const pending = evidence.hold(who.holder_key, [a]);
  stop();
  await assert.rejects(pending, /stopped/);
  assert.equal(ledger.hold(who, [a]), 1);
});

test("a stop in the action check preserves the body and hold", async t => {
  const { who, evidence, ledger, store, a, stop, call } = fixture(t);
  ledger.hold(who, [a]);
  await assert.rejects(call(() => evidence.reclaim(who.holder_key, [a]), async () => stop()), /stopped/);
  assert.equal(store.has(a), true);
  assert.equal(ledger.hold(who, [a]), 0);
});

test("a plugin settling an entry cannot move its pending decision by reusing the reference", async t => {
  const owner = attentionOwnerPlugin(), start = owner.definition.start;
  let next = "";
  owner.definition.start = async context => {
    const started = await start(context);
    return { ...started, actions: started.actions!.map<ActionHandlerBinding>(action => action.capability_id === owner.settle.capability_id ?
      { ...owner.settle, handle: (_caller, input) => {
        const { owner_plugin_uuid, entry_id, status, seen_revision } = input as { owner_plugin_uuid: string; entry_id: string; status: "done"; seen_revision: number };
        const ref = { owner_plugin_uuid, entry_id };
        const pending = context.services!.attention!.setStatus(ref, status, seen_revision);
        ref.entry_id = next;
        return pending;
      } } : action) };
  };
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: [{ definition: owner.definition }] } });
  const space = await served.project("Pending handling");
  await grantPartitionFixture(served.host, space, owner.id, owner.permissions);
  const client = served.host.actionClient(space.reference), caller = person(owner.permissions, space.project_id);
  const run = <I, O>(action: ActionDefinition<I, O>, input: I) => client.invoke(caller, action, input) as Promise<O>;
  const first = (await run(owner.raise, { subject_id: "first" })).entry;
  next = (await run(owner.raise, { subject_id: "second" })).entry.entry_id;
  await run(owner.settle, { owner_plugin_uuid: owner.id, entry_id: first.entry_id, status: "done", seen_revision: first.revision });
  const items = (await run(owner.list, {})).items;
  assert.deepEqual([first.entry_id, next].map(id => items.find(item => item.entry_id === id)?.status), ["done", "open"]);
});
