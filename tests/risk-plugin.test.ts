import { requestsOver } from "./fixtures/plugin-requests.js";
import { feedContentActions, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { publishingProject } from "./fixtures/published-object.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageTextScript } from "./fixtures/page-text.js";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, pluginSyncNamespace } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, bindActionClient, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionExecutionContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionSubjectOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDatabase, PluginDatabaseTransaction, PluginSqlRow, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { RISK_PLUGIN_ID, RISK_READ, RISK_WRITE, createRiskPlugin, riskActions, riskPresentationActions, riskReviewActions, riskSearchActions, toRiskReview, type RiskRecord, type RiskReview, type RiskStatusSet } from "@molis-ai/molis-work-plugin-risk";
import { SEARCH_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/search";
import { weekly } from "./fixtures/schedule-bench.js";
import { SCHEDULE_PLUGIN_ID, scheduleActions, scheduleManifest, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { undoInput } from "./fixtures/declared-undo.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { syncOwnerPair } from "./fixtures/runtime-personal-sync.js";

const ref = (definition: { capability_id: string }) => ({ capability_id: definition.capability_id });
const code = async (operation: Promise<unknown>) => { try { await operation; return "accepted"; } catch (error) { return error instanceof ActionError ? error.code : String(error); } };
/** A refusal's code and the words it names for the person, so a test checks which sentence they read without its wording. */
const refusal = async (operation: Promise<unknown>) => { try { await operation; return ["accepted"]; } catch (error) { return error instanceof ActionError ? [error.code, error.text_key] : [String(error)]; } };

test("AC-M1-01 Risk replicates first delivery, edits, conflicts and tombstones across personal Homes", { timeout: 90_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, ["risk"].map(builtinPluginUuid), 2);
  const call = (device: typeof source, definition: Parameters<typeof ref>[0], input: unknown, index = 0) => device.actions(index).invoke(
    { ...person(RISK_WRITE, device.project(index).project_id), actor_id: owner }, ref(definition), input) as Promise<{ risk: RiskRecord; events: unknown[]; links: unknown[] }>;
  const made = (await call(source, riskActions.create, { title: "Delivery risk", statement: "Schedule slips", impact: "high", likelihood: "low" })).risk;
  const linked = (await call(source, riskActions.create, { title: "Dependency", statement: "Other vendor", impact: "low", likelihood: "low" })).risk;
  const fields = { risk_id: made.risk_id };
  await call(source, riskActions.addNote, { ...fields, text: "Original note" });
  const subject = { kind: "risk", id: linked.risk_id };
  await call(source, riskActions.addLink, { ...fields, subject });
  const a = await source.bind(RISK_PLUGIN_ID, "risks"), b = await target.bind(RISK_PLUGIN_ID, "risks");
  const projectId = source.project().project_id;
  const linkedKey = JSON.stringify([projectId, JSON.stringify([projectId, "risk", linked.risk_id])]);
  const next = () => {
    const pending = a.withReplica(replica => replica.next({ excludeKeys: [linkedKey] }));
    assert.ok(pending);
    assert.equal(JSON.parse(pending.key)[0], projectId);
    return pending;
  };
  const transfer = async (mutation: ReturnType<typeof next>, revision: number) => {
    const packed = a.content!.encode(mutation.key, mutation.value);
    const value = await b.content!.decode(mutation.key, packed.value, async ref => packed.blobs.find(blob => blob.digest === ref.digest)!.bytes);
    const event = { ...mutation, value, revision };
    await b.prepare(event);
    b.withReplica(replica => replica.receive(event));
    a.withReplica(replica => replica.acknowledge(mutation.key, mutation.operationId, revision));
  };
  const initial = next();
  await transfer(initial, 1);
  const first = await call(target, riskActions.get, fields);
  assert.equal(first.risk.title, "Delivery risk");
  assert.deepEqual(first.events.map(event => (event as { kind: string }).kind), ["linked", "note", "created"]);
  assert.deepEqual(first.events, (await call(source, riskActions.get, fields)).events);
  assert.deepEqual(first.links.map(link => (link as { subject: unknown }).subject), [subject]);
  assert.equal(b.withReplica(replica => replica.next()), null);
  const update = (device: typeof source, title: string) => call(device, riskActions.update, { ...fields, title });
  await call(source, riskActions.setStatus, { ...fields, status: "mitigating" });
  await transfer(next(), 2);
  const imported = (await call(target, riskActions.get, fields)).risk;
  assert.equal(imported.status, "mitigating");
  await update(target, "Local choice");
  await update(source, "Remote choice");
  await transfer(next(), 3);
  const conflict = b.withReplica(replica => replica.inspectConflict!(initial.key));
  assert.ok(conflict);
  assert.match(JSON.stringify(conflict.local), /Local choice/);
  assert.match(JSON.stringify(conflict.remote), /Remote choice/);
  b.withReplica(replica => replica.resolve(initial.key, "remote", conflict.revision, conflict.state));
  const settled = await call(target, riskActions.get, fields);
  assert.equal(settled.risk.title, "Remote choice");

  const remote = structuredClone(conflict.remote) as { value: { item: { project_id?: string; status: string; title: string }; events: unknown[] } };
  const receive = (value: unknown, revision: number, expected: Parameters<typeof assert.throws>[1]) => b.withReplica(replica => {
    replica.receive({ ...initial, value, base: 3, operationId: `bad-${revision}`, revision });
    const refused = replica.inspectConflict!(initial.key);
    assert.ok(refused);
    assert.throws(() => replica.resolve(initial.key, "remote", refused.revision, refused.state), expected);
  });
  // The partition comes from the library the row lands in; an item that names one carries a column the wire format does not have.
  const wrongProject = structuredClone(remote);
  wrongProject.value.item.project_id = source.project(1).project_id;
  receive(wrongProject, 4, { code: "risk.invalid" });
  const badField = structuredClone(remote);
  badField.value.item.status = "running";
  receive(badField, 5, { code: "risk.invalid" });
  const duplicateEvent = structuredClone(remote);
  duplicateEvent.value.item.title = "This update must roll back";
  duplicateEvent.value.events.push(duplicateEvent.value.events[0]);
  receive(duplicateEvent, 6, { code: "ERR_SQLITE_ERROR", message: /UNIQUE constraint failed: risk_events\.event_id/ });
  assert.deepEqual(await call(target, riskActions.get, fields), settled, "failed writes preserve the item and history");
  assert.equal(b.withReplica(replica => replica.counts()).pending, 0, "the rolled-back write never queues a change");
  assert.equal(await code(call(target, riskActions.get, { risk_id: made.risk_id }, 1)), "risk.not_found");

  // Risk keeps its own library in each project's partition: the project library has no risk table, and the other project's
  // library does not see this one's rows.
  const main = openSqliteConnection(source.project().database_path);
  try { assert.equal(main.prepare<[], { n: number }>("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'risk_items'").get()?.n, 0, "the project library keeps no risk table"); } finally { main.close(); }
  const other = openPartitionLibraryDatabase(source.home, source.project(1).project_id, RISK_PLUGIN_ID);
  try { assert.equal(other.prepare<[], { n: number }>("SELECT COUNT(*) n FROM risk_items").get()?.n, 0, "another project's Risk library holds none of this project's risks"); } finally { other.close(); }
  const db = openPartitionLibraryDatabase(source.home, projectId, RISK_PLUGIN_ID);
  try { db.prepare("DELETE FROM risk_items WHERE risk_id = ?").run(made.risk_id); } finally { db.close(); }
  const deletion = next();
  assert.equal(deletion.value, null);
  await transfer(deletion, 7);
  const tombstone = b.withReplica(replica => replica.inspectConflict!(deletion.key));
  assert.ok(tombstone, "a new event does not silently discard an unresolved conflict");
  assert.equal(tombstone.remote, null);
  b.withReplica(replica => replica.resolve(deletion.key, "remote", tombstone.revision, tombstone.state));
  assert.equal(await code(call(target, riskActions.get, fields)), "risk.not_found");
});

test("Decision 105: Risk keeps unknown extra fields on envelope, item, links, events and detail_json across round-trip, conflicts and deletion", { timeout: 90_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, ["risk"].map(builtinPluginUuid), 1);
  const projectId = source.project().project_id;
  const call = (device: typeof source, definition: Parameters<typeof ref>[0], input: unknown) => device.actions(0).invoke(
    { ...person(RISK_WRITE, projectId), actor_id: owner }, ref(definition), input) as Promise<{ risk: RiskRecord; events: Array<{ event_id: string }>; links: unknown[] }>;
  const made = (await call(source, riskActions.create, { title: "Forward Risk", statement: "Keep unknown fields", impact: "high", likelihood: "low" })).risk;
  const linked = (await call(source, riskActions.create, { title: "Linked Risk", statement: "Ref", impact: "low", likelihood: "low" })).risk;
  const fields = { risk_id: made.risk_id };
  await call(source, riskActions.addNote, { ...fields, text: "Initial note" });
  await call(source, riskActions.addLink, { ...fields, subject: { kind: "risk", id: linked.risk_id } });

  const a = await source.bind(RISK_PLUGIN_ID, "risks"), b = await target.bind(RISK_PLUGIN_ID, "risks");
  const linkedKey = JSON.stringify([projectId, JSON.stringify([projectId, "risk", linked.risk_id])]);
  const initial = a.withReplica(replica => replica.next({ excludeKeys: [linkedKey] }));
  assert.ok(initial);

  type RuntimeEnvelope<T> = { sync_runtime: 1; spaceId: string; projectId: string; value: T };
  type RiskWire = {
    spaceId: string;
    item: Record<string, unknown>;
    links: Record<string, unknown>[];
    events: Record<string, unknown>[];
  } & Record<string, unknown>;
  const unwrap = (value: unknown) => JSON.parse(JSON.stringify(value)) as RuntimeEnvelope<RiskWire>;
  const outer = unwrap(initial.value);
  const base = outer.value;
  const rawItem = JSON.stringify(base.item).slice(1);
  const enriched = JSON.parse(JSON.stringify({
    ...base,
    envelope_tag: "risk-v2",
    item: "@",
    links: base.links.map(row => ({ ...row, link_meta: "kept-link" })),
    events: base.events.map(row => {
      const detail = JSON.parse(String(row.detail_json)) as Record<string, unknown>;
      detail.future_detail = "kept-detail";
      return { ...row, detail_json: JSON.stringify(detail), event_meta: "kept-event" };
    }),
  }).replace('"item":"@"', `"item":{"future_score":9,"__proto__":{"polluted":true},${rawItem}`)) as RiskWire;

  const firstEvent = { ...initial, value: { ...outer, value: enriched }, revision: 1 };
  a.withReplica(replica => replica.acknowledge(initial.key, initial.operationId, 1));
  await b.prepare(firstEvent);
  b.withReplica(replica => replica.receive(firstEvent));
  assert.deepEqual(b.withReplica(replica => replica.conflicts()), []);
  assert.equal(({} as Record<string, unknown>).polluted, undefined, "__proto__ stays data, never a prototype");

  await call(target, riskActions.update, { ...fields, title: "Target updated" });
  const up = b.withReplica(replica => replica.next());
  assert.ok(up);
  const upOuter = unwrap(up.value);
  const sent = upOuter.value;
  assert.equal(sent.envelope_tag, "risk-v2");
  assert.equal(sent.item.title, "Target updated");
  assert.equal(sent.item.future_score, 9);
  assert.equal(Object.getOwnPropertyDescriptor(sent.item, "__proto__"), undefined, "ExtensionHost marshal decode does not retain __proto__ as an own property");
  assert.equal(sent.links[0]!.link_meta, "kept-link");
  for (const original of base.events) {
    const matched = sent.events.find(row => row.event_id === original.event_id);
    assert.ok(matched, `original event ${String(original.event_id)} preserved`);
    assert.equal(matched.event_meta, "kept-event");
    assert.equal((JSON.parse(String(matched.detail_json)) as Record<string, unknown>).future_detail, "kept-detail");
  }

  // Acknowledge target's outbound edit before testing conflict and remote deletion on target.
  b.withReplica(replica => replica.acknowledge(up.key, up.operationId, 2));

  // Held conflict keeps unknown fields via readReceived and restores them when remote wins.
  await call(source, riskActions.update, { ...fields, title: "Source conflict" });
  const conflictVal = structuredClone(sent);
  conflictVal.item.title = "Remote wins";
  conflictVal.item.future_score = 11;
  const conflictEvent = { ...up, operationId: "risk-conflict-extra", revision: 3, value: { ...upOuter, value: conflictVal } };
  await a.prepare(conflictEvent);
  a.withReplica(replica => replica.receive(conflictEvent));
  const conflict = a.withReplica(replica => replica.inspectConflict!(initial.key));
  assert.ok(conflict);
  a.withReplica(replica => replica.resolve(initial.key, "remote", conflict.revision, conflict.state));
  await call(source, riskActions.update, { ...fields, statement: "After resolve" });
  const after = unwrap(a.withReplica(replica => replica.next({ excludeKeys: [linkedKey] }))!.value).value;
  assert.equal(after.item.title, "Remote wins");
  assert.equal(after.item.future_score, 11);
  assert.equal(after.envelope_tag, "risk-v2");

  // Remote deletion clears kept extras cleanly.
  const extrasTable = `${pluginSyncNamespace(createRiskPlugin().manifest, "risks")}_replica_extras`;
  const db = openPartitionLibraryDatabase(target.home, projectId, RISK_PLUGIN_ID);
  try {
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 1);
    const delEvent = { ...initial, operationId: "risk-delete-extra", revision: 4, value: null };
    await b.prepare(delEvent);
    b.withReplica(replica => replica.receive(delEvent));
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 0);
  } finally { db.close(); }
});

async function fixture(t: Parameters<typeof serveHomeRuntime>[0]) {
  const f = await serveHomeRuntime(t), { host } = f;
  const here = await f.project("风险项目");
  // A new project does not carry Risk; the person adds it in the project's plugin settings.
  const index = await f.request("/api/settings/project-plugins");
  const { projects } = await index.json() as { projects: Array<{ project_id: string; revision: string }> };
  const revision = projects.find(row => row.project_id === here.project_id)!.revision;
  const added = await f.request(`/api/settings/projects/${encodeURIComponent(here.project_id)}/plugins`, { method: "POST", body: { plugin_id: builtinPluginUuid("risk"), expected_revision: revision } });
  assert.equal(added.status, 200, await added.clone().text());
  const client = host.actionClient(here.reference);
  const caller: ActionCallContext = person([...RISK_WRITE], here.project_id);
  const call = <O>(definition: { capability_id: string }, input: unknown, who: ActionCallContext = caller) => client.invoke(who, ref(definition), input) as Promise<O>;
  return { here, call, caller, client, host };
}

test("RISK-01 RISK-02 a risk is recorded, read back with its history, changed with the last save winning, and closed", { timeout: 60_000 }, async t => {
  const { call } = await fixture(t);
  const { risk } = await call<{ risk: RiskRecord }>(riskActions.create, { title: " 供应商延期 ", statement: "交付可能晚两周", impact: "high", likelihood: "medium", owner_name: "小李" });
  assert.equal(risk.title, "供应商延期");
  assert.equal(risk.status, "open");
  assert.equal(risk.revision, 1);
  assert.equal(risk.treatment, "");
  const updated = await call<{ risk: RiskRecord }>(riskActions.update, { risk_id: risk.risk_id, treatment: "覆盖" });
  assert.equal(updated.risk.revision, 2);
  // On this machine the last save wins (spec slimming §5.8): nothing is compared, the later save replaces the earlier one.
  const later = await call<{ risk: RiskRecord }>(riskActions.update, { risk_id: risk.risk_id, treatment: "找备选供应商" });
  assert.equal(later.risk.treatment, "找备选供应商");
  assert.equal(later.risk.revision, 3);
  // No length of the risk's own words is capped (spec slimming §5.4): a statement past the old 8,000 characters is stored as written.
  const long = "很".repeat(8_001);
  assert.equal((await call<{ risk: RiskRecord }>(riskActions.update, { risk_id: risk.risk_id, statement: long })).risk.statement, long);
  await call(riskActions.addNote, { risk_id: risk.risk_id, text: "已联系备选" });
  const closed = await call<{ risk: RiskRecord }>(riskActions.setStatus, { risk_id: risk.risk_id, status: "closed", note: "已按期交付" });
  assert.equal(closed.risk.status, "closed");
  assert.ok(closed.risk.closed_at);
  assert.deepEqual(await refusal(call(riskActions.update, { risk_id: risk.risk_id, title: "改" })), ["risk.closed", "risk.error.closed"]);
  assert.deepEqual(await refusal(call(riskActions.addNote, { risk_id: risk.risk_id, text: "关掉之后又写一笔" })), ["risk.closed", "risk.error.closed"],
    "a closed risk is read-only for notes too");
  const read = await call<{ events: Array<{ kind: string; detail: Record<string, unknown> }> }>(riskActions.get, { risk_id: risk.risk_id });
  assert.deepEqual(read.events.map(event => event.kind), ["status", "note", "updated", "updated", "updated", "created"]);
  assert.deepEqual(read.events[0]!.detail, { status: "closed", previous_status: "open", text: "已按期交付" }, "values and the person's words, no translated sentence");
  assert.deepEqual(read.events.slice(2, 5).map(event => event.detail), [{ fields: ["statement"] }, { fields: ["treatment"] }, { fields: ["treatment"] }]);
  assert.deepEqual(await refusal(call(riskActions.get, { risk_id: "risk-missing" })), ["risk.not_found", "risk.error.not-found"]);
});

test("a risk's changes are taken back by the undo each declares, and never over a later one", { timeout: 60_000 }, async t => {
  const { call } = await fixture(t);
  type Detail = { risk: RiskRecord; links: Array<{ subject: unknown }>; events: Array<{ kind: string }> };
  const add = (title: string) => call<{ risk: RiskRecord }>(riskActions.create, { title, statement: "s", impact: "high", likelihood: "low" });
  const made = await add("甲"), other = await add("乙"), { risk_id } = made.risk, subject = { kind: "risk", id: other.risk.risk_id };
  const read = () => call<Detail>(riskActions.get, { risk_id });
  // Fields: only those the update changed go back; another field changed since stays.
  const edit = await call(riskActions.update, { risk_id, title: "改名", treatment: "找备选" }) as never;
  await call(riskActions.update, { risk_id, owner_name: "小李" });
  await call(riskActions.restore, undoInput(riskActions.update, riskActions.restore, edit));
  const { risk } = await read();
  assert.deepEqual([risk.title, risk.treatment, risk.owner_name], ["甲", "", "小李"]);
  const later = await call(riskActions.update, { risk_id, title: "再改" }) as never;
  await call(riskActions.update, { risk_id, title: "最后一次" });
  assert.deepEqual(await refusal(call(riskActions.restore, undoInput(riskActions.update, riskActions.restore, later))), ["risk.changed", "risk.error.undo-changed"]);
  // A link made and one taken off; a link made again since is not the one to take back.
  const linked = await call(riskActions.addLink, { risk_id, subject }) as never, unlink = undoInput(riskActions.addLink, riskActions.removeLink, linked);
  const removed = await call(riskActions.removeLink, unlink) as never;
  assert.deepEqual((await read()).links, []);
  await call(riskActions.addLink, undoInput(riskActions.removeLink, riskActions.addLink, removed));
  assert.deepEqual((await read()).links.map(link => link.subject), [subject]);
  assert.equal(await code(call(riskActions.removeLink, unlink)), "risk.changed");
  // A note, once.
  const note = undoInput(riskActions.addNote, riskActions.discardNote, await call(riskActions.addNote, { risk_id, text: "记一笔" }) as never);
  await call(riskActions.discardNote, note);
  assert.equal((await read()).events.some(event => event.kind === "note"), false);
  assert.equal(await code(call(riskActions.discardNote, note)), "risk.undo_missing");
  // The risk itself: gone while untouched, kept once changed.
  await call(riskActions.discard, undoInput(riskActions.create, riskActions.discard, other as never));
  assert.equal(await code(call(riskActions.get, { risk_id: other.risk.risk_id })), "risk.not_found");
  assert.equal(await code(call(riskActions.discard, undoInput(riskActions.create, riskActions.discard, made as never))), "risk.changed");
});

test("RISK-02 the overview lists open risks by default, filters, and pages by cursor", { timeout: 60_000 }, async t => {
  const { call, caller } = await fixture(t);
  const made: RiskRecord[] = [];
  for (const [title, impact] of [["一", "high"], ["二", "low"], ["三", "high"]] as const) {
    made.push((await call<{ risk: RiskRecord }>(riskActions.create, { title, statement: "s", impact, likelihood: "low", owner_name: title === "二" ? "小王" : null })).risk);
  }
  await call(riskActions.setStatus, { risk_id: made[1]!.risk_id, status: "closed" });
  type Page = { items: Array<RiskRecord & { links: unknown[] }>; owners: string[]; next_cursor: string | null };
  const open = await call<Page>(riskActions.list, {});
  assert.deepEqual(open.items.map(risk => risk.title).sort(), ["一", "三"]);
  assert.deepEqual(open.owners, ["小王"]);
  assert.deepEqual((await call<Page>(riskActions.list, { status: "closed" })).items.map(risk => risk.title), ["二"]);
  assert.equal((await call<Page>(riskActions.list, { status: "all", impact: "high" })).items.length, 2);
  const first = await call<Page>(riskActions.list, { status: "all", page_size: 2 });
  assert.equal(first.items.length, 2);
  assert.ok(first.next_cursor);
  assert.equal(await code(call(riskActions.list, { status: "closed", cursor: first.next_cursor })), "risk.invalid");
  assert.equal(await code(call(riskActions.list, { status: "all", cursor: first.next_cursor }, { ...caller, audit_actor_id: "other-reader" })), "risk.invalid");
  const second = await call<Page>(riskActions.list, { status: "all", page_size: 2, cursor: first.next_cursor });
  assert.equal(second.items.length, 1);
  assert.equal(second.next_cursor, null);
  assert.deepEqual(new Set([...first.items, ...second.items].map(risk => risk.title)), new Set(["一", "二", "三"]));
  assert.deepEqual((await call<Page>(riskActions.list, { keyword: "一" })).items.map(risk => risk.title), ["一"]);
  assert.deepEqual((await call<Page>(riskActions.list, { keyword: "找不到" })).items, []);
  assert.equal(await code(call(riskActions.list, { cursor: "not-a-cursor" })), "risk.invalid");
  assert.deepEqual((await call<Page>(riskActions.list, { cursor: null, page_size: 201 })).items, open.items);
  assert.equal(await code(call(riskActions.list, { page_size: 0 })), "actions.input_invalid");
});

test("BCDR-02 Risk keeps filters across overview pages and link pickers can select beyond eight hits", async t => {
  const home = await mkdtemp(join(tmpdir(), "risk-pages-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const reference = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "a" });
  const bound = bindActionClient(host.actionClient(reference), () => person([...RISK_WRITE, SEARCH_READ_PERMISSION], "a"));
  const expected: string[] = [];
  for (let i = 0; i < 10; i++) {
    const { risk } = await bound.invoke(riskActions.create, { title: `Deadline ${i}`, statement: "Dependency", impact: "high", likelihood: "low" });
    expected.push(risk.risk_id);
  }
  await bound.invoke(riskActions.create, { title: "Another risk", statement: "Other", impact: "low", likelihood: "low" });
  const list = await bound.invoke(riskActions.list, { impact: "high", page_size: 8 });
  assert.equal(list.items.length, 8);
  assert.ok(list.next_cursor);
  const end = await bound.invoke(riskActions.list, { impact: "high", cursor: list.next_cursor, page_size: 8 });
  assert.equal(end.next_cursor, null);
  assert.deepEqual([...list.items, ...end.items].map(row => row.risk_id).sort(), expected.toSorted());
  const query = { query: "Deadline", kinds: ["risk"], page_size: 8 };
  const first = await bound.invoke(riskActions.findLinks, query);
  assert.equal(first.items.length, 8);
  assert.ok(first.next_cursor);
  const rest = await bound.invoke(riskActions.findLinks, { ...query, cursor: first.next_cursor });
  assert.equal(rest.next_cursor, null);
  assert.deepEqual([...first.items, ...rest.items].map(item => item.id).sort(), expected.toSorted());
});

test("RISK-03 a risk links an object only through its owner's reader, and never itself", { timeout: 60_000 }, async t => {
  const { call } = await fixture(t);
  const a = (await call<{ risk: RiskRecord }>(riskActions.create, { title: "甲", statement: "s", impact: "medium", likelihood: "medium" })).risk;
  const b = (await call<{ risk: RiskRecord }>(riskActions.create, { title: "乙", statement: "s", impact: "low", likelihood: "low" })).risk;
  const linked = await call<{ links: Array<{ subject: { kind: string; id: string } }> }>(riskActions.addLink, { risk_id: a.risk_id, subject: { kind: "risk", id: b.risk_id } });
  assert.deepEqual(linked.links.map(link => link.subject), [{ kind: "risk", id: b.risk_id }]);
  await call(riskActions.addLink, { risk_id: a.risk_id, subject: { kind: "risk", id: b.risk_id } });
  assert.equal((await call<{ links: unknown[] }>(riskActions.get, { risk_id: a.risk_id })).links.length, 1, "linking twice keeps one");
  // RISK-04 RISK-09 the overview filters by any linked object, linked or not, whatever plugin owns it (no Goal needed).
  type Titles = { items: RiskRecord[] };
  const titles = async (input: unknown) => (await call<Titles>(riskActions.list, input)).items.map(risk => risk.title).sort();
  assert.deepEqual(await titles({ linked: { kind: "risk", id: b.risk_id } }), ["甲"]);
  assert.deepEqual(await titles({ unlinked: true }), ["乙"]);
  assert.deepEqual(await titles({ unlinked: false }), ["甲"]);
  assert.equal(await code(call(riskActions.addLink, { risk_id: a.risk_id, subject: { kind: "risk", id: a.risk_id } })), "risk.invalid");
  assert.equal(await code(call(riskActions.addLink, { risk_id: a.risk_id, subject: { kind: "risk", id: "risk-gone" } })), "risk.invalid", "an object its reader does not find is not linked");
  const createdWithLink = await call<{ risk: RiskRecord }>(riskActions.create, { title: "丙", statement: "s", impact: "low", likelihood: "low",
    links: [{ kind: "risk", id: b.risk_id }] });
  assert.deepEqual((await call<{ links: Array<{ subject: unknown }> }>(riskActions.get, { risk_id: createdWithLink.risk.risk_id })).links.map(item => item.subject),
    [{ kind: "risk", id: b.risk_id }], "create checks a readable link and stores it");
  assert.equal(await code(call(riskActions.create, { title: "丁", statement: "s", impact: "low", likelihood: "low",
    links: [{ kind: "risk", id: "risk-gone" }] })), "risk.invalid", "create refuses an unreadable link like links.add");
  const removed = await call<{ links: unknown[] }>(riskActions.removeLink, { risk_id: a.risk_id, subject: { kind: "risk", id: b.risk_id } });
  assert.deepEqual(removed.links, []);
  // No count of links is capped (spec slimming §5.4): a 21st object is linked like the first.
  const others = [];
  for (let index = 0; index < 21; index++) others.push((await call<{ risk: RiskRecord }>(riskActions.create, { title: `第 ${index} 个`, statement: "s", impact: "low", likelihood: "low" })).risk);
  for (const other of others) await call(riskActions.addLink, { risk_id: a.risk_id, subject: { kind: "risk", id: other.risk_id } });
  assert.equal((await call<{ links: unknown[] }>(riskActions.get, { risk_id: a.risk_id })).links.length, 21);
});

test("RISK-05 other plugins read risks through the public source: reader, search and presentation", { timeout: 60_000 }, async t => {
  const { call, here } = await fixture(t);
  const risk = (await call<{ risk: RiskRecord }>(riskActions.create, { title: "上线延期", statement: "依赖的接口未就绪", impact: "high", likelihood: "high" })).risk;
  const reader = person([...RISK_READ], here.project_id);
  const context = await call<{ title: string; content: string; open: { surface: string; id: string } }>(riskSearchActions.subject, { subject_id: risk.risk_id }, reader);
  assert.equal(context.title, "上线延期");
  assert.match(context.content, /依赖的接口未就绪/);
  assert.deepEqual(context.open, { surface: RISK_PLUGIN_ID, id: risk.risk_id });
  type Body = { content: string; next_cursor: string | null; truncated: boolean };
  const subject_id = risk.risk_id;
  const first = await call<Body>(riskSearchActions.subject, { subject_id, page_size: 1 }, reader);
  assert.ok(first.next_cursor);
  assert.equal(await code(call(riskSearchActions.subject, { subject_id, cursor: first.next_cursor }, { ...reader, permissions: [] })), "actions.forbidden");
  const page = await call<Body>(riskSearchActions.subject, { subject_id, cursor: first.next_cursor, page_size: 3 }, reader);
  const characters = Array.from(context.content);
  assert.deepEqual([first.content, page.content, page.truncated], [characters[0], characters.slice(1, 4).join(""), characters.length > 4]);
  let text = first.content + page.content, cursor = page.next_cursor;
  while (cursor !== null) {
    const next = await call<Body>(riskSearchActions.subject, { subject_id, cursor }, reader);
    text += next.content;
    cursor = next.next_cursor;
  }
  assert.equal(text, context.content);
  const entries = await call<{ entries: Array<{ subject: { id: string } }> }>(riskSearchActions.entries, { cursor: null, limit: 50 }, reader);
  assert.deepEqual(entries.entries.map(entry => entry.subject.id), [risk.risk_id]);
  const [values, overview] = riskPresentationActions;
  const shown = await call<{ items: Array<{ state: string; values?: Record<string, unknown> }> }>(values!, { subjects: [{ kind: "risk", id: risk.risk_id }, { kind: "risk", id: "risk-gone" }], fields: ["title", "status", "severity"] }, reader);
  assert.equal(shown.items[0]!.state, "ok");
  assert.deepEqual(shown.items[0]!.values?.severity, { key: "risk.presentation.severity-high" });
  assert.equal(shown.items[1]!.state, "deleted");
  const home = await call<{ items: unknown[]; next_cursor: string | null }>(overview!, {}, reader);
  assert.deepEqual(home, { summary: { key: "risk.presentation.summary", args: [{ name: "count", kind: "number", number: 1 }] },
    start: [], items: [{ kind: "risk", id: risk.risk_id }], next_cursor: null });
  assert.equal(await code(call(riskActions.create, { title: "x", statement: "s", impact: "low", likelihood: "low" }, reader)), "actions.forbidden", "reading does not let one write");
  // RISK-09 the link pickers search as the person (actions:delegate): every source they can read, not only the ones Risk itself calls.
  type Found = { items: Array<{ kind: string; id: string; label: string }>; next_cursor: string | null };
  const finder = person([...RISK_READ, SEARCH_READ_PERMISSION], here.project_id);
  const found = await call<Found>(riskActions.findLinks, { query: "上线延期", page_size: 8 }, finder);
  assert.deepEqual(found.items.filter(item => item.kind === "risk").map(item => [item.id, item.label]), [[risk.risk_id, "上线延期"]]);
  const byKind = await call<Found>(riskActions.findLinks, { query: "上线", kinds: ["risk"], page_size: 8 }, finder);
  assert.deepEqual(byKind.items.map(item => [item.kind, item.id]), [["risk", risk.risk_id]]);
  // Only the person's own page uses it: an agent, MCP client or workflow searches with search.query itself (a plugin too: an action
  // without the agent audience reaches no plugin, actionReachesAudience).
  for (const audience of ["agent", "workflow", "mcp"] as const)
    assert.equal(await code(call(riskActions.findLinks, { query: "上线延期", page_size: 8 }, { ...finder, audience, principal: simulatedPrincipal(audience) })), "actions.forbidden", `${audience} is not offered risk.links.find`);
});

test("RISK-07 a risk's review is a one-off Schedule task about it: scheduled, moved, paused, read with its grant state, cancelled, and deleted on close", { timeout: 60_000 }, async t => {
  const { call, here } = await fixture(t);
  const scheduler = person([...RISK_WRITE, "schedule:read", "schedule:write"], here.project_id);
  const as = <O>(definition: { capability_id: string }, input: unknown) => call<O>(definition, input, scheduler);
  const { risk } = await as<{ risk: RiskRecord }>(riskActions.create, { title: "供应商延期", statement: "交付可能晚两周", impact: "high", likelihood: "medium" });
  assert.deepEqual(await as(riskReviewActions.get, { risk_id: risk.risk_id }), { state: "ok", review: null });
  assert.deepEqual(await call(riskReviewActions.get, { risk_id: risk.risk_id }), { state: "unavailable", review: null },
    "a caller who cannot reach Schedule sees the review section say so, not a failed detail");

  const at = new Date(Date.now() + 3_600_000).toISOString();
  const { review } = await as<{ review: RiskReview }>(riskReviewActions.schedule, { risk_id: risk.risk_id, at, focus: "看备选供应商回复了没有" });
  assert.equal(review.state, "scheduled");
  assert.equal(review.at, at);
  assert.equal(review.focus, "看备选供应商回复了没有");
  assert.equal(review.result, null);

  const later = new Date(Date.now() + 7_200_000).toISOString();
  const moved = await as<{ review: RiskReview }>(riskReviewActions.schedule, { risk_id: risk.risk_id, at: later });
  assert.equal(moved.review.task_id, review.task_id, "moving a review changes the one task, never a second one");
  assert.equal(moved.review.at, later);
  assert.equal(moved.review.focus, "交付可能晚两周", "without a focus the round looks at the risk's own statement");

  assert.equal((await as<{ review: RiskReview }>(riskReviewActions.enabled, { risk_id: risk.risk_id, enabled: false })).review.state, "paused");
  assert.equal((await as<{ review: RiskReview }>(riskReviewActions.enabled, { risk_id: risk.risk_id, enabled: true })).review.state, "scheduled");
  assert.equal(await code(as(riskReviewActions.schedule, { risk_id: risk.risk_id, at: new Date(Date.now() - 60_000).toISOString() })), "schedule.invalid");
  // Without Schedule's own permissions the caller cannot reach the review through the risk either: the directory does not show it
  // Schedule at all, so the risk says the review is unavailable rather than reaching around the caller.
  assert.equal(await code(call(riskReviewActions.schedule, { risk_id: risk.risk_id, at })), "risk.review_unavailable");

  // A cancelled review is put back as it was by the undo it declares, and a review that changed since is left alone.
  const before = await as<{ review: RiskReview }>(riskReviewActions.get, { risk_id: risk.risk_id });
  const cancelled = await as(riskReviewActions.cancel, { risk_id: risk.risk_id }) as never;
  assert.deepEqual(await as(riskReviewActions.get, { risk_id: risk.risk_id }), { state: "ok", review: null });
  await as(riskReviewActions.revert, undoInput(riskReviewActions.cancel, riskReviewActions.revert, cancelled));
  assert.deepEqual(await as(riskReviewActions.get, { risk_id: risk.risk_id }), before);
  const paused = await as(riskReviewActions.enabled, { risk_id: risk.risk_id, enabled: false }) as never;
  await as(riskReviewActions.schedule, { risk_id: risk.risk_id, at });
  assert.equal(await code(as(riskReviewActions.revert, undoInput(riskReviewActions.enabled, riskReviewActions.revert, paused))), "schedule.conflict");
  assert.equal((await as<{ cancelled: boolean }>(riskReviewActions.cancel, { risk_id: risk.risk_id })).cancelled, true);
  assert.equal(await code(as(scheduleActions.subject, { subject_id: review.task_id })), "schedule.not_found", "cancelling a review deletes the Schedule task");
  assert.deepEqual(await as(riskReviewActions.cancel, { risk_id: risk.risk_id }), { risk_id: risk.risk_id, cancelled: false });

  const rescheduled = await as<{ review: RiskReview }>(riskReviewActions.schedule, { risk_id: risk.risk_id, at });
  assert.equal(riskActions.setStatus.action.effect, "local_write", "closing a risk loses nothing, so nobody is asked first");
  const closed = await as<RiskStatusSet>(riskActions.setStatus, { risk_id: risk.risk_id, status: "closed" });
  assert.equal(closed.risk.status, "closed");
  assert.deepEqual([closed.previous_status, closed.review_paused, closed.review_left], ["open", true, undefined]);
  const review_of = async () => (await as<{ review: RiskReview | null }>(riskReviewActions.get, { risk_id: risk.risk_id })).review;
  assert.deepEqual([(await review_of())?.task_id, (await review_of())?.state], [rescheduled.review.task_id, "paused"], "closing a risk keeps its review, paused");
  assert.equal(await code(as(riskReviewActions.schedule, { risk_id: risk.risk_id, at })), "risk.closed");
  assert.equal(await code(as(riskReviewActions.enabled, { risk_id: risk.risk_id, enabled: true })), "risk.closed", "a closed risk's review does not run");
  // The undo the close declares brings the status and its review back; a plain reopening leaves the review for the person to resume.
  const back = await as<RiskStatusSet>(riskActions.restoreStatus, undoInput(riskActions.setStatus, riskActions.restoreStatus, closed));
  assert.equal(back.risk.status, "open");
  assert.equal((await review_of())?.state, "scheduled", "the review is on again at its time");
  await as(riskActions.setStatus, { risk_id: risk.risk_id, status: "closed" });
  await as(riskActions.setStatus, { risk_id: risk.risk_id, status: "open" });
  assert.equal((await review_of())?.state, "paused");

  // Risk write access alone cannot see or pause a Schedule task. Check both callers after the close.
  const other = await as<{ risk: RiskRecord }>(riskActions.create, { title: "Unverified review", statement: "Check delivery", impact: "low", likelihood: "medium" });
  const target = { risk_id: other.risk.risk_id };
  const scheduled = await as<{ review: RiskReview }>(riskReviewActions.schedule, { ...target, at });
  const restricted = await call<{ risk: RiskRecord; review_left?: unknown }>(riskActions.setStatus, { ...target, status: "closed" });
  assert.equal(restricted.risk.status, "closed");
  assert.equal(restricted.review_left, undefined, "no task was visible to the closing caller");
  assert.equal((await call<{ risk: RiskRecord }>(riskActions.get, target)).risk.status, "closed");
  assert.deepEqual(await call(riskReviewActions.get, target), { state: "unavailable", review: null });
  assert.deepEqual(await as(riskReviewActions.get, target), { state: "ok", review: scheduled.review });
  assert.equal(await code(call(riskReviewActions.cancel, target)), "risk.review_unavailable");
  await call(riskActions.setStatus, { ...target, status: "closed" });
  assert.deepEqual(await as(riskReviewActions.get, target), { state: "ok", review: scheduled.review }, "closing again cannot gain access");
  assert.equal((await as<{ cancelled: boolean }>(riskReviewActions.cancel, target)).cancelled, true);
  assert.deepEqual(await as(riskReviewActions.get, target), { state: "ok", review: null });
  await as(riskActions.setStatus, { ...target, status: "open" });
  const retry = await as<{ review: RiskReview }>(riskReviewActions.schedule, { ...target, at });
  await call(riskActions.setStatus, { ...target, status: "closed" });
  assert.deepEqual(await as(riskReviewActions.get, target), { state: "ok", review: retry.review });
  const repeated = await as<RiskStatusSet>(riskActions.setStatus, { ...target, status: "closed" });
  const state = async () => (await as<{ review: RiskReview }>(riskReviewActions.get, target)).review.state;
  assert.equal(await state(), "paused", "the authorized repeat pauses the review left on by the earlier caller");
  const undone = await as<RiskStatusSet>(riskActions.restoreStatus, undoInput(riskActions.setStatus, riskActions.restoreStatus, repeated));
  assert.deepEqual([undone.risk.status, await state()], ["closed", "scheduled"], "taking the repeat back leaves the risk and its review as the repeat found them");
});

test("RISK-07 two concurrent schedule calls keep one task for the risk", { timeout: 60_000 }, async t => {
  const { call, here } = await fixture(t);
  const scheduler = person([...RISK_WRITE, "schedule:read", "schedule:write"], here.project_id);
  const as = <O>(definition: { capability_id: string }, input: unknown) => call<O>(definition, input, scheduler);
  const { risk } = await as<{ risk: RiskRecord }>(riskActions.create, { title: "并发", statement: "s", impact: "low", likelihood: "low" });
  const at = new Date(Date.now() + 3_600_000).toISOString();
  const [first, second] = await Promise.all([
    as<{ review: RiskReview }>(riskReviewActions.schedule, { risk_id: risk.risk_id, at }),
    as<{ review: RiskReview }>(riskReviewActions.schedule, { risk_id: risk.risk_id, at }),
  ]);
  assert.equal(first.review.task_id, second.review.task_id, "the second call updates the first task instead of creating one");
  const listed = await as<{ items: Array<{ id: string }> }>(scheduleActions.list, { subject: { kind: "risk", id: risk.risk_id } });
  assert.deepEqual(listed.items.map(item => item.id), [first.review.task_id]);
});

test("RISK-07 R-26 a time the person set about the same risk is theirs: a review is made beside it, and moving, closing and cancelling leave it as it was", { timeout: 60_000 }, async t => {
  const { call, here } = await fixture(t);
  const scheduler = person([...RISK_WRITE, "schedule:read", "schedule:write"], here.project_id);
  const as = <O>(definition: { capability_id: string }, input: unknown) => call<O>(definition, input, scheduler);
  const { risk } = await as<{ risk: RiskRecord }>(riskActions.create, { title: "供应商可能断供", statement: "只剩一家能供", impact: "high", likelihood: "medium" });
  const mine = (await as<{ item: ScheduleItem }>(scheduleActions.create, { title: "每周看一眼", instructions: "看看供应商的消息", subject: { kind: "risk", id: risk.risk_id },
    repeat: weekly([1]) })).item;
  const asSet = async () => { const { title, instructions, repeat, state, set_by } = (await as<{ item: ScheduleItem }>(scheduleActions.get, { id: mine.id })).item; return { title, instructions, repeat, state, set_by }; };
  const before = await asSet(), at = new Date(Date.now() + 3 * 86_400_000).toISOString();
  assert.deepEqual([before.set_by, (await as<{ review: RiskReview | null }>(riskReviewActions.get, { risk_id: risk.risk_id })).review], [null, null], "it is not shown as the risk's review");
  assert.deepEqual(await as(riskReviewActions.cancel, { risk_id: risk.risk_id }), { risk_id: risk.risk_id, cancelled: false });
  const { review } = await as<{ review: RiskReview }>(riskReviewActions.schedule, { risk_id: risk.risk_id, at });
  assert.notEqual(review.task_id, mine.id);
  await as(riskReviewActions.schedule, { risk_id: risk.risk_id, at: new Date(Date.now() + 5 * 86_400_000).toISOString(), focus: "换一个角度" });
  await as(riskActions.setStatus, { risk_id: risk.risk_id, status: "closed" });
  assert.equal((await as<{ item: ScheduleItem }>(scheduleActions.get, { id: review.task_id })).item.state, "paused");
  assert.deepEqual(await asSet(), before);
  await as(riskReviewActions.cancel, { risk_id: risk.risk_id });
  assert.deepEqual(await asSet(), before);
});

test("RISK-08 a review that found nothing new, one that failed, one at work and one paused before its time read as different states", () => {
  const at = "2026-11-01T01:00:00.000Z", base = { id: "t", instructions: "看", set_by: null, run_at: at, next_at: null, state: "ended" as const, runs: [] };
  const run = (state: string, reply: string | null = null, due_at = at) => ({ due_at, state, work_id: "w1", reply });
  const quiet = toRiskReview({ ...base, runs: [run("succeeded", "没有变化。")] });
  assert.deepEqual([quiet.state, quiet.result, quiet.failed, quiet.work_id], ["done", { text: "没有变化。", at }, false, "w1"]);
  const failed = toRiskReview({ ...base, runs: [run("failed")] });
  assert.deepEqual([failed.state, failed.result, failed.failed, failed.problem], ["done", null, true, null]);
  const problem = { text_key: "common.error.model-required" };
  assert.deepEqual(toRiskReview({ ...base, runs: [{ ...run("failed"), problem }] }).problem, problem, "why it did not run is kept for the page");
  assert.equal(toRiskReview({ ...base, runs: [run("running")] }).state, "running");
  const later = "2026-11-08T01:00:00.000Z";
  assert.equal(toRiskReview({ ...base, run_at: later, next_at: later, state: "on", runs: [run("failed")] }).state, "scheduled");
  assert.equal(toRiskReview({ ...base, run_at: later, state: "paused", runs: [run("failed")] }).state, "paused", "an earlier failure cannot count as a run of the rescheduled review");
  assert.equal(toRiskReview({ ...base, state: "paused" }).state, "paused", "switched off and left past its time without a round is paused, not reviewed");
  assert.equal(toRiskReview({ ...base, runs: [{ ...run("missed"), work_id: null as unknown as string }] }).state, "paused", "a time nothing was running for was never looked at");
  const kept = toRiskReview({ ...base, run_at: later, state: "paused", runs: [run("succeeded", "没有变化。")] });
  assert.deepEqual([kept.state, kept.result], ["paused", { text: "没有变化。", at }], "the earlier round's result stays shown");
  const previous = run("succeeded", "原定时间不变。");
  const latest = { ...run("succeeded", null, later), work_id: "w2" };
  const privateReply = toRiskReview({ ...base, runs: [latest, previous] });
  assert.deepEqual([privateReply.work_id, privateReply.last_run_at, privateReply.result], ["w2", later, null],
    "a review whose text stays in its conversation cannot borrow a finding from another review");
  const missed = toRiskReview({ ...base, runs: [run("missed", null, later), previous] });
  assert.deepEqual([missed.work_id, missed.result], ["w1", { text: previous.reply, at }], "a missed time does not replace the last actual review");
  assert.equal(toRiskReview({ ...base, runs: [run("gone")] }).work_id, null, "a deleted conversation is not offered to open");
});

test("RISK-07 isolated harness: cancel deletes the Schedule task and close pauses it", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const plugin = createRiskPlugin();
  db.exec(plugin.manifest.databases!.partition!.schema);

  const sqlOf = (): PluginDatabaseTransaction => ({ requests: requestsOver(db),
    get: (sql, params: readonly SQLInputValue[] = []) => (db.prepare(sql).get(...params) as PluginSqlRow | undefined) ?? null,
    all: (sql, params: readonly SQLInputValue[] = []) => db.prepare(sql).all(...params) as PluginSqlRow[],
    run: (sql, params: readonly SQLInputValue[] = []) => db.prepare(sql).run(...params),
    savepoint: (body) => {
      db.exec("SAVEPOINT sp");
      try {
        const result = body();
        db.exec(result.keep ? "RELEASE sp" : "ROLLBACK TO sp");
        return result.value;
      } catch (error) {
        db.exec("ROLLBACK TO sp");
        throw error;
      }
    },
  });
  const database: PluginDatabase = {
    requests: requestsOver(db),
    get: (sql, params: readonly SQLInputValue[] = []) => (db.prepare(sql).get(...params) as PluginSqlRow | undefined) ?? null,
    all: (sql, params: readonly SQLInputValue[] = []) => db.prepare(sql).all(...params) as PluginSqlRow[],
    transaction: async (run, options) => {
      await options?.before?.();
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = run(sqlOf());
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };

  interface StubTask { kind: "task"; repeat: null; updated_at: string; operation: null; needs_review: false; id: string; title: string; instructions: string; run_at: string | null; next_at: string | null; state: "on" | "paused"; subject: { kind: string; id: string } | null; set_by: string; hand_to: null; runs: [] }
  const tasks = new Map<string, StubTask>();
  const deletedIds: string[] = [];
  let seq = 0;

  const scheduleView = (def: typeof scheduleActions.list | typeof scheduleActions.create | typeof scheduleActions.setEnabled | typeof scheduleActions.remove | typeof scheduleActions.revert): ActionView => ({
    capability_id: def.capability_id,
    provider_id: "schedule-stub",
    operation: def.operation,
    provider: { provider_id: "schedule-stub", kind: "plugin", title: "Schedule" },
    action: def.action,
    availability: { available: true },
  });

  const makeView = (def: { capability_id: string; operation: "query" | "command"; action: ActionView["action"] }): ActionView => ({
    capability_id: def.capability_id,
    provider_id: RISK_PLUGIN_ID,
    operation: def.operation,
    provider: { provider_id: RISK_PLUGIN_ID, kind: "plugin", title: "Risk" },
    action: def.action,
    availability: { available: true },
  });

  let riskActionsMap: Map<string, (caller: ActionExecutionContext, input: unknown) => unknown> = new Map();
  const harness = createIsolatedPluginHarness({
    defaultCaller: {
      actor_id: "isolated-user",
      project_id: "proj-1",
      audience: "user",
      principal: { kind: "human", entry: "workbench" },
      permissions: [...new Set([
        ...RISK_READ,
        ...RISK_WRITE,
        ...scheduleActions.list.action.permissions,
        ...scheduleActions.create.action.permissions,
        ...scheduleActions.remove.action.permissions,
      ])],
    },
    stubs: [
      {
        view: scheduleView(scheduleActions.list),
        invoke: (raw) => {
          const input = raw as { subject?: { kind: string; id: string } };
          const matched = [...tasks.values()].filter(item =>
            !input.subject || (item.subject?.kind === input.subject.kind && item.subject?.id === input.subject.id));
          return { items: matched, next_cursor: null, model_ready: true };
        },
      },
      {
        view: scheduleView(scheduleActions.create),
        invoke: (raw) => {
          const input = raw as { title: string; instructions: string; at?: string; subject?: { kind: string; id: string } };
          const item: StubTask = { kind: "task", repeat: null, updated_at: "2026-12-01T00:00:00.000Z", operation: null, needs_review: false, id: `stub-task-${++seq}`, title: input.title, instructions: input.instructions, run_at: input.at ?? null, next_at: input.at ?? null, state: "on", subject: input.subject ?? null, set_by: RISK_PLUGIN_ID, hand_to: null, runs: [] };
          tasks.set(item.id, item);
          return { item };
        },
      },
      {
        view: scheduleView(scheduleActions.setEnabled),
        invoke: (raw) => {
          const { id, enabled } = raw as { id: string; enabled: boolean }, item = tasks.get(id)!;
          item.state = enabled ? "on" : "paused"; item.next_at = enabled ? item.run_at : null;
          return { item };
        },
      },
      // Named as the undo of the ones above: a plugin offers both or neither.
      { view: scheduleView(scheduleActions.revert), invoke: () => ({ reverted: true as const }) },
      {
        view: scheduleView(scheduleActions.remove),
        invoke: (raw) => {
          const { id } = raw as { id: string };
          const { title } = tasks.get(id) ?? {};
          assert.ok(tasks.delete(id), `expected task ${id} to exist when deleted`);
          deletedIds.push(id);
          return { deleted: true as const, change_id: `change-${id}`, title: title! };
        },
      },
    ],
    plugins: [
      {
        id: RISK_PLUGIN_ID,
        actions: [
          makeView(riskActions.create),
          makeView(riskActions.discard),
          makeView(riskPresentationActions[0]),
          makeView(riskActions.setStatus),
          // `setStatus` names it as its undo: as in the app, a plugin offers both or neither.
          makeView(riskActions.restoreStatus),
          makeView(riskReviewActions.get),
          makeView(riskReviewActions.schedule),
          makeView(riskReviewActions.cancel),
          makeView(riskReviewActions.revert),
        ],
        invoke: (reference, input, caller) => {
          const handler = riskActionsMap.get(`${reference.capability_id}`);
          assert.ok(handler, `missing handler for ${reference.capability_id}`);
          const execCaller = {
            ...caller,
            actor_id: "isolated-user",
            project_id: "proj-1",
            beforeEffect: async () => {},
            assertEffectCurrent: () => {},
          } as unknown as ActionExecutionContext;
          return handler(execCaller, input);
        },
      },
    ],
  });

  const started = await plugin.start({
    plugin_id: RISK_PLUGIN_ID,
    install_id: "risk-inst-1",
    project_id: "proj-1",
    grants: plugin.manifest.permissions.map(item => item.permission),
    requireGrant: () => {},
    services: {
      database,
      actions: {
        directory: {
          discover: () => harness.boundActions.discover(),
          discoverOne: (reference: Parameters<typeof harness.boundActions.discoverOne>[0]) => harness.boundActions.discoverOne(reference),
          invoke: (reference: Parameters<typeof harness.boundActions.invoke>[0], input: unknown) => harness.boundActions.invoke(reference, input),
          check: async () => {},
        },
      },
    },
  } as unknown as PluginStartContext);

  assert.ok(started);
  riskActionsMap = new Map(started.actions!.map(binding => [`${binding.capability_id}`, binding.handle]));
  assert.equal(riskReviewActions.cancel.action.effect, "local_write");
  assert.equal(riskActions.setStatus.action.effect, "local_write");

  const { risk } = await harness.boundActions.invoke(riskActions.create, {
    title: "核心依赖延期",
    statement: "可能需要替换方案",
    impact: "high",
    likelihood: "medium",
  }) as { risk: RiskRecord };
  const at = new Date(Date.now() + 3_600_000).toISOString();

  const severity = await harness.boundActions.invoke(riskPresentationActions[0], {
    subjects: [{ kind: "risk", id: risk.risk_id }], fields: ["severity"],
  });
  assert.deepEqual(severity.items[0]?.values?.severity, { key: "risk.presentation.severity-high" });

  const first = await harness.boundActions.invoke(riskReviewActions.schedule, { risk_id: risk.risk_id, at }) as { review: RiskReview };
  assert.equal(first.review.state, "scheduled");
  assert.equal(tasks.get(first.review.task_id)?.instructions, risk.statement);
  const cancelled = await harness.boundActions.invoke(riskReviewActions.cancel, { risk_id: risk.risk_id }) as { cancelled: boolean };
  assert.equal(cancelled.cancelled, true);
  assert.deepEqual(deletedIds, [first.review.task_id], "risk.review.cancel invokes schedule.tasks.delete@1");
  assert.deepEqual(await harness.boundActions.invoke(riskReviewActions.get, { risk_id: risk.risk_id }), { state: "ok", review: null });

  const focus = "改期时  保留原文\n確認する点  🟢";
  const second = await harness.boundActions.invoke(riskReviewActions.schedule, { risk_id: risk.risk_id, at, focus }) as { review: RiskReview };
  assert.equal(tasks.get(second.review.task_id)?.instructions, focus);
  assert.equal(second.review.focus, focus);
  const closed = await harness.boundActions.invoke(riskActions.setStatus, { risk_id: risk.risk_id, status: "closed" }) as RiskStatusSet;
  assert.equal(closed.risk.status, "closed");
  assert.equal(closed.review_left, undefined);
  assert.deepEqual(deletedIds, [first.review.task_id], "closing a risk deletes nothing in Schedule");
  assert.equal(tasks.get(second.review.task_id)?.state, "paused");

  // Decision 91: the review task carries the risk's whole title, however long.
  const longTitle = "依赖 🟢 a*b_c ".repeat(40) + "末尾";
  const { risk: long } = await harness.boundActions.invoke(riskActions.create, { title: longTitle, statement: "说明", impact: "low", likelihood: "low" }) as { risk: RiskRecord };
  const third = await harness.boundActions.invoke(riskReviewActions.schedule, { risk_id: long.risk_id, at }) as { review: RiskReview };
  assert.equal(tasks.get(third.review.task_id)?.title, long.title);
  assert.ok([...long.title].length > 80);
});

test("RISK-07 C-08 closing a risk and cancelling its review can be taken back, so other callers do both without asking", { timeout: 60_000 }, async t => {
  const { call, here, host } = await fixture(t);
  const scheduler = person([...RISK_WRITE, "schedule:read", "schedule:write"], here.project_id);
  const as = <O>(definition: { capability_id: string }, input: unknown) => call<O>(definition, input, scheduler);

  const views = await host.inspectActions(scheduler, here.reference);
  const statusSetView = views.find(view => view.capability_id === riskActions.setStatus.capability_id);
  const cancelView = views.find(view => view.capability_id === riskReviewActions.cancel.capability_id);
  assert.equal(statusSetView?.action.effect, "local_write", "live Host exposes risk.status.set as a change that can be undone");
  assert.equal(cancelView?.action.effect, "local_write");

  const { risk } = await as<{ risk: RiskRecord }>(riskActions.create, {
    title: "生产证书临期",
    statement: "到期前需轮换",
    impact: "high",
    likelihood: "medium",
  });
  const at = new Date(Date.now() + 3_600_000).toISOString();
  const scheduled = await as<{ review: RiskReview }>(riskReviewActions.schedule, { risk_id: risk.risk_id, at });

  const review = async () => (await as<{ review: RiskReview | null }>(riskReviewActions.get, { risk_id: risk.risk_id })).review;

  // 1. A bare workflow caller changes the status.
  const workflowCaller: ActionCallContext = { ...scheduler, audience: "workflow", principal: simulatedPrincipal("workflow") };
  assert.equal((await call<RiskStatusSet>(riskActions.setStatus, { risk_id: risk.risk_id, status: "mitigating" }, workflowCaller)).risk.status, "mitigating");
  assert.deepEqual([(await review())?.task_id, (await review())?.state], [scheduled.review.task_id, "scheduled"]);

  // 2. UnifiedPermissionService lets an enabled peer plugin or an assistant close it under scope_default, and cancel its review.
  const scope = { kind: "partition" as const, partitionId: here.project_id };
  const permissions = host.permissions!.service;
  for (const principal of [
    { kind: "plugin" as const, plugin_uuid: SCHEDULE_PLUGIN_ID },
    { kind: "assistant" as const, conversation_id: "conv-risk-c08" },
  ]) {
    const subject = permissionSubjectOf(principal);
    const caller = { principal, project_id: here.project_id };
    const verdict = (view: ActionView) => permissions.check({ scope, subject, caller, capability: capability.action(view.capability_id), effect: view.action.effect }).verdict;
    assert.equal(verdict(statusSetView), "allow", `${principal.kind} changes the status without asking`);
    assert.equal(verdict(cancelView), "allow", `${principal.kind} cancels a review that can be put back`);
  }

  // 3. The close keeps the Schedule task and only pauses it.
  const closed = await as<RiskStatusSet>(riskActions.setStatus, { risk_id: risk.risk_id, status: "closed" });
  assert.deepEqual([closed.risk.status, closed.previous_status, closed.review_paused, closed.review_left], ["closed", "mitigating", true, undefined]);
  assert.deepEqual([(await review())?.task_id, (await review())?.state], [scheduled.review.task_id, "paused"]);
});

test("a published risk resolves only still-published peers in this project and copies its progress once", async t => {
  const { personal, project, publish, me } = await publishingProject(t, createRiskPlugin().manifest);
  const create = async (title: string) => (await personal.invoke(riskActions.create,
    { title, statement: "Late parts", impact: "high", likelihood: "low" })).risk.risk_id;
  const peer = await create("Supply");
  const risk_id = await create("Launch");
  await personal.invoke(riskActions.addLink, { risk_id, subject: { kind: "risk", id: peer } });
  const progress = ["Check alternative", "Request quote", "Confirm delivery", "Parts shipped", "Parts arrived"];
  for (const text of progress) await personal.invoke(riskActions.addNote, { risk_id, text });
  const { here, file, version_uuid } = await publish("risk", risk_id);
  assert.ok(file.data.includes("Check alternative"));
  const open = () => me.invoke(publishingActions.open, here);
  assert.deepEqual((await open()).related, [null]);
  assert.ok(!JSON.stringify(await open()).includes(peer));
  const linked = await publish("risk", peer);
  assert.equal((await open()).related?.[0]?.reference_id, linked.here.reference_id);
  await me.invoke(publishingActions.withdraw, { version_uuid: linked.version_uuid });
  assert.deepEqual((await open()).related, [null]);
  const request = { ...here, version_uuid, request_id: "save-progress" };
  const { object: { id } } = await me.invoke(publishingActions.saveCopy, request);
  const copy = await project.invoke(riskActions.get, { risk_id: id });
  assert.deepEqual(copy.links, []);
  const timeline = (record: typeof copy) => record.events.filter(e => e.kind === "note").map(e => e.detail.text);
  assert.deepEqual(timeline(copy), progress.toReversed());
  await project.invoke(riskActions.addNote, { risk_id: id, text: "Tested" });
  assert.equal((await me.invoke(publishingActions.saveCopy, request)).object.id, id);
  assert.deepEqual(timeline(await project.invoke(riskActions.get, { risk_id: id })), ["Tested", ...progress.toReversed()]);
  await project.invoke(riskActions.update, { risk_id: id, title: "Own plan" });
  assert.equal((await personal.invoke(riskActions.get, { risk_id })).risk.title, "Launch");
});

test("risk honors reader permissions and compares only the portable content of local links", async t => {
  const { host, personal, publish, me } = await publishingProject(t, createRiskPlugin().manifest, feedManifest, scheduleManifest);
  const { risk } = await personal.invoke(riskActions.create, { title: "Capacity", statement: "Staffing", impact: "high", likelihood: "low" });
  const risk_id = risk.risk_id;
  // The person links their own Feed item through Risk, which only hands the read on (decision 127 ⑦), until they take `feed:read` back from it.
  const { subject } = await personal.invoke(feedContentActions.receive, { request_id: "delivery", title: "Update", body: "Private" });
  const links = async () => (await personal.invoke(riskActions.get, { risk_id })).links.length;
  await personal.invoke(riskActions.addLink, { risk_id, subject });
  assert.equal(await links(), 1);
  await personal.invoke(riskActions.removeLink, { risk_id, subject });
  await setServiceSwitch(host.permissions!.service, builtinPluginUuid("risk"), PERSONAL_SPACE_PROJECT_ID, "feed:read", false);
  await assert.rejects(personal.invoke(riskActions.addLink, { risk_id, subject }), { code: "actions.plugin_permission" });
  assert.equal(await links(), 0);

  // Schedule allows this lookup, but its tasks have no publication of their own.
  const review = async (title: string) => {
    const { item } = await personal.invoke(scheduleActions.create,
      { title, instructions: "Review capacity", at: new Date(Date.now() + 86_400_000).toISOString() });
    return { kind: "schedule_task", id: item.id };
  };
  const a = await review("First review"), b = await review("Second review");
  const changed = async () => (await me.invoke(publishingActions.targets, { subject: { kind: "risk", id: risk_id } })).changed;
  await personal.invoke(riskActions.addLink, { risk_id, subject: a });
  const first = await publish("risk", risk_id);
  await personal.invoke(riskActions.removeLink, { risk_id, subject: a });
  assert.equal(await changed(), true);
  await personal.invoke(riskActions.addLink, { risk_id, subject: b });
  assert.equal((await publish("risk", risk_id)).version_uuid, first.version_uuid);
  assert.equal(await changed(), false);
  const opened = await me.invoke(publishingActions.open, first.here);
  assert.deepEqual(opened.related, [null]);
  assert.ok(!JSON.stringify(opened).includes(a.id) && !JSON.stringify(opened).includes(b.id));
});

test("Wave 2C Risk: starts cleanly without services.fixedVersions and degrades gracefully when Schedule returns actions.plugin_disabled", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const plugin = createRiskPlugin();
  db.exec(plugin.manifest.databases!.partition!.schema);
  const sqlOf = (): PluginDatabaseTransaction => ({ requests: requestsOver(db),
    get: (sql, params: readonly SQLInputValue[] = []) => (db.prepare(sql).get(...params) as PluginSqlRow | undefined) ?? null,
    all: (sql, params: readonly SQLInputValue[] = []) => db.prepare(sql).all(...params) as PluginSqlRow[],
    run: (sql, params: readonly SQLInputValue[] = []) => db.prepare(sql).run(...params),
    savepoint: (body) => {
      db.exec("SAVEPOINT sp");
      try {
        const result = body();
        db.exec(result.keep ? "RELEASE sp" : "ROLLBACK TO sp");
        return result.value;
      } catch (error) {
        db.exec("ROLLBACK TO sp");
        throw error;
      }
    },
  });
  const database: PluginDatabase = {
    requests: requestsOver(db),
    get: (sql, params: readonly SQLInputValue[] = []) => (db.prepare(sql).get(...params) as PluginSqlRow | undefined) ?? null,
    all: (sql, params: readonly SQLInputValue[] = []) => db.prepare(sql).all(...params) as PluginSqlRow[],
    transaction: async (run, options) => {
      await options?.before?.();
      db.exec("BEGIN IMMEDIATE");
      try { const result = run(sqlOf()); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
  let scheduleErrorCode: string = "actions.plugin_disabled";
  const started = await plugin.start({
    plugin_id: RISK_PLUGIN_ID,
    install_id: "risk-no-fv",
    project_id: "proj-1",
    grants: plugin.manifest.permissions.map(item => item.permission),
    requireGrant: () => {},
    services: {
      database,
      // Explicitly omit fixedVersions to verify no non-null assertion crash.
      actions: {
        directory: {
          discover: async () => [],
          discoverOne: async () => null,
          invoke: async () => { throw new ActionError(scheduleErrorCode, "Schedule disabled", { text_key: "" }); },
          check: async () => {},
        },
      },
    },
  } as unknown as PluginStartContext);
  assert.ok(started);
  const handlers = new Map(started.actions!.map(binding => [binding.capability_id, binding.handle]));
  const caller = { actor_id: "owner", project_id: "proj-1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: RISK_WRITE, beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  const { risk } = await handlers.get(riskActions.create.capability_id)!(caller, { title: "关闭降级测试", statement: "说明", impact: "medium", likelihood: "low" }) as { risk: RiskRecord };

  for (const disabledCode of ["actions.plugin_disabled", "actions.plugin_unavailable"] as const) {
    scheduleErrorCode = disabledCode;
    const review = await handlers.get(riskReviewActions.get.capability_id)!(caller, { risk_id: risk.risk_id }) as { state: string; review: unknown };
    assert.deepEqual(review, { state: "unavailable", review: null }, `${disabledCode} degrades cleanly to unavailable`);
  }
  scheduleErrorCode = "actions.plugin_disabled";
  const closed = await handlers.get(riskActions.setStatus.capability_id)!(caller, { risk_id: risk.risk_id, status: "closed" }) as RiskStatusSet;
  assert.equal(closed.risk.status, "closed");
  assert.equal(closed.review_left, undefined, "disabled Schedule produces no false review_left warning on close");
});

test("Wave 2C Risk UI: closing a risk asks nothing, with or without a scheduled review", async () => {
  const riskRecord: RiskRecord = {
    risk_id: "r1", title: "关键风险", statement: "可能延期", impact: "high", likelihood: "medium",
    treatment: "", owner_name: null, status: "open", closed_at: null, revision: 1, created_by: "owner",
    created_at: "2026-10-16T00:00:00.000Z", updated_at: "2026-10-16T00:00:00.000Z",
  };
  let reviewAnswer: { state: "ok" | "unavailable"; review: RiskReview | null } = {
    state: "ok",
    review: { task_id: "t1", at: "2026-12-01T09:00:00.000Z", state: "scheduled", focus: "复查进展", last_run_at: null, result: null, failed: false, problem: null, work_id: null },
  };
  const confirmCalls: Array<{ title: string; body: string; confirmLabel: string; cancelLabel: string; tone?: string }> = [];
  const statusCalls: Array<{ risk_id: string; status: string }> = [];

  class FakeElement {
    innerHTML = ""; textContent = ""; className = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    hasAttribute(k: string) { return this.attrs.has(k); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    toggleAttribute(k: string, force?: boolean) { const next = force ?? !this.attrs.has(k); if (next) this.attrs.set(k, ""); else this.attrs.delete(k); return next; }
    append() {} appendChild() {} replaceChildren() {} remove() {} contains() { return true; }
    isConnected = true;
    addEventListener() {} removeEventListener() {}
    matches() { return false; }
    closest(selector: string) { return selector === "[data-rk-act]" ? this : null; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }
  const bodyListeners = new Map<string, Array<(event: unknown) => void>>();
  const rootListeners = new Map<string, Array<(event: unknown) => void>>();
  const bodyEl = new FakeElement();
  const rootEl = new FakeElement();
  rootEl.querySelector = ((sel: string) => sel === "[data-risk-body]" ? bodyEl : null) as never;
  const controller = new AbortController();
  const host = {
    root: rootEl,
    side: false,
    mountPluginClient: () => ({
      alive: true, signal: controller.signal, own() {},
      listen(target: unknown, name: string, cb: (event: unknown) => void) {
        const map = target === bodyEl ? bodyListeners : rootListeners;
        (map.get(name) ?? map.set(name, []).get(name)!).push(cb);
        return () => {};
      },
    }),
    drafts: { read: async () => null, write: async () => true, remove: async () => {} },
    invokeAction: async (ref: { capability_id: string }, input: unknown) => {
      if (ref.capability_id === "risk.list") return { items: [], next_cursor: null, owners: [] };
      if (ref.capability_id === "risk.get") return { risk: riskRecord, links: [], events: [] };
      if (ref.capability_id === "risk.review.get") return reviewAnswer;
      if (ref.capability_id === "risk.status.set") {
        const payload = input as { risk_id: string; status: RiskRecord["status"] };
        statusCalls.push({ risk_id: payload.risk_id, status: payload.status });
        riskRecord.status = payload.status;
        return { risk: riskRecord, previous_status: "open", review_paused: false };
      }
      return {};
    },
    confirm: async (opts: { title: string; body: string; confirmLabel: string; cancelLabel: string; tone?: string }) => {
      confirmCalls.push(opts);
      return false;
    },
    readRefusal: () => null,
    surfaceFor: () => null,
    openItem() {}, openPlugin() {}, onRefresh: () => () => {},
    view: { surfaceSlot: () => ({ dispose() {} }) },
    projectTitle: () => "测试项目",
  };
  const ctx = {
    format: { date: (v: string) => v },
    document: { documentElement: { lang: "zh" }, activeElement: null, createElement: () => new FakeElement(), addEventListener() {}, removeEventListener() {} },
    HTMLElement: FakeElement, HTMLInputElement: FakeElement, HTMLTextAreaElement: FakeElement,
    CSS: { escape: (s: string) => s },
    molisWorkRequest: { show() {}, toast() {} },
    window: { addEventListener() {} }, AbortController, CustomEvent, Event, setTimeout, clearTimeout,
  };
  const mount = runInNewContext(pageTextScript("zh", "risk") + "\n" + pageClientScript("risk"), ctx) as (h: typeof host) => void;
  mount(host);
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  await settle();

  // Open risk r1 (which has a scheduled review).
  for (const fn of rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "r1" }, preventDefault() {} });
  await settle();

  const closeBtn = new FakeElement();
  closeBtn.dataset = { rkAct: "set-status", rkValue: "closed" };
  const clickClose = async () => {
    for (const fn of bodyListeners.get("click") ?? []) fn({ target: closeBtn, preventDefault() {} });
    await settle();
  };

  // The review is only paused, so there is nothing to ask first.
  await clickClose();
  assert.deepEqual(statusCalls, [{ risk_id: "r1", status: "closed" }]);
  assert.equal(confirmCalls.length, 0);

  // The same without a review.
  riskRecord.status = "open";
  reviewAnswer = { state: "ok", review: null };
  for (const fn of rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "r1" }, preventDefault() {} });
  await settle();
  statusCalls.length = 0;
  await clickClose();
  assert.equal(confirmCalls.length, 0);
  assert.deepEqual(statusCalls, [{ risk_id: "r1", status: "closed" }]);
  controller.abort();
});

test("Risk UI: setStatus offers an Undo toast that restores previous status and paused review, then rereads", async () => {
  const riskRecord: RiskRecord = {
    risk_id: "r1", title: "关键风险", statement: "可能延期", impact: "high", likelihood: "medium",
    treatment: "", owner_name: null, status: "open", closed_at: null, revision: 1, created_by: "owner",
    created_at: "2026-10-16T00:00:00.000Z", updated_at: "2026-10-16T00:00:00.000Z",
  };
  let nextReviewPaused = true;
  let nextReviewLeft: { task_id: string | null } | undefined;
  let restoreError: unknown = null;
  const calls: Array<{ capability: string; input: Record<string, unknown> }> = [];
  const toasts: Array<{ message: string; options?: { tone?: string; undo?: () => void } }> = [];

  class FakeElement {
    innerHTML = ""; textContent = ""; className = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    hasAttribute(k: string) { return this.attrs.has(k); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    toggleAttribute(k: string, force?: boolean) { const next = force ?? !this.attrs.has(k); if (next) this.attrs.set(k, ""); else this.attrs.delete(k); return next; }
    append() {} appendChild() {} replaceChildren() {} remove() {} contains() { return true; }
    isConnected = true;
    addEventListener() {} removeEventListener() {}
    matches() { return false; }
    closest(selector: string) { return selector === "[data-rk-act]" ? this : null; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }
  const bodyListeners = new Map<string, Array<(event: unknown) => void>>();
  const rootListeners = new Map<string, Array<(event: unknown) => void>>();
  const bodyEl = new FakeElement(), rootEl = new FakeElement();
  rootEl.querySelector = ((sel: string) => sel === "[data-risk-body]" ? bodyEl : null) as never;
  const controller = new AbortController();
  const host = {
    root: rootEl, side: false,
    mountPluginClient: () => ({
      alive: true, signal: controller.signal, own() {},
      listen(target: unknown, name: string, cb: (event: unknown) => void) {
        const map = target === bodyEl ? bodyListeners : rootListeners;
        (map.get(name) ?? map.set(name, []).get(name)!).push(cb);
        return () => {};
      },
    }),
    drafts: { read: async () => null, write: async () => true, remove: async () => {} },
    showToast: (message: string, options?: { tone?: string; undo?: () => void }) => {
      toasts.push({ message, options });
    },
    invokeAction: async (ref: { capability_id: string }, input: Record<string, unknown>) => {
      calls.push({ capability: ref.capability_id, input });
      if (ref.capability_id === "risk.list") return { items: [], next_cursor: null, owners: [] };
      if (ref.capability_id === "risk.get") {
        const id = String(input.risk_id ?? "r1");
        return { risk: id === "r1" ? { ...riskRecord } : { ...riskRecord, risk_id: id, title: "另一个风险", status: "open" }, links: [], events: [] };
      }
      if (ref.capability_id === "risk.review.get") return { state: "ok", review: null };
      if (ref.capability_id === "risk.status.set") {
        const previous_status = riskRecord.status;
        riskRecord.status = input.status as RiskRecord["status"];
        return { risk: { ...riskRecord }, previous_status, review_paused: nextReviewPaused, ...(nextReviewLeft ? { review_left: nextReviewLeft } : {}) };
      }
      if (ref.capability_id === "risk.status.restore") {
        if (restoreError) throw restoreError;
        const previous_status = riskRecord.status;
        riskRecord.status = input.status as RiskRecord["status"];
        return { risk: { ...riskRecord }, previous_status, review_paused: false };
      }
      return {};
    },
    confirm: async () => true,
    readRefusal: () => null,
    surfaceFor: () => null,
    openItem() {}, openPlugin() {}, onRefresh: () => () => {},
    view: { surfaceSlot: () => ({ dispose() {} }) },
    projectTitle: () => "测试项目",
  };
  const ctx = {
    format: { date: (v: string) => v },
    document: { documentElement: { lang: "zh" }, activeElement: null, createElement: () => new FakeElement(), addEventListener() {}, removeEventListener() {} },
    HTMLElement: FakeElement, HTMLInputElement: FakeElement, HTMLTextAreaElement: FakeElement,
    CSS: { escape: (s: string) => s },
    molisWorkRequest: { show() {}, toast() {} },
    window: { addEventListener() {} }, AbortController, CustomEvent, Event, setTimeout, clearTimeout,
  };
  const mount = runInNewContext(pageTextScript("zh", "risk") + "\n" + pageClientScript("risk"), ctx) as (h: typeof host) => void;
  mount(host);
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  await settle();

  // Open risk r1 and close it with a paused scheduled review.
  for (const fn of rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "r1" }, preventDefault() {} });
  await settle();
  calls.length = 0;
  toasts.length = 0;

  const closeBtn = new FakeElement();
  closeBtn.dataset = { rkAct: "set-status", rkValue: "closed" };
  for (const fn of bodyListeners.get("click") ?? []) fn({ target: closeBtn, preventDefault() {} });
  await settle();

  assert.equal(riskRecord.status, "closed");
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0]!.options?.tone, "success");
  assert.equal(typeof toasts[0]!.options?.undo, "function", "closing shows a toast with an Undo callback");

  // Trigger Undo twice: restores once with resume_review: true, then rereads record and review.
  calls.length = 0;
  toasts[0]!.options!.undo!();
  toasts[0]!.options!.undo!();
  await settle();
  assert.deepEqual(calls.map(c => c.capability), ["risk.status.restore", "risk.get", "risk.review.get"]);
  assert.deepEqual({ ...calls[0]!.input }, { risk_id: "r1", status: "open", resume_review: true });
  assert.equal(riskRecord.status, "open");
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1]!.options?.undo, undefined, "undo confirmation toast does not nest another undo");

  // When review_left is reported on close, the warning toast still carries Undo and restores with resume_review: false.
  nextReviewPaused = false;
  nextReviewLeft = { task_id: "t1" };
  calls.length = 0;
  toasts.length = 0;
  for (const fn of bodyListeners.get("click") ?? []) fn({ target: closeBtn, preventDefault() {} });
  await settle();
  assert.equal(toasts.length, 1, "review_left warning does not overwrite a separate toast");
  assert.equal(toasts[0]!.options?.tone, "error");
  assert.equal(typeof toasts[0]!.options?.undo, "function");

  // Even after returning to overview before pressing Undo, Undo restores status and refreshes the overview list.
  const backBtn = new FakeElement();
  backBtn.dataset = { rkAct: "back" };
  for (const fn of bodyListeners.get("click") ?? []) fn({ target: backBtn, preventDefault() {} });
  await settle();
  calls.length = 0;
  toasts[0]!.options!.undo!();
  await settle();
  assert.equal(calls[0]!.capability, "risk.status.restore");
  assert.deepEqual({ ...calls[0]!.input }, { risk_id: "r1", status: "open", resume_review: false });
  assert.ok(calls.some(c => c.capability === "risk.list"), "overview list refreshes after undo from overview");
  assert.equal(riskRecord.status, "open");

  // Permission refusal during Undo re-renders so busy controls are not left disabled.
  nextReviewLeft = undefined;
  for (const fn of rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "r1" }, preventDefault() {} });
  await settle();
  toasts.length = 0;
  for (const fn of bodyListeners.get("click") ?? []) fn({ target: closeBtn, preventDefault() {} });
  await settle();
  restoreError = Object.assign(new Error("forbidden"), { status: 403, code: "actions.forbidden" });
  toasts[0]!.options!.undo!();
  await settle();
  assert.doesNotMatch(bodyEl.innerHTML, /<button[^>]*\bdisabled\b/, "permission refusal on undo re-renders controls enabled");

  // Pressing Undo while viewing a different risk re-renders that risk's controls enabled too.
  restoreError = null;
  riskRecord.status = "open";
  for (const fn of rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "r1" }, preventDefault() {} });
  await settle();
  toasts.length = 0;
  for (const fn of bodyListeners.get("click") ?? []) fn({ target: closeBtn, preventDefault() {} });
  await settle();
  for (const fn of rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "r2" }, preventDefault() {} });
  await settle();
  toasts[0]!.options!.undo!();
  await settle();
  assert.equal(riskRecord.status, "open");
  assert.doesNotMatch(bodyEl.innerHTML, /<button[^>]*\bdisabled\b/, "undo while viewing another risk re-renders controls enabled");
  controller.abort();
});

test("Risk isolates linkSlots, searchTimer, searchSeq and drafts per mounted instance and uses SDK failure toast", async () => {
  const makeRecord = (risk_id: string, title: string, linkedId: string) => ({
    risk: {
      risk_id, title, statement: "stmt", impact: "high", likelihood: "medium",
      treatment: "", owner_name: null, status: "open", closed_at: null, revision: 1, created_by: "owner",
      created_at: "2026-10-16T00:00:00.000Z", updated_at: "2026-10-16T00:00:00.000Z",
    },
    links: [{ subject: { kind: "risk", id: linkedId }, created_at: "2026-10-16T00:00:00.000Z" }],
    events: [],
  });
  class El {
    innerHTML = ""; textContent = ""; className = ""; value = ""; name = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: El[] = [];
    isConnected = true;
    form: { dataset: Record<string, string> } | null = null;
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    hasAttribute(k: string) { return this.attrs.has(k); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    append(...nodes: El[]) { this.children.push(...nodes); }
    appendChild(node: El) { this.children.push(node); return node; }
    replaceChildren(...nodes: El[]) { this.children = [...nodes]; }
    insertAdjacentHTML(_pos: string, html: string) { this.innerHTML += html; }
    remove() { this.isConnected = false; }
    contains() { return true; }
    addEventListener() {} removeEventListener() {}
    matches() { return false; }
    closest() { return null; }
    querySelector(sel: string): El | null { return this.bySelector.get(sel) ?? null; }
    querySelectorAll(sel: string): El[] { return this.allBySelector.get(sel) ?? []; }
    bySelector = new Map<string, El>();
    allBySelector = new Map<string, El[]>();
  }
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const fakeSetTimeout = (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; };
  const fakeClearTimeout = (id?: number) => { if (id !== undefined) timers.delete(id); };
  const toastCalls: Array<{ target: El; error: unknown; fallback?: string }> = [];
  const ctx = {
    format: { date: (v: string) => v },
    document: { documentElement: { lang: "zh" }, activeElement: null, createElement: () => new El(), addEventListener() {}, removeEventListener() {} },
    HTMLElement: El, HTMLInputElement: El, HTMLTextAreaElement: El,
    CSS: { escape: (s: string) => s },
    molisWorkRequest: {
      show() {},
      toast(target: El, error: unknown, fallback?: string) { toastCalls.push({ target, error, fallback }); },
    },
    window: { addEventListener() {} }, AbortController, CustomEvent, Event, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout,
  };
  // Load ONE shared module instance and mount TWO Risk pages in parallel.
  const mount = runInNewContext(pageTextScript("zh", "risk") + "\n" + pageClientScript("risk"), ctx) as (h: unknown) => void;

  const createInstance = (riskId: string, linkedId: string, failAction?: () => unknown) => {
    const bodyEl = new El(), rootEl = new El(), slotEl = new El(), foundEl = new El();
    slotEl.dataset = { kind: "risk", id: linkedId };
    bodyEl.allBySelector.set("[data-rk-link-slot]", [slotEl]);
    bodyEl.bySelector.set("[data-rk-found]", foundEl);
    rootEl.bySelector.set("[data-risk-body]", bodyEl);
    const bodyListeners = new Map<string, Array<(event: unknown) => void>>();
    const rootListeners = new Map<string, Array<(event: unknown) => void>>();
    const ownCleanups: Array<() => void> = [];
    const controller = new AbortController();
    const scope = {
      alive: true, signal: controller.signal,
      own(fn: () => void) { ownCleanups.push(fn); },
      listen(target: unknown, name: string, cb: (event: unknown) => void) {
        const map = target === bodyEl ? bodyListeners : rootListeners;
        (map.get(name) ?? map.set(name, []).get(name)!).push(cb);
        return () => {};
      },
    };
    const disposed: string[] = [];
    const findQueries: string[] = [];
    const host = {
      root: rootEl, side: false,
      mountPluginClient: () => scope,
      drafts: { read: async () => null, write: async () => true, remove: async () => {} },
      invokeAction: async (ref: { capability_id: string }, input: Record<string, unknown>) => {
        if (ref.capability_id === "risk.list") return { items: [], next_cursor: null, owners: [] };
        if (ref.capability_id === "risk.get") return makeRecord(riskId, riskId, linkedId);
        if (ref.capability_id === "risk.review.get") return { state: "ok", review: null };
        if (ref.capability_id === "risk.links.find") {
          findQueries.push(String(input.query ?? ""));
          return { items: [{ kind: "risk", id: `hit-${riskId}`, label: `Hit ${riskId}`, plugin_title: "Risk", snippet: "" }], next_cursor: null };
        }
        if (ref.capability_id === "risk.status.set" && failAction) throw failAction();
        return {};
      },
      confirm: async () => true,
      readRefusal: () => null,
      surfaceFor: () => null,
      openItem() {}, openPlugin() {}, onRefresh: () => () => {},
      view: {
        surfaceSlot(_el: unknown, opts: { subjects: readonly { id: string }[] }) {
          const id = opts.subjects[0]?.id ?? "";
          return { ready: Promise.resolve(), dispose() { disposed.push(id); } };
        },
      },
      projectTitle: () => "测试项目",
    };
    mount(host);
    const unmount = () => {
      scope.alive = false;
      controller.abort();
      for (const fn of ownCleanups) fn();
    };
    return { rootEl, bodyEl, foundEl, bodyListeners, rootListeners, disposed, findQueries, unmount };
  };

  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  let failureToThrow: unknown = null;
  const pageA = createInstance("rA", "link-A", () => failureToThrow);
  const pageB = createInstance("rB", "link-B");
  await settle();

  // Open distinct records with linked surfaceSlots in both instances.
  for (const fn of pageA.rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "rA" }, preventDefault() {} });
  for (const fn of pageB.rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "rB" }, preventDefault() {} });
  await settle();
  const disposedBOnOpen = pageB.disposed.length;

  // Type link searches in both instances concurrently; neither timer or sequence interferes with the other.
  const inputA = new El(); inputA.value = "alpha"; inputA.form = { dataset: { rkForm: "link-search" } };
  const inputB = new El(); inputB.value = "beta"; inputB.form = { dataset: { rkForm: "link-search" } };
  for (const fn of pageA.bodyListeners.get("input") ?? []) fn({ target: inputA });
  for (const fn of pageB.bodyListeners.get("input") ?? []) fn({ target: inputB });
  assert.equal(timers.size >= 2, true, "each instance schedules its own searchTimer without clearing the other's");

  // Unmounting pageA disposes only pageA's linkSlots and cancels only pageA's searchTimer.
  pageA.unmount();
  assert.equal(pageA.disposed.includes("link-A"), true, "unmounting pageA disposes pageA's linkSlots");
  assert.equal(pageB.disposed.length, disposedBOnOpen, "unmounting pageA must not dispose pageB's linkSlots");

  // Firing remaining timers executes pageB's search only.
  for (const [, fn] of [...timers]) fn();
  await settle();
  assert.deepEqual(pageA.findQueries, [], "pageA's cleared searchTimer never runs");
  assert.deepEqual(pageB.findQueries, ["beta"], "pageB's searchTimer and searchSeq stay intact");

  // SDK createFailureToast: real failure renders on [data-failure-toast] and AbortError stays quiet.
  const pageC = createInstance("rC", "link-C", () => failureToThrow);
  await settle();
  for (const fn of pageC.rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId: "rC" }, preventDefault() {} });
  await settle();
  const btn = new El();
  btn.dataset = { rkAct: "set-status", rkValue: "mitigating" };
  btn.closest = ((sel: string) => sel === "[data-rk-act]" ? btn : null) as never;

  failureToThrow = new DOMException("aborted", "AbortError");
  for (const fn of pageC.bodyListeners.get("click") ?? []) fn({ target: btn, preventDefault() {} });
  await settle();
  assert.equal(toastCalls.length, 0, "AbortError produces no failure toast");

  failureToThrow = Object.assign(new Error("boom"), { status: 500, code: "risk.failed" });
  for (const fn of pageC.bodyListeners.get("click") ?? []) fn({ target: btn, preventDefault() {} });
  await settle();
  assert.equal(toastCalls.length, 1, "real failure uses SDK createFailureToast");
  assert.equal(toastCalls[0]!.target.dataset.failureToast, "");
  assert.equal(toastCalls[0]!.target.isConnected, true);

  pageC.unmount();
  assert.equal(toastCalls[0]!.target.isConnected, false, "unmounting removes SDK failure toast");
  pageB.unmount();
});

test("91B-2 Risk UI: a review round that ends while its risk is open is marked once, where its answer stands", async () => {
  const record = (risk_id: string) => ({ risk: { risk_id, title: risk_id, statement: "stmt", impact: "high", likelihood: "medium", treatment: "", owner_name: null,
    status: "mitigating", closed_at: null, revision: 1, created_by: "owner", created_at: "2026-10-16T00:00:00.000Z", updated_at: "2026-10-16T00:00:00.000Z" }, links: [], events: [] });
  const waiting: RiskReview = { task_id: "t1", at: "2026-12-01T09:00:00.000Z", state: "scheduled", focus: "", last_run_at: null, result: null, failed: false, problem: null, work_id: null };
  const ended = (at: string): RiskReview => ({ ...waiting, state: "done", last_run_at: at, result: { text: "Nothing new", at } });
  let review: RiskReview = waiting;
  class El {
    innerHTML = ""; outerHTML = ""; textContent = ""; className = ""; value = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    isConnected = true;
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    hasAttribute(k: string) { return this.attrs.has(k); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    append() {} appendChild(node: El) { return node; } replaceChildren() {} remove() {} contains() { return true; }
    addEventListener() {} removeEventListener() {}
    matches() { return false; }
    closest() { return null; }
    bySelector = new Map<string, El>();
    querySelector(sel: string): El | null { return this.bySelector.get(sel) ?? null; }
    querySelectorAll(): El[] { return []; }
  }
  const body = new El(), root = new El(), section = new El(), result = new El();
  root.bySelector.set("[data-risk-body]", body);
  body.bySelector.set("[data-rk-section=review]", section);
  body.bySelector.set("[data-rk-section=review] [data-rk-result]", result);
  const marks: string[] = [];
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  let refresh: ((change: { signal: AbortSignal }) => Promise<void>) | undefined;
  const controller = new AbortController();
  const host = {
    root, side: false,
    mountPluginClient: () => ({ alive: true, signal: controller.signal, own() {},
      listen(_target: unknown, name: string, cb: (event: unknown) => void) { (listeners.get(name) ?? listeners.set(name, []).get(name)!).push(cb); return () => {}; } }),
    drafts: { read: async () => null, write: async () => true, remove: async () => {} },
    invokeAction: async (ref: { capability_id: string }, input: { risk_id?: string }) => {
      if (ref.capability_id === "risk.list") return { items: [], next_cursor: null, owners: [] };
      if (ref.capability_id === "risk.get") return record(input.risk_id ?? "");
      if (ref.capability_id === "risk.review.get") return { state: "ok", review };
      return {};
    },
    confirm: async () => true, readRefusal: () => null, surfaceFor: () => null, openItem() {}, openPlugin() {},
    onRefresh: (cb: typeof refresh) => { refresh = cb; return () => {}; },
    view: { surfaceSlot: () => ({ dispose() {} }) },
  };
  const ctx = {
    format: { date: (v: string) => v },
    document: { documentElement: { lang: "zh" }, activeElement: null, createElement: () => new El(), addEventListener() {}, removeEventListener() {} },
    HTMLElement: El, HTMLInputElement: El, HTMLTextAreaElement: El, CSS: { escape: (s: string) => s },
    window: { addEventListener() {}, molisCraft: { ask: (node: unknown) => marks.push(`ask:${node === result}`), land: (node: unknown) => marks.push(`land:${node === result}`) } },
    AbortController, CustomEvent, Event, setTimeout, clearTimeout,
  };
  const mount = runInNewContext(pageTextScript("zh", "risk") + "\n" + pageClientScript("risk"), ctx) as (h: typeof host) => void;
  mount(host);
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const openRisk = async (itemId: string) => { for (const fn of listeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId }, preventDefault() {} }); await settle(); };
  const again = async () => { await refresh!({ signal: controller.signal }); await settle(); };
  await settle();

  await openRisk("r1");
  assert.deepEqual(marks, [], "a review read for the first time is not news");
  review = ended("2026-12-01T09:05:00.000Z");
  await again();
  assert.deepEqual(marks, ["land:true"], "the answer is seen arriving");
  assert.ok(section.outerHTML.includes("data-rk-result"), "the redrawn review section carries the result the ring is put on");
  body.innerHTML = section.outerHTML = "as drawn";
  await again();
  assert.deepEqual(marks, ["land:true"], "reading the same answer again marks nothing");
  assert.deepEqual([body.innerHTML, section.outerHTML], ["as drawn", "as drawn"], "a refresh that reads the same risk leaves the page's controls in place");
  review = ended("2026-12-08T09:05:00.000Z");
  await again();
  assert.deepEqual(marks, ["land:true", "land:true"], "the next round's answer is seen arriving too");
  await openRisk("r2");
  assert.deepEqual(marks, ["land:true", "land:true"], "another risk opened with its conclusion already there is not news");
  controller.abort();
});

test("P2-9 Risk UI: molis-work:select-item guards unsaved edits and quiet restores before switching records", async () => {
  const makeRisk = (risk_id: string, title: string): RiskRecord => ({
    risk_id, title, statement: "原始描述", impact: "high", likelihood: "medium",
    treatment: "", owner_name: null, status: "open", closed_at: null, revision: 1, created_by: "owner",
    created_at: "2026-10-16T00:00:00.000Z", updated_at: "2026-10-16T00:00:00.000Z",
  });
  let confirmAnswer = false;
  const confirmCalls: Array<{ title: string; body: string }> = [];
  const getCalls: string[] = [];

  class FakeElement {
    innerHTML = ""; textContent = ""; className = ""; value = ""; name = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    form: { dataset: Record<string, string> } | null = null;
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    hasAttribute(k: string) { return this.attrs.has(k); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    toggleAttribute(k: string, force?: boolean) { const next = force ?? !this.attrs.has(k); if (next) this.attrs.set(k, ""); else this.attrs.delete(k); return next; }
    append() {} appendChild() {} replaceChildren() {} remove() {} contains() { return true; }
    isConnected = true;
    addEventListener() {} removeEventListener() {}
    matches() { return false; }
    closest(selector: string) { return selector === "[data-rk-act]" ? this : null; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }
  const bodyListeners = new Map<string, Array<(event: unknown) => void>>();
  const rootListeners = new Map<string, Array<(event: unknown) => void>>();
  const bodyEl = new FakeElement(), rootEl = new FakeElement();
  rootEl.querySelector = ((sel: string) => sel === "[data-risk-body]" ? bodyEl : null) as never;
  const controller = new AbortController();
  const host = {
    root: rootEl, side: false,
    mountPluginClient: () => ({
      alive: true, signal: controller.signal, own() {},
      listen(target: unknown, name: string, cb: (event: unknown) => void) {
        const map = target === bodyEl ? bodyListeners : rootListeners;
        (map.get(name) ?? map.set(name, []).get(name)!).push(cb);
        return () => {};
      },
    }),
    drafts: { read: async () => null, write: async () => {}, compareAndSwap: async () => true },
    invokeAction: async (ref: { capability_id: string }, input: { risk_id?: string }) => {
      if (ref.capability_id === "risk.list") return { items: [], next_cursor: null, owners: [] };
      if (ref.capability_id === "risk.get") {
        const id = input.risk_id ?? "r1";
        getCalls.push(id);
        return { risk: makeRisk(id, id === "r1" ? "风险一" : "风险二"), links: [], events: [] };
      }
      if (ref.capability_id === "risk.review.get") return { state: "ok", review: null };
      return {};
    },
    confirm: async (opts: { title: string; body: string }) => {
      confirmCalls.push(opts);
      return confirmAnswer;
    },
    readRefusal: () => null,
    surfaceFor: () => null,
    openItem() {}, openPlugin() {}, onRefresh: () => () => {},
    view: { surfaceSlot: () => ({ dispose() {} }) },
    projectTitle: () => "测试项目",
  };
  const ctx = {
    format: { date: (v: string) => v },
    document: { documentElement: { lang: "zh" }, activeElement: null, createElement: () => new FakeElement(), addEventListener() {}, removeEventListener() {} },
    HTMLElement: FakeElement, HTMLInputElement: FakeElement, HTMLTextAreaElement: FakeElement,
    CSS: { escape: (s: string) => s },
    molisWorkRequest: { show() {}, toast() {} },
    window: { addEventListener() {} }, AbortController, CustomEvent, Event, setTimeout, clearTimeout,
  };
  const mount = runInNewContext(pageTextScript("zh", "risk") + "\n" + pageClientScript("risk"), ctx) as (h: typeof host) => void;
  mount(host);
  const settle = async () => { for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  await settle();

  const selectItem = async (itemId: string, quiet = false) => {
    for (const fn of rootListeners.get("molis-work:select-item") ?? []) fn({ detail: { itemId, quiet }, preventDefault() {} });
    await settle();
  };

  // Open r1 and type an unsent progress note.
  await selectItem("r1");
  assert.deepEqual(getCalls, ["r1"]);
  const noteInput = new FakeElement();
  noteInput.name = "note";
  noteInput.value = "正在填写的进展";
  noteInput.form = { dataset: { rkForm: "note" } };
  for (const fn of bodyListeners.get("input") ?? []) fn({ target: noteInput });
  await settle();

  // Quiet select-item for another risk must not prompt or discard the note.
  await selectItem("r2", true);
  assert.equal(confirmCalls.length, 0, "quiet select-item does not disturb unsaved note");
  assert.deepEqual(getCalls, ["r1"]);

  // Explicit select-item for r2 prompts; cancelling stays on r1.
  await selectItem("r2");
  assert.equal(confirmCalls.length, 1);
  assert.deepEqual(getCalls, ["r1"], "cancelling confirm stays on r1");

  // Confirming switches to r2.
  confirmAnswer = true;
  await selectItem("r2");
  assert.equal(confirmCalls.length, 2);
  assert.deepEqual(getCalls, ["r1", "r2"], "confirming switches to r2");
  controller.abort();
});
