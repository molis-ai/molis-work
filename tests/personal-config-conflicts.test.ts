import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { SyncReplicaAdapter, SyncEvent, SyncMutation } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { createFunctionsService, FUNCTIONS_HOME_TABLES, judgmentConfigReplica } from "@molis-ai/molis-work-module-judgment-rules";
import { PersonalSync, syncNamespace, type SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncJsonContent } from "@molis-ai/molis-work-plugin-sdk";
import { blueprintConfigReplica, BLUEPRINTS_HOME_TABLES } from "@molis-ai/molis-work-service-blueprints";
import { PROMPT_TABLES_SQL, PromptRegister, promptEditsReplica } from "@molis-ai/molis-work-service-prompts";
import { HOME_LAYOUT_JOURNAL, HOME_LAYOUTS_SCHEMA_SQL, homeLayoutJournal, homeLayoutOwner, SURFACE_CONFIG_JOURNAL,
  SURFACE_CORRECTIONS_SCHEMA_SQL, surfaceConfigJournal, surfaceConfigOwner } from "@molis-ai/molis-work-service-surfaces";
import { ensureStorageSpace, openHomeBlockDatabase, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { personalConfigJournal, personalConfigReplica } from "@molis-ai/molis-work-sync-journal";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { syncRoundResponse } from "./fixtures/sync-round.js";

// A device keeps what its person wrote even where it may not send it (C-02 export check). When another device changed the same record,
// the person must still see both copies and pick either one, and the copy that may not leave must stay on this device.

const ACTOR = LOCAL_PERSON_ACTOR_ID, SPACE = "space";
const LOCAL_PATH = "~/x/notes.md", MINE = `Read ${LOCAL_PATH} first.`, THEIRS = "From the laptop.";
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

/** Everything `next` would send from this device, passing over what it refuses. */
function outgoing(replica: SyncReplicaAdapter): SyncMutation[] {
  const sent: SyncMutation[] = [], seen: string[] = [];
  for (;;) {
    try {
      const mutation = replica.next({ excludeKeys: seen });
      if (!mutation) return sent;
      sent.push(mutation);
      seen.push(mutation.key);
    } catch (error) {
      const key = (error as { details?: { sync_key?: string } }).details?.sync_key;
      if (!key) throw error;
      seen.push(key);
    }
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

const owners: Record<string, (t: TestContext) => Promise<Owner> | Owner> = {
  "a prompt edit"(t) {
    const { register, replica, write, theirs } = prompts(t);
    return { replica, write, text: () => register.edit(PROMPT_KEY)?.body, from: (_sent, text) => theirs(text) };
  },
  "a blueprint draft"(t) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec(BLUEPRINTS_HOME_TABLES.schema);
    const words = { literal: "Planning" };
    const blueprint = (title: string) => ({ title: { literal: title }, purpose: { audience: words, work: words, inputs: words, outputs: words, first_result: words },
      parts: [{ part_id: "note", layer: "personal", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
      steps: [{ step_id: "next", title: words, part_ids: ["note"] }],
      example_task: { title: words, input: words, step_ids: ["next"], result: { part_id: "note", location: words } } });
    return {
      replica: blueprintConfigReplica(db, ACTOR, SPACE, () => {}),
      write: text => db.prepare(`INSERT INTO blueprint_drafts(draft_id,actor_id,project_id,revision,locale,blueprint_json) VALUES('draft',?,NULL,1,'en',?)
        ON CONFLICT(draft_id) DO UPDATE SET revision=revision+1,blueprint_json=excluded.blueprint_json`).run(ACTOR, JSON.stringify(blueprint(text))),
      text: () => JSON.parse(String(db.prepare("SELECT blueprint_json FROM blueprint_drafts").get()!.blueprint_json)).title.literal,
      from: (_sent, text) => ({ space_id: SPACE, data: { locale: "en", blueprint: blueprint(text) } }),
    };
  },
  "a judgment rule"(t) {
    const home = mkdtempSync(join(tmpdir(), "config-conflict-rule-"));
    const functions = createFunctionsService({ home, credential: () => null });
    const db = openHomeBlockDatabase(home, FUNCTIONS_HOME_TABLES);
    t.after(() => { db.close(); functions.close(); rmSync(home, { recursive: true, force: true }); });
    const rule = functions.createChoice({ name: "Rule", function_key: "personal_rule" });
    return {
      replica: judgmentConfigReplica(db, SPACE, () => {}),
      write: text => functions.update(rule.id, { instructions: text }),
      text: () => functions.requireOwn(rule.id).instructions,
      from: (sent, text) => ({ space_id: SPACE, data: { ...(sent as { data: object }).data, instructions: text } }),
    };
  },
  "a home layout"(t) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const journal = homeLayoutJournal({ id: "'project'", exists: "1=1" });
    db.exec(HOME_LAYOUTS_SCHEMA_SQL + personalConfigJournal(HOME_LAYOUT_JOURNAL, journal.table, journal.key, journal.eligible).schema);
    const layout = (body: string) => ({ blocks: [{ kind: "text", block_id: "week", title: "Week", body }] });
    return {
      replica: personalConfigReplica(db as unknown as ReplicaDatabase, HOME_LAYOUT_JOURNAL, { spaceId: SPACE, authorize: () => {} },
        homeLayoutOwner(db as unknown as ReplicaDatabase, "project", ACTOR)),
      write: text => db.prepare(`INSERT INTO home_layouts (actor_id,layout_json,previous_json,updated_at) VALUES (?,?,NULL,'2026-12-11T00:00:00Z')
        ON CONFLICT(actor_id) DO UPDATE SET layout_json=excluded.layout_json`).run(ACTOR, JSON.stringify(layout(text))),
      text: () => JSON.parse(String(db.prepare("SELECT layout_json FROM home_layouts").get()!.layout_json)).blocks[0].body,
      from: (_sent, text) => ({ space_id: SPACE, data: { layout: layout(text), updated_at: "2026-12-11T01:00:00Z" } }),
    };
  },
  "a pinned presentation"(t) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const journal = surfaceConfigJournal({ id: "'project'", exists: "1=1" });
    db.exec(SURFACE_CORRECTIONS_SCHEMA_SQL + personalConfigJournal(SURFACE_CONFIG_JOURNAL, journal.table, journal.key, journal.eligible).schema);
    const row = (subject_id: string) => ({ slot_key: JSON.stringify(["home", null, null]), subject_kind: "file", subject_id, correction: "pin",
      form: null, position: 0, revision: 1, recorded_at: "2026-12-11T00:00:00Z" });
    return {
      replica: personalConfigReplica(db as unknown as ReplicaDatabase, SURFACE_CONFIG_JOURNAL, { spaceId: SPACE, authorize: () => {} },
        surfaceConfigOwner(db as unknown as ReplicaDatabase, "project", ACTOR)),
      write(text) {
        const next = row(text);
        db.prepare("DELETE FROM surface_corrections").run();
        db.prepare("INSERT INTO surface_corrections (actor_id,slot_key,subject_kind,subject_id,correction,form,position,revision,recorded_at) VALUES (?,?,?,?,?,?,?,?,?)")
          .run(ACTOR, next.slot_key, next.subject_kind, next.subject_id, next.correction, next.form, next.position, next.revision, next.recorded_at);
      },
      text: () => db.prepare("SELECT subject_id FROM surface_corrections").get()?.subject_id as string | undefined,
      from: (_sent, text) => ({ space_id: SPACE, data: [row(text)] }),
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
    assert.ok(!JSON.stringify(outgoing(replica)).includes(LOCAL_PATH), "bringing it back does not send it");
    // Restoring it saved the other device's words first; a change that can never be sent does not hold them back.
    const [before] = replica.recoveries!();
    replica.restoreRecovery!(before!.id, "local", before!.revision);
    assert.equal(text(), THEIRS);
  });

  test(`${name} that may not leave the device can be kept over another device's and is still not sent`, async t => {
    const { replica, key, text } = await conflicted(t, open);
    // Without the compared state, as a trusted owner resolves it.
    replica.resolve(key, "local", 2);
    assert.equal(text(), MINE);
    assert.deepEqual(replica.conflicts(), []);
    const [kept] = replica.recoveries!();
    assert.ok(JSON.stringify(replica.inspectRecovery!(kept!.id)!.remote).includes(THEIRS));
    assert.ok(!JSON.stringify(outgoing(replica)).includes(LOCAL_PATH));
    replica.restoreRecovery!(kept!.id, "remote", kept!.revision);
    assert.equal(text(), THEIRS);
    assert.ok(JSON.stringify(outgoing(replica)).includes(THEIRS), "what can be sent goes out again");
  });
}

test("choosing the other device's copy puts no copy of the unsendable one in the cloud's history", async t => {
  const home = mkdtempSync(join(tmpdir(), "config-conflict-client-")), space = personalStorageSpace("https://auth.example.test", "work", "alice");
  ensureStorageSpace(home, space);
  const selection = { plugin_uuid: "5079f23d-b962-4eb2-bc95-a97949994d1c", collection_id: "prompt_overrides" }, namespace = syncNamespace(selection);
  const { register, replica, write, theirs } = prompts(t, space.spaceId);
  const registration: SyncRegistration = { selection, title: "Prompts", content: createSyncJsonContent({ spaceId: space.spaceId, authorize: () => {} }),
    refresh: async () => {}, prepare: async () => {}, withReplica: run => run(replica) };
  const requests: { path: string; body: string }[] = [];
  let head = 0;
  const client = new PersonalSync({ home, spaceId: space.spaceId, endpoint: "https://sync.example.test",
    authority: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => "synthetic-only" }, registrations: [registration],
    fetch: async (input, init) => {
      const url = new URL(String(input)), body = typeof init?.body === "string" ? init.body : "";
      requests.push({ path: url.pathname, body });
      const policy = { spaceId: space.spaceId, revision: 1, selections: [selection] };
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
});
