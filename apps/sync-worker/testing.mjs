import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {personalStorageSpace} from '@molis-ai/molis-work-storage';

const MIGRATIONS_DIR=new URL('../../server/migrations/',import.meta.url);

/** Run one sync migration file as separate statements, in file order (D1's local binding takes one statement per prepare). */
export async function applySql(db,file){
  const sql=readFileSync(new URL('../../server/migrations/'+file,import.meta.url),'utf8');
  for(const [statement] of sql.matchAll(/CREATE TRIGGER[\s\S]*?\nEND;|CREATE (?:TABLE|VIEW|INDEX|UNIQUE INDEX)[\s\S]*?;|ALTER TABLE \w+\s+ADD COLUMN [\s\S]*?;|DROP TRIGGER \w+;|INSERT (?:OR IGNORE )?INTO (?:sync_schema|ai_pricing_versions)[\s\S]*?;/g))await db.prepare(statement).run();
}

/** Run every server D1 migration in filename order (`0001_sync.sql`, `0002_...`, ...). */
export async function applyMigrations(db){
  for(const file of readdirSync(MIGRATIONS_DIR).filter(name=>name.endsWith('.sql')).sort()){
    await applySql(db,file);
  }
}

/** Synthetic upstream + ephemeral D1 only. No Cloudflare credentials or live Auth. */
export async function cloudFixture(t,{authOrigin='https://auth.example.test',mode='cloud',schema=true,rateLimit=600,imAuth,signedAuth,permanentCleanup=true,quota='100000000',selection={plugin_uuid:'58428a6b-851a-40e2-93d3-8aae2772b3fd',collection_id:'records'},billing,teamAuth,managedAI}={}) {
  const {Miniflare,Response,convertV4MiniflareOptions}=await import(process.env.MOLIS_SYNC_MINIFLARE_MODULE||'miniflare');
  const requests=[], billingRequests=[];
  const billingRead=async request=>{
    const url=new URL(request.url);
    if(teamAuth&&url.searchParams.get('ownerKind')==='TENANT')return teamAuth.billing(request,Response);
    assert.equal(url.origin,'https://billing.example.test');
    assert.equal(url.pathname,'/api/v1/entitlements/check');
    assert.equal(request.method,'POST');
    assert.equal(url.searchParams.get('product'),'WORK');
    assert.equal(url.searchParams.get('ownerKind'),'USER');
    billingRequests.push(url.searchParams.get('ownerId'));
    if(billing)return billing(request,Response);
    return Response.json({data:{active:true,seatAssigned:true,entitlements:{syncEnabled:true,historyRetentionDays:'30',storageLimitBytes:quota}}});
  };
  const options={modulesRoot:fileURLToPath(new URL('./dist/',import.meta.url)),modules:[{type:'ESModule',path:fileURLToPath(new URL('./dist/rust-worker.js',import.meta.url))},{type:'CompiledWasm',path:fileURLToPath(new URL('./dist/index_bg.wasm',import.meta.url))}],compatibilityDate:'2026-09-19',d1Persist:false,r2Persist:false,ratelimits:{SYNC_RATE_LIMIT:{namespace_id:'471982705',simple:{limit:rateLimit,period:60}}},r2Buckets:{FILES:"isolated-blobs"},d1Databases:{DB:'cloud-quota-test'},bindings:{DEPLOYMENT_MODE:mode,AUTH_ORIGIN:authOrigin,BILLING_ORIGIN:'https://billing.example.test',APPLICATION_ID:'work'},outboundService:async request=>{
    if(new URL(request.url).origin==='https://billing.example.test')return billingRead(request);
    requests.push(request.url);assert.equal(new URL(request.url).origin,new URL(authOrigin).origin);
    const path=new URL(request.url).pathname;
    if(teamAuth&&(path==='/api/v1/tenants'||path.startsWith('/api/v1/tenants/')))return teamAuth.member(request,Response);
    if(imAuth && new URL(request.url).pathname.startsWith('/api/v1/'))return imAuth(request,Response);
    if(signedAuth&&new URL(request.url).pathname!=='/api/v1/users/me')return signedAuth(request,Response);
    const user=request.headers.get('Authorization')?.replace('Bearer ','');
    if(user==='redirect')return new Response(null,{status:302,headers:{Location:'https://other.example.test/token-leak'}});
    if(user==='auth-503')return Response.json({error:'upstream'},{status:503});
    if(user==='auth-429')return Response.json({error:'rate_limit'},{status:429});
    if(!(teamAuth && user==='owner') && !['alice','bob','wrong-app'].includes(user))return Response.json({error:'invalid'},{status:401});
    // Auth v1 identity shape: the Worker reads data.user.{userId,issuer} and data.session.applicationId.
    return Response.json({data:{user:{issuer:new URL(authOrigin).origin,userId:user,displayName:user,email:null},session:{applicationId:user==='wrong-app'?'other':'work'}}});
  }};
  if(teamAuth){
    options.modulesRoot=fileURLToPath(new URL('../../',import.meta.url));
    options.modules.unshift(...[
      './dist/index.js','./src/realtime-worker.mjs','../../server/src/team-content.mjs','../../server/src/realtime/operations.mjs','../../server/src/realtime/protocol.mjs','../../server/src/realtime/room.mjs',
      '../../server/src/team-ai/results.mjs','../../server/src/team-ai/gateway.mjs','../../server/src/team-ai/bindings.mjs','../../server/src/team-ai/invocation.mjs',
      '../../server/src/ai-gateway/router.mjs','../../server/src/ai-gateway/errors.mjs','../../server/src/ai-gateway/pricing.mjs',
      '../../server/src/ai-gateway/amounts.mjs','../../server/src/ai-gateway/metering.mjs',
      '../../server/src/ai-gateway/tokenizer.mjs','../../server/src/ai-gateway/deepseek-v4-data.mjs',
      '../../server/src/ai-gateway/budget.mjs','../../server/src/ai-gateway/task-context.mjs','../../server/src/ai-gateway/identity.mjs','../../server/src/ai-gateway/renewal.mjs',
      '../../server/src/ai-gateway/settlement.mjs','../../server/src/ai-gateway/recovery.mjs',
      '../../server/src/ai-gateway/admission.mjs','../../server/src/ai-gateway/auth-client.mjs','../../server/src/ai-gateway/billing-client.mjs','../../server/src/ai-gateway/deepseek.mjs',
      '../../server/src/ai-gateway/ledger.mjs','../../server/src/ai-gateway/receipts.mjs','../../server/src/ai-gateway/guard-do.mjs','../../server/src/ai-gateway/reconciliation.mjs',
      '../../server/src/ai-gateway/task-context.mjs',
    ].map(path=>({type:'ESModule',path:fileURLToPath(new URL(path,import.meta.url))})));
    options.durableObjects={REALTIME_ROOMS:{className:'RealtimeRoom',useSQLite:true},TEAM_AI_INVOCATIONS:{className:'TeamAIInvocation',useSQLite:true},AI_BILLING_GUARDS:{className:'AIBillingGuard',useSQLite:true}};
    options.bindings.AUTH_INTERNAL_SECRET='fixture-secret';
    options.bindings.BILLING_INTERNAL_SECRET="fixture-billing-secret";
    options.serviceBindings={
      AuthInternal:request=>teamAuth.policy(request,Response),
      BillingInternal:request=>managedAI&&new URL(request.url).pathname.startsWith('/internal/v1/credits/')
        ? managedAI.billing(request,Response):billingRead(request),
    };
    if(managedAI){
      options.bindings.BILLING_INTERNAL_SECRET='fixture-billing-secret';
      options.serviceBindings.ManagedInference=request=>managedAI.inference(request,Response);
    }
  }
  if(!teamAuth&&mode!=='local')options.serviceBindings={BillingInternal:billingRead};
  if(signedAuth)options.bindings.SYNC_READ_AUTH='signed';
  if(permanentCleanup)options.bindings.SYNC_PERMANENT_CLEANUP='enabled';
  const mf=new Miniflare(convertV4MiniflareOptions(options));
  t.after(()=>mf.dispose());
  let db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('FILES');
  if(schema)await applyMigrations(db);
  const call=(path,user='alice',body,method=body===undefined?'GET':'POST',origin='https://sync.example.test',ip='192.0.2.1')=>mf.dispatchFetch(origin+path,{method,headers:{Authorization:'Bearer '+user,'Content-Type':'application/json','CF-Connecting-IP':ip},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const space=user=>personalStorageSpace(authOrigin,'work',user).spaceId;
  const namespace=JSON.stringify([selection.plugin_uuid,selection.collection_id]);
  const enable=async(user='alice')=>{
    const policy={spaceId:space(user),revision:0,selections:[selection]};const result=await call('/v1/policy',user,policy,'PUT');assert.equal(result.status,200);
    // Tests also seed events with direct SQL, which bypasses the Worker's per-write capacity publication.
    if(quota!==null)await db.prepare('INSERT INTO sync_quota VALUES (?,?) ON CONFLICT(space) DO NOTHING').bind(space(user),Number(quota)).run();
    return result.json();
  };
  const write=(operation,key,value,{user='alice',base=0,policyRevision=1,attachments=[]}={})=>call('/v1/changes',user,{namespace,policyRevision,mutation:{operationId:operation,key,base,value},attachments});
  const transport=(url,options={})=>{const headers=new Headers(options.headers);if(options.body instanceof Uint8Array)headers.set('Content-Length',String(options.body.byteLength));return mf.dispatchFetch(String(url),{...options,headers});};
  const rebind=async bindings=>{Object.assign(options.bindings,bindings);await mf.setOptions(convertV4MiniflareOptions(options));db=await mf.getD1Database('DB');bucket=await mf.getR2Bucket('FILES');};
  const writeMode=value=>rebind({SYNC_WRITE_MODE:value});
  return {get db(){return db;},call,space,namespace,selection,enable,write,requests,billingRequests,transport,writeMode,rebind,get bucket(){return bucket;},scheduled:async()=>{const worker=await mf.getWorker();return worker.scheduled({cron:'17 * * * *',scheduledTime:Date.now()});}};
}
