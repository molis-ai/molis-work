import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { createProjectGuidance, pendingTeamGuidanceRevisions, projectGuidanceReplica, writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

// The project guidance's own sync collection (contract-design §9, batch 44 item 2): until batch 44 it travelled inside Goals'
// `project_goals`; now the platform carries it, so a second device has it whichever plugins either device's project enables.

const at = "2026-11-18T09:00:00.000Z";
const write = { reason: "项目边界", confirmation_summary: "用户确认" };

function library(t: TestContext, trackTeamDrafts=false) {
  const directory = mkdtempSync(join(tmpdir(), "guidance-sync-"));
  const store = new LocalProjectDatabase(join(directory, "molis-work.db"));
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  writeProjectRoot(store.db, "p1", at);
  const guidance = createProjectGuidance({ db: store.db, journal: new LocalSqliteJournal(store.db), now: () => new Date(at), trackTeamDrafts,
    requestHash: value => createHash("sha256").update(canonicalJsonText(value)!).digest("hex") });
  return { db: store.db, guidance };
}

test("PEQ-01 the guidance collection carries entries and revisions, refuses a revoked selection, and keeps a changed revision as a conflict", t => {
  const from = library(t), to = library(t);
  const sender = projectGuidanceReplica(from.db, "p1", "same-space", () => undefined);
  let revoke = false;
  const receiver = projectGuidanceReplica(to.db, "p1", "same-space", () => {
    if (revoke) throw new ActionError("actions.forbidden", "sync selection revoked", { text_key: "" });
  });

  const added = from.guidance.add("p1", "person", { ...write, kind: "constraint", content: "保留源文件。", source_refs: [], idempotency_key: "add" });
  const first = sender.next()!;
  assert.ok(first, "a write marks the collection");
  receiver.receive({ ...first, revision: 1 });
  receiver.receive({ ...first, revision: 1 }, { retry: true });
  sender.acknowledge(first.key, first.operationId, 1);
  assert.deepEqual(to.guidance.read("p1").entries.map(entry => [entry.guidance_id, entry.revision, entry.content]), [[added.entry.guidance_id, 1, "保留源文件。"]]);
  assert.match(projectGuidancePrompt(to.guidance.read("p1").entries), /保留源文件/, "the second device starts its Runs with it");

  from.guidance.update("p1", "person", { ...write, guidance_id: added.entry.guidance_id, action: "edit", kind: "constraint", content: "保留源文件和备份。",
    idempotency_key: "edit" });
  const second = sender.next()!;
  const before = receiver.cursor();
  assert.equal(before, 1);
  revoke = true;
  assert.throws(() => receiver.receive({ ...second, revision: 2 }), { code: "actions.forbidden" });
  assert.throws(() => receiver.cursor(), { code: "actions.forbidden" });
  revoke = false;
  assert.equal(receiver.cursor(), before);
  receiver.receive({ ...second, revision: 2 });
  const copied = to.guidance.read("p1");
  assert.deepEqual(copied.entries.map(entry => [entry.revision, entry.content]), [[2, "保留源文件和备份。"]]);
  assert.deepEqual(copied.revisions.map(revision => revision.revision).sort(), [1, 2], "every revision travels");

  // A revision is history: the same revision with other words is not applied, and the copy keeps what it had.
  const altered = structuredClone(second.value) as { revisions: Array<{ revision: number; content: string; content_hash: string }> };
  const changed = altered.revisions.find(revision => revision.revision === 2)!;
  changed.content = "另一段话。"; changed.content_hash = createHash("sha256").update(changed.content).digest("hex");
  receiver.receive({ ...second, base: 2, revision: 3, operationId: "changed", value: altered });
  assert.equal(receiver.conflicts().length, 1);
  assert.deepEqual(to.guidance.read("p1").revisions.find(revision => revision.revision === 2)?.content, "保留源文件和备份。");
});

test('T2-02 neither a foreign team copy nor a different project is retained as a guidance branch',t=>{
  const writer=library(t), target=library(t);
  const sender=projectGuidanceReplica(writer.db,'p1','other-team',()=>{});
  const receiver=projectGuidanceReplica(target.db,'p1','my-team',()=>{});
  writer.guidance.add('p1','member',{...write,kind:'constraint',content:'Other team guidance',idempotency_key:'team-guidance'});
  const sent=sender.next()!;
  assert.throws(()=>receiver.receive({...sent,revision:1}),{code:'actions.input_invalid'});
  assert.throws(()=>receiver.receive({...sent,key:JSON.stringify(['p2','project_guidance','p2']),revision:1}),{code:'actions.input_invalid'});
  assert.equal(receiver.cursor(),0);
  assert.deepEqual(receiver.counts(),{pending:0,conflicts:0});
  assert.deepEqual(receiver.recoveries!(),[]);
  assert.deepEqual(target.guidance.read('p1').entries,[]);
});

test('T2-02 accepting a compared same-revision guidance conflict keeps the losing branch for review', t => {
  const owner = library(t, true), member = library(t, true);
  const sender = projectGuidanceReplica(owner.db, 'p1', 'tenant', () => {});
  const receiver = projectGuidanceReplica(member.db, 'p1', 'tenant', () => {});
  const { entry } = owner.guidance.add('p1', LOCAL_PERSON_ACTOR_ID, { ...write, kind: 'constraint', content: 'Shared original', idempotency_key: 'create' });
  const baseline = sender.next()!;
  receiver.receive({ ...baseline, revision: 1 });
  sender.acknowledge(baseline.key, baseline.operationId, 1);

  for (const [copy, content] of [[owner, 'Owner chosen branch'], [member, 'Member retained branch']] as const) {
    const edited = copy.guidance.update('p1', LOCAL_PERSON_ACTOR_ID, { ...write, guidance_id: entry.guidance_id, action: 'edit',
      kind: 'constraint', content, idempotency_key: 'concurrent-edit' });
    assert.equal(edited.entry.revision, 2);
  }
  const published = sender.next()!;
  const event = { ...published, revision: 2 };
  sender.acknowledge(published.key, published.operationId, 2);
  receiver.receive(event);
  const comparison = receiver.inspectConflict!(event.key)!;
  assert.equal(comparison.revision, 2);
  assert.equal(member.guidance.read('p1').entries[0]?.content, 'Member retained branch');
  assert.deepEqual(pendingTeamGuidanceRevisions(member.db).map(row => row.content), ['Member retained branch']);
  assert.throws(() => receiver.resolve(event.key, 'remote', comparison.revision, '0'.repeat(64)), {
    code: 'sync_journal.sync_conflict', text_key: 'workbench.sync-error.comparison-changed',
    details: { reason: 'sync.comparison_changed', sync_waiting: false },
  });
  assert.deepEqual(receiver.counts(), {pending: 1, conflicts: 1});

  receiver.resolve(event.key, 'remote', comparison.revision, comparison.state);
  assert.deepEqual(receiver.counts(), {pending: 0, conflicts: 0});
  assert.deepEqual(pendingTeamGuidanceRevisions(member.db), []);
  assert.deepEqual(member.guidance.read('p1'), owner.guidance.read('p1'));
  const [recovery] = receiver.recoveries!();
  const retained = receiver.inspectRecovery!(recovery!.id);
  assert.deepEqual(retained?.local, comparison.local);
  assert.deepEqual(retained?.remote, comparison.remote);
  receiver.receive(event, { retry: true });
  assert.deepEqual(member.guidance.read('p1'), owner.guidance.read('p1'));
});

test('T7 a team guidance receipt removes only its local draft prefix and received entries are never rescued as drafts',t=>{
  const writer=library(t,true),target=library(t,true);
  const sender=projectGuidanceReplica(writer.db,'p1','tenant',()=>{});
  const receiver=projectGuidanceReplica(target.db,'p1','tenant',()=>{});
  const first=writer.guidance.add('p1',LOCAL_PERSON_ACTOR_ID,{...write,kind:'constraint',content:'Local draft',idempotency_key:'first'});
  const frozen=sender.next()!;
  writer.guidance.update('p1',LOCAL_PERSON_ACTOR_ID,{...write,guidance_id:first.entry.guidance_id,action:'edit',kind:'constraint',
    content:'Local draft plus an edit',idempotency_key:'second'});
  assert.deepEqual(pendingTeamGuidanceRevisions(writer.db).map(row=>[row.revision,row.content]),[[1,'Local draft'],[2,'Local draft plus an edit']]);

  receiver.receive({...frozen,revision:1});
  sender.acknowledge(frozen.key,frozen.operationId,1);
  assert.deepEqual(pendingTeamGuidanceRevisions(target.db),[]);
  assert.deepEqual(pendingTeamGuidanceRevisions(writer.db).map(row=>[row.revision,row.previous,row.content]),[[2,'Local draft','Local draft plus an edit']]);
  const later=sender.next()!;
  sender.acknowledge(later.key,later.operationId,2);
  assert.deepEqual(pendingTeamGuidanceRevisions(writer.db),[]);
});

test('S-02 rules each device added by itself all stay, whichever order they meet in; one changed on both waits for the person', t => {
  const devices = [library(t), library(t)] as const;
  const replicas = devices.map(device => projectGuidanceReplica(device.db, 'p1', 'space', () => {}));
  let revision = 0;
  const log: Parameters<(typeof replicas)[number]['receive']>[0][] = [];
  const settle = () => { for (let round = 0; round < 3; round++) for (const replica of replicas) {
    for (const event of log) if (event.revision > replica.cursor()) replica.receive(event);
    for (let change = replica.next(); change; change = replica.next()) { log.push({ ...change, revision: ++revision }); replica.acknowledge(change.key, change.operationId, revision); }
  } };
  const add = (device: number, content: string, key: string) =>
    devices[device]!.guidance.add('p1', 'person', { ...write, kind: 'constraint', content, idempotency_key: key }).entry;
  add(0, 'Shared', 'shared'); settle();
  // Both take the next position, and both add one rule in the same words.
  add(0, 'From A', 'a'); add(1, 'From B', 'b');
  const twice = [add(0, 'Same words', 'same'), add(1, 'Same words', 'same')];
  settle();
  const contents = (device: number) => devices[device]!.guidance.read('p1').entries.map(entry => entry.content);
  assert.deepEqual([...contents(0)].sort(), ['From A', 'From B', 'Same words', 'Same words', 'Shared']);
  assert.deepEqual(contents(0), contents(1), 'both devices list them in one order');
  assert.deepEqual(replicas.map(replica => replica.counts()), [{ pending: 0, conflicts: 0 }, { pending: 0, conflicts: 0 }]);
  // The spare one can be stopped, though its twin says the same.
  devices[0].guidance.update('p1', 'person', { ...write, guidance_id: twice[1]!.guidance_id, action: 'deactivate', idempotency_key: 'stop-spare' });
  settle();
  assert.deepEqual(devices[1].guidance.read('p1').entries.filter(entry => entry.active && entry.content === 'Same words').map(entry => entry.guidance_id), [twice[0]!.guidance_id]);
  // Still refused where it would make a second one on purpose.
  assert.throws(() => devices[0].guidance.update('p1', 'person', { ...write, guidance_id: twice[1]!.guidance_id, action: 'edit', kind: 'constraint', content: 'Shared', idempotency_key: 'copy' }),
    { code: 'projects.guidance.duplicate' });
});

test("a repeated addition keeps the active copy when another device's earlier copy is disabled", t => {
  const left = library(t), right = library(t);
  const peers = [left, right].map(device => projectGuidanceReplica(device.db, "p1", "same-space", () => {}));
  const rule = { kind: "constraint" as const, content: "保留原文。\r\n  Keep　原文。", idempotency_key: "add" };
  for (const device of [left, right]) device.guidance.add("p1", LOCAL_PERSON_ACTOR_ID, rule);
  peers[1]!.receive({ ...peers[0]!.next()!, revision: 1 });
  const [first, other] = right.guidance.read("p1").entries;
  assert.ok(first && other);
  right.guidance.update("p1", LOCAL_PERSON_ACTOR_ID, { guidance_id: first.guidance_id, action: "deactivate", idempotency_key: "disable" });
  const before = right.guidance.read("p1");
  const repeated = right.guidance.add("p1", LOCAL_PERSON_ACTOR_ID, { ...rule, idempotency_key: "repeat" });
  assert.equal(repeated.created, false);
  assert.equal(repeated.changed, false);
  assert.deepEqual(repeated.entry, other);
  assert.deepEqual(right.guidance.read("p1"), before);
  const { proposal } = right.guidance.propose("p1", "assistant", { ...rule, action: "add", idempotency_key: "propose" });
  const accepted = right.guidance.decide("p1", LOCAL_PERSON_ACTOR_ID, { proposal_id: proposal.proposal_id, decision: "accept" });
  assert.equal(accepted.applied, null);
  assert.deepEqual(accepted.entry, other);
  assert.deepEqual(right.guidance.read("p1"), before);
});

test("an incomplete or inconsistent guidance history never replaces confirmed text, including after comparison", t => {
  const source = library(t);
  const sender = projectGuidanceReplica(source.db, "p1", "same-space", () => {});
  const { entry } = source.guidance.add("p1", LOCAL_PERSON_ACTOR_ID, { kind: "constraint", content: "Original", idempotency_key: "original" });
  source.guidance.update("p1", LOCAL_PERSON_ACTOR_ID, {
    action: "edit", kind: "constraint", guidance_id: entry.guidance_id, content: "Changed", idempotency_key: "edit",
  });
  const change = sender.next()!;
  for (const variant of ["missing", "partial", "mismatch", "future", "orphan"] as const) {
    const target = library(t);
    const receiver = projectGuidanceReplica(target.db, "p1", "same-space", () => {});
    target.guidance.add("p1", LOCAL_PERSON_ACTOR_ID, { kind: "constraint", content: "From this device", idempotency_key: "local" });
    const before = target.guidance.read("p1");
    const copy = structuredClone(change.value) as { entries: { revision: number }[]; revisions: { active: number }[] };
    switch (variant) {
      case "missing": copy.revisions = []; break;
      case "partial": copy.revisions.shift(); break;
      case "mismatch": copy.revisions[1]!.active = 0; break;
      case "future": copy.entries[0]!.revision = 1; break;
      case "orphan": copy.entries = []; break;
    }
    receiver.receive({ ...change, revision: 1, value: copy });
    assert.deepEqual(target.guidance.read("p1"), before, variant);
    assert.deepEqual(receiver.counts(), { pending: 1, conflicts: 1 });
    const comparison = receiver.inspectConflict!(change.key)!;
    assert.throws(() => receiver.resolve(change.key, "remote", comparison.revision, comparison.state), { code: "actions.input_invalid" });
    assert.deepEqual(target.guidance.read("p1"), before, variant);
    assert.deepEqual(receiver.counts(), { pending: 1, conflicts: 1 });
    receiver.resolve(change.key, "local", comparison.revision, comparison.state);
    assert.deepEqual(target.guidance.read("p1"), before);
  }
});
