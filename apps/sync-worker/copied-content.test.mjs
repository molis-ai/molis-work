import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {openMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {bindPersonalSpaceAuthority,executeLocalProjectsCopy,molisWorkHostProjectReference,MolisWorkLocalHost,openProjectVersionStores,previewLocalProjectsCopy,projectCopyContent,LocalProjectDatabase,installHostUiText} from '@molis-ai/molis-work-app-local-host';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import {ArtifactsModule,artifactOriginalPath,storeArtifactOriginal} from '@molis-ai/molis-work-module-artifacts';
import {openLingguangStore,openPagesStore,openTodoSyncStore} from '../../tests/fixtures/plugin-sync-stores.ts';
import {prepareSyncTestHome,runtimePersonalSync} from '../../tests/fixtures/runtime-personal-sync.ts';
import {partitionLibraryFile} from '../../tests/fixtures/plugin-home-stores.ts';
import {PAGES_PLUGIN_ID,PAGES_SUBJECT_KIND,pagesManifest} from '@molis-ai/molis-work-plugin-pages';
import {LINGGUANG_PLUGIN_ID} from '@molis-ai/molis-work-plugin-lingguang';
import {cloudFixture} from './testing.mjs';

test('PCSYNC-OPT-15 actual document, Todo, notes and original reach a second Home after local copy',async t=>{
  installHostUiText();
  const cloud=await cloudFixture(t);
  const old=process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN='https://sync.example.test';
  t.after(()=>{if(old===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=old;});
  t.mock.method(globalThis,'fetch',(url,options)=>cloud.transport(url,options));
  const root=mkdtempSync(join(tmpdir(),'molis-portable-project-copy-'));
  const sourceHome=join(root,'local'),targetHome=join(root,'personal');
  const personal=personalStorageSpace('https://auth.example.test','work','alice');
  ensureStorageSpace(sourceHome);ensureStorageSpace(targetHome,personal);
  prepareSyncTestHome(sourceHome);prepareSyncTestHome(targetHome);
  const release=bindPersonalSpaceAuthority(targetHome,personal.spaceId,()=>{});
  const source=new MolisWorkLocalHost({homeDirectory:sourceHome,completeText:null});
  const target=new MolisWorkLocalHost({homeDirectory:targetHome,completeText:null});
  let sender,receiver;
  t.after(async()=>{
    try{await sender?.close();await receiver?.close();await source.close();await target.close();}
    finally{release();rmSync(root,{recursive:true,force:true});}
  });
  const sourceAccess=source.ensureWebCatalog(sourceHome,openMolisWorkProjectCatalog),targetAccess=target.ensureWebCatalog(targetHome,openMolisWorkProjectCatalog);
  const sourceWithCatalog=source.configurePersonalPlanning(sourceHome,sourceAccess.withCatalog);
  const targetWithCatalog=target.configurePersonalPlanning(targetHome,targetAccess.withCatalog);
  const create=(homeDirectory,run,title)=>run({homeDirectory},async catalog=>{
    const project=await catalog.createProject({display_name:title,actor_id:'alice'});
    for(const plugin_id of ['pages','todo','lingguang']){
      if(!catalog.listProjectPlugins(project.project_id).includes(plugin_id))await catalog.addProjectPlugin({project_id:project.project_id,plugin_id,actor_id:'alice'});
    }
    return project;
  });
  const project=await create(sourceHome,sourceWithCatalog,'Authorized source');
  const targetSetup=await create(targetHome,targetWithCatalog,'Already installed tools');
  const excluded=await create(sourceHome,sourceWithCatalog,'Not selected');
  for(const [host,row] of [[source,project],[target,targetSetup]]){
    const reference=molisWorkHostProjectReference({projectId:row.project_id,databasePath:row.database_path});
    await host.withProject(reference,()=>undefined,{activatePlugins:true});
    await host.closeProject(reference);
  }
  const projectId=project.project_id;
  const pages=openPagesStore(sourceHome,projectId),todos=openTodoSyncStore(sourceHome,projectId),notes=openLingguangStore(sourceHome,projectId);
  const access={actor:'user',actorId:'alice'};
  const folder=pages.createFolder({title:'Portable folder'});
  const page=pages.create({title:'Portable document',folder_id:folder.id,body:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Keep this full body'}]}]}});
  const pinnedId='pages-'+page.id;
  pages.update(page.id,{artifact_id:pinnedId,artifact_version:1});
  const todo=todos.create({title:'Portable todo',notes:'Complete local notes'},access).item;
  const note=notes.create({title:'Portable spark',body:'Thought preserved'});
  pages.close();todos.close();notes.close();
  const another=openPagesStore(sourceHome,excluded.project_id);another.create({title:'Exclude this content'});another.close();
  const originalFile=join(root,'approved-original.bin'),bytes=Buffer.alloc(5*1024*1024+17,91);
  writeFileSync(originalFile,bytes);
  const original=await storeArtifactOriginal(sourceHome,projectId,originalFile);
  const store=new LocalProjectDatabase(project.database_path);
  try{
    const owner=new ArtifactsModule({db:store.db,appendEvent:store.appendEvent.bind(store),eventCursor:store.eventCursor.bind(store)});
    const {artifact_type_id,schema_version}=pagesManifest.artifacts.produces[0];
    owner.commands.registerVersion({project_id:projectId,artifact_id:pinnedId,version:1,actor_id:'alice',artifact_type_id,schema_version,
      origin:{kind:'pinned',subject:{kind:PAGES_SUBJECT_KIND,id:page.id},revision:String(page.version)},
      title:page.title,media_type:'application/json',producer:{plugin_id:PAGES_PLUGIN_ID,plugin_version:'1.0.0',binding_signature:pagesManifest.publisher.signature},
      metadata:{page_id:page.id,goal_id:'',title:page.title},
      content:{kind:'inline',payload:{page_id:page.id,title:page.title,body:page.body,goal_id:''}}});
    owner.commands.registerVersion({project_id:projectId,artifact_id:'original-artifact',version:1,actor_id:'alice',
      artifact_type_id:IMPORTED_DOCUMENT_TYPE,schema_version:1,origin:{kind:'imported',file_name:'original.bin'},title:'Imported original',media_type:'application/octet-stream',
      producer:{plugin_id:'c12b8e72-eaf4-48a7-9f77-6407e2a7b45a',plugin_version:'1.0.0',binding_signature:'synthetic'},
      content:{kind:'inline',payload:{original_file:{filename:'original.bin',mime:'application/octet-stream',...original}}},
    });
  }finally{store.close();}
  const pageFile=partitionLibraryFile(sourceHome,projectId,PAGES_PLUGIN_ID);
  const originalDatabase=readFileSync(pageFile);
  const ctx={sourceHome,targetHome,targetSpaceId:personal.spaceId,actorId:'alice',sourceWithCatalog,targetWithCatalog,
    ...projectCopyContent({sourceHome,targetHome,targetSpaceId:personal.spaceId,sourceWithCatalog,targetCatalog:targetAccess.read}),
    quota:async()=>({usedBytes:1,limitBytes:1}),authorize(){},
  };
  const preview=await previewLocalProjectsCopy(ctx,[projectId]);
  assert.deepEqual(preview.preview.blockers,[]);
  assert.equal(preview.preview.attachmentBytes,bytes.length);
  assert.equal(preview.quota?.exceedsAvailable,true);
  assert.ok(preview.projects[0].content.some(row=>row.ownerId===PAGES_PLUGIN_ID&&row.objectCount===2));
  assert.ok(preview.projects[0].content.some(row=>row.ownerId===LINGGUANG_PLUGIN_ID&&row.objectCount===1),'preview enumerates saved notes from an inactive source');
  const request={projectIds:[projectId],fingerprint:preview.preview.fingerprint,operationId:'verified-copy'};
  const outcome=await executeLocalProjectsCopy(ctx,request);
  const copiedId=outcome.receipt.plan.projects[0].targetId;
  assert.notEqual(copiedId,projectId);
  assert.deepEqual(readFileSync(pageFile),originalDatabase);
  const copiedPages=openPagesStore(targetHome,copiedId),copiedTodos=openTodoSyncStore(targetHome,copiedId),copiedNotes=openLingguangStore(targetHome,copiedId);
  try{
    const document=copiedPages.list()[0],copiedFolder=copiedPages.listFolders()[0];
    assert.notEqual(document.id,page.id);
    assert.notEqual(copiedFolder.id,folder.id);
    assert.equal(document.folder_id,copiedFolder.id);
    assert.match(JSON.stringify(copiedPages.get(document.id).body),/Keep this full body/);
    assert.equal(copiedPages.list().length,1);
    assert.equal(copiedTodos.list(access)[0]?.notes,'Complete local notes');
    assert.notEqual(copiedTodos.list(access)[0]?.id,todo.id);
    assert.notEqual(copiedNotes.list()[0]?.id,note.id);
    assert.equal(copiedNotes.get(copiedNotes.list()[0].id).body,'Thought preserved');
  }finally{copiedPages.close();copiedTodos.close();copiedNotes.close();}
  const record=await targetWithCatalog({homeDirectory:targetHome},catalog=>catalog.getProject(copiedId));
  const targetStore=new LocalProjectDatabase(record.database_path);
  try{
    const artifacts=openProjectVersionStores(targetStore).artifacts.query.listArtifacts(copiedId);
    assert.equal(artifacts.length,2);
    const imported=artifacts.find(row=>row.origin.kind==='imported');
    assert.notEqual(imported.artifact_id,'original-artifact');
    assert.match(JSON.stringify(imported.payload),new RegExp(original.sha256));
    assert.deepEqual(readFileSync(artifactOriginalPath(targetHome,copiedId,original.sha256)),bytes);
  }finally{targetStore.close();}

  await source.close();await target.close();release();
  const other=join(root,'other');
  ensureStorageSpace(other,personal);prepareSyncTestHome(other);
  const options={authOrigin:'https://auth.example.test',accessToken:async()=>'alice'};
  sender=await runtimePersonalSync(targetHome,personal,()=>{},options);
  receiver=await runtimePersonalSync(other,personal,()=>{},options);
  await sender.sync.run();
  const ids=['projects','versions','todo_items','documents','ideas'];
  const selections=sender.sync.status().collections.map(item=>item.selection).filter(item=>ids.includes(item.collection_id));
  assert.deepEqual(selections.map(item=>item.collection_id).sort(),ids.sort());
  await sender.sync.save({...sender.sync.policy(),selections});
  await sender.sync.run();
  assert.equal(sender.sync.status().error,null);
  assert.equal(sender.sync.status().progress.failures,0);
  await receiver.sync.run();
  await receiver.withCatalog({homeDirectory:other},c=>{
    c.getProject(copiedId);
    for(const plugin_id of ['pages','todo','lingguang'])c.addProjectPlugin({project_id:copiedId,plugin_id,actor_id:'alice'});
  });
  await receiver.openProjects();await receiver.sync.run();
  assert.equal(receiver.sync.status().error,null);
  assert.equal(receiver.sync.status().progress.failures,0);
  const remotePages=openPagesStore(other,copiedId),remoteTodos=openTodoSyncStore(other,copiedId),remoteNotes=openLingguangStore(other,copiedId);
  try{
    const doc=remotePages.get(remotePages.list()[0].id);
    assert.match(JSON.stringify(doc.body),/Keep this full body/);
    assert.notEqual(doc.artifact_id,pinnedId);
    const database=await receiver.withCatalog({homeDirectory:other},catalog=>catalog.getProject(copiedId).database_path);
    const remoteStore=new LocalProjectDatabase(database);
    try{
      const pin=openProjectVersionStores(remoteStore).artifacts.query.listArtifacts(copiedId).find(row=>row.artifact_id===doc.artifact_id);
      assert.equal(pin.version,1);
      assert.equal(pin.origin.subject.id,doc.id);
      assert.equal(pin.metadata.page_id,doc.id);
      assert.equal(pin.payload.page_id,doc.id);
      assert.match(JSON.stringify(pin.payload.body),/Keep this full body/);
    }finally{remoteStore.close();}
    assert.equal(remoteTodos.list(access)[0].notes,'Complete local notes');
    assert.equal(remoteNotes.get(remoteNotes.list()[0].id).body,'Thought preserved');
    assert.deepEqual(readFileSync(artifactOriginalPath(other,copiedId,original.sha256)),bytes);
  }finally{remotePages.close();remoteTodos.close();remoteNotes.close();}
});
