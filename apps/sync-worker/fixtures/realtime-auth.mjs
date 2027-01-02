import {readFileSync} from 'node:fs';

const schema = JSON.parse(readFileSync(new URL('../../../horizontal/account/src/upstream/schemas.json',import.meta.url)));
const axes = schema.$defs.InternalRolePolicy.oneOf.find(row => row.properties.scopeId.const === 'molis-work').properties.grants.required;

export function realtimeUpstream(roles = {}) {
  const state = {members:new Set(['alice','bob']), seats:new Set(['alice','bob']), active:true, sync:true, allowAI:true};
  const user = req => req.headers.get('Authorization').slice(7);
  const teamAuth = {
    member(req, Response) {
      const member = state.members.has(user(req)) || user(req)==='owner';
      if (new URL(req.url).pathname === '/api/v1/tenants') {
        return Response.json({data:{items:member ? [{tenantId:'t'}] : [], nextCursor:null}});
      }
      if (new URL(req.url).pathname === '/api/v1/tenants/t/members') {
        return Response.json({data:{items:[...state.members,'owner'].map(userId=>({
          tenantId:'t',userId,membershipId:'member-'+userId,version:1,status:'ACTIVE',
          role:userId==='owner'?'OWNER':roles[userId]??'MEMBER',
        })),nextCursor:null}});
      }
      if (!member) return Response.json({error:{code:'FORBIDDEN'}}, {status:403});
      return Response.json({data:{tenantId:'t',status:'ACTIVE',myRole:user(req)==='owner'?'OWNER':roles[user(req)] ?? 'MEMBER',membershipVersion:1,version:1,membershipId:'member-' + user(req)}});
    },
    policy(_req, Response) {
      const grants = Object.fromEntries(axes.map(cap => [cap,{OWNER:'ALL',ADMIN:'ALL',MEMBER:'ALL',SELF:'NONE'}]));
      if (!state.sync) grants['work.sync.use'].MEMBER = 'NONE';
      if (!state.allowAI) grants['work.ai.invoke'].MEMBER = 'NONE';
      return Response.json({data:{scopeId:'molis-work',policyVersion:1,grants}});
    },
    billing(req, Response) {
      const assigned = state.seats.has(user(req)) || user(req)==='owner';
      if (new URL(req.url).pathname === '/internal/v1/work/seat') {
        const userId=req.headers.get('X-Molis-Seat-Subject');
        return Response.json({data:{ownerKind:'TENANT',ownerId:'t',product:'WORK',userId,
          seatId:state.seats.has(userId)||userId==='owner'?'seat-'+userId:null}});
      }
      const seatAssigned = state.active && assigned;
      return Response.json({data:{ownerKind:'TENANT',ownerId:'t',product:'WORK',active:state.active,
        mySeatAssigned:assigned, seatAssigned, entitlements:seatAssigned ? {syncEnabled:true,historyRetentionDays:'180',storageLimitBytes:'1000000'} : null}});
    },
  };
  return {state,teamAuth};
}
