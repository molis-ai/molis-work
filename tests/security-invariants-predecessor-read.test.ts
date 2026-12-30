import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, permissionSubjectOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginLibraryPath, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { bindDatabaseSpace, ensureStorageSpace, openHomeSqliteFile, OWNER_FILES_DIRECTORY, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import {
  createHostPermissions,
  hasInheritablePredecessorGrants,
  inheritPredecessorGrants,
  PLUGIN_INSTALL_PERMISSIONS,
  PluginInstallService,
  PluginPackageStore,
  pluginPredecessorFor,
  recordInstallConsent,
  type HostEnabledPlugins,
} from "@molis-ai/molis-work-app-local-host/testing";
import { codeBundle, packageAuthor } from "./fixtures/code-package.js";

const noAccess = { name: "ActionError", code: "actions.forbidden", text_key: "workbench.plugin-predecessor.error.no-access" };
const PREDECESSOR_UUID = "11111111-1111-4111-8111-111111111111";
const SUCCESSOR_UUID = "22222222-2222-4222-8222-222222222222";
const OTHER_UUID = "33333333-3333-4333-8333-333333333333";
const PROJECT_A = "project-predecessor-a";
const PROJECT_B = "project-predecessor-b";
const AT = "2026-12-06T00:00:00.000Z";

function baseManifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid: SUCCESSOR_UUID,
    name: "Successor Notes",
    summary: "Reads predecessor data",
    publisher: { publisher_id: "test-author" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [
      { permission: "storage:private", reason: "Store migrated records" },
      { permission: "terminal:run", reason: "Run user terminal" },
    ],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [], views: [] },
    ...overrides,
  };
}

function makeTempHome(t: test.TestContext): string {
  const home = mkdtempSync(join(tmpdir(), "molis-predecessor-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function makePermissions(t: test.TestContext, home: string, activePlugins: ReadonlyMap<string, Set<string>>) {
  const setFor = (scope: string): NonNullable<ReturnType<HostEnabledPlugins["home"]>> => ({
    enabledPluginIds: () => [...(activePlugins.get(scope) ?? [])],
    manifest: () => ({ permissions: [] }),
    grantsOf: (pluginId: string) => activePlugins.get(scope)?.has(pluginId) ? ["storage:private"] : undefined,
  });
  const enabled: HostEnabledPlugins = {
    partition: partitionId => [setFor(partitionId)],
    home: () => setFor("home"),
  };
  const permissions = createHostPermissions(home, enabled);
  t.after(() => permissions.close());
  return permissions;
}

const personCaller = (projectId: string | null = PROJECT_A): ActionExecutionContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID,
  project_id: projectId,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  permissions: PLUGIN_INSTALL_PERMISSIONS,
  user_action: { source: "management", conversation_ref: "test:predecessor", message_ref: randomUUID() },
  beforeEffect: async () => undefined,
} as ActionExecutionContext);

function seedPredecessorPartition(home: string, partitionId: string, pluginUuid: string, note: string, options?: { readonly bindSpace?: boolean; readonly foreignSpace?: boolean }): { dbFile: string; filesDir: string } {
  const root = partitionRoot(home, partitionId);
  const librariesDir = join(root, "libraries");
  mkdirSync(librariesDir, { recursive: true });
  const dbFile = join(root, pluginLibraryPath(pluginUuid));
  const db = openHomeSqliteFile(dbFile);
  try {
    if (options?.foreignSpace) {
      bindDatabaseSpace(db, personalStorageSpace("https://auth.example.com", "molis-work", "foreign-account"));
    } else if (options?.bindSpace !== false) {
      bindDatabaseSpace(db, ensureStorageSpace(home));
    }
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);");
    db.prepare("INSERT OR REPLACE INTO notes (id, body) VALUES (?, ?)").run("n1", note);
  } finally {
    db.close();
  }
  const filesDir = join(root, OWNER_FILES_DIRECTORY, pluginUuid);
  mkdirSync(join(filesDir, "nested"), { recursive: true });
  writeFileSync(join(filesDir, "export.txt"), `file:${note}`, "utf8");
  writeFileSync(join(filesDir, "nested", "child.txt"), `child:${note}`, "utf8");
  return { dbFile, filesDir };
}

test("S-predecessor-read Manifest validation refuses self supersedes, invalid UUID, content kind and reserved plugin: permission", () => {
  assert.throws(() => parsePluginManifest(baseManifest({ supersedes: SUCCESSOR_UUID })), { code: "plugin.manifest_invalid", text_key: "common.error.invalid", message: /supersedes.*different.*UUID/ });
  assert.throws(() => parsePluginManifest(baseManifest({ supersedes: "not-a-uuid" })), { code: "plugin.manifest_invalid", text_key: "common.error.invalid", message: /supersedes.*different.*UUID/ });
  assert.throws(() => parsePluginManifest(baseManifest({
    entrypoints: [],
    permissions: [],
    supersedes: PREDECESSOR_UUID,
  })), declarationRefusal(/supersedes/));
  assert.throws(() => parsePluginManifest(baseManifest({
    permissions: [{ permission: `plugin:read-predecessor:${PREDECESSOR_UUID}`, reason: "self-grant" }],
  })), { code: "plugin.permission_invalid", text_key: "common.error.invalid", message: new RegExp(`plugin:read-predecessor:${PREDECESSOR_UUID}`) });
  const ok = parsePluginManifest(baseManifest({ supersedes: PREDECESSOR_UUID }));
  assert.equal(ok.supersedes, PREDECESSOR_UUID);
});

test("S-predecessor-read refuses predecessor access without explicit install consent (never scope_default) and invalidates held handles immediately on revocation or disablement (C-09, C-10)", async t => {
  const home = makeTempHome(t);
  const seeded = seedPredecessorPartition(home, PROJECT_A, PREDECESSOR_UUID, "secret-a");
  const large = Buffer.alloc(600_000, "secret-a");
  writeFileSync(join(seeded.filesDir, "nested", "large.bin"), large);
  const active = new Map<string, Set<string>>([[PROJECT_A, new Set([SUCCESSOR_UUID])]]);
  const permissions = makePermissions(t, home, active);
  const manifest = baseManifest({ supersedes: PREDECESSOR_UUID });

  // Without explicit install consent, services.predecessor is absent even though the successor is enabled in the same partition (C-10: never scope_default).
  const lifetime1 = new AbortController();
  assert.equal(pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest, assertActive: () => {}, lifetime: lifetime1.signal, permissions: permissions.service,
  }), undefined, "without explicit consent, services.predecessor must not be provided");

  // Grant lasting read-predecessor consent via recordInstallConsent.
  await recordInstallConsent(permissions.service, manifest, PROJECT_A, personCaller(PROJECT_A));

  let isActive = true;
  const lifetime2 = new AbortController();
  const handle = pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest,
    assertActive: () => { if (!isActive) throw new Error("inactive"); },
    lifetime: lifetime2.signal,
    permissions: permissions.service,
  });
  assert.ok(handle, "after install consent, services.predecessor is provided");
  assert.equal(handle.client.plugin_uuid, PREDECESSOR_UUID);

  const reader = handle.client.database();
  assert.ok(reader, "predecessor database opens read-only");
  assert.deepEqual(reader.get("SELECT id, body FROM notes WHERE id = ?", ["n1"]), { id: "n1", body: "secret-a" });
  assert.equal(reader.all("SELECT id, body FROM notes").length, 1);
  assert.equal(Buffer.from(handle.client.files!.read("export.txt")!).toString("utf8"), "file:secret-a");
  assert.deepEqual(handle.client.files!.list(""), [
    { name: "export.txt", kind: "file" },
    { name: "nested", kind: "directory" },
  ]);

  const opened = handle.client.files!.open("nested/large.bin")!;
  assert.equal(opened.info.size, large.length);
  assert.deepEqual(await buffer(opened.stream()), large);
  assert.equal(handle.client.files!.open("missing.txt"), null);
  const reading = opened.stream()[Symbol.asyncIterator]();
  assert.equal((await reading.next()).done, false);

  // Revoking the grant immediately invalidates already-held database and files handles with zero reads (C-09).
  await permissions.service.patchToggle(personCaller(PROJECT_A), {
    scope: { kind: "partition", partitionId: PROJECT_A },
    subjectKey: pluginSubjectKey(SUCCESSOR_UUID),
    capability: capability.readPredecessor(PREDECESSOR_UUID),
    enabled: false,
  });
  assert.throws(() => reader.get("SELECT body FROM notes WHERE id = ?", ["n1"]), noAccess);
  assert.throws(() => reader.all("SELECT body FROM notes"), noAccess);
  assert.throws(() => handle.client.database(), noAccess);
  assert.throws(() => handle.client.files!.read("export.txt"), noAccess);
  await assert.rejects(reading.next(), noAccess, "a file half read stops at its next part");
  await assert.rejects(buffer(opened.stream()), noAccess);
  assert.throws(() => handle.client.files!.open("export.txt"), noAccess);
  assert.throws(() => handle.client.files!.stat("export.txt"), noAccess);
  assert.throws(() => handle.client.files!.list(""), noAccess);
  handle.dispose();

  // Re-granting allows a fresh activation; disabling the plugin immediately refuses held handles too (C-09).
  await permissions.service.patchToggle(personCaller(PROJECT_A), {
    scope: { kind: "partition", partitionId: PROJECT_A },
    subjectKey: pluginSubjectKey(SUCCESSOR_UUID),
    capability: capability.readPredecessor(PREDECESSOR_UUID),
    enabled: true,
  });
  const lifetime3 = new AbortController();
  const handle3 = pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest,
    assertActive: () => { if (!isActive) throw new Error("inactive"); },
    lifetime: lifetime3.signal,
    permissions: permissions.service,
  });
  assert.ok(handle3);
  const reader3 = handle3.client.database()!;
  assert.equal(reader3.get("SELECT body FROM notes WHERE id = ?", ["n1"])?.body, "secret-a");

  active.get(PROJECT_A)!.delete(SUCCESSOR_UUID);
  assert.throws(() => reader3.get("SELECT body FROM notes WHERE id = ?", ["n1"]), noAccess);
  assert.throws(() => handle3.client.files!.read("export.txt"), noAccess);
  isActive = false;
  handle3.dispose();
});

test("S-predecessor-read enforces partition isolation, nonexistent/other-space returns null without creating files, and WAL concurrent read refuses writes and ATTACH (C-10, C-12)", async t => {
  const home = makeTempHome(t);
  const { dbFile: dbFileA } = seedPredecessorPartition(home, PROJECT_A, PREDECESSOR_UUID, "from-project-a");
  const active = new Map<string, Set<string>>([
    [PROJECT_A, new Set([SUCCESSOR_UUID])],
    [PROJECT_B, new Set([SUCCESSOR_UUID])],
  ]);
  const permissions = makePermissions(t, home, active);
  const manifest = baseManifest({ supersedes: PREDECESSOR_UUID });

  // Consent granted in PROJECT_B only: PROJECT_B cannot read PROJECT_A's predecessor data, gets null and creates nothing (C-10).
  await recordInstallConsent(permissions.service, manifest, PROJECT_B, personCaller(PROJECT_B));
  const lifetimeB = new AbortController();
  const handleB = pluginPredecessorFor({
    home, partitionId: PROJECT_B, manifest, assertActive: () => {}, lifetime: lifetimeB.signal, permissions: permissions.service,
  });
  assert.ok(handleB);
  assert.equal(handleB.client.database(), null, "other partition has no predecessor library and must not leak Project A");
  assert.equal(handleB.client.files, null, "other partition has no predecessor files and must not leak Project A");
  assert.equal(existsSync(join(partitionRoot(home, PROJECT_B), pluginLibraryPath(PREDECESSOR_UUID))), false, "reading missing predecessor never creates an empty db file");
  handleB.dispose();

  // Declaring a nonexistent predecessor UUID returns null and creates nothing.
  const ghostManifest = baseManifest({ supersedes: OTHER_UUID });
  await recordInstallConsent(permissions.service, ghostManifest, PROJECT_A, personCaller(PROJECT_A));
  const lifetimeGhost = new AbortController();
  const handleGhost = pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest: ghostManifest, assertActive: () => {}, lifetime: lifetimeGhost.signal, permissions: permissions.service,
  });
  assert.ok(handleGhost);
  assert.equal(handleGhost.client.database(), null);
  assert.equal(handleGhost.client.files, null);
  assert.equal(existsSync(join(partitionRoot(home, PROJECT_A), pluginLibraryPath(OTHER_UUID))), false);
  handleGhost.dispose();

  // Concurrent WAL write by predecessor while successor reads read-only (C-12), and write / ATTACH statements are refused.
  await recordInstallConsent(permissions.service, manifest, PROJECT_A, personCaller(PROJECT_A));
  const lifetimeA = new AbortController();
  const handleA = pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest, assertActive: () => {}, lifetime: lifetimeA.signal, permissions: permissions.service,
  })!;
  const readerA = handleA.client.database()!;
  const writer = openHomeSqliteFile(dbFileA);
  try {
    writer.prepare("INSERT INTO notes (id, body) VALUES (?, ?)").run("n2", "live-wal-write");
    assert.equal(readerA.get("SELECT body FROM notes WHERE id = ?", ["n2"])?.body, "live-wal-write", "WAL concurrent read sees predecessor commit without blocking writer");
    const readOnly = { code: "actions.forbidden", text_key: "common.error.forbidden", details: { reason: "read_statement_required" } };
    assert.throws(() => readerA.all("INSERT INTO notes (id, body) VALUES ('n3', 'nope')"), readOnly);
    assert.throws(() => readerA.all("DELETE FROM notes"), readOnly);
    assert.throws(() => readerA.all("PRAGMA writable_schema = ON"), readOnly);
    assert.throws(() => readerA.all(`ATTACH DATABASE '${dbFileA}' AS stolen`), readOnly);
  } finally {
    writer.close();
    handleA.dispose();
  }
});

test("S-predecessor-read refuses symlink escapes on predecessor database and files (C-03)", async t => {
  const home = makeTempHome(t);
  const outside = mkdtempSync(join(tmpdir(), "molis-predecessor-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const outsideSecret = join(outside, "secret.txt");
  writeFileSync(outsideSecret, "outside-secret", "utf8");
  const outsideDb = join(outside, "outside.db");
  const db = openHomeSqliteFile(outsideDb);
  try {
    db.exec("CREATE TABLE leak (v TEXT); INSERT INTO leak VALUES ('escaped');");
  } finally {
    db.close();
  }

  const root = partitionRoot(home, PROJECT_A);
  mkdirSync(join(root, "libraries"), { recursive: true });
  symlinkSync(outsideDb, join(root, pluginLibraryPath(PREDECESSOR_UUID)));
  const filesDir = join(root, OWNER_FILES_DIRECTORY, PREDECESSOR_UUID);
  mkdirSync(filesDir, { recursive: true });
  symlinkSync(outsideSecret, join(filesDir, "escape.txt"));
  writeFileSync(join(filesDir, "swapped.txt"), "own content", "utf8");

  const active = new Map<string, Set<string>>([[PROJECT_A, new Set([SUCCESSOR_UUID])]]);
  const permissions = makePermissions(t, home, active);
  const manifest = baseManifest({ supersedes: PREDECESSOR_UUID });
  await recordInstallConsent(permissions.service, manifest, PROJECT_A, personCaller(PROJECT_A));

  const lifetime = new AbortController();
  const handle = pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest, assertActive: () => {}, lifetime: lifetime.signal, permissions: permissions.service,
  })!;
  try {
    assert.throws(() => handle.client.database(), (error: unknown) => (error as { code?: string })?.code === "host.owner_file_unsafe");
    assert.throws(() => handle.client.files!.read("escape.txt"), (error: unknown) => (error as { code?: string })?.code === "host.owner_file_unsafe");
    assert.throws(() => handle.client.files!.open("escape.txt"), { code: "host.owner_file_unsafe" });
    assert.throws(() => handle.client.files!.open("../escape.txt"), { code: "host.owner_file_invalid" });
    const opened = handle.client.files!.open("swapped.txt")!;
    rmSync(join(filesDir, "swapped.txt"));
    symlinkSync(outsideSecret, join(filesDir, "swapped.txt"));
    await assert.rejects(buffer(opened.stream()), { code: "host.owner_file_unsafe" }, "a link put in place of an opened file is not followed");
    assert.throws(() => handle.client.files!.read("../escape.txt"), (error: unknown) => (error as { code?: string })?.code === "host.owner_file_invalid");
    assert.throws(() => handle.client.files!.list(""), (error: unknown) => (error as { code?: string })?.code === "host.owner_file_unsafe");
  } finally {
    handle.dispose();
  }
});

test("S-predecessor-read install preview shows predecessor info and opt-in grant inheritance strictly intersects declared capabilities while preserving denies (C-11, C-09)", async t => {
  const home = makeTempHome(t);
  const active = new Map<string, Set<string>>([[PROJECT_A, new Set([PREDECESSOR_UUID, SUCCESSOR_UUID])]]);
  const permissions = makePermissions(t, home, active);
  const person = personCaller(PROJECT_A);
  const scopeA = { kind: "partition", partitionId: PROJECT_A } as const;
  const homeScope = { kind: "home" } as const;

  // Predecessor holds: local:files (allow), local:network (allow), service:terminal:run (allow), service:connections:use (deny), and an older plugin:read-predecessor:* (allow).
  const oldSubject = pluginSubjectKey(PREDECESSOR_UUID);
  await permissions.service.recordActionGrant(person, { scope: homeScope, subjectKey: oldSubject, capability: capability.localFiles, source: "install_consent" });
  await permissions.service.recordActionGrant(person, { scope: homeScope, subjectKey: oldSubject, capability: capability.localNetwork, source: "install_consent" });
  await permissions.service.recordActionGrant(person, { scope: scopeA, subjectKey: oldSubject, capability: capability.service("terminal:run"), source: "install_consent" });
  await permissions.service.recordGrant(person, { scope: scopeA, subjectKey: oldSubject, capability: capability.service("connections:use"), origin: "explicit_grant", effect: "deny", source: "ui_toggle" });
  await permissions.service.recordActionGrant(person, { scope: scopeA, subjectKey: oldSubject, capability: capability.readPredecessor(OTHER_UUID), source: "install_consent" });

  // Successor declares ONLY local_access.files (NOT network), terminal:run, connections:use, and supersedes PREDECESSOR_UUID.
  const author = packageAuthor();
  const bundle = codeBundle(author, (_files, manifest) => ({
    ...manifest,
    plugin_uuid: SUCCESSOR_UUID,
    supersedes: PREDECESSOR_UUID,
    local_access: { files: true, network: false, reason_text: { literal: "Migrate local files" } },
    permissions: [
      { permission: "storage:private", reason: "Store data" },
      { permission: "terminal:run", reason: "Run terminal" },
      { permission: "connections:use", reason: "Use connections" },
    ],
  }));

  const installService = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages: new PluginPackageStore(home),
    now: () => AT,
    installInProject: async () => undefined,
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
    recordInstallConsent: (manifest, projectId, caller) => recordInstallConsent(permissions.service, manifest, projectId, caller),
    predecessorInfo: async (manifest, projectId) => ({
      name: "Old Notes",
      can_inherit_grants: await hasInheritablePredecessorGrants(permissions.service, manifest, { principal: { kind: "human", entry: "workbench" }, project_id: projectId }),
    }),
    inheritPredecessorGrants: (manifest, _projectId, caller) => inheritPredecessorGrants(permissions.service, manifest, caller),
  });

  const who = { project_id: PROJECT_A, actor_id: LOCAL_PERSON_ACTOR_ID };
  const preview1 = await installService.preview({ bundle }, who);
  assert.deepEqual(preview1.predecessor, { plugin_id: PREDECESSOR_UUID, name: "Old Notes", can_inherit_grants: true });

  // Confirm with default (inherit_predecessor_grants omitted / false): predecessor read consent is recorded, predecessor's explicit deny on connections:use is NOT copied yet.
  await installService.confirm({ preview_id: preview1.preview_id, consent: true }, who, person);
  const newSubject = pluginSubjectKey(SUCCESSOR_UUID);
  const listFor = async (scopeKey: "home" | `partition:${string}`) =>
    (await permissions.service.listGrants(person, { scopeKey, subjectKey: newSubject }, { page_size: 50 })).items
      .map(row => `${row.capability}:${row.effect}`).sort();

  assert.ok((await listFor(permissionScopeKey(scopeA))).includes(`${capability.readPredecessor(PREDECESSOR_UUID)}:allow`), "install consent records plugin:read-predecessor:<old>");
  assert.equal((await listFor("home")).includes("local:network:allow"), false, "undeclared local:network is never granted");

  // Now test opt-in inherit_predecessor_grants: true on a fresh successor UUID (C-11 intersection + C-09 deny preservation + C-10 no transitive read-predecessor).
  const successor2 = "44444444-4444-4444-8444-444444444444";
  active.get(PROJECT_A)!.add(successor2);
  const bundle2 = codeBundle(author, (_files, manifest) => ({
    ...manifest,
    plugin_uuid: successor2,
    supersedes: PREDECESSOR_UUID,
    local_access: { files: true, network: false, reason_text: { literal: "Migrate local files" } },
    permissions: [
      { permission: "storage:private", reason: "Store data" },
      { permission: "terminal:run", reason: "Run terminal" },
      { permission: "connections:use", reason: "Use connections" },
    ],
  }));
  // Pre-seed a deny on terminal:run on successor2 to prove inheritance never lifts an existing target deny (C-09).
  await permissions.service.recordGrant(person, {
    scope: scopeA, subjectKey: pluginSubjectKey(successor2), capability: capability.service("terminal:run"),
    origin: "explicit_grant", effect: "deny", source: "ui_toggle",
  });

  const preview2 = await installService.preview({ bundle: bundle2 }, who);
  await installService.confirm({ preview_id: preview2.preview_id, consent: true, inherit_predecessor_grants: true }, who, person);

  const s2Home = (await permissions.service.listGrants(person, { scopeKey: "home", subjectKey: pluginSubjectKey(successor2) }, { page_size: 50 })).items
    .map(row => `${row.capability}:${row.effect}`).sort();
  const s2Space = (await permissions.service.listGrants(person, { scopeKey: permissionScopeKey(scopeA), subjectKey: pluginSubjectKey(successor2) }, { page_size: 50 })).items
    .map(row => `${row.capability}:${row.effect}`).sort();

  assert.deepEqual(s2Home, ["local:files:allow"], "only declared local:files is inherited; undeclared local:network is excluded (C-11)");
  assert.ok(s2Space.includes(`${capability.readPredecessor(PREDECESSOR_UUID)}:allow`), "successor gets its own read-predecessor consent");
  assert.equal(s2Space.some(row => row.startsWith(capability.readPredecessor(OTHER_UUID))), false, "predecessor's own read-predecessor grant is never transitively copied (C-10)");
  assert.ok(s2Space.includes("service:connections:use:deny"), "predecessor deny is carried over and never overwritten by install consent (C-09)");
  assert.equal(s2Space.includes("service:connections:use:allow"), false);
  assert.ok(s2Space.includes("service:terminal:run:deny"), "existing target deny is never lifted by inherited allow (C-09)");
  assert.equal(s2Space.includes("service:terminal:run:allow"), false);
  const terminalDecision = permissions.service.check({
    scope: scopeA,
    subject: permissionSubjectOf({ kind: "plugin", plugin_uuid: successor2 }),
    caller: { principal: { kind: "plugin", plugin_uuid: successor2 }, project_id: PROJECT_A },
    capability: capability.service("terminal:run"),
    effect: "exec",
  });
  assert.equal(terminalDecision.verdict, "deny", "atomic UPS.copyGrantsFrom keeps existing target deny authoritative (C-09)");
  assert.equal(terminalDecision.reasonKey, "permissions.deny.explicit");
  assert.equal(permissions.service.holdsService({ plugin_uuid: successor2, space: PROJECT_A, permission: "terminal:run", effect: "exec" }), false);

  // Non-human caller cannot invoke inheritPredecessorGrants (C-05).
  const pluginCaller: PermissionCaller = { principal: { kind: "plugin", plugin_uuid: successor2 }, project_id: PROJECT_A };
  await assert.rejects(() => inheritPredecessorGrants(permissions.service, baseManifest({ plugin_uuid: successor2, supersedes: PREDECESSOR_UUID }), pluginCaller), {
    code: "actions.forbidden", text_key: "workbench.permissions.error.edit-person-only", details: { floor: "C-05" },
  });
});

test("S-predecessor-read writes zero grants on failed, refused, or cancelled install and reloads supersedes plugin after post-commit consent (C-09, S-80, S-82)", async t => {
  const home = makeTempHome(t);
  const failedUuid = "55555555-5555-4555-8555-555555555555";
  const cancelledUuid = "66666666-6666-4666-8666-666666666666";
  const midCancelUuid = "77777777-7777-4777-8777-777777777777";
  const homeCodeUuid = "88888888-8888-4888-8888-888888888888";
  const okUuid = "99999999-9999-4999-8999-999999999999";
  const active = new Map<string, Set<string>>([[PROJECT_A, new Set([PREDECESSOR_UUID, failedUuid, cancelledUuid, midCancelUuid, okUuid])]]);
  const permissions = makePermissions(t, home, active);
  const person = personCaller(PROJECT_A);
  const scopeA = { kind: "partition", partitionId: PROJECT_A } as const;
  const homeScope = { kind: "home" } as const;

  // Seed predecessor grants that would be inherited if confirm leaked grants before commit.
  await permissions.service.recordActionGrant(person, { scope: homeScope, subjectKey: pluginSubjectKey(PREDECESSOR_UUID), capability: capability.localFiles, source: "install_consent" });
  await permissions.service.recordActionGrant(person, { scope: scopeA, subjectKey: pluginSubjectKey(PREDECESSOR_UUID), capability: capability.service("terminal:run"), source: "install_consent" });

  const author = packageAuthor();
  const makeBundle = (uuid: string, extra: Partial<PluginManifest> = {}) => codeBundle(author, (_files, manifest) => ({
    ...manifest,
    plugin_uuid: uuid,
    supersedes: PREDECESSOR_UUID,
    local_access: { files: true, network: false, reason_text: { literal: "Migrate local files" } },
    permissions: [
      { permission: "storage:private", reason: "Store data" },
      { permission: "terminal:run", reason: "Run terminal" },
    ],
    ...extra,
  }));
  const allGrantsFor = async (uuid: string) =>
    (await permissions.service.listGrants(person, { subjectKey: pluginSubjectKey(uuid) }, { page_size: 50 })).items;
  const packages = new PluginPackageStore(home);
  const who = { project_id: PROJECT_A, actor_id: LOCAL_PERSON_ACTOR_ID };

  // 1. Failed installInProject (e.g. S-82 definition conflict / startup failure) writes ZERO grants and discards saved package.
  let reloadCalls = 0;
  const failingInstall = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async () => { throw new Error("boom: plugin startup conflict"); },
    reloadInstalled: async () => { reloadCalls += 1; },
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
    recordInstallConsent: (manifest, projectId, caller) => recordInstallConsent(permissions.service, manifest, projectId, caller),
    inheritPredecessorGrants: (manifest, _projectId, caller) => inheritPredecessorGrants(permissions.service, manifest, caller),
  });
  const failPreview = await failingInstall.preview({ bundle: makeBundle(failedUuid) }, who);
  await assert.rejects(() => failingInstall.confirm({ preview_id: failPreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, person), /boom: plugin startup conflict/);
  assert.deepEqual(await allGrantsFor(failedUuid), [], "failed installInProject must write zero grants");
  assert.equal(packages.releasesOf(failedUuid).length, 0, "failed installInProject must discard saved package");
  assert.equal(reloadCalls, 0);

  // 2. Cancelled caller during installInProject (C-09) writes ZERO grants and never reloads.
  const cancelController = new AbortController();
  const cancellingInstall = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async (_projectId, _release, assertCurrent) => {
      cancelController.abort();
      assertCurrent?.();
    },
    reloadInstalled: async () => { reloadCalls += 1; },
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
    recordInstallConsent: (manifest, projectId, caller) => recordInstallConsent(permissions.service, manifest, projectId, caller),
    inheritPredecessorGrants: (manifest, _projectId, caller) => inheritPredecessorGrants(permissions.service, manifest, caller),
  });
  const cancelPreview = await cancellingInstall.preview({ bundle: makeBundle(cancelledUuid) }, who);
  const cancelCaller: ActionExecutionContext = { ...person, signal: cancelController.signal };
  await assert.rejects(() => cancellingInstall.confirm({ preview_id: cancelPreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, cancelCaller),
    (error: unknown) => (error as { code?: string })?.code === "actions.cancelled");
  assert.deepEqual(await allGrantsFor(cancelledUuid), [], "cancelled installInProject must write zero grants (C-09)");
  assert.equal(reloadCalls, 0);

  // 3. Cancellation between inheritPredecessorGrants and recordInstallConsent stops BEFORE recordInstallConsent (C-09).
  const midController = new AbortController();
  let consentCalls = 0;
  const midCancelInstall = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async () => undefined,
    reloadInstalled: async () => { reloadCalls += 1; },
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
    inheritPredecessorGrants: async (manifest, _projectId, caller) => {
      const n = await inheritPredecessorGrants(permissions.service, manifest, caller);
      midController.abort();
      return n;
    },
    recordInstallConsent: async (manifest, projectId, caller) => {
      consentCalls += 1;
      await recordInstallConsent(permissions.service, manifest, projectId, caller);
    },
  });
  const midPreview = await midCancelInstall.preview({ bundle: makeBundle(midCancelUuid) }, who);
  const midCaller: ActionExecutionContext = { ...person, signal: midController.signal };
  await assert.rejects(() => midCancelInstall.confirm({ preview_id: midPreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, midCaller),
    (error: unknown) => (error as { code?: string })?.code === "actions.cancelled");
  assert.equal(consentCalls, 0, "cancellation after inheritPredecessorGrants must block recordInstallConsent (C-09)");
  assert.equal((await allGrantsFor(midCancelUuid)).some(row => row.capability === capability.readPredecessor(PREDECESSOR_UUID)), false);
  assert.equal(reloadCalls, 0);

  // 4. A personal-space (`runtime.scope: "home"`, A5-1 / #74) code package previews cleanly, and a failed confirm writes zero packages and zero grants (S-80, C-09);
  //    an invalid self-supersedes package is refused at preview before any package or grant is written.
  const homePreview = await failingInstall.preview({ bundle: makeBundle(homeCodeUuid, { runtime: { scope: "home" } }) }, who);
  assert.equal(homePreview.runtime_scope, "home");
  await assert.rejects(() => failingInstall.confirm({ preview_id: homePreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, person),
    /boom: plugin startup conflict/);
  assert.deepEqual(await allGrantsFor(homeCodeUuid), []);
  assert.equal(packages.releasesOf(homeCodeUuid).length, 0);
  await assert.rejects(() => failingInstall.preview({ bundle: makeBundle(homeCodeUuid, { supersedes: homeCodeUuid }) }, who),
    (error: unknown) => (error as { code?: string })?.code === "plugin.manifest_invalid");
  assert.deepEqual(await allGrantsFor(homeCodeUuid), []);
  assert.equal(packages.releasesOf(homeCodeUuid).length, 0);

  // 5. Successful supersedes install commits installInProject FIRST, then inherits grants, then records install consent, then reloads the live instance.
  const order: string[] = [];
  const orderedInstall = new PluginInstallService({
    ledger: new MemoryPluginConsentLedger(),
    packages,
    now: () => AT,
    installInProject: async () => { order.push("installInProject"); },
    inheritPredecessorGrants: async (manifest, _projectId, caller) => {
      order.push("inheritPredecessorGrants");
      return inheritPredecessorGrants(permissions.service, manifest, caller);
    },
    recordInstallConsent: async (manifest, projectId, caller) => {
      order.push("recordInstallConsent");
      await recordInstallConsent(permissions.service, manifest, projectId, caller);
    },
    reloadInstalled: async (projectId, pluginId) => {
      order.push(`reloadInstalled:${projectId}:${pluginId}`);
    },
    installed: async () => [],
    control: async () => ({ state: "disabled" }),
  });
  const okPreview = await orderedInstall.preview({ bundle: makeBundle(okUuid) }, who);
  await orderedInstall.confirm({ preview_id: okPreview.preview_id, consent: true, inherit_predecessor_grants: true }, who, person);
  assert.deepEqual(order, [
    "installInProject",
    "inheritPredecessorGrants",
    "recordInstallConsent",
    `reloadInstalled:${PROJECT_A}:${okUuid}`,
  ]);
  assert.ok((await allGrantsFor(okUuid)).some(row => row.capability === capability.readPredecessor(PREDECESSOR_UUID) && row.effect === "allow"));
});

test("P1-08 C-11 pluginPredecessorFor enforces readDatabaseSpace match, cleans up FDs on failure, and reuses cached read-only handles", async t => {
  const home = makeTempHome(t);
  ensureStorageSpace(home);
  const active = new Map<string, Set<string>>([
    [PROJECT_A, new Set([SUCCESSOR_UUID])],
    [PROJECT_B, new Set([SUCCESSOR_UUID])],
  ]);
  const permissions = makePermissions(t, home, active);
  const manifest = baseManifest({ supersedes: PREDECESSOR_UUID });
  await recordInstallConsent(permissions.service, manifest, PROJECT_A, personCaller(PROJECT_A));
  await recordInstallConsent(permissions.service, manifest, PROJECT_B, personCaller(PROJECT_B));

  // 1. Foreign-account predecessor DB (`C-11`) is refused with `actions.forbidden`.
  seedPredecessorPartition(home, PROJECT_A, PREDECESSOR_UUID, "foreign-secret", { foreignSpace: true });
  const handleA = pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: permissions.service,
  });
  assert.ok(handleA);
  t.after(() => handleA.dispose());
  assert.throws(() => handleA.client.database(), { code: "actions.forbidden" }, "foreign StorageSpace DB must be refused (C-11)");

  // 2. Unbound predecessor DB (missing storage_space binding) is also refused fail-closed (`C-11`).
  seedPredecessorPartition(home, PROJECT_B, PREDECESSOR_UUID, "unbound-secret", { bindSpace: false });
  const handleB = pluginPredecessorFor({
    home, partitionId: PROJECT_B, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: permissions.service,
  });
  assert.ok(handleB);
  t.after(() => handleB.dispose());
  assert.throws(() => handleB.client.database(), { code: "actions.forbidden" }, "unbound predecessor DB must be refused (C-11)");

  // 3. Properly bound predecessor DB succeeds and reuses the same cached read-only handle across repeated `database()` calls.
  const projectC = "project-predecessor-c";
  active.set(projectC, new Set([SUCCESSOR_UUID]));
  await recordInstallConsent(permissions.service, manifest, projectC, personCaller(projectC));
  seedPredecessorPartition(home, projectC, PREDECESSOR_UUID, "legit-note");
  const handleC = pluginPredecessorFor({
    home, partitionId: projectC, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: permissions.service,
  });
  assert.ok(handleC);
  t.after(() => handleC.dispose());
  const db1 = handleC.client.database()!;
  const db2 = handleC.client.database()!;
  assert.equal(db1, db2, "repeated database() calls reuse the cached read-only handle");
  assert.deepEqual(db1.get("SELECT body FROM notes WHERE id = ?", ["n1"]), { body: "legit-note" });
});

test("P1-11 home-scoped supersedes plugin records consent in home scope, reads predecessor partition data, and stops immediately on home revoke, partition disable, or partition deny (C-09)", async t => {
  const home = makeTempHome(t);
  seedPredecessorPartition(home, PROJECT_A, PREDECESSOR_UUID, "home-note-a");
  seedPredecessorPartition(home, PROJECT_B, PREDECESSOR_UUID, "home-note-b");
  const active = new Map<string, Set<string>>([
    [PROJECT_A, new Set([SUCCESSOR_UUID])],
    [PROJECT_B, new Set([SUCCESSOR_UUID])],
  ]);
  const permissions = makePermissions(t, home, active);
  const manifest = baseManifest({ supersedes: PREDECESSOR_UUID, runtime: { scope: "home" } });

  // Before consent, services.predecessor is unavailable even though the home-scoped plugin is active in both partitions.
  assert.equal(pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: permissions.service,
  }), undefined);

  // Install consent for a home-scoped plugin records plugin:read-predecessor:<old> in home scope.
  await recordInstallConsent(permissions.service, manifest, null, personCaller(null));
  const homeGrants = (await permissions.service.listGrants(personCaller(null), { scopeKey: "home", subjectKey: pluginSubjectKey(SUCCESSOR_UUID) }, { page_size: 20 })).items;
  assert.ok(homeGrants.some(row => row.capability === capability.readPredecessor(PREDECESSOR_UUID) && row.effect === "allow"),
    "home-scoped install consent writes read-predecessor in home scope");

  // Running inside partition PROJECT_A and PROJECT_B resolves the home-scoped consent and reads predecessor data.
  const handleA = pluginPredecessorFor({
    home, partitionId: PROJECT_A, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: permissions.service,
  });
  const handleB = pluginPredecessorFor({
    home, partitionId: PROJECT_B, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: permissions.service,
  });
  assert.ok(handleA && handleB);
  t.after(() => { handleA.dispose(); handleB.dispose(); });
  const readerA = handleA.client.database()!;
  const readerB = handleB.client.database()!;
  assert.deepEqual(readerA.get("SELECT body FROM notes WHERE id = ?", ["n1"]), { body: "home-note-a" });
  assert.deepEqual(readerB.get("SELECT body FROM notes WHERE id = ?", ["n1"]), { body: "home-note-b" });
  assert.equal(Buffer.from(handleA.client.files!.read("export.txt")!).toString("utf8"), "file:home-note-a");

  // Explicit partition-level deny overrides home-scoped allow for that partition only (C-09).
  await permissions.service.recordGrant(personCaller(PROJECT_A), {
    scope: { kind: "partition", partitionId: PROJECT_A },
    subjectKey: pluginSubjectKey(SUCCESSOR_UUID),
    capability: capability.readPredecessor(PREDECESSOR_UUID),
    origin: "explicit_grant",
    effect: "deny",
    source: "ui_toggle",
  });
  assert.throws(() => readerA.get("SELECT body FROM notes WHERE id = ?", ["n1"]), noAccess);
  assert.deepEqual(readerB.get("SELECT body FROM notes WHERE id = ?", ["n1"]), { body: "home-note-b" }, "partition A deny does not break partition B");

  // Partition disablement immediately refuses reads in partition B and latches the held handle closed (C-09).
  active.get(PROJECT_B)!.delete(SUCCESSOR_UUID);
  assert.throws(() => readerB.get("SELECT body FROM notes WHERE id = ?", ["n1"]), noAccess);
  active.get(PROJECT_B)!.add(SUCCESSOR_UUID);
  assert.throws(() => readerB.get("SELECT body FROM notes WHERE id = ?", ["n1"]), noAccess, "revoked handle stays permanently closed even after re-enabling");

  // Fail closed: any UPS refusal floor other than `permissions.deny.predecessor_not_held` refuses even when Home consent exists.
  const otherFloorPermissions = {
    ...permissions.service,
    check: () => ({ verdict: "deny" as const, floorId: "C-03" as const, reasonKey: "permissions.deny.cross_space_not_allowed" as const }),
    listGrantsSync: permissions.service.listGrantsSync,
    onRevoked: permissions.service.onRevoked,
  };
  assert.equal(pluginPredecessorFor({
    home, partitionId: PROJECT_B, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: otherFloorPermissions,
  }), undefined, "non-predecessor_not_held UPS refusal never falls through to Home consent");

  // Re-enabling allows a fresh activation handle, which is immediately invalidated when Home-scoped read-predecessor is revoked (C-09).
  const handleB2 = pluginPredecessorFor({
    home, partitionId: PROJECT_B, manifest, assertActive: () => {}, lifetime: new AbortController().signal, permissions: permissions.service,
  });
  assert.ok(handleB2);
  t.after(() => handleB2.dispose());
  const readerB2 = handleB2.client.database()!;
  assert.deepEqual(readerB2.get("SELECT body FROM notes WHERE id = ?", ["n1"]), { body: "home-note-b" });

  await permissions.service.patchToggle(personCaller(null), {
    scope: { kind: "home" },
    subjectKey: pluginSubjectKey(SUCCESSOR_UUID),
    capability: capability.readPredecessor(PREDECESSOR_UUID),
    enabled: false,
  });
  assert.throws(() => readerB2.get("SELECT body FROM notes WHERE id = ?", ["n1"]), noAccess);
  assert.throws(() => handleB2.client.files!.read("export.txt"), noAccess);
});
