import {imageRuntimeFixture,imageTerminal,imageSyncFixture,imageCopyFixture} from './fixtures/images-runtime.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {imagesActions} from '@molis-ai/molis-work-plugin-images';
import {ensureStorageSpace,personalStorageSpace,type AggregateCopyContext} from '@molis-ai/molis-work-storage';
import {projectCopyIdentities,previewProjectCopy} from '@molis-ai/molis-work-service-placement';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
async function fixture(t:import('node:test').TestContext){
 const root=mkdtempSync(join(tmpdir(),'images-copy-'));const source=join(root,'local'),target=join(root,'personal'),local=ensureStorageSpace(source),personal=ensureStorageSpace(target,personalStorageSpace('https://auth.example.test','work','alice'));
 let calls=0,active=true;const authorize=()=>{if(!active)throw new Error('ACCOUNT_CHANGED');};
 const runtime=await imageRuntimeFixture(t,{home:source,respond:(_input,response)=>{calls++;response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));}});
 const {connection}=await runtime.client(null).invoke(imagesActions.saveConnection,{...runtime.input,name:'Saved source label'});
 const {job}=await runtime.client('original').invoke(imagesActions.start,{request_id:'original-request',connection_id:connection.id,prompt:'Keep literal original source ID'});
 const saved=await imageTerminal(runtime.client('original'),job.id);assert.equal(saved.status,'succeeded');const targetRuntime=await imageRuntimeFixture(t,{home:target});t.after(()=>rmSync(root,{recursive:true,force:true}));

 const maps=projectCopyIdentities({operationId:'same-copy-request',sourceSpaceId:local.spaceId,targetSpaceId:personal.spaceId,projects:[{id:'original',title:'Independent copy'}]}),identity=maps.forProject('original');
 const context=(direction:'source'|'target',check=authorize):AggregateCopyContext=>({direction,spaceId:direction==='source'?local.spaceId:personal.spaceId,authorize:check,project(id){assert.equal(id,direction==='source'?'original':maps.project('original'));return {title:direction==='source'?'Source':'Independent copy'};},hasArtifact:()=>false,canUploadProject:()=>false});
 return {source,target,runtime,targetRuntime,local,personal,saved,identity,context,maps,calls:()=>calls,revoke(){active=false;}};
}

test('S-123 image copy preserves full saved bytes with independent identities and never copies connections or starts generation',async t=>{
 const f=await fixture(t),a=await imageCopyFixture(f.runtime,f.context('source'),'original'),b=await imageCopyFixture(f.targetRuntime,f.context('target'),f.maps.project('original'));t.after(()=>{a.close();b.close();});
 const before=readFileSync(f.runtime.library('original'));writeFileSync(join(f.runtime.assetsDirectory('original'),'unreferenced-private.txt'),'not recorded by the owner');
 const preview=previewProjectCopy({sourceSpaceId:f.local.spaceId,projectIds:['original'],sources:[{ownerId:'9be7b865-e8f0-45b5-9a69-56d79237ad94',owner:a.owner}],authorize(){}});assert.equal(preview.view.assetCount,1);assert.deepEqual(preview.view.blockers,[]);
 const asset=a.owner.fork(preview.confirm(preview.view.fingerprint)[0]!.asset,f.identity);await b.owner.prepare!(asset);b.owner.apply(asset);b.owner.apply(asset);
 const received=b.owner.snapshot(f.maps.project('original'));assert.equal(received.length,1);const wire=received[0]!.value as {record:{id:string;project_id:string;prompt:string};images:{id:string;data_base64:string}[]};assert.notEqual(wire.record.id,f.saved.id);assert.notEqual(wire.images[0]!.id,f.saved.images[0]!.id);assert.equal(wire.record.prompt,'Keep literal original source ID');assert.deepEqual(Buffer.from(wire.images[0]!.data_base64,'base64'),png);assert.equal(f.calls(),1,'only the explicitly started source fixture generation ran');
 assert.doesNotMatch(JSON.stringify(received),/source-auth|only-in-source-secret-store|connection_id|runner_id|base_url/);assert.equal(readdirSync(f.targetRuntime.assetsDirectory(f.maps.project('original'))).length,1);assert.deepEqual(readFileSync(f.runtime.library('original')),before);
 assert.throws(()=>a.owner.apply(asset));assert.throws(()=>b.owner.apply(a.owner.snapshot('original')[0]!));const sync=await imageSyncFixture(f.runtime,'original');try{assert.throws(()=>sync.replica(f.context('source')),/空间不匹配/);}finally{sync.close();}
 f.revoke();assert.throws(()=>b.owner.apply(asset),/ACCOUNT_CHANGED/);
});

test('AC-19 S-123 image copy rejects corrupted bytes before writing files and rejects closed source handles',async t=>{
 const f=await fixture(t),a=await imageCopyFixture(f.runtime,f.context('source'),'original'),b=await imageCopyFixture(f.targetRuntime,f.context('target'),f.maps.project('original'));t.after(()=>{a.close();b.close();});
 const asset=a.owner.snapshot('original')[0]!,bad=structuredClone(asset);(bad.value as {images:{data_base64:string;byte_length:number}[]}).images[0]!.data_base64='eA==';(bad.value as {images:{byte_length:number}[]}).images[0]!.byte_length=1;
 assert.throws(()=>a.owner.fork(bad,f.identity));assert.equal(b.owner.snapshot(f.maps.project('original')).length,0);a.close();assert.throws(()=>a.owner.snapshot('original'),/已关闭/);
});

test('S-123 image copy final authority refusal rolls back both the saved record and normal sync queue',async t=>{
 const f=await fixture(t),a=await imageCopyFixture(f.runtime,f.context('source'),'original');let b:Awaited<ReturnType<typeof imageCopyFixture>>|undefined,inspecting=false,reject=true,observed=false;
 const check=()=>{if(b&&!inspecting&&reject){inspecting=true;try{if(b.owner.snapshot(f.maps.project('original')).length){observed=true;reject=false;throw new Error('FINAL_AUTHORITY_REVOKED');}}finally{inspecting=false;}}};
 b=await imageCopyFixture(f.targetRuntime,f.context('target',check),f.maps.project('original'));t.after(()=>{a.close();b?.close();});const asset=a.owner.fork(a.owner.snapshot('original')[0]!,f.identity);await b.owner.prepare!(asset);assert.throws(()=>b!.owner.apply(asset),/FINAL_AUTHORITY_REVOKED/);assert.ok(observed,'the refusal happened after the actual SQL row existed');assert.equal(b.owner.snapshot(f.maps.project('original')).length,0);
 const sync=await imageSyncFixture(f.targetRuntime,f.maps.project('original'));try{assert.equal(sync.replica(f.context('target')).counts().pending,0);}finally{sync.close();}
});
