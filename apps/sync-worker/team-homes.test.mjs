import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { bindPersonalSpaceAuthority, installHostUiText } from '@molis-ai/molis-work-app-local-host';
import { personalStorageSpace } from '@molis-ai/molis-work-storage';
import { LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { teamPageDraft } from '../local-host/dist/team-page-drafts.js';
import { projectPluginRevision } from '@molis-ai/molis-work-test-kit/local-host-http';
import { openPagesStore } from '../../tests/fixtures/plugin-sync-stores.ts';
import { prepareSyncTestHome } from '../../tests/fixtures/runtime-personal-sync.ts';
import { PAGES_PLUGIN_ID } from '@molis-ai/molis-work-plugin-pages';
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

for(const withdrawal of ['membership','seat']) test('two signed-in Homes synchronize a team-created project and isolate private assets: '+withdrawal, {timeout:180000}, async t => {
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
  const personal = personalStorageSpace(f.authOrigin, 'work', 'alice');
  const create = async (side, title) => (await side.http.json('/api/settings/projects', {display_name:title, user_confirmed:true}, 201)).project;
  const source = await create(a, 'Private project');
  await a.enterTeam();
  const release = bindPersonalSpaceAuthority(a.personalHome, personal.spaceId, () => {});
  try {
    prepareSyncTestHome(a.personalHome);
    await seedPrivateAssets(a.personalHome, source, root, markers);
  } finally { release(); }
  const b = await f.login('bob');
  await b.enterTeam();
  assert.ok(f.credentials.has('alice') && f.credentials.has('bob'));
  assert.notEqual(f.credentials.get('alice'), f.credentials.get('bob'));
  const settings = await a.http.json('/api/sync');
  assert.equal(settings.copyAvailable, false);
  const policy = {spaceId:f.team.spaceId, revision:0, selections:settings.collections.map(row => row.selection)};
  assert.ok(policy.selections.some(row => row.collection_id === 'projects'));
  await put(a.http, '/api/sync/policy', policy);
  await put(b.http, '/api/sync/device', {automatic:true});
  const bob = f.credentials.get('bob');
  await until(() => f.events.some(row => row.credential === bob && row.type === 'ready'));

  const eventStart = f.events.length;
  const title = 'Shared project';
  const {project_id:id} = await create(a, title);
  const revision = await projectPluginRevision({get:path => a.http.json(path)}, id);
  await a.http.json('/api/settings/projects/' + id + '/plugins', {plugin_id:'pages', expected_revision:revision});
  const pageResponse = await a.http.request('/projects/' + id + '/');
  assert.equal(pageResponse.status, 200, await pageResponse.text());
  const pages = openPagesStore(a.teamHome, id);
  let pageId;
  try { pageId = pages.create({title:'Team document'}).id; }
  finally { pages.close(); }
  const start = performance.now();
  const run = await a.http.json('/api/sync/run', {});
  assert.equal(run.error, null);
  const projectPlugins = async side => (await side.http.json('/api/settings/project-plugins')).projects
    .find(project => project.project_id === id)?.plugins;
  await t.test('hint wakes the member without a manual pull', async () => {
    await until(async () => (await b.http.json('/api/settings/projects')).projects.some(row => row.project_id === id));
    assert.ok(f.events.slice(eventStart).some(row => row.credential === bob && row.type === 'change-hint'));
    t.diagnostic('Member observed the team project after ' + Math.round(performance.now() - start) + ' ms');
  });
  await t.test('T2-01 authorized project plugin membership reaches an existing member', async () => {
    await until(async () => (await projectPlugins(b))?.includes('pages'));
    assert.deepEqual(await projectPlugins(b), await projectPlugins(a));
    for (const enabled of [false, true]) {
      const expected_revision = await projectPluginRevision({get:path => a.http.json(path)}, id);
      const result = await a.http.request('/api/settings/projects/' + id + '/plugins', {
        method: enabled ? 'POST' : 'DELETE', body: JSON.stringify({plugin_id:'pages', expected_revision}),
      });
      assert.equal(result.status, 200, await result.text());
      assert.equal((await a.http.json('/api/sync/run', {})).error, null);
      await until(async () => (await projectPlugins(b))?.includes('pages') === enabled);
      assert.deepEqual(await projectPlugins(b), await projectPlugins(a));
    }
  });
  await t.test('remote catalog retains the team project identity', async () => {
    const receiver = await b.http.json('/api/sync/run', {});
    assert.equal(receiver.error, null);
    const {projects} = await b.http.json('/api/settings/projects');
    assert.ok(projects.some(row => row.project_id === id && row.display_name === title));
    assert.equal(projects.some(row => row.project_id === source.project_id), false);
  });
  await t.test('T2-04 owner recycle and restore reach both Homes within ten seconds without a manual sync', async () => {
    await put(a.http, '/api/sync/device', {automatic:true});
    const path = '/api/settings/projects/' + id + '/recycle';
    for (const recycled of [true, false]) {
      const {items:[before]} = await a.http.json(path);
      const start = performance.now();
      await a.http.json(path, {recycled, confirmed:true, expected_state:before.state, operation_id:randomUUID()});
      await until(async () => {
        const homes = await Promise.all([a,b].map(async side => {
          const [{items:[item]}, {projects}] = await Promise.all([side.http.json(path), side.http.json('/api/settings/projects')]);
          return item.recycled===recycled && projects.some(row=>row.project_id===id)===!recycled;
        }));
        return homes.every(Boolean);
      }, Math.max(0, 10_000 - (performance.now() - start)));
      const elapsed = Math.round(performance.now() - start);
      assert.ok(elapsed<=10_000, `owner lifecycle change took ${elapsed} ms`);
      t.diagnostic(`${recycled ? 'Recycle' : 'Restore'} reached both Homes in ${elapsed} ms`);
    }
    assert.deepEqual(await projectPlugins(b), await projectPlugins(a));
    assert.ok((await projectPlugins(b)).includes('pages'));
  });
  await t.test('signed-in project collaboration', async t => {
    await verifyCollaboration(t, f, id, {id:pageId, owner:PAGES_PLUGIN_ID});
  });
  await t.test('ten private assets stay off the wire, D1, R2, published memory and both team replicas', async () => {
    assert.ok(uploads.some(body => body.includes(id) && body.includes(title)));
    const tables = await f.cloud.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_cf_METADATA'").all();
    let catalogStored = false;
    for (const {name} of tables.results) {
      assert.match(name, /^\w+$/);
      const {results} = await f.cloud.db.prepare('SELECT * FROM "' + name + '"').all();
      const rows = JSON.stringify(results);
      inspect(rows, name);
      if (name === 'sync_events') catalogStored = rows.includes(id) && rows.includes(title);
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
  await t.test('withdrawal purges the team replica',async()=>{
    if(withdrawal==='membership')f.state.roles.delete('bob');else f.withdrawnSeats.add(bob);
    await b.http.request('/api/sync/run',{method:'POST',body:'{}'});
    await until(()=>!existsSync(b.teamHome));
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
