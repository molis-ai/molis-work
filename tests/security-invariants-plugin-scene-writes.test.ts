import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionSceneBinding, type ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_TABLE_SQL, type PluginDatabaseDeclaration, type PluginDefinition, type PluginHostServices, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, partitionPluginScope, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import { attentionEntries } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";

// S-88 (PG-032 P4, user decision 2026-10-26): a plugin's scene callback writes Attention handling or a ledger edge through
// `services.attention` / `services.contextLedger` only when the scene itself declares the write permission, the callback may write
// (not a read-only one) and its own `beforeEffect` already returned. Everything else keeps being refused, and ledger writes join the
// plugin's own partition transaction.

const OWNER = "owner", A_WRITE = "attention:write", L_WRITE = "context-ledger:write";
const textInput = { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"] };
const decisionOutput = { type: "object", properties: { follow_up: { type: "boolean" } }, required: ["follow_up"] };
const judgment: ActionDefinition = { capability_id: "judgments.scene-write", operation: "command",
  action: { title: "判断", description: "判断一段文字", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp", "agent"], permissions: [],
    subject_kinds: ["feedback"], input_schema: textInput, output_schema: decisionOutput } };
const ref = (id: string) => ({ module: "plugins" as const, id, version: null, scope: { kind: "personal" as const, id: DEMO_PROJECT_ID }, project_id: DEMO_PROJECT_ID, object_type: "probe" });

type Step = "write" | "no-before" | "no-before-ledger" | "no-before-database" | "revoked" | "ledger" | "retained";

/** A plugin of the test: a scene whose callbacks do what `state.step` says, with its own partition library. */
function sceneProbe(short: string, scenePermissions: readonly string[]) {
  const id = testPluginUuid(`com.example.${short}`), read = `${short}:read`, write = `${short}:write`;
  const scene: ActionSceneDefinition = { scene_id: `${id}.arrived`, version: 1, title: "到达", description: "处理到达的文字", trigger: "arrived", scope: "project",
    subject_kinds: ["feedback"], event_schema: textInput, input_schema: textInput, result_schema: decisionOutput, permissions: [...scenePermissions] };
  const state = { step: "write" as Step, hook: () => {}, outcome: undefined as unknown, prepared: undefined as unknown, services: undefined as PluginHostServices | undefined,
    retained: undefined as (() => unknown) | undefined, prepareEffect: false, bindings: new Map<string, ActionSceneBinding>(), entryId: "" };
  const table: PluginDatabaseDeclaration = { version: 1, read_permission: read, write_permission: write,
    schema: `CREATE TABLE ${short}_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);\n${ATTENTION_TABLE_SQL}` };
  const manifest: PluginManifest = { plugin_uuid: id, name: id,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", read, write, A_WRITE, L_WRITE, "attention:read"].map(permission => ({ permission, reason: "写自己的数据" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [], action_scenes: [scene],
    databases: { partition: table }, attention: { subjects: [{ type: "goal_decision", object_kind: "goal", reasons: [{ id: "goal_decision" }] }] },
  };
  const definition: PluginDefinition = { manifest, async start(context) {
    state.services = context.services;
    return { views: [], actions: [], action_scenes: [{ scene_id: scene.scene_id, version: 1,
      bindings: () => [...state.bindings.values()],
      bind: (_caller, value) => { state.bindings.set(value.binding_id, value); },
      // A read-only callback that tries to write: it is handed no way to.
      prepare: async (_caller, event) => {
        if (state.step === "write") try {
          await state.services!.database!.transaction(tx => {
            tx.run(`INSERT INTO ${short}_notes (text) VALUES (?)`, ["from-prepare"]);
            state.services!.contextLedger!.join(tx, w => { w.put({ key: "edge-from-prepare", type: "probe.refers", source: ref("from-prepare"), target: ref("from-prepare-target"), cause: "测试" }); });
          }, { before: async () => { state.prepareEffect = true; } });
          state.prepared = "allowed";
        } catch (error) { state.prepared = error; }
        return { input: event };
      },
      consume: async (caller, input) => {
        const name = (input as { text: string }).text, own = state.services!, database = own.database!;
        if (state.step === "no-before") {
          await own.attention!.setStatus({ owner_plugin_uuid: id, entry_id: state.entryId }, "done", 1);
          return {};
        }
        if (state.step === "no-before-ledger") {
          await database.transaction(tx => {
            tx.run(`INSERT INTO ${short}_notes (text) VALUES (?)`, [name]);
            own.contextLedger!.join(tx, w => { w.put({ key: `edge-${name}`, type: "probe.refers", source: ref(name), target: ref(`${name}-target`), cause: "测试" }); });
          });
          return {};
        }
        if (state.step === "no-before-database") {
          await database.transaction(tx => { tx.run(`INSERT INTO ${short}_notes (text) VALUES (?)`, [name]); }, { before: async () => {} });
          return {};
        }
        if (state.step === "retained") {
          await caller.beforeEffect();
          await database.transaction(tx => {
            own.contextLedger!.join(tx, w => { state.retained = () => w.put({ key: `edge-${name}`, type: "probe.refers", source: ref(name), target: ref(`${name}-target`), cause: "测试" }); });
          });
          return {};
        }
        if (state.step === "ledger") {
          await database.transaction(tx => {
            tx.run(`INSERT INTO ${short}_notes (text) VALUES (?)`, [name]);
            try {
              own.contextLedger!.join(tx, w => { w.put({ key: `edge-${name}`, type: "probe.refers", source: ref(name), target: ref(`${name}-target`), cause: "测试" }); });
              state.outcome = "allowed";
            } catch (error) { state.outcome = error; throw error; }
          }, { before: caller.beforeEffect });
          return {};
        }
        await caller.beforeEffect();
        if (state.step === "revoked") state.hook();
        try {
          await own.attention!.setStatus({ owner_plugin_uuid: id, entry_id: state.entryId }, "done", 1);
          await database.transaction(tx => { tx.run(`INSERT INTO ${short}_notes (text) VALUES (?)`, [name]); });
          state.outcome = "allowed";
        } catch (error) { state.outcome = error; throw error; }
        return {};
      } }] };
  } };
  return { id, short, scene, definition, state };
}

async function platform(t: TestContext, scenePermissions: Record<string, readonly string[]>) {
  const home = mkdtempSync(join(tmpdir(), "plugin-scene-writes-")), file = partitionDatabasePath(home, DEMO_PROJECT_ID);
  mkdirSync(dirname(file), { recursive: true });
  ensureStorageSpace(home);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const artifacts = new ArtifactsModule(ports), processItems = new ProcessItemsModule(ports), ui = new UiHost();
  const platforms: Array<ReturnType<typeof createPluginPlatform>> = [];
  t.after(async () => {
    try {
      for (const running of platforms) {
        await running.closeCoordination();
        for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
      }
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const probes = Object.fromEntries(Object.entries(scenePermissions).map(([short, permissions]) => [short, sceneProbe(short, permissions)]));
  for (const item of Object.values(probes)) {
    const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
      artifacts, processItems, ui,
      privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
      home: testPluginPlatformHome(home, () => null),
      partitionScope: partitionPluginScope(home, DEMO_PROJECT_ID, item.id, item.id) });
    platforms.push(running);
    const definition = preinstalled(item.definition);
    const started = await running.start([{ definition }]);
    assert.deepEqual([...started.running], [item.id], JSON.stringify(started));
  }
  actions.registry.registerProvider({ provider: { provider_id: "system-judgments", title: "判断", kind: "system" }, definitions: [judgment],
    handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  const seedEntry = async (item: ReturnType<typeof sceneProbe>, subjectId: string) => {
    const created = await item.state.services!.database!.transaction(tx =>
      attentionEntries(tx, item.definition.manifest.attention).create({ subject_type: "goal_decision", subject_id: subjectId, reason: "goal_decision" }).entry);
    item.state.entryId = created.entry_id;
    return created.entry_id;
  };
  const withOwnDb = <T>(item: ReturnType<typeof sceneProbe>, read: (db: DatabaseSync) => T, fallback: T): T => {
    const path = partitionPluginScope(home, DEMO_PROJECT_ID, item.id, item.id).libraryPath();
    if (!existsSync(path)) return fallback;
    const db = new DatabaseSync(path, { readOnly: true });
    try { return read(db); } finally { db.close(); }
  };
  const disposition = (item: ReturnType<typeof sceneProbe>, entryId: string) =>
    store.db.prepare("SELECT project_id, status FROM attention_dispositions WHERE owner_plugin_uuid = ? AND entry_id = ?").get(item.id, entryId);
  const edge = (item: ReturnType<typeof sceneProbe>, name: string) =>
    withOwnDb(item, db => {
      const row = db.prepare("SELECT actor_id FROM context_edges WHERE edge_key LIKE ?").get(`%:edge-${name}`) as { actor_id: string } | undefined;
      return row ? { ...row } : undefined;
    }, undefined);
  const noted = (item: ReturnType<typeof sceneProbe>, name: string) =>
    withOwnDb(item, db => db.prepare(`SELECT 1 FROM ${item.short}_notes WHERE text = ?`).get(name) !== undefined, false);
  return { store, client: actions.client, probes, seedEntry, disposition, edge, noted };
}

/** The original caller; `revoke` makes its last authority check fail from then on. */
function caller() {
  let refusal: ActionError | undefined;
  const context: ActionCallContext = { actor_id: OWNER, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [A_WRITE, L_WRITE], assert_authority_current: () => { if (refusal) throw refusal; } };
  return { context, revoke: () => { refusal = new ActionError("actions.forbidden", "the caller was revoked", { text_key: "" }); } };
}

async function runScene(env: Awaited<ReturnType<typeof platform>>, probe: ReturnType<typeof sceneProbe>, step: Step, text: string, who = caller()) {
  probe.state.step = step; probe.state.hook = who.revoke;
  const binding: ActionSceneBinding = { binding_id: `${probe.short}-${step}`, scene_id: probe.scene.scene_id, scene_version: 1, project_id: DEMO_PROJECT_ID,
    function: { capability_id: judgment.capability_id }, enabled: true, title: "绑定", href: "/x" };
  await env.client.bind(who.context, binding);
  return env.client.runScene(who.context, probe.scene, binding.binding_id, { text }).then(() => "ran" as const, (error: unknown) => error as { code?: string });
}

/** Refused with `actions.forbidden` for the reason `why` says: the gate that is meant to refuse is the one that did. */
const refusedFor = (outcome: unknown, why: RegExp) => {
  const error = outcome as { code?: string; message?: string };
  return error.code === "actions.forbidden" && why.test(error.message ?? "");
};

function writeRefused(outcome: unknown, why: string) {
  assert.ok(outcome instanceof ActionError, why);
  assert.equal(outcome.code, "actions.forbidden", why);
  assert.equal(outcome.text_key, "common.error.forbidden", why);
}

test("RAC-847 S-88 a scene that declares attention:write writes Attention handling and contextLedger edges once its beforeEffect returned", async t => {
  const env = await platform(t, { sceneopen: [A_WRITE, L_WRITE], scenelean: [A_WRITE] });
  const open = env.probes.sceneopen!;
  const entryId = await env.seedEntry(open, "allowed-entry");
  assert.equal(await runScene(env, open, "write", "allowed-entry"), "ran");
  assert.deepEqual(env.disposition(open, entryId), { project_id: DEMO_PROJECT_ID, status: "done" });
  assert.ok(env.noted(open, "allowed-entry"), "the plugin's own row and the handling land after beforeEffect");
  assert.equal(await runScene(env, open, "ledger", "allowed-edge"), "ran");
  assert.deepEqual(env.edge(open, "allowed-edge"), { actor_id: OWNER });
  assert.ok(env.noted(open, "allowed-edge"), "the plugin's own row and the ledger edge land in one transaction");
});

test("RAC-848 S-88 a read-only scene callback cannot write, and nothing of its attempt stays", async t => {
  const env = await platform(t, { sceneopen: [A_WRITE, L_WRITE] });
  const open = env.probes.sceneopen!;
  await env.seedEntry(open, "after-prepare");
  assert.equal(await runScene(env, open, "write", "after-prepare"), "ran");
  assert.ok(open.state.prepared instanceof ActionError);
  assert.equal(open.state.prepared.code, "actions.forbidden");
  assert.equal(open.state.prepared.text_key, "common.error.forbidden");
  assert.equal(open.state.prepareEffect, false, "read-only prepare was refused before its transaction's beforeEffect");
  assert.equal(env.edge(open, "from-prepare"), undefined);
  assert.equal(env.noted(open, "from-prepare"), false);
});

test("RAC-848 S-88 a scene that does not declare the permission cannot write it, even though the plugin holds the grant", async t => {
  const env = await platform(t, { scenelean: [A_WRITE], scenebare: [] });
  const lean = env.probes.scenelean!, bare = env.probes.scenebare!;
  const noEdge = await runScene(env, lean, "ledger", "needs-l-write");
  writeRefused(noEdge, "a scene with attention:write only cannot write the ledger");
  assert.equal(env.edge(lean, "needs-l-write"), undefined);
  assert.equal(env.noted(lean, "needs-l-write"), false);
  const bareEntry = await env.seedEntry(bare, "needs-a-write");
  const noEntry = await runScene(env, bare, "write", "needs-a-write");
  writeRefused(noEntry, "a scene that declares nothing writes nothing");
  assert.equal(env.disposition(bare, bareEntry), undefined);
  assert.equal(env.noted(bare, "needs-a-write"), false);
  const allowed = await env.seedEntry(lean, "needs-a-write");
  assert.equal(await runScene(env, lean, "write", "needs-a-write"), "ran");
  assert.deepEqual(env.disposition(lean, allowed), { project_id: DEMO_PROJECT_ID, status: "done" }, "a scene with attention:write can mark its entry done");
});

test("RAC-848 S-88 a scene callback writes only after its own beforeEffect returned: a no-op wait in its place is refused", async t => {
  const env = await platform(t, { sceneopen: [A_WRITE, L_WRITE] });
  const open = env.probes.sceneopen!;
  const entryId = await env.seedEntry(open, "skipped-wait");
  const outcome = await runScene(env, open, "no-before", "skipped-wait");
  writeRefused(outcome, "attention cannot be changed before beforeEffect");
  assert.equal(env.disposition(open, entryId), undefined);
  assert.equal(env.noted(open, "skipped-wait"), false);
  const ledgerOutcome = await runScene(env, open, "no-before-ledger", "skipped-wait-ledger");
  writeRefused(ledgerOutcome, "the ledger cannot be changed before beforeEffect");
  assert.equal(env.edge(open, "skipped-wait-ledger"), undefined);
  assert.equal(env.noted(open, "skipped-wait-ledger"), false);
  const databaseOutcome = await runScene(env, open, "no-before-database", "skipped-wait-database");
  writeRefused(databaseOutcome, "the plugin's own database cannot be written before beforeEffect");
  assert.equal(env.noted(open, "skipped-wait-database"), false);
  assert.equal(await runScene(env, open, "write", "skipped-wait"), "ran");
  assert.deepEqual(env.disposition(open, entryId), { project_id: DEMO_PROJECT_ID, status: "done" }, "the same entry after beforeEffect");
  assert.equal(await runScene(env, open, "ledger", "skipped-wait-ledger"), "ran");
  assert.deepEqual(env.edge(open, "skipped-wait-ledger"), { actor_id: OWNER }, "the same edge after beforeEffect");
});

test("RAC-849 S-88 a caller revoked after the callback's wait writes nothing, and a writer kept past the callback writes nothing", async t => {
  const env = await platform(t, { sceneopen: [A_WRITE, L_WRITE] });
  const open = env.probes.sceneopen!;
  const entryId = await env.seedEntry(open, "revoked-entry");
  const revoked = await runScene(env, open, "revoked", "revoked-entry");
  assert.ok(refusedFor(revoked, /the caller was revoked/), String((revoked as Error).message));
  assert.equal(env.disposition(open, entryId), undefined);
  assert.equal(env.noted(open, "revoked-entry"), false);
  assert.equal(await runScene(env, open, "retained", "kept-entry"), "ran");
  assert.throws(() => open.state.retained!(), { code: "actions.forbidden", text_key: "common.error.forbidden" });
  assert.equal(env.edge(open, "kept-entry"), undefined);
});
