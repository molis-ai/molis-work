import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace,teamStorageSpace} from '@molis-ai/molis-work-storage';
import {openMolisWorkProjectCatalog,withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {bindPersonalSpaceAuthority,executeLocalProjectsCopy,handleProjectRecycleHttp,listCopyableLocalProjects,molisWorkHostProjectReference,MolisWorkLocalHost,openProjectVersionStores,previewLocalProjectsCopy,projectCopyContent,ProjectDeletionService,LocalProjectDatabase,type LocalProjectsCopyContext} from '@molis-ai/molis-work-app-local-host';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import {bindActionClient} from '@molis-ai/molis-work-contracts/platform/actions';
import {ArtifactsModule,artifactOriginalPath,storeArtifactOriginal} from '@molis-ai/molis-work-module-artifacts';
import {openLingguangStore,openPagesStore,openTodoSyncStore} from './fixtures/plugin-sync-stores.js';
import {prepareSyncTestHome} from './fixtures/runtime-personal-sync.js';
import {partitionLibraryFile} from './fixtures/plugin-home-stores.js';
import {pagesActions,PAGES_PLUGIN_ID,PAGES_SUBJECT_KIND} from '@molis-ai/molis-work-plugin-pages';
import {LINGGUANG_PLUGIN_ID} from '@molis-ai/molis-work-plugin-lingguang';

test('PCSYNC-OPT-15 foundation: copies project structure offline, rejects account changes, and replays without touching source files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'molis-opt15-copy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const localHome = join(root, 'local'), personalHome = join(root, 'personal');
  ensureStorageSpace(localHome);
  const personal = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(personalHome, personal);

  const p1 = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.createProject({ display_name: '本地项目一', actor_id: 'local-user' }));
  const p2 = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.createProject({ display_name: '本地项目二', actor_id: 'local-user' }));
  const p3 = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.createProject({ display_name: '未选项目三', actor_id: 'local-user' }));
  const sourceSnapshot1 = readFileSync(p1.database_path);
  const sourceSnapshot2 = readFileSync(p2.database_path);

  let active = true;
  const ctx = {
    sourceHome: localHome,
    targetHome: personalHome,
    targetSpaceId: personal.spaceId,
    actorId: 'alice',
    sourceWithCatalog: withMolisWorkProjectCatalog,
    targetWithCatalog: withMolisWorkProjectCatalog,
    authorize() { if (!active) throw new Error('ACCOUNT_SWITCHED'); },
  };

  const listed = await listCopyableLocalProjects(localHome, withMolisWorkProjectCatalog, ctx.authorize);
  assert.deepEqual(listed.map(p => p.project_id).sort(), [p1.project_id, p2.project_id, p3.project_id].sort());

  const preview = await previewLocalProjectsCopy(ctx, [p1.project_id, p2.project_id]);
  assert.equal(preview.targetSpaceId, personal.spaceId);
  assert.equal(preview.projects.length, 2);
  assert.equal(preview.preview.assetCount, 2);
  assert.ok(preview.preview.savedBytes > 0);
  assert.deepEqual(preview.preview.blockers, []);

  // Account switch rejects stale copy execution before touching target
  active = false;
  await assert.rejects(() => executeLocalProjectsCopy(ctx, { projectIds: [p1.project_id, p2.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-copy-1' }), /ACCOUNT_SWITCHED/);
  active = true;

  // Execute offline (no network/sync service needed)
  const first = await executeLocalProjectsCopy(ctx, { projectIds: [p1.project_id, p2.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-copy-1' });
  assert.equal(first.status, 'local_ready_pending_sync');
  assert.equal(first.receipt.state, 'complete');
  assert.equal(first.receipt.plan.projects.length, 2);
  for (const mapping of first.receipt.plan.projects) {
    assert.notEqual(mapping.targetId, mapping.sourceId, 'copied projects receive independent target identities');
  }

  // Idempotent retry with same operationId returns exact same receipt without duplicating projects
  const replay = await executeLocalProjectsCopy(ctx, { projectIds: [p1.project_id, p2.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-copy-1' });
  assert.deepEqual(replay.receipt.plan.projects, first.receipt.plan.projects);

  await withMolisWorkProjectCatalog({ homeDirectory: personalHome }, c => {
    const targetProjects = c.listProjects().filter(p => p.project_id !== 'personal');
    assert.equal(targetProjects.length, 2, 'only the two selected projects were published; retry created no duplicates');
    assert.deepEqual(targetProjects.map(p => p.display_name).sort(), ['本地项目一', '本地项目二']);
  });

  // Original local projects and their database bytes remain untouched
  assert.deepEqual(readFileSync(p1.database_path), sourceSnapshot1);
  assert.deepEqual(readFileSync(p2.database_path), sourceSnapshot2);
});

test('PCSYNC-OPT-15 S-122: atomic hidden staging never exposes partial copies, reconciles exact plugin list, and recovers on retry', async t => {
  const root = mkdtempSync(join(tmpdir(), 'molis-opt15-atomic-stage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const localHome = join(root, 'local');
  const personalHome = join(root, 'personal');
  ensureStorageSpace(localHome);
  const personal = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(personalHome, personal);

  // Create a local project, remove the default-enabled plugin (`schedule`), and add an optional plugin (`goals`).
  const sourceProject = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, async c => {
    const p = await c.createProject({ display_name: '精确插件清单项目', actor_id: 'local-user' });
    c.removeProjectPlugin({ project_id: p.project_id, plugin_id: 'schedule', actor_id: 'local-user' });
    c.addProjectPlugin({ project_id: p.project_id, plugin_id: 'goals', actor_id: 'local-user' });
    return p;
  });
  const expectedPlugins = await withMolisWorkProjectCatalog({ homeDirectory: localHome }, c => c.listProjectPlugins(sourceProject.project_id));
  assert.equal(expectedPlugins.includes('schedule'), false);
  assert.equal(expectedPlugins.includes('goals'), true);

  let failOnce = true;
  const ctx: LocalProjectsCopyContext = {
    sourceHome: localHome,
    targetHome: personalHome,
    targetSpaceId: personal.spaceId,
    actorId: 'alice',
    sourceWithCatalog: withMolisWorkProjectCatalog,
    targetWithCatalog: withMolisWorkProjectCatalog,
    async extraSources() {
      const owner = {
        kinds: Object.freeze(['fb185d28-6996-4d55-9447-a661a2655d5f:item']),
        read: () => null,
        snapshot: (projectId: string) => [{ key: JSON.stringify([projectId, 'item']), value: { ok: true } }],
        references: () => [],
        fork: (asset: { key: string; value: unknown }, identity: { targetProjectId: string | null }) => ({ key: JSON.stringify([identity.targetProjectId, 'item']), value: asset.value }),
        apply() {
          if (failOnce) {
            failOnce = false;
            throw new Error('INTERRUPTED_DURING_STAGE');
          }
        },
      };
      return { sources: [{ ownerId: 'fb185d28-6996-4d55-9447-a661a2655d5f', owner }], close() {} };
    },
    extraTarget(ownerId: string) {
      if (ownerId !== 'fb185d28-6996-4d55-9447-a661a2655d5f') return null;
      return {
        owner: {
          kinds: Object.freeze(['fb185d28-6996-4d55-9447-a661a2655d5f:item']),
          read: () => null,
          snapshot: () => [],
          references: () => [],
          fork: (asset: { key: string; value: unknown }) => asset,
          apply() {
            if (failOnce) {
              failOnce = false;
              throw new Error('INTERRUPTED_DURING_STAGE');
            }
          },
        },
        close() {},
      };
    },
    authorize() {},
  };

  const preview = await previewLocalProjectsCopy(ctx, [sourceProject.project_id]);
  // First attempt fails after staging: staged target project MUST remain hidden (never in listProjects()).
  await assert.rejects(
    () => executeLocalProjectsCopy(ctx, { projectIds: [sourceProject.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-atomic-stage' }),
    /INTERRUPTED_DURING_STAGE/,
  );
  let stagedTargetId = '';
  let stagedState = '';
  await withMolisWorkProjectCatalog({ homeDirectory: personalHome }, c => {
    const visible = c.listProjects().filter(p => p.project_id !== 'personal');
    assert.equal(visible.length, 0, 'S-122 interrupted copy never exposes a partial project in listProjects()');
    const recycled = c.recycle.list();
    assert.equal(recycled.length, 1, 'staged project stays hidden in recycle state');
    stagedTargetId = recycled[0]!.project_id;
    stagedState = recycled[0]!.state;
  });

  // P2-7: interrupted hidden staged copy must NOT appear in GET /api/settings/projects/recycle
  // and must be rejected on GET/POST /api/settings/projects/:id/recycle and changeRecycled with 409 actions.conflict.
  const recyclePorts = { isPanelAlive: () => false, isProjectBusy: () => false, async releaseProject() {} };
  const recycleServer = createServer((req, res) => {
    void handleProjectRecycleHttp(req, res, new URL(req.url!, 'http://127.0.0.1'), personalHome, withMolisWorkProjectCatalog, recyclePorts)
      .then(handled => { if (!handled) { res.statusCode = 404; res.end(); } });
  });
  await new Promise<void>(resolve => recycleServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => recycleServer.close(() => resolve())));
  const recycleOrigin = `http://127.0.0.1:${(recycleServer.address() as { port: number }).port}`;

  const listWhileStaged = await fetch(`${recycleOrigin}/api/settings/projects/recycle`);
  assert.equal(listWhileStaged.status, 200);
  assert.deepEqual((await listWhileStaged.json()).items, [], 'P2-7: recycle bin list omits unfinished staged copy projects');

  const inspectWhileStaged = await fetch(`${recycleOrigin}/api/settings/projects/${encodeURIComponent(stagedTargetId)}/recycle`);
  assert.equal(inspectWhileStaged.status, 409);
  assert.equal((await inspectWhileStaged.json()).code, 'actions.conflict');

  const restoreWhileStaged = await fetch(`${recycleOrigin}/api/settings/projects/${encodeURIComponent(stagedTargetId)}/recycle`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recycled: false, confirmed: true, expected_state: stagedState, operation_id: 'manual-premature-restore' }),
  });
  assert.equal(restoreWhileStaged.status, 409);
  assert.equal((await restoreWhileStaged.json()).code, 'actions.conflict');

  await assert.rejects(
    new ProjectDeletionService(withMolisWorkProjectCatalog, recyclePorts).changeRecycled(personalHome, {
      project_id: stagedTargetId, actor_id: 'alice', operation_id: 'direct-premature-restore', expected_state: stagedState, recycled: false, confirmed: true,
    }, () => {}),
    { code: 'actions.conflict' },
  );

  // Idempotent retry completes, reconciles exact plugin membership, and publishes atomically.
  const finished = await executeLocalProjectsCopy(ctx, { projectIds: [sourceProject.project_id], fingerprint: preview.preview.fingerprint, operationId: 'op-atomic-stage' });
  assert.equal(finished.receipt.state, 'complete');
  await withMolisWorkProjectCatalog({ homeDirectory: personalHome }, c => {
    const visible = c.listProjects().filter(p => p.project_id !== 'personal');
    assert.equal(visible.length, 1);
    const copiedId = visible[0]!.project_id;
    assert.deepEqual(c.listProjectPlugins(copiedId), expectedPlugins, 'copied project matches source plugins exactly without excess defaults');
  });

  // Once published, the copied project is visible in the recycle settings endpoint normally.
  const listAfterPublish = await fetch(`${recycleOrigin}/api/settings/projects/recycle`);
  assert.equal(listAfterPublish.status, 200);
  const afterItems = (await listAfterPublish.json()).items as Array<{ project_id: string; recycled: boolean }>;
  assert.ok(afterItems.some(item => item.project_id === stagedTargetId && item.recycled === false));
});


for (const team of [false,true]) test((team?'T5 personal to team':'SYNC-GAP-01')+' passive copy keeps the published document history, Todo, notes, and an Artifact original with independent IDs',async t=>{
  const root=mkdtempSync(join(tmpdir(),'molis-portable-project-copy-'));
  const sourceHome=join(root,'local'),targetHome=join(root,'personal');
  const user=personalStorageSpace('https://auth.example.test','work','alice');
  const personal=team?teamStorageSpace(user.issuer!,user.applicationId!,'team'):user;
  ensureStorageSpace(sourceHome,team?user:undefined);ensureStorageSpace(targetHome,personal);
  const releaseSource=team?bindPersonalSpaceAuthority(sourceHome,user.spaceId,()=>{}):()=>{};
  t.after(releaseSource);
  prepareSyncTestHome(sourceHome);prepareSyncTestHome(targetHome);
  const release=bindPersonalSpaceAuthority(targetHome,personal.spaceId,()=>{});
  const source=new MolisWorkLocalHost({homeDirectory:sourceHome,completeText:null});
  const target=new MolisWorkLocalHost({homeDirectory:targetHome,completeText:null});
  t.after(async()=>{try{await source.close();await target.close();}finally{release();rmSync(root,{recursive:true,force:true});}});
  const sourceAccess=source.ensureWebCatalog(sourceHome,openMolisWorkProjectCatalog),targetAccess=target.ensureWebCatalog(targetHome,openMolisWorkProjectCatalog);
  const sourceWithCatalog=source.configurePersonalPlanning(sourceHome,sourceAccess.withCatalog);
  const targetWithCatalog=target.configurePersonalPlanning(targetHome,targetAccess.withCatalog);
  const create=(homeDirectory:string,run:typeof sourceWithCatalog,title:string)=>run({homeDirectory},async catalog=>{
    const project=await catalog.createProject({display_name:title,actor_id:'alice'});
    for(const plugin_id of ['pages','todo','lingguang'] as const){
      if(!catalog.listProjectPlugins(project.project_id).includes(plugin_id))await catalog.addProjectPlugin({project_id:project.project_id,plugin_id,actor_id:'alice'});
    }
    return project;
  });
  const project=await create(sourceHome,sourceWithCatalog,'Authorized source');
  const targetSetup=await create(targetHome,targetWithCatalog,'Already installed tools');
  const excluded=await create(sourceHome,sourceWithCatalog,'Not selected');
  for(const [host,row] of [[source,project],[target,targetSetup]] as const){
    const reference=molisWorkHostProjectReference({projectId:row.project_id,databasePath:row.database_path});
    await host.withProject(reference,()=>undefined,{activatePlugins:true});
    await host.closeProject(reference);
  }
  const projectId=project.project_id;
  const pages=openPagesStore(sourceHome,projectId),todos=openTodoSyncStore(sourceHome,projectId),notes=openLingguangStore(sourceHome,projectId);
  const access={actor:'user',actorId:'alice'} as const;
  const folder=pages.createFolder({title:'Portable folder'});
  const page=pages.create({title:'Portable document',folder_id:folder.id,body:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Keep this full body'}]}]}});
  const todo=todos.create({title:'Portable todo',notes:'Complete local notes'},access).item;
  const note=notes.create({title:'Portable spark',body:'Thought preserved'});
  pages.close();todos.close();notes.close();
  const sourceRef=molisWorkHostProjectReference({projectId,databasePath:project.database_path});
  const sourceCaller=await source.localPersonContext(sourceRef);
  const sourceActions=bindActionClient(source.actionClient(sourceRef),()=>sourceCaller);
  const sourcePin=(await sourceActions.invoke(pagesActions.promote,{id:page.id})).artifact;
  assert.equal(sourcePin.version,1);
  const sourceVersion=await source.withProject(sourceRef,({artifacts})=>artifacts.query.getArtifactVersion(projectId,sourcePin));
  assert.ok(sourceVersion?.payload&&typeof sourceVersion.payload==='object'&&!Array.isArray(sourceVersion.payload));
  await sourceActions.invoke(pagesActions.update,{id:page.id,markdown:'Retain the unpublished draft too'});
  await source.closeProject(sourceRef);
  const another=openPagesStore(sourceHome,excluded.project_id);another.create({title:'Exclude this content'});another.close();
  const originalFile=join(root,'approved-original.bin'),bytes=Buffer.alloc(5*1024*1024+17,91);
  writeFileSync(originalFile,bytes);
  const original=await storeArtifactOriginal(sourceHome,projectId,originalFile);
  const store=new LocalProjectDatabase(project.database_path);
  try{
    const owner=new ArtifactsModule({db:store.db,appendEvent:store.appendEvent.bind(store),eventCursor:store.eventCursor.bind(store)});
    owner.commands.registerVersion({project_id:projectId,artifact_id:'original-artifact',version:1,actor_id:'alice',
      artifact_type_id:IMPORTED_DOCUMENT_TYPE,schema_version:1,origin:{kind:'imported',file_name:'original.bin'},title:'Imported original',media_type:'application/octet-stream',
      producer:{plugin_id:'c12b8e72-eaf4-48a7-9f77-6407e2a7b45a',plugin_version:'1.0.0',binding_signature:'synthetic'},
      content:{kind:'inline',payload:{original_file:{filename:'original.bin',mime:'application/octet-stream',...original},...(team?{api_key:'PRIVATE_CONTENT_MARKER'}:{})}},
    });
  }finally{store.close();}
  const pageFile=partitionLibraryFile(sourceHome,projectId,PAGES_PLUGIN_ID);
  const originalDatabase=readFileSync(pageFile);
  const ctx:LocalProjectsCopyContext={sourceHome,targetHome,targetSpaceId:personal.spaceId,actorId:'alice',sourceWithCatalog,targetWithCatalog,
    ...(team?{team:{id:'team',sourceSpaceId:user.spaceId,admit:async()=>({usedBytes:0,limitBytes:100000000})}}:{}),
    ...projectCopyContent({sourceHome,targetHome,targetSpaceId:personal.spaceId,personalSourceSpaceId:team?user.spaceId:undefined,sourceWithCatalog,targetCatalog:targetAccess.read}),
    quota:async()=>({usedBytes:1,limitBytes:1}),authorize(){},
  };
  const preview=await previewLocalProjectsCopy(ctx,[projectId]);
  assert.deepEqual(preview.preview.blockers,[]);
  assert.equal(preview.preview.attachmentBytes,bytes.length);
  assert.equal(preview.quota?.exceedsAvailable,!team);
  assert.ok(preview.projects[0]!.content.some(row=>row.ownerId===PAGES_PLUGIN_ID&&row.objectCount===2));
  assert.ok(preview.projects[0]!.content.some(row=>row.ownerId===LINGGUANG_PLUGIN_ID&&row.objectCount===1),'preview enumerates saved notes from an inactive source');
  const request={projectIds:[projectId],fingerprint:preview.preview.fingerprint,operationId:'verified-copy'};
  const outcome=await executeLocalProjectsCopy(ctx,request);
  const copiedId=outcome.receipt.plan.projects[0]!.targetId;
  assert.notEqual(copiedId,projectId);
  assert.deepEqual(readFileSync(pageFile),originalDatabase);
  if(team){
    const catalogDb=new DatabaseSync(join(targetHome,'projects','catalog.db'),{readOnly:true});
    try{
      assert.ok(catalogDb.prepare('SELECT 1 FROM project_catalog_replica_changes WHERE key=?').get(copiedId),'team sync sees the new catalog ID');
      assert.equal(catalogDb.prepare('SELECT 1 FROM project_catalog_replica_changes WHERE key=?').get(projectId),undefined);
      assert.equal(catalogDb.prepare('SELECT 1 FROM project_catalog_replica_heads WHERE key=?').get(copiedId),undefined,'fresh base for the first upload');
    }finally{catalogDb.close();}
  }
  const copiedPages=openPagesStore(targetHome,copiedId),copiedTodos=openTodoSyncStore(targetHome,copiedId),copiedNotes=openLingguangStore(targetHome,copiedId);
  let copiedPageId:string,copiedArtifactId:string;
  try{
    const document=copiedPages.list()[0]!,copiedFolder=copiedPages.listFolders()[0]!;
    copiedPageId=document.id;copiedArtifactId=document.artifact_id;
    assert.notEqual(document.id,page.id);
    assert.notEqual(copiedFolder.id,folder.id);
    assert.equal(document.folder_id,copiedFolder.id);
    assert.match(JSON.stringify(copiedPages.get(document.id).body),/Retain the unpublished draft too/);
    assert.equal(document.artifact_version,1);
    assert.ok(copiedArtifactId);
    assert.notEqual(copiedArtifactId,sourcePin.artifact_id);
    assert.equal(copiedPages.list().length,1);
    assert.equal(copiedTodos.list(access)[0]?.notes,'Complete local notes');
    assert.notEqual(copiedTodos.list(access)[0]?.id,todo.id);
    assert.notEqual(copiedNotes.list()[0]?.id,note.id);
    assert.equal(copiedNotes.get(copiedNotes.list()[0]!.id).body,'Thought preserved');
  }finally{copiedPages.close();copiedTodos.close();copiedNotes.close();}
  const record=await targetWithCatalog({homeDirectory:targetHome},catalog=>catalog.getProject(copiedId));
  const targetStore=new LocalProjectDatabase(record.database_path);
  try{
    const artifacts=openProjectVersionStores(targetStore).artifacts.query;
    const items=artifacts.listArtifacts(copiedId),imported=items.find(item=>item.artifact_type_id===IMPORTED_DOCUMENT_TYPE);
    assert.equal(items.length,2);
    assert.ok(imported);
    assert.equal(imported.scope,team?'team_project':'personal');
    assert.notEqual(imported.artifact_id,'original-artifact');
    assert.match(JSON.stringify(imported.payload),new RegExp(original.sha256));
    assert.ok(!JSON.stringify(imported.payload).includes('PRIVATE_CONTENT_MARKER'));
    assert.deepEqual(readFileSync(artifactOriginalPath(targetHome,copiedId,original.sha256)),bytes);
    const fixed=artifacts.getArtifactVersion(copiedId,{artifact_id:copiedArtifactId,version:1});
    assert.ok(fixed&&fixed.origin.kind==='pinned');
    assert.equal(fixed.scope,team?'team_project':'personal');
    assert.deepEqual(fixed.origin.subject,{kind:PAGES_SUBJECT_KIND,id:copiedPageId});
    assert.deepEqual(fixed.payload,{...sourceVersion.payload,page_id:copiedPageId});
    assert.equal(fixed.metadata.page_id,copiedPageId);
    assert.notEqual(fixed.content_digest,sourceVersion.content_digest);
  }finally{targetStore.close();}
  const targetRef=molisWorkHostProjectReference({projectId:copiedId,databasePath:record.database_path});
  const targetCaller=await target.localPersonContext(targetRef);
  const targetActions=bindActionClient(target.actionClient(targetRef),()=>targetCaller);
  await targetActions.invoke(pagesActions.update,{id:copiedPageId,markdown:'Second published body'});
  const second=await targetActions.invoke(pagesActions.promote,{id:copiedPageId});
  assert.deepEqual(second.artifact,{artifact_id:copiedArtifactId,version:2});
  assert.equal(second.document.artifact_id,copiedArtifactId);
  const diff=await targetActions.invoke(pagesActions.artifactDiff,{id:copiedPageId,before_version:1,after_version:2});
  assert.deepEqual(diff.paragraphs.map(row=>[row.before_text,row.after_text]),[['Keep this full body','Second published body']]);
  await target.withProject(targetRef,({artifacts})=>{
    const versions=artifacts.query.listArtifactVersions(copiedId,copiedArtifactId);
    assert.deepEqual(versions.map(item=>item.version).sort(),[1,2]);
    assert.equal(versions.find(item=>item.version===2)?.supersedes_version,1);
    assert.equal(versions.find(item=>item.version===2)?.scope,team?'team_project':'personal');
  });
  const replay=await executeLocalProjectsCopy({...ctx,extraSources:async()=>{throw new Error('must not reread completed source');}},request);
  assert.deepEqual(replay,outcome);
});

test('SYNC-GAP-01 losing source authorization during target preparation leaves every project hidden',async t=>{
  const root=mkdtempSync(join(tmpdir(),'molis-revoked-project-copy-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const sourceHome=join(root,'local'),targetHome=join(root,'personal');
  ensureStorageSpace(sourceHome);
  const personal=ensureStorageSpace(targetHome,personalStorageSpace('https://auth.example.test','work','alice'));
  const projects=await withMolisWorkProjectCatalog({homeDirectory:sourceHome},async catalog=>[
    await catalog.createProject({display_name:'First hidden project',actor_id:'alice'}),
    await catalog.createProject({display_name:'Second hidden project',actor_id:'alice'}),
  ]);
  let granted=true,applies=0;
  const checkSource=()=>{if(!granted)throw new Error('SOURCE_GRANT_REVOKED');};
  const kind='fixture:note';
  const ctx:LocalProjectsCopyContext={sourceHome,targetHome,targetSpaceId:personal.spaceId,actorId:'alice',
    sourceWithCatalog:withMolisWorkProjectCatalog,targetWithCatalog:withMolisWorkProjectCatalog,authorize(){},
    async extraSources(){return {authorize:checkSource,close(){},sources:[{ownerId:'fixture',owner:{kinds:[kind],
      snapshot(projectId){checkSource();return [{key:projectId,value:{record:'confirmed note'}}];},read:()=>null,references:()=>[],
      fork(asset,identity){checkSource();return {...asset,key:identity.targetProjectId!};},apply(){throw new Error('source write');},
    }}]};},
    extraTarget(){return {close(){},owner:{kinds:[kind],read:()=>null,references:()=>[],snapshot:()=>[],fork:asset=>asset,
      async prepare(){await new Promise(resolve=>setImmediate(resolve));granted=false;},apply(){applies++;},
    }};},
  };
  const projectIds=projects.map(row=>row.project_id),preview=await previewLocalProjectsCopy(ctx,projectIds);
  await assert.rejects(executeLocalProjectsCopy(ctx,{projectIds,fingerprint:preview.preview.fingerprint,operationId:'revocation'}),/SOURCE_GRANT_REVOKED/);
  assert.equal(applies,0);
  const assertBothHidden=()=>withMolisWorkProjectCatalog({homeDirectory:targetHome},catalog=>{
    assert.deepEqual(catalog.listProjects(),[]);
    assert.equal(catalog.recycle.list().length,2);
    assert.ok(catalog.recycle.list().every(row=>catalog.recycle.isStagedCopy(row.project_id)));
  });
  await assertBothHidden();

  granted=true;
  let targetGranted=true,preparations=0;
  const lostTarget:LocalProjectsCopyContext={...ctx,
    extraTarget(ownerId,check,projectId){
      const target=ctx.extraTarget!(ownerId,check,projectId)!;
      return {...target,authorize(){if(!targetGranted)throw new Error('TARGET_GRANT_REVOKED');},owner:{...target.owner,
        async prepare(){await new Promise(resolve=>setImmediate(resolve));if(++preparations===2)targetGranted=false;},
      }};
    },
  };
  await assert.rejects(executeLocalProjectsCopy(lostTarget,{projectIds,fingerprint:preview.preview.fingerprint,operationId:'revocation'}),/TARGET_GRANT_REVOKED/);
  assert.equal(applies,1,'the first owner staged safely and the second was stopped after the await');
  await assertBothHidden();

  let publications=0;
  const interrupted:LocalProjectsCopyContext={...ctx,
    extraTarget(ownerId,check,projectId){
      const target=ctx.extraTarget!(ownerId,check,projectId)!;
      return {...target,owner:{...target.owner,prepare:undefined}};
    },
    targetWithCatalog(options,run){return withMolisWorkProjectCatalog(options,async catalog=>{
      const original=catalog.recycle.change;
      catalog.recycle.change=function(input,check){
        if(input.operation_id.startsWith('copy-publish:')&&++publications===2)throw new Error('SECOND_PUBLISH_INTERRUPTED');
        return original.call(this,input,check);
      };
      try{return await run(catalog);}finally{catalog.recycle.change=original;}
    });},
  };
  const request={projectIds,fingerprint:preview.preview.fingerprint,operationId:'revocation'};
  await assert.rejects(executeLocalProjectsCopy(interrupted,request),/SECOND_PUBLISH_INTERRUPTED/);
  assert.equal(publications,2);
  await assertBothHidden();
  const finished=await executeLocalProjectsCopy(interrupted,request);
  assert.equal(finished.receipt.state,'complete');
  await withMolisWorkProjectCatalog({homeDirectory:targetHome},catalog=>assert.equal(catalog.listProjects().length,2));
});

test('T5 team fork removes personal collections, credentials and opaque guidance references before target effects', async t=>{
  const root=mkdtempSync(join(tmpdir(),'team-copy-filter-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const sourceHome=join(root,'user'),targetHome=join(root,'team');
  const user=ensureStorageSpace(sourceHome,personalStorageSpace('https://auth.test','work','alice'));
  const team=ensureStorageSpace(targetHome,teamStorageSpace(user.issuer!,user.applicationId!,'t'));
  const project=await withMolisWorkProjectCatalog({homeDirectory:sourceHome},c=>c.createProject({display_name:'Project',actor_id:'alice'}));
  const privateFields=['directory_grants','local_directory_grants','api_key','credentials','appearance','prompt_overrides','blueprints','judgment_rules','person_settings','shelf','memory','external_sessions'];
  const contents={text:'Shared',nested:Object.fromEntries(privateFields.map(k=>[k,'PRIVATE_MARKER'])),source_refs_json:'["personal:PRIVATE_MARKER"]'};
  let copied:unknown,limit=0, revoked=false, reference=false;
  const ctx:LocalProjectsCopyContext={sourceHome,targetHome,targetSpaceId:team.spaceId,actorId:'alice',sourceWithCatalog:withMolisWorkProjectCatalog,targetWithCatalog:withMolisWorkProjectCatalog,
    team:{id:'t',sourceSpaceId:user.spaceId,admit:async()=>{if(revoked) throw new Error('TEAM_SEAT_REVOKED');return {usedBytes:0,limitBytes:limit};}},
    authorize(){},async extraSources(){
      return {sources:['safe','system.shelf','system.person_settings'].map(ownerId=>({ownerId,owner:{
        kinds:[ownerId+':data'],references:()=>reference?[{projectId:null,kind:'system.shelf:item',id:'private'}]:[],
        snapshot:()=>[{key:'record',value:contents}],read:()=>null,fork:asset=>asset,apply(){throw new Error('source write');},
      }})),close(){}};
    },
    extraTarget(id){assert.equal(id,'safe');return {close(){},owner:{kinds:['safe:data'],read:()=>null,snapshot:()=>[],references:()=>[],fork:a=>a,apply(a){copied=a.value;}}};},
  };
  const projectIds=[project.project_id],preview=await previewLocalProjectsCopy(ctx,projectIds);
  const input={projectIds,fingerprint:preview.preview.fingerprint,operationId:'copy'};
  await assert.rejects(executeLocalProjectsCopy(ctx,input),{code:'host.copy_space_invalid'});
  revoked=true;
  await assert.rejects(executeLocalProjectsCopy(ctx,input),/TEAM_SEAT_REVOKED/);
  assert.equal(copied,undefined);
  limit=1000000;revoked=false;reference=true;
  await assert.rejects(previewLocalProjectsCopy(ctx,projectIds),{code:'actions.forbidden'});
  reference=false;
  const result=await executeLocalProjectsCopy(ctx,input);
  assert.equal(result.receipt.plan.targetSpaceId,team.spaceId);
  assert.deepEqual(copied,{text:'Shared',nested:{},source_refs_json:'[]'});
  assert.ok(!JSON.stringify(result.receipt).includes('PRIVATE_MARKER'));
  assert.equal(contents.nested.credentials,'PRIVATE_MARKER');
  // An enabled plugin without a fork owner may be empty. Once it has saved rows an entire
  // project cannot be promised. Its data must not silently disappear from a successful fork.
  const sourceDb=new DatabaseSync(project.database_path);
  try{
    sourceDb.exec('CREATE TABLE IF NOT EXISTS schedule_plugin_reminders(id TEXT PRIMARY KEY,plugin_id TEXT NOT NULL,installation_id TEXT,record_json TEXT NOT NULL)');
    sourceDb.prepare('INSERT INTO schedule_plugin_reminders VALUES(?,?,?,?)').run('uncopied','fixture',null,'{}');
  } finally {sourceDb.close();}
  const incomplete=await previewLocalProjectsCopy(ctx,projectIds);
  assert.ok(incomplete.unsupportedPlugins.includes('schedule'));
  await assert.rejects(executeLocalProjectsCopy(ctx,{...input,operationId:'must-not-publish',fingerprint:incomplete.preview.fingerprint}),{code:'actions.unavailable'});
});
