import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {teamAuthDocument} from '../src/sync/team-auth.js';

const schema=JSON.parse(readFileSync(new URL('../../horizontal/account/src/upstream/schemas.json',import.meta.url)));
const axes=schema.$defs.InternalRolePolicy.oneOf.find(node=>node.properties.scopeId.const==='molis-work').properties.grants.required;
const origin='https://auth.example.test';
const roleRow={OWNER:'ALL',ADMIN:'NONE',MEMBER:'SELF',SELF:'NONE'};
const grants=Object.fromEntries(axes.map(cap=>[cap,{...roleRow}]));
const data={scopeId:'molis-work',policyVersion:1,grants};
const policy=async env=>JSON.parse(await teamAuthDocument(env,origin,'app','','unused','hash'));

test('T2 policy validates each Auth grant and role, isolates concurrent I/O, and revalidates policy versions',async t=>{
  let calls=0,now=1000,payload=data,refresh=false;
  t.mock.method(Date,'now',()=>now);
  const env={AUTH_INTERNAL_SECRET:'mocked',AuthInternal:{async fetch(req){
    calls++;
    assert.equal(req.headers.get('Authorization'),null);
    assert.equal(req.headers.get('X-Molis-Internal-Secret'),'mocked');
    assert.equal(req.redirect,'manual');
    if(refresh)assert.equal(req.headers.get('If-None-Match'),'"1"');
    return Response.json({data:payload},{headers:{etag:'"'+payload.policyVersion+'"'}});
  }}};
  const [a,b]=await Promise.all([policy(env),policy(env)]);
  assert.equal(calls,2);assert.deepEqual(a,b);
  for(const axis of axes)assert.deepEqual(a.data.grants[axis],roleRow);
  now+=29_000;await policy({...env});assert.equal(calls,2);
  now+=2_000;payload={...data,policyVersion:2};refresh=true;assert.equal((await policy(env)).data.policyVersion,2);
  refresh=false;
  for(const axis of axes){
    for(const role of ['OWNER','ADMIN','MEMBER']){
      payload={...data,grants:{...grants,[axis]:{...roleRow,[role]:'invalid'}}};
      now+=31_000;await assert.rejects(policy({...env}),/Invalid Auth role policy/);
    }
  }
});

test('T2 each member admission revalidates a live grant; revocation and transport failures discard it',async t=>{
  const env={};let removed=false,calls=0,unavailable=false;
  const view={tenantId:'t',myRole:'MEMBER',status:'ACTIVE',version:2,membershipVersion:1,membershipId:'member'};
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    calls++;
    if(String(url).startsWith(origin+'/api/v1/tenants?'))return Response.json({data:{items:[],nextCursor:null}});
    assert.equal(url,origin+'/api/v1/tenants/t');assert.equal(options.headers.Authorization,'Bearer mock');
    if(unavailable)throw new Error('synthetic outage');
    if(removed)return Response.json({error:{code:'FORBIDDEN'}},{status:403});
    if(options.headers['If-None-Match'])return new Response(null,{status:304});
    return Response.json({data:view},{headers:{etag:'"member-1"'}});
  });
  const get=async()=>JSON.parse(await teamAuthDocument(env,origin,'app','t','Bearer mock','digest'));
  await Promise.all([get(),get()]);assert.equal(calls,2);
  assert.deepEqual((await get()).data,view);assert.equal(calls,3);
  removed=true;assert.equal((await get()).code,'TEAM_MEMBERSHIP_REVOKED');
  removed=false;unavailable=true;await assert.rejects(get(),/synthetic outage/);
  unavailable=false;assert.deepEqual((await get()).data,view);
});

test('concurrent policy reads keep their own request I/O and reuse only decoded results',async()=>{
  const gate=Promise.withResolvers();
  let requests=0;
  const env={AUTH_INTERNAL_SECRET:'fixture',AuthInternal:{async fetch(){
    requests++;
    await gate.promise;
    return Response.json({data},{headers:{ETag:'"batch-1"'}});
  }}};
  const read=()=>teamAuthDocument({...env},origin,'concurrent-app','','unused','digest').then(JSON.parse);
  const batch=Array.from({length:64},read);
  assert.equal(requests,64);
  gate.resolve();
  for(const result of await Promise.all(batch)) assert.deepEqual(result.data,data);
  assert.deepEqual((await read()).data,data);
  assert.equal(requests,64);
});
