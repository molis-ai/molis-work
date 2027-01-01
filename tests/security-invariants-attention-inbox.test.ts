import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { attentionIn, createPluginPlatform, forgetAttentionHandlingEverywhere, LocalProjectDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { assertAttentionEntryShape, attentionReader } from "@molis-ai/molis-work-service-attention";
import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ATTENTION_TABLE_SQL, PLUGIN_ATTENTION_WRITE_PERMISSION, type PluginLifecycleState, type PluginManifest, type PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { partitionDatabasePath, writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { feedManifest, providerItemOf } from "@molis-ai/molis-work-plugin-feed";
import { GOALS_PLUGIN_ID, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { createInboxPlugin, INBOX_ACTION_PERMISSIONS, inboxActions, inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { attentionEntries, checkAttentionEntry, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { bindDatabaseSpace, ensureStorageSpace, openHomeBlockDatabase, openHomeSqliteFile } from "@molis-ai/molis-work-storage";
import { NOTIFICATION_HOME_TABLES, Notifications } from "@molis-ai/molis-work-service-notifications";
import { assertPortableConfig } from "@molis-ai/molis-work-sync-journal";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { installDatabaseFor, recordInstallation } from "./fixtures/plugin-installations.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { attentionOwnerPlugin } from "./fixtures/attention-owner-plugin.js";
import { grantPartitionFixture, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { attentionEntryKey, attentionEntryOfKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// Batch 113 item 20: the partition's Attention is read from each owner — every installation that declares `attention.subjects` and holds
// `attention:write` — and every row is checked again against what its owner declared; the person's Inbox is the kinds an owner declared
// as `attention.waiting`. The person's handling is the platform's own record (`attention_dispositions`), laid over the owner's row by
// revision, never by a time the owner wrote. Feed names no plugin and neither does the Inbox.

const PROJECT = "inbox-declarations";
const FEED_OWNER = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
const OWNER_A = "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", OWNER_B = "892f2ca9-bc9d-45ba-aad9-4f27b206e77e";
const UNGRANTED = "5b1d8f43-2c6e-4f1a-9d0b-7e3a6c2f9b18", UNDECLARING = "c3e9a7d2-81f4-4b6c-a5e0-2d7f9b3c4a61";
const GRANTED = { grants: [PLUGIN_ATTENTION_WRITE_PERMISSION] } as const;

function openOwnerAttentionStore(directory: string) {
  const space = ensureStorageSpace(directory);
  const owners = new Map<string, ReturnType<typeof openHomeSqliteFile>>();
  const dbOf = (owner_plugin_uuid: string) => {
    const existing = owners.get(owner_plugin_uuid);
    if (existing) return existing;
    const file = partitionPluginScope(directory, PROJECT, owner_plugin_uuid, owner_plugin_uuid).libraryPath();
    mkdirSync(dirname(file), { recursive: true });
    const db = openHomeSqliteFile(file);
    db.exec(`PRAGMA journal_mode=WAL; ${ATTENTION_TABLE_SQL}`);
    bindDatabaseSpace(db, space);
    owners.set(owner_plugin_uuid, db);
    return db;
  };
  const txOf = (owner_plugin_uuid: string) => {
    const db = dbOf(owner_plugin_uuid);
    return {
      get: (sql: string, params: readonly PluginSqlValue[] = []) => db.prepare(sql).get(...params),
      run: (sql: string, params: readonly PluginSqlValue[] = []) => db.prepare(sql).run(...params),
    };
  };
  const entry = (subject_type: AttentionSubjectType, subject_id: string, owner_plugin_uuid: string, reason: string = subject_type, detail: Record<string, unknown> = {}) => {
    const db = dbOf(owner_plugin_uuid);
    const entry_id = `inboxentry-${globalThis.crypto.randomUUID()}`, incarnation = globalThis.crypto.randomUUID(), at = new Date().toISOString();
    db.prepare(`INSERT INTO molis_attention_entries (entry_id, subject_type, subject_id, reason, status, detail_json, revision, incarnation, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, 'open', ?, 1, ?, ?, ?, NULL)`).run(entry_id, subject_type, subject_id, reason, JSON.stringify(detail), incarnation, at, at);
    return { entry_id, project_id: PROJECT, owner_plugin_uuid, subject_type, subject_id, reason, status: "open" as const, detail, revision: 1, incarnation, created_at: at, updated_at: at, completed_at: null };
  };
  const allRows = () => [...owners.entries()].sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([owner, db]) => (db.prepare("SELECT * FROM molis_attention_entries ORDER BY entry_id").all() as Array<Record<string, unknown>>).map(row => ({ owner, ...row })));
  const close = () => { for (const db of owners.values()) db.close(); owners.clear(); };
  return { dbOf, txOf, entry, allRows, close };
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-inbox-declarations-"));
  ensureStorageSpace(directory);
  const store = new LocalProjectDatabase(join(directory, "project.db"));
  writeProjectRoot(store.db, PROJECT, new Date().toISOString());
  const owned = openOwnerAttentionStore(directory);
  const install = (manifest: PluginManifest, state: PluginLifecycleState = "running", options: { grants?: readonly string[] } = GRANTED) =>
    recordInstallation(store.db, manifest, state, options);
  return { directory, store, owned, entry: owned.entry, install, reader: (scope?: string) => attentionReader(attentionIn(store.db, directory, PROJECT), scope),
    close: () => { owned.close(); store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

const idsOf = (entries: ReadonlyArray<{ entry_id: string }>) => entries.map(entry => entry.entry_id).sort();
const NOT_FOUND = { code: "attention.entry_not_found" };
const refOf = (entry: { owner_plugin_uuid: string; entry_id: string }) => ({ owner_plugin_uuid: entry.owner_plugin_uuid, entry_id: entry.entry_id });

/** A type in the owner's own words (batch 44 C8): the kind of object it refers to and the reason it gives. */
const declaredSubject = (type: string) => ({ type, object_kind: type === "goal_decision" ? "goal" : "source", reasons: [{ id: type }] });
const manifestOf = (pluginId: string, attention: { subjects: readonly string[]; waiting?: readonly string[] }): PluginManifest =>
  ({ ...goalsManifest, plugin_uuid: pluginId, attention: { ...attention, subjects: attention.subjects.map(declaredSubject) } }) as PluginManifest;

// An owner's own entries carry no owner or project: the platform knows both from where it reads them. A writer that names either in its input is
// refused before anything is written (S-68 ATTN-OWNER-02), as the shared-library join refuses it.
test("S-68 ATTN-OWNER-02 an owner's own writer refuses an input that names an owner or a project, and writes nothing", () => {
  const writes: string[] = [];
  const tx = { get: () => undefined, run: (sql: string) => { writes.push(sql); } };
  const declaration = { subjects: [{ type: "review", object_kind: "review", reasons: [{ id: "needs_decision", attention: "needs_decision" as const }] }] };
  const writer = attentionEntries(tx, declaration);
  for (const forged of [{ owner_plugin_uuid: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" }, { owner_plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" }, { project_id: "another-project" }]) {
    assert.throws(() => writer.create({ subject_type: "review", subject_id: "r-1", reason: "needs_decision", ...forged } as Parameters<typeof writer.create>[0]), { code: "actions.forbidden" });
  }
  assert.deepEqual(writes, [], "nothing was written");
  assert.equal(writer.create({ subject_type: "review", subject_id: "r-1", reason: "needs_decision" }).created, true, "the same input without them is written");
});

test("RAC-807 (a)(b)(c) the merged read is each declaring owner's own entries as it declared them; the Inbox is the kinds it declared waiting", () => {
  const data = fixture();
  try {
    data.install(manifestOf(OWNER_A, { subjects: ["goal_decision", "source_fault"], waiting: ["goal_decision"] }));
    data.install(manifestOf(OWNER_B, { subjects: ["goal_decision"] }));
    // (a) One declares but lists no `attention:write` among its grants: it is an owner and is read like the others (user 12-05:
    // 「同意，默认显示（推荐）」); only the person's explicit deny hides it, which needs the Home's permission service and is
    // asserted in "RAC-807 (a)(e) an owner's own library". One was granted but declares nothing.
    data.install(manifestOf(UNGRANTED, { subjects: ["goal_decision"], waiting: ["goal_decision"] }), "running", { grants: [] });
    const { attention: _declared, ...silent } = goalsManifest;
    data.install({ ...silent, plugin_uuid: UNDECLARING } as PluginManifest);
    const waiting = data.entry("goal_decision", "goal-1", OWNER_A);
    const quiet = data.entry("source_fault", "source-1", OWNER_A);
    const peers = data.entry("goal_decision", "goal-1", OWNER_B);
    const ungranted = data.entry("goal_decision", "goal-1", UNGRANTED);
    const undeclaring = data.entry("goal_decision", "goal-1", UNDECLARING);
    // Rows past any writer's check, as an owner's own library could hold them: (b) a reason it never declared, (c) a kind of object it
    // never declared, another plugin's.
    const unreasoned = data.entry("goal_decision", "goal-2", OWNER_A, "made_up");
    const foreign = data.entry("feed_item", "item-1", OWNER_A);

    const reader = data.reader();
    assert.deepEqual(reader.owners.map(owner => owner.owner_plugin_uuid), [OWNER_A, OWNER_B, UNGRANTED].sort(), "every declaring owner the person has not refused");
    assert.deepEqual(idsOf(reader.page(undefined).items), idsOf([waiting, quiet, peers, ungranted]));
    assert.deepEqual(idsOf(reader.page(undefined, reader.waiting).items), idsOf([waiting, ungranted]), "the Inbox is the kinds each owner declared waiting");
    assert.equal(reader.getWaiting(refOf(waiting)).entry_id, waiting.entry_id);
    assert.equal(reader.getWaiting(refOf(ungranted)).entry_id, ungranted.entry_id, "an owner with no attention:write listed is shown by default");
    for (const hidden of [quiet, peers, unreasoned, foreign, undeclaring]) assert.throws(() => reader.getWaiting(refOf(hidden)), NOT_FOUND);
    for (const [owner, row] of [[OWNER_A, unreasoned], [OWNER_A, foreign], [UNDECLARING, undeclaring]] as const) {
      assert.throws(() => reader.get({ owner_plugin_uuid: owner, entry_id: row.entry_id }), NOT_FOUND);
    }
    // A reference names its owner: another owner's id under it reaches nothing, and a subject is always one owner's.
    assert.throws(() => reader.get({ owner_plugin_uuid: OWNER_B, entry_id: waiting.entry_id }), NOT_FOUND);
    assert.deepEqual(idsOf(reader.findForSubject({ owner_plugin_uuid: OWNER_B, subject_type: "goal_decision", subject_id: "goal-1" })), idsOf([peers]));
    assert.deepEqual(idsOf(reader.findForSubject({ owner_plugin_uuid: UNGRANTED, subject_type: "goal_decision", subject_id: "goal-1" })), idsOf([ungranted]));
  } finally {
    data.close();
  }
});

test("RAC-807 (e) an owner switched off, held or removed shows nothing; a stopped or crashed one is still read", () => {
  const data = fixture();
  try {
    const manifest = manifestOf(OWNER_A, { subjects: ["goal_decision"], waiting: ["goal_decision"] });
    const row = data.entry("goal_decision", "goal-1", OWNER_A);
    for (const [state, shown] of [["running", true], ["installed", true], ["crashed", true], ["disabled", false], ["quarantined", false], ["uninstalled", false]] as const) {
      data.install(manifest, state);
      const reader = data.reader();
      assert.deepEqual(idsOf(reader.page(undefined).items), shown ? [row.entry_id] : [], state);
      if (shown) assert.equal(reader.getWaiting(refOf(row)).entry_id, row.entry_id, state);
      else assert.throws(() => reader.getWaiting(refOf(row)), NOT_FOUND, state);
    }
    // An installation whose manifest_json is missing or tampered declares nothing the platform can trust.
    const unarchived = manifestOf("98290e2c-48c6-48da-84b0-c136587762b9", { subjects: ["goal_decision"], waiting: ["goal_decision"] });
    recordInstallation(data.store.db, unarchived, "running", { archived: false, ...GRANTED });
    const swapped = manifestOf("86d00d91-0c31-4598-85c7-49d682ab45be", { subjects: ["goal_decision"] });
    data.install(swapped);
    const tampered = { ...swapped, name: "Another build", attention: { subjects: [declaredSubject("goal_decision")], waiting: ["goal_decision"] } } as PluginManifest;
    installDatabaseFor(data.store.db).prepare("UPDATE plugin_runtime_installs SET manifest_json = ? WHERE json_extract(record_json, '$.plugin_id') = ?").run(JSON.stringify(tampered), swapped.plugin_uuid);
    const stranger = data.entry("goal_decision", "goal-1", unarchived.plugin_uuid), swappedRow = data.entry("goal_decision", "goal-1", swapped.plugin_uuid);
    for (const hidden of [stranger, swappedRow]) assert.throws(() => data.reader().getWaiting(refOf(hidden)), NOT_FOUND);
  } finally {
    data.close();
  }
});

test("RAC-807 (f) the merged read pages by cursor across owners, as many as there are, with no cap of the platform's", () => {
  const data = fixture();
  try {
    data.install(manifestOf(OWNER_A, { subjects: ["goal_decision"] }));
    data.install(manifestOf(OWNER_B, { subjects: ["goal_decision"] }));
    const all = [...Array.from({ length: 7 }, (_, index) => data.entry("goal_decision", `goal-a-${index}`, OWNER_A)),
      ...Array.from({ length: 5 }, (_, index) => data.entry("goal_decision", `goal-b-${index}`, OWNER_B))];
    const reader = data.reader();
    for (const size of [1, 2, 5, 12, 50]) {
      const seen: string[] = [];
      let cursor: string | undefined, pages = 0;
      do {
        const page = reader.page({ page_size: size, ...cursor === undefined ? {} : { cursor } });
        assert.ok(page.items.length <= size);
        seen.push(...page.items.map(entry => entry.entry_id));
        cursor = page.next_cursor ?? undefined;
        pages += 1;
      } while (cursor !== undefined);
      assert.deepEqual(seen.toSorted(), idsOf(all), `page size ${size}`);
      assert.equal(new Set(seen).size, seen.length, `no entry twice at page size ${size}`);
      assert.ok(pages >= Math.ceil(all.length / size), `page size ${size}`);
    }
    assert.equal(reader.page(undefined).items.length, all.length, "the default page holds them all here");
    const next = data.reader("installation A").page({ page_size: 1 }).next_cursor;
    assert.ok(next);
    assert.throws(() => data.reader("installation B").page({ cursor: next }), { code: "actions.input_invalid" });
    for (const page_size of [0, -1, 1.5]) assert.throws(() => reader.page({ page_size }), { code: "actions.input_invalid" });
    for (const cursor of ["not json", "[1,2]", JSON.stringify(["only-one"])]) assert.throws(() => reader.page({ cursor }), { code: "actions.input_invalid" });
  } finally {
    data.close();
  }
});

// RAC-808 runs against the Inbox as it runs: the Inbox plugin started by the Plugin Runtime, reading the platform's merged read
// (`services.attention.listWaiting`/`getWaiting`) of the installations recorded in the project. Each read asks the installations again, so an
// owner stopped after the call was admitted, and even while a status change waited for its last check, has its rows gone from that read.
async function runtimeInbox(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-runtime-inbox-"));
  ensureStorageSpace(directory);
  const dbPath = partitionDatabasePath(directory, PROJECT);
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = new LocalProjectDatabase(dbPath);
  writeProjectRoot(store.db, PROJECT, new Date().toISOString());
  const actions = pluginActions(store, PROJECT);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const running = createPluginPlatform({ actions, project_id: PROJECT, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    home: testPluginPlatformHome(directory, () => null),
    partitionScope: partitionPluginScope(directory, PROJECT, inboxManifest.plugin_uuid, inboxManifest.plugin_uuid) });
  const owned = openOwnerAttentionStore(directory);
  t.after(async () => {
    try {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { owned.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  const started = await running.start([preinstalledEntry(running, createInboxPlugin())]);
  assert.deepEqual([...started.running], [inboxManifest.plugin_uuid], JSON.stringify(started));
  /** A person's call; `atCheck` runs at each time the platform asks whether the call still stands, with how many times it has asked. */
  const caller = (atCheck: (asked: number) => void = () => {}): ActionCallContext => {
    let asked = 0;
    return { actor_id: "owner", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS], assert_authority_current: () => atCheck(++asked) };
  };
  type Listed = { entry_id: string; status: string; revision: number; owner_status: string; handling: { status: string; seen_revision: number; by: string } | null };
  const entries = async (who = caller()) => (await actions.client.invoke(who, inboxActions.list, {}) as unknown as { items: Listed[] }).items;
  const listed = async (who = caller()) => idsOf(await entries(who));
  /** The Inbox names an entry by its key; the row is any owner's, a forged one included. */
  const setStatus = async (who: ActionCallContext, row: { owner_plugin_uuid: string; entry_id: string } | string, status: "done" | "open") =>
    (await actions.client.invoke(who, inboxActions.setStatus, { entry_key: typeof row === "string" ? row : attentionEntryKey(row), status }) as unknown as { entry: Listed }).entry;
  /** What the owner's rows and the person's handling are: what a refused change must leave as it was. */
  const state = () => ({ entries: owned.allRows(),
    dispositions: store.db.prepare("SELECT * FROM attention_dispositions ORDER BY owner_plugin_uuid, entry_id").all() });
  return { store, owned, entry: owned.entry, caller, entries, listed, setStatus, state,
    install: (manifest: PluginManifest, lifecycle: PluginLifecycleState = "running") => recordInstallation(store.db, manifest, lifecycle, GRANTED) };
}

test("RAC-808 the Runtime Inbox follows the Manifests of the running installations in the project, and names no plugin of its own", async t => {
  const inbox = await runtimeInbox(t);
  const goalsRow = inbox.entry("goal_decision", "goal-1", GOALS_PLUGIN_ID);
  const otherRow = inbox.entry("goal_decision", "goal-1", OWNER_A);
  const quietRow = inbox.entry("goal_decision", "goal-1", OWNER_B);
  const hidden = async (row: { owner_plugin_uuid: string; entry_id: string }) => {
    const before = inbox.state();
    await assert.rejects(inbox.setStatus(inbox.caller(), row, "done"), { code: "inbox.entry_not_found" });
    assert.deepEqual(inbox.state(), before, "a row the Inbox does not show is not changed through it, nor handled");
  };

  // No installation declares anything yet (the Inbox itself declares no kind of another's): nothing.
  assert.deepEqual(await inbox.listed(), []);
  inbox.install(goalsManifest);
  assert.deepEqual(await inbox.listed(), idsOf([goalsRow]), "the owner's own declaration opens its own row");
  // Plugins that declare the same kind without `waiting` stay their own: Goals' declaration is Goals', and a quiet plugin has none.
  inbox.install(manifestOf(OWNER_B, { subjects: ["goal_decision"] }));
  inbox.install(manifestOf(OWNER_A, { subjects: ["goal_decision", "source_fault"], waiting: ["source_fault"] }));
  assert.deepEqual(await inbox.listed(), idsOf([goalsRow]));
  for (const row of [otherRow, quietRow]) await hidden(row);

  // The declaration holds while the installation is not switched off.
  inbox.install(goalsManifest, "disabled");
  assert.deepEqual(await inbox.listed(), []);
  await hidden(goalsRow);
});

test("RAC-808 an owner stopped after the Runtime Inbox admitted a call is gone from what that call reads or changes", async t => {
  const inbox = await runtimeInbox(t);
  const goalsRow = inbox.entry("goal_decision", "goal-1", GOALS_PLUGIN_ID);
  inbox.install(goalsManifest);
  // At every point a list asks whether the call still stands before its entries are read, Goals stops then: the list that follows does
  // not show its row. The last such point is the platform's read gate (`plugin-attention-service`); the checks after it are the
  // delivery checks of a list already read, and a stop there cannot reach back into it, so they do not count (user 2026-11-12).
  let probe = 0, lastRead = 0;
  await inbox.listed(inbox.caller(asked => { probe = asked; if ((new Error().stack ?? "").includes("plugin-attention-service.")) lastRead = asked; }));
  assert.ok(lastRead >= 1 && probe >= lastRead, `a list asks its caller at least once before it reads (${lastRead} of ${probe})`);
  for (let at = 1; at <= lastRead; at += 1) {
    inbox.install(goalsManifest);
    assert.deepEqual(await inbox.listed(inbox.caller(asked => { if (asked === at) inbox.install(goalsManifest, "disabled"); })), [], `stopped at check ${at}`);
  }
  // A status change admitted while Goals ran, with Goals switched off at any of its later checks, changes nothing: the entry is read again
  // in the write that would record the handling. A stop inside that write's own transaction would be part of it, so it is passed over.
  inbox.install(goalsManifest);
  let checks = 0;
  await inbox.setStatus(inbox.caller(asked => { checks = asked; }), goalsRow, "done");
  await inbox.setStatus(inbox.caller(), goalsRow, "open");
  assert.ok(checks >= 2, "a status change asks its caller before it reads and before it writes: " + checks);
  let refused = 0;
  for (let at = 1; at <= checks; at += 1) {
    inbox.install(goalsManifest);
    const before = inbox.state();
    let stopped = false;
    const outcome = await inbox.setStatus(inbox.caller(asked => {
      if (asked !== at || inbox.store.db.inTransaction) return;
      inbox.install(goalsManifest, "disabled"); stopped = true;
    }), goalsRow, "done").then(() => null, (error: unknown) => error);
    if (!stopped) {
      await inbox.setStatus(inbox.caller(), goalsRow, "open");
      continue;
    }
    assert.ok(outcome, `a stop at check ${at} refuses the change`);
    assert.equal((outcome as { code?: string }).code, "inbox.entry_not_found");
    assert.deepEqual(inbox.state(), before, `nothing changed after a stop at check ${at}`);
    refused += 1;
  }
  assert.ok(refused >= 2, `stops before the read and after the last wait were both reached (${refused})`);
});

test("S-attention-handling the person's handling holds by revision: a time, a content change or a revision the owner forges does not undo it", async t => {
  const inbox = await runtimeInbox(t);
  inbox.install(goalsManifest);
  const row = inbox.entry("goal_decision", "goal-1", GOALS_PLUGIN_ID);
  const goalsDb = inbox.owned.dbOf(GOALS_PLUGIN_ID);
  const goalsWriter = attentionEntries(inbox.owned.txOf(GOALS_PLUGIN_ID), goalsManifest.attention);
  const owned = () => goalsDb.prepare("SELECT * FROM molis_attention_entries WHERE entry_id = ?").get(row.entry_id);
  const shown = async () => (await inbox.entries()).find(entry => entry.entry_id === row.entry_id);
  const forge = (sql: string, ...values: Array<string | number>) => {
    goalsDb.exec("PRAGMA ignore_check_constraints = ON");
    try { goalsDb.prepare(`UPDATE molis_attention_entries SET ${sql} WHERE entry_id = ?`).run(...values, row.entry_id); }
    finally { goalsDb.exec("PRAGMA ignore_check_constraints = OFF"); }
  };

  const ownerRow = owned();
  const handled = await inbox.setStatus(inbox.caller(), row, "done");
  assert.equal(handled.status, "done");
  assert.equal(handled.owner_status, "open");
  assert.equal(handled.handling?.status, "done");
  assert.equal(handled.handling?.seen_revision, 1);
  assert.deepEqual(owned(), ownerRow, "the person's handling never writes the owner's row");

  // A time from the future, on the row and on its creation: the handling still holds, for the revision did not move.
  forge("updated_at = ?, created_at = ?", "2999-12-31T23:59:59.000Z", "2999-12-31T23:59:59.000Z");
  assert.equal((await shown())?.status, "done", "a later updated_at the owner wrote does not undo the person's handling");
  // The content changed under the same revision: still the person's handling (the drift is logged without content).
  forge("status = 'in_progress', detail_json = ?", JSON.stringify({ changed: true }));
  assert.equal((await shown())?.status, "done", "the same revision with other content keeps the person's handling");
  // A revision put back, or one that is not a revision, does not reopen it either: the first is still at or below what the person saw, the second is dropped.
  forge("revision = 0");
  assert.deepEqual(await inbox.listed(), [], "a row with no valid revision is not read at all");
  forge("revision = 1, status = 'open', detail_json = '{}'");
  assert.equal((await shown())?.status, "done");

  // The owner's own next revision is its new state, shown over the earlier handling, which stays on record as what was seen.
  goalsWriter.setStatus(row.entry_id, "in_progress");
  const next = await shown();
  assert.equal(next?.status, "in_progress");
  assert.equal(next?.revision, 2);
  assert.equal(next?.handling?.seen_revision, 1);

  // The owner reporting the same state again is a new revision too: an item the person reopened shows as the owner's again.
  // What the person does after that, on the new revision, holds over the owner's repeat.
  goalsWriter.setStatus(row.entry_id, "done");
  assert.equal((await inbox.setStatus(inbox.caller(), row, "open")).status, "open");
  goalsWriter.setStatus(row.entry_id, "done");
  const repeated = await shown();
  assert.equal(repeated?.revision, 4, "the owner's repeat of the same state is a new revision");
  assert.equal(repeated?.status, "done", "the owner's repeat is shown over the person's earlier reopening");
  const after = await inbox.setStatus(inbox.caller(), row, "open");
  assert.equal(after.handling?.seen_revision, 4);
  assert.equal((await shown())?.status, "open", "the person's handling after the owner's repeat holds");
});

test("RAC-809 a Manifest's attention.waiting lists some of its attention.subjects, each once, and attention.tells_of lists permissions", () => {
  const manifest = (attention: unknown) => ({ ...goalsManifest, attention });
  const subjects = ["goal_decision", "source_fault"].map(declaredSubject);
  parsePluginManifest(manifest({ subjects, waiting: ["source_fault"] }));
  parsePluginManifest(manifest({ subjects, waiting: ["source_fault"], tells_of: ["feed:read"] }));
  parsePluginManifest(manifest({ subjects }));
  for (const inbox of [[], ["feed_item"], ["goal_decision", "goal_decision"], "goal_decision", [1]]) {
    assert.throws(() => parsePluginManifest(manifest({ subjects, waiting: inbox })), declarationRefusal(/attention\.waiting/u), JSON.stringify(inbox));
  }
  for (const bad of ["feed:read", [""], [1]]) {
    assert.throws(() => parsePluginManifest(manifest({ subjects, tells_of: bad })), declarationRefusal(/attention\.tells_of/u), JSON.stringify(bad));
  }
  assert.throws(() => parsePluginManifest(manifest({ subjects, inbox_all: true })), declarationRefusal(/attention does not accept these fields/u));
});

test("P2-5① attentionIn filters owners whose attention.tells_of matches caller.reads_without", t => {
  const data = fixture();
  t.after(() => data.close());
  data.install(feedManifest);
  data.install(goalsManifest);
  const feedRow = data.entry("feed_item", "item-1", feedManifest.plugin_uuid, "manual");
  const goalRow = data.entry("goal_decision", "goal-1", goalsManifest.plugin_uuid, "goal_decision");

  const readIds = (reads_without?: readonly string[]) => idsOf(attentionReader(attentionIn(data.store.db, data.directory, PROJECT, reads_without ? { reads_without } : undefined)).page({}).items);
  assert.deepEqual(readIds(), idsOf([feedRow, goalRow]), "both owners' entries visible without reads_without");
  assert.deepEqual(readIds(["feed:read"]), idsOf([goalRow]), "Feed owner hidden under reads_without: [feed:read] while Goals stays visible");
  assert.deepEqual(readIds(["sessions:history"]), idsOf([feedRow, goalRow]), "unrelated reads_without leaves Feed visible");
});

test("P0-08 local Attention writes and personal sync replication share one validator for all Feed/Gmail structured details", () => {
  const data = fixture();
  try {
    const gmailItem = providerItemOf({
      externalId: "gmail-msg-1",
      title: "Important mail",
      summary: "Summary",
      attention: {
        reason: "source_rule",
        detail: {
          rule: "gmail_attention_v1",
          matched_by: ["starred", "important", "direct_recipient"],
          system_labels: ["STARRED", "IMPORTANT", "CATEGORY_PRIMARY"],
          body: "must be stripped by connector intake",
          title: "must be stripped too",
        },
      },
    });
    assert.deepEqual(gmailItem.attention, {
      reason: "source_rule",
      detail: {
        rule: "gmail_attention_v1",
        matched_by: ["starred", "important", "direct_recipient"],
        system_labels: ["STARRED", "IMPORTANT", "CATEGORY_PRIMARY"],
      },
    });

    const cases: Array<{ subject_type: AttentionSubjectType; subject_id: string; reason: string; detail: Record<string, unknown> }> = [
      { subject_type: "feed_item", subject_id: "item-manual", reason: "manual", detail: { added_by: "web_user" } },
      { subject_type: "feed_item", subject_id: "item-rule", reason: "source_rule", detail: { rule_id: "rule-1", rule_name: "重要追踪" } },
      {
        subject_type: "feed_item",
        subject_id: "item-judgment",
        reason: "source_rule",
        detail: {
          rule_id: "rule-2",
          rule_name: "评审",
          judgment_id: "jdg-1",
          function_key: "triage",
          needs_review: true,
        },
      },
      {
        subject_type: "feed_item",
        subject_id: "item-capture-fail",
        reason: "artifact_out_failed",
        detail: { rule_ids: ["rule-1", "rule-2"], error_codes: ["artifacts.artifact.unavailable"] },
      },
      {
        subject_type: "source_fault",
        subject_id: "src-fault-1",
        reason: "source_fault",
        detail: {
          error_code: "feed.source_connection_changed",
          category: "auth",
          retryable: false,
          user_action: "reconnect",
          detected_at: "2026-11-26T10:00:00.000Z",
        },
      },
      {
        subject_type: "source_fault",
        subject_id: "src-demo-1",
        reason: "source_fault",
        detail: { error_code: "sources.network_timeout", user_action: "retry" },
      },
      {
        subject_type: "feed_item",
        subject_id: "item-notify",
        reason: "source_rule",
        detail: { plugin: "b91f1efd-9c0d-48ad-9a6e-c778f6d9d472", installation: "inst-1" },
      },
      {
        subject_type: "feed_item",
        subject_id: "item-gmail",
        reason: "source_rule",
        detail: (gmailItem.attention as { detail: Record<string, unknown> }).detail,
      },
      {
        subject_type: "feed_item",
        subject_id: "item-github",
        reason: "source_rule",
        detail: { provider_reason: "review_requested", repository: "molis/molis-work", rule: "github_direct_attention_v1" },
      },
    ];

    const writer = attentionEntries(data.owned.txOf(FEED_OWNER), feedManifest.attention);
    for (const item of cases) {
      const created = writer.create({
        subject_type: item.subject_type,
        subject_id: item.subject_id,
        reason: item.reason,
        detail: item.detail,
      });
      assert.equal(created.created, true);
      assert.deepEqual(created.entry.detail, item.detail);
    }

    const entries = data.owned.dbOf(FEED_OWNER).prepare("SELECT * FROM molis_attention_entries").all() as Array<Record<string, string | number | null>>;
    assert.doesNotThrow(() => {
      assertPortableConfig(entries, 512 * 1024);
      for (const row of entries) {
        const checked = checkAttentionEntry(row, feedManifest.attention);
        if ("problem" in checked) throw new Error(checked.problem);
      }
    });
  } finally {
    data.close();
  }
});

test("P0-08 Attention detail: local write and personal sync validation agree; its size and key names are the owner's (decision 70)", () => {
  const data = fixture();
  try {
    const writer = attentionEntries(data.owned.txOf(FEED_OWNER), feedManifest.attention);
    const valid = writer.create({
      subject_type: "feed_item",
      subject_id: "item-base",
      reason: "manual",
      detail: { added_by: "web_user" },
    }).entry;
    const baseEntries = data.owned.dbOf(FEED_OWNER).prepare("SELECT * FROM molis_attention_entries").all() as Array<Record<string, string | number | null>>;
    const validate = (detail: unknown) => {
      const rows = baseEntries.map((row) => ({ ...row, detail_json: JSON.stringify(detail) }));
      assertPortableConfig(rows, 512 * 1024);
      for (const row of rows) {
        const checked = checkAttentionEntry(row, feedManifest.attention);
        if ("problem" in checked) throw Object.assign(new Error(checked.problem), { code: "attention.invalid_reference" });
      }
    };
    const write = (detail: Record<string, unknown>, index: number) => writer.create({
      subject_type: "feed_item", subject_id: `detail-${index}`, reason: "manual", detail,
    });

    // What the platform used to cap or guess at is the owner's: written and synced as it is, never dropped (AGENTS.md decision 70).
    const owners: Array<{ label: string; detail: Record<string, unknown> }> = [
      { label: "a key named body", detail: { body: "the owner's word" } },
      { label: "a nested key named summary", detail: { nested: { summary: "the owner's word" } } },
      { label: "many keys", detail: Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k_${index}`, "v"])) },
      { label: "a long array", detail: { tags: Array.from({ length: 33 }, (_, index) => `tag_${index}`) } },
      { label: "a long string", detail: { note: "a".repeat(501) } },
      { label: "deep nesting", detail: { a: { b: { c: { d: 1 } } } } },
      { label: "many bytes", detail: Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`field_${index}`, "x".repeat(450)])) },
    ];
    for (const [index, candidate] of owners.entries()) {
      assert.deepEqual(write(candidate.detail, index).entry.detail, candidate.detail, `local write keeps ${candidate.label}`);
      assert.doesNotThrow(() => validate(candidate.detail), `sync validation keeps ${candidate.label}`);
    }

    // What cannot be read as a plain JSON object is refused the same way on both roads.
    const unreadable: Array<{ label: string; detail: Record<string, unknown> }> = [
      { label: "a prototype key", detail: JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown> },
      { label: "a nested constructor key", detail: JSON.parse('{"a":{"constructor":1}}') as Record<string, unknown> },
    ];
    for (const [index, candidate] of unreadable.entries()) {
      assert.throws(() => write(candidate.detail, 100 + index), { code: "attention.invalid_reference" }, `local write must reject: ${candidate.label}`);
      assert.throws(() => validate(candidate.detail), { code: "attention.invalid_reference" }, `sync validation must reject: ${candidate.label}`);
    }

    assert.throws(
      () => assertAttentionEntryShape({ ...valid, project_id: PROJECT, owner_plugin_uuid: FEED_OWNER, detail: { count: Number.NaN } }),
      { code: "attention.invalid_reference" },
    );
    const malformedEntries = baseEntries.map((row) => ({ ...row, detail_json: "{not-valid-json" }));
    assert.throws(
      () => {
        for (const row of malformedEntries) {
          const checked = checkAttentionEntry(row, feedManifest.attention);
          if ("problem" in checked) throw Object.assign(new Error(checked.problem), { code: "attention.invalid_reference" });
        }
      },
      { code: "attention.invalid_reference" },
      "malformed detail_json must fail with attention.invalid_reference rather than raw SyntaxError",
    );
  } finally {
    data.close();
  }
});

// An owner with a library of its own in the partition (`databases.partition`, `ATTENTION_TABLE_SQL` in its schema): its entries are written
// there by the SDK in its own transaction, read from there by the platform, and the person's handling is the platform's record beside it.
async function ownLibraryOwner(t: TestContext) {
  const owner = attentionOwnerPlugin();
  // Archived as an installed build is: its Manifest is what the platform reads the owner's declaration from.
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: [{ definition: owner.definition }] } });
  const space = await served.project("Own library");
  await grantPartitionFixture(served.host, space, owner.id, owner.permissions);
  const client = served.host.actionClient(space.reference), caller = person(owner.permissions, space.project_id);
  const run = <Input, Output>(action: ActionDefinition<Input, Output>, input: Input) => client.invoke(caller, action, input) as Promise<Output>;
  const listed = async (input: { waiting?: boolean; active?: boolean; page_size?: number; cursor?: string } = {}) => run(owner.list, input);
  return { ...served, space, owner, run, listed };
}

test("RAC-807 an owner's own library: what it raises is read from there, the person's handling holds by revision, its next revision shows again", async t => {
  const f = await ownLibraryOwner(t);
  const raised = await f.run(f.owner.raise, { subject_id: "review-1" });
  assert.equal(raised.created, true);
  await f.run(f.owner.raise, { subject_type: "note", subject_id: "note-1", reason: "note" });
  const all = await f.listed(), waiting = await f.listed({ waiting: true });
  assert.deepEqual(all.items.map(entry => [entry.owner_plugin_uuid, entry.subject_type, entry.status]).sort(),
    [[f.owner.id, "note", "open"], [f.owner.id, "review", "open"]]);
  assert.deepEqual(waiting.items.map(entry => entry.entry_id), [raised.entry.entry_id], "the Inbox is the kinds it declared waiting");

  const settled = await f.run(f.owner.settle, { owner_plugin_uuid: f.owner.id, entry_id: raised.entry.entry_id, status: "done", seen_revision: 1 });
  assert.deepEqual([settled.status, settled.owner_status, settled.revision, settled.handling?.seen_revision], ["done", "open", 1, 1]);
  assert.equal((await f.listed({ waiting: true })).items[0]?.status, "done");
  assert.deepEqual((await f.listed({ waiting: true, active: true })).items, [], "what the person handled is left out where only what still waits is asked for");
  // The owner raises it again: its next revision is the state in effect over the earlier handling.
  assert.equal((await f.run(f.owner.reraise, { entry_id: raised.entry.entry_id, status: "open" })).revision, 2);
  const again = (await f.listed({ waiting: true })).items[0];
  assert.deepEqual([again?.status, again?.revision, again?.handling?.seen_revision], ["open", 2, 1]);
  assert.deepEqual((await f.listed({ waiting: true, active: true })).items, [again]);
});

/** What the platform reads of the partition's Attention, from outside every owner: the overview's and the Inbox's one read. */
async function partitionAttention(f: Awaited<ReturnType<typeof ownLibraryOwner>>) {
  return f.host.withProject(f.space.reference, runtime => {
    const reader = attentionReader(attentionIn(runtime.store.db, f.home, f.space.project_id));
    const handled = (runtime.store.db.prepare("SELECT entry_id, status FROM attention_dispositions WHERE owner_plugin_uuid = ? ORDER BY entry_id")
      .all(f.owner.id) as Array<{ entry_id: string; status: string }>).map(row => [row.entry_id, row.status]);
    return { entries: reader.page(undefined).items.map(entry => [entry.entry_id, entry.status]), handled };
  });
}

test("S-attention-handling an owner's own library: a time, a content change or a revision it forges does not undo the person's handling", async t => {
  const f = await ownLibraryOwner(t);
  const { entry } = await f.run(f.owner.raise, { subject_id: "review-1" });
  const forge = (set: string, ...values: PluginSqlValue[]) => f.run(f.owner.forge, { set, values, entry_id: entry.entry_id });
  const shown = async () => (await f.listed()).items.find(row => row.entry_id === entry.entry_id);
  await f.run(f.owner.settle, { owner_plugin_uuid: f.owner.id, entry_id: entry.entry_id, status: "done", seen_revision: 1 });

  assert.equal(await forge("updated_at = ?, created_at = ?", "2999-12-31T23:59:59.000Z", "2999-12-31T23:59:59.000Z"), 1);
  assert.equal((await shown())?.status, "done", "a later updated_at the owner wrote does not undo the person's handling");
  await forge("status = 'in_progress', detail_json = ?", JSON.stringify({ changed: true }));
  assert.equal((await shown())?.status, "done", "the same revision with other content keeps the person's handling");
  await assert.rejects(forge("revision = 0"), /CHECK constraint failed/, "its table's format refuses a row that is not a revision");
  assert.equal((await shown())?.revision, 1);
  // (b) A row of a kind it never declared is not read at all; the declared row reads again once put back.
  await forge("subject_type = 'undeclared'");
  assert.equal(await shown(), undefined, "an undeclared kind is dropped");
  await forge("subject_type = 'review', status = 'open', detail_json = '{}'");
  assert.equal((await shown())?.status, "done");
});

test("S-attention-handling an entry the owner deleted and created again under the same id is another one: the person's earlier handling does not carry over", async t => {
  const f = await ownLibraryOwner(t);
  const { entry } = await f.run(f.owner.raise, { subject_id: "review-1" });
  await f.run(f.owner.settle, { owner_plugin_uuid: f.owner.id, entry_id: entry.entry_id, status: "done", seen_revision: 1 });
  assert.equal(await f.run(f.owner.drop, { subject_type: "review", subject_id: "review-1" }), 1);
  // Same id, same revision 1, same subject: only the creation number the SDK gave it tells it apart from the one the person handled.
  const again = await f.run(f.owner.raise, { subject_id: "review-1", entry_id: entry.entry_id });
  assert.deepEqual([again.created, again.entry.entry_id, again.entry.revision], [true, entry.entry_id, 1]);
  const shown = (await f.listed()).items.find(row => row.entry_id === entry.entry_id);
  assert.deepEqual([shown?.status, shown?.owner_status, shown?.handling], ["open", "open", null], "the owner's own state, with no handling");
  assert.deepEqual((await f.listed({ waiting: true })).items.map(row => [row.entry_id, row.status]), [[entry.entry_id, "open"]], "it waits again");
});

test("RAC-807 (a)(e) an owner's own library: refused attention:write by the person, switched off or removed it shows nothing, and removing it forgets the person's handling", async t => {
  const f = await ownLibraryOwner(t);
  const { entry } = await f.run(f.owner.raise, { subject_id: "review-1" });
  await f.run(f.owner.settle, { owner_plugin_uuid: f.owner.id, entry_id: entry.entry_id, status: "dismissed", seen_revision: 1 });
  assert.deepEqual(await partitionAttention(f), { entries: [[entry.entry_id, "dismissed"]], handled: [[entry.entry_id, "dismissed"]] });

  // Whether it may be read is the Home's one permission service: the person's explicit deny hides it, removing the deny shows it again.
  const service = f.host.permissions?.service;
  assert.ok(service, "a Host with a Home has its permission service");
  const personCaller = { principal: { kind: "human", entry: "workbench" }, project_id: f.space.project_id } as const;
  const { grantId } = await service.recordGrant(personCaller, { scope: { kind: "partition", partitionId: f.space.project_id },
    subjectKey: pluginSubjectKey(f.owner.id), capability: capability.service(PLUGIN_ATTENTION_WRITE_PERMISSION), origin: "explicit_grant", effect: "deny" });
  assert.deepEqual((await partitionAttention(f)).entries, [], "(a) an owner the person refused attention:write is read nowhere");
  await service.revoke(personCaller, grantId);
  assert.deepEqual((await partitionAttention(f)).entries, [[entry.entry_id, "dismissed"]], "the refusal taken back, its entries and the handling read again");
  const { platform, install } = await grantPartitionFixture(f.host, f.space, f.owner.id);

  await platform.runtime.stop(install.install_id);
  assert.equal(platform.runtime.get(install.install_id).state, "disabled");
  assert.deepEqual(await partitionAttention(f), { entries: [], handled: [[entry.entry_id, "dismissed"]] }, "(e) switched off: nothing shown, the handling kept");
  const db = openHomeBlockDatabase(f.home, NOTIFICATION_HOME_TABLES);
  t.after(() => db.close());
  const told = new Notifications<{ text: string }>(db);
  for (const install_id of [install.install_id, "another"]) told.post({ owner_id: f.owner.id, install_id, partition_id: f.space.project_id, channel_id: "nudge", recommended: "gentle", key: install_id, content: { text: "Look" } });
  // An uninstall that keeps the owner's data keeps the handling with its entries; one that removes the data forgets the handling too.
  await platform.runtime.uninstall(install.install_id, { retain_private_data: false });
  assert.deepEqual(told.current().map(row => row.install_id), ["another"], "what it told the person went with its data");
  assert.deepEqual(await partitionAttention(f), { entries: [], handled: [] }, "(e) removed: nothing shown and the person's handling forgotten");
});

test("S-attention-handling a Home-level owner removed with its data: the person's handling of its entries goes from every partition, another owner's stays", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-home-handling-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const partitions = [PERSONAL_SPACE_PROJECT_ID, "project-a", "project-b"];
  const at = new Date().toISOString();
  for (const partition of partitions) {
    mkdirSync(dirname(partitionDatabasePath(home, partition)), { recursive: true });
    const store = new LocalProjectDatabase(partitionDatabasePath(home, partition));
    writeProjectRoot(store.db, partition, at);
    for (const owner of [OWNER_A, OWNER_B]) {
      store.db.prepare(`INSERT INTO attention_dispositions (project_id, owner_plugin_uuid, entry_id, status, seen_revision, seen_incarnation,
        content_digest, by_actor, at) VALUES (?, ?, ?, 'done', 1, ?, 'digest', 'person', ?)`).run(partition, owner, `entry-${partition}`, `incarnation-${owner}`, at);
    }
    store.close();
  }
  // What a Home-level uninstall that removes the plugin's data runs (`forgetRetainedInstallationRecords` with no project).
  forgetAttentionHandlingEverywhere(home, OWNER_A);
  for (const partition of partitions) {
    const store = new LocalProjectDatabase(partitionDatabasePath(home, partition));
    try {
      assert.deepEqual(store.db.prepare("SELECT owner_plugin_uuid FROM attention_dispositions ORDER BY owner_plugin_uuid").all().map(row => (row as { owner_plugin_uuid: string }).owner_plugin_uuid),
        [OWNER_B], `${partition}: only the removed owner's handling goes`);
    } finally { store.close(); }
  }
});

test("RAC-807 (f) an owner's own library is read a page at a time with no cap of the platform's", async t => {
  const f = await ownLibraryOwner(t);
  const raised: string[] = [];
  for (let index = 0; index < 7; index += 1) raised.push((await f.run(f.owner.raise, { subject_id: `review-${index}` })).entry.entry_id);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await f.listed({ page_size: 3, ...cursor === undefined ? {} : { cursor } });
    assert.ok(page.items.length <= 3);
    seen.push(...page.items.map(entry => entry.entry_id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
  assert.deepEqual([...seen].sort(), [...raised].sort());
  assert.equal(new Set(seen).size, seen.length, "no entry on two pages");
});

test("S-inbox-entry-key the Inbox names an entry by its owner's key: two owners' same id stay apart, a ':' in an id is the id's, and a forged, bare or other owner's key reaches nothing (pages: pages-cross-module; judgment: inbox-action-scenes)", async t => {
  const a = attentionOwnerPlugin("attnkeya"), b = attentionOwnerPlugin("attnkeyb");
  const served_ = (owner: ReturnType<typeof attentionOwnerPlugin>) => ({ definition: owner.definition });
  const served = await serveHomeRuntime(t, { pluginFixtures: { project: [served_(a), served_(b)] } });
  const space = await served.project("Entry keys", [builtinPluginUuid("inbox")]);
  for (const owner of [a, b]) await grantPartitionFixture(served.host, space, owner.id, owner.permissions);
  const client = served.host.actionClient(space.reference);
  const permissions = [...new Set([...a.permissions, ...b.permissions, ...INBOX_ACTION_PERMISSIONS])];
  const caller = person(permissions, space.project_id);
  const run = <Input, Output>(action: ActionDefinition<Input, Output>, input: Input, who = caller) => client.invoke(who, action, input) as Promise<Output>;
  await run(a.raise, { subject_id: "review-a", entry_id: "same-id" });
  await run(b.raise, { subject_id: "review-b", entry_id: "same-id" });
  await run(a.raise, { subject_id: "review-c", entry_id: "with:a:colon" });
  const listed = async () => (await run(inboxActions.list, {})).items;
  const statuses = async () => Object.fromEntries((await listed()).map(entry => [entry.entry_key, entry.status]));
  const keyA = attentionEntryKey({ owner_plugin_uuid: a.id, entry_id: "same-id" }), keyB = attentionEntryKey({ owner_plugin_uuid: b.id, entry_id: "same-id" });
  const keyColon = attentionEntryKey({ owner_plugin_uuid: a.id, entry_id: "with:a:colon" });

  assert.notEqual(keyA, keyB);
  assert.deepEqual((await listed()).map(entry => [entry.entry_key, entry.owner_plugin_uuid, entry.subject_id]).sort(),
    [[keyA, a.id, "review-a"], [keyB, b.id, "review-b"], [keyColon, a.id, "review-c"]].sort(), "each owner's row under its own key");
  assert.deepEqual(attentionEntryOfKey(keyColon), { owner_plugin_uuid: a.id, entry_id: "with:a:colon" }, "a key splits at the owner; every ':' after it is the id's");
  // Handling one owner's entry leaves the other owner's entry of the same id as it was.
  await run(inboxActions.setStatus, { entry_key: keyA, status: "done" });
  assert.deepEqual(await statuses(), { [keyA]: "done", [keyB]: "open", [keyColon]: "open" });
  await run(inboxActions.setStatus, { entry_key: keyColon, status: "dismissed" });
  assert.equal((await statuses())[keyColon], "dismissed");

  // A key addresses only: an owner named in it that holds no such entry, a bare id, or a key that is not one, reaches nothing and changes nothing.
  const before = await statuses();
  const forged = ["same-id", "with:a:colon", `${testPluginUuid("com.example.attnkeynone")}:same-id`, `${a.id}:review-b`, "not-a-plugin:same-id", `${a.id}:`, ":same-id"];
  for (const key of forged) {
    await assert.rejects(run(inboxActions.setStatus, { entry_key: key, status: "done" }), { code: "inbox.entry_not_found" }, `status ${JSON.stringify(key)}`);
  }
  await assert.rejects(run(inboxActions.setStatus, { entry_key: "", status: "done" }), { code: "actions.input_invalid" }, "an empty key is not one");
  assert.deepEqual(await statuses(), before, "no refused key changed anything");
  // A caller without inbox:write changes nothing, whichever key it names.
  const reader = person(permissions.filter(permission => permission !== "inbox:write"), space.project_id);
  await assert.rejects(run(inboxActions.setStatus, { entry_key: keyB, status: "done" }, reader), { code: "actions.forbidden" });
  assert.deepEqual(await statuses(), before);
});
