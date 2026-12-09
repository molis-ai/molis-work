import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const schema=JSON.parse(readFileSync(new URL('../../../horizontal/account/src/upstream/schemas.json',import.meta.url)));
const axes=schema.$defs.InternalRolePolicy.oneOf.find(p=>p.properties.scopeId.const==='molis-work').properties.grants.required;
export function discussionAuthority({storageLimitBytes = 100000} = {}) {
  const state={disabled:false,seat:true,active:true,roles:new Map([['alice','OWNER'],['bob','MEMBER']]),
    grants:Object.fromEntries(axes.map(axis=>[axis,{OWNER:'ALL',ADMIN:'ALL',MEMBER:'ALL',SELF:'NONE'}]))};
  state.grants['work.im.share.manage'].MEMBER='NONE';
  return {state, teamAuth:{
    member(req,Response){
      const user=req.headers.get('Authorization')?.slice(7), path=new URL(req.url).pathname;
      const team={tenantId:'team1',myRole:state.roles.get(user),status:'ACTIVE',version:1,membershipVersion:1,membershipId:'m-'+user};
      if(path==='/api/v1/tenants')return Response.json({data:{items:state.roles.has(user)?[team]:[],nextCursor:null}});
      if(path!=='/api/v1/tenants/team1'||!state.roles.has(user))return Response.json({error:{code:'FORBIDDEN'}},{status:403});
      return state.disabled?Response.json({error:{code:'TENANT_DISABLED'}},{status:403}):Response.json({data:team});
    },
    policy(req,Response){return Response.json({data:{scopeId:'molis-work',policyVersion:1,grants:state.grants}});},
    billing(req,Response){
      const url=new URL(req.url);
      assert.equal(url.pathname,'/api/v1/entitlements/check');
      assert.deepEqual(Object.fromEntries(url.searchParams),{product:'WORK',ownerKind:'TENANT',ownerId:'team1'});
      assert.equal(req.method,'POST');
      return Response.json({data:{active:state.active,seatAssigned:state.active&&state.seat,mySeatAssigned:state.seat,
        entitlements:state.active&&state.seat?{syncEnabled:true,storageLimitBytes}:null}});
    }
  }};
}
