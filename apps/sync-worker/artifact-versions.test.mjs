import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {IMPORTED_DOCUMENT_TYPE, IMPORTED_DOCUMENT_SCHEMA_VERSION} from '@molis-ai/molis-work-contracts/modules/artifacts';
import {ARTIFACT_PRODUCER, artifactOriginalPath, storeArtifactOriginal} from '@molis-ai/molis-work-module-artifacts';
import {pagesManifest} from '@molis-ai/molis-work-plugin-pages';
import {LocalProjectDatabase, openProjectVersionStores, artifactSyncSelection} from '@molis-ai/molis-work-app-local-host';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace, personalStorageSpace} from '@molis-ai/molis-work-storage';
import {openPagesStore} from '../../tests/fixtures/plugin-sync-stores.ts';
import {runtimePersonalSync, prepareSyncTestHome} from '../../tests/fixtures/runtime-personal-sync.ts';
import {cloudFixture} from './testing.mjs';
import {collectionOf, exerciseFixedVersionChoices, runOwners} from './fixtures/owner-conflict.mjs';

test('S-01 S-126 fixed artifact originals and later owner versions cross both Homes without breaking saved references', async t => {
  const cloud=await cloudFixture(t), root=mkdtempSync(join(tmpdir(),'artifact-versions-'));
  const space=personalStorageSpace('https://auth.example.test','work','alice'), homes=['a','b'].map(name=>join(root,name));
  for(const home of homes){ensureStorageSpace(home,space);prepareSyncTestHome(home);}
  const runtimes=[], connections=[];
  t.after(async()=>{
    try{for(const connection of connections)connection.close();for(const runtime of runtimes)await runtime.close();}
    finally{rmSync(root,{recursive:true,force:true});}
  });
  const previous=process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN='https://sync.example.test';
  t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previous;});
  const chunkLengths=[],versionReads=[];
  t.mock.method(globalThis,'fetch',(url,options)=>{
    if(new URL(String(url)).pathname==='/v1/history/version')versionReads.push(String(url));
    if(options?.method==='PUT'&&new URL(String(url)).pathname==='/v1/blobs/chunk')chunkLengths.push(options.body.byteLength);
    return cloud.transport(url,options);
  });
  let project;
  for(const home of homes){
    const opened=await withMolisWorkProjectCatalog({homeDirectory:home},async catalog=>{
      const input={display_name:'Fixed artifact test',actor_id:'alice'};
      const next=project?await catalog.ensureSyncedProject({...input,project_id:project.project_id},()=>{}):await catalog.createProject(input);
      catalog.addProjectPlugin({project_id:next.project_id,plugin_id:'pages',actor_id:'alice'});
      return next;
    });
    project??=opened;
    connections.push(new LocalProjectDatabase(opened.database_path));
    runtimes.push(await runtimePersonalSync(home,space,()=>{},{authOrigin:'https://auth.example.test',accessToken:async()=>'alice'}));
  }
  const pages=homes.map(home=>openPagesStore(home,project.project_id));t.after(()=>pages.forEach(store=>store.close()));
  const owners=connections.map(connection=>openProjectVersionStores(connection).artifacts), clients=runtimes.map(runtime=>runtime.sync);
  const id='fixed-original';
  const original=Buffer.alloc(5*1024*1024,0x6d);
  const source=join(root,'original.bin');writeFileSync(source,original);
  const stored=await storeArtifactOriginal(homes[0],project.project_id,source);
  const ref=version=>({project_id:project.project_id,artifact_id:id,version,actor_id:'alice'});
  const register=(index,version,payload,artifactId=id)=>owners[index].commands.registerVersion({
    ...ref(version),artifact_id:artifactId,artifact_type_id:IMPORTED_DOCUMENT_TYPE,schema_version:IMPORTED_DOCUMENT_SCHEMA_VERSION,
    title:'Fixed material',media_type:'application/octet-stream',origin:{kind:'imported',file_name:'original.bin'},producer:ARTIFACT_PRODUCER,
    content:{kind:'inline',payload},...(version>1?{supersedes_version:version-1}:{}),
  });
  const read=(index,version)=>owners[index].query.getArtifactVersion(project.project_id,ref(version));
  register(0,1,{title:'Fixed material',content:'',format:'file',original_file:{filename:'original.bin',mime:'application/octet-stream',...stored}});
  const page=pages[0].create({title:'Document linking fixed version',body:{type:'doc',content:[]}});
  pages[0].update(page.id,{artifact_id:id,artifact_version:1});
  const manifestCollection=pagesManifest.sync.collections.find(row=>row.id==='documents');
  const selection={plugin_id:pagesManifest.plugin_uuid,publisher_id:pagesManifest.publisher.publisher_id,publisher_signature:pagesManifest.publisher.signature,collection_id:manifestCollection.id,schema_version:manifestCollection.schema_version};
  await clients[0].save({...clients[0].policy(),selections:[selection]});
  await runOwners(...clients);
  assert.equal(collectionOf(clients[1],'documents').conflicts[0].waiting,true);
  assert.deepEqual(pages[1].list(),[]);
  await clients[0].save({...clients[0].policy(),selections:[selection,artifactSyncSelection]});
  await runOwners(...clients);
  assert.deepEqual(collectionOf(clients[1],'documents').conflicts,[]);
  assert.equal(pages[1].get(page.id).artifact_version,1);
  assert.equal(pages[1].get(page.id).artifact_id,id);
  assert.deepEqual(read(1,1),read(0,1));
  const target=artifactOriginalPath(homes[1],project.project_id,stored.sha256);
  assert.equal(createHash('sha256').update(readFileSync(target)).digest('hex'),stored.sha256);
  const partial=1024*1024;
  assert.ok(chunkLengths.includes(4*partial)&&chunkLengths.includes(partial));
  assert.ok(chunkLengths.every(length=>length<=4*partial));
  const namespace=syncNamespace(artifactSyncSelection);
  const dto=await cloud.db.prepare('SELECT attachments FROM sync_events WHERE namespace=?').bind(namespace).first();
  assert.ok(JSON.parse(dto.attachments).some(record=>record.digest===stored.sha256&&record.size===original.length));

  await exerciseFixedVersionChoices(clients,'versions',{
    publish:(index,version,text)=>register(index,version,{text}),read,
    unavailable:(index,version)=>owners[index].commands.markUnavailable({...ref(version),reason:'Source no longer available'}),
  });
  register(0,1,{text:'Retained on archive'},'separate-archived-artifact');
  await runOwners(...clients);
  owners[1].commands.archiveVersion({...ref(1),artifact_id:'separate-archived-artifact'});
  await runOwners(clients[1],clients[0],clients[1]);
  assert.equal(owners[0].query.getArtifactVersion(project.project_id,{artifact_id:'separate-archived-artifact',version:1}).lifecycle_state,'archived');
  assert.equal(pages[1].get(page.id).artifact_version,1);
  assert.equal(createHash('sha256').update(readFileSync(target)).digest('hex'),stored.sha256,'archived or conflicting siblings never change the saved bytes');
  // SYNC-T07: the collection stays selected, but a recycled project no longer authorizes even an inline title.
  const entries=await clients[1].history.keys(namespace);
  const entry=entries.items.find(row=>JSON.parse(row.key)[2]===id);
  assert.ok(entry);
  const before=versionReads.length;
  await runtimes[1].withCatalog({homeDirectory:homes[1]},async catalog=>{
    await catalog.commit(()=>catalog.recycle.change({project_id:project.project_id,actor_id:'alice',
      operation_id:'recycle-before-history',expected_state:catalog.recycle.inspect(project.project_id).state,
      recycled:true,confirmed:true},()=>undefined));
  });
  const after=await clients[1].history.keys(namespace);
  const inaccessible=after.items.find(row=>row.key===entry.key);
  assert.ok(inaccessible);
  assert.equal(inaccessible.title,undefined);
  await assert.rejects(clients[1].history.inspect(namespace,entry.key,entry.currentRevision));
  assert.equal(versionReads.length,before,'no version request after the project loses access');

});
