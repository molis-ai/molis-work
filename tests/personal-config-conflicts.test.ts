import { NO_JUDGE } from "./fixtures/judgment-provider.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginPersonSettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncReplicaAdapter, SyncEvent, SyncMutation } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { PERSON_SETTINGS_BASELINE, personSettingsConfigReplica } from "@molis-ai/molis-work-app-local-host/testing";
import { createFunctionsService, FUNCTIONS_HOME_TABLES, judgmentConfigReplica } from "@molis-ai/molis-work-module-judgment-rules";
import { PersonalSync, syncNamespace, type SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncJsonContent } from "@molis-ai/molis-work-plugin-sdk";
import { blueprintConfigReplica, BLUEPRINTS_HOME_TABLES } from "@molis-ai/molis-work-service-blueprints";
import { PROMPT_TABLES_SQL, PromptRegister, promptEditsReplica } from "@molis-ai/molis-work-service-prompts";
import { HOME_LAYOUT_JOURNAL, HOME_LAYOUTS_SCHEMA_SQL, homeLayoutJournal, homeLayoutOwner, SURFACE_CONFIG_JOURNAL,
  SURFACE_CORRECTIONS_SCHEMA_SQL, surfaceConfigJournal, surfaceConfigOwner } from "@molis-ai/molis-work-service-surfaces";
import { ensureStorageSpace, openHomeBlockDatabase, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { personalConfigJournal, personalConfigReplica, portableConfigProblem } from "@molis-ai/molis-work-sync-journal";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { syncRoundResponse } from "./fixtures/sync-round.js";
import { syncRefusal } from "./fixtures/sync-refusal.js";

// A device keeps what its person wrote even where it may not send it (C-02 export check). When another device changed the same record,
// the person must still see both copies and pick either one, and the copy that may not leave must stay on this device.

const ACTOR = LOCAL_PERSON_ACTOR_ID, SPACE = "space";
const LOCAL_PATH = "~/x/notes.md", MINE = `Read ${LOCAL_PATH} first.`, THEIRS = "From the laptop.";
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

/** Everything `next` would send from this device; unsendable personal config rows are skipped by `canUpload`, never thrown. */
function outgoing(replica: SyncReplicaAdapter): SyncMutation[] {
  const sent: SyncMutation[] = [], seen: string[] = [];
  for (;;) {
    const mutation = replica.next({ excludeKeys: seen });
    if (!mutation) return sent;
    sent.push(mutation);
    seen.push(mutation.key);
  }
}

interface Owner {
  replica: SyncReplicaAdapter;
  /** The person changes their own record. */
  write(text: string): unknown;
  text(): string | undefined;
  /** The copy another device sends, made from one this device sent before. */
  from(sent: unknown, text: string): unknown;
}

const prompt = (id: string): PromptDefinition => ({ prompt_id: id, kind: "instruction", class: "editable", reply_language: "follow",
  title: { key: `x.${id}.title` }, purpose: { key: `x.${id}.purpose` }, body: `Do ${id}.` });
const PLUGIN = "11111111-1111-4111-8111-111111111111", PROMPT_KEY = `${PLUGIN}/write`;

function prompts(t: TestContext, spaceId = SPACE) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(PROMPT_TABLES_SQL);
  let tick = 0;
  const register = new PromptRegister(db, { now: () => new Date(Date.UTC(2026, 11, 11) + tick++ * 1000),
    words: (_owner, item) => ({ title: item.prompt_id, purpose: "", used_by: [] }) });
  register.register({ owner_id: PLUGIN, source: { kind: "plugin", plugin_id: PLUGIN, title: "Sample", state: "enabled" }, prompts: [prompt("write")] });
  const replica = promptEditsReplica(db, ACTOR, spaceId, () => {}, register);
  const write = (text: string) => register.save(PROMPT_KEY, text, allowedEditor(ACTOR));
  const theirs = (body: string) => ({ space_id: spaceId, data: { format: "molis.prompt-overrides", format_version: 1,
    exported_at: "2026-12-11T00:00:00Z", overrides: [{ owner_id: PLUGIN, prompt_id: "write", title: "write", base_hash: register.defaultHash(PROMPT_KEY), body }] } });
  return { register, replica, write, theirs };
}

const owners: Record<string, (t: TestContext, spaceId?: string) => Promise<Owner> | Owner> = {
  "a prompt edit"(t, spaceId = SPACE) {
    const { register, replica, write, theirs } = prompts(t, spaceId);
    return { replica, write, text: () => register.edit(PROMPT_KEY)?.body, from: (_sent, text) => theirs(text) };
  },
  "a person setting"(t, spaceId = SPACE) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(PERSON_SETTINGS_BASELINE.schema);
    const installId = "install-1", settingKey = "default_note";
    const declarations: PluginPersonSettingsDeclaration = {
      keys: [{ key: settingKey, kind: "preference", portable: true }],
    };
    return {
      replica: personSettingsConfigReplica(db, spaceId, () => {},
        pluginId => pluginId === PLUGIN ? { install_id: installId, declarations } : null),
      write: text => db.prepare(`INSERT INTO person_settings (install_id,plugin_id,key,kind,portable,value_json,revision,updated_at)
        VALUES (?,?,'default_note','preference',1,?,1,'2026-12-11T00:00:00Z')
        ON CONFLICT(install_id,key) DO UPDATE SET value_json=excluded.value_json,revision=revision+1`).run(installId, PLUGIN, JSON.stringify({ note: text })),
      text: () => {
        const row = db.prepare("SELECT value_json FROM person_settings WHERE install_id=? AND key=?").get(installId, settingKey) as { value_json: string } | undefined;
        return row ? (JSON.parse(row.value_json) as { note: string }).note : undefined;
      },
      from: (_sent, text) => ({ space_id: spaceId, data: { value: { note: text } } }),
    };
  },
  "a blueprint draft"(t, spaceId = SPACE) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(BLUEPRINTS_HOME_TABLES.schema);
    const words = { literal: "Planning" };
    const blueprint = (title: string) => ({ title: { literal: title }, purpose: { audience: words, work: words, inputs: words, outputs: words, first_result: words },
      parts: [{ part_id: "note", layer: "personal", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
      steps: [{ step_id: "next", title: words, part_ids: ["note"] }],
      example_task: { title: words, input: words, step_ids: ["next"], result: { part_id: "note", location: words } } });
    return {
      replica: blueprintConfigReplica(db, ACTOR, spaceId, () => {}),
      write: text => db.prepare(`INSERT INTO blueprint_drafts(draft_id,actor_id,project_id,revision,locale,blueprint_json) VALUES('draft',?,NULL,1,'en',?)
        ON CONFLICT(draft_id) DO UPDATE SET revision=revision+1,blueprint_json=excluded.blueprint_json`).run(ACTOR, JSON.stringify(blueprint(text))),
      text: () => JSON.parse(String(db.prepare("SELECT blueprint_json FROM blueprint_drafts").get()!.blueprint_json)).title.literal,
      from: (_sent, text) => ({ space_id: spaceId, data: { locale: "en", blueprint: blueprint(text) } }),
    };
  },
  "a saved setup"(t, spaceId = SPACE) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(BLUEPRINTS_HOME_TABLES.schema);
    const setup = (title: string) => ({ title: { literal: title }, parts: [{ part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }], steps: [] });
    return {
      replica: blueprintConfigReplica(db, ACTOR, spaceId, () => {}),
      write: text => db.prepare(`INSERT INTO blueprint_setups(setup_id,actor_id,locale,blueprint_json) VALUES('setup',?,'en',?)
        ON CONFLICT(setup_id) DO UPDATE SET blueprint_json=excluded.blueprint_json`).run(ACTOR, JSON.stringify(setup(text))),
      text: () => JSON.parse(String(db.prepare("SELECT blueprint_json FROM blueprint_setups").get()!.blueprint_json)).title.literal,
      from: (_sent, text) => ({ space_id: spaceId, data: { locale: "en", blueprint: setup(text) } }),
    };
  },
  "a judgment rule"(t, spaceId = SPACE) {
    const home = mkdtempSync(join(tmpdir(), "config-conflict-rule-"));
    const functions = createFunctionsService({ home, provider: NO_JUDGE });
    const db = openHomeBlockDatabase(home, FUNCTIONS_HOME_TABLES);
    t.after(() => { db.close(); functions.close(); rmSync(home, { recursive: true, force: true }); });
    const rule = functions.createChoice({ name: "Rule", function_key: "personal_rule" });
    return {
      replica: judgmentConfigReplica(db, spaceId, () => {}),
      write: text => functions.update(rule.id, { instructions: text }),
      text: () => functions.requireOwn(rule.id).instructions,
      from: (sent, text) => ({ space_id: spaceId, data: { ...(sent as { data: object }).data, instructions: text } }),
    };
  },
  "a home layout"(t, spaceId = SPACE) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const journal = homeLayoutJournal({ id: "'project'", exists: "1=1" });
    db.exec(HOME_LAYOUTS_SCHEMA_SQL + personalConfigJournal(HOME_LAYOUT_JOURNAL, journal.table, journal.key, journal.eligible).schema);
    const layout = (body: string) => ({ blocks: [{ id: "week", kind: "text", name: "Week", body }] });
    return {
      replica: personalConfigReplica(db, HOME_LAYOUT_JOURNAL, { spaceId, authorize: () => {} },
        homeLayoutOwner(db, "project", ACTOR)),
      write: text => db.prepare(`INSERT INTO home_layouts (actor_id,layout_json,previous_json,updated_at) VALUES (?,?,NULL,'2026-12-11T00:00:00Z')
        ON CONFLICT(actor_id) DO UPDATE SET layout_json=excluded.layout_json`).run(ACTOR, JSON.stringify(layout(text))),
      text: () => JSON.parse(String(db.prepare("SELECT layout_json FROM home_layouts").get()!.layout_json)).blocks[0].body,
      from: (_sent, text) => ({ space_id: spaceId, data: { layout: layout(text), updated_at: "2026-12-11T01:00:00Z" } }),
    };
  },
  "a pinned presentation"(t, spaceId = SPACE) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const journal = surfaceConfigJournal({ id: "'project'", exists: "1=1" });
    db.exec(SURFACE_CORRECTIONS_SCHEMA_SQL + personalConfigJournal(SURFACE_CONFIG_JOURNAL, journal.table, journal.key, journal.eligible).schema);
    const row = (subject_id: string) => ({ slot_key: JSON.stringify(["home", null, null]), subject_kind: "file", subject_id, correction: "pin",
      form: null, position: 0, revision: 1, recorded_at: "2026-12-11T00:00:00Z" });
    return {
      replica: personalConfigReplica(db, SURFACE_CONFIG_JOURNAL, { spaceId, authorize: () => {} },
        surfaceConfigOwner(db, "project", ACTOR)),
      write(text) {
        const next = row(text);
        db.prepare("DELETE FROM surface_corrections").run();
        db.prepare("INSERT INTO surface_corrections (actor_id,slot_key,subject_kind,subject_id,correction,form,position,revision,recorded_at) VALUES (?,?,?,?,?,?,?,?,?)")
          .run(ACTOR, next.slot_key, next.subject_kind, next.subject_id, next.correction, next.form, next.position, next.revision, next.recorded_at);
      },
      text: () => db.prepare("SELECT subject_id FROM surface_corrections").get()?.subject_id as string | undefined,
      from: (_sent, text) => ({ space_id: spaceId, data: [row(text)] }),
    };
  },
};

/** Both devices start from one record; this one then writes something that may not leave, the other one changes the record too. */
async function conflicted(t: TestContext, open: (typeof owners)[string]) {
  const owner = await open(t), { replica } = owner;
  await owner.write("First.");
  const sent = replica.next()!;
  replica.acknowledge(sent.key, sent.operationId, 1);
  await owner.write(MINE);
  const event = (revision: number, text: string): SyncEvent => ({ revision, base: revision - 1, key: sent.key, operationId: `laptop-${revision}`, value: owner.from(sent.value, text) });
  replica.receive(event(2, THEIRS));
  assert.deepEqual(replica.conflicts().map(item => item.key), [sent.key]);
  return { ...owner, key: sent.key, event };
}

for (const [name, open] of Object.entries(owners)) {
  test(`${name} that may not leave the device can still be compared, replaced by the other device's and brought back`, async t => {
    const { replica, key, event, text } = await conflicted(t, open);
    const view = replica.inspectConflict!(key)!;
    assert.ok(JSON.stringify(view.local).includes(MINE), "this device's copy is shown whole");
    assert.ok(JSON.stringify(view.remote).includes(THEIRS));
    assert.equal(view.local_unsendable, true);
    assert.deepEqual(outgoing(replica), []);
    // What another device sends is checked as before.
    assert.throws(() => replica.receive(event(3, "Read ~/y first.")), code("actions.input_invalid"));
    assert.equal(replica.inspectConflict!(key)!.revision, 2);

    replica.resolve(key, "remote", 2, view.state);
    assert.equal(text(), THEIRS);
    const [kept] = replica.recoveries!();
    assert.ok(JSON.stringify(replica.inspectRecovery!(kept!.id)!.local).includes(MINE), "the replaced copy is kept word for word");
    replica.restoreRecovery!(kept!.id, "local", kept!.revision);
    assert.equal(text(), MINE);
    assert.equal(replica.recoveries!().length, 2);
    assert.deepEqual(replica.counts(), { pending: 0, conflicts: 0 });
    assert.equal(replica.next(), null);
    assert.ok(!JSON.stringify(outgoing(replica)).includes(LOCAL_PATH), "bringing it back does not send it");
    // Restoring it saved the other device's words first; a change that can never be sent does not hold them back.
    const [before] = replica.recoveries!();
    replica.restoreRecovery!(before!.id, "local", before!.revision);
    assert.equal(text(), THEIRS);
    assert.equal(replica.counts().pending, 1);
  });

  test(`${name} that may not leave the device can be kept over another device's and is still not sent`, async t => {
    const { replica, key, text } = await conflicted(t, open);
    // Without the compared state, as a trusted owner resolves it.
    replica.resolve(key, "local", 2);
    assert.equal(text(), MINE);
    assert.deepEqual(replica.conflicts(), []);
    const [kept] = replica.recoveries!();
    assert.ok(JSON.stringify(replica.inspectRecovery!(kept!.id)!.remote).includes(THEIRS));
    assert.deepEqual(replica.counts(), { pending: 0, conflicts: 0 });
    assert.equal(replica.next(), null);
    assert.ok(!JSON.stringify(outgoing(replica)).includes(LOCAL_PATH));
    replica.restoreRecovery!(kept!.id, "remote", kept!.revision);
    assert.equal(text(), THEIRS);
    assert.ok(JSON.stringify(outgoing(replica)).includes(THEIRS), "what can be sent goes out again");
  });
}

function syncServer(spaceId: string, selection: { plugin_uuid: string; collection_id: string }) {
  const log: SyncEvent[] = [];
  const requests: { path: string; method: string; body: string }[] = [];
  const policy = { spaceId, revision: 1, selections: [selection] };
  return {
    log,
    requests,
    async fetch(input: unknown, init?: RequestInit): Promise<Response> {
      const url = new URL(String(input)), method = init?.method ?? "GET", body = typeof init?.body === "string" ? init.body : "";
      requests.push({ path: url.pathname, method, body });
      if (url.pathname === "/v1/round") return syncRoundResponse(policy, log.length);
      if (url.pathname === "/v1/policy") return Response.json(policy);
      if (url.pathname === "/v1/quota") return Response.json({ limitBytes: 100_000_000, usedBytes: 0 });
      if (url.pathname === "/v1/history/pin") {
        const parsed = JSON.parse(body) as { revision: number };
        return Response.json({ accepted: true, revision: parsed.revision });
      }
      if (url.pathname === "/v1/history/archive") return Response.json({ accepted: true, revision: log.length + 1 });
      if (url.pathname === "/v1/changes" && method === "POST") {
        const posted = JSON.parse(body) as { changes?: unknown[] };
        const receipts = (posted.changes ?? [posted]).map(change => {
          const { mutation } = change as { mutation: { key: string; operationId: string; base: number; value: unknown } };
          log.push({ ...mutation, revision: log.length + 1 });
          return { accepted: true, revision: log.length };
        });
        return Response.json(posted.changes ? { receipts } : receipts[0]);
      }
      if (url.pathname === "/v1/changes") {
        return Response.json({ events: log.slice(Number(url.searchParams.get("after"))), more: false });
      }
      throw new Error(`UNEXPECTED_ROUTE ${method} ${url.pathname}`);
    },
  };
}

for (const [name, collectionId] of [
  ["a person setting", "person_settings"],
  ["a judgment rule", "judgment_rules"],
  ["a blueprint draft", "blueprints"],
  ["a saved setup", "blueprints"],
  ["a home layout", "home_layouts"],
] as const) {
  test(`${name} with unsendable local content skips upload without sync_failures and uploads once cleaned`, async t => {
    const home = mkdtempSync(join(tmpdir(), `config-sync-skip-${collectionId}-`));
    const space = personalStorageSpace("https://auth.example.test", "work", "alice");
    ensureStorageSpace(home, space);
    const selection = { plugin_uuid: "5079f23d-b962-4eb2-bc95-a97949994d1c", collection_id: collectionId };
    const namespace = syncNamespace(selection);
    const owner = await owners[name]!(t, space.spaceId);
    const server = syncServer(space.spaceId, selection);
    const registration: SyncRegistration = {
      selection, title: name, content: createSyncJsonContent({ spaceId: space.spaceId, authorize: () => {} }),
      refresh: async () => {}, prepare: async () => {}, withReplica: run => run(owner.replica),
    };
    const client = new PersonalSync({
      home, spaceId: space.spaceId, endpoint: "https://sync.example.test", fetch: server.fetch,
      authority: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => "synthetic-only" },
      registrations: [registration],
    });
    t.after(() => { client.close(); rmSync(home, { recursive: true, force: true }); });
    await client.save({ spaceId: space.spaceId, revision: 0, selections: [selection] });

    // Initial portable save syncs normally.
    await owner.write("First.");
    await client.run();
    assert.equal(server.log.length, 1);
    const key = server.log[0]!.key, sentValue = server.log[0]!.value;
    assert.deepEqual([client.status().error, client.status().progress.failures, client.status().progress.pending], [null, 0, 0]);

    // Unsendable local path meets remote edit -> choose remote -> restore local from recovery -> run() stays free of sync_failures.
    await owner.write(MINE);
    server.log.push({ revision: 2, base: 1, key, operationId: "laptop-2", value: owner.from(sentValue, THEIRS) });
    await client.run();
    assert.deepEqual(client.listConflicts(namespace).conflicts.map(item => item.key), [key]);
    const view = client.inspectConflict(namespace, key)!;
    assert.equal(view.local_unsendable, true);
    server.requests.length = 0;
    await client.resolve(namespace, key, "remote", view.revision, view.state);
    assert.equal(owner.text(), THEIRS);
    assert.deepEqual(server.requests.filter(request => request.path === "/v1/history/archive"), []);
    assert.ok(server.requests.every(request => !request.body.includes(LOCAL_PATH)));

    const [kept] = client.recoveries(namespace);
    assert.ok(JSON.stringify(client.inspectRecovery(namespace, kept!.id)!.local).includes(MINE));
    await client.restoreRecovery(namespace, kept!.id, "local", kept!.revision);
    assert.equal(owner.text(), MINE);
    await client.run();
    assert.equal(server.log.length, 2, "restored unsendable local copy never uploads");
    assert.deepEqual([client.status().error, client.status().progress.failures, client.status().progress.pending], [null, 0, 0]);
    assert.deepEqual(client.status().collections[0]!.failures, []);

    // Removing the local path lets the next sync round upload automatically without manual retry.
    await owner.write("Clean after restore.");
    await client.run();
    assert.equal(server.log.length, 3);
    assert.ok(JSON.stringify(server.log[2]!.value).includes("Clean after restore."));
    assert.deepEqual([client.status().error, client.status().progress.failures, client.status().progress.pending], [null, 0, 0]);

    // Keeping an unsendable suspected secret locally in a conflict also stays out of sync_failures and auto-uploads once cleaned.
    const secretText = "Call it with token: abcd1234.";
    await owner.write(secretText);
    server.log.push({ revision: 4, base: 3, key, operationId: "laptop-4", value: owner.from(sentValue, "Laptop v2.") });
    await client.run();
    const view2 = client.inspectConflict(namespace, key)!;
    assert.equal(view2.local_unsendable, true);
    await client.resolve(namespace, key, "local", view2.revision, view2.state);
    assert.equal(owner.text(), secretText);
    await client.run();
    assert.equal(server.log.length, 4);
    assert.ok(!JSON.stringify(server.log).includes("abcd1234"));
    assert.deepEqual([client.status().error, client.status().progress.failures, client.status().progress.pending], [null, 0, 0]);
    assert.deepEqual(client.status().collections[0]!.failures, []);

    await owner.write("Clean after keep.");
    await client.run();
    assert.equal(server.log.length, 5);
    assert.ok(JSON.stringify(server.log[4]!.value).includes("Clean after keep."));
    assert.deepEqual([client.status().error, client.status().progress.failures, client.status().progress.pending], [null, 0, 0]);
  });
}

test("personalConfigReplica canUpload checks full envelope byte budget and still uploads deletions of unportable rows", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const journal = personalConfigJournal("sample_cfg", "sample_cfg", row => `${row}.id`);
  db.exec(`CREATE TABLE sample_cfg (id TEXT PRIMARY KEY, body TEXT NOT NULL);\n${journal.schema}`);
  const maximumBytes = 120;
  const replica = personalConfigReplica(db, "sample_cfg", { spaceId: SPACE, authorize: () => {} }, {
    maximumBytes,
    key(id) { if (!id) throw new Error("invalid"); },
    read(id) {
      const row = db.prepare("SELECT body FROM sample_cfg WHERE id=?").get(id) as { body: string } | undefined;
      return row ? { body: row.body } : null;
    },
    readReceived(_id, data) { return data; },
    apply(id, data) {
      if (data === null) { db.prepare("DELETE FROM sample_cfg WHERE id=?").run(id); return; }
      db.prepare("INSERT INTO sample_cfg(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
        .run(id, String((data as { body: string }).body));
    },
  });

  // Seed retained envelope extras from another device.
  replica.receive({ revision: 1, base: 0, key: "k1", operationId: "remote-1",
    value: { future_envelope: "v2-metadata-tag", space_id: SPACE, data: { body: "short" } } });

  // `data` alone fits within `maximumBytes`, but `{ future_envelope, space_id, data }` exceeds `maximumBytes`.
  const nearLimit = "a".repeat(65);
  assert.equal(portableConfigProblem({ body: nearLimit }, maximumBytes), null, "data alone fits the budget");
  assert.equal(portableConfigProblem({ future_envelope: "v2-metadata-tag", space_id: SPACE, data: { body: nearLimit } }, maximumBytes), "too_large");
  db.prepare("UPDATE sample_cfg SET body=? WHERE id='k1'").run(nearLimit);
  assert.deepEqual(replica.counts(), { pending: 0, conflicts: 0 }, "envelope over budget is skipped by canUpload instead of throwing in next()");
  assert.equal(replica.next(), null);

  // Shortening `body` so the full envelope fits makes it upload immediately with retained envelope extras intact.
  db.prepare("UPDATE sample_cfg SET body=? WHERE id='k1'").run("fits");
  assert.equal(replica.counts().pending, 1);
  const sent = replica.next()!;
  assert.equal((sent.value as { future_envelope?: string; data: { body: string } }).future_envelope, "v2-metadata-tag");
  assert.equal((sent.value as { data: { body: string } }).data.body, "fits");
  replica.acknowledge(sent.key, sent.operationId, 2);

  // Writing an unportable path skips upload, and deleting that local row still uploads the deletion (`null`).
  db.prepare("UPDATE sample_cfg SET body=? WHERE id='k1'").run(MINE);
  assert.deepEqual(replica.counts(), { pending: 0, conflicts: 0 });
  assert.equal(replica.next(), null);
  db.prepare("DELETE FROM sample_cfg WHERE id='k1'").run();
  assert.equal(replica.counts().pending, 1);
  const deletion = replica.next()!;
  assert.equal(deletion.key, "k1");
  assert.equal(deletion.value, null);
});

test("choosing the other device's copy puts no copy of the unsendable one in the cloud's history", async t => {
  const home = mkdtempSync(join(tmpdir(), "config-conflict-client-")), space = personalStorageSpace("https://auth.example.test", "work", "alice");
  ensureStorageSpace(home, space);
  const selection = { plugin_uuid: "5079f23d-b962-4eb2-bc95-a97949994d1c", collection_id: "prompt_overrides" }, namespace = syncNamespace(selection);
  const { register, replica, write, theirs } = prompts(t, space.spaceId);
  const registration: SyncRegistration = { selection, title: "Prompts", content: createSyncJsonContent({ spaceId: space.spaceId, authorize: () => {} }),
    refresh: async () => {}, prepare: async () => {}, withReplica: run => run(replica) };
  const requests: { path: string; body: string }[] = [];
  let head = 0, selected = true;
  const client = new PersonalSync({ home, spaceId: space.spaceId, endpoint: "https://sync.example.test",
    authority: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => "synthetic-only" }, registrations: [registration],
    fetch: async (input, init) => {
      const url = new URL(String(input)), body = typeof init?.body === "string" ? init.body : "";
      requests.push({ path: url.pathname, body });
      const policy = { spaceId: space.spaceId, revision: selected ? 1 : 2, selections: selected ? [selection] : [] };
      if (url.pathname === "/v1/round") return syncRoundResponse(policy, head);
      if (url.pathname === "/v1/policy") return Response.json(policy);
      if (url.pathname === "/v1/history/pin") return Response.json({ accepted: true, revision: head });
      if (url.pathname === "/v1/history/archive") return Response.json({ accepted: true, revision: head + 1 });
      throw new Error("UNEXPECTED_ROUTE " + url.pathname);
    } });
  t.after(() => { client.close(); rmSync(home, { recursive: true, force: true }); });
  await client.save({ spaceId: space.spaceId, revision: 0, selections: [selection] });

  const resolveAgainst = async (mine: string, revision: number) => {
    write(mine);
    head = revision;
    replica.receive({ revision, base: revision - 1, key: PROMPT_KEY, operationId: `laptop-${revision}`, value: theirs(`${THEIRS} ${revision}`) });
    const view = client.inspectConflict(namespace, PROMPT_KEY)!;
    assert.equal(view.local_unsendable === true, mine === MINE);
    requests.length = 0;
    await client.resolve(namespace, PROMPT_KEY, "remote", view.revision, view.state);
    assert.equal(register.edit(PROMPT_KEY)?.body, `${THEIRS} ${revision}`);
    return requests.filter(request => request.path === "/v1/history/archive");
  };
  const archived = await resolveAgainst("A copy that may leave.", 1);
  assert.equal(archived.length, 1);
  assert.ok(archived[0]!.body.includes("A copy that may leave."), "a sendable copy is preserved in the cloud as before");
  assert.deepEqual(await resolveAgainst(MINE, 2), []);
  assert.ok(requests.every(request => !request.body.includes(LOCAL_PATH)));
  assert.ok(client.recoveries(namespace).length >= 2);

  const local = "Leave this change on this device.";
  write(local);
  replica.receive({ revision: 3, base: 2, key: PROMPT_KEY, operationId: "laptop-3", value: theirs("New copy") });
  const inspected = client.inspectConflict(namespace, PROMPT_KEY)!;
  assert.equal(inspected.local_unsendable, undefined);
  selected = false;
  await client.save({ spaceId: space.spaceId, revision: 1, selections: [] });
  requests.length = 0;
  await assert.rejects(client.resolve(namespace, PROMPT_KEY, "remote", inspected.revision, inspected.state), syncRefusal("sync.collection_disabled"));
  assert.deepEqual(requests, []);
  assert.equal(register.edit(PROMPT_KEY)?.body, local);
  assert.equal(replica.inspectConflict!(PROMPT_KEY)?.state, inspected.state);
});

test("C-02 a page a person made here keeps its code's slashes and a drawing its thousands of points; a path into this computer and a credential still stay", () => {
  const page = (js: string) => ({ html: '<a href="/list/1">x</a>', css: "a { background: url(/a/b.png) }", js });
  assert.equal(portableConfigProblem(page("const half = 4 / 2, r = /a\\/b/;"), undefined, "authored"), null);
  assert.equal(portableConfigProblem({ points: Array.from({ length: 60_000 }, (_, at) => at) }, undefined, "authored"), null);
  for (const local of ["open('/Users/someone/notes.txt')", "fetch('file:///etc/hosts')", "at = '~/secret'", "dir = \"/home/someone/x\""]) assert.equal(portableConfigProblem(page(local), undefined, "authored"), "path", local);
  assert.equal(portableConfigProblem(page('const api_key = "sk-ant-REDACTED";'), undefined, "authored"), "secret");
  assert.equal(portableConfigProblem(page(""), undefined), "path", "a setting is judged as before");
});
