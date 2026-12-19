import assert from 'node:assert/strict';
import test from 'node:test';
import { writeHostEndpoint } from '@molis-ai/molis-work-app-local-host';
import { openTestHome } from './fixtures/test-home.js';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { PAGES_SUBJECT_KIND, pagesManifest } from '@molis-ai/molis-work-plugin-pages';
import { PAGES_ARTIFACT_TYPE_ID } from '@molis-ai/molis-work-plugin-pages/contract';
import { openServerDatabase, Identity, ServerEvents, ContinuityService, memberClientId } from '@molis-ai/molis-work-module-local-collab';
import { artifactContentDigest, canonicalArtifactJson, libraryBodyUuid } from '@molis-ai/molis-work-module-artifacts';

const launcher=new URL('../dist/cli/main.js',import.meta.url).pathname;
function launch(args:string[],entry=launcher,nodeArgs:string[]=[]){
  const child=spawn(process.execPath,[...nodeArgs,entry,...(entry===launcher?["server"]:[]),...args],{stdio:['ignore','pipe','pipe'],env:{...process.env,MOLIS_WORK_DEBUG:''}});
  let output='',errors='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>errors+=chunk);
  const exited=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code));});
  return {child,exited,output:()=>output,errors:()=>errors};
}
async function command(args:string[]){
  const run=launch(args),timer=setTimeout(()=>run.child.kill('SIGKILL'),45000);
  try {assert.equal(await run.exited,0,run.errors());return JSON.parse(run.output());}
  finally {clearTimeout(timer);}
}
async function listening(server:ReturnType<typeof launch>){
  return new Promise<string>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('standalone did not start: '+server.errors())),45000);
    const onOutput=()=>{
      const origin=server.output().match(/Molis Work (?:Server|QA): (http:\/\/127\.0\.0\.1:\d+)\/continuity/)?.[1];
      if(origin){clearTimeout(timer);resolve(origin);}
    };
    server.child.stdout.on('data',onOutput);onOutput();
    server.exited.then(code=>{clearTimeout(timer);reject(Error('standalone exited before listen: '+code+' '+server.errors()));});
  });
}
test('compiled standalone launcher starts headless, restores a real Catalog project and exits with resources closed',{timeout:120000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'continuity-launcher-'));
  let server:ReturnType<typeof launch>|undefined;
  try {
    const host=await openTestHome(t);
    // The single-Home test server omits the resident launcher's presence lifecycle.
    writeHostEndpoint(host.home, Number(new URL(host.origin).port));
    const project=await host.createProject('Shared');
    const config=join(directory,'projects.json'),scope={id:project.project_id,title:'Shared',item_ids:[],artifacts:[]};
    const startArgs=['serve','--state',join(directory,'server'),'--config',config,'--host-home',host.home];
    await writeFile(config,JSON.stringify({port:0,projects:[scope]}));
    server=launch(startArgs);let origin=await listening(server);
    const page = (language: string) => fetch(origin + '/continuity', { headers: { 'accept-language': language } }).then(response => response.text());
    const ja = await page('ja-JP'), en = await page('en');
    assert.match(ja, /<html lang="ja">/u);
    assert.notEqual(ja.match(/<title>(.*?)<\/title>/u)?.[1], en.match(/<title>(.*?)<\/title>/u)?.[1]);
    assert.equal((await (await fetch(origin+'/continuity/api/session')).json()).member,null);
    assert.equal((await fetch(origin+'/im/api/session')).status,200);
    const post=(path:string,body:unknown,cookie='')=>fetch(origin+'/continuity/api'+path,{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body)});
    const bootstrap=JSON.parse(await readFile(join(directory,'server','connect.json'),'utf8'));
    const connected=await post('/connect',{code:bootstrap.code,display_name:'Owner',device_label:'Owner device'});
    assert.equal(connected.status,200);const ownerCookie=connected.headers.get('set-cookie')!.split(';')[0]!;
    const ownerId=(await connected.json()).member.id;
    // The standalone CLI must discover actions on this Home's actual listener.
    await host.grant(memberClientId(ownerId), project.project_id, []);
    const view = await fetch(origin+'/continuity/api/projects/'+scope.id,{headers:{cookie:ownerCookie}});
    const body = await view.json();
    assert.equal(view.status,200,body.code);
    assert.deepEqual(body.artifacts, []);
    const storage=openServerDatabase(join(directory,'server')),identity=new Identity(storage.db);
    let joinCode:string,unusedCode:string;
    try {joinCode=identity.code('invite',ownerId,{projectId:scope.id,role:'editor'}).code;unusedCode=identity.code('invite',ownerId,{projectId:scope.id,role:'editor'}).code;}
    finally {storage.close();}
    const joined=await post('/connect',{code:joinCode,display_name:'Member',device_label:'Member device'});
    assert.equal(joined.status,200);const memberCookie=joined.headers.get('set-cookie')!.split(';')[0]!;
    server.child.kill('SIGTERM');assert.equal(await server.exited,0,server.errors());server=undefined;
    const configuredPort=Number(new URL(origin).port);
    await writeFile(config,JSON.stringify({port:configuredPort,projects:[]}));server=launch(startArgs);origin=await listening(server);
    assert.equal(Number(new URL(origin).port),configuredPort);
    for(const cookie of [ownerCookie,memberCookie]){
      assert.deepEqual((await (await fetch(origin+'/continuity/api/session',{headers:{cookie}})).json()).projects,[]);
      for(const suffix of ['', '/assets','/events'])assert.equal((await fetch(origin+'/continuity/api/projects/'+scope.id+suffix,{headers:{cookie}})).status,403);
      assert.equal((await post('/projects/'+scope.id+'/progress',{command_id:randomUUID(),project_id:scope.id,item_id:'old-goal',cursor:1,summary:'must not write',next_step:'',next_actor:''},cookie)).status,403);
    }
    assert.equal((await post('/connect',{code:unusedCode,display_name:'Old invitation',device_label:'Denied'})).status,401);
    server.child.kill('SIGTERM');assert.equal(await server.exited,0,server.errors());server=undefined;
    await writeFile(config,JSON.stringify({port:0,projects:[scope]}));server=launch(startArgs);origin=await listening(server);
    assert.equal((await (await fetch(origin+'/continuity/api/session',{headers:{cookie:ownerCookie}})).json()).projects.length,1);
    assert.deepEqual((await (await fetch(origin+'/continuity/api/session',{headers:{cookie:memberCookie}})).json()).projects,[]);
    server.child.kill('SIGTERM');assert.equal(await server.exited,0,server.errors());server=undefined;
    const payload={content:'CLI restored body'},canonical=canonicalArtifactJson(payload);
    const bundle={format:'molis-work-assets',version:2,source_project_id:'headless-source',title:'Headless import',sections:[],dependencies:[],artifacts:[{
      version_uuid:randomUUID(),artifact_id:'headless-artifact',version:1,artifact_type_id:'io.test.document',schema_version:1,owner_actor_id:'source-owner',
      producer:{plugin_id:'3fcbfd13-5353-4ea8-8119-111e4bff3529',binding_signature:'original'},content:{kind:'json',payload},content_digest:artifactContentDigest(canonical),size_bytes:Buffer.byteLength(canonical),
      metadata:{title:'CLI artifact'},scope:'team_project',availability:'available',lifecycle_state:'active',
      origin:{kind:'pinned',subject:{kind:'document',id:'headless-artifact'},revision:'1'},title:'CLI artifact',media_type:'application/json',trace:[],supersedes_version:null,
    }]};
    const bundleFile=join(directory,'bundle.json');await writeFile(bundleFile,JSON.stringify(bundle));
    // D0002-05: the compiled CLI must not turn a bundle's team scope into sharing authority either.
    const deniedDestination=join(directory,'refused-team-home');
    const denied=launch(['restore','--bundle',bundleFile,'--destination',deniedDestination]);
    assert.notEqual(await denied.exited,0);assert.match(denied.errors(),/"code":"actions.forbidden"/);
    assert.ok(!(await readdir(directory)).includes('refused-team-home'),'the rejected CLI creates no destination');
    // The caller supplies a separate personal bundle; the restore command itself never changes a scope.
    const personalBundle={...bundle,artifacts:bundle.artifacts.map(asset=>({...asset,scope:'personal'}))};
    await writeFile(bundleFile,JSON.stringify(personalBundle));
    const destination=join(directory,'new-home');
    const restored=await command(['restore','--bundle',bundleFile,'--destination',destination]);assert.equal(restored.restored,1);assert.match(restored.project_id,/^project-onboarding-/);
    // The command line says the warnings in words, the version named by its title; the plugin that is not here is not named.
    assert.ok(restored.warnings.some((warning:string)=>warning.includes('CLI artifact')));
    assert.ok(restored.warnings.every((warning:string)=>!warning.includes('workbench.work-assets')&&!warning.includes('3fcbfd13-5353-4ea8-8119-111e4bff3529')));
    const read=await command(['read-assets','--destination',destination,'--project','headless-source']);
    assert.equal(read.artifacts[0].version_uuid,bundle.artifacts[0]!.version_uuid);assert.equal(read.artifacts[0].project_id,restored.project_id);
    // The body is the 成果库's own in the new project; the listing carries the row, and the Host reads the body.
    assert.deepEqual([read.artifacts[0].content_kind,read.artifacts[0].content_ref,read.artifacts[0].content_digest],['reference',libraryBodyUuid(restored.project_id,bundle.artifacts[0]!.version_uuid),bundle.artifacts[0]!.content_digest]);
    assert.deepEqual(read.warnings,restored.warnings);
  } finally {
    if(server){server.child.kill('SIGKILL');await server.exited;}
    await rm(directory,{recursive:true,force:true});
  }
});

test('W2-18-CONTINUITY-QA-01 BL-1032: the documented QA command starts, restores its owner and serves pinned artifacts across restarts',{timeout:120000},async()=>{
  const directory=await mkdtemp(join(tmpdir(),'continuity-demo-'));
  const entry=new URL('../modules/local-collab/tooling/continuity-demo.mts',import.meta.url).pathname;
  let server:ReturnType<typeof launch>|undefined;
  try {
    server=launch([directory,'--port','0'],entry,['--import','tsx']);
    let origin=await listening(server);
    const code=JSON.parse(await readFile(join(directory,'connect.json'),'utf8')).code;
    const connected=await fetch(origin+'/continuity/api/connect',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({code,display_name:'QA owner',device_label:'isolated fixture'})});
    assert.equal(connected.status,200);
    const cookie=connected.headers.get('set-cookie')!.split(';')[0]!;
    const get=async(suffix="")=>{
      const response=await fetch(origin+'/continuity/api/projects/continuity-qa'+suffix,{headers:{cookie}});
      const result=await response.json();
      assert.equal(response.status,200,JSON.stringify({code:result.code,text_key:result.text_key}));
      return result;
    };
    const before=await get();
    assert.deepEqual(before.items,[]);
    assert.equal(before.artifacts.length,1);assert.equal(before.artifacts[0].version,2);
    assert.match(before.artifacts[0].content,/跨设备接续操作说明/);
    const bundle = await get("/assets");
    assert.equal(bundle.artifacts.length, 1);
    const [document] = bundle.artifacts;
    assert.equal(document.version_uuid,before.artifacts[0].version_uuid);
    const declaration = pagesManifest.artifacts.produces.find(type => type.artifact_type_id === PAGES_ARTIFACT_TYPE_ID);
    assert.ok(declaration);
    assert.equal(document.artifact_type_id, declaration.artifact_type_id);
    assert.equal(document.schema_version, declaration.schema_version);
    assert.deepEqual(document.producer, {
      plugin_id: pagesManifest.plugin_uuid,
      binding_signature: pagesManifest.plugin_uuid,
    });
    assert.equal(document.origin.subject.kind, PAGES_SUBJECT_KIND);
    const invite=await fetch(origin+'/continuity/api/projects/continuity-qa/invite',{
      method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({role:'viewer'}),
    });
    assert.equal(invite.status,200);
    const joined=await fetch(origin+'/continuity/api/connect',{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({code:(await invite.json()).code,display_name:'QA viewer',device_label:'Viewer phone'})});
    assert.equal(joined.status,200);
    const viewer=joined.headers.get('set-cookie')!.split(';')[0]!;
    const view=await fetch(origin+'/continuity/api/projects/continuity-qa',{headers:{cookie:viewer}});
    assert.equal(view.status,403,"pairing does not grant another device the owner's project client permission");
    server.child.kill('SIGTERM');assert.equal(await server.exited,0,server.errors());server=undefined;
    server=launch([directory,'--port','0'],entry,['--import','tsx']);origin=await listening(server);
    const restarted=await get();
    assert.equal(restarted.artifacts.length,1,'QA restart reuses the fixed version');
    assert.match(restarted.artifacts[0].content,/跨设备接续操作说明/);
    server.child.kill('SIGTERM');assert.equal(await server.exited,0,server.errors());server=undefined;
  } finally {
    if(server){server.child.kill('SIGKILL');await server.exited;}
    await rm(directory,{recursive:true,force:true});
  }
});

// The server database is read and written only through the server package's own objects (the host's IM mount and this launcher
// used to run SQL on mw_* themselves; scripts/gates/table-owners.mjs now refuses that).
test('the server package answers owner, role, member and closing questions itself, and the launcher lists members through it',{timeout:120000},async()=>{
  const directory=await mkdtemp(join(tmpdir(),'continuity-owner-api-'));
  const storage=openServerDatabase(join(directory,'server'));
  try {
    const identity=new Identity(storage.db),events=new ServerEvents(storage.db);
    const continuity=new ContinuityService(storage.db,identity,events,()=>{throw new Error('no host actions in this test');});
    const owner=identity.createMember('Owner'),member=identity.createMember('Member'),stranger=identity.createMember('Stranger');
    const scope=(id:string)=>({id,title:'Project '+id,item_ids:[],artifacts:[]});
    assert.equal(continuity.projectOwner('kept'),null,'a project that is not registered has no owner');
    continuity.registerProject(scope('kept'),owner.id);continuity.registerProject(scope('closed'),owner.id);
    assert.deepEqual(continuity.projectOwner('kept'),owner);
    assert.equal(identity.hasMember(owner.id),true);assert.equal(identity.hasMember('nobody'),false);
    assert.equal(identity.roleOf('kept',owner.id),'owner');assert.equal(identity.roleOf('kept',member.id),null);
    const invitation=identity.code('invite',owner.id,{projectId:'closed',role:'editor'}).code;
    const request={headers:{}} as never,response={setHeader(){}} as never;
    const joined=identity.connect({code:invitation,display_name:'Member',device_label:'phone'},request,response,false);
    assert.equal(identity.roleOf('closed',joined.member_id!),'editor');
    const before=identity.memberAccess();
    assert.ok(before.some(row=>row.id===stranger.id&&row.project_id===null&&row.role===null),'a member with no project appears once, with no project');
    assert.ok(before.some(row=>row.id===owner.id&&row.project_id==='kept'&&row.role==='owner'));
    const open=identity.code('invite',owner.id,{projectId:'closed',role:'viewer'}).code;
    assert.deepEqual(continuity.closeProjectsExcept(new Set(['kept'])),['closed']);
    assert.equal(identity.roleOf('closed',owner.id),null,'the owner loses access to a closed project too');
    assert.equal(identity.roleOf('closed',joined.member_id!),null);
    assert.equal(identity.roleOf('kept',owner.id),'owner','a project that stays keeps its access');
    assert.throws(()=>identity.connect({code:open,display_name:'Late',device_label:'phone'},request,response,false),{ code: "im.identity.code_invalid", status: 401, text_key: "workbench.local-collab.error.code-expired" });
    assert.deepEqual(continuity.closeProjectsExcept(new Set(['kept'])),['closed'],'closing is repeatable: the record stays, only the access is gone');
    assert.equal(continuity.projectOwner('closed')?.id,owner.id,'history stays');
    const listed=await command(['members','--state',join(directory,'server')]);
    assert.deepEqual(listed,JSON.parse(JSON.stringify(identity.memberAccess())));
  } finally {storage.close();await rm(directory,{recursive:true,force:true});}
});
