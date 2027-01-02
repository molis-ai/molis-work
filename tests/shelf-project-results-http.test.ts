import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalProjectDatabase, openProjectVersionStores, recordProjectEnabledConsentAtHome, releaseProjectPlugins } from "@molis-ai/molis-work-app-local-host/testing";
import { IMPORTED_DOCUMENT_TYPE } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ShelfSnapshot } from "@molis-ai/molis-work-module-shelf/contract";
import { createExtractablePdf, openShelfService } from "@molis-ai/molis-work-module-shelf";
import { createShelfRouteHandlers, ShelfRouteJobRegistry, shelfStorePorts } from "@molis-ai/molis-work-module-shelf/surface";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { keepCodingReport } from "./fixtures/coding-kept-report.js";
import { pinnedArtifact, withBody } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";
import { keepLibraryVersion, type LibraryVersionInput } from "./fixtures/library-versions.js";
import { homePermissionServiceNow } from "../apps/local-host/dist/home-side.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { directShelfActions, openTestShelfFiles, openTestShelfStore, platformReads } from "./shelf-direct-actions.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { wordDocument } from "./fixtures/office-files.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { openTestHome } from "./fixtures/test-home.js";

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
  const original=await keepCodingReport(home,projectId,()=>homePermissionServiceNow(home),{session_id:'session-original',run_id:'run-original',title:'已固定的原报告',body_markdown:body},{library:indexed});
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

const SHELF_API = "/api/platform/shelf";
interface ShelfFeedbackReceipt { item?: { item_id: string }; original_registered?: boolean; code?: string; snapshot?: ShelfSnapshot }

/** The native transport adds no Fetch Metadata: it offers the selected file only in the protected header. */
function admitOriginal(env: { origin: string; token: string }, bytes: Buffer, original?: string) {
  const body = JSON.stringify({ filename: "chosen.pdf", mime: "application/pdf", bytes_base64: bytes.toString("base64"), original: true });
  return new Promise<{ status: number; body: ShelfFeedbackReceipt }>((resolve, reject) => {
    const url = new URL(SHELF_API + "/items", env.origin);
    const request = httpRequest(url, { method: "POST", headers: {
      origin: env.origin, "content-type": "application/json", "content-length": Buffer.byteLength(body),
      "x-molis-work-control-token": env.token, "x-molis-work-idempotency-key": randomUUID(),
      ...(original ? { "sec-molis-work-original-path": encodeURIComponent(original) } : {}),
    } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        try { resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
        catch (error) { reject(error); }
      });
    });
    request.once("error", reject);
    request.end(body);
  });
}

test("PG-026-S1-S3-3 actual Shelf original registration refuses extraction after the original changes, without creating a job or result", async t => {
  const env = await serveHomeRuntime(t);
  const bytes = Buffer.from(createExtractablePdf("the admitted copy"));
  const original = join(realpathSync(env.home), "selected.pdf");
  writeFileSync(original, bytes);
  const response = await admitOriginal(env, bytes, original);
  assert.equal(response.status, 200);
  assert.equal(response.body.original_registered, true);
  assert.ok(response.body.item && response.body.snapshot);
  const id = response.body.item.item_id;
  const catalogPath = join(env.home, "plugin-files", "system.shelf", "catalog.json");
  const before = readFileSync(catalogPath, "utf8");
  writeFileSync(original, createExtractablePdf("the changed original"));
  const run = await env.request(SHELF_API + "/jobs", { method: "POST", body: { recipe: "extract_text", item_id: id } });
  assert.equal(run.status, 400);
  const refused: ShelfFeedbackReceipt = await run.json();
  assert.equal(refused.code, "shelf.origin_changed");
  assert.deepEqual(refused.snapshot?.results, response.body.snapshot.results);
  assert.deepEqual(refused.snapshot?.running_jobs, []);
  assert.equal(readFileSync(catalogPath, "utf8"), before, "no job, failed row or result was persisted");
  const copy = await env.request(SHELF_API + `/items/${encodeURIComponent(id)}/file`);
  assert.equal(copy.status, 200);
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()), bytes, "the saved copy did not follow the changed original");
});

test("PG-026-S1-S3-4 missing original header keeps the copy and returns partial success with one actual failed original action", async t => {
  const env = await serveHomeRuntime(t);
  const bytes = Buffer.from(createExtractablePdf("copy survives failed registration"));
  const response = await admitOriginal(env, bytes);
  assert.equal(response.status, 200);
  assert.equal(response.body.original_registered, false);
  assert.ok(response.body.item);
  const id = response.body.item.item_id;
  const copy = await env.request(SHELF_API + `/items/${encodeURIComponent(id)}/file`);
  assert.equal(copy.status, 200);
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()), bytes);
  assert.ok(env.host.callLog);
  const failures = env.host.callLog.list(null).filter(row => row.capability_id === "shelf.items.original");
  assert.equal(failures.length, 1, "the original action records its own failure exactly once");
  assert.equal(failures[0]!.ok, false);
  assert.equal(failures[0]!.code, "plugin.materials_original_not_offered");
  assert.equal(failures[0]!.count ?? 1, 1, "no duplicate failure is folded into the row");
  const admissions = env.host.callLog.list(null).filter(row => row.capability_id === "shelf.items.admit");
  assert.equal(admissions.length, 1);
  assert.equal(admissions[0]!.ok, true, "saved bytes remain a successful action");
});

test("the page reads what a document says through the document reader, from its start, and says whether there is more", async t => {
  const env = await serveHomeRuntime(t);
  const add = async (filename: string, bytes: Uint8Array) => {
    const response = await env.request(SHELF_API + "/items", { method: "POST", body: { filename, bytes_base64: Buffer.from(bytes).toString("base64") } });
    return (await response.json() as ShelfFeedbackReceipt).item!.item_id;
  };
  const text = async (id: string) => await (await env.request(SHELF_API + `/items/${encodeURIComponent(id)}/text`)).json() as { text: string; truncated: boolean };
  assert.deepEqual(await text(await add("short.docx", wordDocument("Doors open at 18:30"))), { text: "Doors open at 18:30", truncated: false });
  const long = await text(await add("long.docx", wordDocument("word ".repeat(6_000))));
  assert.deepEqual([[...long.text].length, long.truncated], [20_000, true]);
  assert.deepEqual(await text(await add("page.html", Buffer.from("<h1>Rules</h1><p>No open fire</p>"))), { text: "Rules\nNo open fire", truncated: false });
  assert.match((await text(await add("film.mp4", Buffer.from("film")))).text, /不支持这种文件格式/u);
  const { materials } = (await (await env.request(SHELF_API + "/")).json()) as ShelfSnapshot;
  assert.equal(materials.find(item => item.name === "short.docx")!.preview_text, null, "an item is read with shelf:read alone, so a document's text is never on it");
});

test("P1-11 / data-13 Shelf async POST /jobs returns own job_id immediately, cancels strictly that job while sibling keeps running, and notifies SSE invalidation", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-job-id-cancel-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const gate1 = Promise.withResolvers<string>();
  const gate2 = Promise.withResolvers<string>();
  let starts = 0;
  let invalidations = 0;

  const shelf = openShelfService(
    join(home, "plugin-files", "system.shelf"),
    openTestShelfFiles(home),
    {
      reads: platformReads,
      extract: async (_source, options) => {
        const idx = ++starts;
        const gate = idx === 1 ? gate1 : gate2;
        return await new Promise((resolve, reject) => {
          const onAbort = () => reject(options?.signal?.reason ?? new Error("aborted"));
          if (options?.signal?.aborted) { onAbort(); return; }
          options?.signal?.addEventListener("abort", onAbort, { once: true });
          void gate.promise.then(text => {
            options?.signal?.removeEventListener("abort", onAbort);
            resolve({
              text,
              extractor: "fixture",
              pages: [],
              coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] },
            });
          }, reject);
        });
      },
    },
  );
  const itemA = await shelf.admit({ filename: "first.pdf", bytes: Buffer.from(createExtractablePdf("one")), mime: "application/pdf" });
  const itemB = await shelf.admit({ filename: "second.pdf", bytes: Buffer.from(createExtractablePdf("two")), mime: "application/pdf" });

  const jobs = new ShelfRouteJobRegistry(() => { invalidations += 1; });
  t.after(() => jobs.close());
  const actions = directShelfActions(shelfStorePorts(() => shelf, () => ({ available: false, code: "actions.model_required", reason: "No usable test model", text_key: "common.error.model-required" })));
  const retainedDisposes: number[] = [];
  const execution = {
    beforeEffect: async () => {},
    assert_authority_current: () => {},
    retainBackgroundAuthority: () => {
      const slot = retainedDisposes.length;
      retainedDisposes.push(0);
      return Object.assign(async () => {}, {
        assertCurrent: () => {},
        dispose: () => { retainedDisposes[slot] = (retainedDisposes[slot] ?? 0) + 1; },
      });
    },
  };
  const handlers = createShelfRouteHandlers({
    actions,
    jobs,
    execution,
    invokeBackground: (definition, input, control) => actions.invoke(definition, input, control),
  });

  const start1 = await handlers["shelf.job"]!({
    params: {},
    request: { method: "POST", pathname: "/jobs", query: new URLSearchParams(), body: { recipe: "extract_text", item_ids: [itemA.item_id], async: true } },
  });
  assert.equal(start1.status, 202);
  const job1Id = (start1.body as { job_id: string; status: string }).job_id;
  assert.ok(job1Id && (start1.body as { status: string }).status === "running");

  const start2 = await handlers["shelf.job"]!({
    params: {},
    request: { method: "POST", pathname: "/jobs", query: new URLSearchParams(), body: { recipe: "extract_text", item_ids: [itemB.item_id], async: true } },
  });
  assert.equal(start2.status, 202);
  const job2Id = (start2.body as { job_id: string; status: string }).job_id;
  assert.notEqual(job2Id, job1Id);

  for (let i = 0; i < 100 && starts < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(starts, 2, "both J1 and sibling J2 are running concurrently");

  const beforeCancelInvalidations = invalidations;
  const cancel1 = await handlers["shelf.job.cancel"]!({
    params: { job_id: job1Id },
    request: { method: "POST", pathname: `/jobs/${job1Id}/cancel`, query: new URLSearchParams(), body: {} },
  });
  assert.equal(cancel1.status, 200);
  assert.ok(invalidations > beforeCancelInvalidations, "cancelling J1 emits SSE invalidation");
  assert.equal(retainedDisposes[0], 1, "cancelling J1 disposes its retained background authority once");
  assert.equal(retainedDisposes[1], 0, "cancelling J1 must not dispose sibling J2's background authority");

  const read1 = await handlers["shelf.job.read"]!({
    params: { job_id: job1Id },
    request: { method: "GET", pathname: `/jobs/${job1Id}`, query: new URLSearchParams(), body: {} },
  });
  const cancelled = read1.body as { status: string; error_status: number; error_body: { code: string; text_key: string } };
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual([cancelled.error_status, cancelled.error_body.code, cancelled.error_body.text_key],
    [409, "shelf.cancelled", "shelf.error.job-cancelled"]);

  const read2Mid = await handlers["shelf.job.read"]!({
    params: { job_id: job2Id },
    request: { method: "GET", pathname: `/jobs/${job2Id}`, query: new URLSearchParams(), body: {} },
  });
  assert.equal((read2Mid.body as { status: string }).status, "running", "cancelling J1 must never cancel sibling J2");

  const beforeFinishInvalidations = invalidations;
  gate2.resolve("sibling-result-ok");
  for (let i = 0; i < 100; i++) {
    const check = await handlers["shelf.job.read"]!({
      params: { job_id: job2Id },
      request: { method: "GET", pathname: `/jobs/${job2Id}`, query: new URLSearchParams(), body: {} },
    });
    if ((check.body as { status: string }).status !== "running") {
      assert.equal((check.body as { status: string }).status, "succeeded");
      assert.ok((check.body as { result?: { item_id: string } }).result?.item_id);
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.ok(invalidations > beforeFinishInvalidations, "completing J2 emits SSE invalidation");
  assert.equal(retainedDisposes[0], 1, "cancelled J1's retained authority dispose remains idempotent");
  assert.equal(retainedDisposes[1], 1, "completed J2 disposes its retained background authority once");
  const finalSnap = shelf.snapshot();
  assert.equal(finalSnap.results.length, 1, "only sibling J2 filed a result; cancelled J1 wrote nothing");
  assert.equal(finalSnap.results[0]!.source_item_id, itemB.item_id);

  const retainedBefore = retainedDisposes.length;
  const startsBefore = starts;
  for (const [label, body, expectedCode] of [
    ["missing recipe", { item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
    ["unknown recipe", { recipe: "not_a_recipe", item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
    ["shortcut without shortcut_id", { recipe: "shortcut", item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
    ["empty selection", { recipe: "summarize", item_ids: [], async: true }, "shelf.empty_selection"],
    ["combine with single item", { recipe: "combine", item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
  ] as const) {
    const response = await handlers["shelf.job"]!({
      params: {},
      request: { method: "POST", pathname: "/jobs", query: new URLSearchParams(), body: body as Record<string, unknown> },
    });
    assert.notEqual(response.status, 202, `async: true must synchronously reject ${label} instead of returning 202`);
    assert.equal((response.body as { code?: string }).code, expectedCode, `async: true must return ${expectedCode} for ${label}`);
  }
  assert.equal(retainedDisposes.length, retainedBefore, "synchronously rejected async jobs retain zero background authority");
  assert.equal(starts, startsBefore, "synchronously rejected async jobs start zero background runs");
});

// specs/project-knowledge §9: what Shelf saves into a project is an imported document there, saved through the 成果库's own import.
test("Shelf saves the confirmed full text into project knowledge, a new version when it changed, per project, and refuses what is not text", async t => {
  const home = mkdtempSync(join(tmpdir(), "shelf-knowledge-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "测试项目", actor_id: "web-user" });
  const otherProject = await catalog.createProject({ display_name: "另一个项目", actor_id: "web-user" });
  for (const each of [project, otherProject]) assert.throws(() => catalog.addProjectPlugin({ project_id: each.project_id, plugin_id: "artifacts", actor_id: "web-user" }), (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found");
  catalog.close();
  const store = new LocalProjectDatabase(project.database_path);
  const token = "shelf-knowledge-test-control-0123456789abcdef";
  let server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token });
  const listen = async () => {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address !== "string");
    return `http://127.0.0.1:${address.port}`;
  };
  let origin = await listen();
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); rmSync(home, { recursive: true, force: true }); });
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(origin + path, { method: body === undefined ? "GET" : "POST",
      ...(body === undefined ? {} : { headers: { origin, "content-type": "application/json", "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const shelf = "/api/platform/shelf", at = (each: { project_id: string }) => `/projects/${encodeURIComponent(each.project_id)}${shelf}`;
  const documents = () => openProjectVersionStores(store).artifacts.query;

  const original = "﻿旧版🌲\r\n" + "完整原文。".repeat(4_500) + "\n末尾不能被预览截断";
  const admitted = await request(shelf + "/items", { filename: "notes.md", bytes_base64: Buffer.from(original).toString("base64") });
  assert.equal(admitted.status, 200, JSON.stringify(admitted.body));
  const id = admitted.body.item.item_id, material = `/items/${id}/project-material`, path = at(project) + material;
  const preview = await request(path);
  assert.equal(preview.status, 200, JSON.stringify(preview.body)); assert.equal(preview.body.payload.text, original.slice(1), "all of it; the byte-order mark in front says how the file is written and is not one of its words");
  assert.equal(preview.body.project_title, "测试项目"); assert.ok(!JSON.stringify(preview.body).includes(home));
  assert.equal((await request(shelf + material)).status, 400, "outside a project there is no project to save into");

  const save = await request(path, { expected_fingerprint: preview.body.fingerprint, text: "伪造正文" });
  assert.equal(save.status, 200, JSON.stringify(save.body)); assert.equal(save.body.version, 1);
  const first = documents().getArtifactVersion(project.project_id, save.body.reference)!;
  assert.equal(first.artifact_type_id, IMPORTED_DOCUMENT_TYPE);
  assert.deepEqual(save.body.reference, { version_uuid: first.version_uuid });
  const firstBody = withBody(home, first).payload;
  assert.ok(JSON.stringify(firstBody).includes("末尾不能被预览截断") && !JSON.stringify(firstBody).includes("伪造正文"));
  assert.deepEqual((await request(path, { expected_fingerprint: preview.body.fingerprint })).body.reference, save.body.reference);

  const other = await request(at(otherProject) + material, { expected_fingerprint: preview.body.fingerprint });
  assert.equal(other.status, 200, JSON.stringify(other.body)); assert.notEqual(other.body.reference.version_uuid, save.body.reference.version_uuid);
  const otherStore = new LocalProjectDatabase(otherProject.database_path);
  try {
    const otherDocuments = openProjectVersionStores(otherStore).artifacts.query;
    assert.notEqual(otherDocuments.getArtifactVersion(otherProject.project_id, other.body.reference)!.artifact_id, first.artifact_id);
    assert.equal(otherDocuments.getArtifactVersion(otherProject.project_id, save.body.reference), null);
    assert.equal(documents().getArtifactVersion(project.project_id, other.body.reference), null);
  } finally { otherStore.close(); }

  const changed = "新版🙂\r\n" + "  详细正文。\n".repeat(31_000) + "现在只允许核对文档，不做修改。";
  assert.ok(Buffer.byteLength(changed) > 512 * 1024);
  assert.equal((await request(`${shelf}/items/${id}/edit`, { text: changed, expected_content_hash: (await fetch(`${origin}${shelf}/items/${id}/file`)).headers.get("etag")?.replaceAll('"', "") })).status, 200);
  assert.equal((await request(path, { expected_fingerprint: preview.body.fingerprint })).status, 409);
  const second = await request(path); assert.notEqual(second.body.fingerprint, preview.body.fingerprint);
  const saved2 = await request(path, { expected_fingerprint: second.body.fingerprint });
  assert.deepEqual([saved2.status, saved2.body.version], [200, 2]);
  assert.notEqual(saved2.body.reference.version_uuid, first.version_uuid);
  const afterEdit = withBody(home, documents().getArtifactVersion(project.project_id, saved2.body.reference))!.payload as { content: string };
  assert.ok(afterEdit.content === changed, "the entire edit makes it to project knowledge");
  await new Promise<void>(resolve => server.close(() => resolve()));
  server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token }); origin = await listen();
  assert.deepEqual(documents().getArtifactVersion(project.project_id, save.body.reference), first, "the first version survives the restart unchanged");

  await request(`${shelf}/items/${id}/hide`, {});
  assert.equal((await request(path)).status, 400);
  for (const [filename, bytes] of [["binary.txt", Buffer.from([0xff, 0xfe, 1])], ["null.txt", Buffer.from("a\0b")]] as const) {
    const item = (await request(shelf + "/items", { filename, bytes_base64: bytes.toString("base64") })).body.item;
    assert.equal((await request(`${at(project)}/items/${item.item_id}/project-material`)).status, 400, filename);
  }
  const sample = await openTestShelfStore(home).seedSample();
  assert.equal((await request(`${at(project)}/items/${sample.item_id}/project-material`)).status, 400);
  assert.deepEqual([...new Set(documents().listArtifacts(project.project_id, { artifact_type_id: IMPORTED_DOCUMENT_TYPE }).map(row => row.artifact_id))], [first.artifact_id]);
});

// Decision 97: the reason is the Shelf's own words, so it has to leave through the plugin refusal door as the Shelf said it.
test("Shelf says in the reader's language why a material cannot be saved to the project", async t => {
  const home = await openTestHome(t);
  const { project_id } = await home.createProject("置物架说明");
  const shelf = `/projects/${encodeURIComponent(project_id)}/api/platform/shelf`;
  const post = (path: string, body: unknown) => fetch(home.origin + shelf + path, { method: "POST", body: JSON.stringify(body), headers: {
    origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
  const admit = async (body: Record<string, unknown>) => {
    const response = await post("/items", body), admitted = await response.json();
    assert.equal(response.status, 200, JSON.stringify(admitted));
    return admitted.item.item_id as string;
  };
  const bytes_base64 = Buffer.from("stand-in bytes").toString("base64");
  const cases = [
    { item: await admit({ filename: "报告.pdf", mime: "application/pdf", bytes_base64 }), status: 400, code: "shelf.not_text", text_key: "shelf.error.extract-first" },
    { item: await admit({ filename: "密钥.txt", bytes_base64, sensitive: true }), status: 403, code: "shelf.forbidden", text_key: "shelf.error.sensitive-save" },
    { item: await admit({ filename: "录像.mov", reference_only: true, size_bytes: 64 * 1024 * 1024 }), status: 400, code: "shelf.missing_output", text_key: "shelf.error.reference-only" },
  ];
  for (const locale of ["zh", "en", "ja"]) for (const { item, status, code, text_key } of cases) {
    const response = await fetch(`${home.origin}${shelf}/items/${item}/project-material`, { headers: { cookie: `molis_work_locale=${locale}` } });
    const body = await response.json(), words = pagePack("shelf", locale).messages[text_key];
    assert.ok(words, `${text_key} in ${locale}`);
    assert.deepEqual([response.status, body.code, body.text_key, body.error], [status, code, text_key, words], `${text_key} in ${locale}`);
  }
  const empty = await post("/folders", { name: "空文件夹", entries: [] }), refused = await empty.json();
  assert.deepEqual([empty.status, refused.code, refused.text_key], [400, "shelf.invalid", "shelf.error.folder-required"]);
});
