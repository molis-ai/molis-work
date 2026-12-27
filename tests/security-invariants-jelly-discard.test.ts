// S-jelly-discard-token (docs/system/security-invariants/S-jelly-discard-token.md; C-08, Decision 88 / Ruling 28 D1):
// jelly.item.discard is one-step local_write only because it requires the unguessable one-time creation_token returned by
// jelly.item.create and deletes only while the entry is still at its creation revision.
import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseTransaction, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { createJellyActionHandlers, jellyActions, jellyManifest, JELLY_ACTIONS, JELLY_ACTION_PERMISSIONS, JELLY_DATABASE, JellyStore } from "@molis-ai/molis-work-plugin-jelly";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
import { simulatedPrincipal } from "./fixtures/principals.js";

const caller: ActionCallContext = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "a", permissions: JELLY_ACTION_PERMISSIONS };

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(JELLY_DATABASE.schema);
  const tx: PluginDatabaseTransaction = {
    get: (sql, parameters = []) => (db.prepare(sql).get(...(parameters as readonly SQLInputValue[])) ?? null) as PluginSqlRow | null,
    all: (sql, parameters = []) => db.prepare(sql).all(...(parameters as readonly SQLInputValue[])) as PluginSqlRow[],
    run: (sql, parameters = []) => db.prepare(sql).run(...(parameters as readonly SQLInputValue[])),
    savepoint: () => { throw new Error("unused"); },
    requests: requestsOver(db),
  };
  const runAtomic = <T>(work: () => T): T => {
    if (db.isTransaction) return work();
    db.exec("BEGIN IMMEDIATE");
    try { const out = work(); db.exec("COMMIT"); return out; } catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  const store = new JellyStore(tx);
  const service = new ActionService(undefined, { pluginPermits: permitsInOneSpace });
  const dispose = service.registerProvider({
    provider: { provider_id: jellyManifest.plugin_uuid, title: "Jelly", kind: "plugin", plugin_id: jellyManifest.plugin_uuid, project_id: "a" },
    definitions: JELLY_ACTIONS,
    handlers: createJellyActionHandlers({
      read: run => run(store),
      write: async run => runAtomic(() => run(store)),
    }, { invalidate() {} }),
  });
  return { store, service, bound: bindActionClient(service, () => caller), close() { dispose(); db.close(); } };
}

test("C-08 S-jelly-discard-token: jelly.item.discard requires the one-time creation token and never deletes unowned or edited entries", async t => {
  assert.deepEqual(inspectActionDeclarations([jellyActions.createItem, jellyActions.discardItem], undefined), []);
  const f = fixture(); t.after(() => f.close());
  const first = await f.bound.invoke(jellyActions.createItem, { item: { title: "Victim", start_date: "2026-09-10" } });
  const second = await f.bound.invoke(jellyActions.createItem, { item: { title: "Other", start_date: "2026-09-11" } });
  assert.equal(typeof first.creation_token, "string");
  assert.ok(first.creation_token.length >= 32);
  assert.notEqual(first.creation_token, second.creation_token);
  assert.equal(JSON.stringify(await f.bound.invoke(jellyActions.item, { id: first.item.id })).includes(first.creation_token), false);
  assert.equal(JSON.stringify(await f.bound.invoke(jellyActions.calendar, { start: "2026-09-01", end: "2026-09-30" })).includes(first.creation_token), false);

  // Non-creator agent, workflow, MCP, and same-space plugin callers with only (id, revision) or forged/cross-item tokens are refused with 0 rows deleted.
  const agent: ActionCallContext = { ...caller, actor_id: "agent-1", audience: "agent", principal: simulatedPrincipal("agent", "agent-1") };
  const mcp: ActionCallContext = { ...caller, actor_id: "mcp-1", audience: "mcp", principal: simulatedPrincipal("mcp", "mcp-1") };
  const workflow: ActionCallContext = { ...caller, actor_id: "wf-1", audience: "workflow", principal: simulatedPrincipal("workflow", "wf-1") };
  const plugin: ActionCallContext = { ...caller, actor_id: "plugin:other", audience: "plugin", principal: simulatedPrincipal("plugin", "plugin:other") };
  assert.ok(f.service.discover(plugin).some(view => view.capability_id === "jelly.item.discard"), "same-space plugin reaches local_write jelly.item.discard and must be stopped by creation_token");
  for (const actor of [agent, mcp, workflow, plugin]) {
    await assert.rejects(f.service.invoke(actor, jellyActions.discardItem, { id: first.item.id, expected_revision: first.item.revision } as never), { code: "actions.input_invalid" });
    await assert.rejects(f.service.invoke(actor, jellyActions.discardItem, { id: first.item.id, creation_token: "guessed-token", expected_revision: first.item.revision } as never), { code: "jelly.not_found" });
    await assert.rejects(f.service.invoke(actor, jellyActions.discardItem, { id: first.item.id, creation_token: second.creation_token }), { code: "jelly.not_found" });
  }
  assert.equal(f.store.items("2026-09-01", "2026-09-30").length, 2, "refused discards delete 0 rows");

  // Editing invalidates discard even with the genuine token.
  await f.bound.invoke(jellyActions.updateItem, { id: first.item.id, patch: { title: "Edited by human" } });
  await assert.rejects(f.bound.invoke(jellyActions.discardItem, { id: first.item.id, creation_token: first.creation_token }), { code: "jelly.conflict" });
  assert.equal(f.store.get("item", first.item.id)?.revision, 2, "edited entry stays intact");

  // Genuine token deletes the unchanged entry once, then reusing it is refused.
  assert.deepEqual(await f.bound.invoke(jellyActions.discardItem, { id: second.item.id, creation_token: second.creation_token }), { ok: true });
  assert.equal(f.store.items("2026-09-01", "2026-09-30").length, 1);
  await assert.rejects(f.bound.invoke(jellyActions.discardItem, { id: second.item.id, creation_token: second.creation_token }), { code: "jelly.not_found" });
});
