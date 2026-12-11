import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {personalStorageSpace} from '@molis-ai/molis-work-storage';

const MIGRATIONS_DIR=new URL('../../server/migrations/',import.meta.url);

/** Run one sync migration file as separate statements, in file order (D1's local binding takes one statement per prepare). */
export async function applySql(db,file){
  const sql=readFileSync(new URL('../../server/migrations/'+file,import.meta.url),'utf8');
  for(const [statement] of sql.matchAll(/CREATE TRIGGER[\s\S]*?\nEND;|CREATE (?:TABLE|(?:UNIQUE )?INDEX)[\s\S]*?;|DROP (?:TRIGGER|INDEX) \w+;|INSERT INTO sync_schema[\s\S]*?;/g))await db.prepare(statement).run();
}

/** Run every server D1 migration in filename order (`0001_sync.sql`, `0002_...`, ...). */
export async function applyMigrations(db){
  for(const file of readdirSync(MIGRATIONS_DIR).filter(name=>name.endsWith('.sql')).sort()){
    await applySql(db,file);
  }
}

/** Synthetic upstream + ephemeral D1 only. No Cloudflare credentials or live Auth. */
export async function cloudFixture(t,{authOrigin='https://auth.example.test',mode='cloud',schema=true,rateLimit=600,imAuth,drainUpload=false,signedAuth,billing,teamAuth,permanentCleanup=true,managedAI}={}) {
  const {Miniflare,Response,convertV4MiniflareOptions}=await import(process.env.MOLIS_SYNC_MINIFLARE_MODULE||'miniflare');
  const requests=[];
  const billingRead = async request => {
    const url = new URL(request.url);
    assert.equal(url.origin,'https://billing.example.test');
    assert.equal(request.headers.get('X-Molis-Internal-Secret'),null);
      if(teamAuth && url.searchParams.get('ownerKind')==='TENANT')return teamAuth.billing(request,Response);
      assert.equal(url.pathname,'/api/v1/entitlements/check');
      assert.equal(request.method,'POST');
      assert.equal(url.searchParams.get('product'),'WORK');
      assert.equal(url.searchParams.get('ownerKind'),'USER');
      assert.equal(url.searchParams.get('ownerId'),request.headers.get('authorization')?.slice(7));
      if(billing)return billing(request,Response);
      return Response.json({data:{active:true,seatAssigned:true,entitlements:{syncEnabled:true,storageLimitBytes:100000000}}});
  };
  const options={modulesRoot:fileURLToPath(new URL('./dist/',import.meta.url)),modules:[{type:'ESModule',path:fileURLToPath(new URL('./dist/index.js',import.meta.url))},{type:'CompiledWasm',path:fileURLToPath(new URL('./dist/index_bg.wasm',import.meta.url))}],compatibilityDate:'2026-09-19',d1Persist:false,r2Persist:false,ratelimits:{SYNC_RATE_LIMIT:{namespace_id:'471982705',simple:{limit:rateLimit,period:60}}},r2Buckets:{FILES:"isolated-blobs"},d1Databases:{DB:'cloud-quota-test'},bindings:{DEPLOYMENT_MODE:mode,AUTH_ORIGIN:authOrigin,BILLING_ORIGIN:'https://billing.example.test',APPLICATION_ID:'work'},outboundService:async request=>{
    const url=new URL(request.url);
    if(mode==='local' && url.origin==='https://billing.example.test') return billingRead(request);
    requests.push(request.url);assert.equal(new URL(request.url).origin,new URL(authOrigin).origin);
    if(teamAuth && (url.pathname==='/api/v1/tenants'||url.pathname.startsWith('/api/v1/tenants/')))return teamAuth.member(request,Response);
    if(imAuth && new URL(request.url).pathname.startsWith('/api/v1/'))return imAuth(request,Response);
    if(signedAuth&&new URL(request.url).pathname!=='/api/v1/users/me')return signedAuth(request,Response);
    const user=request.headers.get('Authorization')?.replace('Bearer ','');
    if(user==='redirect')return new Response(null,{status:302,headers:{Location:'https://other.example.test/token-leak'}});
    if(user==='auth-503')return Response.json({error:'upstream'},{status:503});
    if(user==='auth-429')return Response.json({error:'rate_limit'},{status:429});
    if(!['alice','bob','wrong-app'].includes(user))return Response.json({error:'invalid'},{status:401});
    // Auth v1 identity shape: the Worker reads data.user.{userId,issuer} and data.session.applicationId.
    return Response.json({data:{user:{issuer:new URL(authOrigin).origin,userId:user,displayName:user,email:null},session:{applicationId:user==='wrong-app'?'other':'work'}}});
  }};
  options.modulesRoot = fileURLToPath(new URL('../../', import.meta.url));
  options.modules.unshift(...['./src/realtime-worker.mjs','../../server/src/realtime/room.mjs','../../server/src/realtime/protocol.mjs','../../server/src/team-ai/gateway.mjs','../../server/src/team-ai/bindings.mjs','../../server/src/team-ai/invocation.mjs'].map(path => ({
    type:'ESModule', path:fileURLToPath(new URL(path, import.meta.url)),
  })));
  options.durableObjects = {REALTIME_ROOMS:{className:'RealtimeRoom', useSQLite:true}, TEAM_AI_INVOCATIONS:{className:'TeamAIInvocation', useSQLite:true}};
  options.compatibilityFlags = ['enable_ctx_exports'];
  // When a Worker rejects Content-Length before reading a large upload,
  // workerd can close the local HTTP/1 socket while undici is still writing.
  // Drain a separate branch in the test harness. The actual handler still sees
  // the original headers and stream, and must return its real status and body.
  if (drainUpload) options.modules.unshift({
    type:'ESModule', path:fileURLToPath(new URL('./dist/test-upload.js',import.meta.url)),
    contents:`import Worker from '../src/realtime-worker.mjs';
      export {RealtimeRoom, RealtimeAuthority, TeamAIInvocation} from '../src/realtime-worker.mjs';
      export default class extends Worker {async fetch(request) {
        const copy = request.clone();
        const [response] = await Promise.all([
          super.fetch(request),
          copy.body?.pipeTo(new WritableStream({write() {}})),
        ]);
        return response;
      }};`,
  });
  if(mode!=='local')options.serviceBindings={BillingInternal:billingRead};
  if(teamAuth){
    options.bindings.AUTH_INTERNAL_SECRET='fixture-secret';
    options.serviceBindings={...options.serviceBindings,AuthInternal: request=>teamAuth.policy(request,Response)};
  }
  if (managedAI) {
    options.bindings.BILLING_INTERNAL_SECRET = "fixture-billing-secret";
    options.serviceBindings = {...options.serviceBindings,
      BillingInternal:req => new URL(req.url).pathname.startsWith('/internal/') ? managedAI.billing(req,Response) : billingRead(req), ManagedInference:req => managedAI.inference(req,Response)};
  }
  if(signedAuth)options.bindings.SYNC_READ_AUTH='signed';
  if(permanentCleanup)options.bindings.SYNC_PERMANENT_CLEANUP='enabled';
  const mf=new Miniflare(convertV4MiniflareOptions(options));
  t.after(()=>mf.dispose());
  let db=await mf.getD1Database('DB'),bucket=await mf.getR2Bucket('FILES');
  if(schema)await applyMigrations(db);
  const call=(path,user='alice',body,method=body===undefined?'GET':'POST',origin='https://sync.example.test',ip='192.0.2.1')=>mf.dispatchFetch(origin+path,{method,headers:{Authorization:'Bearer '+user,'Content-Type':'application/json','CF-Connecting-IP':ip},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const space=user=>personalStorageSpace(authOrigin,'work',user).spaceId;
  const selection={plugin_id:'58428a6b-851a-40e2-93d3-8aae2772b3fd',publisher_id:'example',publisher_signature:'synthetic-only',collection_id:'records',schema_version:1};
  const namespace=JSON.stringify([selection.plugin_id,selection.publisher_id,selection.publisher_signature,selection.collection_id,selection.schema_version]);
  const enable=async(user='alice')=>{
    const policy={spaceId:space(user),revision:0,selections:[selection]};const result=await call('/v1/policy',user,policy,'PUT');assert.equal(result.status,200);return result.json();
  };
  const write=(operation,key,value,{user='alice',base=0,policyRevision=1,attachments=[]}={})=>call('/v1/changes',user,{namespace,policyRevision,mutation:{operationId:operation,key,base,value},attachments});
  const transport=(url,options={})=>{const headers=new Headers(options.headers);if(options.body instanceof Uint8Array)headers.set('Content-Length',String(options.body.byteLength));return mf.dispatchFetch(String(url),{...options,headers});};
  const writeMode=async value=>{options.bindings.SYNC_WRITE_MODE=value;await mf.setOptions(convertV4MiniflareOptions(options));db=await mf.getD1Database('DB');bucket=await mf.getR2Bucket('FILES');};
  return {get db(){return db;},call,space,namespace,selection,enable,write,requests,transport,writeMode,get bucket(){return bucket;},scheduled:async()=>{const worker=await mf.getWorker();return worker.scheduled({cron:'17 * * * *',scheduledTime:Date.now()});}};
}
