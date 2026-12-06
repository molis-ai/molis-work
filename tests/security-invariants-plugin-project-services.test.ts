import { createTestSourcePull } from "./fixtures/source-pull.js";
import { listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, subjectContext, type ActionCallContext, type ActionDefinition, type ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginDatabaseDeclaration, PluginDefinition, PluginHostServices, PluginManifest, PluginProjectDatabaseTransaction, PluginAttentionEntryRecord,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { createHostPermissions, createPluginPlatform, DEMO_PROJECT_ID, hostEnabledPlugins, LocalProjectDatabase, registerHostCode, servicePermission } from "@molis-ai/molis-work-app-local-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createInboxContentHandlers, inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { createEvidenceContentStore, type SecretStore } from "@molis-ai/molis-work-storage";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { deferred } from "./fixtures/home-runtime.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { GoalProjectApplication, seedBoard } from "./fixtures/goal-application.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// S-68 (PG-087, PG-094 S9-0b): a plugin reaches the project's Attention entries and Context Ledger edges only through
// `services.attention` and `services.contextLedger`. Each call asks the grants, the installation and the original caller of the action
// it runs for, a write joins the plugin's own transaction, and the entry's owner is always the installation's plugin UUID: the writer
// names no owner, and an owner a plugin slips into its input has no effect (batch 113 item 20, (d)).
// ATTN-OWNER-05: the original cancellation/revocation/installation/transaction cases below exercise owned writes.

const HOST_ACTOR = "tester", OWNER = "owner", AT = "2026-10-24T00:00:00.000Z";
const A_READ = "attention:read", A_WRITE = "attention:write", L_READ = "context-ledger:read", L_WRITE = "context-ledger:write";
type Call = "create" | "setStatus" | "deleteSubject" | "put" | "remove" | "list" | "get" | "waiting" | "ledgerList" | "ledgerGet" | "history";
const WRITES: readonly Call[] = ["create", "setStatus", "deleteSubject", "put", "remove"];
const READS: readonly Call[] = ["list", "get", "waiting", "ledgerList", "ledgerGet", "history"];
const FAILURES = ["revoke", "cancel", "replace"] as const;

const ref = (id: string) => ({ module: "plugins" as const, id, version: null, scope: { kind: "personal" as const, id: DEMO_PROJECT_ID }, project_id: DEMO_PROJECT_ID, object_type: "probe" });

/** One call of the two services as a plugin makes it, inside its transaction (writes) or beside it (reads). */
function call(services: PluginHostServices, tx: PluginProjectDatabaseTransaction, which: Call, owner: string, name: string, subject = "goal_decision"): unknown {
  const attention = services.attention!, ledger = services.contextLedger!, join = attention.join!;
  const type = subject as "goal_decision";
  switch (which) {
    case "create": return join(tx, w => w.create({ subject_type: type, subject_id: name, reason: "goal_decision", detail: { name } }));
    case "setStatus": return join(tx, w => w.setStatus("none", "in_progress"));
    case "deleteSubject": return join(tx, w => w.deleteSubject(type, name));
    case "put": return ledger.join(tx, w => w.put({ key: `edge-${name}`, type: "probe.refers", source: ref(name), target: ref(`${name}-target`), cause: "测试" }));
    case "remove": return ledger.join(tx, w => w.remove(`edge-${name}`, "测试"));
    case "list": return attention.list();
    case "get": return attention.get({ owner_plugin_uuid: owner, entry_id: "none" });
    case "waiting": return attention.listWaiting();
    case "ledgerList": return ledger.list();
    case "ledgerGet": return ledger.get(`edge-${name}`);
    default: return ledger.history(`edge-${name}`);
  }
}

interface ProbeInput {
  readonly name: string; readonly step: string; readonly which?: Call; readonly subject?: string;
  readonly target_owner?: string; readonly target_id?: string; readonly entry_id?: string;
  readonly status?: "open" | "in_progress" | "done" | "dismissed"; readonly revision?: number;
}

/** How a probe declares a subject type: the kind of its objects and the one reason it writes (the type's own name). */
const declaredSubject = (type: string) => ({ type, object_kind: type === "goal_decision" ? "goal" : "source",
  reasons: [{ id: type, attention: type === "goal_decision" ? "needs_decision" as const : "failed" as const }] });

/** A plugin that exists only for the test, with a table of its own in the project's library; `grants` are the permissions it asks for. */
function probe(short: string, grants: readonly string[], subjects: readonly string[], peer?: () => PluginHostServices, actionPermissions?: readonly string[],
  idOf = testPluginUuid(`com.example.${short}`)) {
  const id = idOf, read = `${short}:read`, write = `${short}:write`;
  const gate = { entered: deferred(), release: deferred(), left: undefined as Promise<unknown> | undefined, hook: () => {}, inner: undefined as unknown, value: undefined as unknown, kept: undefined as (() => unknown) | undefined };
  let services: PluginHostServices | undefined;
  const table: PluginDatabaseDeclaration = { version: 1, read_permission: read, write_permission: write,
    schema: `CREATE TABLE ${short}_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);` };
  const act: ActionDefinition<ProbeInput, boolean> = { capability_id: `${id}.act`, version: 1, operation: "command", action: { scope: "project", audiences: ["user"],
    permissions: [write, ...(actionPermissions ?? grants)], subject_kinds: [], scheduling: "concurrent", title: "写一项并记注意力", description: "写一项并记注意力", kind: "operation", effect: "local_write",
    input_schema: { type: "object", required: ["name", "step"], properties: { name: { type: "string" }, step: { type: "string" },
      which: { type: "string" }, subject: { type: "string" }, target_owner: { type: "string" }, target_id: { type: "string" }, entry_id: { type: "string" },
      status: { enum: ["open", "in_progress", "done", "dismissed"] }, revision: { type: "integer" } } }, output_schema: { type: "boolean" } } };
  const manifest: PluginManifest = { plugin_uuid: id, version: "1.0.0", name: id, kind: "app",
    publisher: { publisher_id: "molis", signature: `probe-${short}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", read, write, ...grants].map(permission => ({ permission, reason: "写自己的数据" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [act], databases: { project: table },
    // Batch 44 C8: each type in the plugin's own words, with the object kind it refers to and the reasons it may give.
    ...(subjects.length > 0 ? { attention: { subjects: subjects.map(declaredSubject) } } : {}),
    upgrade_compatibility: { compatible_from_versions: ["1.0.0"], migratable_from_versions: [] } };
  const insert = (tx: PluginProjectDatabaseTransaction, name: string) => tx.run(`INSERT INTO ${short}_notes (text) VALUES (?)`, [name]);
  const definition: PluginDefinition = { manifest, async start(context) {
    services = context.services;
    return { kind: "app", views: [], actions: [{ ...act, handle: async (_caller, raw) => {
      const input = raw as ProbeInput, own = context.services!, database = own.project_database!;
      const held = () => { gate.entered.resolve(); return gate.release.promise; };
      const both = (tx: PluginProjectDatabaseTransaction) => { insert(tx, input.name); for (const which of ["create", "put"] as const) call(own, tx, which, id, input.name); };
      if (input.step === "wait") await database.transaction(held, both);
      else if (input.step === "both") await database.transaction(async () => {}, both);
      else if (input.step === "mid") {
        // The caller changes inside the write body, between the plugin's own statement and the service call.
        await database.transaction(async () => {}, tx => {
          insert(tx, input.name); gate.hook();
          try { call(own, tx, input.which!, id, input.name, input.subject); gate.inner = "allowed"; } catch (error) { gate.inner = error; throw error; }
        });
      } else if (input.step === "plain") await database.transaction(async () => {}, tx => { insert(tx, input.name); call(own, tx, input.which!, id, input.name, input.subject); });
      else if (input.step === "retain") {
        let kept: PluginProjectDatabaseTransaction | undefined;
        await database.transaction(async () => {}, tx => { kept = tx; });
        call(own, kept!, input.which!, id, input.name);
      } else if (input.step === "leave") {
        gate.left = gate.release.promise.then(() => database.transaction(async () => {}, tx => { call(own, tx, "create", id, input.name); }));
      } else if (input.step === "borrow") {
        await peer!().project_database!.transaction(async () => {}, tx => { call(peer!(), tx, "create", id, input.name); });
      } else if (input.step === "foreign") {
        await database.transaction(async () => {}, tx => { insert(tx, input.name); own.contextLedger!.join(tx, w => w.put({ key: `edge-${input.name}`, type: "probe.refers",
          source: { ...ref(input.name), scope: { kind: "personal", id: "another-project" } }, target: ref(`${input.name}-target`), cause: "测试" })); });
      } else if (input.step === "twice") {
        // Two writes of one join; the caller changes between them, so the second must ask again.
        await database.transaction(async () => {}, tx => {
          insert(tx, input.name);
          const second = `${input.name}-second`;
          if (input.which === "put") own.contextLedger!.join(tx, w => {
            w.put({ key: `edge-${input.name}`, type: "probe.refers", source: ref(input.name), target: ref(`${input.name}-target`), cause: "测试" });
            gate.hook();
            try { w.put({ key: `edge-${second}`, type: "probe.refers", source: ref(second), target: ref(`${second}-target`), cause: "测试" }); gate.inner = "allowed"; } catch (error) { gate.inner = error; throw error; }
          });
          else own.attention!.join!(tx, w => {
            w.create({ subject_type: "goal_decision", subject_id: input.name, reason: "goal_decision" });
            gate.hook();
            try { w.create({ subject_type: "goal_decision", subject_id: second, reason: "goal_decision" }); gate.inner = "allowed"; } catch (error) { gate.inner = error; throw error; }
          });
        });
      } else if (input.step === "stray") {
        // A plugin that names a project of its own in the entry it adds.
        await database.transaction(async () => {}, tx => { own.attention!.join!(tx, w => { w.create({ subject_type: "goal_decision", subject_id: input.name, reason: "goal_decision", project_id: "another-project" } as never); }); });
      } else if (input.step === "undeclared-reason") {
        // A declared type with a reason the Manifest does not give for it.
        await database.transaction(async () => {}, tx => { insert(tx, input.name); own.attention!.join!(tx, w => {
          w.create({ subject_type: "goal_decision", subject_id: input.name, reason: "source_fault" }); }); });
      } else if (input.step === "owned") {
        await database.transaction(async () => {}, tx => {
          insert(tx, input.name);
          own.attention!.join!(tx, w => {
            const type = (input.subject ?? "goal_decision") as "goal_decision" | "source_fault";
            const subject = { subject_type: type, subject_id: input.target_id ?? input.name };
            // A forged owner rides along as an extra field, as a plugin could pass one: the writer stamps the installation's own.
            const forged = input.target_owner === undefined ? {} : { owner_plugin_uuid: input.target_owner, owner_plugin_id: input.target_owner };
            try {
              gate.value = input.which === "deleteSubject" ? w.deleteSubject(subject.subject_type, subject.subject_id)
                : input.which === "setStatus" ? w.setStatus(input.entry_id!, input.status ?? "done", input.revision)
                  : w.create({ ...subject, reason: type, ...forged, ...(input.entry_id === undefined ? {} : { entry_id: input.entry_id }) } as Parameters<typeof w.create>[0]);
              gate.inner = "allowed";
            } catch (error) { gate.inner = error; throw error; }
          });
        });
      } else if (input.step === "handle") {
        // The person's handling of an entry, through the platform (not the owner's writer): it joins no transaction.
        try {
          gate.value = await own.attention!.setStatus({ owner_plugin_uuid: input.target_owner!, entry_id: input.entry_id! }, input.status ?? "done", input.revision ?? 1);
          gate.inner = "allowed";
        } catch (error) { gate.inner = error; throw error; }
      } else if (input.step === "keep") {
        // A writer kept past the transaction it joined.
        await database.transaction(async () => {}, tx => { own.attention!.join!(tx, w => { gate.kept = () => w.create({ subject_type: "goal_decision", subject_id: input.name, reason: "goal_decision" }); }); });
        gate.kept!();
      }
      return true;
    } }] };
  } };
  return { id, short, definition, act, write, gate, services: () => services ?? assert.fail("the probe has not started"),
    reset() { gate.entered = deferred(); gate.release = deferred(); gate.left = undefined; gate.hook = () => {}; gate.inner = undefined; gate.value = undefined; gate.kept = undefined; } };
}

/** A start that keeps its build in the release archive, as every shipped plugin's does: the merged Attention read trusts only that Manifest. */
const archived = (definition: PluginDefinition) => ({ definition, releaseArtifact: { capture: () => "export {}", restore: () => definition } });

/** The project platform the Host builds, with the plugins the cases need. */
async function platform(t: TestContext, options: { readonly permissionService?: true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "plugin-project-services-")), file = join(home, "project.db");
  seedBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  // With `permissionService`, the platform's services ask the Host's one permission service, as a Host's platform does (batch 113 P3), and this
  // platform's supervisor is the partition's enabled set. Without it, a platform with no Home answers from its installations' grants.
  let supervisor: ReturnType<typeof createPluginPlatform>["supervisor"] | undefined;
  const permissions = options.permissionService
    ? createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, homePlugins: () => undefined, beside: () => supervisor ? [supervisor] : [] }))
    : undefined;
  if (permissions) t.after(permissions.close);
  const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: HOST_ACTOR, db: store.db, journal: store,
    ...permissions ? { servicePermits: servicePermission(() => permissions.service, DEMO_PROJECT_ID) } : {},
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), home: null });
  supervisor = running.supervisor;
  t.after(async () => {
    try {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const all = [A_READ, A_WRITE, L_READ, L_WRITE];
  const main = probe("attnmain", all, ["goal_decision"]), peer = probe("attnpeer", all, ["goal_decision"], () => main.services());
  const reader = probe("attnreader", [A_READ, L_READ], []), bare = probe("attnbare", [], []);
  // The action of `loose` does not declare the permissions it holds: holding them is not enough to write.
  const loose = probe("attnloose", all, ["goal_decision"], undefined, []);
  // The probes stand in for plugins this Host ships (host trust), so the dotted pair needs no shared pinned key.
  // An install whose id is main's id and a dot more: with a dot as the separator, main's namespace would contain its names.
  // A plugin id is a UUID now, so no id is another's dot-prefix; the two installs stay as strangers sharing one ledger (S-68).
  const child = probe("attnchild", all, ["goal_decision"]);
  const source = probe("attnsource", all, ["source_fault"]);
  assert.deepEqual((await running.start([main, peer, reader, bare, loose, child, source].map(item => archived(registerHostCode(item.definition))))).running.toSorted(),
    [main, peer, reader, bare, loose, child, source].map(item => item.id).toSorted());
  const noted = (short: string, name: string) => store.db.prepare(`SELECT 1 FROM ${short}_notes WHERE text = ?`).get(name) !== undefined;
  const entry = (name: string) => store.db.prepare("SELECT project_id, status, reason FROM attention_entries WHERE subject_id = ?").get(name) as
    { project_id: string; status: string; reason: string } | undefined;
  // The edge is stored under its plugin's id: `<plugin_id>:edge-<name>`.
  const edge = (name: string) => store.db.prepare("SELECT actor_id FROM context_edges WHERE edge_key LIKE ?").get(`%:edge-${name}`) as { actor_id: string } | undefined;
  const keys = () => (store.db.prepare("SELECT edge_key FROM context_edges ORDER BY edge_key").all() as Array<{ edge_key: string }>).map(row => row.edge_key);
  const events = (name: string) => store.db.prepare("SELECT actor_id, type, project_id FROM events WHERE object_type = 'attention_entry' AND json_extract(payload_json, '$.subject_id') = ? ORDER BY seq")
    .all(name) as Array<{ actor_id: string; type: string; project_id: string }>;
  /** Nothing of this name in the plugin's table, the entries, the edges or the events. */
  const nothing = (short: string, name: string) => !noted(short, name) && entry(name) === undefined && edge(name) === undefined && events(name).length === 0;
  /** The person turns a platform service off for one plugin in this partition, in the permission service (C-09). */
  const turnOff = (pluginId: string, permission: string) => permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: DEMO_PROJECT_ID },
    { scope: { kind: "partition", partitionId: DEMO_PROJECT_ID }, subjectKey: `plugin:${pluginId}`, capability: capability.service(permission), enabled: false });
  return { home, store, client: actions.client, main, peer, reader, bare, loose, child, source, noted, entry, edge, keys, events, nothing, turnOff };
}

/** The original caller. */
function caller(permissions: readonly string[], extra: Partial<ActionCallContext> = {}) {
  const abort = new AbortController();
  let refusal: ActionError | undefined;
  const context: ActionCallContext = { actor_id: OWNER, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...permissions], signal: abort.signal,
    assert_authority_current: () => { if (refusal) throw refusal; }, ...extra };
  return { context, cancel: () => abort.abort(), revoke: () => { refusal = new ActionError("actions.forbidden", "the caller was revoked"); },
    replace: () => { refusal = new ActionError("actions.provider_changed", "the caller's provider changed"); } };
}

const permissionsOf = (item: { write: string }) => [item.write, A_WRITE, L_WRITE, A_READ, L_READ];
const codeOf = (failure: (typeof FAILURES)[number]) => failure === "revoke" ? "actions.forbidden" : "actions.provider_changed";
const outcomeOf = (promise: Promise<unknown>) => promise.then(() => "written" as const, (error: unknown) => error as { code?: string; name?: string });

const subjectOf = (item: ReturnType<typeof probe>, id: string) => ({ owner_plugin_uuid: item.id, subject_type: "goal_decision" as const, subject_id: id });
const createdOf = (item: ReturnType<typeof probe>) => item.gate.value as { entry: AttentionEntryRecord; created: boolean };
/** The owner's row as the platform's read gives it, without the handling the read lays over it. */
const ownedPart = ({ owner_status: _status, handling: _handling, ...entry }: PluginAttentionEntryRecord) => entry;
const ownedWrite = (client: ReturnType<typeof pluginActions>["client"], item: ReturnType<typeof probe>, input: Omit<ProbeInput, "step">) =>
  client.invoke(caller(permissionsOf(item)).context, item.act, { ...input, step: "owned" });
const attentionState = (store: LocalProjectDatabase) => ({
  entries: store.db.prepare("SELECT * FROM attention_entries ORDER BY entry_id").all(),
  events: store.db.prepare("SELECT * FROM attention_events ORDER BY event_id").all(),
  journal: store.db.prepare("SELECT * FROM events WHERE object_type = 'attention_entry' ORDER BY seq").all(),
  dispositions: store.db.prepare("SELECT * FROM attention_dispositions ORDER BY owner_plugin_uuid, entry_id").all(),
});

// ATTN-OWNER-01
test("S-68 ATTN-OWNER-01 equal kinds and bare ids belong independently to each plugin, including dot-related ids; only its own subject is deleted", async t => {
  const { store, client, main, peer, child, reader } = await platform(t);
  const name = "same-bare-id", rows: AttentionEntryRecord[] = [];
  for (const item of [main, peer, child]) {
    await ownedWrite(client, item, { name });
    const result = createdOf(item);
    assert.equal(result.created, true);
    assert.equal(result.entry.owner_plugin_uuid, item.id);
    assert.equal(result.entry.subject_id, name);
    rows.push(result.entry);
  }
  assert.equal(new Set(rows.map(row => row.entry_id)).size, 3);
  await ownedWrite(client, main, { name: "same-owner-replay", target_id: name });
  assert.equal(createdOf(main).created, false);
  assert.equal(createdOf(main).entry.entry_id, rows[0]!.entry_id);
  const reading = reader.services().attention!;
  assert.deepEqual(reading.list().items.filter(row => row.subject_id === name).map(row => row.owner_plugin_uuid).sort(), [main.id, peer.id, child.id].sort());
  for (const item of [main, peer, child]) {
    assert.equal(reading.findActiveForSubject(subjectOf(item, name))?.owner_plugin_uuid, item.id);
    assert.equal(reading.findForSubject(subjectOf(item, name)).length, 1);
  }
  await ownedWrite(client, main, { name: "delete-own", target_id: name, which: "deleteSubject" });
  assert.equal(main.gate.value, 1);
  assert.throws(() => reading.get({ owner_plugin_uuid: main.id, entry_id: rows[0]!.entry_id }), { code: "attention.entry_not_found" });
  assert.equal(reading.get({ owner_plugin_uuid: peer.id, entry_id: rows[1]!.entry_id }).owner_plugin_uuid, peer.id);
  assert.equal(reading.get({ owner_plugin_uuid: child.id, entry_id: rows[2]!.entry_id }).owner_plugin_uuid, child.id);
  assert.throws(() => reading.get({ owner_plugin_uuid: main.id, entry_id: rows[1]!.entry_id }), { code: "attention.entry_not_found" },
    "an entry is found under its own owner only");
  assert.deepEqual(store.db.prepare("SELECT type, owner_plugin_uuid FROM attention_events WHERE entry_id = ? ORDER BY at, event_id").all(rows[0]!.entry_id)
    .map(event => [(event as { type: string }).type, (event as { owner_plugin_uuid: string }).owner_plugin_uuid]),
  [["attention_entry.created", main.id], ["attention_entry.deleted", main.id]], "deleting the entry retains the event's factual owner");
});

// ATTN-OWNER-02, batch 113 item 20 (d)
test("S-68 ATTN-OWNER-02 a writer that names another owner in its input is refused and its own transaction writes nothing; the named owner's entry is unchanged", async t => {
  const { store, client, main, peer, noted } = await platform(t);
  await ownedWrite(client, main, { name: "create-victim" });
  const victim = createdOf(main).entry;
  const before = attentionState(store);
  await assert.rejects(ownedWrite(client, peer, { name: "forged-create", target_owner: main.id, target_id: "create-victim" }), { code: "actions.forbidden" });
  assert.ok(peer.gate.inner instanceof ActionError);
  assert.equal(peer.gate.inner.code, "actions.forbidden", "create itself refused, before any later commit check");
  assert.equal(noted(peer.short, "forged-create"), false, "the writer's own row rolls back with it");
  assert.deepEqual(ownedPart(peer.services().attention!.get({ owner_plugin_uuid: main.id, entry_id: victim.entry_id })), victim, "the named owner's entry is as it was");
  assert.deepEqual(attentionState(store), before);
});

// ATTN-OWNER-03, batch 113 item 20 (d)
test("S-68 ATTN-OWNER-03 a writer's deleteSubject reaches only its own entries: a foreign owner's subject of the same id, its events and the journal are unchanged", async t => {
  const { store, client, main, peer } = await platform(t);
  await ownedWrite(client, main, { name: "delete-victim" });
  const victim = createdOf(main).entry, before = attentionState(store);
  await ownedWrite(client, peer, { name: "forged-delete", which: "deleteSubject", target_owner: main.id, target_id: "delete-victim" });
  assert.equal(peer.gate.value, 0, "the writer names no owner: it deletes its own subject of that id, of which there is none");
  assert.deepEqual(ownedPart(peer.services().attention!.get({ owner_plugin_uuid: main.id, entry_id: victim.entry_id })), victim);
  assert.deepEqual(attentionState(store), before);
});

// ATTN-OWNER-04, batch 113 item 20
test("S-68 ATTN-OWNER-04 another writer cannot set the status of an entry it does not own; the person's handling is the platform's, by revision, and never rewrites the owner's row", async t => {
  const { store, client, main, peer, reader, noted } = await platform(t);
  await ownedWrite(client, main, { name: "cross-status" });
  const entry = createdOf(main).entry, ref = { owner_plugin_uuid: main.id, entry_id: entry.entry_id };
  assert.deepEqual(ownedPart(reader.services().attention!.get(ref)), entry);
  const untouched = attentionState(store);
  await assert.rejects(ownedWrite(client, peer, { name: "close-other", which: "setStatus", entry_id: entry.entry_id, status: "done", revision: 1 }), { code: "attention.entry_not_found" });
  assert.equal(noted(peer.short, "close-other"), false, "the refused write rolls back the writer's own row");
  assert.deepEqual(attentionState(store), untouched);
  // The person closes it through the platform, as of the revision they saw; a revision from the future is the one in effect now, so it
  // cannot hold back the owner's later writes.
  await client.invoke(caller(permissionsOf(peer), { audit_actor_id: "status-author" }).context, peer.act,
    { name: "handle-other", step: "handle", target_owner: main.id, entry_id: entry.entry_id, status: "done", revision: 99 });
  const closed = reader.services().attention!.get(ref);
  assert.deepEqual(peer.gate.value, closed, "setStatus returns the entry with the status now in effect");
  assert.equal(closed.owner_plugin_uuid, main.id);
  assert.equal(closed.status, "done");
  assert.equal(closed.owner_status, "open");
  assert.equal(closed.revision, 1, "the person's handling makes no revision of the owner's");
  assert.equal(closed.handling?.by, "status-author");
  assert.equal(closed.handling?.seen_revision, 1, "a forged revision ahead of the owner's is taken as the owner's");
  assert.deepEqual(attentionState(store).entries, untouched.entries, "the owner's row is as the owner wrote it");
  assert.deepEqual(attentionState(store).journal, untouched.journal);
  // A stale revision of the owner's own write still rolls back.
  const before = attentionState(store);
  await assert.rejects(ownedWrite(client, main, { name: "stale-close", which: "setStatus", entry_id: entry.entry_id, status: "in_progress", revision: 2 }), { code: "attention.revision_conflict" });
  assert.equal(noted(main.short, "stale-close"), false);
  assert.deepEqual(attentionState(store), before);
  // The owner's later revision is a new state: it takes effect over the person's earlier handling.
  await ownedWrite(client, main, { name: "owner-reopens", which: "setStatus", entry_id: entry.entry_id, status: "in_progress", revision: 1 });
  const reopened = reader.services().attention!.get(ref);
  assert.equal(reopened.revision, 2);
  assert.equal(reopened.status, "in_progress", "revision decides which status is in effect");
  assert.equal(reopened.handling?.status, "done", "the person's handling is kept, no longer in effect");
});

// ATTN-OWNER-06
test("S-68 ATTN-OWNER-06 a custom entry id cannot name another owner's entry or another object of the same owner; every refusal rolls back", async t => {
  const { store, client, main, peer, noted } = await platform(t);
  await ownedWrite(client, main, { name: "custom-owner", entry_id: "global-custom-entry" });
  // While shared-library owners keep their entries in the one platform table, an entry id is unique across them (Goals-move PR deletes it).
  for (const [item, name] of [[peer, "collision-other"], [main, "collision-same-owner"]] as const) {
    const before = attentionState(store);
    await assert.rejects(ownedWrite(client, item, { name, entry_id: "global-custom-entry" }), { code: "actions.forbidden" });
    assert.ok(item.gate.inner instanceof ActionError);
    assert.equal(item.gate.inner.code, "actions.forbidden");
    assert.equal(noted(item.short, name), false);
    assert.deepEqual(attentionState(store), before);
  }
  const attention = peer.services().attention!;
  assert.throws(() => attention.get({ owner_plugin_uuid: peer.id, entry_id: "global-custom-entry" }), { code: "attention.entry_not_found" });
  assert.equal(attention.get({ owner_plugin_uuid: main.id, entry_id: "global-custom-entry" }).subject_id, "custom-owner");
});

// ATTN-OWNER-08, ATTN-OWNER-04
test("S-68 ATTN-OWNER-08 Feed's Inbox read chain and Goals' reconcile stay with their own entries: another owner's entry for the same bare Goal id reaches neither", async t => {
  const { store, client, peer } = await platform(t);
  const goals = new GoalProjectApplication(store), feed = createLocalFeedApplication(store.db), id = `${peer.id}:old-goal`;
  const goal = goals.goalEvents.createIntent({ project_id: DEMO_PROJECT_ID, goal_id: id, title: "Goal 的真实材料", outcome: "只属于原对象的内容",
    actor_id: OWNER, actor_kind: "user", idempotency_key: "consumer-goal", source_kind: "web" }).goal;
  await ownedWrite(client, peer, { name: "consumer-alias", target_id: id });
  const owned = createdOf(peer).entry;
  assert.equal(owned.subject_id, goal.goal_id);
  assert.equal(feed.listInboxEntries(DEMO_PROJECT_ID).some(entry => entry.entry_id === owned.entry_id), false);
  assert.equal(feed.snapshot(DEMO_PROJECT_ID).attention_entries.some(entry => entry.entry_id === owned.entry_id), false);
  assert.throws(() => feed.getInboxEntry(DEMO_PROJECT_ID, owned.entry_id), { code: "feed.entry_not_found" });
  assert.throws(() => feed.setInboxEntryStatus(DEMO_PROJECT_ID, owned.entry_id, "done"), { code: "feed.entry_not_found" });
  let relatedReads = 0;
  const unavailable = (): never => assert.fail("this test reads a Goal subject, not Feed content or a receive operation");
  const handlers = createInboxContentHandlers({
    entries: () => feed.listInboxEntries(DEMO_PROJECT_ID), entry: entryId => feed.getInboxEntry(DEMO_PROJECT_ID, entryId),
    briefs: async () => unavailable(),
    readSubject: async subject => { relatedReads++; return subjectContext({ subject, revision: "goal-test-revision", title: goal.title,
      content: goal.outcome, truncated: false, attached_to: [{ kind: "goal", id: goal.goal_id }] }); },
    readFeed: async () => unavailable(), receiveFeed: async () => unavailable(), admit: async () => unavailable(),
  });
  const subjectAction = handlers.find(handler => handler.capability_id === "inbox.subject.read")!;
  const subjectDefinition = inboxManifest.actions!.find(definition => definition.capability_id === subjectAction.capability_id)!;
  assert.ok(subjectDefinition);
  const inbox = new ActionService(), stop = inbox.registerProvider({
    provider: { provider_id: inboxManifest.plugin_uuid, plugin_id: inboxManifest.plugin_uuid, project_id: DEMO_PROJECT_ID, title: "Inbox", kind: "plugin" },
    definitions: [subjectDefinition], handlers: [subjectAction],
  });
  t.after(stop);
  const viewCaller: ActionCallContext = { actor_id: OWNER, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["inbox:read"] };
  await assert.rejects(inbox.invoke(viewCaller, subjectDefinition, { subject_id: owned.entry_id }), { code: "feed.entry_not_found" });
  assert.equal(relatedReads, 0, "the owned alias never reaches the Goal material resolver");
  goals.projectOpened(DEMO_PROJECT_ID);
  // Goals reads and closes the reminders it owns (its plugin UUID) and leaves another owner's entry for the same bare Goal id alone.
  assert.equal(peer.services().attention!.get({ owner_plugin_uuid: peer.id, entry_id: owned.entry_id }).status, "open", "it does not reconcile another owner's same bare Goal id");
});

// ATTN-OWNER-08
test("S-68 ATTN-OWNER-08 a real successful RSS pull resolves only Feed's own source fault, preserving another owner's same bare source id", { timeout: 60_000 }, async t => {
  const { home, store, client, source: writer } = await platform(t);
  const values = new Map<string, string>();
  const secrets: SecretStore = { get: key => values.get(key) ?? null, put: (key, value) => { values.set(key, value); },
    delete: key => { values.delete(key); }, createIfAbsent(key, value) { if (values.has(key)) return false; values.set(key, value); return true; },
    deleteIfPresent: key => values.delete(key), backend: () => ({ kind: "aes-gcm-file", label: "test memory", masterKeyExternal: false, formatVersion: 1 }) };
  const content = createEvidenceContentStore({ secretStore: secrets, rootDirectory: join(home, "evidence") });
  let pulls = 0;
  const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, db => createTestSourcePull({
    db, secretStore: secrets, content,
    async fetch() {
      pulls++;
      return new Response('<?xml version="1.0"?><rss version="2.0"><channel><title>Recovered</title><link>https://example.com/</link>'
        + '<item><guid>owner-recovery-1</guid><title>Recovered item</title><link>https://example.com/recovered</link><description>Recovered source content.</description></item></channel></rss>',
      { status: 200, headers: { "content-type": "application/rss+xml" } });
    },
  }));
  const source = service.register({ kind: "rss", definition_id: listTestFeedSourceCatalog()[0]!.id }).source;
  const old = service.feed.createInboxEntry({ projectId: DEMO_PROJECT_ID, subjectType: "source_fault", subjectId: source.source_id, reason: "source_fault" }).entry;
  await ownedWrite(client, writer, { name: "source-alias", subject: "source_fault", target_id: source.source_id });
  const owned = createdOf(writer).entry;
  await service.sync(source.source_id, { idempotencyKey: "attention-owner-recovery" });
  assert.ok(pulls > 0, "the real RSS runtime consumed the controlled transport");
  assert.equal(service.feed.getInboxEntry(DEMO_PROJECT_ID, old.entry_id).status, "done");
  assert.equal(writer.services().attention!.get({ owner_plugin_uuid: writer.id, entry_id: owned.entry_id }).status, "open", "source recovery does not settle another plugin's object");
  assert.equal(service.feed.snapshot(DEMO_PROJECT_ID).attention_entries.some(entry => entry.entry_id === owned.entry_id), false);
});

// RAC-273
test("S-68 a plugin's own wait does not stand in for its caller: revoked, cancelled or moved to another provider while it waits, the plugin's row, the entry and the edge are all absent", async t => {
  const { client, main, nothing } = await platform(t);
  for (const failure of FAILURES) {
    main.reset();
    const call = caller(permissionsOf(main)), name = `wait-${failure}`;
    const pending = outcomeOf(client.invoke(call.context, main.act, { name, step: "wait" }));
    await main.gate.entered.promise;
    call[failure]();
    main.gate.release.resolve();
    const outcome = await pending;
    if (failure === "cancel") assert.equal((outcome as { name?: string }).name, "AbortError", name);
    else assert.equal((outcome as { code?: string }).code, codeOf(failure), name);
    assert.equal(nothing(main.short, name), true, `${name}: refused after the plugin's own wait passed`);
  }
});

// RAC-274
for (const which of [...WRITES, ...READS]) {
  test(`S-68 ${which}: asks the original caller again inside the transaction; a caller that is gone by then writes and reads nothing, and the transaction rolls back`, async t => {
    const { client, main, nothing } = await platform(t);
    for (const failure of FAILURES) {
      main.reset();
      const call = caller(permissionsOf(main)), name = `${which}-${failure}`;
      main.gate.hook = call[failure];
      const outcome = await outcomeOf(client.invoke(call.context, main.act, { name, step: "mid", which }));
      const inner = main.gate.inner as { code?: string; name?: string } | "allowed" | undefined;
      assert.notEqual(inner, "allowed", `${name}: the service call itself refused, not only the commit after it`);
      for (const said of [outcome as { code?: string; name?: string }, inner as { code?: string; name?: string }]) {
        if (failure === "cancel") assert.equal(said.name, "AbortError", name);
        else assert.equal(said.code, codeOf(failure), name);
      }
      assert.equal(nothing(main.short, name), true, `${name}: the plugin's own row of the same transaction is rolled back with it`);
    }
  });
}

// RAC-274
for (const which of ["create", "put"] as const) {
  test(`S-68 ${which}: a second write of the same join asks the original caller again; one that is gone by then writes nothing, not even the first`, async t => {
    const { client, main, nothing } = await platform(t);
    for (const failure of FAILURES) {
      main.reset();
      const call = caller(permissionsOf(main)), name = `twice-${which}-${failure}`;
      main.gate.hook = call[failure];
      const outcome = await outcomeOf(client.invoke(call.context, main.act, { name, step: "twice", which }));
      const inner = main.gate.inner as { code?: string; name?: string } | "allowed" | undefined;
      assert.notEqual(inner, "allowed", `${name}: the second write itself refused`);
      for (const said of [outcome as { code?: string; name?: string }, inner as { code?: string; name?: string }]) {
        if (failure === "cancel") assert.equal(said.name, "AbortError", name);
        else assert.equal(said.code, codeOf(failure), name);
      }
      assert.equal(nothing(main.short, name), true, `${name}: the first write and the plugin's row went with it`);
      assert.equal(nothing(main.short, `${name}-second`), true, `${name}: the second write left nothing`);
    }
  });
}

// RAC-275
test("S-68 a writer kept past its transaction, a handle kept past its transaction, and work an action leaves running, write nothing", async t => {
  const { client, main, nothing } = await platform(t);
  main.reset();
  await assert.rejects(client.invoke(caller(permissionsOf(main)).context, main.act, { name: "kept", step: "keep" }), { code: "actions.forbidden" });
  assert.equal(nothing(main.short, "kept"), true, "a writer kept past its transaction writes nothing");
  for (const which of WRITES) {
    main.reset();
    const name = `retained-${which}`;
    await assert.rejects(client.invoke(caller(permissionsOf(main)).context, main.act, { name, step: "retain", which }), { code: "actions.forbidden" }, which);
    assert.equal(nothing(main.short, name), true, `${which}: a transaction handle kept past its transaction writes nothing`);
  }
  main.reset();
  assert.equal(await client.invoke(caller(permissionsOf(main)).context, main.act, { name: "left", step: "leave" }), true);
  main.gate.release.resolve();
  await assert.rejects(main.gate.left!, { code: "actions.expired" });
  assert.equal(nothing(main.short, "left"), true, "work left running after the action returned writes nothing");
});

// RAC-275
test("S-68 a service reached through one installation refuses inside another installation's action", async t => {
  const { client, main, peer, nothing } = await platform(t);
  peer.reset();
  await assert.rejects(client.invoke(caller(permissionsOf(peer)).context, peer.act, { name: "borrowed", step: "borrow" }), { code: "actions.forbidden" });
  assert.equal(nothing(main.short, "borrowed"), true, "the peer's action cannot write the main plugin's entries");
});

// RAC-276
test("S-68 the services are handed to every enabled plugin and each use asks: turned off by the person nothing is written, a reader cannot write, and an action that does not declare the permission cannot either", async t => {
  // Batch 113 P3 (总规范 §5.9 统筹口径二十四, 统筹 12-05): no Manifest list stands in front of the services; each use asks the permission
  // service, and the person turning a permission off for the plugin is what refuses it, with nothing written.
  const asked = await platform(t, { permissionService: true });
  // Since main #2643 the owner's writer (`attention.join`) is only an owner's that declares its entry kinds; reading and the person's
  // handling (`setStatus`) are handed to every enabled plugin (coordinator 12-05, not the user's words; was: `join` for the bare plugin too).
  assert.equal(typeof asked.bare.services().attention?.setStatus, "function", "handed out without the attention permission in the Manifest");
  assert.equal(typeof asked.bare.services().attention?.list, "function", "read handed out without the attention permission in the Manifest");
  assert.equal(typeof asked.bare.services().contextLedger?.join, "function", "handed out without the ledger permission in the Manifest");
  await asked.turnOff(asked.bare.id, A_WRITE); await asked.turnOff(asked.bare.id, L_WRITE);
  asked.bare.reset();
  await assert.rejects(asked.client.invoke(caller([asked.bare.write]).context, asked.bare.act, { name: "off-handle", step: "handle", target_owner: asked.bare.id, entry_id: "none" }),
    { code: "plugin.grant_denied" }, "handle");
  assert.equal(asked.nothing(asked.bare.short, "off-handle"), true, "handle: turned off by the person, nothing is written");
  for (const which of ["put", "remove"] as const) {
    asked.bare.reset();
    const name = `off-${which}`;
    await assert.rejects(asked.client.invoke(caller([asked.bare.write]).context, asked.bare.act, { name, step: "plain", which }), { code: "plugin.grant_denied" }, which);
    assert.equal(asked.nothing(asked.bare.short, name), true, `${which}: turned off by the person, nothing is written`);
  }
  // The owner's writer: an owner that declares its kinds has it, and once the person revokes attention:write for it, writing through it
  // is refused with nothing written: its action names attention:write, so the call is refused at that action before the writer is reached.
  assert.equal(typeof asked.main.services().attention?.join, "function", "an owner declaring its entry kinds has the owner's writer");
  await asked.turnOff(asked.main.id, A_WRITE);
  for (const which of ["create", "setStatus", "deleteSubject"] as const) {
    asked.main.reset();
    const name = `owner-off-${which}`;
    await assert.rejects(asked.client.invoke(caller(permissionsOf(asked.main)).context, asked.main.act, { name, step: "plain", which }), { code: "actions.plugin_permission" }, which);
    assert.equal(asked.nothing(asked.main.short, name), true, `${which}: the owner's writer turned off by the person writes nothing`);
  }
  const { client, reader, loose, nothing } = await platform(t);
  assert.equal(typeof reader.services().attention!.list, "function");
  // A plugin that declares no subjects owns no entries: it has no owner's writer at all, and the person's handling needs `attention:write`.
  assert.equal(reader.services().attention!.join, undefined, "a reader that declares no subjects has no owner's writer");
  reader.reset();
  await assert.rejects(client.invoke(caller([reader.write, A_READ, L_READ]).context, reader.act, { name: "reader-handle", step: "handle", target_owner: reader.id, entry_id: "none" }),
    { code: "plugin.grant_denied" });
  assert.equal(nothing(reader.short, "reader-handle"), true, "a plugin holding only the read permission handles nothing");
  for (const which of WRITES) {
    const name = `reader-${which}`;
    if (which === "put" || which === "remove") {
      reader.reset();
      await assert.rejects(client.invoke(caller([reader.write, A_READ, L_READ]).context, reader.act, { name, step: "plain", which }), { code: "plugin.grant_denied" }, which);
      assert.equal(nothing(reader.short, name), true, `${which}: a plugin holding only the read permission writes nothing`);
    }
    loose.reset();
    const quiet = `loose-${which}`;
    await assert.rejects(client.invoke(caller(permissionsOf(loose)).context, loose.act, { name: quiet, step: "plain", which }), { code: "actions.forbidden" }, which);
    assert.equal(nothing(loose.short, quiet), true, `${which}: an action that does not declare the permission writes nothing`);
  }
  assert.equal(Array.isArray(reader.services().attention!.list().items), true, "outside every action a reader reads");
});

// RAC-277
test("S-68 an entry is added or deleted only for a kind of subject the Manifest declares, and the project is the call's", async t => {
  const { client, main, entry, events, nothing } = await platform(t);
  for (const which of ["create", "deleteSubject"] as const) {
    main.reset();
    const name = `undeclared-${which}`;
    await assert.rejects(client.invoke(caller(permissionsOf(main)).context, main.act, { name, step: "plain", which, subject: "feed_item" }), { code: "actions.forbidden" }, which);
    assert.equal(nothing(main.short, name), true, `${which}: another kind of subject is not this plugin's`);
  }
  main.reset();
  await assert.rejects(client.invoke(caller(permissionsOf(main)).context, main.act, { name: "undeclared-reason", step: "undeclared-reason" }),
    { code: "actions.forbidden", message: /没有为这种对象声明这个原因/ });
  assert.equal(nothing(main.short, "undeclared-reason"), true, "C8: a reason the owner did not declare for the type is refused, and the plugin's own row goes with it");
  main.reset();
  assert.equal(await client.invoke(caller(permissionsOf(main)).context, main.act, { name: "declared", step: "both" }), true);
  assert.equal(entry("declared")?.project_id, DEMO_PROJECT_ID);
  main.reset();
  await assert.rejects(client.invoke(caller(permissionsOf(main)).context, main.act, { name: "stray", step: "stray" }), { code: "actions.forbidden" });
  assert.equal(nothing(main.short, "stray"), true, "a project the plugin names is refused: the call's project is the only one, and nothing stays in this project or another");
  assert.deepEqual(events("declared").map(item => [item.type, item.actor_id, item.project_id]), [["attention_entry.created", OWNER, DEMO_PROJECT_ID]], "the entry's event is written for the caller");
  assert.equal(main.services().attention!.findActiveForSubject({ owner_plugin_uuid: main.id, subject_type: "goal_decision", subject_id: "declared" })?.status, "open");
  assert.equal(main.services().attention!.list().items.some(item => item.subject_id === "declared"), true);
});

// RAC-277
test("S-68 the edge of the ledger is written for the caller in this project; a reference into another scope is refused and nothing stays", async t => {
  const { client, main, edge, nothing } = await platform(t);
  assert.equal(await client.invoke(caller(permissionsOf(main), { audit_actor_id: "author" }).context, main.act, { name: "audited", step: "both" }), true);
  assert.equal(edge("audited")?.actor_id, "author", "the recorded author of the call");
  const ledger = main.services().contextLedger!;
  assert.equal(ledger.get("edge-audited")?.state, "active");
  assert.equal(ledger.list({ type: "probe.refers" }).some(item => item.key === "edge-audited"), true);
  assert.equal(ledger.history("edge-audited").length, 1);
  await assert.rejects(main.services().project_database!.transaction(async () => {}, tx => ledger.join(tx, w => w.put({ key: "edge-outside", type: "probe.refers",
    source: ref("outside"), target: ref("outside-target"), cause: "测试" }))), { code: "actions.forbidden" }, "outside every action nothing is writable");
  main.reset();
  await assert.rejects(client.invoke(caller(permissionsOf(main)).context, main.act, { name: "foreign", step: "foreign" }), { code: "context_ledger.scope_mismatch" });
  assert.equal(nothing(main.short, "foreign"), true, "a reference into another project's scope leaves nothing behind");
});

// RAC-278
test("S-68 an Inbox entry and the plugin's own rows land together or not at all: a failure after the entry rolls it back", async t => {
  const { client, main, entry, noted } = await platform(t);
  assert.equal(await client.invoke(caller(permissionsOf(main)).context, main.act, { name: "once", step: "both" }), true);
  main.reset();
  // The second call finds the entry already there (created: false) and the edge unchanged, so it succeeds without a second row.
  assert.equal(await client.invoke(caller(permissionsOf(main)).context, main.act, { name: "once", step: "both" }), true);
  assert.equal(noted(main.short, "once"), true);
  assert.equal(main.services().attention!.findForSubject({ owner_plugin_uuid: main.id, subject_type: "goal_decision", subject_id: "once" }).length, 1, "the same subject and reason is one entry");
  main.reset();
  await assert.rejects(client.invoke(caller(permissionsOf(main)).context, main.act, { name: "bad", step: "plain", which: "setStatus" }), { code: "attention.entry_not_found" });
  assert.equal(entry("bad"), undefined);
  assert.equal(noted(main.short, "bad"), false, "the plugin's row went with the failed service call");
});

// RAC-279
test("S-68 a Manifest declares attention subjects only with attention:write, in the owner's own declared shape, once each", () => {
  const base = { plugin_uuid: "ae07026a-d77c-496a-ac74-2233ebf052fe", version: "1.0.0", name: "subjects", kind: "app",
    publisher: { publisher_id: "molis", signature: "probe-subjects" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    upgrade_compatibility: { compatible_from_versions: ["1.0.0"], migratable_from_versions: [] } };
  const permission = (name: string) => ({ permission: name, reason: "测试" });
  const parse = (permissions: string[], attention: unknown) => parsePluginManifest({ ...base, permissions: permissions.map(permission), attention });
  const own = declaredSubject("goal_decision");
  assert.deepEqual(parse([A_WRITE], { subjects: [own] }).attention?.subjects[0], own);
  assert.throws(() => parse([], { subjects: [own] }), /attention:write/);
  // Batch 44 C8: the platform keeps no list of types; a bare name, a type with no reason, or a reason that asks something else is refused.
  assert.throws(() => parse([A_WRITE], { subjects: ["goal_decision"] }), /type、object_kind/);
  assert.throws(() => parse([A_WRITE], { subjects: [{ ...own, reasons: [] }] }), /至少要声明一个 reason/);
  assert.throws(() => parse([A_WRITE], { subjects: [{ ...own, reasons: [{ id: "goal_decision", attention: "urgent" }] }] }), /attention 只能是/);
  assert.throws(() => parse([A_WRITE], { subjects: [{ ...own, reasons: [{ id: "goal_decision" }, { id: "goal_decision" }] }] }), /reason 重复/);
  assert.throws(() => parse([A_WRITE], { subjects: [own, own] }), /重复/);
  assert.throws(() => parse([A_WRITE], { subjects: [own, { ...own, type: "another" }] }), /同一个 object_kind/);
  assert.throws(() => parse([A_WRITE], { subjects: [] }), /至少/);
  assert.throws(() => parse([A_WRITE], { subjects: [own], other: 1 }), /不认/);
});

// RAC-280
test("S-68 the key of an edge is the plugin's own: stored under its id and read back bare, so two plugins' edges of one key are two edges and neither reaches the other's", async t => {
  const { client, main, peer, keys } = await platform(t);
  const run = (who: typeof main, which: "put" | "remove") => { who.reset(); return client.invoke(caller(permissionsOf(who)).context, who.act, { name: "shared", step: "plain", which }); };
  assert.equal(await run(main, "put"), true);
  assert.equal(await run(peer, "put"), true);
  assert.deepEqual(keys(), [`${main.id}:edge-shared`, `${peer.id}:edge-shared`].toSorted(), "each edge is stored under its plugin's id");
  const mine = main.services().contextLedger!, theirs = peer.services().contextLedger!;
  assert.deepEqual(mine.list().map(item => item.key), ["edge-shared"], "a list shows this plugin's edges only, with the key the plugin wrote");
  assert.deepEqual(theirs.list().map(item => item.key), ["edge-shared"]);
  assert.equal(mine.get("edge-shared")?.key, "edge-shared");
  assert.equal(mine.history("edge-shared").length, 1);
  assert.equal(mine.get(`${peer.id}:edge-shared`), null, "naming another plugin's stored key reaches nothing: it is read as a bare key of this plugin");
  assert.deepEqual(mine.list({ keys: ["edge-shared", `${peer.id}:edge-shared`] }).map(edge => edge.key), ["edge-shared"], "D0195 S-68: exact-key batches namespace every key and never read a peer's key");
  assert.deepEqual(mine.list({ keys: [] }), []);
  assert.throws(() => mine.list({ keys: Array.from({ length: 201 }, () => "edge-shared") }), { code: "context_ledger.invalid_reference" });
  assert.deepEqual(mine.history(`${peer.id}:edge-shared`), []);
  assert.equal(await run(main, "remove"), true);
  assert.equal(mine.get("edge-shared"), null, "a removed edge is no longer read");
  assert.equal(mine.history("edge-shared").at(-1)?.state, "removed");
  assert.equal(theirs.get("edge-shared")?.state, "active", "removing the plugin's own edge leaves the other plugin's edge of the same key as it was");
  assert.equal(theirs.history("edge-shared").length, 1);
});

// RAC-281
test("S-68 two installs whose ids are dot-prefixes of each other are strangers to the ledger: neither lists, reads or removes the other's edges", async t => {
  const { client, main, child, keys } = await platform(t);
  const put = (who: typeof main, name: string) => { who.reset(); return client.invoke(caller(permissionsOf(who)).context, who.act, { name, step: "plain", which: "put" }); };
  assert.equal(await put(main, "parent"), true);
  assert.equal(await put(child, "kid"), true);
  assert.deepEqual(keys(), [`${child.id}:edge-kid`, `${main.id}:edge-parent`].toSorted());
  const parentLedger = main.services().contextLedger!, kidLedger = child.services().contextLedger!;
  assert.deepEqual(parentLedger.list().map(item => item.key), ["edge-parent"], "the parent's namespace does not contain the child's names");
  assert.deepEqual(kidLedger.list().map(item => item.key), ["edge-kid"]);
  assert.equal(parentLedger.get("child:edge-kid"), null);
  assert.equal(parentLedger.get("edge-kid"), null);
  assert.equal(kidLedger.get("edge-parent"), null);
});
