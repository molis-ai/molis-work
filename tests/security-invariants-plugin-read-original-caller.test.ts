import assert from "node:assert/strict";
import { DatabaseSync, StatementSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertPluginReadCurrent, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { partitionPluginScope, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { openTestHome } from "./fixtures/test-home.js";
import { clientGrants } from "./fixtures/mcp-client-grants.js";

// BL-943 / BCC-10 (S-plugin-read-original-caller): a plugin's read of its own library asks the action's original caller, not only the
// installation's grants. A real MCP client already inside the handler loses its exact action grant; the next native read is refused
// before SQLite runs it and nothing is delivered, while another client granted on its own still reads. A write handler whose caller
// passed `beforeEffect` and is revoked during the library's wait begins no transaction (the write fence this change keeps).

const action = (capability_id: string, permission: string, operation: "query" | "command"): ActionDefinition => ({
  capability_id, operation, action: {
    title: "BL-943 probe", description: "Reads or writes the probe's own library", kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write",
    scope: "project", scheduling: "concurrent", audiences: ["mcp"], permissions: [permission], subject_kinds: [],
    input_schema: { type: "object", properties: { id: { type: "integer" } } },
    output_schema: { type: "object", required: ["id"], properties: { id: { type: "integer" } } },
  },
} as ActionDefinition);

const origin = action("fixture.bl943.read", "bl943:read", "query");
const peer = action("fixture.bl943.peer", "bl943:read", "query");
const journalRead = action("fixture.bl943.journal", "bl943:read", "query");
const reread = action("fixture.bl943.reread", "bl943:read", "query");
const command = action("fixture.bl943.write", "bl943:write", "command");
const grants = ["storage:private", "bl943:read", "bl943:write", "journal:project"];
const PROBE = "bl943_probe_read";

async function probeHome(t: TestContext) {
  const parked = { read: false, journal: false, write: false, reread: false };
  const enter = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.signal.addEventListener("abort", () => release.resolve(), { once: true });
  t.after(() => release.resolve());
  let nativeReads = 0;
  const get = StatementSync.prototype.get;
  t.mock.method(StatementSync.prototype, "get", function (this: StatementSync, ...args: Parameters<StatementSync["get"]>) {
    if (this.sourceSQL.includes(PROBE)) nativeReads++;
    return Reflect.apply(get, this, args);
  });
  const park = async (which: keyof typeof parked) => { if (parked[which]) { enter.resolve(); await release.promise; } };
  const definition: PluginDefinition = {
    manifest: {
      plugin_uuid: "b65bc32d-15bc-49fa-9027-6f4d8f544a51", name: "Original caller probe",
      publisher: { publisher_id: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: grants.map(permission => ({ permission, reason: "Probe the library" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      actions: [origin, peer, journalRead, command, reread],
      databases: { partition: { version: 1, read_permission: "bl943:read", write_permission: "bl943:write",
        schema: "CREATE TABLE bl943_notes (id INTEGER PRIMARY KEY)" } },
    },
    async start(context) {
      const library = context.services!.database;
      assert.ok(library);
      const read = () => ({ id: Number(library.get(`SELECT id AS ${PROBE} FROM bl943_notes WHERE id=?`, [1])?.[PROBE]) });
      return { actions: [
        { ...origin, handle: async () => { await park("read"); return read(); } },
        { ...peer, handle: read },
        { ...reread, handle: async () => { read(); await park("reread"); return read(); } },
        { ...journalRead, handle: async () => { await park("journal"); return { id: library.journal!.eventCursor() }; } },
        { ...command, handle: async (caller: ActionExecutionContext, input: { id: number }) => {
          await library.transaction(tx => {
            tx.run("INSERT INTO bl943_notes(id) VALUES (?)", [input.id]);
          }, { before: async () => { await caller.beforeEffect(); await park("write"); } });
          return { id: input.id };
        } },
      ] };
    },
  };
  // A1 resolves the probe through the Host's partition directory, including on the MCP path.
  const home = await openTestHome(t, { host: { pluginFixtures: { project: [definition] } } });
  const project = await home.createProject("BL-943 original caller");
  const pluginId = definition.manifest.plugin_uuid;
  const platform = await home.host.withProject(project.reference, runtime => runningPluginPlatform(runtime.store, project.project_id, pluginId), { activatePlugins: true });
  const active = platform?.supervisor.state(pluginId);
  assert.equal(active?.status, "running");
  assert.ok(active?.install_id);
  const scope = partitionPluginScope(home.home, project.project_id, pluginId, active.install_id);
  const seedDb = new DatabaseSync(scope.libraryPath());
  try { seedDb.exec("INSERT INTO bl943_notes(id) VALUES (1)"); } finally { seedDb.close(); }
  const clientId = "runtime:bl943-original-caller", otherId = "runtime:bl943-other-client";
  await home.grant(clientId, project.project_id, [origin, peer, journalRead, command, reread]);
  await home.grant(otherId, project.project_id, [origin]);
  const mcp = await home.mcp(clientId, project.project_id), other = await home.mcp(otherId, project.project_id);
  const invoke = (client: typeof mcp, target: ActionDefinition, input: object = {}) => client.client.invoke(client.caller, target, input);
  /** Starts `target` parked inside its handler, revokes exactly that action for the client, then lets it go on. */
  const revokedWhileRunning = async (which: keyof typeof parked, target: ActionDefinition, input: object = {}) => {
    parked[which] = true;
    const pending = invoke(mcp, target, input).then(result => ({ result, error: undefined }), (error: unknown) => ({ result: undefined, error }));
    await Promise.race([enter.promise, pending.then(settled => { throw new Error("the call ended before reaching the barrier", { cause: settled.error }); })]);
    parked[which] = false; // Only this call waits; later calls of the same action run straight through.
    await home.revoke(clientId, project.project_id, [target]);
    const turnedOff = (await clientGrants(home.host, clientId)).find(row => row.capability === capability.mcpAction(definition.manifest.plugin_uuid, target.capability_id));
    assert.equal(turnedOff?.effect, "deny");
    return { pending };
  };
  return { scope, mcp, other, invoke, revokedWhileRunning, release, reads: () => nativeReads };
}

const code = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

test("BCC-10 S-plugin-read-original-caller the original MCP caller revoked inside the handler: its next native read runs no statement and returns nothing; another granted client still reads", { timeout: 60_000 }, async t => {
  const probe = await probeHome(t);
  assert.deepEqual(await probe.invoke(probe.mcp, origin), { id: 1 });
  assert.equal(probe.reads(), 1);
  const { pending } = await probe.revokedWhileRunning("read", origin);
  // The installation keeps its read grant: the same read for a client granted on its own still runs.
  assert.deepEqual(await probe.invoke(probe.mcp, peer), { id: 1 });
  assert.deepEqual(await probe.invoke(probe.other, origin), { id: 1 });
  const before = probe.reads();
  probe.release.resolve();
  const settled = await pending;
  assert.equal(probe.reads() - before, 0, "the revoked call's read must not reach SQLite");
  assert.equal(settled.result, undefined);
  assert.equal(code(settled.error), "mcp.action_revoked");
});

test("BCC-10 S-plugin-read-original-caller a read the call already passed answers only for its own turn: revoked after it, the next read runs no statement", { timeout: 60_000 }, async t => {
  // A read's check is kept for the rest of the turn it ran in (assertPluginReadCurrent); the revoke comes from another request, in a later
  // turn, so the read after it asks again.
  const probe = await probeHome(t);
  const { pending } = await probe.revokedWhileRunning("reread", reread);
  assert.equal(probe.reads(), 1, "the read before the revoke ran");
  probe.release.resolve();
  const settled = await pending;
  assert.equal(probe.reads(), 1, "the read after the revoke must not reach SQLite");
  assert.equal(settled.result, undefined);
  assert.equal(code(settled.error), "mcp.action_revoked");
});

test("BL-read-check-generation a project membership change invalidates the same invocation before its next synchronous read", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const plugin_id = builtinPluginUuid("pages");
  const { project_id } = await home.createProject("Read visibility", [plugin_id]);
  await home.withCatalog({ homeDirectory: home.home }, catalog => {
    const instance = { install_id: "project-read", installation_generation: "generation-1" };
    const caller: ActionExecutionContext = {
      actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
      project_id, permissions: ["bl943:read"], beforeEffect: async () => {},
      assert_authority_current() {
        if (!catalog.projectPluginMembership(project_id).plugins.includes(plugin_id))
          throw new ActionError("actions.plugin_disabled", "Plugin no longer in this project", { text_key: "" });
      },
    };
    runInPluginAction({ ...instance, definition: origin, caller }, () => {
      assertPluginReadCurrent(instance);
      // No await here. A later turn would recheck even if the membership writer never invalidated the first read.
      const removed = catalog.setPartitionPlugins(project_id, LOCAL_PERSON_ACTOR_ID, { changes: [{ plugin_id, enabled: false }] });
      assert.ok(!removed.plugins.includes(plugin_id));
      assert.throws(() => assertPluginReadCurrent(instance), { code: "actions.plugin_disabled" });
      catalog.setPartitionPlugins(project_id, LOCAL_PERSON_ACTOR_ID, { changes: [{ plugin_id, enabled: true }] });
      assertPluginReadCurrent(instance);
    });
  });
});

test("BCC-10 S-plugin-read-original-caller the project journal read asks the original caller too", { timeout: 60_000 }, async t => {
  const probe = await probeHome(t);
  assert.deepEqual(await probe.invoke(probe.mcp, journalRead), { id: 0 });
  const { pending } = await probe.revokedWhileRunning("journal", journalRead);
  probe.release.resolve();
  const settled = await pending;
  assert.equal(settled.result, undefined);
  assert.equal(code(settled.error), "mcp.action_revoked");
});

test("BCC-10 S-plugin-read-original-caller a write whose caller passed beforeEffect and is revoked during the wait begins no transaction and writes nothing", { timeout: 60_000 }, async t => {
  const probe = await probeHome(t);
  assert.deepEqual(await probe.invoke(probe.mcp, command, { id: 2 }), { id: 2 });
  const { pending } = await probe.revokedWhileRunning("write", command, { id: 3 });
  const exec = DatabaseSync.prototype.exec, boundaries: string[] = [];
  t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (/^(BEGIN IMMEDIATE|COMMIT)$/iu.test(sql) && this.location() === probe.scope.libraryPath()) boundaries.push(sql);
    return Reflect.apply(exec, this, [sql]);
  });
  probe.release.resolve();
  const settled = await pending;
  assert.equal(code(settled.error), "mcp.action_revoked");
  assert.equal(settled.result, undefined);
  assert.deepEqual(boundaries, []);
  const check = new DatabaseSync(probe.scope.libraryPath(), { readOnly: true });
  try { assert.equal(Number(check.prepare("SELECT count(*) AS n FROM bl943_notes WHERE id=3").get()?.n), 0); }
  finally { check.close(); }
});
