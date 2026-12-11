import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const origin='https://auth.example.test';
const selection={plugin_id:'io.molis.work.module.projects.v1',publisher_id:'molis',publisher_signature:'official-project-catalog-binding',collection_id:'projects',schema_version:1};
const namespace=JSON.stringify(Object.values(selection));
const schema=JSON.parse(readFileSync(new URL('../../horizontal/account/src/upstream/schemas.json',import.meta.url)));
const axes=schema.$defs.InternalRolePolicy.oneOf.find(branch=>branch.properties.scopeId.const==='molis-work').properties.grants.required;
const roles={OWNER:'ALL',ADMIN:'ALL',MEMBER:'ALL',SELF:'NONE'};
const space=id=>'space_'+createHash('sha256').update(JSON.stringify([origin,'work','TENANT',id])).digest('hex');

export async function teamSyncContract(t, cloudFixture) {
  let member=true, seat=true, active=true, syncEnabled=true, role='MEMBER', balanceMode='available';
  let mySeatAssigned; // Older Billing responses omit the independent seat proof.
  let privateReads=0, entitlementReads=0, balanceReads=0;
  const teamAuth={
    member(req,Response){
      if(new URL(req.url).pathname==='/api/v1/tenants')return Response.json({data:{items:member?[{tenantId:'t'}]:[],nextCursor:null}});
      const tenantId=new URL(req.url).pathname.split('/').at(-1);
      assert.ok(req.headers.get('Authorization'));
      return member ? Response.json({data:{tenantId,status:'ACTIVE',name:'Team',membershipVersion:1,version:1,membershipId:'mid',myRole:role}})
        : Response.json({error:{code:'FORBIDDEN'}},{status:403});
    },
    policy(req,Response){
      assert.equal(new URL(req.url).pathname,'/internal/v1/role-policies/molis-work');
      assert.equal(req.headers.get('X-Molis-Internal-Secret'),'fixture-secret');
      assert.equal(req.headers.get('Authorization'),null);
      const grants=Object.fromEntries(axes.map(cap=>[cap,{...roles}]));
      grants['work.project.delete'].MEMBER='SELF';grants['work.plugin.manage'].MEMBER='NONE';
      grants['work.sync.restore'].MEMBER='NONE';
      grants['work.plugin.manage'].ADMIN='NONE';
      return Response.json({data:{scopeId:'molis-work',policyVersion:1,grants}});
    },
    billing(req,Response){
      const query=new URL(req.url).searchParams;
      assert.equal(query.get('product'),'WORK');
      assert.equal(query.get('ownerKind'),'TENANT');
      assert.ok(['t','second'].includes(query.get('ownerId')));
      const owner={product:'WORK',ownerKind:'TENANT',ownerId:query.get('ownerId')};
      const path=new URL(req.url).pathname;
      assert.match(req.headers.get('Authorization'),/^Bearer (alice|bob)$/);
      if(path==='/api/v1/credits/balance'){
        assert.equal(req.method,'GET');balanceReads++;
        if(balanceMode==='denied')return Response.json({},{status:403});
        const amounts={available:74,granted:100,reserved:6,consumed:20};
        return Response.json({data:balanceMode==='wrong-owner'?{...amounts,ownerId:'other'}:amounts});
      }
      if (path!=='/api/v1/entitlements/check') {
        privateReads++; return Response.json({},{status:403});
      }
      assert.equal(req.method,'POST');entitlementReads++;
      return Response.json({data:{...owner,active,seatAssigned:active && seat,mySeatAssigned,planId:'work-team',
        entitlements:active && seat ? {syncEnabled,storageLimitBytes:100000} : null}});
    },
  };
  const cloud=await cloudFixture(t,{teamAuth});
  const call=(path,body,method=body===undefined?'GET':'POST',tenant='t',user='alice')=>cloud.transport('https://sync.example.test'+path,{
    method,headers:{Authorization:'Bearer '+user,'Content-Type':'application/json',...(tenant && {'X-Molis-Team-Id':tenant})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  async function ok(request){const res=await request;const data=await res.json();assert.equal(res.status,200,JSON.stringify(data));return data;}
  async function error(request,status,code){const res=await request;assert.equal(res.status,status);assert.deepEqual(await res.json(),{error:code});}
  const policy={spaceId:space('t'),revision:0,selections:[selection]};
  await error(call('/v1/policy',policy,'PUT'),403,'TEAM_POLICY_DENIED');
  role='ADMIN';
  await error(call('/v1/policy',{...policy,selections:[{...selection,collection_id:'appearance'}]},'PUT'),403,'TEAM_PERSONAL_ASSET');
  await ok(call('/v1/policy',policy,'PUT'));
  const value={format:1,spaceId:space('t'),project:{id:'p',title:'P',created_at:new Date(0).toISOString(),updated_at:new Date(0).toISOString()},plugins:[]};
  const write={namespace,policyRevision:1,mutation:{key:'p',base:0,value,operationId:'create'},attachments:[]};
  await error(call('/v1/changes',{changes:[write,{...write,namespace:'system.shelf'}]}),403,'TEAM_PERSONAL_ASSET');
  await t.test('TEAM-COPY-02 the retired team copy endpoint and collections are refused', async () => {
    await error(call('/v1/team/copy-access',{bytes:0,plugins:false}),404,'NOT_FOUND');
    for (const collection_id of ['team_copy','team_copy_parts']) {
      const copySelection = {plugin_id:'system.team-project-copy', publisher_id:'molis',
        publisher_signature:'official-team-project-copy-binding', collection_id, schema_version:1};
      const retired = JSON.stringify(Object.values(copySelection));
      await error(call('/v1/policy',{...policy,revision:1,selections:[selection,copySelection]},'PUT'),403,'TEAM_PERSONAL_ASSET');
      await error(call('/v1/changes',{...write,namespace:retired}),403,'TEAM_PERSONAL_ASSET');
      await error(call('/v1/changes',{changes:[write,{...write,namespace:retired}]}),403,'TEAM_PERSONAL_ASSET');
      await error(call('/v1/changes?'+new URLSearchParams({namespace:retired,after:'0'})),403,'TEAM_PERSONAL_ASSET');
    }
  });
  assert.equal((await ok(call('/v1/quota'))).usedBytes,0);
  await error(call('/v1/blobs/reserve',{namespace}),403,'TEAM_PERSONAL_ASSET');
  role='MEMBER';
  const {revision}=await ok(call('/v1/changes',write));
  const read='/v1/changes?'+new URLSearchParams({namespace,after:'0'});
  const current=key=>'/v1/changes?'+new URLSearchParams({namespace,key});
  assert.equal((await ok(call(read,undefined,'GET','t','bob'))).events[0].key,'p');
  assert.deepEqual(await ok(call(current('p'),undefined,'GET','t','bob')),{spaceId:space('t'),namespace,key:'p',event:{...write.mutation,revision,attachments:[]}});
  assert.deepEqual(await ok(call(current('missing'))),{spaceId:space('t'),namespace,key:'missing',event:null});
  await error(call(current('p'),undefined,'GET','second'),403,'COLLECTION_DISABLED');
  assert.equal((await ok(call('/v1/quota',undefined,'GET','second'))).usedBytes,0);
  assert.equal((await ok(call('/v1/quota',undefined,'GET',''))).usedBytes,0);
  await error(call('/v1/changes',{...write,mutation:{...write.mutation,base:revision,operationId:'plugins',value:{...value,plugins:['editor']}}}),403,'TEAM_POLICY_DENIED');
  const remove={...write,mutation:{...write.mutation,base:revision,operationId:'delete',value:null}};
  await error(call('/v1/changes',remove),403,'TEAM_POLICY_DENIED');
  const check='/v1/changes/check';
  await error(call(check,remove),403,'TEAM_POLICY_DENIED');
  await error(call(check,remove,'POST',''),400,'TEAM_ID_REQUIRED');
  role='OWNER';
  await error(call(check,{...remove,policyRevision:0}),409,'SYNC_POLICY_CONFLICT');
  assert.deepEqual(await ok(call(check,remove)),{allowed:true});
  assert.equal((await ok(call(current('p')))).event.revision,revision,'policy check neither writes nor acknowledges a mutation');
  const deleted=await ok(call('/v1/changes',remove));
  const secondProject={...value,project:{...value.project,id:'q'}};
  const added=await ok(call('/v1/changes',{...write,mutation:{key:'q',base:0,value:secondProject,operationId:'create-q'}}));
  const deletedQ=await ok(call('/v1/changes',{...write,mutation:{key:'q',base:added.revision,value:null,operationId:'delete-q'}}));
  assert.equal(balanceReads,0,'regular synchronization must not request balance');
  const purge={namespace,key:'p',revision:deleted.revision,confirm:true};
  mySeatAssigned=true;
  const paid=await ok(call('/v1/team/status'));
  assert.equal(paid.readOnly,false);assert.equal(paid.planCode,'work-team');assert.equal(paid.creditBalance,74);
  assert.deepEqual(paid.abilities, {deleteProject:true,restoreProject:true,purgeProject:true,manageProjectPlugins:true});
  role='ADMIN';
  assert.deepEqual((await ok(call('/v1/team/status'))).abilities,
    {deleteProject:true,restoreProject:true,purgeProject:true,manageProjectPlugins:false});
  role='MEMBER';
  assert.deepEqual((await ok(call('/v1/team/status'))).abilities,
    {deleteProject:false,restoreProject:false,purgeProject:false,manageProjectPlugins:false});
  role='OWNER';
  for (const contradictory of [false, 'true']) {
    mySeatAssigned=contradictory;
    await error(call(read),503,'SYNC_BILLING_UNAVAILABLE');
  }
  seat=false;mySeatAssigned=true;
  await error(call(read),503,'SYNC_BILLING_UNAVAILABLE');
  seat=true;mySeatAssigned=true;
  syncEnabled=false;
  const status=await ok(call('/v1/team/status'));
  assert.equal(status.readOnly,true);assert.equal(status.creditBalance,74);
  assert.equal(status.seatAssigned,true);assert.equal(status.authConsoleUrl,origin+'/console');
  assert.equal((await ok(call('/v1/round'))).readOnly,true);
  assert.ok((await ok(call(read))).events.length);
  await error(call('/v1/changes',write),409,'TEAM_SYNC_READ_ONLY');
  await error(call('/v1/policy',policy,'PUT'),409,'TEAM_SYNC_READ_ONLY');
  await ok(call('/v1/trash/purge',{...purge,key:'q',revision:deletedQ.revision}));
  active=false;
  const expired=await ok(call('/v1/team/status'));
  assert.equal(expired.active,false);assert.equal(expired.seatAssigned,true);
  assert.equal(expired.readOnly,true);assert.equal(expired.planCode,'work-team');
  assert.ok((await ok(call(read))).events.length);
  await error(call('/v1/changes',write),409,'TEAM_SYNC_READ_ONLY');
  role='MEMBER';
  await error(call('/v1/trash/purge',purge),403,'TEAM_POLICY_DENIED');
  role='OWNER';
  for (const uncertain of [undefined, null, 'false', 1]) {
    mySeatAssigned=uncertain;
    await error(call(read),503,'TEAM_SEAT_UNCONFIRMED');
    await error(call('/v1/team/status'),503,'TEAM_SEAT_UNCONFIRMED');
    await error(call('/v1/trash/purge',purge),503,'TEAM_SEAT_UNCONFIRMED');
    await error(call('/v1/changes',write),409,'TEAM_SYNC_READ_ONLY');
  }
  mySeatAssigned=true;
  await ok(call('/v1/trash/purge',purge));
  const purged=(await ok(call(current('p')))).event;
  assert.equal(purged.revision,deleted.revision);
  assert.equal(purged.value,null);
  mySeatAssigned=false;
  for(const path of ['/v1/team/status','/v1/round',read,current('p'),'/v1/quota','/v1/history/keys','/v1/blobs/status'])
    await error(call(path),403,'TEAM_SEAT_REVOKED');
  await error(call('/v1/maintenance',{}),403,'TEAM_SEAT_REVOKED');
  await error(call('/v1/changes',write),403,'TEAM_SEAT_REVOKED');
  member=false;
  const before=entitlementReads;
  await error(call(read),403,'TEAM_MEMBERSHIP_REVOKED');
  assert.equal(entitlementReads,before,'absence from Auth cuts access before Billing');
  active=true;seat=true;member=true;mySeatAssigned=true;
  for(const mode of ['denied','wrong-owner']){
    balanceMode=mode;
    assert.equal((await ok(call('/v1/team/status'))).creditBalance,null);
  }
  for(const removed of [false,true]){
    member=!removed;seat=removed;mySeatAssigned=seat;
    const code=removed?'TEAM_MEMBERSHIP_REVOKED':'TEAM_SEAT_REVOKED';
    for(const path of ['/v1/team/status','/v1/quota',read,'/v1/history/keys','/v1/blobs/status'])await error(call(path),403,code);
    await error(call('/v1/maintenance',{}),403,code);
  }
  assert.equal(privateReads,0,'product sessions only request public entitlements and balance');
}
