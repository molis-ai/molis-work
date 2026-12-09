import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { bindPersonalSpaceAuthority, installHostUiText } from '@molis-ai/molis-work-app-local-host';
import { assertColdCopy, awaitCopyRestore, stageState } from '../../tests/fixtures/team-copy-staging.mjs';
import { personalStorageSpace } from '@molis-ai/molis-work-storage';
import { LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { teamPageDraft } from '../local-host/dist/team-page-drafts.js';
import { partitionDatabasePath } from '@molis-ai/molis-work-module-projects';
import { artifactOriginalPath } from '@molis-ai/molis-work-module-artifacts';
import { projectPluginRevision } from '@molis-ai/molis-work-test-kit/local-host-http';
import { openPagesStore } from '../../tests/fixtures/plugin-sync-stores.ts';
import { projectCopyPlugins, projectCopyTitle, readProject, seedLocalProject, verifyProjectContent } from '../../tests/fixtures/project-copy-content.mjs';
import { verifyCollaboration } from './fixtures/team-collaboration.mjs';
import { teamAccounts } from './fixtures/team-accounts.mjs';
import { assertNoPrivateAssets, inspectHome, personalShelf, privateMarkers, seedPrivateAssets } from '../../tests/fixtures/team-private-assets.mjs';

async function until(check, timeout = 6000) {
  const end = performance.now() + timeout;
  do { if (await check()) return; await delay(50); } while (performance.now() < end);
  assert.fail('Timed out waiting for ' + check.toString());
}
const put = async (http, path, body) => {
  const result = await http.request(path, {method:'PUT', body:JSON.stringify(body)});
  assert.equal(result.status, 200, await result.clone().text());
  return result.json();
};

for(const withdrawal of ['membership','seat']) test('two signed-in Homes restore a personal project through team sync and isolate private assets: '+withdrawal, {timeout:180000}, async t => {
  installHostUiText();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-homes-')));
  const markers = privateMarkers();
  const inspect = (data, where) => assertNoPrivateAssets(markers, data, where);
  const uploads = [], violations = [];
  const f = await teamAccounts(t, root, async req => {
    const body = Buffer.from(await req.arrayBuffer());
    try {
      inspect(req.url, 'request URL');
      inspect(JSON.stringify([...req.headers]), 'request headers');
      inspect(body, 'request body');
    } catch (error) { violations.push(error.message); throw error; }
    if (req.method === 'POST' && new URL(req.url).pathname === '/v1/changes') uploads.push(body.toString());
  });
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const a = await f.login('alice');
  await a.enterTeam();
  const personal = personalStorageSpace(f.authOrigin, 'work', 'alice');
  const personalHome = a.personalHome;
  const input = join(root, 'release.bin'), bytes = Buffer.from('Shared original\n团队附件\n');
  writeFileSync(input, bytes);
  const release = bindPersonalSpaceAuthority(personalHome, personal.spaceId, () => {});
  let source;
  try {
    source = await seedLocalProject(personalHome, input);
    await seedPrivateAssets(personalHome, source.project, root, markers);
  } finally { release(); }
  const original = readProject(personalHome, source.project, source.digest);
  const b = await f.login('bob');
  await b.enterTeam();
  assert.ok(f.credentials.has('alice') && f.credentials.has('bob'));
  assert.notEqual(f.credentials.get('alice'), f.credentials.get('bob'));
  const create = async (side, title) => (await side.http.json('/api/settings/projects', {display_name:title, user_confirmed:true}, 201)).project;
  const setup = await create(a, 'Installed editors');
  for (const plugin_id of projectCopyPlugins) {
    const revision = await projectPluginRevision({get:path => a.http.json(path)}, setup.project_id);
    await a.http.json('/api/settings/projects/' + setup.project_id + '/plugins', {plugin_id, expected_revision:revision});
  }
  const setupPage = await a.http.request('/projects/' + setup.project_id + '/');
  assert.equal(setupPage.status, 200, await setupPage.text());
  const settings = await a.http.json('/api/sync');
  const policy = {spaceId:f.team.spaceId, revision:0, selections:settings.collections.map(row => row.selection)};
  assert.ok(policy.selections.some(row => row.collection_id === 'projects'));
  await put(a.http, '/api/sync/policy', policy);
  await put(b.http, '/api/sync/device', {automatic:true});
  const bob = f.credentials.get('bob');
  await until(() => f.events.some(row => row.credential === bob && row.type === 'ready'));

  const projectIds = [source.project.project_id];
  const preview = await a.http.json('/api/sync/copy/preview', {projectIds});
  assert.deepEqual(preview.missingOwners, []);
  inspect(JSON.stringify(preview), 'copy preview');
  const eventStart = f.events.length;
  const result = await a.http.json('/api/sync/copy/execute', {projectIds, fingerprint:preview.preview.fingerprint, operationId:'team-homes'});
  const id = result.receipt.plan.projects[0].targetId;
  assert.notEqual(id, projectIds[0]);
  inspect(JSON.stringify(result), 'copy receipt');
  const localRow = {project_id:id, database_path:partitionDatabasePath(a.teamHome, id)};
  await t.test('author opens complete fork', () => verifyProjectContent(readProject(a.teamHome, localRow, source.digest), original, bytes, {team:true}));
  const start = performance.now();
  const run = await a.http.json('/api/sync/run', {});
  assert.equal(run.error, null);
  await t.test('hint wakes the member without a manual pull', async () => {
    await until(async () => (await b.http.json('/api/settings/projects')).projects.some(row => row.project_id === id));
    assert.ok(f.events.slice(eventStart).some(row => row.credential === bob && row.type === 'change-hint'));
    t.diagnostic('Member observed copied project after ' + Math.round(performance.now() - start) + ' ms');
  });
  await t.test('remote catalog, plugin bodies, pinned versions and original bytes match', async t => {
    const receiver = await b.http.json('/api/sync/run', {});
    assert.equal(receiver.error, null);
    assert.ok((await b.http.json('/api/settings/projects')).projects.some(row => row.project_id === id && row.display_name === projectCopyTitle));
    await t.test('cold replica has pending content and no private grant or library',async()=>{
      assertColdCopy(b.teamHome,id,source.digest);
      assert.equal((await b.http.json('/api/settings/projects')).projects.find(row=>row.project_id===id)?.copy_pending,true);
    });
    await t.test('locally enabled owners restore automatically',async()=>{
      for(const plugin_id of projectCopyPlugins){
        const expected_revision=await projectPluginRevision({get:path=>b.http.json(path)},id);
        await b.http.json('/api/settings/projects/'+id+'/plugins',{plugin_id,expected_revision});
      }
      const opened=await b.http.request('/projects/'+id+'/');
      assert.equal(opened.status,200,await opened.text());
      await awaitCopyRestore(b.teamHome,id);
    });
    await t.test('Pages draft', () => {
      const pages = openPagesStore(b.teamHome, id);
      try { assert.ok(pages.list().some(row => JSON.stringify(pages.get(row.id).body).includes('Unpublished draft'))); }
      finally { pages.close(); }
    });
    await t.test('attachment bytes', () => assert.deepEqual(readFileSync(artifactOriginalPath(b.teamHome, id, source.digest)), bytes));
    await t.test('complete project', () => verifyProjectContent(readProject(b.teamHome,
      {project_id:id, database_path:partitionDatabasePath(b.teamHome, id)}, source.digest), original, bytes, {team:true}));
  });
  await t.test('signed-in project collaboration', async t => {
    const sender = readProject(a.teamHome, localRow, source.digest);
    await verifyCollaboration(t, f, id, {id:sender.page.id, owner:sender.versions[0].producer_plugin_id});
  });
  await t.test('ten private assets stay off the wire, D1, R2, published memory and both team replicas', async () => {
    assert.ok(uploads.some(body => body.includes(id) && body.includes(projectCopyTitle)));
    const tables = await f.cloud.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_cf_METADATA'").all();
    let catalogStored = false;
    for (const {name} of tables.results) {
      assert.match(name, /^\w+$/);
      const {results} = await f.cloud.db.prepare('SELECT * FROM "' + name + '"').all();
      const rows = JSON.stringify(results);
      inspect(rows, name);
      if (name === 'sync_events') catalogStored = rows.includes(id) && rows.includes(projectCopyTitle);
    }
    assert.ok(catalogStored);
    let cursor;
    do {
      const result = await f.cloud.bucket.list({cursor});
      for (const {key} of result.objects) {
        inspect(key, 'R2 key');
        inspect(Buffer.from(await (await f.cloud.bucket.get(key)).arrayBuffer()), 'R2 object');
      }
      cursor = result.truncated ? result.cursor : undefined;
    } while (cursor);
    const memory = await f.cloud.transport('http://sync.example.test/v1/team-memory', {headers:{Authorization:bob,'X-Molis-Team-Id':'team1'}});
    assert.equal(memory.status, 200);
    assert.deepEqual((await memory.json()).entries, []);
    inspectHome(a.teamHome, inspect);
    inspectHome(b.teamHome, inspect);
    inspectHome(b.personalHome, inspect);
    assert.deepEqual(violations, []);
  });
  await t.test('withdrawal purges the received copy and its isolated staging store',async()=>{
    assert.ok(stageState(b.teamHome,id));
    if(withdrawal==='membership')f.state.roles.delete('bob');else f.withdrawnSeats.add(bob);
    await b.http.request('/api/sync/run',{method:'POST',body:'{}'});
    await until(()=>!existsSync(b.teamHome));
    assert.equal(existsSync(artifactOriginalPath(b.teamHome,id,source.digest)),false);
  });
});

for (const cause of ['membership', 'seat']) test('offline member recovers own draft on ' + cause + ' withdrawal', {timeout:90000}, async t => {
  installHostUiText();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-draft-')));
  const f = await teamAccounts(t, root, () => {});
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const b = await f.login('bob');
  await b.enterTeam();
  const auth = f.credentials.get('bob');
  assert.ok(auth);
  const {project} = await b.http.json('/api/settings/projects', {display_name:'Draft project', user_confirmed:true}, 201);
  f.offline.add(auth);
  const owner = {actor_id:LOCAL_PERSON_ACTOR_ID, project_id:project.project_id, plugin_id:'editor', install_id:'editor-install'};
  const base = 'shared', delta = '  离线第一行\n🙂 second line\n';
  assert.deepEqual(teamPageDraft(b.teamHome, owner, {key:'document', expected:null, typedBase:base, value:base + delta}), {swapped:true});
  if (cause === 'membership') f.state.roles.delete('bob'); else f.withdrawnSeats.add(auth);
  f.offline.delete(auth);
  const code = cause === 'membership' ? 'TEAM_MEMBERSHIP_REVOKED' : 'TEAM_SEAT_REVOKED';
  for (const [name, path, options] of [
    ['sync','/v1/round',{}],
    ['socket','/v1/realtime?channel=hints',{headers:{Upgrade:'websocket'}}],
    ['IM','/v1/im/shares?tenantId=team1',{}],
    ['AI','/v1/team/ai/invoke',{method:'POST',body:JSON.stringify({requestId:'after-withdrawal',prompt:'test'})}],
  ]) await t.test(name + ' refuses reconnection', async () => {
    const result = await f.cloud.transport('http://sync.example.test' + path, {...options, headers:{Authorization:auth,
      'X-Molis-Team-Id':'team1','Content-Type':'application/json',...options.headers}});
    assert.equal(result.status, 403);
    assert.equal((await result.json()).error, code);
  });
  const status = await b.http.json('/api/personal/status');
  assert.equal(status.teamSpace, false);
  assert.equal(status.identity.userId, 'bob');
  assert.equal(existsSync(b.teamHome), false);
  const shelf = personalShelf(b.personalHome);
  const drafts = shelf.snapshot().materials.map(item => shelf.readFile(item.item_id).bytes.toString());
  const found = drafts.filter(body => body.endsWith('\n\n' + delta));
  assert.equal(found.length, 1);
  const at = found[0].indexOf('\n\n');
  assert.equal(JSON.parse(found[0].slice(0, at)).userId, 'bob');
  assert.deepEqual(Buffer.from(found[0].slice(at + 2)), Buffer.from(delta));
});
