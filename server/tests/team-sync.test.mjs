import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';

const origin = 'https://auth.example.test';
const teamId = 'team-a';
const hash = tuple => createHash('sha256').update(JSON.stringify(tuple)).digest('hex');
const teamSpace = id => 'space_' + hash([origin, 'work', 'TENANT', id]);
const catalog = {plugin_uuid: 'io.molis.work.module.projects.v1', collection_id: 'projects', cascade_children: true};
const guidance = {plugin_uuid: 'system.project-guidance', collection_id: 'guidance'};
const namespace = selection => JSON.stringify([selection.plugin_uuid, selection.collection_id]);

test('tenant catalog and guidance use the personal two-field transport with live tenant isolation', async t => {
  let member = true, active = true, mySeatAssigned = true, version = 0;
  let balanceReads = 0, membershipReads = 0, billingReads = 0;
  const role = bearer => bearer.slice('Bearer '.length).toUpperCase();
  const grants = Object.fromEntries([
    'project.create', 'project.delete', 'plugin.manage', 'approval.decide', 'memory.manage',
    'im.read', 'im.post', 'im.share.manage', 'sync.use', 'sync.restore', 'sync.purge', 'ai.invoke', 'ai.policy',
  ].map(capability => ['work.' + capability, {OWNER: 'ALL', ADMIN: 'ALL', MEMBER: 'ALL', SELF: 'NONE'}]));
  grants['work.project.delete'].MEMBER = 'SELF';
  grants['work.plugin.manage'].MEMBER = 'NONE';
  grants['work.sync.restore'].MEMBER = 'NONE';
  grants['work.plugin.manage'].ADMIN = 'NONE';
  const cloud = await openWorker(async (input, init) => {
    const req = new Request(input, init);
    const path = new URL(req.url).pathname;
    const bearer = req.headers.get('Authorization');
    assert.match(bearer, /^Bearer (owner|admin|member)$/);
    if (path === '/api/v1/users/me') return Response.json({
      data: {user: {userId: role(bearer), issuer: origin}, session: {applicationId: 'work'}},
    });
    if (path === '/api/v1/tenants') {
      assert.equal(member, false);
      return Response.json({data: {items: [], nextCursor: null}});
    }
    if (path.endsWith('/members')) return Response.json({data:{items:['OWNER','ADMIN','MEMBER'].map(userId=>({
      userId,role:userId,tenantId:teamId,status:'ACTIVE',version:1,membershipId:'m-'+userId,
    })),nextCursor:null}});
    membershipReads++;
    if (!member) return Response.json({error: {code: 'FORBIDDEN'}}, {status: 403});
    const tenantId = path.split('/').at(-1);
    const etag = `"${tenantId}:${role(bearer)}"`;
    if (req.headers.get('If-None-Match') === etag) return new Response(null, {status: 304, headers: {ETag: etag}});
    return Response.json({
      data: {tenantId, status: 'ACTIVE', myRole: role(bearer), membershipVersion: 1, version: 1, membershipId: 'm-'+role(bearer)},
    }, {headers: {ETag: etag}});
  }, origin, 'work', {signed: true, teamAuth: {
    policy(req) {
      assert.equal(new URL(req.url).pathname, '/internal/v1/role-policies/molis-work');
      assert.equal(req.headers.get('Authorization'), null);
      assert.equal(req.headers.get('X-Molis-Internal-Secret'), 'fixture-secret');
      const etag = `"${version}"`;
      if (req.headers.get('If-None-Match') === etag) return new Response(null, {status: 304, headers: {ETag: etag}});
      return Response.json({data: {scopeId: 'molis-work', policyVersion: version, grants}}, {headers: {ETag: etag}});
    },
    billing(req) {
      const url = new URL(req.url);
      assert.equal(url.origin, 'https://billing.example.test');
      assert.equal(url.searchParams.get('ownerKind'), 'TENANT');
      assert.equal(url.searchParams.get('product'), 'WORK');
      const ownerId = url.searchParams.get('ownerId');
      assert.ok([teamId, 'team-b'].includes(ownerId));
      assert.match(req.headers.get('Authorization'), /^Bearer (owner|admin|member)$/);
      const owner = {ownerKind: 'TENANT', ownerId, product: 'WORK'};
      if (url.pathname === '/api/v1/credits/balance') {
        balanceReads++;
        assert.equal(req.method, 'GET');
        return Response.json({data: {...owner, available: '7'}});
      }
      if (url.pathname === '/internal/v1/work/seat') {
        const userId=req.headers.get('X-Molis-Seat-Subject');
        return Response.json({data:{...owner,userId,seatId:mySeatAssigned?'seat-'+userId:null}});
      }
      billingReads++;
      assert.equal(url.pathname, '/api/v1/entitlements/check');
      assert.equal(req.method, 'POST');
      const seatAssigned = active && mySeatAssigned;
      return Response.json({data: {...owner, active, seatAssigned, mySeatAssigned,
        planId: 'test-team', entitlements: seatAssigned ? {syncEnabled: true, historyRetentionDays:'180',storageLimitBytes: '100000'} : null}});
    },
  }});
  t.after(cloud.close);
  const call = (path, body, {user = 'owner', tenant = teamId, after, method = body === undefined ? 'GET' : 'POST'} = {}) => cloud.request(
    'https://sync.example.test' + path, {method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: {Authorization: 'Bearer ' + user, ...(after !== undefined && {'X-Molis-Sync-After':String(after)}), ...(tenant ? {'X-Molis-Team-Id': tenant} : {})}},
  );
  async function ok(response) {
    const result = await response;
    const data = await result.json();
    assert.equal(result.status, 200, JSON.stringify(data));
    return data;
  }
  async function deny(response, status, code) {
    const result = await response;
    assert.deepEqual([result.status, (await result.json()).error], [status, code]);
  }

  const spaceId = teamSpace(teamId);
  const policy = {spaceId, revision: 0, selections: [catalog, guidance]};
  const value = {format: 1, spaceId, plugins: [], project: {id: 'p', title: 'Project', created_at: '2026-12-10T12:00:00.000Z', updated_at: '2026-12-10T12:00:00.000Z'}};
  const legacy = {plugin_id: catalog.plugin_uuid, publisher_id: 'molis', publisher_signature: 'official-project-catalog-binding',
    collection_id: catalog.collection_id, schema_version: 1};
  const legacyNamespace = JSON.stringify(Object.values(legacy));
  const read = ns => '/v1/changes?' + new URLSearchParams({namespace: ns, after: '0'});
  const current = (key, ns = namespace(catalog)) => '/v1/changes?' + new URLSearchParams({namespace: ns, key});
  const check = '/v1/changes/check';
  const create = {namespace: namespace(catalog), policyRevision: 1, mutation: {key: 'p', base: 0, value, operationId: 'create'}, attachments: []};
  const guidanceChange = {namespace: namespace(guidance), policyRevision: 1, attachments: [],
    mutation: {key: '["p","project_guidance","p"]', base: 0, operationId: 'guidance', value: {space_id: spaceId, project_id: 'p', entries: [], revisions: []}}};

  await deny(call('/v1/policy', policy, {method: 'PUT', user: 'member'}), 403, 'TEAM_POLICY_DENIED');
  await deny(call('/v1/policy', {...policy, selections: [legacy]}, {method: 'PUT'}), 400, 'INVALID_FIELD');
  await deny(call('/v1/policy', {...policy, selections: [{...guidance, cascade_children: true}]}, {method: 'PUT'}), 403, 'TEAM_PERSONAL_ASSET');
  assert.equal((await ok(call('/v1/policy', policy, {method: 'PUT'}))).revision, 1);
  for (const collection_id of ['team_copy', 'team_copy_parts', 'partition-enablement']) {
    const selection = {...catalog, collection_id};
    await deny(call('/v1/policy', {...policy, revision: 1, selections: [selection]}, {method: 'PUT'}), 403, 'TEAM_PERSONAL_ASSET');
    await deny(call(read(namespace(selection))), 403, 'TEAM_PERSONAL_ASSET');
  }
  await deny(call(read(legacyNamespace)), 403, 'TEAM_PERSONAL_ASSET');
  await deny(call(current('p', legacyNamespace)), 403, 'TEAM_PERSONAL_ASSET');
  await deny(call(current('')), 400, 'INVALID_KEY');
  await deny(call(current('personal')), 403, 'TEAM_PERSONAL_ASSET');
  await deny(call(current(guidanceChange.mutation.key, namespace(guidance))), 403, 'TEAM_PERSONAL_ASSET');
  await deny(call('/v1/changes', {changes: [create, {...guidanceChange, namespace: legacyNamespace}]}), 403, 'TEAM_PERSONAL_ASSET');
  assert.equal((await ok(call('/v1/quota'))).usedBytes, 0);
  await deny(call('/v1/changes', {...create, mutation: {...create.mutation, value: {...value, directory: '/private'}}}), 403, 'TEAM_PERSONAL_ASSET');
  await deny(call('/v1/blobs/reserve', {namespace: namespace(catalog)}), 403, 'TEAM_PERSONAL_ASSET');
  const {plugins: _omitted, ...withoutPlugins} = value;
  for (const invalid of [withoutPlugins,{...value,spaceId:teamSpace('team-b')},
    ...[{id:'different'}, {title:' \t '}, {created_at:'now'}, {updated_at:'2026-02-30T00:00:00.000Z'},
      {apiKey:'secret'}, {accessToken:'secret'}, {userId:'victim'}, {personalMemory:'ref'}].map(change => ({...value,project:{...value.project,...change}}))]) {
    await deny(call('/v1/changes',{...create,mutation:{...create.mutation,value:invalid}}),403,'TEAM_PERSONAL_ASSET');
  }
  assert.deepEqual(await ok(call(check, {...create, mutation: {...create.mutation,
    value: {...value, futureFlag: true, project: {...value.project, futureTag: 'v2'}}}})), {allowed: true});
  assert.equal(cloud.sql.prepare('SELECT count(*) AS n FROM sync_receipts').get().n,0);
  assert.equal((await ok(call('/v1/quota'))).usedBytes,0);
  const batch = await ok(call('/v1/changes', {changes: [create, guidanceChange]}));
  const revision = batch.receipts[0].revision;
  let accessRevision=1;
  for (const user of ['member','admin']) {
    assert.deepEqual((await ok(call(read(namespace(catalog)),undefined,{user}))).events,[]);
    const userId=user.toUpperCase();
    await ok(call('/v1/team/projects',{projectId:'p',action:'invite',operationId:user,revision:accessRevision++,userId,membershipId:'m-'+userId,role:'manager'}));
    await ok(call('/v1/team/projects',{projectId:'p',action:'accept',operationId:'accept',revision:accessRevision++,invitationId:user},{user}));
  }
  assert.equal((await ok(call(read(namespace(catalog)), undefined, {user: 'member'}))).events[0].key, 'p');
  assert.deepEqual(await ok(call(current('p'), undefined, {user: 'member'})), {
    spaceId, namespace: namespace(catalog), key: 'p', event: {...create.mutation, revision, attachments: []},
  });
  assert.deepEqual(await ok(call(current('missing'))), {spaceId, namespace: namespace(catalog), key: 'missing', event: null});
  await deny(call(current('p'), undefined, {tenant: 'team-b'}), 403, 'COLLECTION_DISABLED');
  assert.equal((await ok(call(read(namespace(guidance)), undefined, {user: 'member'}))).events[0].key, guidanceChange.mutation.key);
  assert.deepEqual((await ok(call('/v1/round'))).heads.map(head => head.namespace).sort(), [namespace(catalog), namespace(guidance)].sort());
  assert.equal((await ok(call('/v1/quota', undefined, {tenant: 'team-b'}))).usedBytes, 0);
  assert.deepEqual((await ok(call('/v1/policy', undefined, {tenant: null}))).selections, []);
  assert.equal(balanceReads, 0);

  const pages = '94020ba8-1177-4976-a21a-f2ee58b702e2';
  const otherPlugin = '11111111-1111-4111-8111-111111111111';
  const plugins = {...create, mutation: {...create.mutation, base: revision, operationId: 'plugins', value: {...value, plugins: [pages]}}};
  for (const invalid of [['pages'], [pages.toUpperCase()], [pages, pages], [pages, otherPlugin]]) {
    const bad = {...plugins, mutation: {...plugins.mutation, value: {...value, plugins: invalid}}};
    await deny(call('/v1/changes', bad), 403, 'TEAM_PERSONAL_ASSET');
  }
  await deny(call('/v1/changes', plugins, {user: 'member'}), 403, 'TEAM_POLICY_DENIED');
  await deny(call(check, plugins, {user: 'admin'}), 403, 'TEAM_POLICY_DENIED');
  const pluginRevision = (await ok(call('/v1/changes', plugins))).revision;
  await deny(call('/v1/changes', {...create, mutation: {...create.mutation, base: pluginRevision, operationId: 'remove-plugins'}}, {user: 'member'}), 403, 'TEAM_POLICY_DENIED');
  await deny(call('/v1/history/restore', {namespace: namespace(catalog), key: 'p', revision: pluginRevision, sourceRevision: revision,
    operationId: 'restore-plugin-list', policyRevision: 1}, {user: 'admin'}), 403, 'TEAM_POLICY_DENIED');

  const removal = {...create, mutation: {...create.mutation, base: pluginRevision, operationId: 'delete', value: null}};
  await deny(call('/v1/changes', removal, {user: 'member'}), 403, 'TEAM_POLICY_DENIED');
  await deny(call(check, removal, {user: 'member'}), 403, 'TEAM_POLICY_DENIED');
  await deny(call(check, removal, {tenant: null}), 400, 'TEAM_ID_REQUIRED');
  await deny(call(check, {...removal, namespace: legacyNamespace}), 403, 'TEAM_PERSONAL_ASSET');
  await deny(call(check, guidanceChange), 403, 'TEAM_PERSONAL_ASSET');
  await deny(call(check, {...removal, policyRevision: 0}), 409, 'SYNC_POLICY_CONFLICT');
  const usage = await ok(call('/v1/quota'));
  const receiptCount = () => cloud.sql.prepare('SELECT count(*) AS total FROM sync_receipts WHERE space=?').get(spaceId).total;
  const receiptsBefore = receiptCount();
  assert.deepEqual(await ok(call(check, removal)), {allowed: true});
  assert.equal(receiptCount(), receiptsBefore);
  assert.deepEqual(await ok(call('/v1/quota')), usage);
  assert.equal((await ok(call(current('p')))).event.revision, pluginRevision);

  grants['work.project.delete'].OWNER = 'NONE';
  version++;
  await deny(call(check, removal), 403, 'TEAM_POLICY_DENIED');
  assert.equal((await ok(call('/v1/team/status'))).abilities.deleteProject, false);
  await deny(call('/v1/changes', removal), 403, 'TEAM_POLICY_DENIED');
  grants['work.project.delete'].OWNER = 'ALL';
  version++;
  const late = {...guidanceChange,mutation:{...guidanceChange.mutation,base:batch.receipts[1].revision,operationId:'late-guidance'}};
  const beforeDeletion = receiptCount();
  await deny(call('/v1/changes',{changes:[removal,late]}),403,'TEAM_PROJECT_DENIED');
  assert.equal(receiptCount(),beforeDeletion);
  assert.equal((await ok(call(current('p')))).event.revision,pluginRevision);
  const deletion = await ok(call('/v1/changes', removal));
  await deny(call('/v1/changes',late),403,'TEAM_PROJECT_DENIED');
  await deny(call('/v1/changes',guidanceChange),403,'TEAM_PROJECT_DENIED');
  assert.equal(receiptCount(),beforeDeletion+1);
  assert.deepEqual(await ok(call(read(namespace(guidance)))),{events:[],more:false});
  await t.test('hidden guidance never consumes a page slot or hides the next live project', async () => {
    // Adjacent saves to one key can be coalesced. Use distinct live projects across the page boundary.
    const expected = [];
    let followup;
    for (let i=0; i<21; i++) {
      const id = 'q-' + i, key = JSON.stringify([id,'project_guidance',id]);
      const project = {...value,project:{...value.project,id}};
      await ok(call('/v1/changes',{...create,mutation:{key:id,base:0,value:project,operationId:'create-'+id}}));
      const mutation = {key,base:0,operationId:id,value:{...guidanceChange.mutation.value,project_id:id}};
      const receipt = await ok(call('/v1/changes',{...guidanceChange,mutation}, i===20 ? {after:0} : {}));
      expected.push([key,receipt.revision]);
      followup = receipt.followup;
    }
    const page = after => ok(call('/v1/changes?' + new URLSearchParams({namespace:namespace(guidance),after})));
    const first = await page(0);
    assert.equal(first.more,true);
    assert.deepEqual(followup.page,first);
    const next = await page(first.events.at(-1).revision);
    assert.equal(next.more,false);
    const rows = [...first.events,...next.events];
    assert.deepEqual(rows.map(row=>[row.key,row.revision]),expected);
    assert.deepEqual(await page(rows.at(-1).revision),{events:[],more:false});
  });
  await t.test('guidance hidden while its project was in the trash reaches a device that read on past it', async () => {
    const last = async () => (await ok(call('/v1/changes?' + new URLSearchParams({namespace:namespace(guidance),after:'0'})))).events.at(-1).revision;
    const head = (await ok(call(current('q-0')))).event.revision;
    const gone = await ok(call('/v1/changes', {...create, mutation: {key:'q-0',base:head,operationId:'delete-q-0',value:null}}));
    const seen = Math.max(await last(), gone.revision);
    await ok(call('/v1/trash/restore', {namespace:namespace(catalog),key:'q-0',revision:gone.revision,policyRevision:1,operationId:'restore-q-0'}));
    const after = await ok(call('/v1/changes?' + new URLSearchParams({namespace:namespace(guidance),after:String(seen)})));
    assert.deepEqual(after.events.map(row => row.key), [JSON.stringify(['q-0','project_guidance','q-0'])]);
  });
  const purge = {namespace: namespace(catalog), key: 'p', revision: deletion.revision, confirm: true};
  const paid = await ok(call('/v1/team/status'));
  assert.equal(paid.creditBalance, 7);
  assert.equal(paid.readOnly, false);
  assert.deepEqual(paid.abilities, {invokeAI:true,manageAI:true,createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true});
  assert.deepEqual((await ok(call('/v1/team/status', undefined, {user: 'admin'}))).abilities,
    {invokeAI:true,manageAI:true,createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: false});
  assert.deepEqual((await ok(call('/v1/team/status', undefined, {user: 'member'}))).abilities,
    {invokeAI:true,manageAI:true,createProject: true, deleteProject: false, restoreProject: false, purgeProject: false, manageProjectPlugins: false});
  grants['work.project.create'].OWNER = 'NONE';
  grants['work.sync.purge'].OWNER = 'NONE';
  version++;
  assert.deepEqual((await ok(call('/v1/team/status'))).abilities,
    {invokeAI:true,manageAI:true,createProject: false, deleteProject: true, restoreProject: false, purgeProject: false, manageProjectPlugins: true});
  grants['work.project.create'].OWNER = 'ALL';
  grants['work.sync.purge'].OWNER = 'ALL';
  version++;
  active = false;
  assert.equal((await ok(call('/v1/team/status'))).readOnly, true);
  assert.equal((await ok(call('/v1/round'))).readOnly, true);
  assert.ok((await ok(call(read(namespace(catalog))))).events.length);
  await deny(call('/v1/changes', removal), 409, 'TEAM_SYNC_READ_ONLY');
  await deny(call(check, removal), 409, 'TEAM_SYNC_READ_ONLY');
  await deny(call('/v1/trash/purge', purge, {user: 'member'}), 403, 'TEAM_POLICY_DENIED');
  await ok(call('/v1/trash/purge', purge));
  const purgedCurrent = await ok(call(current('p')));
  assert.ok(Number.isSafeInteger(purgedCurrent.event.server_purged_at) && purgedCurrent.event.server_purged_at > 0);
  assert.deepEqual(purgedCurrent.event, {...removal.mutation, revision: deletion.revision, attachments: [], server_purged_at: purgedCurrent.event.server_purged_at});
  mySeatAssigned = undefined;
  await deny(call(read(namespace(catalog))), 503, 'TEAM_SEAT_UNCONFIRMED');
  mySeatAssigned = false;
  await deny(call(read(namespace(catalog))), 403, 'TEAM_SEAT_REVOKED');
  await deny(call(current('p')), 403, 'TEAM_SEAT_REVOKED');
  await deny(call(check, removal), 403, 'TEAM_SEAT_REVOKED');
  const before = billingReads;
  member = false;
  await deny(call(read(namespace(catalog))), 403, 'TEAM_MEMBERSHIP_REVOKED');
  assert.equal(billingReads, before);
  assert.ok(membershipReads > 10, 'cached membership is revalidated for each request');
});
