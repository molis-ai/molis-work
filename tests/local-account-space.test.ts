import assert from 'node:assert/strict';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {readWorkbenchText} from '@molis-ai/molis-work-host-base';
import {LocalActionGatewayClient} from '@molis-ai/molis-work-app-local-host';
import {say} from '@molis-ai/molis-work-plugin-sdk/ui';
import {changeMcpClientCredential, connectResidentAccount, NATIVE_SESSION_FILE, NATIVE_SESSION_HEADER} from '@molis-ai/molis-work-app-local-host/testing';
import {forwardMcpContext} from '../apps/local-host/dist/mcp-context-gateway.js';
import {completeInstallationLogin} from './fixtures/installation-login.js';
import {ensureStorageSpace, personalStorageSpace, teamStorageSpace} from '@molis-ai/molis-work-storage';
import {PERSONAL_SPACE_PROJECT_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import type {TeamSpaceStatus} from '@molis-ai/molis-work-contracts/platform/storage';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {projectPluginRevision} from '@molis-ai/molis-work-test-kit/local-host-http';
import {pagesSyncSelection, personalSyncFixture} from './fixtures/personal-sync-coordinator.js';
import {prepareSyncTestHome, runtimePersonalSync} from './fixtures/runtime-personal-sync.js';
import {openPagesStore} from './fixtures/plugin-sync-stores.js';
import {accountRefreshFixture} from './fixtures/account-refresh.js';
import {createSingleHomeTestCore} from './fixtures/local-web-core.js';

const page = 'local-account-page';
const teamId = 'team-local-switch';

async function setup(t: TestContext, failOpen?: (home: string) => boolean) {
  const f = await accountRefreshFixture(t, (home, options) => {
    if (failOpen?.(home)) throw new Error('Synthetic Home open failure');
    return createSingleHomeTestCore(options);
  });
  t.after(() => f.close());
  let token = f.rootToken;
  const proof = (value = token) => ({'x-molis-work-control-token':value});
  const call = (path: string, method = 'GET', body: unknown = {}) => f.request(path, method, proof(), body);
  const json = async (path: string, method = 'GET', body: unknown = {}, expected = 200) => {
    const response = await call(path, method, body);
    assert.equal(response.status, expected, path + ": " + await response.clone().text());
    return response.json();
  };
  const status = () => json('/api/personal/status?page=' + page);
  const prepare = async (intent: 'switch' | 'logout' = 'switch') => {
    await status();
    const {id} = await json('/api/personal/prepare?action=start&page=' + page + '&intent=' + intent, 'POST');
    const ack = await json('/api/personal/prepare?action=ack&page=' + page + '&id=' + id, 'POST');
    assert.equal(ack.ready, true);
    return '&page=' + page + '&preparation=' + id;
  };
  const personalId = (user: string) => personalStorageSpace(f.authOrigin, 'work', user).spaceId;
  const personalHome = (user: string) => join(f.home, 'spaces', personalId(user));
  const useProof = (kind: 'personal' | 'team' | 'local', user = 'alice') => {
    const directory = kind === 'team'
      ? join(f.home, 'teams', personalId(user), teamStorageSpace(f.authOrigin, 'work', teamId).spaceId)
      : personalHome(user);
    token = kind === 'local' ? f.rootToken : readFileSync(join(directory, 'config/web-control-token'), 'utf8').trim();
  };
  const select = async (kind: 'personal' | 'team' | 'local', user = 'alice') => {
    const target = kind === 'team' ? 'team&teamId=' + teamId : kind;
    await json('/api/personal/space?kind=' + target + await prepare(), 'POST');
    useProof(kind, user);
    const state = await status();
    assert.equal(state.ready, true);
    assert.equal(state.space, kind === 'local' ? 'local' : 'account');
    assert.equal(!!state.teamSpace, kind === 'team');
    assert.equal(state.identity.userId, user);
    assert.equal((await json('/api/spaces')).current.kind, kind);
  };
  /** A switch keeps the kind of space the person was in; a sign-in opens their own, and `device` then chooses the device's. */
  const signIn = async (user: string, {switchUser = false, device = false} = {}) => {
    f.setAuthUser(user);
    const path = switchUser ? 'switch?returnTo=%2F' + await prepare() : 'login?entry=1';
    await json('/api/personal/' + path, 'POST');
    assert.equal((await f.complete(f.loginState)).status, 200);
    if (switchUser) return;
    useProof('personal', user);
    if (device) await select('local', user);
  };
  const signOut = async () => {
    await json('/api/personal/logout?' + (await prepare('logout')).slice(1), 'POST');
    useProof('local');
  };
  const create = async () => (await json('/api/settings/projects', 'POST', {display_name:'Same name', user_confirmed:true}, 201)).project.project_id;
  const projects = async () => (await json('/api/settings/projects')).projects.map((project: {project_id: string}) => project.project_id);
  return {f, proof, call, json, status, prepare, select, signIn, signOut, create, projects, personalHome, useProof};
}

test('The device space opens only to someone signed in, does not start sync, and round trips without merging same-name projects', async t => {
  const {f, proof, call, json, status, prepare, select, signIn, signOut, create, projects} = await setup(t);
  const closed = async () => {
    for (const path of ['/api/settings/projects', '/api/spaces', '/projects/personal/api/events']) assert.equal((await call(path)).status, 401, path);
    assert.equal((await call('/api/settings/projects', 'POST', {display_name:'Nobody signed in', user_confirmed:true})).status, 401);
    assert.equal((await call('/api/sync')).status, 403);
    assert.match(await (await call('/')).text(), /data-account-entry/);
  };
  await closed();
  await signIn('alice');
  assert.equal((await status()).space, 'account', 'a sign-in opens the person\'s own space');
  await select('local');
  assert.deepEqual(await projects(), [], 'nothing was kept while nobody was signed in');
  const local = await create();
  assert.ok(local);
  const sync = await json('/api/sync');
  assert.equal(sync.available, false);
  assert.equal(sync.reason, say.text({owner:'workbench',key:'workbench.settings-sync.local-space'}));
  for (const path of ['/api/sync/purge-trash', '/api/sync/history/purge']) {
    const refused = await call(path, 'POST', {namespace:'any', key:'original', revision:1, confirm:true});
    assert.equal(refused.status, 409);
    const text_key = 'workbench.settings-sync.local-space-purge';
    assert.deepEqual(await refused.json(), {code:'actions.conflict',text_key,error:say.text({owner:'workbench',key:text_key})},
      'PTR-01 S-124: the device space has nothing in the cloud to clean up');
  }
  assert.equal((await json('/api/sync?view=indicator')).available, false);
  assert.deepEqual((await json('/api/spaces')).spaces.map((s: {kind: string}) => s.kind), ['local', 'personal']);
  assert.equal((await json('/api/spaces?view=teams')).current.kind, 'local');
  for (const path of ['/api/settings/projects', '/api/sync', '/api/spaces']) {
    assert.ok([401, 403, 409].includes((await f.request(path, 'GET', {...proof(), Cookie:''})).status), path);
  }
  assert.equal((await call('/api/personal/space?kind=local&teamId=other', 'POST')).status, 400);
  assert.equal((await call('/api/personal/space?kind=personal&kind=local', 'POST')).status, 400);
  assert.equal((await call('/api/personal/space?kind=personal', 'POST')).ok, false);
  const cancelled = await prepare();
  await json('/api/personal/prepare?action=cancel' + cancelled.replace('&preparation=', '&id='), 'POST');
  assert.equal((await call('/api/personal/space?kind=personal' + cancelled, 'POST')).ok, false);
  assert.deepEqual(await projects(), [local]);
  await select('personal');
  assert.deepEqual(await projects(), []);
  const personal = await create();
  assert.ok(personal);
  assert.notEqual(personal, local);
  const previous = proof();
  await select('local');
  assert.equal((await f.request('/api/settings/projects', 'GET', previous)).status, 409);
  assert.equal((await f.request('/api/settings/projects', 'POST', previous, {display_name:'stale'})).status, 403);
  assert.deepEqual(await projects(), [local]);
  await select('personal');
  assert.deepEqual(await projects(), [personal]);
  await select('local');
  assert.deepEqual(await projects(), [local]);
  await signOut();
  assert.equal((await status()).identity, null);
  await closed();
  await signIn('bob', {device:true});
  assert.deepEqual(await projects(), [local], 'what the device space holds is kept, for whoever signs in here next');
});

test('A → B → A keeps the shared device Home separate from both personal replicas and retires the old browser', async t => {
  const {f, signIn, status, select, proof, create, projects, useProof} = await setup(t);
  await signIn('alice', {device:true});
  const local = await create(), cookie = f.cookie;
  await signIn('bob', {switchUser:true});
  assert.equal((await status()).identity.userId, 'bob');
  assert.equal((await status()).space, 'local');
  assert.deepEqual(await projects(), [local]);
  assert.equal((await f.request('/api/settings/projects', 'GET', {Cookie:cookie, ...proof()})).ok, false);
  await select('personal', 'bob');
  const bob = await create(), old = proof();
  await signIn('alice', {switchUser:true});
  useProof('personal');
  assert.equal((await status()).identity.userId, 'alice');
  assert.equal((await status()).space, 'account');
  assert.deepEqual(await projects(), []);
  assert.equal((await f.request('/api/settings/projects', 'GET', old)).status, 409);
  await select('local');
  assert.deepEqual(await projects(), [local]);
  await signIn('bob', {switchUser:true});
  await select('personal', 'bob');
  assert.deepEqual(await projects(), [bob]);
});

test('Local settings explain shared connections and keep the platform switch and default per account', async t => {
  const {call, json, signIn, select} = await setup(t);
  const view = async (path: string) => {
    const response = await call(path);
    assert.equal(response.status, 200, path);
    return response.text();
  };
  const localNotice = async (local: boolean) => {
    const connections = await view('/settings/connections');
    assert.ok(connections.includes('data-connectors-settings'));
    assert.equal(connections.includes(readWorkbenchText('workbench.settings-connector-guide.local-scope')), local);
    const models = await view('/settings/models');
    assert.ok(models.includes('data-managed-track'));
    assert.equal(models.includes(readWorkbenchText('workbench.settings-models.managed-enable-local-hint')), local);
    const draft = await view('/settings/models?new=1&template=deepseek');
    assert.ok(draft.includes('data-model-api-key'));
    assert.equal(draft.includes(readWorkbenchText('workbench.settings-models.local-key-scope')), local);
  };
  const endpoint = '/api/settings/models/managed';
  const track = async () => {
    const {managed} = await json(endpoint);
    return [managed.active_track, managed.selected_model_id];
  };
  await signIn('alice');
  await localNotice(false);
  await select('local');
  await localNotice(true);
  await json(endpoint, 'POST', {active_track:'managed', model_id:'molis/deepseek-v4-pro'});
  await signIn('bob', {switchUser:true});
  assert.deepEqual(await track(), ['byok', 'molis/deepseek-flash']);
  await json(endpoint, 'POST', {active_track:'byok'});
  await signIn('alice', {switchUser:true});
  assert.deepEqual(await track(), ['managed', 'molis/deepseek-v4-pro']);
});

test('Discussions know the person signed in: nobody gives a name, and each account keeps its own beside the device\'s', async t => {
  const {f, proof, signIn, status, select, create, useProof} = await setup(t);
  const jar = new Map<string, string>();
  const ask = async (path: string, method: 'GET' | 'POST') => {
    const response = await f.request(path, method, {...proof(), Cookie:[f.cookie, ...jar.values()].join('; ')});
    assert.equal(response.status, 200, path + ': ' + await response.clone().text());
    for (const cookie of response.headers.getSetCookie()) if (cookie.startsWith('molis_work_session_')) jar.set(cookie.split('=')[0]!, cookie.split(';')[0]!);
    return response.json();
  };
  const open = async (project: string) => {
    await ask(`/projects/${project}/api/im/connect`, 'POST');
    const {room} = await ask(`/im/api/projects/${project}/room`, 'POST');
    assert.equal(room.member_count, 1);
    return (await ask('/im/api/session', 'GET')).member as {id: string; display_name: string};
  };
  await signIn('alice', {device:true});
  const device = await open(await create());
  assert.equal(device.display_name, 'alice');
  await select('personal');
  const own = await create(), alice = await open(own);
  assert.equal(alice.display_name, 'alice');
  assert.notEqual(alice.id, device.id, 'another space, other discussions');
  jar.clear();
  assert.deepEqual(await open(await create()), alice, 'a browser new to discussions, in a project never opened before');
  assert.deepEqual(await open(own), alice);

  await signIn('bob', {switchUser:true});
  useProof('personal', 'bob');
  await status();
  assert.equal((await open(await create())).display_name, 'bob');
});

test('An unavailable team or failed personal Home never strands the device workspace, and an active team can return to local', async t => {
  let fail = false, active = false;
  const {json, status, signIn, call, prepare, create, projects, select} = await setup(t, home => fail && home.includes('/spaces/'));
  const original = fetch;
  const origin = 'https://sync.example.test';
  const previous = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previous;
  });
  t.mock.method(globalThis, 'fetch', (async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== origin) return original(input, init);
    assert.equal(url.pathname, '/v1/team/status');
    assert.equal(new Headers(init?.headers).get('x-molis-team-id'), teamId);
    if (!active) return Response.json({error:'TEAM_SEAT_UNCONFIRMED'}, {status:503});
    return Response.json({
      teamId, role:'MEMBER', active:true, syncEnabled:true, readOnly:false, seatAssigned:true,
      membershipId:'m-alice', workbenchEpoch:0, projectEpoch:'1'.repeat(64),
      projectTemplate:{revision:0, plugins:[]}, projectAccess:[],
      usedBytes:0, limitBytes:1000, planCode:null, creditBalance:null,
      abilities:{createProject:false, deleteProject:false, restoreProject:false, purgeProject:false,
        manageProjectPlugins:false, invokeAI:false, manageAI:false},
    } satisfies TeamSpaceStatus);
  }) as typeof fetch);
  await signIn('alice', {device:true});
  const deviceProject = await create();
  fail = true;
  assert.equal((await call('/api/personal/space?kind=personal' + await prepare(), 'POST')).ok, false);
  assert.equal((await status()).preparation, null);
  assert.deepEqual(await projects(), [deviceProject]);
  fail = false;
  await select('personal');
  await select('local');
  await json('/api/personal/space?kind=team&teamId=' + teamId + await prepare(), 'POST', {}, 503);
  assert.equal((await status()).space, 'local');
  assert.deepEqual(await projects(), [deviceProject]);
  active = true;
  await select('team');
  assert.deepEqual(await projects(), []);
  await select('local');
  assert.deepEqual(await projects(), [deviceProject]);
});

test('Native login retries and the WebView attachment retain the explicitly selected device Home', async t => {
  const {f, status, projects, create, select, useProof} = await setup(t);
  const native = {[NATIVE_SESSION_HEADER]:readFileSync(join(f.home, NATIVE_SESSION_FILE), 'utf8').trim()};
  assert.equal((await f.request('/api/settings/projects', 'GET', {...native, Cookie:''})).status, 401, 'the desktop shell acts for nobody before the first sign-in');
  const first = await f.request('/api/personal/login?entry=1', 'POST', native);
  assert.equal(first.status, 200);
  const nonce = f.loginState;
  const replaced = await f.request('/api/personal/login?entry=1', 'POST', {...native, 'x-molis-account-login':nonce});
  assert.equal(replaced.status, 200);
  const started = await replaced.json();
  assert.notEqual(f.loginState, nonce);
  const finish = (url: string) => completeInstallationLogin((path, init) => f.request(path, 'POST',
    {...native, ...Object.fromEntries(new Headers(init?.headers))}, JSON.parse(String(init?.body))), url, 'alice@example.test');
  assert.equal((await finish(started.loginUrl)).status, 200);
  const opened = await (await f.request('/api/personal/status?attempt=' + started.loginAttempt, 'GET', native)).json();
  assert.equal(opened.identity.userId, 'alice');
  assert.equal(opened.loginCompleted, true);
  assert.equal(opened.space, 'account');
  assert.equal((await f.request('/api/personal/native-attach?ticket=' + opened.browserSessionTicket, 'POST')).status, 200);
  useProof('personal');
  await select('local');
  const local = await create();
  const state = await (await f.request('/api/personal/status', 'GET', native)).json();
  assert.equal(state.space, 'local');
  assert.equal((await f.request('/api/settings/projects', 'GET', {Cookie:''})).ok, false);
  // S-14: signed in, the desktop shell reaches the space the person chose, the device's own too.
  const shell = () => f.request('/api/settings/projects', 'GET', {...native, Cookie:''});
  assert.deepEqual((await (await shell()).json()).projects.map((project: {project_id: string}) => project.project_id), [local]);
  assert.equal((await f.request('/api/personal/native-attach?ticket=' + state.browserSessionTicket, 'POST')).status, 200);
  assert.equal((await status()).space, 'local');
  assert.deepEqual(await projects(), [local]);
  // As in BLIND-10 the Host's clock crosses the lifetime of this installation login.
  t.mock.timers.enable({apis:['Date'], now:Date.now() + 91 * 86400000});
  const expired = await (await f.request('/api/personal/status', 'GET', native)).json();
  assert.equal(expired.expired, true);
  assert.equal(expired.space, 'local');
  assert.equal((await f.request('/api/personal/native-attach?ticket=' + expired.browserSessionTicket, 'POST')).status, 200);
  const paused = await (await f.request('/api/sync')).json();
  assert.equal(paused.expired, true);
  const renewal = await f.request('/api/personal/login?returnTo=%2F', 'POST', native);
  assert.equal(renewal.status, 200);
  assert.equal((await finish((await renewal.json()).loginUrl)).status, 200);
  const renewed = await status();
  assert.equal(renewed.space, 'local');
  assert.equal(renewed.expired, undefined);
  assert.equal(renewed.accountGeneration, state.accountGeneration);
  assert.deepEqual(await projects(), [local]);
  await select('personal');
  assert.equal((await (await f.request('/api/personal/status', 'GET', native)).json()).space, 'account');
  assert.deepEqual(await projects(), []);
});

test('S-07 In the device space an outside tool and the command line reach the space that is open, and lose it with the switch', {timeout:60_000}, async t => {
  const {f, select, signIn, create} = await setup(t), client = 'runtime:codex';
  await signIn('alice');
  const own = await create();
  changeMcpClientCredential(f.home, client, 'connect');
  // The fixture hands the server its token; a real one writes it here, where another process reads it.
  mkdirSync(join(f.home, 'config'), {recursive:true});
  writeFileSync(join(f.home, 'config/web-control-token'), f.rootToken, {mode:0o600});
  const attach = async () => {
    const at = await connectResidentAccount(f.home, f.origin);
    const gateway = new LocalActionGatewayClient({url:f.origin, homeDirectory:at.homeDirectory, controlToken:at.controlToken, credentialHomeDirectory:f.home, clientId:client, projectId:null});
    return {at, discover: () => gateway.discover({actor_id:client, project_id:null, audience:'mcp', principal:{kind:'mcp_client', client_id:client}, permissions:[]}),
      projects: async () => (JSON.parse((await forwardMcpContext({url:f.origin, controlToken:at.controlToken, credentialHomeDirectory:f.home, operation:'tool',
        host:{homeDirectory:at.homeDirectory, runtimeContext:{runtime_id:'codex', stable_work_context_id:'device-space', host_declares_stable:true}},
        context:{runtimeSessionId:null, runtimeSessionIdSource:null}, tool:{name:'molis_work_v1_context_list_projects', arguments:{}},
        signal:new AbortController().signal, checkCurrent() {}, updateCache() {}}))!) as {projects: {project_id: string}[]}).projects.map(project => project.project_id)};
  };
  const inAccount = await attach();
  assert.deepEqual((await inAccount.projects()).filter(id => id !== PERSONAL_SPACE_PROJECT_ID), [own]);
  await select('local');
  const device = await create(), inDevice = await attach();
  assert.equal(inDevice.at.homeDirectory, f.home, 'the device space is the installation\'s own folder');
  assert.deepEqual((await inDevice.projects()).filter(id => id !== PERSONAL_SPACE_PROJECT_ID), [device]);
  assert.ok((await inDevice.discover()).length > 0);
  await assert.rejects(inAccount.projects(), {code:'host.request_refused'}, 'the space it was given is closed');
  await select('personal');
  await assert.rejects(inDevice.projects(), {code:'host.request_refused'}, 'nobody has the device space open');
  await assert.rejects(inDevice.discover(), {code:'host.request_refused'});
  assert.deepEqual((await (await attach()).projects()).filter(id => id !== PERSONAL_SPACE_PROJECT_ID), [own]);
});

test('Same-name Pages documents stay independent, only the personal edit reaches a second device', {timeout:60000}, async t => {
  const {f, call, json, signIn, select, create, personalHome} = await setup(t);
  const remote = personalSyncFixture(t);
  const plugin = pagesSyncSelection.plugin_uuid;
  const previous = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = previous;
  });
  const localFetch = fetch;
  let syncRequests = 0;
  t.mock.method(globalThis, 'fetch', (async (input, init) => {
    if (new URL(String(input)).origin !== 'http://127.0.0.1:8788') return localFetch(input, init);
    syncRequests++;
    return remote.transport(input, init);
  }) as typeof fetch);
  const post = async (path: string, body: unknown) => {
    const response = await call(path, 'POST', body);
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  };
  const write = async (text: string, id: string) => {
    const revision = await projectPluginRevision({get:path => json(path)}, id);
    await post('/api/settings/projects/' + id + '/plugins', {plugin_id:plugin, expected_revision:revision});
    const pages = '/projects/' + id + '/api/plugins/' + plugin + '/pages';
    const doc = (await post(pages, {title:'Same title', markdown:'First draft'})).document;
    const path = pages + '/' + doc.id;
    const edited = (await post(path, {markdown:text, expected_version:doc.version})).document;
    assert.ok(JSON.stringify(edited.body).includes(text));
    return {id, path, docId:doc.id, body:edited.body};
  };
  await signIn('alice', {device:true});
  const local = await write('Only on the original device', await create());
  const unfiledLocal = await write('Device inbox', PERSONAL_SPACE_PROJECT_ID);
  assert.deepEqual((await json(local.path)).document.body, local.body);
  assert.deepEqual((await json(unfiledLocal.path)).document.body, unfiledLocal.body);
  assert.equal((await json('/api/sync')).available, false);
  await select('personal');
  const personal = await write('Only in the signed-in space', await create());
  const unfiledPersonal = await write('Cloud inbox', PERSONAL_SPACE_PROJECT_ID);
  assert.notEqual(local.docId, personal.docId);
  await select('local');
  assert.deepEqual((await json(local.path)).document.body, local.body);
  assert.deepEqual((await json(unfiledLocal.path)).document.body, unfiledLocal.body);
  assert.equal(syncRequests, 0);
  // The first installation has closed its personal Home. Run that exact replica and
  // a second, independent Home against the test transport, with only Pages selected.
  const first = personalHome('alice'), second = join(dirname(remote.homes[0]!), 'new-device');
  const space = personalStorageSpace(f.authOrigin, 'work', 'alice');
  ensureStorageSpace(second, space);
  prepareSyncTestHome(second);
  await withMolisWorkProjectCatalog({homeDirectory:second}, async catalog => {
    const project = await catalog.ensureSyncedProject({project_id:personal.id, display_name:'Same name', actor_id:'alice'}, () => {});
    const inbox = await catalog.ensurePersonalSpace('alice');
    for (const item of [project, inbox]) await catalog.addProjectPlugin({project_id:item.project_id, plugin_id:plugin, actor_id:'alice'});
  });
  const from = await runtimePersonalSync(first, space);
  try {
    assert.notEqual(from.sync.status().device.automatic, true);
    await from.sync.save({spaceId:space.spaceId, revision:0, selections:[pagesSyncSelection]});
    await from.sync.run();
    assert.equal(from.sync.status().error, null);
    const to = await runtimePersonalSync(second, space);
    try {
      await to.sync.run();
      assert.equal(to.sync.status().error, null);
      assert.ok(remote.events.length);
      assert.ok(!JSON.stringify(remote.events).includes(local.docId));
      assert.ok(!JSON.stringify(remote.events).includes(local.id));
      assert.ok(!JSON.stringify(remote.events).includes(unfiledLocal.docId));
      for (const sent of [personal, unfiledPersonal]) {
        const received = openPagesStore(second, sent.id);
        try {
          assert.deepEqual(received.get(sent.docId).body, sent.body);
          assert.deepEqual(received.list().map(item => item.id), [sent.docId]);
        } finally { received.close(); }
      }
    } finally { await to.close(); }
  } finally { await from.close(); }
  await select('personal');
  assert.deepEqual((await json(personal.path)).document.body, personal.body);
  assert.deepEqual((await json(unfiledPersonal.path)).document.body, unfiledPersonal.body);
  await select('local');
  assert.deepEqual((await json(local.path)).document.body, local.body);
  assert.deepEqual((await json(unfiledLocal.path)).document.body, unfiledLocal.body);
});
