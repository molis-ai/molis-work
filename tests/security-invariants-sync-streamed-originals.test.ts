import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {closeSync,createReadStream,existsSync,mkdtempSync,openSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {artifactSyncSelection,createPersonalArtifactRegistration,LocalProjectDatabase} from '@molis-ai/molis-work-app-local-host';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import type {SyncBlobReader,SyncBlobReference,SyncEvent,SyncMutation} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {artifactOriginalPath,ARTIFACT_PRODUCER,ArtifactsModule,createArtifactSyncContent,storeArtifactOriginal} from '@molis-ai/molis-work-module-artifacts';
import {PersonalSync,syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {blobPartsDigest} from '@molis-ai/molis-work-module-sync-replication/testing';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {syncRoundResponse} from './fixtures/sync-round.js';

const PART=4*1024*1024;
const NETWORK_SLICE=64*1024;
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
for(const [label,size] of [['50 MB',50_000_000],['150 MiB',150*1024*1024]] as const)test(
  `SYNC-PERF-03 S-126 actual ${label} artifact originals sync from and into the owner file store`,{timeout:60000},async t=>{
  const large=label==='150 MiB';
  const root=mkdtempSync(join(tmpdir(),'sync-real-original-'));
  const homes=['source','target'].map(name=>join(root,name));
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  homes.forEach(home=>ensureStorageSpace(home,space));
  const clients:PersonalSync[]=[];
  t.after(()=>{clients.forEach(client=>client.close());rmSync(root,{recursive:true,force:true});});
  const project=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},catalog=>catalog.createProject({display_name:'Streamed original',actor_id:'alice'}));
  await withMolisWorkProjectCatalog({homeDirectory:homes[1]},catalog=>assert.deepEqual(catalog.listProjects(),[]));
  const source=join(root,'original.bin'),sourceFd=openSync(source,'wx',0o600);
  const samples:{length:number;good:Uint8Array;bad:Uint8Array;checksum:string;corruptedChecksum:string}[]=[];
  try{
    for(let part=0;part<Math.ceil(size/PART);part++){
      const length=Math.min(PART,size-part*PART);
      const good=Buffer.alloc(NETWORK_SLICE,part+1),bad=Buffer.alloc(NETWORK_SLICE,part+2);
      const checksum=createHash('sha256'),corruptedChecksum=createHash('sha256');
      for(let offset=0;offset<length;offset+=NETWORK_SLICE){
        const count=Math.min(NETWORK_SLICE,length-offset);
        const bytes=good.subarray(0,count);
        checksum.update(bytes);
        corruptedChecksum.update(bad.subarray(0,count));
        writeFileSync(sourceFd,bytes);
      }
      samples.push({length,good,bad,checksum:checksum.digest('hex'),corruptedChecksum:corruptedChecksum.digest('hex')});
    }
  }finally{closeSync(sourceFd);}
  const stored=await storeArtifactOriginal(homes[0]!,project.project_id,source);
  const store=new LocalProjectDatabase(project.database_path);
  try{
    new ArtifactsModule({db:store.db,appendEvent:event=>store.appendEvent(event),eventCursor:id=>store.eventCursor(id)}).commands.registerVersion({
      project_id:project.project_id,artifact_id:'original',version:1,actor_id:'alice',artifact_type_id:IMPORTED_DOCUMENT_TYPE,schema_version:2,
      title:'Stored original',media_type:'application/octet-stream',origin:{kind:'imported',file_name:'original.bin'},producer:ARTIFACT_PRODUCER,
      content:{kind:'inline',payload:{title:'Stored original',content:'',format:'file',original_file:{filename:'original.bin',mime:'application/octet-stream',...stored}}},
    });
  }finally{store.close();}

  const destination=artifactOriginalPath(homes[1]!,project.project_id,stored.sha256);
  const policy={spaceId:space.spaceId,revision:1,selections:[artifactSyncSelection]};
  const namespace=syncNamespace(artifactSyncSelection);
  const byDigest=new Map<string,{size:number;ready:boolean;parts:Map<number,string>;inline?:Buffer}>();
  let event:(SyncEvent&{attachments:SyncBlobReference[]})|undefined;
  let corrupt=false,uploadedParts=0,downloadedParts=0;
  let memory:{label:string;initial:NodeJS.MemoryUsage;peak:NodeJS.MemoryUsage}|undefined;
  const sample=()=>{
    if(!memory)return;
    const now=process.memoryUsage();
    for(const key of Object.keys(now) as (keyof NodeJS.MemoryUsage)[]){
      memory.peak[key]=Math.max(memory.peak[key],now[key]);
    }
  };
  const measure=async<T>(phase:string,work:()=>Promise<T>)=>{
    const initial=process.memoryUsage();
    const metrics={label:phase,initial,peak:{...initial}};
    memory=metrics;
    const timer=setInterval(sample,10);
    try{return await work();}
    finally{
      sample();clearInterval(timer);memory=undefined;
      const peakIncrease=Object.fromEntries(Object.entries(metrics.peak).map(([key,max])=>[key,max-initial[key as keyof NodeJS.MemoryUsage]]));
      t.diagnostic(`${label} ${phase} peak increases in bytes ${JSON.stringify(peakIncrease)}`);
    }
  };
  const transport:typeof fetch=async(input,init)=>{
    sample();
    const url=new URL(String(input)),path=url.pathname;
    const body=typeof init?.body==='string'?JSON.parse(init.body):null;
    if(path==='/v1/round')return syncRoundResponse(policy,event?.revision??0);
    if(path==='/v1/policy')return Response.json(policy);
    if(path==='/v1/quota')return Response.json({limitBytes:200_000_000,usedBytes:size});
    if(path==='/v1/history/version')return Response.json({event,retained:true,currentRevision:1,createdAt:1});
    if(path==='/v1/changes'){
      if(init?.method==='POST'){
        const change=body as {mutation:SyncMutation;attachments:SyncBlobReference[]};
        assert.ok(change.attachments.every(ref=>byDigest.get(ref.digest)?.ready));
        assert.ok(change.attachments.some(ref=>ref.digest===stored.sha256&&ref.size===size));
        assert.doesNotMatch(JSON.stringify(change),/readPart|sync-real-original-|data_base64/);
        event={...change.mutation,revision:1,attachments:change.attachments};
        return Response.json({accepted:true,revision:1});
      }
      return Response.json({events:event&&Number(url.searchParams.get('after'))<1?[event]:[],more:false});
    }
    const digest=body?.digest??url.searchParams.get('digest');
    if(path==='/v1/blobs/reserve'&&!byDigest.has(digest))byDigest.set(digest,{size:body.size,ready:false,parts:new Map()});
    const blob=byDigest.get(digest)!;
    assert.ok(blob);
    if(path==='/v1/blobs/reserve'||path==='/v1/blobs/status'){
      const parts=[...blob.parts].map(([part,checksum])=>({part,checksum:corrupt&&digest===stored.sha256&&(large||part===0)?samples[part]!.corruptedChecksum:checksum}));
      return Response.json({digest,size:blob.size,ready:blob.ready,parts});
    }
    if(path==='/v1/blobs/complete'){
      const checksums=Array.from({length:Math.ceil(blob.size/PART)},(_,part)=>blob.parts.get(part)!);
      assert.equal(body.partsDigest,blobPartsDigest(blob.size,checksums));
      blob.ready=true;
      return Response.json({});
    }
    assert.equal(path,'/v1/blobs/chunk');
    const part=Number(url.searchParams.get('part'));
    if(init?.method==='PUT'){
      const bytes=init.body as Uint8Array;
      assert.ok(bytes.byteLength<=PART);
      const checksum=hash(bytes);
      blob.parts.set(part,checksum);
      if(digest===stored.sha256){
        uploadedParts++;
        assert.equal(checksum,samples[part]!.checksum);
      }else blob.inline=Buffer.from(bytes);
      return new Response(null);
    }
    assert.equal(existsSync(destination),false,'downloaded bytes and previews must stay in private staging');
    if(digest!==stored.sha256)return new Response(new Uint8Array(blob.inline!));
    downloadedParts++;
    const filePart=samples[part]!,slice=corrupt&&(large||part===0)?filePart.bad:filePart.good;
    let remaining=filePart.length;
    // A network response consumes immutable 64 KiB slices instead of allocating and copying each 4 MiB part.
    return new Response(new ReadableStream<Uint8Array<ArrayBufferLike>>({
      pull(controller){
        const count=Math.min(remaining,slice.byteLength);
        controller.enqueue(slice.subarray(0,count));
        remaining-=count;
        if(!remaining)controller.close();
      },
    }),{headers:{'content-length':String(filePart.length)}});
  };

  for(const home of homes){
    const check=()=>{};
    const {registration}=createPersonalArtifactRegistration(home,space.spaceId,'alice',check,withMolisWorkProjectCatalog);
    const sync=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',fetch:transport,
      authority:{signal:new AbortController().signal,assertCurrent:check,async accessToken(){return 'synthetic';}},registrations:[registration]});
    clients.push(sync);
    await sync.save({...policy,revision:0});
  }

  const allocate=Buffer.allocUnsafe;
  let largest=0;
  // MockTracker retains every return value, including all allocated chunks, until test teardown.
  Buffer.allocUnsafe=(size:number)=>{
    largest=Math.max(largest,size);
    const bytes=allocate(size);
    sample();
    return bytes;
  };
  t.after(()=>{Buffer.allocUnsafe=allocate;});
  await measure('upload',()=>clients[0]!.run());
  const published=event as SyncEvent|undefined;
  assert.ok(published);
  assert.equal(clients[0]!.status().error,null);
  assert.equal(uploadedParts,Math.ceil(size/PART));

  corrupt=true;
  if(large){
    await clients[1]!.run();
    assert.equal(clients[1]!.status().progress.failures,1,'a bad full digest must remain unapplied');
  }else await assert.rejects(clients[1]!.history.inspect(namespace,published.key,1),/校验失败/);
  assert.equal(existsSync(destination),false);
  assert.deepEqual(await withMolisWorkProjectCatalog({homeDirectory:homes[1]},catalog=>catalog.listProjects()),[]);
  corrupt=false;
  await clients[1]!.history.inspect(namespace,published.key,1);
  assert.equal(existsSync(destination),false,'read-only inspection never installs original bytes');
  // Measure the normal existing-project path separately from cold creation of all project databases.
  // The 150 MiB retry below still covers a new project, including its first catalog publication.
  if(!large)await withMolisWorkProjectCatalog({homeDirectory:homes[1]},catalog=>catalog.ensureSyncedProject({
    project_id:project.project_id,display_name:project.display_name,actor_id:'alice',
  },()=>{}));
  const beforeDownload=downloadedParts;
  await measure('download',()=>large?clients[1]!.retryItem(namespace,published.key,'download'):clients[1]!.run());
  assert.equal(downloadedParts-beforeDownload,Math.ceil(size/PART),'all fresh chunks arrive exactly once');
  Buffer.allocUnsafe=allocate;
  assert.ok(largest<=PART+4096,`largest explicit buffer allocation was ${largest} bytes`);
  assert.ok(downloadedParts>=Math.ceil(size/PART));
  assert.equal(clients[1]!.status().progress.complete,true);
  assert.equal(statSync(destination).size,size);
  assert.deepEqual(readdirSync(dirname(destination)),[stored.sha256]);
  const received=createHash('sha256');
  for await(const bytes of createReadStream(destination))received.update(bytes);
  assert.equal(received.digest('hex'),stored.sha256);
  await withMolisWorkProjectCatalog({homeDirectory:homes[1]},catalog=>{
    const local=catalog.listProjects().find(item=>item.project_id===project.project_id);
    assert.ok(local);
    const db=new LocalProjectDatabase(local.database_path);
    try{
      const row=new ArtifactsModule({db:db.db,appendEvent:e=>db.appendEvent(e),eventCursor:id=>db.eventCursor(id)}).query.getArtifactVersion(project.project_id,{artifact_id:'original',version:1});
      assert.deepEqual(row?.payload,{title:'Stored original',content:'',format:'file',original_file:{filename:'original.bin',mime:'application/octet-stream',...stored}});
    }finally{db.close();}
  });
});

test('C-09 S-126 revoked staged delivery leaves no original or temporary file',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-original-revoke-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const bytes=Buffer.from('part one and part two');
  const ref={digest:hash(bytes),size:bytes.length},projectId='project';
  const key=JSON.stringify([projectId,'artifact','original']);
  const codec=createArtifactSyncContent('personal',{home,authorize(){}});
  const body=Buffer.from(JSON.stringify({original_file:{filename:'original.bin',sha256:ref.digest,size_bytes:ref.size}}));
  const input={project:{id:projectId,title:'Project'},artifact:{format:2,projectId,spaceId:'personal',identity:{artifact_id:'original'},
    versions:[{artifact_type_id:IMPORTED_DOCUMENT_TYPE,payload:{body:{digest:hash(body),size:body.length},file:ref}}]}};
  let revoked=false;
  const authorize=()=>{if(revoked)throw new Error('revoked');};
  const pending:Parameters<NonNullable<SyncBlobReader['stage']>>[1][]=[];
  const reader:SyncBlobReader=async reference=>{
    assert.equal(reference.digest,hash(body));
    return body;
  };
  reader.stage=async(reference,install)=>{
    assert.deepEqual(reference,ref);
    pending.push(install);
  };
  await codec.decode(key,input,reader);
  assert.equal(pending.length,1);
  const original=artifactOriginalPath(home,projectId,ref.digest);
  assert.equal(existsSync(original),false);
  async function* staged(){
    yield bytes.subarray(0,8);
    assert.equal(existsSync(original),false);
    assert.equal(readdirSync(dirname(original)).filter(name=>name.startsWith('.sync-incoming-')).length,1);
    revoked=true;
    yield bytes.subarray(8);
  }
  await assert.rejects(pending[0]!(staged(),authorize),/revoked/);
  assert.equal(existsSync(original),false);
  assert.deepEqual(readdirSync(dirname(original)),[]);
});
