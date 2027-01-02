import assert from 'node:assert/strict';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fixture, work, comparable, approvalSelections } from './fixtures/personal-goals-sync.js';
import { goalSyncSelection as selection, goalWire, runtimeGoalSync } from './fixtures/runtime-goal-sync.js';
import { hostGoalReviews } from './fixtures/project-review-entry.js';
import { MolisWorkServer } from '@molis-ai/molis-work-app-desktop';
import { molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host/testing';
import type { ProjectReplicaRows } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { ReviewRequest } from '@molis-ai/molis-work-contracts/platform/ui';
import type { TrustedReviewCommand } from '@molis-ai/molis-work-contracts/services/project-approvals';
import { createContextLedger } from '@molis-ai/molis-work-module-context-ledger';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { goalsActions, goalsManifest } from '@molis-ai/molis-work-plugin-goals';
import { projectApprovalRules, projectReviewDecisions } from '@molis-ai/molis-work-service-permissions';
import { ensureStorageSpace } from '@molis-ai/molis-work-storage';

test('GSYNC-01 GSYNC-02 GSYNC-03 GSYNC-04 restore completed Goals, graph, history, proposal and precise references (since batch 44 the guidance travels in the platform collection)', async t => {
  const f = await fixture(t), p = f.project.project_id;
  f.edit(0, (app, _db, goalsDb) => {
    work(app, p);
    app.goalEvents.createIntent({ project_id: p, goal_id: 'child', title: '子目标', actor_id: 'runtime-1', actor_kind: 'runtime', idempotency_key: 'child' });
    app.goals.commands.addRelation(p, { from_goal_id: 'child', to_goal_id: 'goal-main', type: 'part_of', reason: '包含' }, { actor_id: 'alice', idempotency_key: 'relation' });
    app.setActiveGoal(p, { goal_id: 'child', reason: '定位' }, { actor_id: 'alice', idempotency_key: 'active' });
    app.saveProjectApproval(p, 'alice', true, 'Reviewed project rule');
    app.goalTreeSubmission.submitGoalTreeProposal({ project_id: p, root_goal_id: 'goal-main', actor_id: 'runtime-1', summary: '待确认结构', idempotency_key: 'proposal', items: [{ item_id: 'proposed-child', kind: 'goal', operation: 'create', payload: { goal_id: 'proposed', title: '未执行的提案', outcome: '用户决定后创建' }, source_refs: ['conversation://plan'], reason: '候选', confidence: 1, affected_objects: [{ object_type: 'goal', object_id: 'proposed' }] }] });
    app.goalInputs.register({ binding_id: 'input', project_id: p, goal_id: 'goal-main', input_name: '资料', source_type: 'feed_item', source_ref: 'feed-item:missing-feed', snapshot_digest: null, state: 'confirmed', reason: '引用', created_by: 'alice', created_at: new Date().toISOString() });
    const ledger = createContextLedger(goalsDb.db, { authorize: () => true }), access = { actor_id: 'alice', scope: { kind: 'personal' as const, id: p } };
    ledger.commands.put(access, { key: 'output', type: 'goal.output', source: { module: 'plugins', plugin_id: '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891', object_type: 'goal', id: 'goal-main', version: null, scope: access.scope }, target: { module: 'artifacts', id: crypto.randomUUID(), version: null, scope: access.scope }, cause: '交付' });
    ledger.commands.remove(access, 'output', '移除');
    goalsDb.appendEvent({ eventId: 'local-only-source', projectId: p, actorId: 'alice', type: 'artifact.local_note', objectType: 'artifact', objectId: 'private', reason: 'not Goal', payload: {}, at: new Date().toISOString() });
  });
  assert.equal(f.events.length, 0);
  await f.clients[0]!.save({...f.clients[0]!.policy(),selections:approvalSelections});
  assert.ok(f.replica(0,replica=>replica.counts().pending)>0,'real user facts always create a local upload');
  await f.run();
  const conflicts = f.clients[1]!.status().collections[0]!.conflicts;
  assert.deepEqual(conflicts, []);
  const source = f.edit(0, app => app.goalEvents.readState(p, 'goal-main'));
  const restored = f.edit(1, (app, db, goalsDb) => {
    const applied = app.goalEvents.readState(p, 'goal-main').applied_decisions[0]!;
    assert.equal(projectReviewDecisions(db.db, p).findCommitted(applied.governance_decision_id)?.actor_id, 'alice');
    assert.equal(projectApprovalRules(db.db, p).read().rules[0]?.requires_person, true);
    assert.equal(app.goalInputs.list()[0]!.source_ref, 'feed-item:missing-feed');
    assert.equal(app.snapshot(p).goals.some(g => g.goal_id === 'proposed'), false, 'receiving a proposal does not execute it');
    assert.equal(goalsDb.readEventsDescending(p).some(e => e.event_id === 'local-only-source'), false);
    const ledger = createContextLedger(goalsDb.db, { authorize: () => true });
    assert.deepEqual(ledger.query.history({ actor_id: 'alice', scope: { kind: 'personal', id: p } }, 'output').map(e => [e.revision, e.state]), [[1, 'active'], [2, 'removed']]);
    return app.goalEvents.readState(p, 'goal-main');
  });
  assert.deepEqual(comparable(restored), comparable(source));
  const { cursor: targetCursor, ...targetSnapshot } = f.edit(1, app => app.snapshot(p));
  const { cursor: sourceCursor, ...sourceSnapshot } = f.edit(0, app => app.snapshot(p));
  assert.ok(sourceCursor > 0 && targetCursor > 0);
  const sourceEvents=f.edit(0,(_app,_db,goalsDb)=>goalsDb.readEventsDescending(p).filter(e=>e.type.startsWith(selection.plugin_uuid+':')).map(e=>e.event_id).sort());
  const targetEvents=f.edit(1,(_app,_db,goalsDb)=>goalsDb.readEventsDescending(p).map(e=>e.event_id).sort());
  assert.deepEqual(targetEvents,sourceEvents,'all Goal journal events, and no foreign owner history, are restored');
  assert.deepEqual(comparable(targetSnapshot), comparable(sourceSnapshot));
  assert.ok(JSON.stringify(f.events[0]!.value).includes('@event:'));
  assert.ok(f.approvalEvents.length > 0);
  const n = f.events.length; await f.run(); assert.equal(f.events.length, n, 'no replication echo');
  assert.equal(f.replica(1, r => r.counts().pending), 0);
});

test('GSYNC-06 policy is opt-in, disabling retains data, foreign accounts and local spaces are refused', async t => {
  const f = await fixture(t);
  const p = f.project.project_id;
  f.edit(0, app => work(app, p));
  await f.clients[0]!.run();
  assert.equal(f.events.length, 0);
  await f.enable();
  const n = f.events.length;
  await f.clients[0]!.save({ ...f.clients[0]!.policy(), selections: [] });
  f.edit(0, app => app.goalEvents.createIntent({ project_id: p, goal_id: 'offline-only', title: '暂停后修改', actor_id: 'runtime-1', actor_kind: 'runtime', idempotency_key: 'pause' }));
  await f.run();
  assert.equal(f.events.length, n);
  assert.ok(f.edit(1, app => app.goalQueries.getGoal(p, 'goal-main')));
  assert.throws(() => f.edit(1, app => app.goalQueries.getGoal(p, 'offline-only')), { code: 'goals.not_found' });
  assert.throws(() => runtimeGoalSync(f.homes[0]!, f.space.spaceId, 'bob', () => {}), { message: "SYNC_PERSONAL_SPACE_REQUIRED" });
  const local = join(f.homes[0]!, 'local-test');
  ensureStorageSpace(local);
  assert.throws(() => runtimeGoalSync(local, f.space.spaceId, 'alice', () => {}), { message: "SYNC_PERSONAL_SPACE_REQUIRED" });
});

test('GSYNC-04 GSYNC-05 offline archive/trash, lost receipts, restart and explicit concurrent resolution', async t => {
  const f = await fixture(t);
  const p = f.project.project_id;
  f.edit(0, app => work(app, p));
  await f.enable();
  f.offline();
  f.edit(0, app => app.goals.lifecycle.setArchived(p, { goal_id: 'goal-main', archived: true, reason: '离线归档' }, { actor_id: 'alice', idempotency_key: 'archive' }));
  await f.clients[0]!.run();
  assert.equal(f.clients[0]!.status().error?.[0]?.code,'sync.offline');
  f.online();
  f.drop();
  await f.clients[0]!.run();
  // QRF-10: the server applied this operation, but the sender did not receive its receipt.
  const frozen = f.replica(0, replica => replica.next());
  assert.ok(frozen);
  assert.equal(f.events.filter(event => event.operationId === frozen.operationId).length, 1);
  f.restart(0);
  assert.equal(f.replica(0, replica => replica.next())?.operationId, frozen.operationId);
  await f.run();
  const delivered = f.events.length;
  await f.run();
  assert.equal(f.events.length, delivered);
  assert.equal(f.events.filter(event => event.operationId === frozen.operationId).length, 1);
  assert.equal(f.edit(1, app => app.goalQueries.getGoal(p, 'goal-main')!.archived_at !== null), true);
  for (const i of [0, 1]) {
    f.edit(i, app => app.goalEvents.createIntent({ project_id: p, goal_id: `extra-${i}`, title: `并发 ${i}`, actor_id: 'runtime-1', actor_kind: 'runtime', idempotency_key: `extra-${i}` }));
  }
  await f.run();
  const conflict = f.replica(1, r => r.conflicts()[0]);
  assert.ok(conflict);
  assert.ok(f.edit(1, app => app.goalQueries.getGoal(p, 'extra-1')));
  await f.clients[1]!.resolve(syncNamespace(selection), conflict.key, 'local');
  await f.run();
  assert.ok(f.edit(0, app => app.goalQueries.getGoal(p, 'extra-1')));
  f.edit(0, app => app.goals.lifecycle.setTrashed(p, { goal_id: 'extra-1', trashed: true, reason: '放入回收站' }, { actor_id: 'alice', idempotency_key: 'trash' }));
  await f.run();
  assert.equal(f.edit(1, app => app.goals.lifecycle.listTrashed(p).some(g => g.goal_id === 'extra-1')), true);
});

// Merged from tests/personal-goals-sync-refusal.test.ts: GSYNC-05, APR-19, RISK-01 refusal and atomic rollback coverage.
type GoalWire = { spaceId: string; project: { id: string; title: string }; facts: Record<string, ProjectReplicaRows>; journal: { events: Array<Record<string, string>> } };

function citeConcern(w: GoalWire, cited: string): void {
  const goals = w.facts.goals!, event = goals.goal_work_events![0]!, at = String(event.created_at);
  (goals.goal_event_concerns ??= []).push({
    concern_id: 'concern-cited', goal_id: event.goal_id, event_id: event.event_id,
    title: '供应商', statement: '可能延期', scope_json: '{}', blocks_closure: 0, status: 'open', resolution_reason: null, resolution_event_id: null,
    cited_decision_id: null, previous_status: null, created_at: at, updated_at: at, cited_subjects_json: cited,
  });
}

async function confirmTree(t: TestContext, f: Awaited<ReturnType<typeof fixture>>) {
  const p = f.project.project_id, databasePath = f.project.database_path;
  const reference = molisWorkHostProjectReference({ projectId: p, databasePath });
  const actions = f.host.actionClient(reference), caller = await f.host.localPersonContext(reference);
  const { proposal } = await actions.invoke(caller, goalsActions.treeSubmit, {
    summary: 'Create a verified Goal on both devices', idempotency_key: 'tree-sync-source-proposal',
    items: [{
      item_id: 'tree-sync-item', kind: 'goal', operation: 'create',
      payload: { goal_id: 'synced-child', title: 'Synced child', outcome: 'Visible in both Homes' },
      source_refs: ['project:sync-test'], reason: 'The reviewer approves this exact item', confidence: 1,
    }],
  }) as { proposal: { proposal_id: string } };
  const server = new MolisWorkServer('management', null, null, f.host);
  t.after(() => server.close());
  const read = JSON.parse(await server.callTool('molis_work_v1_review_request', {
    project_id: p, database_path: databasePath, request_id: proposal.proposal_id,
    action: { capability_id: goalsActions.treeDecide.capability_id, provider_id: goalsManifest.plugin_uuid },
  })) as ReviewRequest;
  const approved = await hostGoalReviews(f.host, reference).submit<{ applied_item_ids: string[] }>({
    reference: read.reference as TrustedReviewCommand['reference'], choice_id: 'confirm', request_key: 'tree-sync-approval',
  });
  assert.deepEqual(approved.result?.applied_item_ids, ['tree-sync-item']);
  assert.match(approved.record.outcome_digest ?? '', /^sha256:[a-f0-9]{64}$/u);
  return { proposal, record: approved.record };
}

test('GSYNC-05 invalid journal anchors, cross-project rows and decisions fail atomically even during explicit resolution', async t => {
  const f = await fixture(t), p = f.project.project_id;
  f.edit(0, app => work(app, p)); await f.enable();
  f.edit(1, (_app, _db, goalsDb) => goalsDb.appendEvent({ eventId: 'unrelated-target', projectId: p, actorId: 'alice', type: 'artifact.local_note', objectType: 'artifact', objectId: 'private', reason: '本机记录', payload: {}, at: new Date().toISOString() }));
  const before = f.edit(1, (app, _db, goalsDb) => ({ state: app.goalEvents.readState(p, 'goal-main'), events: goalsDb.readEventsDescending(p) }));
  const edits: Array<[(w: GoalWire) => void, object]> = [
    [w => { w.spaceId = 'foreign'; }, { code: 'host.replica_scope_mismatch' }],
    [w => { w.project.id = 'foreign-project'; }, { code: 'host.replica_scope_mismatch' }],
    [w => { w.facts.goals!.goal_work_events![0]!.journal_seq = '@event:missing'; }, { code: 'host.replica_references_invalid' }],
    [w => { w.facts.goals!.goal_work_events![0]!.journal_seq = '@start'; }, { code: 'host.replica_references_invalid' }],
    [w => { w.facts.goals!.goal_event_applied_decisions![0]!.authority_source = 'runtime_dialogue'; }, { code: 'actions.conflict' }],
    [w => { w.facts.goals!.goals![0]!.in_scope_json = '{invalid'; }, { name: 'SyntaxError' }],
    ...['not json', '{"kind":"risk","id":"r"}',
      '[{"kind":"","id":"r"}]', '[{"kind":"risk","id":"r","title":"copied"}]', '[{"kind":" risk","id":"r"}]',
      '[{"kind":"risk","id":"r "}]', '[{"kind":"risk","id":"r"},{"kind":"risk","id":"r"}]'].map((cited): [(w: GoalWire) => void, object] => [w => { citeConcern(w, cited); }, cited === 'not json' ? { name: 'SyntaxError' } : { code: 'goals.replica_invalid' }]),
  ];
  let revision = f.events[0]!.revision;
  for (const [edit, refusal] of edits) {
    const value = structuredClone(f.events[0]!.value); edit(goalWire(value) as GoalWire);
    const bad = { ...f.events[0]!, value, revision: ++revision, operationId: `bad-${revision}` };
    f.replica(1, r => r.receive(bad));
    assert.equal(f.replica(1, r => r.conflicts().length), 1);
    assert.throws(() => f.replica(1, r => r.resolve(bad.key, 'remote')), refusal);
    assert.deepEqual(f.edit(1, (app, _db, goalsDb) => ({ state: app.goalEvents.readState(p, 'goal-main'), events: goalsDb.readEventsDescending(p) })), before);
  }
  const good = { ...f.events[0]!, revision: ++revision, operationId: 'valid-recovery' };
  f.replica(1, r => { r.receive(good); r.resolve(good.key, 'remote'); });
  assert.deepEqual(comparable(f.edit(1, app => app.goalEvents.readState(p, 'goal-main'))), comparable(before.state));
  assert.ok(f.edit(1, (_app, _db, goalsDb) => goalsDb.readEventsDescending(p).some(e => e.event_id === 'unrelated-target')));
  assert.equal(f.replica(1, r => r.next()), null);
  const nine = Array.from({ length: 9 }, (_, i) => ({ kind: 'risk', id: `r${i}` }));
  const cited = structuredClone(f.events[0]!.value); citeConcern(goalWire(cited) as GoalWire, JSON.stringify(nine));
  const legal = { ...f.events[0]!, value: cited, revision: ++revision, operationId: 'legal-cite' };
  f.replica(1, r => { r.receive(legal); for (const held of r.conflicts()) r.resolve(held.key, 'remote'); });
  assert.equal(f.replica(1, r => r.conflicts().length), 0);
  assert.deepEqual(f.edit(1, app => app.goalEvents.readState(p, 'goal-main').concerns.find(c => c.concern_id === 'concern-cited')?.cited_subjects), nine);
});

test('APR-19 a received Goal outcome waits for its original decision before replacing any local facts', async t => {
  const f = await fixture(t), p = f.project.project_id;
  f.edit(0, app => work(app, p));
  await f.enable();
  const valid = f.events[0]!;
  const decision = f.approvalEvents[0]!;
  const original = f.edit(1, app => app.goalEvents.readState(p, 'goal-main'));
  f.edit(1, (_app, store) => { store.db.exec('DELETE FROM project_review_decisions'); });
  const draft = { ...valid, operationId: 'incoming-goal-before-approval', revision: valid.revision + 1 };
  f.replica(1, replica => replica.receive(draft));
  assert.equal(f.replica(1, replica => replica.conflicts()[0]?.waiting), true);
  assert.deepEqual(f.edit(1, app => app.goalEvents.readState(p, 'goal-main')), original);
  f.approvalReplica(1, replica => replica.receive({ ...decision, operationId: 'delayed-approval', revision: decision.revision + 1 }));
  f.replica(1, replica => replica.retryWaiting?.());
  assert.deepEqual(f.replica(1, replica => replica.conflicts()), []);
  assert.deepEqual(comparable(f.edit(1, app => app.goalEvents.readState(p, 'goal-main'))), comparable(original));
});

test('APR-19 Goal sync preserves the exact recorded outcome across invalid snapshots and explicit resolution', async t => {
  const f = await fixture(t), p = f.project.project_id;
  const goal = 'owner-sync-goal', requirement = 'owner-sync-requirement';
  const reference = molisWorkHostProjectReference({ projectId: p, databasePath: f.project.database_path });
  const actions = f.host.actionClient(reference), caller = await f.host.localPersonContext(reference);
  await actions.invoke(caller, goalsActions.create, {
    goal_id: goal, title: 'Compare the delivered result across Homes',
    idempotency_key: 'sync-owner-new-goal', requirements: [{ requirement_id: requirement, statement: 'Person compared the result', human_decision_required: true }],
  });
  const { decision_request } = await actions.invoke(caller, goalsActions.requestDecision, {
    goal_id: goal, idempotency_key: 'sync-owner-request',
    question: 'Can this Goal be completed?', options: [{ option_id: 'yes', label: 'Complete', impact: 'Record the authorization' },
      { option_id: 'no', label: 'More work', impact: 'Keep working' }], purpose: 'action',
    scope: { action: 'complete' },
  }) as { decision_request: { request_id: string } };
  const reviews = hostGoalReviews(f.host, reference);
  const review = await reviews.prepare(goalsActions.decide, {
    goal_id: goal, request_id: decision_request.request_id,
    idempotency_key: 'sync-owner-decision', selected_option_id: 'yes', conclusion: 'Compared the delivered result',
    scope: { action: 'complete' }, effects: [{ kind: 'authorize_action', action: 'complete' }],
  });
  const { record } = await reviews.submit(review);
  assert.match(record.outcome_digest ?? '', /^sha256:[a-f0-9]{64}$/u);
  await f.enable();
  const valid = f.events[0]!;
  const snapshot = () => f.edit(1, (app, store) => ({
    state: app.goalEvents.readState(p, goal),
    approvals: store.db.prepare<[], { record_json: string }>('SELECT record_json FROM project_review_decisions ORDER BY decision_id').all(),
  }));
  const before = snapshot();
  assert.equal(before.approvals.length, 1);
  assert.deepEqual(JSON.parse(String(before.approvals[0]?.record_json)), record);
  assert.equal(before.state.applied_decisions.length, 1);
  let revision = valid.revision;
  for (const edit of [
    (goals: ProjectReplicaRows) => { goals.goal_event_applied_decisions![0]!.commitment_json = '{"outcome":"changed","requirements":[]}'; },
    (goals: ProjectReplicaRows) => { goals.goal_event_applied_decisions![0]!.conclusion = 'Something else was decided'; },
    (goals: ProjectReplicaRows) => { goals.goal_event_applied_decisions!.splice(0); },
  ]) {
    const value = structuredClone(valid.value);
    edit((goalWire(value) as GoalWire).facts.goals!);
    const invalid = { ...valid, value, revision: ++revision, operationId: `approval-outcome-${revision}` };
    f.replica(1, replica => replica.receive(invalid));
    assert.deepEqual(f.replica(1, replica => replica.conflicts().map(row => row.waiting)), [false]);
    assert.throws(() => f.replica(1, replica => replica.resolve(invalid.key, 'remote')), { code: 'actions.conflict' });
    assert.deepEqual(snapshot(), before);
  }
  const recovery = { ...valid, revision: ++revision, operationId: 'same-approval-outcome' };
  f.replica(1, replica => { replica.receive(recovery); replica.resolve(recovery.key, 'remote'); });
  const after = snapshot();
  assert.deepEqual(after.approvals, before.approvals);
  assert.deepEqual(comparable(after.state), comparable(before.state));
  assert.deepEqual(f.replica(1, replica => replica.conflicts()), []);
});

test('APR-19 a Goal Tree decision from the workbench preserves exact owner effects on another Home', async t => {
  const f = await fixture(t), p = f.project.project_id;
  const { proposal, record } = await confirmTree(t, f);
  await f.enable(true);
  const current = f.events.at(-1)!;
  assert.ok(current);
  const snapshot = (i: number) => f.edit(i, (app, store) => ({
    proposal: app.governance.query.getGoalTreeProposal(p, proposal.proposal_id),
    child: app.goalsQuery.getGoal(p, 'synced-child'),
    approvals: store.db.prepare('SELECT record_json FROM project_review_decisions WHERE decision_id=?').all(record.decision_id),
  }));
  const empty = snapshot(1);
  assert.equal(empty.proposal, null);
  const missingEffect = structuredClone(current.value);
  (goalWire(missingEffect) as GoalWire).facts.governance!.goal_tree_item_effects!.splice(0);
  const missing = { ...current, value: missingEffect, revision: current.revision + 1, operationId: 'first-receipt-missing-tree-effect' };
  f.replica(1, replica => replica.receive(missing));
  assert.equal(f.replica(1, replica => replica.conflicts()[0]?.waiting), false);
  assert.throws(() => f.replica(1, replica => replica.resolve(current.key, 'remote')), { code: 'goals.replica_governance_invalid' });
  assert.deepEqual(snapshot(1), empty);
  const recovered = { ...current, revision: missing.revision + 1, operationId: 'first-receipt-exact-tree-effect' };
  f.replica(1, replica => { replica.receive(recovered); replica.resolve(recovered.key, 'remote'); });
  assert.deepEqual(f.replica(1, replica => replica.conflicts()), []);
  const before = snapshot(1);
  assert.equal(before.child?.title, 'Synced child');
  assert.equal(before.proposal?.decisions[0]?.authority_source, 'web');
  assert.equal(before.approvals.length, 1);
  assert.deepEqual(comparable(before), comparable(snapshot(0)));
  const effects = (wire: unknown) => (goalWire(wire) as GoalWire).facts.governance!.goal_tree_item_effects!;
  assert.equal(effects(current.value)[0]?.approval_id, record.decision_id);
  let revision = recovered.revision;
  for (const edit of [
    (rows: ProjectReplicaRows) => { rows.goal_tree_item_effects![0]!.materialized_objects_json = '[]'; },
    (rows: ProjectReplicaRows) => { rows.goal_tree_proposal_items![0]!.materialized_objects_json = '[]'; },
    (rows: ProjectReplicaRows) => { rows.goal_tree_item_effects!.splice(0); },
  ]) {
    const value = structuredClone(current.value);
    edit((goalWire(value) as GoalWire).facts.governance!);
    const invalid = { ...current, value, revision: ++revision, operationId: `invalid-tree-effect-${revision}` };
    f.replica(1, replica => replica.receive(invalid));
    assert.deepEqual(f.replica(1, replica => replica.conflicts().map(row => row.waiting)), [false]);
    assert.throws(() => f.replica(1, replica => replica.resolve(invalid.key, 'remote')), { code: 'goals.replica_governance_invalid' });
    assert.deepEqual(snapshot(1), before);
  }
  const recovery = { ...current, revision: ++revision, operationId: 'original-tree-effect' };
  f.replica(1, replica => { replica.receive(recovery); replica.resolve(recovery.key, 'remote'); });
  assert.deepEqual(f.replica(1, replica => replica.conflicts()), []);
  assert.deepEqual(comparable(snapshot(1)), comparable(before));
});

test('GSYNC-05 malformed facts and foreign space roll back all Goal facts; revoked authority cannot read an outbox', async t => {
  const f = await fixture(t), p = f.project.project_id;
  f.edit(0, app => work(app, p)); await f.enable();
  const original = f.events[0]!;
  const before = f.edit(1, (app, db) => ({ state: app.goalEvents.readState(p, 'goal-main'), events: db.readEventsDescending(p) }));
  const wire = structuredClone(original.value);
  (goalWire(wire) as { facts: { goals: { goals: Array<Record<string, unknown>> } } }).facts.goals.goals[0]!.outcome = { nested: true };
  f.replica(1, r => r.receive({ ...original, operationId: 'malformed', value: wire, revision: original.revision + 1 }));
  assert.equal(f.replica(1, r => r.conflicts()[0]!.reason), 'storage.replica_value_invalid');
  assert.deepEqual(f.edit(1, (app, db) => ({ state: app.goalEvents.readState(p, 'goal-main'), events: db.readEventsDescending(p) })), before);
  const foreign = structuredClone(original.value); (goalWire(foreign) as { spaceId: string }).spaceId = 'another-account';
  f.replica(1, r => r.receive({ ...original, operationId: 'foreign', value: foreign, revision: original.revision + 2 }));
  assert.deepEqual(f.edit(1, app => app.goalEvents.readState(p, 'goal-main')), before.state);
  f.revoke(); assert.throws(() => f.replica(0, r => r.next()), /test_revoked/);
});
