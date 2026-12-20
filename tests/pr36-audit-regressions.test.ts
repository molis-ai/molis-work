import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { ARTIFACT_DOCUMENT_INPUT_TYPE, ARTIFACT_DOCUMENT_OUTPUT_TYPE, ActionError, type ActionExecutionContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { initializeReplica, namespacedReplicaDatabase, queueReplicaChange, replicaMarkSql, replicaSchemaSql } from "@molis-ai/molis-work-sync-journal";
import { borrowedReplicaDatabase } from "@molis-ai/molis-work-module-sync-replication";
import {
  createProjectGuidance,
  createProjectsSchema,
  installPartitionEnablementJournal,
  installProjectReplicationJournal,
  partitionEnablementKey,
  partitionEnablementOwner,
  projectGuidanceReplica,
  projectReplicationOwner,
  ProjectsModule,
  writeProjectRoot,
} from "@molis-ai/molis-work-module-projects";
import { createContextHistoryReplication, createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { ARTIFACT_PRODUCER, ARTIFACTS_PLUGIN_ID, importArtifactDocument } from "@molis-ai/molis-work-module-artifacts";
import { ACCEPTANCE_JOURNAL, ACCEPTANCE_SCHEMA_SQL, acceptanceReplica, acceptanceSyncKey } from "@molis-ai/molis-work-module-acceptance";
import { createShelfSyncContent, shortcutOutputName } from "@molis-ai/molis-work-module-shelf";
import type { ShelfSnapshot } from "@molis-ai/molis-work-module-shelf/contract";
import {
  createShelfActionHandlers,
  shelfActions,
  shelfRuntimeActionHandlers,
  shelfRuntimeActions,
} from "@molis-ai/molis-work-module-shelf/surface";
import { ContinuityService, createImDomain, createServerRequestHandler, Identity, openServerDatabase, ServerEvents } from "@molis-ai/molis-work-module-local-collab";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

const AT = "2026-12-19T12:00:00.000Z";
const PAGES = builtinPluginUuid("pages");
const GOALS = builtinPluginUuid("goals");

test("PR-36 M-P1-02: ARTIFACT_PRODUCER uses ARTIFACTS_PLUGIN_ID instead of retired official-artifacts-binding", () => {
  assert.equal(ARTIFACT_PRODUCER.plugin_id, ARTIFACTS_PLUGIN_ID);
  assert.equal(ARTIFACT_PRODUCER.binding_signature, ARTIFACTS_PLUGIN_ID);
  assert.notEqual(ARTIFACT_PRODUCER.binding_signature, "official-artifacts-binding");
});

test("PR-36 M-P1-03: projectGuidance, portableProject, partitionEnablement and contextHistory tolerate and preserve extra fields", t => {
  const dir = mkdtempSync(join(tmpdir(), "pr36-guidance-"));
  const guidanceStore = new LocalProjectDatabase(join(dir, "molis-work.db"));
  const targetStore = new LocalProjectDatabase(join(dir, "target.db"));
  t.after(() => { guidanceStore.close(); targetStore.close(); rmSync(dir, { recursive: true, force: true }); });
  writeProjectRoot(guidanceStore.db, "p1", AT);
  writeProjectRoot(targetStore.db, "p1", AT);
  const guidance = createProjectGuidance({
    db: guidanceStore.db,
    journal: new LocalSqliteJournal(guidanceStore.db),
    now: () => new Date(AT),
    requestHash: value => createHash("sha256").update(canonicalJsonText(value)!).digest("hex"),
  });
  const sender = projectGuidanceReplica(guidanceStore.db, "p1", "space-1", () => {});
  const receiver = projectGuidanceReplica(targetStore.db, "p1", "space-1", () => {});
  guidance.add("p1", "person", { kind: "constraint", content: "Preserve originals", source_refs: [], reason: "rule", confirmation_summary: "ok", idempotency_key: "k1" });
  const first = sender.next()!;
  const incoming = structuredClone(first.value) as Record<string, unknown> & {
    future_envelope?: { flag?: boolean };
    entries: Record<string, unknown>[];
    revisions: Record<string, unknown>[];
  };
  incoming.future_envelope = { flag: true };
  incoming.entries[0]!.future_entry = "v2";
  incoming.revisions[0]!.future_rev = 42;
  receiver.receive({ ...first, revision: 1, value: incoming });
  queueReplicaChange(namespacedReplicaDatabase(targetStore.db, "project_guidance"), first.key);
  const roundTripped = receiver.next()!.value as typeof incoming;
  assert.equal(roundTripped.future_envelope?.flag, true);
  assert.equal(roundTripped.entries[0]?.future_entry, "v2");
  assert.equal(roundTripped.revisions[0]?.future_rev, 42);

  const catDb = openTestSqlite(":memory:");
  t.after(() => catDb.close());
  catDb.pragma("foreign_keys = ON");
  createProjectsSchema(catDb);
  catDb.exec(replicaSchemaSql("project_catalog"));
  const catLedger = namespacedReplicaDatabase(borrowedReplicaDatabase({ exec: sql => catDb.exec(sql), prepare: sql => catDb.prepare(sql) }), "project_catalog");
  initializeReplica(catLedger);
  installProjectReplicationJournal(catDb, (k, cond) => replicaMarkSql(k, cond, "project_catalog"));
  const catProjects = new ProjectsModule({
    db: catDb, spaceId: "space-1", projects_directory: "/tmp/p", outputs_directory: "/tmp/o", now: () => AT,
    plugins: { has: id => [GOALS, PAGES].includes(id), initial: () => [GOALS], companions: () => [] },
  });
  const created = catProjects.lifecycle.prepareRecord({ project_id: "proj-x", display_name: "Init", data_class: "user" });
  catProjects.lifecycle.register(created, "project.sync_prepared", "alice");
  const catOwner = projectReplicationOwner(catDb, { spaceId: "space-1", authorize: () => {}, excludedProjectIds: [], extrasDb: catLedger });
  catOwner.apply("proj-x", {
    format: 1, spaceId: "space-1", future_top: "hello",
    project: { id: "proj-x", title: "Renamed", created_at: AT, updated_at: AT, future_proj: 7 },
  });
  const catRead = catOwner.read("proj-x") as unknown as { project: { title: string; future_proj: number }; future_top: string };
  assert.equal(catRead.project.title, "Renamed");
  assert.equal(catRead.future_top, "hello");
  assert.equal(catRead.project.future_proj, 7);

  catDb.exec(replicaSchemaSql("partition_enablement"));
  const enLedger = namespacedReplicaDatabase(borrowedReplicaDatabase({ exec: sql => catDb.exec(sql), prepare: sql => catDb.prepare(sql) }), "partition_enablement");
  initializeReplica(enLedger);
  installPartitionEnablementJournal(catDb, k => replicaMarkSql(k, "1=1", "partition_enablement"));
  const enOwner = partitionEnablementOwner(catDb, { spaceId: "space-1", authorize: () => {}, actorId: "alice", extrasDb: enLedger });
  const enKey = partitionEnablementKey("proj-x", PAGES);
  enOwner.apply(enKey, {
    format: 1, spaceId: "space-1", future_en_top: 1,
    entry: { partition_id: "proj-x", plugin_uuid: PAGES, enabled: true, changed_at: AT, future_en_field: "yes" },
  });
  const enRead = enOwner.read(enKey) as unknown as { future_en_top: number; entry: { enabled: boolean; future_en_field: string } };
  assert.equal(enRead.future_en_top, 1);
  assert.equal(enRead.entry.enabled, true);
  assert.equal(enRead.entry.future_en_field, "yes");

  const ledgerDb = openTestSqlite(":memory:");
  t.after(() => ledgerDb.close());
  createContextLedgerSchema(ledgerDb);
  const scope = { kind: "personal", id: "ctx" } as const;
  const ledger = createContextLedger(ledgerDb, { authorize: () => true });
  const src = { module: "private-work-context" as const, id: "s1", version: null, scope };
  const dst = { module: "plugins" as const, plugin_id: GOALS, object_type: "goal", id: "g1", project_id: "p1", version: null, scope };
  ledger.commands.put({ actor_id: "person", scope }, { key: "k1", type: "work.goal", source: src, target: dst, cause: "test", recorded_at: AT });
  const repl = createContextHistoryReplication(ledgerDb, { scope, sourceModule: "private-work-context", relations: { "work.goal": { targetModule: "plugins", targetType: "goal" } }, authorize: () => {} });
  const edge = { ...repl.read(src)[0]!, extra_future: "ok" };
  assert.equal(repl.validate(src, [edge]).length, 1);
});

test("PR-36 M-P1-04: ContinuityService does not arm a 20s wall-clock abort timer", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pr36-cont-"));
  const db = openServerDatabase(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const identity = new Identity(db.db);
  const events = new ServerEvents(db.db);
  const owner = identity.createMember("Owner");
  const code = identity.code("bootstrap", owner.id);
  const connected = identity.connect(
    { code: code.code, display_name: "Owner", device_label: "Device" },
    { headers: {} } as IncomingMessage,
    { setHeader() {} } as unknown as ServerResponse,
    false,
  );
  let sawTimeout = false;
  const origSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", ((fn: (...args: unknown[]) => void, delay?: number, ...rest: unknown[]) => {
    if (delay === 20000) sawTimeout = true;
    return origSetTimeout(fn, delay, ...rest);
  }) as typeof setTimeout);
  const service = new ContinuityService(db.db, identity, events, ({ memberId, validate, signal }) => ({
    caller: { actor_id: memberId, project_id: "p1", audience: "mcp", principal: { kind: "mcp_client", client_id: memberId }, permissions: ["artifacts:read"], validate_authority: validate, signal },
    client: {
      discover: async () => [],
      discoverOne: async () => undefined,
      invoke: async () => ({ selected: null }),
    },
  }));
  service.registerProject({ id: "p1", title: "Demo", item_ids: [], artifacts: [] }, owner.id);
  await service.read(connected, "p1");
  assert.equal(sawTimeout, false);
});

test("PR-36 M-P1-07/08/10: Shelf snapshot & clipboard search enforce C-03, runtime-actions forward control & ports.snapshot, and clip/shortcutOutputName match contract", async () => {
  const emptySnapshot: ShelfSnapshot = {
    materials: [],
    results: [],
    clipboard: [{ clip_id: "c1", kind: "text", body: "secret clipboard", created_at: AT, fingerprint: "f1" }],
    recipes: [],
    current_clip_id: "c1",
    image_text: false,
    running_jobs: [],
    settings: {
      hotkeys: { toggle: { key_code: 2, carbon_modifiers: 6144 }, capture: { key_code: 13, carbon_modifiers: 6144 }, files: { key_code: 0, carbon_modifiers: 6144 } },
      panel_keys: { hide: { code: "Escape", meta: false, ctrl: false, alt: false, shift: false }, paste: { code: "KeyV", meta: true, ctrl: false, alt: false, shift: false }, copy: { code: "KeyC", meta: true, ctrl: false, alt: false, shift: false }, delete: { code: "Backspace", meta: false, ctrl: false, alt: false, shift: false } },
      shortcuts: [],
      action_order: [],
      drop_wheel_enabled: true,
      hidden_actions: [],
      model_selection: null,
    },
    action_bar_revision: "r1",
    root: "/private/local/shelf",
  };
  let admitFolderControl: unknown;
  const handlers = createShelfActionHandlers({
    snapshot: () => emptySnapshot,
    settings: () => emptySnapshot.settings,
    admit: () => { throw new Error("unused"); },
    admitText: async () => { throw new Error("unused"); },
    captureUrl: async () => { throw new Error("unused"); },
    claimOriginal: async () => {},
    admitFolder: (_input, control) => {
      admitFolderControl = control;
      throw new ActionError("shelf.cancelled", "aborted", { kind: "invalid", text_key: "common.error.invalid" });
    },
    readChild: () => { throw new Error("unused"); },
    seedSample: () => { throw new Error("unused"); },
    hide: () => {},
    deleteCopy: () => {},
    runJob: async () => { throw new Error("unused"); },
    cancelJob: () => { throw new Error("unused"); },
    useAsMaterial: () => { throw new Error("unused"); },
    addClipboard: () => null,
    clipboardToMaterial: async () => { throw new Error("unused"); },
    deleteClipboard: () => {},
    writeCopy: () => { throw new Error("unused"); },
    readFile: () => { throw new Error("unused"); },
  });
  const enclosedCaller: ActionExecutionContext = {
    actor_id: "person", project_id: null, audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["shelf:read", "shelf:write"],
    calling_plugin_uuid: GOALS,
    signal: new AbortController().signal,
    beforeEffect: async () => {},
    assert_authority_current: () => {},
  };
  const snapHandler = handlers.find(h => h.capability_id === shelfActions.snapshot.capability_id)!;
  const clipSearchHandler = handlers.find(h => h.capability_id === shelfActions.clipboardSearchEntries.capability_id)!;
  await assert.rejects(async () => snapHandler.handle(enclosedCaller, {}), { code: "shelf.forbidden", details: { floor: "C-03" } });
  await assert.rejects(async () => clipSearchHandler.handle(enclosedCaller, {}), { code: "shelf.forbidden", details: { floor: "C-03" } });

  const humanCaller: ActionExecutionContext = {
    actor_id: "person", project_id: "p1", audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["shelf:read", "shelf:write"],
    direct_person_entry: true,
    signal: new AbortController().signal,
    beforeEffect: async () => {},
    assert_authority_current: () => {},
  };
  const admitFolderHandler = handlers.find(h => h.capability_id === shelfActions.admitFolder.capability_id)!;
  await assert.rejects(
    async () => admitFolderHandler.handle(humanCaller, { name: "dir", entries: [{ relative: "a.txt", bytes_base64: Buffer.from("x").toString("base64") }] }),
    { code: "shelf.cancelled" },
  );
  assert.ok(admitFolderControl && typeof admitFolderControl === "object" && "assertCurrent" in admitFolderControl);

  const version_uuid = randomUUID();
  let capturedControl: unknown;
  const controller = new AbortController();
  const context = {
    actor_id: "person",
    install_id: "shelf-install",
    provider_id: "system.shelf",
    requireGrant: () => {},
    services: {
      artifacts: {
        read: async () => ({
          version_uuid, artifact_id: "a1", version: 1, project_id: "p1", artifact_type_id: "doc", schema_version: 1,
          producer_plugin_id: PAGES, producer_binding_signature: PAGES, owner_actor_id: "person",
          content_kind: "reference", content_ref: "r", payload: null, content_digest: `sha256:${"a".repeat(64)}`,
          size_bytes: 1, metadata: {}, scope: "personal", availability: "available", unavailable_reason: null,
          lifecycle_state: "active", supersedes_version: null, created_by: "person", created_at: AT,
          archived_at: null, archived_by: null, origin: { kind: "pinned", subject: { kind: "page", id: "x" }, revision: "1" },
          title: "Doc", media_type: "text/markdown", trace: [],
        }),
        listConsumable: () => [],
      },
      actions: {
        availability: () => ({ available: true, reason: null }),
        discoverOne: async () => ({ provider: { plugin_install_id: "shelf-install", provider_id: "system.shelf" }, availability: { available: true, reason: null } }),
        dependencies: {
          discover: async () => [{
            capability_id: "pages.doc",
            provider: { plugin_id: PAGES, provider_id: PAGES },
            availability: { available: true, reason: null },
            action: { input_type: ARTIFACT_DOCUMENT_INPUT_TYPE, output_type: ARTIFACT_DOCUMENT_OUTPUT_TYPE, operation: "query" },
          }],
          discoverOne: async () => undefined,
          check: async () => {},
          invoke: async (_ref: ActionReference, _input: unknown, control?: unknown) => {
            capturedControl = control;
            return { reference: { version_uuid }, title: "Doc", saved_at: AT, markdown: "Body" };
          },
        },
      },
    },
  } as unknown as PluginStartContext;
  const enriched: ShelfSnapshot = { ...emptySnapshot, root: "/enriched" };
  const rtHandlers = shelfRuntimeActionHandlers(context, () => ({
    admit: async () => ({
      item_id: "i1", group: "material", kind: "markdown", name: "Doc.md", mime: "text/markdown",
      size_bytes: 4, origin_hash: "a".repeat(64), relative_path: "files/i1", hidden: false,
      created_at: AT, source_item_id: null, source_item_ids: [], job_id: null, preview_text: "Body",
      status: "done", failure_reason: null, children: [],
    }),
    snapshot: async () => enriched,
  }));
  const previewHandler = rtHandlers.find(h => h.capability_id === shelfRuntimeActions.preview.capability_id)!;
  const receiveHandler = rtHandlers.find(h => h.capability_id === shelfRuntimeActions.receive.capability_id)!;
  const preview = await previewHandler.handle({ ...humanCaller, signal: controller.signal }, { reference: { version_uuid } }) as { fingerprint: string };
  assert.ok(capturedControl && (capturedControl as { signal?: AbortSignal }).signal === controller.signal);
  assert.equal(typeof (capturedControl as { beforeEffect?: unknown }).beforeEffect, "function");
  assert.equal(typeof (capturedControl as { assert_authority_current?: unknown }).assert_authority_current, "function");
  const received = await receiveHandler.handle({ ...humanCaller, signal: controller.signal }, { reference: { version_uuid }, expected_fingerprint: preview.fingerprint }) as { snapshot: ShelfSnapshot };
  assert.equal(received.snapshot.root, "/enriched");

  assert.deepEqual(
    ((shelfActions.clip.action.output_schema as { properties: { clip: { anyOf: [{ required: string[] }] } } }).properties.clip.anyOf[0].required),
    ["clip_id", "kind", "body"],
  );
  assert.equal(shortcutOutputName("README", "摘要\\整理"), "README-摘要整理.md");
});

test("PR-36 P2-30: guidance decide() rolls back cleanly, artifact base64 reports invalid kind, acceptance checks trusted_decision, shelf sync caps folder files at 32 MiB, and local-collab returns structured 405", async (t: TestContext) => {
  // 1. project-guidance decide() transaction atomicity.
  const dir = mkdtempSync(join(tmpdir(), "pr36-guidance-tx-"));
  const store = new LocalProjectDatabase(join(dir, "molis-work.db"));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  writeProjectRoot(store.db, "p1", AT);
  const guidance = createProjectGuidance({
    db: store.db, journal: new LocalSqliteJournal(store.db), now: () => new Date(AT),
    requestHash: value => createHash("sha256").update(canonicalJsonText(value)!).digest("hex"),
  });
  const first = guidance.add("p1", "person", { kind: "constraint", content: "Unique", source_refs: [], reason: "r", confirmation_summary: "ok", idempotency_key: "add1" });
  const second = guidance.add("p1", "person", { kind: "constraint", content: "Other", source_refs: [], reason: "r", confirmation_summary: "ok", idempotency_key: "add2" });
  const { proposal } = guidance.propose("p1", "assistant", { action: "edit", guidance_id: second.entry.guidance_id, kind: "constraint", content: "Unique", source_refs: [], reason: "dup", idempotency_key: "prop1" });
  assert.throws(() => guidance.decide("p1", "person", { proposal_id: proposal.proposal_id, decision: "accept" }), { code: "projects.guidance.duplicate" });
  assert.equal(guidance.read("p1").proposals.some(row => row.proposal_id === proposal.proposal_id), true, "failed accept leaves proposal intact");
  assert.ok(first.entry.guidance_id);
  const { proposal: rolledBack } = guidance.propose("p1", "assistant", { action: "add", kind: "constraint", content: "Must rollback", source_refs: [], reason: "tx", idempotency_key: "prop2" });
  store.db.exec("CREATE TRIGGER fail_proposal_drop BEFORE DELETE ON guidance_proposals BEGIN SELECT RAISE(ABORT, 'drop_failed'); END");
  assert.throws(() => guidance.decide("p1", "person", { proposal_id: rolledBack.proposal_id, decision: "accept" }), /drop_failed/);
  store.db.exec("DROP TRIGGER fail_proposal_drop");
  assert.equal(guidance.read("p1").entries.some(row => row.content === "Must rollback"), false, "entry write rolls back if deleting proposal fails");
  assert.equal(guidance.read("p1").proposals.some(row => row.proposal_id === rolledBack.proposal_id), true);

  // 2. importArtifactDocument classifies malformed base64 as kind:"invalid", not "too_large".
  await assert.rejects(
    () => importArtifactDocument({
      source: "file", filename: "a.txt", source_id: "s1", content: "text",
      original_file: { filename: "a.txt", mime: "text/plain", data_base64: "not-valid-base64!!" },
    }, {
      projectId: "p1", actorId: "person", ownerActorId: "person", routePrefix: "",
      artifacts: { query: { latestArtifactVersion: () => null }, commands: { registerVersion: () => { throw new Error("unused"); } } } as never,
      assets: { put: async () => { throw new Error("unused"); }, release: () => {} },
      readHtml: async () => ({ title: "", content: "" }),
      readExternal: async () => { throw new Error("unused"); },
    }),
    { code: "artifacts.document.original_invalid", kind: "invalid" },
  );

  // 3. acceptance replica rejects non-trusted_decision origins.
  const accDb = openTestSqlite(":memory:");
  t.after(() => accDb.close());
  accDb.exec(ACCEPTANCE_SCHEMA_SQL);
  accDb.exec(replicaSchemaSql(ACCEPTANCE_JOURNAL));
  const accLedger = namespacedReplicaDatabase(borrowedReplicaDatabase({ exec: sql => accDb.exec(sql), prepare: sql => accDb.prepare(sql) }), ACCEPTANCE_JOURNAL);
  initializeReplica(accLedger);
  const subject = { provider_id: GOALS, subject: { kind: "goal", id: "g1" } };
  const accReplica = acceptanceReplica(accDb, "p1", "space-1", () => {});
  const accKey = acceptanceSyncKey("p1", subject);
  accReplica.receive({
    key: accKey,
    operationId: "op1",
    base: 0,
    revision: 1,
    value: {
      space_id: "space-1", project_id: "p1", created_at: AT,
      requirements: [], deliveries: [], checks: [],
      decisions: [{
        decision_id: "d1", clock: 1, requirement_id: "r1", requirement_version: 1, stands_round: 1, version: "v1",
        decision: "accepted", note: null, origin: "ai_self_approved", origin_ref: "d1", actor_id: "ai", decided_at: AT,
      }],
    },
  });
  assert.deepEqual(accReplica.conflicts(), [{ key: accKey, reason: "actions.input_invalid", waiting: false }]);
  assert.equal((accDb.prepare("SELECT COUNT(*) AS n FROM acceptance_decisions").get() as { n: number }).n, 0);

  // 4. Shelf sync codec rejects a folder file > 32 MiB (aligned with local 32 MiB limit).
  const tooBig = 33 * 1024 * 1024;
  const codec = createShelfSyncContent({ spaceId: "space-1", authorize: () => {} });
  assert.throws(() => codec.encode(JSON.stringify(["item", "i1"]), {
    format: 1, spaceId: "space-1", jobs: [], items: [{
      record: {
        item_id: "i1", group: "material", kind: "folder", name: "big", mime: "inode/directory", size_bytes: tooBig,
        origin_hash: "a".repeat(64), copy_hash: "a".repeat(64), hidden: false, created_at: AT,
        source_item_id: null, source_item_ids: [], job_id: null, preview_text: null, status: "done",
        children: [{ relative: "f.bin", name: "f.bin", kind: "file", size_bytes: tooBig }],
      },
      files: [{ relative: "f.bin", digest: "a".repeat(64), size: tooBig, data: "" }],
    }],
  }), { code: "shelf.invalid_file" });

  // 5. local-collab HTTP handler returns structured ImError JSON for 405.
  const serverDir = mkdtempSync(join(tmpdir(), "pr36-http-"));
  const serverDb = openServerDatabase(serverDir);
  const identity = new Identity(serverDb.db);
  const events = new ServerEvents(serverDb.db);
  const continuity = new ContinuityService(serverDb.db, identity, events, () => { throw new Error("unused"); });
  const im = createImDomain({ db: serverDb.db, identity, events });
  let origin = "";
  const handler = createServerRequestHandler({ identity, continuity, events, im }, () => origin);
  const server = createServer((req: IncomingMessage, res: ServerResponse) => { void handler(req, res); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); serverDb.close(); rmSync(serverDir, { recursive: true, force: true }); });
  const addr = server.address() as { port: number };
  origin = `http://127.0.0.1:${addr.port}`;
  const res = await fetch(`${origin}/continuity/api/session`, { method: "DELETE", headers: { host: `127.0.0.1:${addr.port}` } });
  assert.equal(res.status, 405);
  const body = await res.json() as { code?: string; text_key?: string };
  assert.equal(body.code, "im.server.method_not_allowed");
  assert.equal(body.text_key, "common.error.invalid");
});
