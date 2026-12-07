import {openCogniaStore, openCogniaSyncStore} from "./fixtures/plugin-sync-stores.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { partitionLibraryFile } from './fixtures/plugin-home-stores.js';

import {cogniaManifest, cogniaSyncProjection} from '@molis-ai/molis-work-plugin-cognia';
import {createSyncJsonContent} from '@molis-ai/molis-work-plugin-sdk';
import { bindDatabaseSpace, ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { COGNIA_PLUGIN_ID } from "@molis-ai/molis-work-plugin-cognia";

test('S-129 PCSYNC-01/11/22 knowledge refuses a local scanner path, corrupt original bytes and missing fixed citation',t=>{
 const root=mkdtempSync(join(tmpdir(),'cognia-sync-boundary-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const space=personalStorageSpace('https://auth.example.test','work','alice');
 const homes=['a','b'].map(n=>join(root,n));homes.forEach(h=>ensureStorageSpace(h,space));
 const owner=openCogniaStore(homes[0]),target=openCogniaStore(homes[1]);t.after(()=>{owner.close();target.close();});
 const m=owner.createMaterial({title:'Safe',body:'Unique original'}),source=openCogniaSyncStore(homes[0]),destination=openCogniaSyncStore(homes[1]);t.after(()=>{source.close();destination.close();});
 const context={spaceId:space.spaceId,authorize(){},canUploadProject:()=>false,project:()=>({title:'not used'}),hasArtifact:()=>false};
 const a=source.replica(context),b=destination.replica(context),next=a.next()!;const original=structuredClone(next.value) as {spaceId:string;graph:{sources:{locator:string}[];versions:{data:string}[];materials:{body:string}[];drafts:unknown[]}};
 assert.equal(a.hasProjectChanges!('unrelated-project'),false,'global knowledge ownership is independent of project references');
 const bads=[()=>{const v=structuredClone(original);v.spaceId='foreign';return v;},()=>{const v=structuredClone(original);v.graph.sources[0]!.locator='local:/private';return v;},()=>{const v=structuredClone(original);v.graph.versions[0]!.data=Buffer.from('changed').toString('base64');return v;},()=>{const v=structuredClone(original);v.graph.materials[0]!.body='not matching fixed version';return v;},()=>{const v=structuredClone(original);v.graph.drafts=[{draft:{id:'d',title:'Bad',body:'[S1]',domain_id:null,mode:'query',saved_id:null,created_at:'2026-10-18T00:00:00Z',references:[{label:'S1',material_id:'missing',revision:1,title:'T',path:'x.md',body:'X'}]},archived:0}];return v;}];
 let revision=0;for(const make of bads){b.receive({...next,operationId:'bad:'+revision,revision:++revision,value:make()});assert.equal(b.conflicts().length,1);assert.throws(()=>b.resolve(next.key,'remote',revision));assert.deepEqual(target.materials(),[]);assert.equal(owner.read(m.id).body,'Unique original');}
 b.receive({...next,operationId:'good',revision:++revision});b.resolve(next.key,'remote',revision);assert.equal(target.read(m.id).body,'Unique original');assert.equal(b.next(),null,'applying content has no new work or replication echo');
});
test('S-129 PCSYNC-12 N41-PERSONAL-01 Cognia refuses a foreign storage space (C-11) with bytes unchanged and opens idempotently across schema/version',t=>{
 const currentSql=cogniaManifest.databases!.partition!.schema;
 // C-11: foreign-space DB is refused before any DDL or WAL mutation touches disk.
 {
  const home=mkdtempSync(join(tmpdir(),'cognia-foreign-space-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  ensureStorageSpace(home,personalStorageSpace('https://auth.example.test','work','alice'));
  const foreign=personalStorageSpace('https://auth.example.test','work','bob');
  const file=partitionLibraryFile(home,'personal', COGNIA_PLUGIN_ID);mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);db.exec(currentSql);bindDatabaseSpace(db,foreign);db.exec('PRAGMA user_version = 1');
  db.prepare("INSERT INTO cognia_sources VALUES('keep','original content')").run();db.close();
  const before=readFileSync(file);
  assert.throws(()=>openCogniaSyncStore(home),/SPACE_OWNERSHIP_MISMATCH/u);
  assert.deepEqual(readFileSync(file),before);
 }
 // SLIM-05 (Decision 70): same-space DB opens idempotently preserving rows and recreating dropped tables.
 for(const [version,schema] of [[1,currentSql+'; DROP TABLE cognia_drafts;'],[2,currentSql]] as const){
  const home=mkdtempSync(join(tmpdir(),'cognia-idempotent-schema-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=ensureStorageSpace(home,personalStorageSpace('https://auth.example.test','work','alice'));
  const file=partitionLibraryFile(home,'personal', COGNIA_PLUGIN_ID);mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);db.exec(schema);bindDatabaseSpace(db,space);db.exec(`PRAGMA user_version = ${version}`);
  db.prepare("INSERT INTO cognia_sources VALUES('keep','original content')").run();db.close();
  const opened=openCogniaSyncStore(home);
  try{
   const check=new DatabaseSync(file,{readOnly:true});
   try{
    assert.equal(check.prepare("SELECT count(*) AS n FROM cognia_sources WHERE id='keep'").get()!.n,1);
    assert.ok(check.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cognia_drafts'").get());
   }finally{check.close();}
  }finally{opened.close();}
 }
});
test('S-129 PCSYNC-14 malformed knowledge projections are permanent owner refusals before any byte read',async()=>{
 const spaceId='test-personal',key=JSON.stringify(['cognia','knowledge']);
 const codec=createSyncJsonContent({spaceId,authorize(){},...cogniaSyncProjection});
 for(const value of [null,[],{graph:null}])assert.throws(()=>codec.encode(key,value),{code:'cognia.invalid',kind:'invalid'});
 const malformed={graph:{versions:[null]},padding:'x'.repeat(70000)},transport=createSyncJsonContent({spaceId,authorize(){}}).encode(key,malformed);let reads=0;
 await assert.rejects(codec.decode(key,transport.value,async ref=>{reads++;const block=transport.blobs.find(row=>row.digest===ref.digest);assert.ok(block,'owner cannot request a raw version after seeing a null entry');return block.bytes;}),{code:'cognia.invalid',kind:'invalid'});
 assert.equal(reads,transport.blobs.length,'only declared JSON blocks are read; malformed original bytes are never requested');
});
