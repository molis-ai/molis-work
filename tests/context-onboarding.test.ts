import { readStagedNote, stagedFilePath } from "../apps/local-host/dist/context-onboarding-store.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { startService } from "./fixtures/integration-plugins.js";
import { goalApplicationFor } from "./fixtures/goal-application.js";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { onboardingProposal, onboardingText } from "./fixtures/onboarding-model.js";
import { callbackEnding } from "./fixtures/connector-callback-page.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ActionError, bindActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase, MolisWorkLocalHost, installHostUiText, homeAgentDefinitions, watchPluginManifests, molisWorkHostProjectReference, onboardingTakers, type OnboardingTaker } from "@molis-ai/molis-work-app-local-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { mkdtemp, mkdir, readdir, writeFile, symlink, rm, stat, realpath } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { asOAuthAnswer, oauthNetwork } from "./fixtures/oauth-network.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { pagesBodyContent } from "@molis-ai/molis-work-plugin-pages/contract";
import { todoPrompts } from "./fixtures/shipped-prompts.js";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { CONTEXT_ONBOARDING_HOME_STORE, presentContextJourney, withContextJourneys, type ContextJourney } from "../apps/local-host/dist/context-onboarding-store.js";
import { prepareContextDocument } from "../apps/local-host/dist/context-onboarding-documents.js";
import { readProjectArrival } from "../apps/local-host/dist/project-arrival.js";
import { contextReferenceText, selectContextSources, stageContextFile, startContextJourney, waitContextJourney, adoptContextJourney, readContextJourney, removeIdleJourneyStaging, reopenContextJourney, updateContextDraft } from "../apps/local-host/dist/context-onboarding-service.js";
import { codeRoot, contextSources, readContextSource, readOnboardingMail } from "../apps/local-host/dist/context-onboarding-sources.js";
import { contextOnboardingActions, contextOnboardingDoor, contextOnboardingProvider, type ContextOnboardingEntry } from "../apps/local-host/dist/context-onboarding-service.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { Readable } from "node:stream";
import { createContextOnboardingHttp } from "../apps/local-host/dist/web-project-pages.js";
import { readFileSync, readdirSync } from "node:fs";
import { handleConnectorApiMethodsHttp, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { handleLocalConnectorsSettingsHttp } from "../apps/local-host/dist/web-connector-connections.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { recordingTextModel, wireSystem } from "./fixtures/recording-text-model.js";
import { authorizeLocalWebRequest, type LocalMutationState } from "@molis-ai/molis-work-app-local-host";
import { observed } from "./fixtures/observation-block.js";

const TODO_BASIC = todoPrompts.find(prompt => prompt.prompt_id === "todo.organize.basic")!;

const withCatalog = withMolisWorkProjectCatalog;
const hosts = new Map<string, MolisWorkLocalHost>();
async function home(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'molis-context-'));
  t.after(async () => { await hosts.get(dir)?.close(); hosts.delete(dir); await rm(dir, {recursive:true,force:true}); });
  // A Home as a real one is before any journey: its catalog made first, so the drafting step can ask which plugins the personal space has (batch 108).
  await withCatalog({ homeDirectory: dir }, async () => {});
  return dir;
}
function pagesPorts(dir: string) {
  // This fixture owns these Hosts; keep its lazy first Host creation and all failure/retry timing.
  let host = hosts.get(dir);
  let runCatalog = host ? host.ensureWebCatalog(dir, openMolisWorkProjectCatalog).withCatalog : withMolisWorkProjectCatalog;
  const withCatalog: typeof withMolisWorkProjectCatalog = (options, operation) => runCatalog(options, operation);
  const client = async (projectId: string, permissions: readonly string[], original_file?: { path: string; install_id: string }) => {
    const project = await withCatalog({ homeDirectory: dir }, catalog => catalog.getProject(projectId));
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    if (!host) {
      host = new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }); hosts.set(dir, host);
      runCatalog = host.configurePersonalPlanning(dir, host.ensureWebCatalog(dir, openMolisWorkProjectCatalog).withCatalog);
    }
    return bindActionClient(host.actionClient(reference), () => ({ actor_id: "context-test", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...permissions], ...original_file ? { original_file } : {} }));
  };
  // The materials and the summary go to the plugin that declares it keeps `documents` (contract-design §2.5): of what this build ships, Pages.
  return { withCatalog, takers: onboardingTakers,
    actions: (_home: string, projectId: string, original_file?: { path: string; install_id: string }) => client(projectId, ["artifacts:read", "artifacts:write"], original_file),
    take: (_home: string, projectId: string, definition: ActionDefinition) => client(projectId, definition.action.permissions) };
}

/** One chosen file, uploaded into the journey's staging the way the page does it; the selection names it by digest. */
async function staged(dir: string, id: string, path: string, content: string | Buffer) {
  const file = await stageContextFile(dir, id, path, Buffer.from(content)); return { path: file.path, staged: file.staged };
}
const refs = [{label:'S1',source_id:'m1',version:1 as const,original:{filename:'alpha.md',mime:'text/markdown',sha256:'a'.repeat(64),size_bytes:16},title:'Alpha',path:'alpha.md',text:{sha256:'b'.repeat(64),bytes:16,chars:16}}];

test('adoption resumes after the summary action fails without replacing imported material edits or accepted intent', async t => {
  const dir = await home(t), id = randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'browser', selected: true, text: 'Adopted source body' }] });
  const base = pagesPorts(dir);
  const ports = { ...base, model: async () => ({ completeText: async () => onboardingProposal("Accepted project", "Adopted source body", ["S1"]) }) };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id); assert.equal(ready.phase, 'review');
  const failed = await adoptContextJourney(dir, id, { title: ready.summary!.title, body: ready.summary!.body }, {
    ...ports,
    // The summary is kept by the plugin that keeps documents, through a client bound to its declared action (contract-design §2.5).
    take: async (home: string, projectId: string, definition: ActionDefinition): Promise<BoundActionClient> => {
      const client = await base.take(home, projectId, definition);
      return fakeBoundActionClient({ discover: () => client.discover(), invoke: async (definition, input) => {
        if ((input as { request_id?: string }).request_id === id + ':summary') throw new Error('Summary storage temporarily unavailable');
        return client.invoke(definition, input);
      } });
    },
  });
  assert.equal(failed.phase, 'failed'); assert.deepEqual(failed.failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
  const store = openPagesStore(dir,failed.project_id!);
  try {
    const [source] = store.list(); assert.ok(source); assert.equal(store.list().length, 1);
    store.update(source.id, { title: 'User edited source' });
    const resumed = await adoptContextJourney(dir, id, { title: 'Ignored new title', body: 'Ignored new body' }, ports);
    assert.equal(resumed.phase, 'complete', resumed.error ?? ''); assert.equal(resumed.project_id, failed.project_id);
    // OCL-02 (observation-collection design §3「用户导入」): what the adoption did in the new project, the retry's calls included, is the
    // person importing their own materials, kept apart from work they do there later.
    const records = hosts.get(dir)!.observation!; records.layer.flush();
    const calls = observed(records.layer, db => readRecords(db, { fact: 'action.call', project_id: resumed.project_id }))!.value;
    const imports = calls.filter(record => String(record.detail.action) === 'pages.onboarding.documents');
    assert.ok(imports.length >= 2, calls.map(record => record.detail.action).join(' '));
    // The shell proves who may hear each change it delivers by reading the changed document (`pages.subject.read`); that proof is the
    // platform checking itself, recorded as `system_check`, and is no more the person's real work than the import is.
    const checks = calls.filter(record => record.source_class === 'system_check');
    assert.deepEqual([...new Set(checks.map(record => `${record.detail.action} ${record.detail.operation}`))], checks.length ? ['pages.subject.read query'] : []);
    assert.deepEqual([...new Set(calls.filter(record => record.source_class !== 'system_check').map(record => record.source_class))], ['imported']);
    assert.equal(store.list().length, 2);
    assert.equal(store.get(source.id).title, 'User edited source');
    const summary = store.get(resumed.summary_open!.id);
    assert.match(JSON.stringify(summary.body), /Adopted source body/); assert.match(JSON.stringify(summary.body), new RegExp(source.id));
    assert.doesNotMatch(JSON.stringify(summary), /Ignored new/);
    const replay = await adoptContextJourney(dir, id, {}, ports); assert.equal(replay.summary_open!.id, summary.id);
  } finally { store.close(); }
});

// 113 A2-b (§5.4, no paid result thrown away) rides in the same Home: a batch note longer than 8,000 characters is used, and when a
// round does not get shorter only the notes no shorter than their own batch are let go; the shorter ones stay staged and are not asked
// for again.
test('large materials keep their ending and resume completed model batches after failure; long batch notes are kept and a round that does not shrink lets go only the notes that did not shrink their batch (113-6 §5.4)', async t => {
  installHostUiText();
  const dir=await home(t),id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  const original='# Long material\n\n'+('Ordinary work context.\n'.repeat(9000))+'FINAL FACT: launch is postponed to October 10.\n';
  selectContextSources(dir,id,{sources:[{kind:'files',selected:true,files:[await staged(dir,id,'long.md',original)]}]});
  const prompts:string[]=[],notePrompts:string[]=[];let readCalls=0,failed=false;
  const ports={...pagesPorts(dir),readSource:async(h:string,s:Parameters<typeof readContextSource>[1])=>{readCalls++;return readContextSource(h,s);},model:async()=>({runtimeLabel:'batch fixture',completeText:async(input:PromptCall)=>{const prompt=input.data;
    assert.ok(prompt.length<82_000,'each model call has a bounded serialized prompt');prompts.push(prompt);
    const note=input.prompt_id==='onboarding.notes';if(note)notePrompts.push(prompt);
    if(prompts.length===2&&!failed){failed=true;throw Error('Temporary batch failure');}
    return note?onboardingText("Work facts retained [S1]"):onboardingProposal("Work", "Launch is postponed to October 10", ["S1"]);
  }})};
  startContextJourney(dir,id,ports);let j=await waitContextJourney(dir,id);assert.equal(j.phase,'failed');assert.equal(j.synthesis!.completed,1);assert.equal(Object.keys(j.synthesis!.notes).length,1);
  const firstBatch=prompts[0]!.split('\n').at(-2)!;
  startContextJourney(dir,id,ports);j=await waitContextJourney(dir,id);assert.equal(j.phase,'review');assert.equal(readCalls,1);assert.equal(prompts.filter(p=>p.split('\n').at(-2)===firstBatch).length,1);
  const uniqueBatches=[...new Set(notePrompts.map(p=>p.split('\n').at(-2)!))];
  const processed=uniqueBatches.flatMap(p=>JSON.parse(p) as {body:string}[]).map(p=>p.body).join('');
  assert.equal(processed,await contextReferenceText(dir,id,j.summary!.references[0]!.text.sha256));assert.match(processed,/FINAL FACT: launch is postponed to October 10/);
  assert.match(j.summary!.body,/October 10/);assert.equal(j.summary!.references.length,1);

  const long=randomUUID();withContextJourneys(dir,s=>s.create(long));
  selectContextSources(dir,long,{sources:[{kind:'files',selected:true,files:[await staged(dir,long,'long.md','# Long material\n\n'+'Ordinary work context.\n'.repeat(12000))]}]});
  const batchOf=(prompt:string)=>prompt.split('\n').at(-2)!;
  const keptNote='# Evidence\n'+'Kept fact. '.repeat(1000)+'The launch date moved to October 10. [S1]';
  const asked:string[]=[];let swell=true;
  const notePorts={...pagesPorts(dir),model:async()=>({runtimeLabel:'note fixture',completeText:async(input:PromptCall)=>{const prompt=input.data;
    if(input.prompt_id!=='onboarding.notes'){
      assert.ok(prompt.includes('The launch date moved to October 10. [S1]'), "the proposal receives the kept note's last sentence after resume");
      return onboardingProposal("Work", "Work facts retained", ["S1"]);
    }
    asked.push(batchOf(prompt));
    // The first batch's note is long (over the old 8,000) and still far shorter than its batch; the others, while swelling, are not.
    return onboardingText(asked.length===1?keptNote:swell?'# Evidence\n'+'Padded. '.repeat(12000)+'[S1]':'# Evidence\nShort [S1]');
  }})};
  startContextJourney(dir,long,notePorts);j=await waitContextJourney(dir,long);
  assert.equal(j.phase,'failed','a round that did not get shorter stops');
  const batches=asked.length;assert.ok(batches>=3,'the material went through several batches');
  // Decision 70: every note the model wrote stays staged, the swollen ones too; those are only marked to be asked for again.
  assert.equal((await readStagedNote(dir,long,j.synthesis!.notes[0]!))?.body,keptNote);
  assert.equal(j.synthesis!.notes.length,batches,'every note stays staged, the ones no shorter than their batch included');
  assert.equal(j.synthesis!.redo?.length,batches-1,'the notes no shorter than their batch are the ones a retry asks for again');
  assert.equal((await fs.readdir(join(dir,CONTEXT_ONBOARDING_HOME_STORE.path,'journeys',long,'notes'))).length,batches,'no note was deleted');
  assert.deepEqual(j.failure, { code: "onboarding.context.notes_not_shorter", text_key: "common.error.upstream" });
  swell=false;startContextJourney(dir,long,notePorts);j=await waitContextJourney(dir,long);
  assert.equal(j.phase,'review');
  assert.equal(asked.filter(batch=>batch===asked[0]).length,1,'the kept note is not asked for again');
  assert.equal(asked.length,batches+batches-1,'only the batches whose notes were no shorter are asked again');
  assert.deepEqual(j.synthesis!.redo,[],'the notes asked for again were written anew');
});

// The page shows the summary's calls as a bar and times the rest by the calls done (user 2026-10-22). The count of every call, later
// rounds included, is known from the first batch on and is the same on a restart, which counts staged notes as done without a call.
test('OUTT-03 ONB-LIM-10 the summary counts all its calls from the start, times each one, and a restart neither counts a batch twice nor times a cached one', async t => {
  installHostUiText();
  const dir=await home(t),id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  const original='# Long material\n\n'+('Ordinary work context.\n'.repeat(9000))+'FINAL FACT.\n';
  selectContextSources(dir,id,{sources:[{kind:'files',selected:true,files:[await staged(dir,id,'long.md',original)]}]});
  const seen:{done:number;all:number;calls:number}[]=[];let calls=0;
  const ports={...pagesPorts(dir),model:async()=>({runtimeLabel:'timing fixture',completeText:async(input:PromptCall)=>{
    const s=withContextJourneys(dir,store=>store.get(id)).synthesis!;seen.push({...s.batches,calls:s.timing.calls});
    if(++calls===3)throw Error('Temporary batch failure');
    await new Promise(resolve=>setTimeout(resolve,15));
    if (calls === 1) return { ...onboardingText("Partial note [S1]"), kept: "truncated" as const };
    return input.prompt_id==='onboarding.notes'?onboardingText("Work facts retained [S1]"):onboardingProposal("Work", "Final fact", ["S1"]);
  }})};
  startContextJourney(dir,id,ports);let j=await waitContextJourney(dir,id);assert.equal(j.phase,'failed');
  assert.deepEqual(seen,[{done:0,all:4,calls:0},{done:1,all:4,calls:1},{done:2,all:4,calls:2}],'three batches, then one call for the proposal');
  assert.equal(j.synthesis!.timing.calls,2,'a failed call is not timed');assert.ok(j.synthesis!.timing.ms>=25);
  seen.length=0;startContextJourney(dir,id,ports);j=await waitContextJourney(dir,id);assert.equal(j.phase,'review',j.error??'');
  assert.deepEqual(seen,[{done:2,all:4,calls:2},{done:3,all:4,calls:3}],'the two staged notes count as done, untimed');
  assert.deepEqual([j.summary?.body, j.summary?.truncated], ["Final fact", true], "the first cached note was cut even though the final proposal was complete");
  assert.deepEqual(j.synthesis!.batches,{done:4,all:4});assert.equal(j.synthesis!.timing.calls,4);
  assert.deepEqual(j.reading_bytes,{done:Buffer.byteLength(original),total:Buffer.byteLength(original)});
});

test("OUTT-03 a cut proposal keeps its raw answer and warning, including when it becomes the previous summary", async t => {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: "browser", selected: true, text: "Project facts" }] });
  const value = '{"title":"Work","body":"First fact';
  startContextJourney(dir, id, { ...pagesPorts(dir), model: async () => ({
    completeText: async () => ({ ...onboardingText(value), kept: "truncated" as const }),
  }) });
  const ready = await waitContextJourney(dir, id);
  assert.deepEqual([ready.phase, ready.summary?.body, ready.summary?.truncated], ["review", value, true]);
  reopenContextJourney(dir, id);
  const changed = selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files: [await staged(dir, id, "other.md", "Other facts")] }] });
  assert.deepEqual([changed.stale_summary?.body, changed.stale_summary?.truncated], [value, true]);
});

// Before B1 onboarding borrowed Cognia's port: its calls ran under Cognia's role and were recorded as Cognia's use of the onboarding
// instructions. The served Host's real path (register, configured model, HTTP) now runs them as onboarding's own.
test('the person\'s versions of both onboarding instructions are what the model reads, with no other owner\'s role, recorded as onboarding\'s use', { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'molis-context-')), id = randomUUID();
  const model = await recordingTextModel(t, dir, request => /PERSON_NOTES_EDIT/.test(wireSystem(request)) ? '# 笔记\n要点 [S1]' : JSON.stringify({ title: "项目", body: "要点", cited: ["S1"] }));
  const definitions = homeAgentDefinitions(dir);
  definitions.prompts.save('system:onboarding/onboarding.notes', 'PERSON_NOTES_EDIT 只记要点。', allowedEditor('person'));
  definitions.prompts.save('system:onboarding/onboarding.proposal', 'PERSON_PROPOSAL_EDIT 写成项目建议。', allowedEditor('person'));
  const served = await serveTestHost(t, { home: dir });
  t.after(() => rm(dir, { recursive: true, force: true })); // after the served Host has closed
  const post = async (path: string, body: unknown) => {
    const response = await fetch(served.origin + path, { method: 'POST', headers: { origin: served.origin, 'content-type': 'application/json', 'x-molis-work-control-token': served.controlToken, 'x-molis-work-idempotency-key': randomUUID() }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`); return response;
  };
  const long = '# Long material\n\n' + 'Ordinary work context.\n'.repeat(9000);
  await post('/api/onboarding/context', { id });
  // The page uploads each chosen file as the raw body, then names it by the digest it got back.
  const upload = await fetch(`${served.origin}/api/onboarding/context/${id}/files?path=long.md`, { method: 'POST', headers: { origin: served.origin, 'content-type': 'application/octet-stream', 'x-molis-work-control-token': served.controlToken, 'x-molis-work-idempotency-key': randomUUID() }, body: Buffer.from(long) });
  assert.equal(upload.status, 201, await upload.clone().text()); const file = await upload.json() as { path: string; staged: string; size_bytes: number };
  assert.equal(file.size_bytes, Buffer.byteLength(long));
  await post(`/api/onboarding/context/${id}/selection`, { sources: [{ kind: 'files', selected: true, files: [{ path: file.path, staged: file.staged }] }] });
  await post(`/api/onboarding/context/${id}/start`, {});
  let journey: { phase: string; error: string | null } = { phase: 'reading', error: null };
  for (let i = 0; i < 300 && ['selecting', 'reading'].includes(journey.phase); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    journey = await (await fetch(`${served.origin}/api/onboarding/context/${id}`)).json() as typeof journey;
  }
  assert.equal(journey.phase, 'review', journey.error ?? journey.phase);
  const notes = model.requests.filter(request => wireSystem(request).startsWith('PERSON_NOTES_EDIT'));
  const proposals = model.requests.filter(request => wireSystem(request).startsWith('PERSON_PROPOSAL_EDIT'));
  assert.ok(notes.length >= 2, 'the long material went through batch notes'); assert.equal(proposals.length, 1);
  // Beside them, Todo's organizer drafts todos from the same material under its own instruction (its own owner).
  const todo = model.requests.filter(request => wireSystem(request).includes(TODO_BASIC.body.slice(0, 80)));
  assert.equal(notes.length + proposals.length + todo.length, model.requests.length, 'every onboarding call opens with the person\'s version of its instruction');
  for (const request of model.requests.filter(request => !todo.includes(request))) {
    assert.match(wireSystem(request), /^PERSON_(?:NOTES|PROPOSAL)_EDIT [^\n]+\n\nReply language: [^\n]+$/, 'the person\'s version and the reply language are all the system prompt says: no role of another owner\'s');
    assert.doesNotMatch(wireSystem(request), /This is one batch of a larger set of materials|This proposal is the brief the person reads first/, 'the shipped default does not run beside the person\'s version');
  }
  for (const key of ['system:onboarding/onboarding.notes', 'system:onboarding/onboarding.proposal']) {
    assert.equal(definitions.prompts.view(key).last_used?.caller, 'system:onboarding', `${key} is recorded as onboarding's use`);
    assert.ok(definitions.prompts.view(key).last_used?.user_revision, `${key} ran with the person's revision`);
  }
});

test('local scope → grounded summary → one real project and editable source documents; retries preserve edits', async t => {
  const dir=await home(t), folder=join(dir,'selected');
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  await startService(dir, "gmail");
  await mkdir(folder);await writeFile(join(folder,'brief.md'),'# Brief\nLaunch October 8');await writeFile(join(folder,'.secret.txt'),'private hidden');await symlink(join(folder,'brief.md'),join(folder,'link.md'));
  const id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  selectContextSources(dir,id,{sources:[{kind:'directory',selected:true,files:[await staged(dir,id,'brief.md','# Brief\nLaunch October 8')]},{kind:'mail',service_id:'gmail',selected:true,days:7}]});
  let calls=0;const consented:Array<[string,readonly string[]]>=[];
  const ports={...pagesPorts(dir),consent:async(_home:string,projectId:string,enabled:readonly string[])=>{consented.push([projectId,enabled]);},model:async()=>({runtimeLabel:'test model',completeText:async(input:PromptCall)=>{const prompt=input.data;calls++;assert.match(prompt,/Launch October 8/);assert.doesNotMatch(prompt,/private hidden/);return onboardingProposal("秋季发布", "## 当前进展\n计划于 10 月 8 日发布。\n## 下一步\n建议核对发布物料。", ["S1"]);}})};
  startContextJourney(dir,id,ports);startContextJourney(dir,id,ports);
  const ready=await waitContextJourney(dir,id);assert.equal(ready.phase,'review');assert.equal(calls,1);assert.equal(ready.summary?.references.length,1);updateContextDraft(dir,id,{title:'已修改的草稿',body:ready.summary!.body});assert.equal(readContextJourney(dir,id).summary!.title,'已修改的草稿');assert.match(ready.sources[1]!.error!,/连接 Google/);
  // 113 P3 review: a round that stops before the documents plugin takes anything records no agreement; the person's retry does.
  const {take:_noTake,...withoutTake}=ports;
  const stalled=await adoptContextJourney(dir,id,{title:'用户确认的发布',body:ready.summary!.body},withoutTake);assert.equal(stalled.phase,'failed');assert.equal(consented.length,0,'stopped at the check: no allow left behind');
  const [a,b]=await Promise.all([adoptContextJourney(dir,id,{title:'用户确认的发布',body:ready.summary!.body},ports),adoptContextJourney(dir,id,{title:'用户确认的发布'},ports)]);
  assert.equal(a.phase,'complete',JSON.stringify({error:a.error,other_phase:b.phase,other_error:b.error}));assert.equal(a.project_id,b.project_id);
  // The chooser introduces the new project in the words the person accepted: the summary's first paragraph, without its headings or [S1] marks.
  const introduced=readProjectArrival(dir).projects[a.project_id]?.description;assert.match(introduced??'',/10 月 8 日/);assert.doesNotMatch(introduced??'',/\[S\d+\]|^#/);
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>{assert.equal(catalog.listProjects().length,1);assert.ok(catalog.projectPluginMembership(a.project_id).plugins.includes(builtinPluginUuid('pages')));});
  // 113 P3 (user 12-05 popup 「两条路都算」): the person's adoption is their agreement to exactly the plugins it turned on, in the new project.
  assert.ok(consented.length>=1&&consented.every(([project,enabled])=>project===a.project_id&&JSON.stringify(enabled)===JSON.stringify([builtinPluginUuid('pages')])),JSON.stringify(consented));
  const pages=openPagesStore(dir,a.project_id!);try{assert.equal(pages.list().length,2);const summary=pages.get(a.summary_open!.id);assert.match(JSON.stringify(summary.body),new RegExp(String.raw`openPlugin=${builtinPluginUuid("pages")}`));pages.update(summary.id,{title:'手动修改后'});}finally{pages.close();}
  await adoptContextJourney(dir,id,{title:'重复请求'},ports);
  const reopened=openPagesStore(dir,a.project_id!);try{assert.equal(reopened.get(a.summary_open!.id).title,'手动修改后');assert.equal(reopened.list().length,2);}finally{reopened.close();}
  assert.equal(a.artifact_references!.length,2);
  const actions=await ports.actions(dir,a.project_id);
  const stored=await actions.invoke(artifactsActions.read,{reference:a.artifact_references![0]!});
  assert.ok(stored.selected);const payload=stored.selected!.payload as any;
  assert.match(payload.content,/Launch October 8/);assert.equal(Buffer.from(payload.original_file.data_base64,'base64').toString(),'# Brief\nLaunch October 8');
  const versions=await actions.invoke(artifactsActions.browser,{});assert.equal(versions.versions.length,2);

});

test("SUP-11 adopts a material with a long heading and keeps the whole heading and original file", async t => {
  const dir = await home(t), id = randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir, store => store.create(id));
  const heading = "📚".repeat(108) + " archive catalogue";
  const body = "The archive opens in October.";
  const original = `<html><head><title>${heading}</title></head><body><main><p>${body}</p></main></body></html>`;
  const file = await staged(dir, id, "archive.html", original);
  selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files: [file] }] });
  const ports = { ...pagesPorts(dir), model: async () => ({ completeText: async () => onboardingProposal("Archive", "The archive opens in October.", ["S1"]) }) };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "review", ready.error ?? "");
  assert.equal(ready.summary!.references[0]!.title, heading);
  const saved = await adoptContextJourney(dir, id, { title: "Archive", body: ready.summary!.body }, ports);
  assert.equal(saved.phase, "complete", saved.error ?? "");
  const actions = await ports.actions(dir, saved.project_id);
  const stored = await actions.invoke(artifactsActions.read, { reference: saved.artifact_references![0]! });
  assert.ok(stored.selected);
  assert.equal(stored.selected.title, heading);
  const material = stored.selected.payload as { content: string; original_file: { data_base64: string } };
  assert.ok(material.content.includes(heading));
  assert.ok(material.content.includes(body));
  assert.equal(Buffer.from(material.original_file.data_base64, "base64").toString(), original);
  const pages = openPagesStore(dir, saved.project_id!);
  try {
    const source = pages.get(saved.summary!.references[0]!.parts![0]!.open.id);
    assert.ok(JSON.stringify(source.body).includes(heading));
  } finally { pages.close(); }
});

test('long source and project titles are kept whole in Pages, with original bodies and retry identity (decision 91)',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));
  const sourceTitle='A'.repeat(73)+'🙂'+'B'.repeat(40),projectTitle='项目'.repeat(50);
  selectContextSources(dir,id,{sources:[{kind:'files',selected:true,files:[await staged(dir,id,'message.md','# '+sourceTitle+'\n\nOriginal mail body.')]}]});
  const ports={...pagesPorts(dir),model:async()=>({completeText:async()=> onboardingProposal("Work", "Original mail body.", ["S1"])})};
  startContextJourney(dir,id,ports);const ready=await waitContextJourney(dir,id);assert.equal(ready.summary!.references[0]!.title,sourceTitle);
  const saved=await adoptContextJourney(dir,id,{title:projectTitle,body:ready.summary!.body},ports);assert.equal(saved.phase,'complete',saved.error??'');
  const pages=openPagesStore(dir,saved.project_id!);try{
    const docs=pages.list();assert.equal(docs.length,2);
    const source=docs.find(d=>d.id!==saved.summary_open!.id)!;assert.equal(source.title,'[S1] '+sourceTitle);
    const sourceBody=JSON.stringify(pages.get(source.id).body);assert.ok(sourceBody.includes(sourceTitle));assert.match(sourceBody,/Original mail body/);
    assert.ok(pages.get(saved.summary_open!.id).title.includes(projectTitle),'the summary is titled by the whole project name');
    await adoptContextJourney(dir,id,{title:'Ignored retry'},ports);assert.equal(pages.list().length,2);
  }finally{pages.close();}
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>{assert.equal(catalog.listProjects().length,1);assert.equal(catalog.listProjects()[0]!.display_name,projectTitle);});
});

/**
 * A round over files that read as "# heading" and one line of body, adopted as `project`: the titles of the Pages documents it made (the source
 * documents in label order, [S1], [S2]…; the summary), and the summary's body as JSON, where "项目：" marks the project's name leading it.
 */
async function adoptedTitles(t: TestContext, headings: string[], project: string) {
  const dir = await home(t), id = randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir, s => s.create(id));
  const files: { path: string; staged: string }[] = [];
  for (const [index, heading] of headings.entries()) files.push(await staged(dir, id, `m-${index + 1}.md`, `# ${heading}\n\nOriginal mail body.`));
  selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files }] });
  const ports = { ...pagesPorts(dir), model: async () => ({ completeText: async () => onboardingProposal("Work", "Original mail body.", ["S1"]) }) };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "review", ready.error ?? "");
  const saved = await adoptContextJourney(dir, id, { title: project, body: ready.summary!.body }, ports);
  assert.equal(saved.phase, "complete", saved.error ?? "");
  const pages = openPagesStore(dir,saved.project_id!);
  try {
    const documents = pages.list(), summary = documents.find(document => document.id === saved.summary_open!.id)!;
    return { sources: headings.map((_, index) => documents.find(document => document.title.startsWith(`[S${index + 1}] `))?.title),
      summary: summary.title, body: JSON.stringify(pages.get(summary.id).body) };
  } finally { pages.close(); }
}

// A source document's title in Pages is "[S<n>] " and the material's whole title (decision 91).
test("RAC-2107 a source document's title in Pages is its label and the material's whole title", async t => {
  const headings = ["A".repeat(73) + "🙂" + "B".repeat(40), "🙂".repeat(300), "题".repeat(500)];
  const { sources } = await adoptedTitles(t, headings, "Titles");
  assert.deepEqual(sources, headings.map((heading, index) => `[S${index + 1}] ${heading}`));
});

test("RAC-2108 the summary's title is the whole project name and the suffix, and the body does not repeat the project's name", { timeout: 120_000 }, async t => {
  for (const project of ["🙂".repeat(60), "A".repeat(50) + "🙂".repeat(24), "项目".repeat(50)]) await t.test(`${[...project].length} characters`, async st => {
    const { summary, body } = await adoptedTitles(st, ["Brief"], project);
    assert.equal(summary, `${project} · 工作摘要`);
    assert.ok(!body.includes("项目："), "the title is whole, so the project's name does not lead the body");
  });
});

test('missing model preserves imported bodies, restart/retry does not re-read',async t=>{
  const dir=await home(t),id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  selectContextSources(dir,id,{sources:[{kind:'browser',selected:true,text:'Only October 8 is confirmed',url:'https://example.com/brief'}]});
  const ports={...pagesPorts(dir),model:async()=>({})};startContextJourney(dir,id,ports);let result=await waitContextJourney(dir,id);assert.equal(result.phase,'failed');assert.deepEqual(result.failure, { code: "actions.model_required", text_key: "common.error.model-required" });assert.equal(result.needs_model,true);const materialId=result.sources[0]!.references![0]!.source_id;
  startContextJourney(dir,id,{...pagesPorts(dir),readSource:async()=>{throw Error('must not read twice');},model:async()=>({completeText:async()=> onboardingProposal("Confirmed launch", "October 8", ["S1"])})});result=await waitContextJourney(dir,id);assert.equal(result.phase,'review');assert.equal(result.summary!.references[0]!.source_id,materialId);
  assert.throws(()=>contextSources([{kind:'browser',selected:true,url:'javascript:alert(1)',text:'x'}]),{ code: "actions.input_invalid", text_key: "workbench.material.error.url" });
  const cancelled=randomUUID();withContextJourneys(dir,s=>{const j=s.create(cancelled);j.phase='reading';s.save(j);});assert.equal(readContextJourney(dir,cancelled).phase,'failed');
});

test('empty project is real, idempotent, and has no implicit root Goal',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));
  const result=await adoptContextJourney(dir,id,{title:'从空白开始',blank:true},{...pagesPorts(dir)});assert.equal(result.phase,'complete');
  assert.equal(readProjectArrival(dir).projects[result.project_id]?.description??null,null,'a blank start has no introduction to show');
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>{assert.equal(catalog.listProjects().length,1);assert.equal(catalog.listProjects()[0]!.display_name,'从空白开始');});
  // There is no goal command in the new flow; inspect the actual project database and Goals' partition store (Batch 113-4).
  const projectId = result.project_id!;
  const storage = new LocalProjectDatabase(join(dir, "projects", projectId, "molis-work.db"));
  try {
    assert.equal(storage.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='goals'").get(), undefined,
      "the project database does not own Goals");
    const app = goalApplicationFor(storage, projectId);
    assert.notEqual(app.goalsStore, storage, "read the partition owned by Goals");
    app.projectOpened(projectId);
    const goals = () => app.goalEvents.listGoals({ project_id: projectId }).goals;
    assert.deepEqual(goals(), [], "a blank project has no implicit goal");
    const explicit = app.goalEvents.createIntent({ project_id: projectId, title: "手动新增", outcome: "仅核对本人创建的目标",
      actor_id: "web-user", actor_kind: "user", idempotency_key: "explicit-root", source_kind: "web" });
    assert.deepEqual(goals().map(goal => goal.goal_id), [explicit.goal.goal_id]);
  } finally { storage.close(); }
});

test('failed source read retains input and retry stages exactly one immutable snapshot',async t=>{
  const dir=await home(t),id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  selectContextSources(dir,id,{sources:[{kind:'browser',selected:true,text:'Preserved across restart'}]});
  const ports={...pagesPorts(dir),model:async()=>({completeText:async()=> onboardingProposal("Recovered", "Preserved across restart", ["S1"])})};
  startContextJourney(dir,id,{...ports,readSource:async()=>{throw Error('Temporary read failure');}});
  const failed=await waitContextJourney(dir,id);assert.equal(failed.phase,'failed');assert.equal(failed.sources[0]!.text,'Preserved across restart');
  startContextJourney(dir,id,ports);const recovered=await waitContextJourney(dir,id);assert.equal(recovered.phase,'review');assert.equal(recovered.summary!.references.length,1);
  assert.equal(recovered.summary!.references[0]!.original.sha256,createHash('sha256').update('# 网页内容\n\nPreserved across restart').digest('hex'));
});

test('Gmail reads only chosen account/time with real MIME body parsing; network requests stay on Gmail',async t=>{
  const dir=await home(t);
  await startService(dir, "gmail");
  await runWithMolisWorkHome(dir,async()=>{
    const connection=withConnectorConnections(dir,s=>s.createToken({serviceId:'gmail',displayName:'Fixture account',token:'fixture-token',accountLabel:'fixture@example.com'}));
    const calls:string[]=[];
    oauthNetwork(t,async(input,init)=>{
      const url=new URL(String(input));calls.push(url.href);assert.equal(url.origin,'https://gmail.googleapis.com');assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-token');
      if(url.pathname.endsWith('/messages')){assert.equal(url.searchParams.get('q'),'newer_than:7d -in:spam -in:trash');assert.equal(url.searchParams.get('maxResults'),'20');return Response.json({messages:[{id:'abc123'}]});}
      assert.equal(url.searchParams.get('format'),'full');return Response.json({payload:{mimeType:'multipart/mixed',headers:[{name:'Subject',value:'Launch details'}],parts:[{mimeType:'text/plain',body:{data:Buffer.from('Real full body content').toString('base64url')}},{mimeType:'text/plain',filename:'secret.txt',body:{data:Buffer.from('Attachment excluded').toString('base64url')}}]}});
    });
    const result=await readOnboardingMail(dir,{kind:'mail',service_id:'gmail',selected:true,connection_id:connection.connection_id,days:7});
    assert.equal(calls.length,2);const body=result.files[0]!.bytes!.toString();assert.match(body,/Real full body content/);assert.doesNotMatch(body,/Attachment excluded/);
  });
});

for (const mode of ["expired", "401", "401-repeated", "disconnect"] as const) {
  test(`W2-18-ONBOARDING-GMAIL-01 generic OAuth ${mode} stays on the selected account and stops on disconnect`, async t => {
    const dir = await home(t), served = await serveTestHost(t, { home: dir }), origin = served.origin;
    const localFetch = globalThis.fetch.bind(globalThis);
    const gmail: Array<{ url: string; authorization: string }> = [];
    const refreshes: string[] = [];
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    t.after(() => release.resolve());
    let rejected = false;
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(String(input)), authorization = new Headers(init?.headers).get("authorization") ?? "";
      if (url.origin === origin) return localFetch(input, init);
      if (url.origin === "https://oauth2.googleapis.com") {
        const form = new URLSearchParams(String(init?.body));
        const account = (form.get("refresh_token") ?? form.get("code") ?? "").slice(-1);
        assert.ok(["a", "b"].includes(account));
        assert.equal(form.get("client_id"), `fixture-app-${account}`);
        if (form.get("grant_type") === "refresh_token") {
          refreshes.push(account);
          return Response.json({ access_token: `fresh-${account}`, refresh_token: `refresh-${account}`, expires_in: 3600 });
        }
        return Response.json({ access_token: `access-${account}`, refresh_token: `refresh-${account}`, expires_in: 3600 });
      }
      if (url.origin === "https://openidconnect.googleapis.com") return Response.json({ sub: `account-${authorization.slice(-1)}`, email: `${authorization.slice(-1)}@example.test` });
      assert.equal(url.origin, "https://gmail.googleapis.com");
      if (url.pathname.endsWith("/profile")) return Response.json({ emailAddress: `${authorization.slice(-1)}@example.test` });
      gmail.push({ url: url.href, authorization });
      if (url.pathname.endsWith("/messages")) {
        if (mode === "401" && !rejected || mode === "401-repeated") { rejected = true; return Response.json({}, { status: 401 }); }
        assert.equal(url.searchParams.get("q"), "newer_than:7d -in:spam -in:trash");
        return Response.json({ messages: mode === "disconnect" ? [{ id: "one" }, { id: "two" }] : [{ id: "one" }] });
      }
      if (mode === "disconnect") { entered.resolve(); await release.promise; }
      return Response.json({ payload: { mimeType: "text/plain", body: { data: Buffer.from("Selected account mail").toString("base64url") } } });
    };
    oauthNetwork(t, asOAuthAnswer(transport));
    const authorize = async (account: string) => {
      const begun = await served.web.post<{ authorization_url: string; connection_id: string }>("/api/settings/connectors/methods/oauth/start",
        { service_id: "gmail", display_name: account, client_id: `fixture-app-${account}`, client_secret: "fixture-only" });
      const returned = new URL("/api/feed/connectors/gmail/oauth/callback", origin);
      returned.searchParams.set("state", new URL(begun.authorization_url).searchParams.get("state")!); returned.searchParams.set("code", `code-${account}`);
      await served.web.post("/api/settings/connectors/methods/oauth/complete", { returned_url: returned.href });
      return withConnectorConnections(dir, store => store.require(begun.connection_id, "gmail"));
    };
    const a = await authorize("a"), b = await authorize("b");
    if (mode === "expired") runWithMolisWorkHome(dir, () => createFileSecretStore().put(b.expires_ref!, "1"));
    const source = { kind: "mail" as const, service_id: "gmail", selected: true, connection_id: b.connection_id, days: 7 as const };
    if (mode === "disconnect") {
      const pending = readOnboardingMail(dir, source);
      await entered.promise;
      withConnectorConnections(dir, store => store.disconnect(b.connection_id));
      release.resolve();
      await assert.rejects(pending, { code: "actions.conflict", text_key: "workbench.context-onboarding.error.mail-changed" });
      assert.equal(gmail.length, 2, "the second message was never requested");
      await assert.rejects(readOnboardingMail(dir, source), { code: "actions.input_invalid", text_key: "workbench.context-onboarding.error.mail-reconnect" });
      assert.equal(gmail.length, 2);
    } else if (mode === "401-repeated") {
      await assert.rejects(readOnboardingMail(dir, source), { code: "actions.forbidden", text_key: "workbench.context-onboarding.error.mail-permission", recovery: "reconnect" });
      assert.deepEqual(refreshes, ["b"]);
      assert.equal(gmail.length, 2, "a second 401 is surfaced rather than refreshed again");
    } else {
      const read = await readOnboardingMail(dir, source);
      assert.equal(read.name, "Gmail · b@example.test");
      assert.match(read.files[0]!.bytes!.toString(), /Selected account mail/);
      assert.deepEqual(refreshes, ["b"]);
      assert.equal(gmail.at(-1)!.authorization, "Bearer fresh-b");
    }
    assert.ok(gmail.every(call => call.authorization.endsWith("-b")), "no other saved account is used");
    assert.equal(runWithMolisWorkHome(dir, () => createFileSecretStore().get(a.credential_ref!)), "access-a");
  });
}

async function waitForContext(read: () => Promise<ContextJourney>, condition: (round: ContextJourney) => boolean) {
  for (let step = 0; step < 240; step++) {
    const round = await read();
    if (condition(round)) return round;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail("the onboarding round did not reach its expected state");
}

const contextSettled = (round: ContextJourney) => round.phase === "review" || round.phase === "failed";

test("QEA-130 a finished onboarding summary cannot become reviewable after its model changes while Todo is still running", { timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "molis-context-model-change-")), id = randomUUID();
  const pendingTodo = Promise.withResolvers<void>();
  let todoSent = false, summaries = 0;
  const model = await recordingTextModel(t, dir, async request => {
    if (wireSystem(request).includes(TODO_BASIC.body.slice(0, 80))) {
      todoSent = true;
      await pendingTodo.promise;
      return JSON.stringify({ reference_only: [], candidates: [] });
    }
    const title = ++summaries === 1 ? "原模型摘要" : "当前模型摘要";
    return JSON.stringify({ title, body: "项目进度与后续事项", cited: ["S1"] });
  });
  const served = await serveTestHost(t, { home: dir });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const route = "/api/onboarding/context", journey = `${route}/${id}`;
  const read = () => served.web.get<ContextJourney>(journey);
  const projects = async () => (await served.web.get<{ projects: Array<{ project_id: string }> }>("/api/settings/projects")).projects;
  const materials = "本周跟进项目进度，记录待决定的日期与负责人。";
  // Todo drafts only where the drafting partition has it (batch 108): the personal space starts with Schedule alone.
  await addProjectPlugin(served.web, "personal", builtinPluginUuid("todo"));
  try {
    await served.web.post(route, { id });
    await served.web.post(`${journey}/selection`, { sources: [{ kind: "browser", selected: true, text: materials }] });
    await served.web.post(`${journey}/start`, {});
    const pending = await waitForContext(read, round => todoSent && round.synthesis?.completed === 1 && round.drafts?.status === "pending");
    assert.equal(pending.summary, null, "the completed model response is waiting for the side result before publishing");
    assert.equal(summaries, 1);
    await served.web.post("/api/settings/models/local-only", {
      display_name: "本机 HTTP 模型", base_url: model.base, api_format: "anthropic-messages", enabled: true, prompt_cache: "off",
      models: [{ model_id: "replacement-fixture-model", enabled: true }],
    });
  } finally { pendingTodo.resolve(); }
  const failed = await waitForContext(read, contextSettled);
  assert.deepEqual([failed.phase, failed.summary], ["failed", null]);
  assert.deepEqual(failed.failure, { code: "actions.configuration_changed", text_key: "workbench.host-complete-text.error.configuration-changed" });
  const keptReference = failed.sources[0]?.references?.[0];
  assert.ok(keptReference);
  const keptText = await served.web.get<{ text: string }>(`${journey}/text/${keptReference.text.sha256}`);
  assert.equal(keptText.text, `# 网页内容\n\n${materials}`);
  assert.equal((await projects()).some(project => project.project_id === failed.project_id), false);
  await served.web.post(`${journey}/start`, {});
  const ready = await waitForContext(read, contextSettled);
  assert.deepEqual([ready.id, ready.phase, ready.summary?.title, ready.project_id], [id, "review", "当前模型摘要", failed.project_id]);
  assert.equal((await projects()).some(project => project.project_id === ready.project_id), false);
  assert.equal(summaries, 2);
});

test("QEA-132 a model change during real onboarding note staging prevents publication and permits retry", { timeout: 60_000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "molis-context-note-model-"))), id = randomUUID();
  const marker = "QEA132_NOTES";
  let notes = 0;
  const model = await recordingTextModel(t, dir, request => {
    const prompt = wireSystem(request);
    if (prompt.includes(TODO_BASIC.body.slice(0, 80))) return JSON.stringify({ reference_only: [], candidates: [] });
    if (prompt.includes(marker)) return ++notes === 1 ? "# 失效笔记\n原结果 [S1]" : "# 新笔记\n跟进项目进度 [S1]";
    return JSON.stringify({ title: "当前模型摘要", body: "保留的项目进度", cited: ["S1"] });
  });
  homeAgentDefinitions(dir).prompts.save("system:onboarding/onboarding.notes", `${marker} 整理已给的材料及来源。`, allowedEditor("person"));
  const served = await serveTestHost(t, { home: dir });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const route = "/api/onboarding/context", journey = `${route}/${id}`;
  const read = () => served.web.get<ContextJourney>(journey);
  const notesDirectory = join(dir, CONTEXT_ONBOARDING_HOME_STORE.path, "journeys", id, "notes");
  const resume = Promise.withResolvers<void>(), realWrite = fs.writeFile;
  let written: string | undefined;
  // Hold only the first real note I/O, after its bytes have been written. Releasing lets production decide whether to publish it.
  const writing = t.mock.method(fs, "writeFile", async (...args: Parameters<typeof fs.writeFile>) => {
    await realWrite(...args);
    if (!written && typeof args[0] === "string" && args[0].startsWith(notesDirectory + "/")) {
      written = args[0];
      await resume.promise;
    }
  });
  syncBuiltinESMExports();
  try {
    await served.web.post(route, { id });
    await served.web.post(`${journey}/selection`, { sources: [{ kind: "browser", selected: true, text: "Ordinary project work with a date and owner.\n".repeat(3_000) }] });
    await served.web.post(`${journey}/start`, {});
    const pending = await waitForContext(read, round => Boolean(written) || round.phase === "failed");
    assert.ok(written, pending.error ?? "the first note was not staged");
    assert.match(await fs.readFile(written, "utf8"), /失效笔记/);
    assert.deepEqual([pending.synthesis?.completed, pending.synthesis?.notes], [0, []]);
    await served.web.post("/api/settings/models/local-only", {
      display_name: "本机 HTTP 模型", base_url: model.base, api_format: "anthropic-messages", enabled: true, prompt_cache: "off",
      models: [{ model_id: "replacement-fixture-model", enabled: true }],
    });
  } finally {
    resume.resolve();
    writing.mock.restore();
    syncBuiltinESMExports();
  }
  const failed = await waitForContext(read, contextSettled);
  assert.deepEqual([failed.phase, failed.summary, failed.synthesis?.completed, failed.synthesis?.notes], ["failed", null, 0, []]);
  assert.deepEqual(failed.failure, { code: "actions.configuration_changed", text_key: "workbench.host-complete-text.error.configuration-changed" });
  assert.deepEqual(await fs.readdir(notesDirectory), [], "the rejected note and temporary file are both gone");
  await served.web.post(`${journey}/start`, {});
  const ready = await waitForContext(read, contextSettled);
  assert.deepEqual([ready.id, ready.phase, ready.summary?.title], [id, "review", "当前模型摘要"]);
  assert.deepEqual(ready.sources[0]?.references?.map(ref => ref.text), failed.sources[0]?.references?.map(ref => ref.text));
  const published = await fs.readdir(notesDirectory);
  assert.ok(published.length >= 2);
  for (const name of published) {
    const note = JSON.parse(await fs.readFile(join(notesDirectory, name), "utf8"));
    assert.match(note.body, /^# 新笔记/u);
    assert.equal(note.truncated, false);
  }
  assert.equal(ready.summary?.truncated, false);
});

test('HTTP control gate, persisted selection, Google PKCE start, cancellation and callback resume correct journey',async t=>{
  const dir=await home(t),id=randomUUID(),token='onboarding-control-test';/* Each write is the person's action through the page's door (B9), so the router answers with a Host. */const host=new MolisWorkLocalHost({homeDirectory:dir,completeText:null});hosts.set(dir,host);const handle=createContextOnboardingHttp({...pagesPorts(dir),model:async()=>({})},host);
  await startService(dir, "gmail");
  const keys=new Map<string,LocalMutationState>();
  const server=createServer((req,res)=>{const url=new URL(req.url!,'http://127.0.0.1');if(!authorizeLocalWebRequest(req,res,url,token,keys))return;void runWithMolisWorkHome(dir,async()=>{if(await handle(req,res,url,dir))return;if(await handleConnectorApiMethodsHttp(req,res,url,dir,()=>{},async()=>{}))return;if(await handleLocalConnectorsSettingsHttp(req,res,url,dir))return;res.writeHead(404);res.end();}).catch(error=>{res.writeHead(500);res.end(JSON.stringify({error:error.message}));});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));const address=server.address() as {port:number};const origin='http://127.0.0.1:'+address.port;
  const post=async(path:string,body:unknown)=>fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json','x-molis-work-control-token':token,'x-molis-work-idempotency-key':randomUUID()},body:JSON.stringify(body)});
  /* The generic flow's authorization and token requests leave by sendPublicHttps; only Google's answers are faked. */
  oauthNetwork(t,asOAuthAnswer(async input=>{const url=new URL(String(input));if(url.origin==='https://oauth2.googleapis.com')return Response.json({access_token:'test-access',refresh_token:'test-refresh',expires_in:3600});if(url.origin==='https://openidconnect.googleapis.com')return Response.json({sub:'account-test',email:'test@example.com'});return Response.json({emailAddress:'test@example.com'});}));
  const start=async(name:string)=>{const response=await post('/api/settings/connectors/methods/oauth/start',{service_id:'gmail',display_name:name,client_id:'fixture.apps.googleusercontent.com',client_secret:'fixture-only',onboarding_id:id});assert.equal(response.status,200);const begun=await response.json() as {authorization_url:string;connection_id:string};return {...begun,state:new URL(begun.authorization_url).searchParams.get('state')!};};
  const callback='/api/feed/connectors/gmail/oauth/callback';
  assert.equal((await fetch(origin+'/api/onboarding/context',{method:'POST',body:'{}'})).status,403);
  await post('/api/onboarding/context',{id});await post('/api/onboarding/context/'+id+'/selection',{sources:[{kind:'mail',service_id:'gmail',selected:true,days:7}],auto_start:true});
  const metadata=await(await fetch(origin+'/api/onboarding/context')).json();assert.equal(metadata.resume.id,id);assert.equal(metadata.resume.title,null);assert.ok(Array.isArray(metadata.mailboxes) && metadata.mailboxes.some((m: { service_id: string }) => m.service_id === 'gmail'));assert.equal(metadata.gmail_configured, undefined);
  const begun=await start('One');
  const consent=new URL(begun.authorization_url);assert.equal(consent.hostname,'accounts.google.com');assert.equal(consent.searchParams.get('code_challenge_method'),'S256');assert.equal(consent.searchParams.get('redirect_uri'),origin+callback);
  const cancelled=await fetch(origin+callback+'?error=access_denied&state='+begun.state,{redirect:'manual'});assert.equal(cancelled.status,302);assert.match(cancelled.headers.get('location')!,new RegExp('journey='+id+'&oauth=cancelled'));assert.equal(readContextJourney(dir,id).auto_start,false);/* A late code for a finished state is refused before any exchange; the login's window says it did not finish. */const late=await fetch(origin+callback+'?code=late-code&state='+begun.state,{redirect:'manual'});assert.equal(late.status,400);assert.equal(callbackEnding(await late.text())?.[0],'failed');assert.equal(readContextJourney(dir,id).auto_start,false);assert.equal(readContextJourney(dir,id).oauth_status,'cancelled');
  const begun2=await start('Two');
  const done=await fetch(origin+callback+'?code=fixture-code&state='+begun2.state,{redirect:'manual'});assert.equal(done.status,302);assert.match(done.headers.get('location')!,/oauth=connected/);assert.equal(readContextJourney(dir,id).sources[0]!.connection_id,begun2.connection_id);
  // Replaying a completed callback exchanges nothing and keeps the connection it already made.
  const replay=await fetch(origin+callback+'?code=fixture-code&state='+begun2.state,{redirect:'manual'});assert.equal(replay.status,400);assert.equal(callbackEnding(await replay.text())?.[0],'failed');assert.equal(readContextJourney(dir,id).sources[0]!.connection_id,begun2.connection_id);
  const expired=await start('Three');
  const clock=t.mock.method(Date,'now',(now=>()=>now()+11*60_000)(Date.now.bind(Date)));
  const timedOut=await fetch(origin+callback+'?code=unused&state='+expired.state,{redirect:'manual'});
  clock.mock.restore();
  assert.equal(timedOut.status,302);assert.match(timedOut.headers.get('location')!,new RegExp('journey='+id+'&oauth=failed'));assert.deepEqual(readContextJourney(dir,id).failure, { code: "actions.reauthorize", text_key: "common.error.connection-required" });
  const older=await start('Four');
  const newer=await start('Five');
  await fetch(origin+callback+'?error=access_denied&state='+older.state,{redirect:'manual'});
  assert.equal(readContextJourney(dir,id).oauth_state,newer.state);assert.equal(readContextJourney(dir,id).oauth_status,'pending');
  await post('/api/onboarding/context/'+id+'/selection',{sources:[{kind:'mail',service_id:'gmail',selected:false,days:7}],auto_start:false});
  await fetch(origin+callback+'?code=unused&state='+newer.state,{redirect:'manual'});
  assert.equal(readContextJourney(dir,id).oauth_status,'cancelled');assert.equal(readContextJourney(dir,id).sources[0]!.selected,false);
});

test('abandoned OAuth expires on resume without losing selected materials',async t=>{
  const dir=await home(t),id=randomUUID();withContextJourneys(dir,s=>{const j=s.create(id);j.sources=[{kind:'browser',selected:true,text:'Retained work'}];j.oauth_status='pending';j.oauth_expires_at=Date.now()-1;j.auto_start=true;s.save(j);});
  const resumed=readContextJourney(dir,id);assert.equal(resumed.oauth_status,'failed');assert.equal(resumed.auto_start,false);assert.deepEqual(resumed.failure, { code: "actions.reauthorize", text_key: "common.error.connection-required" });assert.equal(resumed.sources[0]!.text,'Retained work');
  assert.equal(withContextJourneys(dir,s=>s.get(id)).oauth_status,'failed');
});

test('creation failure after project registration resumes exactly that project, and materials-only remains usable without AI',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));selectContextSources(dir,id,{sources:[{kind:'browser',selected:true,text:'Fixture preserved body'}]});
  startContextJourney(dir,id,{...pagesPorts(dir),model:async()=>({})});await waitContextJourney(dir,id);
  const failAfterCreate:typeof withCatalog=async(options,operation)=>{await withCatalog(options,operation);throw new Error('Simulated response loss after project creation');};
  const first=await adoptContextJourney(dir,id,{title:'Without AI',materials_only:true},{...pagesPorts(dir),withCatalog:failAfterCreate});assert.deepEqual(first.failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
  const second=await adoptContextJourney(dir,id,{title:'retry ignored',materials_only:true},{...pagesPorts(dir)});assert.equal(second.phase,'complete',second.error??'');assert.equal(second.error,null);
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>{assert.equal(catalog.listProjects().length,1);assert.equal(catalog.listProjects()[0]!.display_name,'Without AI');});
  const pages=openPagesStore(dir,second.project_id!);try{assert.equal(pages.list().length,2);assert.match(JSON.stringify(pages.list()),/Fixture preserved body/);}finally{pages.close();}
});

// RAC-661 (PG-031), now contract-design §2.5: the Host keeps materials only by the action a plugin declares it keeps `documents` with,
// never by a same-named capability another plugin offers; with no such plugin nothing is made, the project included, and adoption says why.
test('RAC-661 adoption writes no document and makes no project when no plugin declares it keeps documents, even if another provider has Pages actions', async t => {
  const dir = await home(t), id = randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'browser', selected: true, text: 'A body for no Pages' }] });
  const base = pagesPorts(dir);
  const ports = { ...base, model: async () => ({ completeText: async () => onboardingProposal("No Pages", "A body for no Pages", ["S1"]) }) };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id); assert.equal(ready.phase, 'review');
  const invoked: string[] = [];
  const noKeeper = { ...ports, takers: <K extends Parameters<typeof onboardingTakers>[0]>(kind: K): readonly OnboardingTaker<K>[] => kind === 'documents' ? [] : onboardingTakers(kind),
    actions: async (home: string, projectId: string, original_file?: { path: string; install_id: string }): Promise<BoundActionClient> => {
      const client = await base.actions(home, projectId, original_file);
      // The directory shows Pages' actions only under another provider's id.
      return fakeBoundActionClient({ discover: async () => (await client.discover()).map(view => view.capability_id.startsWith('pages.') ? { ...view, provider: { ...view.provider, provider_id: '61c0e80f-109e-4dc0-b238-d19a36b6b842' } } : view),
        invoke: async (definition, input, control) => { invoked.push(definition.capability_id); return client.invoke(definition, input, control); } });
    },
    take: async (home: string, projectId: string, definition: ActionDefinition) => { invoked.push(definition.capability_id); return base.take(home, projectId, definition); } };
  await assert.rejects(adoptContextJourney(dir, id, { title: ready.summary!.title, body: ready.summary!.body }, noKeeper), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
  assert.deepEqual(invoked, []);
  assert.equal(readContextJourney(dir, id).phase, 'review', 'the person stays where they were');
  await base.withCatalog({ homeDirectory: dir }, catalog => assert.equal(catalog.listProjects().length, 0));
});

test('ordinary entry can discover unfinished work without empty or completed attempts hiding it',async t=>{
  const dir=await home(t),active=randomUUID(),empty=randomUUID(),completed=randomUUID();
  withContextJourneys(dir,s=>s.create(active));
  selectContextSources(dir,active,{sources:[{kind:'browser',selected:true,text:'Unsummarized work'}]});
  withContextJourneys(dir,s=>{s.create(empty);const j=s.create(completed);j.phase='complete';s.save(j);assert.equal(s.latestIncomplete()!.id,active);});
  const other=await home(t);assert.equal(withContextJourneys(other,s=>s.latestIncomplete()),null);
});

test('partial failure can be adjusted and retried while successful material snapshots stay fixed',async t=>{
  const dir=await home(t),id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  selectContextSources(dir,id,{sources:[{kind:'browser',selected:true,text:'First confirmed fact'},{kind:'chat',selected:true,files:[await staged(dir,id,'chat.txt','Second confirmed fact')]}]});
  let browserReads=0,chatReads=0;
  const ports={...pagesPorts(dir),readSource:async(h:string,s:Parameters<typeof readContextSource>[1])=>{if(s.kind==='browser')browserReads++;if(s.kind==='chat'&&++chatReads===1)throw Error('Temporary chat import failure');return readContextSource(h,s);},model:async()=>({completeText:async()=> onboardingProposal("Work", "Confirmed fact", ["S1"])})};
  startContextJourney(dir,id,ports);let j=await waitContextJourney(dir,id);assert.equal(j.phase,'review');assert.deepEqual(j.sources[1]!.failure, { code: "actions.execution_failed", text_key: "common.error.internal" });const savedId=j.sources[0]!.references![0]!.source_id;
  j=reopenContextJourney(dir,id);assert.ok(j.summary,'existing draft survives until user starts again');selectContextSources(dir,id,{sources:j.sources});
  startContextJourney(dir,id,ports);j=await waitContextJourney(dir,id);assert.equal(j.summary!.references.length,2);assert.equal(browserReads,1);assert.equal(chatReads,2);assert.equal(j.sources[0]!.references![0]!.source_id,savedId);
  j=reopenContextJourney(dir,id);j.sources[0]!.text='Changed scope';j.sources[1]!.selected=false;
  selectContextSources(dir,id,{sources:j.sources});startContextJourney(dir,id,ports);j=await waitContextJourney(dir,id);
  assert.equal(browserReads,2);assert.equal(chatReads,2,'unselected chat must not be read');assert.equal(j.summary!.references.length,1);assert.match(await contextReferenceText(dir,id,j.summary!.references[0]!.text.sha256),/Changed scope/);assert.notEqual(j.summary!.references[0]!.source_id,savedId);
});

test('interrupted blank adoption resumes persisted acceptance without requiring a nonexistent summary',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));
  const failAfterCreate:typeof withCatalog=async(options,operation)=>{await withCatalog(options,operation);throw Error('Lost creation response');};
  const accepted=await adoptContextJourney(dir,id,{title:'Accepted blank project',blank:true},{...pagesPorts(dir),withCatalog:failAfterCreate});assert.equal(accepted.phase,'failed');assert.equal(accepted.summary,null);
  withContextJourneys(dir,s=>{const j=s.get(id);j.phase='adopting';s.save(j);});
  const recovered=readContextJourney(dir,id);assert.equal(recovered.phase,'failed');assert.equal(recovered.adoption!.title,'Accepted blank project');
  assert.throws(()=>reopenContextJourney(dir,id),{ code: "onboarding.context.invalid", text_key: "common.error.invalid" });assert.throws(()=>startContextJourney(dir,id,{...pagesPorts(dir)}),{ code: "onboarding.context.invalid", text_key: "common.error.invalid" });
  const saved=await adoptContextJourney(dir,id,{}, {...pagesPorts(dir)});assert.equal(saved.phase,'complete');assert.equal(saved.project_id,accepted.project_id);
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>assert.equal(catalog.listProjects().length,1));
  const pages=openPagesStore(dir,saved.project_id!);try{assert.equal(pages.list().length,1);assert.equal(pages.get(saved.summary_open!.id).title,'Accepted blank project · 工作摘要');}finally{pages.close();}
});


test('blank start after a prior summary never adopts old sources, including a failed-save retry',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>{const j=s.create(id);j.phase='review';j.summary={title:'Old summary',body:'Old facts [S1]',truncated: false, references:refs};s.save(j);});
  reopenContextJourney(dir,id);
  const failAfterCreate:typeof withCatalog=async(options,operation)=>{await withCatalog(options,operation);throw Error('Response lost');};
  const failed=await adoptContextJourney(dir,id,{title:'Blank after summary',blank:true},{...pagesPorts(dir),withCatalog:failAfterCreate});assert.equal(failed.phase,'failed');
  const result=await adoptContextJourney(dir,id,{},pagesPorts(dir));assert.equal(result.phase,'complete');assert.deepEqual(result.artifact_references,[]);
  const pages=openPagesStore(dir,result.project_id!);try{assert.equal(pages.list().length,1);assert.doesNotMatch(JSON.stringify(pages.get(result.summary_open!.id).body),/Old facts|Alpha/);}finally{pages.close();}
});

// No limits on a round (user 2026-10-22, replaces slice 90's 200 files / 50 MB / 20 MB): the selection names staged files by digest,
// however many; a file's bytes never travel in the selection, and reading queues the files one at a time.
test('ONB-LIM-02 a round has no file count or size limit, and its selection carries only staged digests',()=>{
  const many=Array.from({length:1000},(_,i)=>({path:'f-'+i+'.md',staged:createHash('sha256').update(String(i)).digest('hex')}));
  assert.equal(contextSources([{kind:'files',selected:true,files:many}])[0]!.files!.length,1000);
  assert.throws(()=>contextSources([{kind:'files',selected:true,files:[{path:'inline.md',data:Buffer.from('x').toString('base64')}]}]),{ code: "actions.input_invalid", text_key: "workbench.context-onboarding.error.select-again" });
  assert.throws(()=>contextSources([{kind:'files',selected:true,files:[{path:'other.md',staged:'../files/'+'a'.repeat(55)}]}]),{ code: "actions.input_invalid", text_key: "workbench.context-onboarding.error.select-again" });
});

test('ONB-LIM-03 a round of 300 files is read one by one and adopted whole: every material in Pages and the 成果库, staging cleared',{timeout:240_000},async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));
  const files=[];for(let i=0;i<300;i++)files.push(await staged(dir,id,'notes/n-'+i+'.md','# Note '+i+'\n\nFact number '+i+'.'));
  selectContextSources(dir,id,{sources:[{kind:'files',selected:true,files}]});
  const seen:number[]=[],bytes:{done:number;total:number}[]=[];const ports={...pagesPorts(dir),model:async()=>({})};
  const timer=setInterval(()=>{const j=withContextJourneys(dir,s=>s.get(id)),r=j.sources[0]?.reading;if(r){seen.push(r.done);bytes.push(j.reading_bytes!);}},5);t.after(()=>clearInterval(timer));
  startContextJourney(dir,id,ports);const read=await waitContextJourney(dir,id);clearInterval(timer);
  assert.equal(read.phase,'failed');assert.equal(read.needs_model,true);assert.equal(read.sources[0]!.references!.length,300);assert.equal(read.sources[0]!.reading,undefined);
  assert.ok(seen.some(n=>n>0&&n<300),'the checkpoint says how far reading has come');
  // ONB-LIM-10: how far by bytes, of a total known before the first file is read.
  const sizes=read.sources[0]!.references!.reduce((n,r)=>n+r.original.size_bytes,0);
  assert.ok(bytes.length&&bytes.every(b=>b.total===sizes&&b.done<=b.total),JSON.stringify(bytes.slice(0,3)));assert.ok(bytes.some(b=>b.done>0&&b.done<sizes),'bytes read part-way are counted');
  assert.deepEqual(read.reading_bytes,{done:sizes,total:sizes});
  assert.ok(JSON.stringify(withContextJourneys(dir,s=>s.get(id))).length<300*1_000,'the journey row names materials by digest, without their text');
  const adopted=await adoptContextJourney(dir,id,{title:'Three hundred',materials_only:true},ports);assert.equal(adopted.phase,'complete',adopted.error??'');
  const pages=openPagesStore(dir,adopted.project_id!);try{assert.equal(pages.list().length,301);}finally{pages.close();}
  assert.equal(adopted.artifact_references!.length,301);
  await assert.rejects(stat(join(dir,'context-onboarding','journeys',id)),{code:'ENOENT'});
});

// RAC-660 (PG-031): Pages makes each part's body and saves it (its body_from_markdown and documents.import, found in the directory);
// the Host builds no Pages body.
test('ONB-LIM-04 a file over 6 MB with over 2 MB of text reaches adoption whole: its original in the 成果库\'s store, its whole text in Pages parts',{timeout:240_000},async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));
  const big='# Big notes\n\n'+Array.from({length:120_000},(_,i)=>'Line '+i+' of the long record, with ordinary work context.').join('\n')+'\nEND OF BIG FILE\n';
  assert.ok(Buffer.byteLength(big)>6_000_000);
  selectContextSources(dir,id,{sources:[{kind:'files',selected:true,files:[await staged(dir,id,'big.md',big)]}]});
  const ports={...pagesPorts(dir),model:async()=>({})};
  startContextJourney(dir,id,ports);const read=await waitContextJourney(dir,id);assert.equal(read.sources[0]!.references!.length,1);
  assert.equal(read.sources[0]!.references![0]!.text.chars,big.trim().length,'the whole text is read, not its first 2 MB');
  const adopted=await adoptContextJourney(dir,id,{title:'Big',materials_only:true},ports);assert.equal(adopted.phase,'complete',adopted.error??'');
  const pages=openPagesStore(dir,adopted.project_id!);try{
    const parts=pages.list().filter(d=>d.id!==adopted.summary_open!.id).sort((a,b)=>a.title.localeCompare(b.title,'en',{numeric:true}));
    assert.ok(parts.length>1);assert.ok(parts.every((d,i)=>d.title.endsWith(` · 第 ${i+1} / ${parts.length} 部分`)),parts.map(d=>d.title).join(', '));
    const text=parts.map(d=>JSON.stringify(pages.get(d.id).body)).join('');
    assert.match(text,/原标题：Big notes/);assert.match(text,/Line 119999 of the long record/);assert.match(text,/END OF BIG FILE/);
  }finally{pages.close();}
  const actions=await ports.actions(dir,adopted.project_id);
  const stored=await actions.invoke(artifactsActions.read,{reference:adopted.artifact_references![0]!});const payload=stored.selected!.payload as {original_file:{data_base64?:string;sha256?:string;size_bytes?:number}};
  assert.equal(payload.original_file.data_base64,undefined,'over 6 MB, the original is kept by reference');
  assert.equal(payload.original_file.size_bytes,Buffer.byteLength(big));assert.equal(payload.original_file.sha256,createHash('sha256').update(big).digest('hex'));
});

test('RAC-617 PG-088 a real Pages body_too_large refusal is halved by the plugin that keeps documents and all source text is saved in order',{timeout:240_000},async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({homeDirectory:dir,completeText:null}).close();
  withContextJourneys(dir,s=>s.create(id));
  // Below the unchanged 400,000-character first part and 1,000,000-character action input bounds, but the many headings expand
  // past Pages' real 1,500,000-character body bound. Distinct facts reveal any lost, repeated or reordered passage after halving.
  const facts=Array.from({length:25_000},(_,i)=>'fact-'+String(i).padStart(5,'0'));
  const markdown=facts.map(fact=>'# '+fact).join('\n\n')+'\n';
  selectContextSources(dir,id,{sources:[{kind:'files',selected:true,files:[await staged(dir,id,'dense.md',markdown)]}]});
  // Pages halves the refused part itself now (contract-design §2.5); the order of its conversions is in tests/pages-onboarding-documents.test.ts.
  const ports={...pagesPorts(dir),model:async()=>({})};
  startContextJourney(dir,id,ports);const read=await waitContextJourney(dir,id);
  const ref=read.sources[0]!.references![0]!;
  const source=await contextReferenceText(dir,id,ref.text.sha256);
  assert.equal(source,markdown.trim(),'the complete Markdown reached staging');
  const whole=`原标题：${ref.title}\n\n来源：${ref.path} · 版本 ${ref.version}\n\n${source}`;
  assert.ok(whole.length<400_000,'one original part reaches the real converter');
  const adopted=await adoptContextJourney(dir,id,{title:'Real conversion recovery',materials_only:true},ports);
  assert.equal(adopted.phase,'complete',adopted.error??'');
  const textOf=(value:unknown):string=>{
    const node=value as {text?:string;content?:unknown[]};
    return node.text??(node.content??[]).map(textOf).join('');
  };
  const pages=openPagesStore(dir,adopted.project_id!);try{
    const parts=pages.list().filter(d=>d.id!==adopted.summary_open!.id).sort((a,b)=>a.title.localeCompare(b.title,'en',{numeric:true}));
    assert.equal(parts.length,2);
    assert.ok(parts.every((d,i)=>d.title.endsWith(` · 第 ${i+1} / 2 部分`)),parts.map(d=>d.title).join(', '));
    const restored=parts.map(part=>{
      const body=pages.get(part.id).body;
      assert.ok(JSON.stringify(pagesBodyContent(body)).length<=1_400_000,'the persisted part fits onboarding and Pages');
      return textOf(body);
    }).join('');
    const metadata=`原标题：${ref.title}来源：${ref.path} · 版本 ${ref.version}`;
    assert.ok(restored.startsWith(metadata));
    assert.deepEqual(restored.slice(metadata.length).match(/fact-\d{5}/gu),facts,'all source facts survive in their original order');
    const expected=metadata+facts.join('');
    assert.equal(restored.replace(/[#\s]/gu,''),expected.replace(/\s/gu,''),'the entire visible text survives, including source metadata');
  }finally{pages.close();}
});

// A full disk is the machine's failure, not a file's (review 2026-10-22): the round stops at that file with a plain reason instead of
// marking it and every later file skipped, and 继续整理 goes on from it once there is room.
test('ONB-LIM-07 a full disk stops the round at the file it hit, and continuing reads on from that file with nothing skipped', async t => {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, s => s.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'browser', selected: true, text: 'unused: readSource answers' }] });
  let full = true;
  const files = () => [{ path: 'a.md', bytes: Buffer.from('# A\n\nFirst fact.') },
    { path: 'b.md', get bytes() { if (full) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); return Buffer.from('# B\n\nSecond fact.'); } },
    { path: 'c.md', bytes: Buffer.from('# C\n\nThird fact.') }];
  const ports = { ...pagesPorts(dir), readSource: async () => ({ name: 'test', locator: 'upload', files: files() }), model: async () => ({ completeText: async () => onboardingProposal("Work", "First fact.", ["S1"]) }) };
  startContextJourney(dir, id, ports);
  const stopped = await waitContextJourney(dir, id);
  assert.equal(stopped.phase, 'failed'); assert.deepEqual(stopped.failure, { code: "onboarding.context.disk_full", text_key: "workbench.context-onboarding.error.disk-full" });
  assert.equal(stopped.sources[0]!.reading?.done, 1, 'the checkpoint stands at the file the disk stopped');
  assert.equal(stopped.sources[0]!.issues, undefined, 'no file is marked skipped for the disk');
  full = false;
  startContextJourney(dir, id, ports);
  const done = await waitContextJourney(dir, id);
  assert.equal(done.phase, 'review', done.error ?? '');
  assert.deepEqual(done.sources[0]!.references!.map(ref => ref.path), ['a.md', 'b.md', 'c.md']);
  assert.deepEqual(done.sources[0]!.issues, []);
});

// Staging of rounds that will not use it goes (user 2026-10-22): a round left unfinished for 30 days, a finished one whose cleanup did
// not go through; a round still within 30 days and a directory that is no round's are left alone, and the idle round asks to choose again.
test('ONB-LIM-09 staging of a round left for 30 days or already finished is removed; a recent round keeps it and an idle one asks to choose again', async t => {
  const dir = await home(t), idle = randomUUID(), done = randomUUID();
  const roundDir = (id: string) => join(dir, 'context-onboarding', 'journeys', id);
  for (const id of [idle, done]) { withContextJourneys(dir, s => s.create(id)); await stageContextFile(dir, id, 'a.md', Buffer.from('# A\n\nFact.')); }
  withContextJourneys(dir, s => s.save({ ...s.get(done), phase: 'complete' }));
  const stranger = join(dir, 'context-onboarding', 'journeys', 'not-a-round'); await mkdir(stranger);
  assert.equal(await removeIdleJourneyStaging(dir), 1, 'only the finished round today');
  await assert.rejects(stat(roundDir(done)), { code: 'ENOENT' });
  assert.ok((await stat(roundDir(idle))).isDirectory(), 'a round within 30 days keeps its files');
  assert.equal(readContextJourney(dir, idle).requires_reselection, undefined);
  assert.equal(await removeIdleJourneyStaging(dir, Date.now() + 31 * 24 * 60 * 60_000), 1);
  await assert.rejects(stat(roundDir(idle)), { code: 'ENOENT' });
  const reopened = readContextJourney(dir, idle);
  assert.equal(reopened.requires_reselection, true); assert.deepEqual(reopened.failure, { code: "actions.expired", text_key: "common.error.conflict" });
  assert.ok((await stat(stranger)).isDirectory(), 'a directory that is no round is not this cleanup\'s');
});

// A round whose staging went asks to choose again: neither a start nor an adoption goes on, and what the round recorded stays as it was.
test('ONB-LIM-09 a round whose staging was removed refuses a start and keeps its record', async t => {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, s => { const j = s.create(id); j.staging_removed = true; s.save(j); });
  const kept = withContextJourneys(dir, s => s.get(id));
  assert.throws(() => startContextJourney(dir, id, pagesPorts(dir)), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
  assert.deepEqual(withContextJourneys(dir, s => s.get(id)), kept, 'the refused start changed nothing');
});

test('ONB-LIM-09 a round whose staging was removed refuses an adoption and keeps its record', async t => {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, s => { const j = s.create(id); j.staging_removed = true; j.phase = 'review'; j.summary = { title: 'Kept', body: 'Fact.', truncated: false, references: [] }; s.save(j); });
  const kept = withContextJourneys(dir, s => s.get(id));
  await assert.rejects(adoptContextJourney(dir, id, { title: 'Unsafe adoption' }, pagesPorts(dir)), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
  assert.deepEqual(withContextJourneys(dir, s => s.get(id)), kept, 'the refused adoption changed nothing');
});

test("the same saved failure is explained in each reader's language without changing the record", async t => {
  const dir = await home(t), id = randomUUID();
  const failure = { code: "material.invalid_document", text_key: "workbench.material.error.invalid-upload", text_args: { name: "月報 🙂.txt" } };
  withContextJourneys(dir, store => {
    const journey = store.create(id);
    journey.phase = "failed";
    journey.failure = failure;
    journey.sources = [{ kind: "files", selected: true, failure, issues: [{ path: failure.text_args.name, failure }] }];
    store.save(journey);
  });
  const views = ["zh", "en", "ja"].map(locale => runWithLocale(locale, () => readContextJourney(dir, id)));
  assert.equal(new Set(views.map(view => view.error)).size, 3);
  for (const view of views) {
    assert.ok(view.error?.includes(failure.text_args.name));
    assert.equal(view.sources[0]!.error, view.error);
    assert.equal(view.sources[0]!.issues![0]!.reason, view.error);
  }
  const saved = withContextJourneys(dir, store => store.get(id));
  assert.equal(saved.error, null);
  assert.deepEqual(saved.failure, failure);
  assert.deepEqual(saved.sources[0], { kind: "files", selected: true, failure, issues: [{ path: failure.text_args.name, failure }] });
});

// Keep the original Unicode boundary cases. Only arguments belong in the checkpoint, without any shortening.
const ROUND_VALUES = [
  "x".repeat(599) + "🙂" + "tail", "x" + "🙂".repeat(700), "🙂".repeat(700), "x".repeat(601),
  "x".repeat(599) + "🙂", "🙂".repeat(600), "x".repeat(600), "模型暂时不可用，请稍后重试",
];

/** A round whose overview fails where the model is asked, with `thrown`: the journey as the Host kept it. */
async function failedRound(t: TestContext, thrown: unknown) {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: "browser", selected: true, text: "Original mail body." }] });
  startContextJourney(dir, id, { ...pagesPorts(dir), model: async () => ({ completeText: async () => { throw thrown; } }) });
  const failed = await waitContextJourney(dir, id);
  assert.equal(failed.phase, "failed");
  const stored = withContextJourneys(dir, store => store.get(id));
  assert.equal(stored.error, null);
  assert.deepEqual(stored.failure, failed.failure);
  assert.ok(failed.error);
  return failed;
}

for (const [i, name] of ROUND_VALUES.entries()) {
  test(`RAC-2120 a failed round keeps the whole text argument and drops the diagnostic (case ${i + 1})`, async t => {
    const failure = { code: "material.invalid_document", text_key: "workbench.material.error.invalid-upload", text_args: { name } };
    const result = await failedRound(t, new ActionError(failure.code, "Upload rejected", failure));
    assert.deepEqual(result.failure, failure);
  });
  test(`RAC-2121 a failed round discards an uncoded diagnostic (case ${i + 1})`, async t => {
    assert.deepEqual((await failedRound(t, new Error(name))).failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
  });
}

test("RAC-2124 a non-Error round failure keeps only the generic refusal", async t => {
  assert.deepEqual((await failedRound(t, "x".repeat(700))).failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
});

test('RAC-2250 RAC-2252 a long project name is adopted whole by the start and by the project',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({homeDirectory:dir,completeText:null}).close();
  withContextJourneys(dir,store=>store.create(id));
  const wide='🟢'.repeat(500);
  const adopted=await adoptContextJourney(dir,id,{title:wide,blank:true},{...pagesPorts(dir)});assert.equal(adopted.phase,'complete',adopted.error??'');
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>assert.equal(catalog.listProjects().find(project=>project.project_id===adopted.project_id)?.display_name,wide,'the started project carries the name'));
  const over=randomUUID();withContextJourneys(dir,store=>store.create(over));
  await assert.rejects(adoptContextJourney(dir,over,{title:'   ',blank:true},{...pagesPorts(dir)}),{ code: "onboarding.context.invalid", text_key: "common.error.invalid" });
});

test('RAC-2253 a long project name is saved whole in the summary artifact title',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,store=>{const journey=store.create(id);journey.phase='review';journey.summary={title:'草稿',body:'正文',truncated: false, references:[]};store.save(journey);});
  const wide='🟢'.repeat(120);
  const adopted=await adoptContextJourney(dir,id,{title:wide,body:'正文'},{...pagesPorts(dir)});
  assert.equal(adopted.phase,'complete',adopted.error??'');
  assert.equal(adopted.artifact_references!.length,1);
  const actions=await pagesPorts(dir).actions(dir,adopted.project_id);
  const stored=await actions.invoke(artifactsActions.read,{reference:adopted.artifact_references![0]!});
  assert.ok(stored.selected);
  const title=stored.selected.title;
  assert.ok(title.includes(wide));
  assert.equal(title,uiText.text("workbench.context-onboarding-service.title-work-summary",{title:wide}));
  assert.equal(title.isWellFormed(),true,'no lone half character');
});

test('RAC-2250 the draft keeps a long title and checks its type',async t=>{
  const dir=await home(t),id=randomUUID();
  withContextJourneys(dir,store=>{const journey=store.create(id);journey.phase='review';journey.summary={title:'草稿',body:'正文',truncated: false, references:[]};store.save(journey);});
  const wide='🟢'.repeat(120);
  assert.equal(updateContextDraft(dir,id,{title:wide,body:'正文'}).summary?.title,wide);
  const longer = '🟢'.repeat(500);
  assert.equal(updateContextDraft(dir,id,{title:longer,body:'正文'}).summary?.title,longer);
  assert.throws(()=>updateContextDraft(dir,id,{title:33,body:'正文'}),{ code: "onboarding.context.invalid", text_key: "common.error.invalid" });
});

test('ONB-37 a code folder\'s source, config, scripts, docs and files with no or a stranger suffix are taken; only build output, hidden folders, secrets and unreadable kinds are left out', async () => {
  const { contextFileSkip } = await import('@molis-ai/molis-work-contracts/services/materials');
  const taken = ['src/main.ts', 'src/app.tsx', 'lib/util.js', 'tool.py', 'src/lib.rs', 'cmd/main.go', 'App.java', 'core.c', 'core.hpp', 'View.swift', 'scripts/run.sh',
    'index.html', 'site.css', 'config.yaml', 'Cargo.toml', 'pom.xml', 'package.json', 'README', 'LICENSE', 'Makefile', 'Dockerfile', '.gitignore', 'notes.weird-suffix', 'docs/guide.md', 'paper.pdf', 'brief.docx', 'budget.xlsx', 'deck.pptx', 'old.doc', 'old.xls', 'old.ppt', 'yarn.lock'];
  assert.deepEqual(taken.filter(path => contextFileSkip(path) !== null), [], 'ONB-37: every readable kind is taken, whatever its suffix');
  assert.deepEqual(['node_modules/x/index.js', 'dist/app.js', '.git/config', 'src/.cache/a.txt', '.DS_Store', '.gitignore/note.txt'].map(contextFileSkip), ['ignored', 'ignored', 'ignored', 'ignored', 'ignored', 'ignored']);
  assert.deepEqual(['.env', '.env.local', 'certs/server.pem', 'id_rsa', 'credentials.json', 'credentials.prod.json', 'service-account-prod.json', 'secrets.yaml', 'prod.tfstate', 'prod.tfvars'].map(contextFileSkip),
    ['secret', 'secret', 'secret', 'secret', 'secret', 'secret', 'secret', 'secret', 'secret', 'secret'], 'secrets are not sent because their folder was chosen');
  assert.deepEqual(['logo.png', 'demo.mp4', 'bundle.zip', 'app.wasm', 'budget.numbers'].map(contextFileSkip), ['unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable']);
  // The Host checks a selection with the same rule: a code file and a file with no suffix are accepted, a secret is refused.
  const metadata = (paths: string[]) => ({ files: paths.map(path => ({ path, size: 1, modified_ms: 1, identity: 'upload' })), skipped: 0, truncated: false });
  assert.equal(contextSources([{ kind: 'custom', selected: true, metadata: metadata(['src/main.ts', 'README', '.gitignore']) }])[0]!.metadata!.files.length, 3);
  assert.throws(() => contextSources([{ kind: 'custom', selected: true, metadata: metadata(['.env']) }]), { code: "actions.input_invalid", text_key: "common.error.invalid" });
});

test('ONB-44, BCD-16, BCD-17: the person\'s own code folder goes only to a plugin that declares it takes one, and only when ticked', async t => {
  const meta = (paths: string[]) => ({ files: paths.map(path => ({ path, size: 1, modified_ms: 1, identity: 'x' })), skipped: 0, truncated: false });
  assert.equal(codeRoot({ sources: [{ kind: 'custom', selected: true, path: '/code/app', metadata: meta(['package.json', 'src/a.ts']) }] }), '/code/app');
  assert.equal(codeRoot({ sources: [{ kind: 'custom', selected: true, path: '/code/app', metadata: meta(['notes.md', 'sub/package.json']) }] }), null, 'a build file deeper down does not make the folder a root');
  assert.equal(codeRoot({ sources: [{ kind: 'custom', selected: false, path: '/code/app', metadata: meta(['package.json']) }] }), null);
  for (const kind of ['downloads', 'documents', 'desktop'] as const)
    assert.equal(codeRoot({ sources: [{ kind, selected: true, path: '/Users/x/' + kind, metadata: meta(['package.json']) }] }), null, kind + ' is never handed over');
  // BCD-16: the takers are what Manifests declare. Of the plugins this build ships, Coding is the one that declares `code_root`.
  assert.deepEqual(onboardingTakers('code_root').map(taker => [taker.plugin_id, taker.take.capability_id, taker.take.action.audiences]), [['4195638c-0ef3-4d89-9f95-e97baad5e8c8', 'coding.onboarding.take', ['user']]]);
  // BCD-16: onboarding's Host code, page script and words name no plugin that takes a folder.
  const sourcesOf = (dir: string, match: RegExp) => readdirSync(dir).filter(name => match.test(name)).map(name => [name, readFileSync(join(dir, name), 'utf8')] as const);
  const scanned = [...sourcesOf('apps/local-host/src', /onboarding.*\.ts$/), ...sourcesOf('apps/workbench/src/scripts', /^context-onboarding.*\.ts$/),
    ...sourcesOf('apps/workbench/src/browser/onboarding', /\.ts$/)];
  assert.ok(scanned.length >= 10, 'the scan still has files to check');
  for (const [name, text] of scanned) assert.doesNotMatch(text, /\bcoding\b/i, name + ' names a plugin');
  for (const locale of ['zh', 'en']) {
    const words = Object.entries(JSON.parse(readFileSync(`apps/workbench/resources/locales/${locale}.json`, 'utf8')).messages as Record<string, string>);
    const onboarding = words.filter(([key]) => key.startsWith('workbench.context-onboarding.'));
    assert.ok(onboarding.length >= 200, `${locale} still has onboarding words to check`);
    for (const [key, text] of onboarding) assert.doesNotMatch(key + ' ' + String(text), /\bcoding\b/i, key);
  }

  const dir = await home(t), folder = join(dir, 'my-app');
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  await mkdir(folder); await writeFile(join(folder, 'package.json'), '{"name":"my-app"}'); await writeFile(join(folder, 'README.md'), '# My app\nShip the login page');
  // A taker as onboarding sees one: its declared action, called through a client bound to that action alone (§7.7 C1).
  const declared = onboardingTakers('code_root')[0]!, calls: { project: string; input: Record<string, unknown> }[] = [];
  const taker = { ...declared, plugin_id: builtinPluginUuid('risk'), surface: builtinPluginUuid("risk"), name: 'Test taker' };
  // The materials are kept first by the plugin that keeps documents (contract-design §2.5); every other call is the code-root taker's.
  const keeper = onboardingTakers('documents')[0]!, base = pagesPorts(dir);
  const take = async (home: string, project: string, definition: ActionDefinition): Promise<BoundActionClient> => {
    if (definition.capability_id === keeper.take.capability_id) return base.take(home, project, definition);
    assert.equal(definition.capability_id, 'coding.onboarding.take');
    return { discover: async () => [], discoverOne: async () => undefined, invoke: async (_definition, input) => { calls.push({ project, input: input as Record<string, unknown> }); return { open: { item_id: 'session-1', title: 'From getting started' } } as never; } };
  };
  const ports = { ...base, model: async () => ({ completeText: async () => onboardingProposal("My app", "Ship the login page.", ["S1"]) }),
    takers: <K extends Parameters<typeof onboardingTakers>[0]>(kind: K): readonly OnboardingTaker<K>[] =>
      kind === 'code_root' ? ([taker] as unknown as readonly OnboardingTaker<K>[]) : onboardingTakers(kind), take };
  const journeyOf = async (pick: string | undefined) => {
    const id = randomUUID(); withContextJourneys(dir, s => s.create(id));
    selectContextSources(dir, id, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json', 'README.md']),
      files: [await staged(dir, id, 'package.json', '{"name":"my-app"}'), await staged(dir, id, 'README.md', '# My app\nShip the login page')] }] });
    startContextJourney(dir, id, ports); const ready = await waitContextJourney(dir, id); assert.equal(ready.phase, 'review', ready.error ?? '');
    return adoptContextJourney(dir, id, { title: pick ? 'Ticked' : 'Not ticked', body: ready.summary!.body,
      ...pick ? { take: pick, code_root: '/tmp/not-the-folder', workspace_path: '/tmp/not-the-folder' } : {} }, ports);
  };
  const unticked = await journeyOf(undefined), ticked = await journeyOf(taker.plugin_id);
  assert.equal(ticked.phase, 'complete', ticked.error ?? ''); assert.deepEqual(ticked.adoption?.take, { plugin_id: taker.plugin_id, surface: taker.surface, code_root: folder, default_set: true });
  assert.deepEqual(ticked.take_result?.open, { item_id: 'session-1', title: 'From getting started' });
  await pagesPorts(dir).withCatalog({ homeDirectory: dir }, async catalog => {
    assert.ok(catalog.projectPluginMembership(ticked.project_id).plugins.includes(taker.plugin_id), 'the taker is in the project');
    const output = catalog.projectDirectories(ticked.project_id).directories.find(d => d.default)!;
    assert.equal(output.canonical_path, await realpath(folder), 'the folder is the default working directory, set by the Host');
    assert.equal(calls.length, 1); assert.equal(calls[0]!.project, ticked.project_id);
    assert.deepEqual(calls[0]!.input.code_root, { workspace_id: output.workspace_id });
    assert.equal(calls[0]!.input.request_id, `onboarding:${ticked.id}:take`);
    const materials = calls[0]!.input.materials as { ref: { pin: { mode: string } } }[];
    assert.ok(materials.length >= 1 && materials.every(item => item.ref.pin.mode === 'fixed'), 'the round\'s fixed versions go with the folder');
    assert.ok(!catalog.projectPluginMembership(unticked.project_id).plugins.includes(taker.plugin_id), 'not ticked: the taker is not added');
    assert.notEqual(catalog.projectDirectories(unticked.project_id).directories.find(d => d.default)!.canonical_path, await realpath(folder), 'a material folder is not made the default working directory');
  });
  // BCD-17: a repeat does not call the taker again; a plugin that declares nothing, or a round with no such folder, is refused.
  assert.equal((await adoptContextJourney(dir, ticked.id, { take: taker.plugin_id }, ports)).phase, 'complete'); assert.equal(calls.length, 1);
  // A taker that refuses does not hold the round: the project and materials are made, it completes, and says nothing was handed.
  const refusing = { ...ports, take: async (home: string, project: string, definition: ActionDefinition): Promise<BoundActionClient> => definition.capability_id === keeper.take.capability_id
    ? base.take(home, project, definition) : ({ discover: async () => [], discoverOne: async () => undefined, invoke: async () => { throw new ActionError('actions.conflict', 'not now', { text_key: "", kind: 'conflict' }); } }) };
  const refusedId = randomUUID(); withContextJourneys(dir, s => s.create(refusedId));
  selectContextSources(dir, refusedId, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json']), files: [await staged(dir, refusedId, 'package.json', '{"name":"my-app"}')] }] });
  startContextJourney(dir, refusedId, refusing); const refusedReady = await waitContextJourney(dir, refusedId);
  const refused = await adoptContextJourney(dir, refusedId, { title: 'Refused', body: refusedReady.summary!.body, take: taker.plugin_id }, refusing);
  assert.equal(refused.phase, 'complete', refused.error ?? ''); assert.deepEqual(refused.take_result, { open: null, materials: 0, of: refused.take_result!.of, not_taken: 'refused' });
  // A transient failure is not a refusal: the round completes, but says it could not hand over rather than that the plugin said no.
  const transient = { ...ports, take: async (home: string, project: string, definition: ActionDefinition): Promise<BoundActionClient> => definition.capability_id === keeper.take.capability_id
    ? base.take(home, project, definition) : ({ discover: async () => [], discoverOne: async () => undefined, invoke: async () => { throw new Error('not now'); } }) };
  const transientId = randomUUID(); withContextJourneys(dir, s => s.create(transientId));
  selectContextSources(dir, transientId, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json']), files: [await staged(dir, transientId, 'package.json', '{"name":"my-app"}')] }] });
  startContextJourney(dir, transientId, transient); const transientReady = await waitContextJourney(dir, transientId);
  const unavailable = await adoptContextJourney(dir, transientId, { title: 'Unavailable', body: transientReady.summary!.body, take: taker.plugin_id }, transient);
  assert.equal(unavailable.phase, 'complete', unavailable.error ?? ''); assert.equal(unavailable.take_result?.not_taken, 'unavailable');
  // Only the folder the person picked goes (BCD-17): a round that failed after the folder became the default, and whose default the person
  // changed before retrying, completes without handing anything over.
  const movedId = randomUUID(), elsewhere = join(dir, 'elsewhere'); await mkdir(elsewhere); withContextJourneys(dir, s => s.create(movedId));
  selectContextSources(dir, movedId, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json']), files: [await staged(dir, movedId, 'package.json', '{"name":"my-app"}')] }] });
  startContextJourney(dir, movedId, ports); const movedReady = await waitContextJourney(dir, movedId);
  const failing = { ...ports, take: async (home: string, project: string, definition: ActionDefinition): Promise<BoundActionClient> => {
    const client = await ports.take(home, project, definition);
    return { discover: () => client.discover(), discoverOne: ref => client.discoverOne(ref), invoke: async (definition, input) => {
      if ((input as { request_id?: string }).request_id === movedId + ':summary') throw new Error('Summary storage temporarily unavailable');
      return client.invoke(definition, input);
    } };
  } };
  const failed = await adoptContextJourney(dir, movedId, { title: 'Moved', body: movedReady.summary!.body, take: taker.plugin_id }, failing);
  assert.equal(failed.phase, 'failed');
  await pagesPorts(dir).withCatalog({ homeDirectory: dir }, catalog => catalog.commit(() => catalog.changeDirectories({ project_id: failed.project_id, actor_id: 'web-user',
    change: { kind: 'set_default', target: { workspace_path: elsewhere } }, expected_revision: catalog.projectDirectories(failed.project_id).revision })));
  const before = calls.length, moved = await adoptContextJourney(dir, movedId, {}, ports);
  assert.equal(moved.phase, 'complete', moved.error ?? ''); assert.equal(moved.take_result?.not_taken, 'moved'); assert.equal(calls.length, before, 'nothing is handed');
  const other = randomUUID(); withContextJourneys(dir, s => s.create(other));
  selectContextSources(dir, other, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json']), files: [await staged(dir, other, 'package.json', '{"name":"my-app"}')] }] });
  startContextJourney(dir, other, ports); const otherReady = await waitContextJourney(dir, other);
  await assert.rejects(adoptContextJourney(dir, other, { title: 'x', body: otherReady.summary!.body, take: '94020ba8-1177-4976-a21a-f2ee58b702e2' }, ports), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
  const plain = randomUUID(); withContextJourneys(dir, s => s.create(plain));
  selectContextSources(dir, plain, { sources: [{ kind: 'directory', selected: true, files: [await staged(dir, plain, 'brief.md', '# Brief\nLaunch')] }] });
  startContextJourney(dir, plain, ports); const ready = await waitContextJourney(dir, plain);
  await assert.rejects(adoptContextJourney(dir, plain, { title: 'x', body: ready.summary!.body, take: taker.plugin_id }, ports), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
});


test("BCD-16-onboarding-takers: a test plugin that declares a code root is found by its Manifest, and one that does not declare takes nothing", () => {
  // The declaration is the action's intake accepting `code_root` (contract-design §2.5); the Manifest's `onboarding.takes` is gone.
  const take = codingManifest.actions!.find(action => action.capability_id === "coding.onboarding.take")!;
  const others = (codingManifest.actions ?? []).filter(action => action !== take);
  const declaring = { ...codingManifest, plugin_uuid: "a0f2f8d5-0c6d-4d04-982f-34bd3a29d55b", name: "Test taker", actions: [...others, { ...take, capability_id: "test.onboarding.take" }] };
  const notDeclaring = { ...codingManifest, plugin_uuid: "1b06775a-a21e-4eea-9b8e-c232ca5c294e", name: "Other",
    actions: [...others, { ...take, capability_id: "test.onboarding.other", action: { ...take.action, intake: undefined } }] };
  const stop = watchPluginManifests({ effectiveManifests: () => [declaring, notDeclaring], knownPluginIds: () => [], alive: () => true });
  try {
    const ids = onboardingTakers("code_root").map(taker => taker.plugin_id);
    assert.ok(ids.includes("a0f2f8d5-0c6d-4d04-982f-34bd3a29d55b"), "the declaring test plugin appears in the review list");
    assert.ok(!ids.includes("1b06775a-a21e-4eea-9b8e-c232ca5c294e"), "a plugin with no declaration takes nothing");
  } finally { stop(); }
});

// C-09: a file's bytes are all here, or the project was read, and then the request closes, its session ends, or the person signs in again at once.
for (const change of ['cancelled', 'withdrawn', 'withdrawn and granted again'] as const) {
  test(`C-09 an upload and a new round whose call is ${change} before they are written leave nothing`, async t => {
    const dir = await home(t), id = randomUUID(), service = new ActionService();
    service.registerProvider(contextOnboardingProvider());
    let session: object | null = {}, cancel = new AbortController();
    const end = () => { if (change === 'cancelled') cancel.abort(); else session = change === 'withdrawn' ? null : {}; };
    // One request of the page: it lives on the session it came in with.
    const call = (entry: Partial<ContextOnboardingEntry>) => {
      const original = session ??= {};
      cancel = new AbortController();
      return { host: { homeActionClient: () => service, actionClient: () => service }, request: { headers: {} }, signal: cancel.signal,
        assertCurrent: () => { if (session !== original) throw new Error('signed out'); },
        entry: { home: dir, ports: { withCatalog: async () => ({}) as never }, ...entry } };
    };
    const upload = (content: string, after = () => {}) => contextOnboardingDoor.invoke(call({ body: Readable.from((async function* () { yield Buffer.from(content); after(); })()) }),
      contextOnboardingActions.stageFile.definition, { journey: id, path: 'notes.md' });
    const refused = change === 'cancelled' ? { code: 'actions.cancelled' } : /signed out/;
    withContextJourneys(dir, store => store.create(id));
    const { staged: kept } = await upload('# Kept');
    const files = join(dir, 'context-onboarding', 'journeys', id, 'files'), before = await stat(join(files, kept), { bigint: true });
    for (const content of ['# Kept', '# Late']) await assert.rejects(upload(content, end), refused);
    assert.deepEqual(await readdir(files), [kept], 'nothing new, and the same bytes another call already staged are still there');
    const after = await stat(join(files, kept), { bigint: true });
    assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs], 'nor were they written again');
    const { staged: next } = await upload('# Late');
    assert.deepEqual((await readdir(files)).sort(), [kept, next].sort(), 'the next request is served');

    const other = randomUUID(), create = (during = () => {}) => contextOnboardingDoor.invoke(
      call({ ports: { withCatalog: async () => { during(); return {} as never; } } }), contextOnboardingActions.create.definition, { id: other, project_id: 'project-kept' });
    await assert.rejects(create(end), refused);
    assert.equal(withContextJourneys(dir, store => store.find(other)), null, 'no round was made');
    assert.equal((await create()).id, other);
  });
}

test("P2-02: context-onboarding-staging invalid digest throws structured ActionError and web-context-onboarding preserves 413 & propagates 5xx instead of flattening to 400", async t => {
  const dir = await home(t), id = randomUUID();
  await assert.rejects(
    () => stagedFilePath(dir, id, "not-a-valid-sha256"),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
    "invalid staging digest must throw structured ActionError(actions.input_invalid)",
  );
  await assert.rejects(
    () => readStagedNote(dir, id, "../escape"),
    (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
  );

  const host = new MolisWorkLocalHost({ homeDirectory: dir, completeText: null });
  hosts.set(dir, host);
  let failModel = false;
  const handle = createContextOnboardingHttp({
    ...pagesPorts(dir),
    model: async () => {
      if (failModel) throw new Error("EIO: simulated disk failure /var/folders/secret/db");
      return {};
    },
  }, host);
  let unhandledError: unknown = null;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    void runWithMolisWorkHome(dir, () => handle(req, res, url, dir)).catch(error => {
      unhandledError = error;
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "actions.execution_failed", error: "internal" }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  // Oversized JSON body to POST /api/onboarding/context preserves 413 actions.input_too_large.
  const oversized = await fetch(`${origin}/api/onboarding/context`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, pad: "x".repeat(1_050_000) }),
  });
  const oversizedBody = await oversized.json() as Record<string, unknown>;
  assert.equal(oversized.status, 413);
  assert.equal(oversizedBody.code, "actions.input_too_large");

  // Non-ActionError (e.g. disk / 5xx error) is NOT flattened into HTTP 400 by web-context-onboarding's catch.
  failModel = true;
  const serverFail = await fetch(`${origin}/api/onboarding/context`);
  assert.equal(serverFail.status, 500);
  assert.ok(unhandledError instanceof Error && unhandledError.message.includes("EIO"));
});

test("3C #46 gmail.mail.no-body reason_ref resolves by viewer locale and async startContextJourney preserves request locale", async t => {
  const dir = await home(t);
  await startService(dir, "gmail");
  await runWithMolisWorkHome(dir, async () => {
    const connection = withConnectorConnections(dir, s => s.createToken({ serviceId: "gmail", displayName: "Fixture account", token: "fixture-token", accountLabel: "fixture@example.com" }));
    oauthNetwork(t, async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "empty123" }, { id: "body456" }] });
      if (url.pathname.endsWith("/messages/empty123")) {
        return Response.json({ payload: { mimeType: "multipart/mixed", headers: [{ name: "Subject", value: "Attachment only" }], parts: [{ mimeType: "application/pdf", filename: "doc.pdf", body: { attachmentId: "att1" } }] } });
      }
      return Response.json({
        payload: {
          mimeType: "text/plain",
          headers: [{ name: "From", value: "alice@example.com" }, { name: "Date", value: "Mon, 10 Nov 2026 09:00:00 +0000" }],
          body: { data: Buffer.from("Quarterly launch checklist").toString("base64url") },
        },
      });
    });
    const read = await runWithLocale("en", () => readOnboardingMail(dir, { kind: "mail", service_id: "gmail", selected: true, connection_id: connection.connection_id, days: 7 }));
    assert.equal(read.files.length, 2);
    const noBody = read.files.find(f => f.path === "empty123.md")!;
    assert.equal(noBody.reason, undefined);
    assert.equal(noBody.reason_ref && "key" in noBody.reason_ref ? noBody.reason_ref.key : null, "gmail.mail.no-body");
    const prepared = await prepareContextDocument(dir, "journey-no-body", "mail", noBody);
    assert.ok("issue" in prepared);
    assert.equal(prepared.issue.reason, undefined);
    assert.equal(prepared.issue.reason_ref && "key" in prepared.issue.reason_ref ? prepared.issue.reason_ref.key : null, "gmail.mail.no-body");

    // Same stored journey renders in EN, JA, and ZH at presentation time.
    const stored = {
      id: "journey-no-body",
      status: "idle",
      sources: [{ kind: "mail", selected: true, files: [noBody], issues: [prepared.issue] }],
    } as unknown as ContextJourney;
    const enPresented = runWithLocale("en", () => presentContextJourney(stored, dir));
    assert.match(enPresented.sources[0]!.files![0]!.reason ?? "", /No readable email body/u);
    assert.match(enPresented.sources[0]!.issues![0]!.reason ?? "", /No readable email body/u);
    const jaPresented = runWithLocale("ja", () => presentContextJourney(stored, dir));
    assert.match(jaPresented.sources[0]!.issues![0]!.reason ?? "", /読み取れるメール本文がありません/u);
    const zhPresented = runWithLocale("zh", () => presentContextJourney(stored, dir));
    assert.match(zhPresented.sources[0]!.issues![0]!.reason ?? "", /没有可读取的邮件正文/u);

    // Async startContextJourney returns synchronously (ending runWithLocale) yet background organize() keeps captured EN locale.
    const journeyId = randomUUID();
    withContextJourneys(dir, store => store.create(journeyId));
    selectContextSources(dir, journeyId, { sources: [{ kind: "mail", service_id: "gmail", selected: true, connection_id: connection.connection_id, days: 7 }] });
    runWithLocale("en", () => startContextJourney(dir, journeyId, {
      withCatalog,
      model: async () => ({
        runtimeLabel: "fixture",
        completeText: async () => onboardingProposal("Launch", "Ready [M1]", ["M1"]),
      }),
    }));
    const finished = await waitContextJourney(dir, journeyId);
    assert.equal(finished.phase, "review");
    const mailSource = finished.sources.find(s => s.kind === "mail")!;
    const bodyRef = mailSource.references?.find(r => r.path === "body456.md");
    assert.ok(bodyRef, "readable email staged as reference");
    const stagedText = await contextReferenceText(dir, journeyId, bodyRef.text.sha256);
    assert.match(stagedText, /^# Untitled email$/mu);
    assert.match(stagedText, /^From: alice@example\.com$/mu);
    assert.doesNotMatch(stagedText, /无主题|发件人/u);
    // Stored issue still resolves cleanly in EN and JA even after the async run ended.
    const enRead = runWithLocale("en", () => readContextJourney(dir, journeyId));
    assert.match(enRead.sources.find(s => s.kind === "mail")!.issues![0]!.reason ?? "", /No readable email body/u);
    const jaRead = runWithLocale("ja", () => readContextJourney(dir, journeyId));
    assert.match(jaRead.sources.find(s => s.kind === "mail")!.issues![0]!.reason ?? "", /読み取れるメール本文がありません/u);
  });
});
