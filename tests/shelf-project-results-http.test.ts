import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { watchPluginManifests, LocalProjectDatabase, openProjectVersionStores, recordProjectEnabledConsentAtHome, releaseProjectPlugins } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { keepCodingReport } from "./fixtures/coding-kept-report.js";
import { pinnedArtifact, withBody } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { keepLibraryVersion, type LibraryVersionInput } from "./fixtures/library-versions.js";
import { homePermissionServiceNow } from "../apps/local-host/dist/home-side.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { openTestShelfStore } from "./shelf-direct-actions.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { pageText } from './fixtures/page-text.js';

test("SCC-03: Shelf lists and receives a genuine fixed Coding report, preserves edited copies on retry and saves the copy into project knowledge", async t => {
  const home = mkdtempSync(join(tmpdir(), "shelf-results-"));
  const catalogStore=await openMolisWorkProjectCatalog({homeDirectory:home});
  const project=await catalogStore.createProject({display_name:'成果回流验证',actor_id:'web-user'});
  catalogStore.addProjectPlugin({project_id:project.project_id,plugin_id:builtinPluginUuid('coding'),actor_id:'web-user'});
  assert.throws(()=>catalogStore.addProjectPlugin({project_id:project.project_id,plugin_id:'artifacts',actor_id:'web-user'}),
    (error:unknown)=>error instanceof Error && 'code' in error && error.code==='catalog.plugin_not_found');catalogStore.close();
  // The person turned Coding on (batch 113 P3): its vcs:run is agreed as that enable records it, which writing the catalog directly does
  // not, or Coding does not start.
  await recordProjectEnabledConsentAtHome(home, project.project_id, [builtinPluginUuid("coding")]);
  const databasePath=project.database_path,projectId=project.project_id,prefix='/projects/'+project.project_id;
  const store = new LocalProjectDatabase(databasePath), app = new GoalProjectApplication(store), library = openProjectVersionStores(store);
  await codingSessions(home, projectId).create(noEffect, { project_id: projectId, session_id: "app", title: "下一轮", runtime_id: "prologue", at: new Date().toISOString() });
  const token = 'shelf-result-test-control-token-123456789';
  let server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address=server.address(); assert.ok(address && typeof address!=='string'); let origin=`http://127.0.0.1:${address.port}`;
  t.after(async()=>{ await new Promise<void>(resolve=>server.close(()=>resolve())); await releaseProjectPlugins(store,projectId); store.close(); rmSync(home,{recursive:true,force:true}); });
  const request=async(path:string,body?:unknown,authorized=true)=>{const response=await fetch(origin+prefix+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{origin,'content-type':'application/json','x-molis-work-idempotency-key':randomUUID(),...(authorized?{'x-molis-work-control-token':token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,body:await response.json()};};
  // A request the artifact and output services refuse is the caller's mistake: 400, and the body names the owner's code (the route answers by kind, not by message).
  const refused=(response:{status:number;body:{code?:string}},code:string)=>assert.deepEqual([response.status,response.body.code],[400,code],JSON.stringify(response.body));
  const body='## 完整原文\r\n含 ``` 与 <script>，不重新请求模型。\n最后一行🌲';
  // Coding starts on its first use (its report list), then keeps the report as it does when the person saves one.
  assert.equal((await request('/api/plugins/'+builtinPluginUuid('coding')+'/reports')).status,200);
  // The 成果库 indexes what Coding keeps, with Coding's declaration installed as the Host has it.
  const indexed={commands:{registerVersion:(record:Parameters<typeof library.artifacts.commands.registerVersion>[0])=>{
    const release=installProducers(store.db,{plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',artifact_types:['coding.report.v1']});
    try { return library.artifacts.commands.registerVersion(record); } finally { release(); }
  }}};
  const reportTitle = "Q3 / Q4 ・ " + "進捗".repeat(48);
  const original=await keepCodingReport(home,projectId,()=>homePermissionServiceNow(home),{session_id:'session-original',run_id:'run-original',title:reportTitle,body_markdown:body},{library:indexed});
  // Rows of Coding's report type whose body the 成果库 keeps itself (batch 111-3b), as no current writer makes them: listed, but Coding reads
  // only the reports it keeps itself.
  const line={artifact_id:'coding-report:session-original:run-original',version:1};
  const payload={title:'已固定的原报告',run_id:'run-original',source:{session_id:'session-original'},body_markdown:body};
  const input={...pinnedArtifact('已固定的原报告'),project_id:projectId,actor_id:'web-user',...line,artifact_type_id:'coding.report.v1',schema_version:1,
    producer:{plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8'},payload};
  const seedCoding = async (record: LibraryVersionInput) => {
    const release = installProducers(store.db, { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", artifact_types: ["coding.report.v1"] });
    try { return (await keepLibraryVersion(home, library.artifacts, record)).artifact; } finally { release(); }
  };
  const reference={version_uuid:original.version_uuid};
  const shelf=openTestShelfStore(home);
  const base='/api/platform/shelf',path=base+'/project-result';
  const read=()=>request(path+'?version_uuid='+reference.version_uuid);
  const catalog=await request(base+'/project-results'); assert.equal(catalog.status,200,JSON.stringify(catalog.body)); assert.equal(catalog.body.results.length,1);
  // The first plugin request starts the Home instance, which places the first-run sample (D6): count the shelf after that.
  const before=(await shelf.snapshot()).materials.length;
  const preview=await read(); assert.equal(preview.status,200); assert.ok(preview.body.text.endsWith(body));
  const noCopy: PluginManifest = { ...codingManifest, artifacts: { ...codingManifest.artifacts,
    produces: codingManifest.artifacts.produces.map(({ copy_out: _mark, ...type }) => type) } };
  const watch = (id: string, manifest: PluginManifest) => watchPluginManifests({
    alive: () => true, knownPluginIds: () => [manifest.plugin_uuid], effectiveManifests: () => [manifest],
  }, id, home);
  for (const [current, other] of [[noCopy, codingManifest], [codingManifest, noCopy]] as const) {
    await t.test(`only this project's declaration decides whether the report can leave it (allowed: ${current === codingManifest})`, async () => {
      const here = watch(projectId, current), elsewhere = watch(randomUUID(), other);
      try {
        const choices = await request(base + '/project-results'), selected = await read();
        assert.equal(choices.status, 200);
        assert.deepEqual([choices.body.results.length, selected.status], current === codingManifest ? [1, 200] : [0, 400]);
      } finally { elsewhere(); here(); }
    });
  }
  assert.equal((await read()).status, 200);
  // 113 BM-59..67: the copy is the producer's document as handed over; Shelf writes no heading or disclaimer of its own into it.
  assert.doesNotMatch(preview.body.text,/Shelf/u);
  assert.equal((await shelf.snapshot()).materials.length,before,'reading candidates does not admit copies');
  const confirmation={reference,expected_fingerprint:preview.body.fingerprint,text:'forged body',source:{version_uuid:randomUUID()}};
  assert.equal((await request(path,confirmation,false)).status,403);
  // W3-02-F-INTEGRATION: the owner's stale fingerprint is conflict (409), while other invalid requests remain 400.
  const stale = await request(path,{...confirmation,expected_fingerprint:'stale'});
  assert.deepEqual([stale.status,stale.body.code],[409,'shelf.conflict'],JSON.stringify(stale.body));
  const received=await request(path,confirmation); assert.equal(received.status,200,JSON.stringify(received.body));
  const item=received.body.item; assert.deepEqual(item.artifact_source.reference,reference);
  assert.equal(preview.body.title, reportTitle);
  assert.equal(item.name, reportTitle + ".md");
  assert.equal(shelf.readFile(item.item_id).bytes.toString('utf8'),preview.body.text);
  assert.equal((await request(path,confirmation)).body.item.item_id,item.item_id); assert.equal((await shelf.snapshot()).materials.length,before+1);
  const itemPath=base+'/items/'+encodeURIComponent(item.item_id);
  const originalCopy=await fetch(origin+prefix+itemPath+'/file');assert.equal(originalCopy.status,200);
  const originalBytes=Buffer.from(await originalCopy.arrayBuffer());assert.equal(originalBytes.toString('utf8'),preview.body.text);
  const etag=originalCopy.headers.get('etag');assert.equal(etag,'"'+createHash('sha256').update(originalBytes).digest('hex')+'"');
  const contentHash=etag.slice(1,-1);
  const edit=await request(itemPath+'/edit',{text:'第一次修改副本',expected_content_hash:contentHash});assert.equal(edit.status,200,JSON.stringify(edit.body));
  // P1-06: single-user local edit succeeds with a stale or omitted expected_content_hash.
  const staleEdit=await request(itemPath+'/edit',{text:'只改 Shelf 副本，来源保持。',expected_content_hash:contentHash});
  assert.equal(staleEdit.status,200,JSON.stringify(staleEdit.body));
  assert.equal((await request(path,confirmation)).body.item.item_id,item.item_id);
  assert.equal(shelf.readFile(item.item_id).bytes.toString('utf8'),'只改 Shelf 副本，来源保持。');
  const materialPath=itemPath+'/project-material';
  const material=await request(materialPath); assert.equal(material.status,200);
  assert.deepEqual(material.body.payload.source.artifact.reference,reference);
  // Saved into the project's knowledge as an imported document with the edited copy's text (specs/project-knowledge §9).
  const published=await request(materialPath,{expected_fingerprint:material.body.fingerprint}); assert.equal(published.status,200,JSON.stringify(published.body));
  const saved=library.artifacts.query.getArtifactVersion(projectId,published.body.reference)!;
  // The 成果库 keeps the import's body itself (batch 111-3b): the row is a reference to it.
  assert.equal(saved.artifact_type_id,'io.molis.work.document'); assert.ok(JSON.stringify(withBody(home,saved).payload).includes('只改 Shelf 副本，来源保持。'));
  const restarted=openTestShelfStore(home); assert.deepEqual(restarted.readFile(item.item_id).item.artifact_source,item.artifact_source);
  await shelf.hide(item.item_id); assert.equal((await request(path,confirmation)).body.item.item_id,item.item_id); assert.equal((await shelf.snapshot()).materials.find(i=>i.item_id===item.item_id)?.hidden,false);
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  server=createMolisWorkWebServer({ homeDirectory: home, controlToken: token });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const nextAddress=server.address();assert.ok(nextAddress && typeof nextAddress!=='string');origin=`http://127.0.0.1:${nextAddress.port}`;
  const retried=await request(path,confirmation);assert.equal(retried.status,200,JSON.stringify(retried.body));
  assert.equal(retried.body.item.item_id,item.item_id,'host restart does not duplicate the import');
  assert.equal(shelf.readFile(item.item_id).bytes.toString('utf8'),'只改 Shelf 副本，来源保持。');
  assert.equal(library.artifacts.query.getArtifactVersion(projectId,reference)?.version_uuid,original.version_uuid);
  const forged=await seedCoding({...input,artifact_id:'coding-report:forged:run-original'});
  const second=await seedCoding({...input,version:2});
  // The list opens no body: every consumable version of a producer that declares a document role is offered, and one that will not read is refused when it is previewed.
  assert.deepEqual((await request(base+'/project-results')).body.results.map((row:{reference:{version_uuid:string}})=>row.reference.version_uuid).sort(),
    [original.version_uuid,second.version_uuid,forged.version_uuid].sort());
  refused(await request(path+'?version_uuid='+second.version_uuid),'coding.shelf_material_invalid');
  refused(await request(path+'?version_uuid='+randomUUID()),'shelf.unavailable');
  app.initializeBoard({project_id:'foreign',actor_id:'web-user',idempotency_key:'other'});
  const foreign={...input,project_id:'foreign',artifact_id:'coding-report:foreign:run-original',payload:{...payload,source:{session_id:'foreign'}}};
  const foreignVersion=await seedCoding(foreign);
  refused(await request(path+'?version_uuid='+foreignVersion.version_uuid),'shelf.unavailable');
  // A version the 成果库 stores itself, which it marks unavailable on its own say (one Coding keeps is as available as Coding says it is).
  const unavailable={...input,artifact_id:'coding-report:unavailable:run-original',payload:{...payload,source:{session_id:'unavailable'}}};
  const unavailableVersion=await seedCoding(unavailable);
  refused(await request(path+'?version_uuid='+unavailableVersion.version_uuid),'coding.shelf_material_invalid');
  library.artifacts.commands.markUnavailable({project_id:projectId,actor_id:'web-user',version_uuid:unavailableVersion.version_uuid,reason:'原正文失效'});
  // The artifact owner refuses an unavailable version with its own code (W3-02-I25) before the producer is asked or the fingerprint compared,
  // and Shelf passes it on as the owner's.
  const unavailableRefusal=await request(path,{reference:{version_uuid:unavailableVersion.version_uuid},expected_fingerprint:preview.body.fingerprint});
  refused(unavailableRefusal,'artifacts.plugin_incompatible');
  assert.equal(unavailableRefusal.body.error,pageText('zh')('workbench.artifacts.error.version-unavailable'),'the person is told in the artifact owner\'s words, not the reason token');
  assert.equal((await shelf.snapshot()).materials.length,before+1);
  library.artifacts.commands.archiveVersion({project_id:projectId,actor_id:'web-user',...reference});
  refused(await read(),'artifacts.plugin_incompatible'); refused(await request(path,confirmation),'artifacts.plugin_incompatible');
  // Archiving version 1 takes only that row off the list; the other consumable rows stay offered.
  assert.deepEqual((await request(base+'/project-results')).body.results.map((row:{reference:{version_uuid:string}})=>row.reference.version_uuid).sort(),
    [second.version_uuid,forged.version_uuid].sort());
  assert.equal(shelf.readFile(item.item_id).bytes.toString('utf8'),'只改 Shelf 副本，来源保持。','source archival does not rewrite the independent copy');
});
