import test from 'node:test';
import { platformOwners, reviewOwners } from '../../tests/fixtures/personal-sync-platform-owners.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { molisWorkHostProjectReference, LocalProjectDatabase } from '@molis-ai/molis-work-app-local-host';
import { projectGuidanceActions } from '@molis-ai/molis-work-contracts/modules/project-guidance';
import { appearanceSelectionActions } from '@molis-ai/molis-work-contracts/platform/ui';
import { surfaceCompositionActions } from '@molis-ai/molis-work-contracts/services/surface-composition';
import { createSurfaceCorrections } from '@molis-ai/molis-work-service-surfaces';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { RISK_WRITE, riskActions } from '@molis-ai/molis-work-plugin-risk';
import { WORK_BRIEF_WRITE, workBriefActions } from '@molis-ai/molis-work-plugin-work-brief';
import { newStation, manualLink } from '@molis-ai/molis-work-plugin-workflows';
import { person } from '../../tests/fixtures/home-runtime.ts';
import { goalApplicationFor } from '../../tests/fixtures/goal-application.ts';
import { comparable, work } from '../../tests/fixtures/personal-goals-sync.ts';
import { prepareSyncTestHome, runtimePersonalSync } from '../../tests/fixtures/runtime-personal-sync.ts';
import { openFormStore, openDatasetStore, openPptStore, openLingguangStore, openJellyStore,
  openIssuesSyncStore, openWorkflowsStore } from '../../tests/fixtures/plugin-sync-stores.ts';
import { cloudFixture } from './testing.mjs';

async function pair(t, {goals = false} = {}) {
  const cloud = await cloudFixture(t);
  const previous = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.example.test';
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previous;
  });
  t.mock.method(globalThis, 'fetch', cloud.transport);
  const root = mkdtempSync(join(tmpdir(), 'owners-'));
  const authOrigin = 'https://auth.example.test', space = personalStorageSpace(authOrigin, 'work', 'alice');
  const sides = [];
  t.after(async () => {
    try { for (const side of sides) await side.close(); }
    finally { rmSync(root, {recursive:true, force:true}); }
  });
  let projectId;
  for (const device of ['a', 'b']) {
    const home = join(root, device);
    ensureStorageSpace(home, space);
    prepareSyncTestHome(home);
    const {project, personal} = await withMolisWorkProjectCatalog({homeDirectory:home}, async c => {
      const input = {display_name:'Shared', actor_id:space.ownerUserId};
      if (projectId) await c.ensureSyncedProject({...input, project_id:projectId}, () => {});
      else projectId = (await c.createProject(input)).project_id;
      for (const plugin_id of ['feed', 'todo', 'schedule', 'images', 'form', 'ppt', 'dataset', 'lingguang', 'jelly', 'workflows', 'issues', 'risk', 'work-brief', ...(goals ? ['goals'] : [])]) {
        const project_id = plugin_id === 'issues' ? 'personal' : projectId;
        if (!c.listProjectPlugins(project_id).includes(plugin_id)) await c.addProjectPlugin({project_id, plugin_id, actor_id:space.ownerUserId});
      }
      for (const plugin_id of ['todo','work-brief']) {
        if (!c.listProjectPlugins('personal').includes(plugin_id)) await c.addProjectPlugin({project_id:'personal', plugin_id, actor_id:space.ownerUserId});
      }
      return {project:c.listProjects().find(row => row.project_id === projectId), personal:c.listPartitions().find(row => row.project_id === 'personal')};
    });
    const runtime = await runtimePersonalSync(home, space, () => {}, {accessToken:async () => 'alice', authOrigin});
    const actions = runtime.host.actionClient(molisWorkHostProjectReference({projectId, databasePath:project.database_path}));
    const caller = {...person([...RISK_WRITE, ...WORK_BRIEF_WRITE, 'goals:read'], projectId), actor_id:space.ownerUserId};
    const call = ({capability_id, version}, input) => actions.invoke(caller, {capability_id, version}, input);
    const personalActions = runtime.host.actionClient(molisWorkHostProjectReference({projectId:'personal', databasePath:personal.database_path}));
    const callPersonal = ({capability_id, version}, input) => personalActions.invoke({...caller, project_id:'personal'}, {capability_id, version}, input);
    sides.push({...runtime, home, call, callPersonal, projectId, project, cloud});
  }
  return sides;
}

function openOwners(t, side) {
  const {home, projectId, call} = side;
  const stores = [];
  const keep = store => { stores.push(store); return store; };
  t.after(() => stores.forEach(store => store.close()));
  const owners = platformOwners(side, keep);
  for (const [id, open] of Object.entries({forms:openFormStore, datasets:openDatasetStore,
    presentations:openPptStore, ideas:openLingguangStore})) {
    const store = keep(open(home, projectId));
    owners[id] = {
      create: title => store.create({title}).id,
      read: key => store.get(key).title,
      edit: (key, title) => store.update(key, {title}),
      remove: key => id === 'ideas' ? store.discard([key]) : store.delete(key),
      missing: key => !store.list().some(row => row.id === key),
    };
  }
  const jelly = keep(openJellyStore(home, projectId));
  owners.entries = {
    create: title => jelly.write(s => {
      const now = new Date().toISOString();
      return s.insert('note', {id:'note-1', title, body:'Body', day:null, revision:1, created_at:now,
        updated_at:now, other_title:null, body_marks:[]}).id;
    }),
    read: key => jelly.read(s => s.get('note', key)?.title),
    edit: (key, title) => jelly.write(s => {
      const old = s.get('note', key);
      s.replace('note', {...old, title, revision:old.revision + 1, updated_at:new Date().toISOString()}, old.revision);
    }),
    remove: key => jelly.write(s => s.delete('note', key, s.get('note', key).revision)),
    missing: key => !jelly.read(s => s.get('note', key)),
  };
  const issues = keep(openIssuesSyncStore(home, 'alice')).store;
  const actor = {...person(['issues:read','issues:write'], null), actor_id:'alice', beforeEffect:async () => {}};
  owners.issues = {
    create: async title => (await issues.create({title, type:'bug', description:'Description'}, actor)).id,
    read: key => issues.read(key).title,
    edit: (id, title) => issues.update({id, title, expected_version:issues.read(id).version}, actor),
    remove: id => issues.delete({id, expected_version:issues.read(id).version}, actor),
    missing: id => { assert.throws(() => issues.read(id), /不存在/); return true; },
  };
  const flows = keep(openWorkflowsStore(home, projectId));
  owners.workflow_history = {
    create: title => flows.create({title, chain:{stations:[newStation('pages'), newStation('inbox')], links:[manualLink()]}}).workflow_id,
    read: key => flows.get(key).title,
    edit: (key, title) => flows.update(key, {title, revision:flows.get(key).revision}),
    remove: key => flows.delete(key),
    missing: key => !flows.list().some(row => row.workflow_id === key),
  };
  owners.risks = {
    create: async title => (await call(riskActions.create, {title, statement:'Delay', impact:'high', likelihood:'low'})).risk.risk_id,
    read: async risk_id => (await call(riskActions.get, {risk_id})).risk.title,
    edit: (risk_id, title) => call(riskActions.update, {risk_id, title}),
    close: risk_id => call(riskActions.setStatus, {risk_id,status:'closed',note:'Mitigation has shipped'}),
    inspect: risk_id => call(riskActions.get, {risk_id}),
  };
  let sequence = 0;
  const save = title => call(workBriefActions.save, {request_id:'save-' + (++sequence) + '-' + title, draft:{claims:[{text:title, supplied_by:'owner'}]}});
  owners.briefs = {
    create: async title => (await save(title)).brief.brief_id,
    read: async brief_id => (await call(workBriefActions.get, {brief_id})).version.claims[0].text,
    edit: (_, title) => save(title),
    clear: async brief_id => {
      const {version} = await call(workBriefActions.get,{brief_id});
      return call(workBriefActions.edit,{brief_id,claim_id:version.claims[0].claim_id,text:null});
    },
    inspect: brief_id => call(workBriefActions.get,{brief_id}),
  };
  return owners;
}

const checkedRun = async side => {
  await side.sync.run();
  assert.equal(side.sync.status().error, null);
};
const conflictsFor = (side, ns) => side.sync.status().collections.find(row => syncNamespace(row.selection) === ns).conflicts;
async function choose(side, ns, key, choice) {
  const view = side.sync.inspectConflict(ns,key);
  await side.sync.resolve(ns,key,choice,view.revision,view.state);
  assert.deepEqual(conflictsFor(side,ns),[]);
}
async function receiveChoice(side, ns, key) {
  await checkedRun(side);
  const pending = conflictsFor(side,ns);
  if (pending.length) {
    assert.deepEqual(pending.map(item => item.key),[key]);
    await choose(side,ns,key,'remote');
  }
}
async function latestRecovery(side, ns, known, choice) {
  const additions=side.sync.recoveries(ns).filter(row=>!known.has(row.id));
  assert.equal(additions.length,1);
  const [saved]=additions;
  await side.sync.restoreRecovery(ns,saved.id,choice,saved.revision);
}

test('A1 actual owner edits and conflict choices through two Hosts and the Rust Worker', async t => {
  const [a, b] = await pair(t);
  const left = openOwners(t, a), right = openOwners(t, b);
  const me = person([], a.projectId);
  const permissions = a.host.permissions.service;
  await permissions.setDirectoryAccess(me, a.projectId, 'private-folder-canary', 'read-write');
  await permissions.setProjectTrustTier(me, a.projectId, 'workspace-auto');
  const grants = async side => (await side.host.permissions.service.listGrants({})).items;
  const before = await grants(b);
  const requests = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (init?.body) requests.push(Buffer.from(init.body).toString());
    return fetch(url, init);
  });
  assert.ok((await grants(a)).some(row => row.capability.includes('private-folder-canary')));
  const run = async side => {
    await side.sync.run();
    assert.equal(side.sync.status().error, null);
  };
  await run(a);
  await run(b);
  const selections = a.sync.status().collections.map(c => c.selection).filter(s => Object.hasOwn(left, s.collection_id));
  assert.deepEqual(selections.map(s => s.collection_id).sort(), Object.keys(left).sort());
  await a.sync.save({...a.sync.policy(), selections});
  for (const selection of selections) await t.test(selection.collection_id, async () => {
    const id = selection.collection_id, ns = syncNamespace(selection);
    const source = left[id], target = right[id];
    const key = await source.create('First');
    await run(a); await run(b);
    assert.equal(await target.read(key), 'First');
    await target.edit(key, 'Return');
    await run(b); await run(a);
    assert.equal(await source.read(key), 'Return');
    await source.edit(key, 'Remote');
    await target.edit(key, 'Local');
    await run(a); await run(b);
    const conflicts = () => b.sync.status().collections.find(row => syncNamespace(row.selection) === ns).conflicts;
    assert.equal(conflicts().length, 1);
    const conflictKey = conflicts()[0].key;
    const comparison = b.sync.inspectConflict(ns, conflictKey);
    await b.sync.resolve(ns, conflictKey, 'remote', comparison.revision, comparison.state);
    assert.equal(await target.read(key), 'Remote');
    assert.deepEqual(conflicts(), []);
    assert.ok(b.sync.recoveries(ns).length, id);
    // Take the other branch too. A divergent immutable history can require a
    // second explicit decision when the retained branch arrives on device A.
    const saved = new Set(b.sync.recoveries(ns).map(row=>row.id));
    await source.edit(key, 'Local');
    await target.edit(key, 'Return');
    await run(a); await run(b);
    assert.equal(conflicts().length, 1);
    const local = b.sync.inspectConflict(ns, conflictKey);
    await b.sync.resolve(ns, conflictKey, 'local', local.revision, local.state);
    assert.deepEqual(conflicts(), []);
    await run(a);
    const pending = a.sync.status().collections.find(row => syncNamespace(row.selection) === ns).conflicts;
    if (pending.length) {
      assert.equal(pending.length, 1);
      const other = a.sync.inspectConflict(ns, conflictKey);
      await a.sync.resolve(ns, conflictKey, 'remote', other.revision, other.state);
    }
    assert.equal(await source.read(key), 'Return');
    assert.equal(await target.read(key), 'Return');
    if (['records','todo_items','blueprints','risks','briefs'].includes(id)) {
      await latestRecovery(b,ns,saved,'remote');
      assert.equal(await target.read(key),'Local');
      await receiveChoice(a,ns,conflictKey);
      assert.equal(await source.read(key),'Local');
    }
    if (source.remove) {
      if (['blueprints','todo_items'].includes(id)) {
        await source.edit(key,'Offline stale content');
        await target.remove(key);
        await run(b); await run(a);
        assert.deepEqual(conflictsFor(a,ns).map(item=>item.key),[conflictKey]);
        await choose(a,ns,conflictKey,'remote');
        const cloudHead=await a.cloud.db.prepare('SELECT deleted_at FROM sync_heads WHERE namespace=? AND key=?').bind(ns,conflictKey).first();
        assert.ok(cloudHead?.deleted_at,'the owner deletion produced a durable cloud tombstone');
      } else {
        await target.remove(key);
        await run(b); await run(a);
      }
      assert.ok(await source.missing(key));
      assert.ok(await target.missing(key));
      await run(a); await run(b);
      assert.ok(await source.missing(key));
      assert.ok(await target.missing(key));
    }
    if (source.close) {
      await target.close(key);
      await run(b); await run(a);
      const {risk,events}=await source.inspect(key);
      assert.equal(risk.status,'closed');
      assert.ok(risk.closed_at);
      assert.ok(events.some(event=>event.detail.text==='Mitigation has shipped'));
    }
    if (source.clear) {
      const previous=(await source.inspect(key)).version;
      await target.clear(key);
      await run(b); await run(a);
      assert.deepEqual((await source.inspect(key)).version.claims,[]);
      assert.deepEqual((await a.call(workBriefActions.get,{brief_id:key,version:previous.version})).version.claims,previous.claims);
    }
  });
  assert.deepEqual(await grants(b), before);
  assert.ok(requests.length > 0);
  assert.doesNotMatch(requests.join(''), /private-folder-canary|local-only-[ab]|permission_grants/);
  const events = await a.cloud.db.prepare('SELECT namespace, key, value FROM sync_events').all();
  assert.doesNotMatch(JSON.stringify(events.results), /private-folder-canary|local-only-[ab]|permission_grants/);
  for (const {key} of (await a.cloud.bucket.list()).objects) {
    const bytes = await (await a.cloud.bucket.get(key)).arrayBuffer();
    assert.doesNotMatch(Buffer.from(bytes).toString(), /private-folder-canary|local-only-[ab]|permission_grants/);
  }
});

test('S-05 S-07 S-08 confirmed guidance deactivation and preference resets travel both ways', async t => {
  const devices = await pair(t);
  const [left, right] = await Promise.all(devices.map(async ({host, projectId, project, sync}) => {
    const reference = molisWorkHostProjectReference({projectId, databasePath:project.database_path});
    const projectClient = host.actionClient(reference), homeClient = host.homeActionClient();
    const projectCall = async (action, input) => projectClient.invoke(await host.localPersonContext(reference), action, input);
    const homeCall = async (action, input) => homeClient.invoke(await host.localPersonContext(), action, input);
    const database = new LocalProjectDatabase(project.database_path);
    t.after(() => database.close());
    const slot = {kind:'home'};
    const surfaces = createSurfaceCorrections(database.db, await host.localPersonContext(reference));
    const readSurfaces = () => surfaces.read(slot);
    return {
      sync,
      readGuidance: () => projectCall(projectGuidanceActions.read, {}),
      addGuidance: content => projectCall(projectGuidanceActions.add, {
        content, kind:'constraint', user_confirmed:true, idempotency_key:'add-reset-guidance',
      }),
      changeGuidance: (guidance_id, action, idempotency_key) => projectCall(projectGuidanceActions.update, {
        guidance_id, action, idempotency_key, user_confirmed:true,
      }),
      readAppearance: () => homeCall(appearanceSelectionActions.get, {}),
      chooseAppearance: choice => homeCall(appearanceSelectionActions.apply, {choice}),
      readSurfaces,
      correctSurface: change => projectCall(surfaceCompositionActions.correct, {
        ...change, slot, expected_revision:readSurfaces().revision,
      }),
    };
  }));
  const run = async (...sides) => {
    for (const side of sides) {
      await checkedRun(side);
      assert.deepEqual(side.sync.status().collections.flatMap(row => row.conflicts), []);
      assert.deepEqual(side.sync.status().collections.flatMap(row => row.failures), []);
    }
  };
  await run(left, right);
  const ids = ['appearance', 'guidance', 'surfaces'];
  const selections = left.sync.status().collections.map(row => row.selection).filter(row => ids.includes(row.collection_id));
  assert.deepEqual(selections.map(row => row.collection_id).sort(), ids);
  await left.sync.save({...left.sync.policy(), selections});

  const guidance = 'Check that the original report is retained.';
  const emptyGuidance = await left.readGuidance();
  const {entry:{guidance_id}} = await left.addGuidance(guidance);
  const appearances = await Promise.all([left.readAppearance(), right.readAppearance()]);
  const baseline = appearances[0].effective_selection;
  assert.deepEqual(appearances[1].effective_selection, baseline);
  const custom = {skin:{id:'folio', revision:1}, font:{policy:'pinned', scheme:{id:'system-sans', revision:1}}, mono:null};
  assert.notDeepEqual(custom, baseline);
  const personalize = async side => {
    await side.chooseAppearance({kind:'selection', selection:custom});
    await side.correctSurface({correction:'form', form:'card'});
  };
  const assertCustomized = async side => {
    const view = await side.readGuidance();
    assert.deepEqual(view.entries.map(row => row.guidance_id), [guidance_id]);
    assert.ok(view.runtime_prompt_prefix.includes(guidance));
    assert.deepEqual((await side.readAppearance()).selection, custom);
    assert.deepEqual(side.readSurfaces().corrections, [{correction:'form', form:'card', position:null}]);
  };
  const reset = async (side, requestId) => {
    await side.changeGuidance(guidance_id, 'deactivate', requestId);
    await side.chooseAppearance({kind:'restore'});
    await side.correctSurface({correction:'reset'});
  };
  const assertReset = async (side, expectedRevision) => {
    const view = await side.readGuidance();
    assert.deepEqual(view.entries, []);
    assert.equal(view.runtime_prompt_prefix, emptyGuidance.runtime_prompt_prefix);
    assert.equal(view.virtual_document, emptyGuidance.virtual_document);
    assert.deepEqual(view.inactive_entries.map(row => [row.guidance_id, row.revision, row.content]), [[guidance_id, expectedRevision, guidance]]);
    assert.deepEqual(view.revisions.map(row => row.revision).sort(), Array.from({length:expectedRevision}, (_, index) => index + 1));
    assert.equal(view.revisions.find(row => row.revision === expectedRevision).change_kind, 'deactivated');
    const appearance = await side.readAppearance();
    assert.deepEqual(appearance.selection, baseline);
    assert.deepEqual(appearance.effective_selection, baseline);
    assert.deepEqual(appearance.problems, []);
    assert.deepEqual(side.readSurfaces().corrections, []);
  };

  await personalize(left);
  await run(left, right);
  await assertCustomized(right);
  await reset(right, 'deactivate-on-b');
  await run(right, left);
  await assertReset(left, 2);
  await assertReset(right, 2);

  await left.changeGuidance(guidance_id, 'restore', 'restore-on-a');
  await personalize(left);
  await run(left, right);
  await assertCustomized(right);
  await reset(left, 'deactivate-on-a');
  await run(left, right);
  const eventCount = async () => (await devices[0].cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;
  const settled = await eventCount();
  await run(right, left, right);
  assert.equal(await eventCount(), settled, 'received resets do not generate new upload events');
  await assertReset(left, 4);
  await assertReset(right, 4);
});

test('S-04 S-06 X-02 approval decisions, accepted requirements and withdrawals across devices', async t => {
  const [a,b] = await pair(t);
  const left = reviewOwners(t,a), right = reviewOwners(t,b);
  const before = await b.host.permissions.service.listGrants({});
  const run = async side => {
    await side.sync.run();
    assert.equal(side.sync.status().error, null);
  };
  await run(a); await run(b);
  const selections = a.sync.status().collections.map(c => c.selection).filter(s => Object.hasOwn(left,s.collection_id));
  assert.deepEqual(selections.map(s => s.collection_id).sort(), ['acceptance','approvals']);
  const acceptance = selections.find(s=>s.collection_id==='acceptance');
  const approvals = selections.find(s=>s.collection_id==='approvals');
  const acceptanceStatus = a.sync.status().collections.find(row=>row.selection.collection_id==='acceptance');
  assert.ok(acceptanceStatus.dependencies.some(dependency=>syncNamespace(dependency)===syncNamespace(approvals)));
  await assert.rejects(a.sync.save({...a.sync.policy(),selections:[acceptance]}));
  await a.sync.save({...a.sync.policy(), selections});
  for (const selection of selections) {
    const id = selection.collection_id, source = left[id], target = right[id];
    await source.write('Original');
    await run(a); await run(b);
    assert.deepEqual(target.read(), ['Original'], id);
    await target.write('Returned');
    await run(b); await run(a);
    assert.deepEqual(source.read(), ['Returned'], id);
    await source.write('From A'); await target.write('From B');
    await run(a); await run(b);
    const ns = syncNamespace(selection);
    const conflicts = () => b.sync.status().collections.find(c => syncNamespace(c.selection) === ns).conflicts;
    assert.equal(conflicts().length, 1, id);
    const key = conflicts()[0].key, view = b.sync.inspectConflict(ns, key);
    assert.deepEqual(target.read(), ['From B'], id);
    await b.sync.resolve(ns, key, 'remote', view.revision, view.state);
    assert.deepEqual(target.read(), ['From A'], id);
    assert.deepEqual(conflicts(), []);
    const [kept] = b.sync.recoveries(ns);
    assert.ok(kept, id);
    await b.sync.restoreRecovery(ns, kept.id, 'local', kept.revision);
    assert.deepEqual(target.read(), ['From B'], id);
    await run(a);
    const waiting = a.sync.status().collections.find(c => syncNamespace(c.selection) === ns).conflicts;
    if (waiting.length) {
      assert.equal(waiting.length, 1);
      const next = a.sync.inspectConflict(ns, key);
      await a.sync.resolve(ns, key, 'remote', next.revision, next.state);
    }
    assert.deepEqual(source.read(), ['From B'], id);
    await source.write('Remote again'); await target.write('Local again');
    await run(a); await run(b);
    assert.deepEqual(conflicts().map(row=>row.key),[key]);
    await choose(b,ns,key,'local');
    await receiveChoice(a,ns,key);
    assert.deepEqual(source.read(),['Local again'],id);
    assert.deepEqual(target.read(),['Local again'],id);
  }
  const withdrawn=await right.approvals.withdraw();
  await run(b); await run(a);
  assert.deepEqual(left.approvals.read(),[]);
  assert.equal(left.approvals.rule(withdrawn).state,'withdrawn');
  assert.equal(left.approvals.rule(withdrawn).change_reason,'Requirement withdrawn');

  right.acceptance.extend('Check the delivered result');
  await right.acceptance.check();
  await run(b); await run(a);
  const received=left.acceptance.view();
  assert.deepEqual(received.requirements.map(item=>item.id),['r1','r2']);
  assert.equal(received.version,'delivery-v1');
  assert.equal(received.requirements[0].check.observed,'Main result present');
  const revision=received.requirements[0].version;
  assert.throws(()=>left.acceptance.decide('r1',revision-1),{code:'acceptance.selection_changed'});
  assert.throws(()=>left.acceptance.decide('r1',revision,'older-delivery'),{code:'acceptance.selection_changed'});
  const decision=left.acceptance.decide('r1',revision);
  await run(a); await run(b);
  assert.deepEqual(right.approvals.decision(decision.decision_id),decision);
  assert.deepEqual(right.acceptance.view().requirements.map(item=>[item.id,item.person]),[['r1','accepted'],['r2','pending']]);
  right.acceptance.withdraw();
  await run(b); await run(a); await run(b);
  assert.deepEqual(left.acceptance.read(),[]);
  assert.deepEqual(right.acceptance.read(),[]);
  assert.deepEqual(left.approvals.decision(decision.decision_id),decision);
  assert.equal(left.approvals.rule(withdrawn).state,'withdrawn');
  assert.deepEqual(await b.host.permissions.service.listGrants({}), before);
});


test('S-03 P-02 P-04 P-19 P-20 real role receipts, Goal graph, partitioned work and offline singleton creation', async t => {
  const [a,b]=await pair(t,{goals:true});
  const left=openOwners(t,a),right=openOwners(t,b);
  await checkedRun(a); await checkedRun(b);
  const wanted=['records','project_goals','approvals','acceptance','todo_items','risks','briefs'];
  const selections=a.sync.status().collections.map(row=>row.selection).filter(row=>wanted.includes(row.collection_id));
  assert.deepEqual(selections.map(row=>row.collection_id).sort(),[...wanted].sort());
  const namespace=name=>syncNamespace(selections.find(row=>row.collection_id===name));
  await a.sync.save({...a.sync.policy(),selections});
  await checkedRun(b);
  const exchange=async (source,target)=>{await checkedRun(source);await checkedRun(target);};
  const p=a.projectId;
  function goals(side, run) {
    const store=new LocalProjectDatabase(side.project.database_path);
    try { return run(goalApplicationFor(store),store); }
    finally { store.close(); }
  }
  const intent = (app,id) => app.goalEvents.createIntent({project_id:p,goal_id:id,title:id,
    actor_id:'runtime-1',actor_kind:'runtime',idempotency_key:'intent-'+id});
  const isPresent=(side,id)=>goals(side,app=>app.goalsQuery.getGoal(p,id)!==null);
  const graph=side=>goals(side,app=>app.snapshot(p).relations.map(row=>[row.relation_id,row.type,row.from_goal_id,row.to_goal_id]));
  goals(a,app=>{
    work(app,p);
    for (const id of ['child','dependency']) intent(app,id);
    for (const [from,to,type] of [['child','goal-main','part_of'],['child','dependency','depends_on']]) {
      app.goals.commands.addRelation(p,{from_goal_id:from,to_goal_id:to,type,reason:'Document the dependency'},
        {actor_id:'alice',idempotency_key:type});
    }
    app.goalTreeSubmission.submitGoalTreeProposal({project_id:p,root_goal_id:'goal-main',actor_id:'runtime-1',summary:'Proposed extra milestone',idempotency_key:'proposal',
      items:[{item_id:'proposal-item',kind:'goal',operation:'create',payload:{goal_id:'proposed',title:'Proposed milestone',outcome:'Reviewed later'},
        source_refs:['conversation://plan'],reason:'Check first',confidence:1,affected_objects:[{object_type:'goal',object_id:'proposed'}]}]});
  });
  const adopted=left.records.adopt();
  const memberId=adopted.role.current.member_id;
  await exchange(a,b);
  assert.deepEqual(right.records.receipt(),{kind:'receipt',receipt:adopted,current:adopted.role});
  assert.equal(right.records.choose(memberId).title,'Review role');
  right.records.withdraw(memberId);
  await exchange(b,a);
  assert.equal(left.records.receipt().current,null);
  assert.throws(()=>left.records.choose(memberId),{code:'characters.disabled'});
  assert.equal(left.records.receipt().receipt.role.current.member_id,memberId);
  assert.equal(graph(a).length,2);
  assert.deepEqual(graph(b),graph(a),'parent and dependency edges retain their saved order');
  const proposals=side=>goals(side,app=>app.snapshot(p).goal_tree_proposals);
  assert.ok(proposals(a).some(row=>row.items.some(item=>item.item_id==='proposal-item')));
  assert.deepEqual(comparable(proposals(b)),comparable(proposals(a)));
  assert.equal(isPresent(b,'proposed'),false,'receiving a proposal cannot execute it');
  const completed=side=>goals(side,app=>app.goalEvents.readState(p,'goal-main'));
  assert.deepEqual(comparable(completed(b)),comparable(completed(a)),'confirmed completion, events and decisions match the original');
  const timeline=side=>goals(side,(_app,store)=>store.readEventsDescending(p).filter(row=>row.type.startsWith(selections.find(s=>s.collection_id==='project_goals').plugin_id+':')).map(row=>row.event_id).sort());
  assert.ok(timeline(a).length>0);
  assert.deepEqual(timeline(b),timeline(a));

  const link={kind:'goal',id:'child'};
  const projectTodo=left.todo_items.create('Project work'),personalTodo=left.todo_items.createPersonal('Personal work');
  left.todo_items.link(projectTodo,link);
  const riskId=(await a.call(riskActions.create,{title:'External dependency',statement:'Waiting for shipment',impact:'high',likelihood:'medium',links:[link]})).risk.risk_id;
  await exchange(a,b);
  assert.deepEqual(right.todo_items.projectItems().map(item=>item.id),[projectTodo]);
  assert.deepEqual(right.todo_items.personalItems().map(item=>item.id),[personalTodo]);
  assert.deepEqual(right.todo_items.inspect(projectTodo).item.links.map(row=>row.subject),[link]);
  right.todo_items.setStatus(projectTodo,'done');
  await b.call(riskActions.setStatus,{risk_id:riskId,status:'mitigating',note:'Fallback arranged'});
  await exchange(b,a);
  const todo=left.todo_items.inspect(projectTodo);
  assert.equal(todo.item.status,'done');
  assert.ok(todo.history.total>=2);
  const history = ({items}) => items.map(({revision_after: _localRevision,...event})=>event);
  assert.deepEqual(history(todo.history),history(right.todo_items.inspect(projectTodo).history));
  assert.ok(todo.history.items[0].revision_after > todo.history.items[1].revision_after);
  const risk=await left.risks.inspect(riskId);
  assert.deepEqual([risk.risk.status,risk.risk.impact,risk.risk.likelihood],['mitigating','high','medium']);
  assert.deepEqual(risk.links.map(row=>row.subject),[link]);
  assert.ok(risk.events.some(row=>row.detail.text==='Fallback arranged'));
  assert.deepEqual(risk,await right.risks.inspect(riskId));

  const briefInput = text => ({request_id:'offline-'+text,draft:{claims:[{text,supplied_by:'owner'}]}});
  const saveBrief=(side,text)=>side.callPersonal(workBriefActions.save,briefInput(text));
  const fromA=await saveBrief(a,'First written on A'),fromB=await saveBrief(b,'First written on B');
  assert.equal(fromA.brief.brief_id,fromB.brief.brief_id);
  const briefNs=namespace('briefs');
  await exchange(a,b);
  const [clash]=conflictsFor(b,briefNs);
  assert.ok(clash);
  assert.equal(b.sync.inspectConflict(briefNs,clash.key).reason,'sync.singleton-created');
  const readBrief=async side=>(await side.callPersonal(workBriefActions.get,{})).version.claims[0].text;
  assert.equal(await readBrief(b),'First written on B');
  assert.equal((await b.call(workBriefActions.get,{})).brief,null,'the personal brief stays in its own partition');
  await choose(b,briefNs,clash.key,'remote');
  assert.equal(await readBrief(b),'First written on A');
  const [briefRecovery]=b.sync.recoveries(briefNs);
  await b.sync.restoreRecovery(briefNs,briefRecovery.id,'local',briefRecovery.revision);
  await receiveChoice(a,briefNs,clash.key);
  assert.equal(await readBrief(a),'First written on B');

  const goalNs=namespace('project_goals');
  for (const [round,choice] of [[1,'remote'],[2,'local']]) {
    goals(a,app=>intent(app,'branch-a-'+round));
    goals(b,app=>intent(app,'branch-b-'+round));
    await exchange(a,b);
    assert.equal(conflictsFor(b,goalNs).length,1);
    const [branch]=conflictsFor(b,goalNs);
    assert.equal(isPresent(b,'branch-b-'+round),true);
    const old=new Set(b.sync.recoveries(goalNs).map(row=>row.id));
    await choose(b,goalNs,branch.key,choice);
    const winner='branch-'+(choice==='remote'?'a':'b')+'-'+round;
    const loser='branch-'+(choice==='remote'?'b':'a')+'-'+round;
    assert.equal(isPresent(b,winner),true);
    assert.equal(isPresent(b,loser),false);
    await receiveChoice(a,goalNs,branch.key);
    assert.equal(isPresent(a,winner),true);
    await latestRecovery(b,goalNs,old,choice==='remote'?'local':'remote');
    await receiveChoice(a,goalNs,branch.key);
    assert.equal(isPresent(a,loser),true);
    assert.equal(isPresent(b,loser),true);
  }
  goals(b,app=>app.goals.lifecycle.setTrashed(p,{goal_id:'child',trashed:true,reason:'No longer needed'},
    {actor_id:'alice',idempotency_key:'trash-child'}));
  await exchange(b,a); await exchange(a,b);
  for (const side of [a,b]) goals(side,app=>{
    assert.ok(app.goals.lifecycle.listTrashed(p).some(row=>row.goal_id==='child'));
    assert.equal(app.snapshot(p).relations.some(row=>row.state==='active' && row.from_goal_id==='child'),false);
  });
});
