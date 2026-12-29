import { sceneLandings } from "./fixtures/arrangement.js";
import { adoptedReferences } from "../apps/local-host/dist/context-onboarding-adopt.js";
import { stagedFilePath } from "../apps/local-host/dist/context-onboarding-store.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { startService } from "./fixtures/integration-plugins.js";
import { goalApplicationFor } from "./fixtures/goal-application.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { callbackEnding } from "./fixtures/connector-callback-page.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import { ActionError, bindActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, createPeriodicTasks, projectDeletedHooksFor, molisWorkOnboardingStatus, watchPluginManifests, molisWorkHostProjectReference, onboardingTakers, type OnboardingTaker } from "@molis-ai/molis-work-app-local-host/testing";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readdir, rename, writeFile, symlink, rm, stat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createFileSecretStore, ensureStorageSpace, homeSqlitePath, openHomeSqliteDatabase, releaseHeldHomeSqlite, runWithMolisWorkHome, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-spaces.js";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { asOAuthAnswer, oauthNetwork } from "./fixtures/oauth-network.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { pagesBodyContent } from "@molis-ai/molis-work-plugin-pages/contract";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { presentContextJourney, withContextJourneys, type ContextJourney } from "../apps/local-host/dist/context-onboarding-store.js";
import { prepareContextDocument } from "../apps/local-host/dist/context-onboarding-documents.js";
import { readProjectArrival } from "../apps/local-host/dist/project-arrival.js";
import { chooseCodeFolder, contextReferenceText, selectContextSources, stageContextFile, startContextJourney, waitContextJourney, adoptContextJourney, readContextJourney, registerOnboardingStagingCleanup, removeIdleJourneyStaging, reopenContextJourney } from "../apps/local-host/dist/context-onboarding-service.js";
import { codeRoot, contextSources, readContextSource, readOnboardingMail } from "../apps/local-host/dist/context-onboarding-sources.js";
import { contextOnboardingActions, contextOnboardingDoor, contextOnboardingProvider, type ContextOnboardingEntry } from "../apps/local-host/dist/context-onboarding-service.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { Readable } from "node:stream";
import { createContextOnboardingHttp } from "../apps/local-host/dist/web-project-pages.js";
import { readFileSync, readdirSync } from "node:fs";
import { handleConnectorApiMethodsHttp } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { handleLocalConnectorsSettingsHttp } from "../apps/local-host/dist/web-connector-connections.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { authorizeLocalWebRequest, type LocalMutationState } from "@molis-ai/molis-work-app-local-host/testing";
import { observed } from "./fixtures/observation-block.js";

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
  return { withCatalog, takers: onboardingTakers, ...sceneLandings(withCatalog, dir),
    actions: (_home: string, projectId: string, original_file?: { path: string; install_id: string }) => client(projectId, ["artifacts:read", "artifacts:write"], original_file),
    take: (_home: string, projectId: string, definition: ActionDefinition) => client(projectId, definition.action.permissions) };
}

/** One chosen file, uploaded into the journey's staging the way the page does it; the selection names it by digest. */
async function staged(dir: string, id: string, path: string, content: string | Buffer) {
  const file = await stageContextFile(dir, id, path, Buffer.from(content)); return { path: file.path, staged: file.staged };
}
const refs = [{label:'S1',source_id:'m1',version:1 as const,original:{filename:'alpha.md',mime:'text/markdown',sha256:'a'.repeat(64),size_bytes:16},title:'Alpha',path:'alpha.md',text:{sha256:'b'.repeat(64),bytes:16,chars:16}}];

test('adoption resumes after keeping one material fails, without replacing imported edits or the accepted project', async t => {
  const dir = await home(t), id = randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'browser', selected: true, text: 'Adopted source body' }, { kind: 'files', selected: true, files: [await staged(dir, id, 'second.md', '# Second\n\nAnother body')] }] });
  const base = pagesPorts(dir);
  const ports = { ...base };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id); assert.equal(ready.phase, 'arranging');
  const failed = await adoptContextJourney(dir, id, { adoption_id: await ports.land('Accepted project') }, {
    ...ports,
    // Each material is kept by the plugin that keeps documents, through a client bound to its declared action (contract-design §2.5).
    take: async (home: string, projectId: string, definition: ActionDefinition): Promise<BoundActionClient> => {
      const client = await base.take(home, projectId, definition);
      return fakeBoundActionClient({ discover: () => client.discover(), invoke: async (definition, input) => {
        if ((input as { request_id?: string }).request_id === id + ':sources:S2') throw new Error('Document storage temporarily unavailable');
        return client.invoke(definition, input);
      } });
    },
  });
  assert.equal(failed.phase, 'failed'); assert.deepEqual(failed.failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
  const store = openPagesStore(dir,failed.project_id!);
  try {
    const [source] = store.list(); assert.ok(source); assert.equal(store.list().length, 1);
    store.update(source.id, { title: 'User edited source' });
    const resumed = await adoptContextJourney(dir, id, { adoption_id: await ports.land('Ignored new project') }, ports);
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
    assert.match(JSON.stringify(store.list().map(page => store.get(page.id).body)), /Another body/);
    assert.equal(resumed.summary_open ?? null, null, "an arranged round writes no summary of its own");
    await adoptContextJourney(dir, id, {}, ports); assert.equal(store.list().length, 2);
  } finally { store.close(); }
});

test('local scope → one real project and editable source documents; retries preserve edits', async t => {
  const dir=await home(t), folder=join(dir,'selected');
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  await startService(dir, "gmail");
  await mkdir(folder);await writeFile(join(folder,'brief.md'),'# Brief\nLaunch October 8');await writeFile(join(folder,'.secret.txt'),'private hidden');await symlink(join(folder,'brief.md'),join(folder,'link.md'));
  const id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  selectContextSources(dir,id,{sources:[{kind:'directory',selected:true,files:[await staged(dir,id,'brief.md','# Brief\nLaunch October 8')]},{kind:'mail',service_id:'gmail',selected:true,days:7}]});
  const consented:Array<[string,readonly string[]]>=[];
  const ports={...pagesPorts(dir),consent:async(_home:string,projectId:string,enabled:readonly string[])=>{consented.push([projectId,enabled]);}};
  startContextJourney(dir,id,ports);startContextJourney(dir,id,ports);
  const ready=await waitContextJourney(dir,id);assert.equal(ready.phase,'arranging');assert.doesNotMatch(JSON.stringify(ready),/private hidden/);
  withContextJourneys(dir,s=>{const j=s.get(id);j.arrangement!.proposal={source:{kind:'draft',draft_id:'d',revision:1},understanding:'计划于 10 月 8 日发布。',title:'秋季发布',first_task:'核对发布物料',plugins:[],put_away:[],unknown_plugins:[],gaps:[]};s.save(j);});
  assert.match(ready.sources[1]!.error!,/连接 Google/);
  // 113 P3 review: a round that stops before the documents plugin takes anything records no agreement; the person's retry does.
  const {take:_noTake,...withoutTake}=ports;
  const adoption_id=await ports.land('用户确认的发布'),stalled=await adoptContextJourney(dir,id,{adoption_id},withoutTake);assert.equal(stalled.phase,'failed');assert.equal(consented.length,0,'stopped at the check: no allow left behind');
  const [a,b]=await Promise.all([adoptContextJourney(dir,id,{adoption_id},ports),adoptContextJourney(dir,id,{adoption_id},ports)]);
  assert.equal(a.phase,'complete',JSON.stringify({error:a.error,other_phase:b.phase,other_error:b.error}));assert.equal(a.project_id,b.project_id);
  // The chooser introduces the new project in the words the person accepted: what the Assistant understood it to be.
  const introduced=readProjectArrival(dir).projects[a.project_id]?.description;assert.match(introduced??'',/10 月 8 日/);assert.doesNotMatch(introduced??'',/\[S\d+\]|^#/);
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>{assert.equal(catalog.listProjects().length,1);assert.ok(catalog.projectPluginMembership(a.project_id).plugins.includes(builtinPluginUuid('pages')));});
  // 113 P3 (user 12-05 popup 「两条路都算」): the person's adoption is their agreement to exactly the plugins it turned on, in the new project.
  assert.ok(consented.length>=1&&consented.every(([project,enabled])=>project===a.project_id&&JSON.stringify(enabled)===JSON.stringify([builtinPluginUuid('pages')])),JSON.stringify(consented));
  const pages=openPagesStore(dir,a.project_id!);try{const [source]=pages.list();assert.equal(pages.list().length,1);pages.update(source!.id,{title:'手动修改后'});}finally{pages.close();}
  await adoptContextJourney(dir,id,{adoption_id},ports);
  const reopened=openPagesStore(dir,a.project_id!);try{assert.deepEqual(reopened.list().map(page=>page.title),['手动修改后']);}finally{reopened.close();}
  assert.equal(a.artifact_references!.length,1);
  const actions=await ports.actions(dir,a.project_id);
  const stored=await actions.invoke(artifactsActions.read,{reference:a.artifact_references![0]!});
  assert.ok(stored.selected);const payload=stored.selected!.payload as any;
  assert.match(payload.content,/Launch October 8/);assert.equal(Buffer.from(payload.original_file.data_base64,'base64').toString(),'# Brief\nLaunch October 8');
  const versions=await actions.invoke(artifactsActions.browser,{});assert.equal(versions.versions.length,1);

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
  const ports = { ...pagesPorts(dir) };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "arranging", ready.error ?? "");
  assert.equal(ready.sources[0]!.references![0]!.title, heading);
  const saved = await adoptContextJourney(dir, id, { adoption_id: await ports.land("Archive") }, ports);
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
    const source = pages.get(saved.sources[0]!.references![0]!.parts![0]!.open.id);
    assert.ok(JSON.stringify(source.body).includes(heading));
  } finally { pages.close(); }
});

test('long source and project titles are kept whole in Pages, with original bodies and retry identity (decision 91)',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));
  const sourceTitle='A'.repeat(73)+'🙂'+'B'.repeat(40),projectTitle='项目'.repeat(50);
  selectContextSources(dir,id,{sources:[{kind:'files',selected:true,files:[await staged(dir,id,'message.md','# '+sourceTitle+'\n\nOriginal mail body.')]}]});
  const ports={...pagesPorts(dir)};
  startContextJourney(dir,id,ports);const ready=await waitContextJourney(dir,id);assert.equal(ready.sources[0]!.references![0]!.title,sourceTitle);
  const saved=await adoptContextJourney(dir,id,{ adoption_id: await ports.land(projectTitle) },ports);assert.equal(saved.phase,'complete',saved.error??'');
  const pages=openPagesStore(dir,saved.project_id!);try{
    const docs=pages.list();assert.equal(docs.length,1);
    const source=docs[0]!;assert.equal(source.title,'[S1] '+sourceTitle);
    const sourceBody=JSON.stringify(pages.get(source.id).body);assert.ok(sourceBody.includes(sourceTitle));assert.match(sourceBody,/Original mail body/);
    await adoptContextJourney(dir,id,{title:'Ignored retry'},ports);assert.equal(pages.list().length,1);
  }finally{pages.close();}
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>{assert.equal(catalog.listProjects().length,1);assert.equal(catalog.listProjects()[0]!.display_name,projectTitle);});
});

/**
 * A round over files that read as "# heading" and one line of body, adopted as `project`: the titles of the Pages documents it made, in label
 * order, [S1], [S2]….
 */
async function adoptedTitles(t: TestContext, headings: string[], project: string) {
  const dir = await home(t), id = randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir, s => s.create(id));
  const files: { path: string; staged: string }[] = [];
  for (const [index, heading] of headings.entries()) files.push(await staged(dir, id, `m-${index + 1}.md`, `# ${heading}\n\nOriginal mail body.`));
  selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files }] });
  const ports = { ...pagesPorts(dir) };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "arranging", ready.error ?? "");
  const saved = await adoptContextJourney(dir, id, { adoption_id: await ports.land(project) }, ports);
  assert.equal(saved.phase, "complete", saved.error ?? "");
  const pages = openPagesStore(dir,saved.project_id!);
  try {
    const documents = pages.list();
    return headings.map((_, index) => documents.find(document => document.title.startsWith(`[S${index + 1}] `))?.title);
  } finally { pages.close(); }
}

// A source document's title in Pages is "[S<n>] " and the material's whole title (decision 91).
test("RAC-2107 a source document's title in Pages is its label and the material's whole title", async t => {
  const headings = ["A".repeat(73) + "🙂" + "B".repeat(40), "🙂".repeat(300), "题".repeat(500)];
  const sources = await adoptedTitles(t, headings, "Titles");
  assert.deepEqual(sources, headings.map((heading, index) => `[S${index + 1}] ${heading}`));
});

test('a restart keeps what was read, and a round left reading is read again from there',async t=>{
  const dir=await home(t),id=randomUUID();withContextJourneys(dir,s=>s.create(id));
  selectContextSources(dir,id,{sources:[{kind:'browser',selected:true,text:'Only October 8 is confirmed',url:'https://example.com/brief'}]});
  startContextJourney(dir,id,pagesPorts(dir));let result=await waitContextJourney(dir,id);assert.equal(result.phase,'arranging');const materialId=result.sources[0]!.references![0]!.source_id;
  startContextJourney(dir,id,{...pagesPorts(dir),readSource:async()=>{throw Error('must not read twice');}});result=await waitContextJourney(dir,id);assert.equal(result.phase,'arranging');assert.equal(result.sources[0]!.references![0]!.source_id,materialId);
  assert.throws(()=>contextSources([{kind:'browser',selected:true,url:'javascript:alert(1)',text:'x'}]),{ code: "actions.input_invalid", text_key: "workbench.material.error.url" });
  const cancelled=randomUUID();withContextJourneys(dir,s=>{const j=s.create(cancelled);j.phase='reading';s.save(j);});assert.equal(readContextJourney(dir,cancelled).phase,'failed');
});

test("a team member who may make a project but not choose its plugins does not switch them on by the way of a guided start", async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "molis-context-team-")));
  t.after(async () => { await hosts.get(dir)?.close(); hosts.delete(dir); await rm(dir, { recursive: true, force: true }); });
  ensureStorageSpace(dir, teamStorageSpace("https://auth.example.test", "work", "team"));
  await withCatalog({ homeDirectory: dir }, async () => {});
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  const abilities = { createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: false };
  const projectAccess: import("@molis-ai/molis-work-contracts/platform/storage").TeamProjectAccess[] = [];
  const currentStatus = () => ({ teamId: "team", role: "MEMBER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
    limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null, membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess, abilities: { invokeAI: true, manageAI: false, ...abilities } } as const);
  t.after(bindTeamCatalogAuthority(dir, {assertCurrent() {}, currentStatus, readStatus: async () => currentStatus()}));
  const id = randomUUID(); withContextJourneys(dir, s => s.create(id));
  selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files: [await staged(dir, id, "brief.md", "# Brief\nLaunch")] }] });
  const agreed: string[] = [], ports = { ...pagesPorts(dir), consent: async (_home: string, projectId: string) => { agreed.push(projectId); } };
  startContextJourney(dir, id, ports);
  assert.equal((await waitContextJourney(dir, id)).phase, "arranging");
  const adoption_id = await ports.land("团队项目"), refused = await adoptContextJourney(dir, id, { adoption_id }, ports);
  const plugins = () => ports.withCatalog({ homeDirectory: dir }, catalog => catalog.listProjects().map(project => catalog.projectPluginMembership(project.project_id).plugins.includes(builtinPluginUuid("pages"))));
  assert.deepEqual([refused.phase, (await plugins()).includes(true), agreed], ["failed", false, []]);
  abilities.manageProjectPlugins = true;
  await ports.withCatalog({ homeDirectory: dir }, catalog => {
    for (const project of catalog.listProjects()) {
      if (project.display_name === "团队项目") projectAccess.push({ projectId: project.project_id, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 1 });
    }
  });
  assert.equal((await adoptContextJourney(dir, id, { adoption_id }, ports)).phase, "complete");
  assert.ok((await plugins()).includes(true));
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
  const ports={...pagesPorts(dir)};
  startContextJourney(dir,id,{...ports,readSource:async()=>{throw Error('Temporary read failure');}});
  const failed=await waitContextJourney(dir,id);assert.equal(failed.phase,'arranging','the person can still say what they want');assert.ok(failed.sources[0]!.failure);assert.equal(failed.sources[0]!.text,'Preserved across restart');
  startContextJourney(dir,id,ports);const recovered=await waitContextJourney(dir,id);assert.equal(recovered.phase,'arranging');assert.equal(recovered.sources[0]!.references!.length,1);
  assert.equal(recovered.sources[0]!.references![0]!.original.sha256,createHash('sha256').update('# 网页内容\n\nPreserved across restart').digest('hex'));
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

test('HTTP control gate, persisted selection, Google PKCE start, cancellation and callback resume correct journey',async t=>{
  const dir=await home(t),id=randomUUID(),token='onboarding-control-test';/* Each write is the person's action through the page's door (B9), so the router answers with a Host. */const host=new MolisWorkLocalHost({homeDirectory:dir,completeText:null});hosts.set(dir,host);const handle=createContextOnboardingHttp({...pagesPorts(dir)},host);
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

test('a failure while the project takes its plugins resumes exactly that project, with no AI',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>s.create(id));selectContextSources(dir,id,{sources:[{kind:'browser',selected:true,text:'Fixture preserved body'}]});
  startContextJourney(dir,id,{...pagesPorts(dir)});await waitContextJourney(dir,id);
  const failAfterCreate:typeof withCatalog=async(options,operation)=>{await withCatalog(options,operation);throw new Error('Simulated response loss after project creation');};
  const first=await adoptContextJourney(dir,id,{adoption_id:await pagesPorts(dir).land('Without AI')},{...pagesPorts(dir),withCatalog:failAfterCreate});assert.deepEqual(first.failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
  const second=await adoptContextJourney(dir,id,{title:'retry ignored'},{...pagesPorts(dir)});assert.equal(second.phase,'complete',second.error??'');assert.equal(second.error,null);
  await pagesPorts(dir).withCatalog({homeDirectory:dir},catalog=>{assert.equal(catalog.listProjects().length,1);assert.equal(catalog.listProjects()[0]!.display_name,'Without AI');});
  const pages=openPagesStore(dir,second.project_id!);try{assert.equal(pages.list().length,1);assert.match(JSON.stringify(pages.get(pages.list()[0]!.id).body),/Fixture preserved body/);}finally{pages.close();}
});

// RAC-661 (PG-031), now contract-design §2.5: the Host keeps materials only by the action a plugin declares it keeps `documents` with,
// never by a same-named capability another plugin offers; with no such plugin nothing is made, the project included, and adoption says why.
test('RAC-661 adoption brings nothing over when no plugin declares it keeps documents, even if another provider has Pages actions', async t => {
  const dir = await home(t), id = randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'browser', selected: true, text: 'A body for no Pages' }] });
  const base = pagesPorts(dir);
  const ports = { ...base };
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id); assert.equal(ready.phase, 'arranging');
  const invoked: string[] = [], landed = await ports.land('No Pages');
  const noKeeper = { ...ports, takers: <K extends Parameters<typeof onboardingTakers>[0]>(kind: K): readonly OnboardingTaker<K>[] => kind === 'documents' ? [] : onboardingTakers(kind),
    actions: async (home: string, projectId: string, original_file?: { path: string; install_id: string }): Promise<BoundActionClient> => {
      const client = await base.actions(home, projectId, original_file);
      // The directory shows Pages' actions only under another provider's id.
      return fakeBoundActionClient({ discover: async () => (await client.discover()).map(view => view.capability_id.startsWith('pages.') ? { ...view, provider: { ...view.provider, provider_id: '61c0e80f-109e-4dc0-b238-d19a36b6b842' } } : view),
        invoke: async (definition, input, control) => { invoked.push(definition.capability_id); return client.invoke(definition, input, control); } });
    },
    take: async (home: string, projectId: string, definition: ActionDefinition) => { invoked.push(definition.capability_id); return base.take(home, projectId, definition); } };
  await assert.rejects(adoptContextJourney(dir, id, { adoption_id: landed }, noKeeper), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
  assert.deepEqual(invoked, []);
  assert.equal(readContextJourney(dir, id).phase, 'arranging', 'the person stays where they were');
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
  const ports={...pagesPorts(dir),readSource:async(h:string,s:Parameters<typeof readContextSource>[1])=>{if(s.kind==='browser')browserReads++;if(s.kind==='chat'&&++chatReads===1)throw Error('Temporary chat import failure');return readContextSource(h,s);}};
  startContextJourney(dir,id,ports);let j=await waitContextJourney(dir,id);assert.equal(j.phase,'arranging');assert.deepEqual(j.sources[1]!.failure, { code: "actions.execution_failed", text_key: "common.error.internal" });const savedId=j.sources[0]!.references![0]!.source_id;
  j=reopenContextJourney(dir,id);selectContextSources(dir,id,{sources:j.sources});
  startContextJourney(dir,id,ports);j=await waitContextJourney(dir,id);assert.equal(adoptedReferences(j).length,2);assert.equal(browserReads,1);assert.equal(chatReads,2);assert.equal(j.sources[0]!.references![0]!.source_id,savedId);
  j=reopenContextJourney(dir,id);j.sources[0]!.text='Changed scope';j.sources[1]!.selected=false;
  selectContextSources(dir,id,{sources:j.sources});startContextJourney(dir,id,ports);j=await waitContextJourney(dir,id);
  assert.equal(browserReads,2);assert.equal(chatReads,2,'unselected chat must not be read');assert.equal(adoptedReferences(j).length,1);assert.match(await contextReferenceText(dir,id,adoptedReferences(j)[0]!.text.sha256),/Changed scope/);assert.notEqual(adoptedReferences(j)[0]!.source_id,savedId);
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
  assert.deepEqual([saved.summary_open??null,saved.adoption!.documents??null],[null,null],'an empty project gets no document and no plugin');
});


test('blank start after materials were read never adopts them, including a failed-save retry',async t=>{
  const dir=await home(t),id=randomUUID();
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  withContextJourneys(dir,s=>{const j=s.create(id);j.phase='arranging';j.arrangement={target:'new_project',proposal:null};j.sources=[{kind:'files',selected:true,references:refs}];s.save(j);});
  reopenContextJourney(dir,id);
  const failAfterCreate:typeof withCatalog=async(options,operation)=>{await withCatalog(options,operation);throw Error('Response lost');};
  const failed=await adoptContextJourney(dir,id,{title:'Blank after summary',blank:true},{...pagesPorts(dir),withCatalog:failAfterCreate});assert.equal(failed.phase,'failed');
  const result=await adoptContextJourney(dir,id,{},pagesPorts(dir));assert.equal(result.phase,'complete');assert.deepEqual(result.artifact_references??[],[]);
  assert.equal(result.sources[0]!.references![0]!.adopted,undefined,'nothing read is brought into an empty project');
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
  const seen:number[]=[],bytes:{done:number;total:number}[]=[];const ports={...pagesPorts(dir)};
  const timer=setInterval(()=>{const j=withContextJourneys(dir,s=>s.get(id)),r=j.sources[0]?.reading;if(r){seen.push(r.done);bytes.push(j.reading_bytes!);}},5);t.after(()=>clearInterval(timer));
  startContextJourney(dir,id,ports);const read=await waitContextJourney(dir,id);clearInterval(timer);
  assert.equal(read.phase,'arranging');assert.equal(read.sources[0]!.references!.length,300);assert.equal(read.sources[0]!.reading,undefined);
  assert.ok(seen.some(n=>n>0&&n<300),'the checkpoint says how far reading has come');
  // ONB-LIM-10: how far by bytes, of a total known before the first file is read.
  const sizes=read.sources[0]!.references!.reduce((n,r)=>n+r.original.size_bytes,0);
  assert.ok(bytes.length&&bytes.every(b=>b.total===sizes&&b.done<=b.total),JSON.stringify(bytes.slice(0,3)));assert.ok(bytes.some(b=>b.done>0&&b.done<sizes),'bytes read part-way are counted');
  assert.deepEqual(read.reading_bytes,{done:sizes,total:sizes});
  assert.ok(JSON.stringify(withContextJourneys(dir,s=>s.get(id))).length<300*1_000,'the journey row names materials by digest, without their text');
  const adopted=await adoptContextJourney(dir,id,{adoption_id:await pagesPorts(dir).land('Three hundred')},ports);assert.equal(adopted.phase,'complete',adopted.error??'');
  const pages=openPagesStore(dir,adopted.project_id!);try{assert.equal(pages.list().length,300);}finally{pages.close();}
  assert.equal(adopted.artifact_references!.length,300);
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
  const ports={...pagesPorts(dir)};
  startContextJourney(dir,id,ports);const read=await waitContextJourney(dir,id);assert.equal(read.sources[0]!.references!.length,1);
  assert.equal(read.sources[0]!.references![0]!.text.chars,big.trim().length,'the whole text is read, not its first 2 MB');
  const adopted=await adoptContextJourney(dir,id,{adoption_id:await pagesPorts(dir).land('Big')},ports);assert.equal(adopted.phase,'complete',adopted.error??'');
  const pages=openPagesStore(dir,adopted.project_id!);try{
    const parts=pages.list().sort((a,b)=>a.title.localeCompare(b.title,'en',{numeric:true}));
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
  const ports={...pagesPorts(dir)};
  startContextJourney(dir,id,ports);const read=await waitContextJourney(dir,id);
  const ref=read.sources[0]!.references![0]!;
  const source=await contextReferenceText(dir,id,ref.text.sha256);
  assert.equal(source,markdown.trim(),'the complete Markdown reached staging');
  const whole=`原标题：${ref.title}\n\n来源：${ref.path} · 版本 ${ref.version}\n\n${source}`;
  assert.ok(whole.length<400_000,'one original part reaches the real converter');
  const adopted=await adoptContextJourney(dir,id,{adoption_id:await pagesPorts(dir).land('Real conversion recovery')},ports);
  assert.equal(adopted.phase,'complete',adopted.error??'');
  const textOf=(value:unknown):string=>{
    const node=value as {text?:string;content?:unknown[]};
    return node.text??(node.content??[]).map(textOf).join('');
  };
  const pages=openPagesStore(dir,adopted.project_id!);try{
    const parts=pages.list().sort((a,b)=>a.title.localeCompare(b.title,'en',{numeric:true}));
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
test('118-2 a proposal the conversation keeps while more is read is still there when the reading is done, and drafting cut off by a restart is said', async t => {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, s => s.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'browser', selected: true, text: 'unused: readSource answers' }] });
  const proposal = { source: { kind: 'draft' as const, draft_id: 'd', revision: 1 }, understanding: 'x', title: 'T', first_task: 'y', plugins: [], put_away: [], unknown_plugins: [], gaps: [] };
  startContextJourney(dir, id, { ...pagesPorts(dir), readSource: async () => {
    withContextJourneys(dir, s => { const now = s.get(id); now.arrangement = { target: 'new_project', work_id: 'w', proposal }; s.save(now); });
    return { name: 'test', locator: 'upload', files: [{ path: 'a.md', bytes: Buffer.from('# A\n\nFirst fact.') }] };
  } });
  const read = await waitContextJourney(dir, id);
  assert.deepEqual([read.phase, read.arrangement], ['arranging', { target: 'new_project', work_id: 'w', proposal }]);
  withContextJourneys(dir, s => { const now = s.get(id); now.drafts = { plugin_id: null, surface: null, status: 'pending', key: 'k', batches: [], total: 1, error: null, timing: { ms: 0, calls: 0 } }; s.save(now); });
  const after = readContextJourney(dir, id);
  assert.deepEqual([after.phase, after.drafts!.status], ['arranging', 'failed'], 'nothing is drafting any more, and the round goes on');
});

test('ONB-LIM-07 a full disk stops the round at the file it hit, and continuing reads on from that file with nothing skipped', async t => {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, s => s.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'browser', selected: true, text: 'unused: readSource answers' }] });
  let full = true;
  const files = () => [{ path: 'a.md', bytes: Buffer.from('# A\n\nFirst fact.') },
    { path: 'b.md', get bytes() { if (full) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); return Buffer.from('# B\n\nSecond fact.'); } },
    { path: 'c.md', bytes: Buffer.from('# C\n\nThird fact.') }];
  const ports = { ...pagesPorts(dir), readSource: async () => ({ name: 'test', locator: 'upload', files: files() }) };
  startContextJourney(dir, id, ports);
  const stopped = await waitContextJourney(dir, id);
  assert.equal(stopped.phase, 'failed'); assert.deepEqual(stopped.failure, { code: "onboarding.context.disk_full", text_key: "workbench.context-onboarding.error.disk-full" });
  assert.equal(stopped.sources[0]!.reading?.done, 1, 'the checkpoint stands at the file the disk stopped');
  assert.equal(stopped.sources[0]!.issues, undefined, 'no file is marked skipped for the disk');
  full = false;
  startContextJourney(dir, id, ports);
  const done = await waitContextJourney(dir, id);
  assert.equal(done.phase, 'arranging', done.error ?? '');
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

// The staged copies are the person's own files: they go with the project whose round took them, not 30 days later.
test('BL-onboarding-journeys-project-deleted deleting a project removes what its onboarding rounds staged; other rounds keep theirs, and a closed Host leaves no step', async t => {
  const dir = await home(t), gone = randomUUID(), kept = randomUUID(), late = randomUUID();
  const roundDir = (id: string) => join(dir, 'context-onboarding', 'journeys', id);
  const stage = async (id: string, project: string) => { withContextJourneys(dir, s => { s.create(id, project); }); await stageContextFile(dir, id, 'a.md', Buffer.from('# A\n\nFact.')); };
  await stage(gone, 'project-gone'); await stage(kept, 'project-kept');
  const owners = () => projectDeletedHooksFor(dir).owners(), ids = () => owners().map(owner => owner.id);
  const deleteProject = async (project: string) => { for (const owner of owners()) if (['context-onboarding', 'onboarding-staging'].includes(owner.id)) await owner.clear(project); };
  const periodic = createPeriodicTasks();
  try {
    registerOnboardingStagingCleanup(dir, periodic);
    assert.ok(ids().indexOf('context-onboarding') >= 0 && ids().indexOf('context-onboarding') < ids().indexOf('onboarding-staging'), 'the rounds are forgotten before their files are looked at');
    await deleteProject('project-gone');
    await assert.rejects(stat(roundDir(gone)), { code: 'ENOENT' });
    assert.ok((await stat(roundDir(kept))).isDirectory());
    assert.equal(readContextJourney(dir, kept).requires_reselection, undefined, 'another project\'s round goes on with its files');
  } finally { await periodic.stop(); }
  assert.equal(ids().includes('onboarding-staging'), false);

  await stage(late, 'project-late');
  await deleteProject('project-late');
  assert.ok((await stat(roundDir(late))).isDirectory(), 'without a Host only the round is forgotten');
  assert.equal(await removeIdleJourneyStaging(dir), 1, 'what the next start does');
  await assert.rejects(stat(roundDir(late)), { code: 'ENOENT' });
  assert.ok((await stat(roundDir(kept))).isDirectory());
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

/** A source whose reading fails with `thrown`: the failure as the Host kept it, with the words a reader gets for it. */
async function failedSource(t: TestContext, thrown: unknown) {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: "browser", selected: true, text: "Original mail body." }] });
  startContextJourney(dir, id, { ...pagesPorts(dir), readSource: async () => { throw thrown; } });
  const shown = (await waitContextJourney(dir, id)).sources[0]!, stored = withContextJourneys(dir, store => store.get(id)).sources[0]!;
  assert.equal(stored.error, undefined);
  assert.deepEqual(stored.failure, shown.failure);
  assert.ok(shown.error);
  return shown;
}

for (const [i, name] of ROUND_VALUES.entries()) {
  test(`RAC-2120 a failed source keeps the whole text argument and drops the diagnostic (case ${i + 1})`, async t => {
    const failure = { code: "material.invalid_document", text_key: "workbench.material.error.invalid-upload", text_args: { name } };
    const result = await failedSource(t, new ActionError(failure.code, "Upload rejected", failure));
    assert.deepEqual(result.failure, failure);
  });
  test(`RAC-2121 a failed source discards an uncoded diagnostic (case ${i + 1})`, async t => {
    assert.deepEqual((await failedSource(t, new Error(name))).failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
  });
}

test("RAC-2124 a non-Error source failure keeps only the generic refusal", async t => {
  assert.deepEqual((await failedSource(t, "x".repeat(700))).failure, { code: "actions.execution_failed", text_key: "common.error.internal" });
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
    const onboarding = words.filter(([key]) => /^workbench\.(?:context-onboarding|arrange)\./.test(key));
    assert.ok(onboarding.length >= 200, `${locale} still has onboarding words to check`);
    for (const [key, text] of onboarding) assert.doesNotMatch(key + ' ' + JSON.stringify(text), /\bcoding\b/i, key);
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
  const ports = { ...base,
    takers: <K extends Parameters<typeof onboardingTakers>[0]>(kind: K): readonly OnboardingTaker<K>[] =>
      kind === 'code_root' ? ([taker] as unknown as readonly OnboardingTaker<K>[]) : onboardingTakers(kind), take };
  const journeyOf = async (pick: string | undefined) => {
    const id = randomUUID(); withContextJourneys(dir, s => s.create(id));
    selectContextSources(dir, id, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json', 'README.md']),
      files: [await staged(dir, id, 'package.json', '{"name":"my-app"}'), await staged(dir, id, 'README.md', '# My app\nShip the login page')] }] });
    startContextJourney(dir, id, ports); const ready = await waitContextJourney(dir, id); assert.equal(ready.phase, 'arranging', ready.error ?? '');
    return adoptContextJourney(dir, id, { adoption_id: await ports.land(pick ? 'Ticked' : 'Not ticked'),
      ...pick ? { take: pick, first_task: ' Read it once ', code_root: '/tmp/not-the-folder', workspace_path: '/tmp/not-the-folder' } : {} }, ports);
  };
  const unticked = await journeyOf(undefined), ticked = await journeyOf(taker.plugin_id);
  assert.equal(ticked.phase, 'complete', ticked.error ?? ''); assert.deepEqual(ticked.adoption?.take, { plugin_id: taker.plugin_id, surface: taker.surface, code_root: folder, first_task: 'Read it once', default_set: true });
  assert.deepEqual(ticked.take_result?.open, { item_id: 'session-1', title: 'From getting started' });
  await pagesPorts(dir).withCatalog({ homeDirectory: dir }, async catalog => {
    assert.ok(catalog.projectPluginMembership(ticked.project_id).plugins.includes(taker.plugin_id), 'the taker is in the project');
    const output = catalog.projectDirectories(ticked.project_id).directories.find(d => d.default)!;
    assert.equal(output.canonical_path, await realpath(folder), 'the folder is the default working directory, set by the Host');
    assert.equal(calls.length, 1); assert.equal(calls[0]!.project, ticked.project_id);
    assert.deepEqual(calls[0]!.input.code_root, { workspace_id: output.workspace_id });
    assert.equal(calls[0]!.input.first_task, 'Read it once', 'and what the person agreed to do first');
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
  startContextJourney(dir, refusedId, refusing); await waitContextJourney(dir, refusedId);
  const refused = await adoptContextJourney(dir, refusedId, { adoption_id: await ports.land('Refused'), take: taker.plugin_id }, refusing);
  assert.equal(refused.phase, 'complete', refused.error ?? ''); assert.deepEqual(refused.take_result, { open: null, materials: 0, of: refused.take_result!.of, not_taken: 'refused' });
  // A transient failure is not a refusal: the round completes, but says it could not hand over rather than that the plugin said no.
  const transient = { ...ports, take: async (home: string, project: string, definition: ActionDefinition): Promise<BoundActionClient> => definition.capability_id === keeper.take.capability_id
    ? base.take(home, project, definition) : ({ discover: async () => [], discoverOne: async () => undefined, invoke: async () => { throw new Error('not now'); } }) };
  const transientId = randomUUID(); withContextJourneys(dir, s => s.create(transientId));
  selectContextSources(dir, transientId, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json']), files: [await staged(dir, transientId, 'package.json', '{"name":"my-app"}')] }] });
  startContextJourney(dir, transientId, transient); await waitContextJourney(dir, transientId);
  const unavailable = await adoptContextJourney(dir, transientId, { adoption_id: await ports.land('Unavailable'), take: taker.plugin_id }, transient);
  assert.equal(unavailable.phase, 'complete', unavailable.error ?? ''); assert.equal(unavailable.take_result?.not_taken, 'unavailable');
  // Only the folder the person picked goes (BCD-17): a round that failed after the folder became the default, and whose default the person
  // changed before retrying, completes without handing anything over.
  const movedId = randomUUID(), elsewhere = join(dir, 'elsewhere'); await mkdir(elsewhere); withContextJourneys(dir, s => s.create(movedId));
  selectContextSources(dir, movedId, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json']), files: [await staged(dir, movedId, 'package.json', '{"name":"my-app"}')] }] });
  startContextJourney(dir, movedId, ports); await waitContextJourney(dir, movedId);
  const failing = { ...ports, take: async (home: string, project: string, definition: ActionDefinition): Promise<BoundActionClient> => {
    const client = await ports.take(home, project, definition);
    return { discover: () => client.discover(), discoverOne: ref => client.discoverOne(ref), invoke: async (definition, input) => {
      if ((input as { request_id?: string }).request_id === movedId + ':sources:S1') throw new Error('Document storage temporarily unavailable');
      return client.invoke(definition, input);
    } };
  } };
  const failed = await adoptContextJourney(dir, movedId, { adoption_id: await ports.land('Moved'), take: taker.plugin_id }, failing);
  assert.equal(failed.phase, 'failed');
  await pagesPorts(dir).withCatalog({ homeDirectory: dir }, catalog => catalog.commit(() => catalog.changeDirectories({ project_id: failed.project_id, actor_id: 'web-user',
    change: { kind: 'set_default', target: { workspace_path: elsewhere } }, expected_revision: catalog.projectDirectories(failed.project_id).revision })));
  const before = calls.length, moved = await adoptContextJourney(dir, movedId, {}, ports);
  assert.equal(moved.phase, 'complete', moved.error ?? ''); assert.equal(moved.take_result?.not_taken, 'moved'); assert.equal(calls.length, before, 'nothing is handed');
  const other = randomUUID(); withContextJourneys(dir, s => s.create(other));
  selectContextSources(dir, other, { sources: [{ kind: 'custom', selected: true, path: folder, metadata: meta(['package.json']), files: [await staged(dir, other, 'package.json', '{"name":"my-app"}')] }] });
  startContextJourney(dir, other, ports); await waitContextJourney(dir, other);
  await assert.rejects(adoptContextJourney(dir, other, { adoption_id: await ports.land('x'), take: '94020ba8-1177-4976-a21a-f2ee58b702e2' }, ports), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
  const plain = randomUUID(); withContextJourneys(dir, s => s.create(plain));
  selectContextSources(dir, plain, { sources: [{ kind: 'directory', selected: true, files: [await staged(dir, plain, 'brief.md', '# Brief\nLaunch')] }] });
  startContextJourney(dir, plain, ports); await waitContextJourney(dir, plain);
  await assert.rejects(adoptContextJourney(dir, plain, { adoption_id: await ports.land('x'), take: taker.plugin_id }, ports), { code: "onboarding.context.invalid", text_key: "common.error.invalid" });
});

test("118-3 the folder the person chose for the code, in the system's own window, becomes the new space's default one and is handed over, whatever is in it", async t => {
  const dir = await home(t), base = pagesPorts(dir), [taker] = onboardingTakers('code_root'), handed: string[] = [];
  const outside = await mkdtemp(join(tmpdir(), 'molis-code-')), folder = join(outside, 'site'); t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(folder); await writeFile(join(folder, 'index.html'), '<h1>Cinema</h1>');
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  const ports = { ...base, take: async (home: string, project: string, definition: ActionDefinition): Promise<BoundActionClient> => definition.capability_id !== taker!.take.capability_id ? base.take(home, project, definition)
    : fakeBoundActionClient({ discover: async () => [], invoke: async (_definition, input) => { handed.push((input as { code_root: { workspace_id: string } }).code_root.workspace_id); return { open: null } as never; } }) };
  const guard = { beforeEffect: async () => {}, assertCurrent: () => {} }, id = randomUUID();
  withContextJourneys(dir, store => store.create(id));
  assert.equal((await chooseCodeFolder(dir, id, { pickFolder: async () => null }, guard)).code_folder, null, 'a closed window changes nothing');
  await assert.rejects(chooseCodeFolder(dir, id, { pickFolder: async () => folder }, { ...guard, assertCurrent: () => { throw new ActionError('actions.cancelled', 'left', { text_key: 'common.error.cancelled' }); } }), { code: 'actions.cancelled' });
  assert.equal(readContextJourney(dir, id).code_folder, undefined, 'a page that is gone chooses nothing');
  await chooseCodeFolder(dir, id, { pickFolder: async () => folder }, guard);
  // The round is still being chosen: what the page saves of it leaves the folder alone, and names none itself.
  assert.equal(selectContextSources(dir, id, { sources: [], code_folder: '/tmp/not-the-folder' }).code_folder, folder);
  const done = await adoptContextJourney(dir, id, { adoption_id: await ports.land('Site'), take: taker!.plugin_id }, ports);
  assert.equal(done.phase, 'complete', done.error ?? '');
  const output = await base.withCatalog({ homeDirectory: dir }, catalog => catalog.projectDirectories(done.project_id).directories.find(one => one.default)!);
  assert.deepEqual([output.canonical_path, handed], [await realpath(folder), [output.workspace_id]]);
  await assert.rejects(chooseCodeFolder(dir, id, { pickFolder: async () => folder }, guard), { code: 'onboarding.context.invalid' }, 'an adopted round keeps its folder');

  // One that cannot be the default by then holds nothing up: the space and what was brought are there, and the page is told.
  const later = randomUUID(); withContextJourneys(dir, store => store.create(later));
  await assert.rejects(chooseCodeFolder(dir, later, { pickFolder: async () => dir }, guard), { code: 'onboarding.context.invalid', text_key: 'workbench.arrange.plan.folder-app-data' });
  selectContextSources(dir, later, { sources: [{ kind: 'files', selected: true, files: [await staged(dir, later, 'brief.md', '# Brief\nLaunch')] }] });
  await chooseCodeFolder(dir, later, { pickFolder: async () => folder }, guard);
  startContextJourney(dir, later, ports); await waitContextJourney(dir, later);
  await rename(folder, folder + '-moved');
  const without = await adoptContextJourney(dir, later, { adoption_id: await ports.land('Moved away'), take: taker!.plugin_id }, ports);
  assert.deepEqual([without.phase, without.take_result?.not_taken, handed.length], ['complete', 'not_default', 1], without.error ?? '');
  const store = openPagesStore(dir, without.project_id); try { assert.equal(store.list().length, 1); } finally { store.close(); }
});

test("118-3 a folder brought as material and gone by the time the new project is made does not hold it up, and is let go of in the personal space", async t => {
  const dir = await home(t), base = pagesPorts(dir), outside = await mkdtemp(join(tmpdir(), 'molis-brought-')), folder = join(outside, 'notes'), id = randomUUID();
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(folder); const path = await realpath(folder);
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  const held = new Map<string, string>([['linked', path]]), refused: string[] = [];
  const ports = { ...base, folders: async (_home: string, project: string) => fakeBoundActionClient({ discover: async () => [], invoke: async (definition, input) => {
    if (definition.capability_id.endsWith('.get')) return { directories: project === 'personal' ? [...held].map(([workspace_id, canonical_path]) => ({ workspace_id, canonical_path })) : [] } as never;
    if (definition.capability_id.endsWith('.remove')) { held.delete((input as { workspace_id: string }).workspace_id); return {} as never; }
    refused.push(project); throw new ActionError('projects.directory_missing', 'gone', { text_key: 'workbench.projects.error.folder-inaccessible', kind: 'invalid' });
  } }) };
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: 'files', selected: true, files: [await staged(dir, id, 'brief.md', '# Brief\nLaunch')] }] });
  startContextJourney(dir, id, ports); await waitContextJourney(dir, id);
  withContextJourneys(dir, store => { const journey = store.get(id); journey.folders = [path]; store.save(journey); });
  const done = await adoptContextJourney(dir, id, { adoption_id: await ports.land('Notes') }, ports);
  assert.deepEqual([done.phase, held.size, refused], ['complete', 0, [done.project_id]], done.error ?? '');
  const store = openPagesStore(dir, done.project_id); try { assert.equal(store.list().length, 1); } finally { store.close(); }
});

test("118-3 a ready-made scene picked after a talk with the Assistant does not take over what was said there: the project's introduction, and what is left to go on with", async t => {
  const dir = await home(t), ports = pagesPorts(dir), proposal = { source: { kind: 'draft' as const, draft_id: 'd', revision: 1 }, understanding: '像是一次线下放映的筹备', title: '河岸放映会', first_task: 'x', plugins: [], put_away: [], unknown_plugins: [], gaps: [] };
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  for (const pick of [undefined, { scene_id: 'scene' }]) {
    const id = randomUUID();
    withContextJourneys(dir, store => { const journey = store.create(id); Object.assign(journey, { phase: 'arranging', arrangement: { target: 'new_project', proposal }, wish: '办放映会', ...(pick && { pick }) }); store.save(journey); });
    assert.equal(withContextJourneys(dir, store => store.latestIncomplete())?.title, pick ? '办放映会' : '河岸放映会');
    const done = await adoptContextJourney(dir, id, { adoption_id: await ports.land(pick ? '写代码' : '河岸放映会') }, ports);
    assert.equal(done.phase, 'complete', done.error ?? '');
    assert.equal(readProjectArrival(dir).projects[done.project_id]?.description ?? null, pick ? null : '像是一次线下放映的筹备');
  }
});


test("starting blank after a proposal keeps the chosen name without adopting the suggestion, even on retry", async t => {
  const dir = await home(t), id = randomUUID(), ports = pagesPorts(dir), title = "New  計画";
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  const proposal = { source: { kind: "draft" as const, draft_id: "d", revision: 1 }, understanding: "A screening in July", title: "Screening", first_task: "Check dates", plugins: [], put_away: [], unknown_plugins: [], gaps: [] };
  withContextJourneys(dir, store => {
    const journey = store.create(id);
    journey.phase = "arranging";
    journey.arrangement = { target: "new_project", proposal };
    store.save(journey);
  });
  const failAfterCreate: typeof withCatalog = async (options, operation) => {
    await withCatalog(options, operation);
    throw new Error("Creation reply lost");
  };
  const accepted = await adoptContextJourney(dir, id, { blank: true, title }, { ...ports, withCatalog: failAfterCreate });
  assert.equal(accepted.phase, "failed");
  const done = await adoptContextJourney(dir, id, {}, ports);
  assert.equal(done.phase, "complete", done.error ?? "");
  assert.equal(done.project_id, accepted.project_id);
  await ports.withCatalog({ homeDirectory: dir }, catalog => {
    assert.deepEqual(catalog.listProjects().map(project => project.display_name), [title]);
  });
  const saved = withContextJourneys(dir, store => store.get(id));
  assert.equal(saved.arrangement?.proposal?.understanding, proposal.understanding);
  assert.equal(saved.adoption?.body, "");
  assert.equal(readProjectArrival(dir).projects[done.project_id]?.description ?? null, null);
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

test("3C #46 gmail.mail.no-body reason passes through readOnboardingMail, prepareContextDocument and presentContextJourney", async t => {
  const dir = await home(t);
  await startService(dir, "gmail");
  await runWithMolisWorkHome(dir, async () => {
    const connection = withConnectorConnections(dir, s => s.createToken({ serviceId: "gmail", displayName: "Fixture account", token: "fixture-token", accountLabel: "fixture@example.com" }));
    oauthNetwork(t, async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "empty123" }] });
      return Response.json({ payload: { mimeType: "multipart/mixed", headers: [{ name: "Subject", value: "Attachment only" }], parts: [{ mimeType: "application/pdf", filename: "doc.pdf", body: { attachmentId: "att1" } }] } });
    });
    const read = await runWithLocale("en", () => readOnboardingMail(dir, { kind: "mail", service_id: "gmail", selected: true, connection_id: connection.connection_id, days: 7 }));
    assert.equal(read.files.length, 1);
    assert.match(read.files[0]!.reason ?? "", /No readable message body/u);
    const prepared = await prepareContextDocument(dir, "journey-no-body", "mail", read.files[0]!);
    assert.ok("issue" in prepared);
    assert.match(prepared.issue.reason ?? "", /No readable message body/u);
    const presented = presentContextJourney({
      id: "journey-no-body",
      status: "idle",
      sources: [{ kind: "mail", selected: true, files: read.files, issues: [prepared.issue] }],
    } as unknown as ContextJourney);
    assert.match(presented.sources[0]!.files![0]!.reason ?? "", /No readable message body/u);
    assert.match(presented.sources[0]!.issues![0]!.reason ?? "", /No readable message body/u);
  });
});

for (const change of ["cancelled", "switched"] as const) {
  test(`C-09 onboarding.context.adopt stops before writes when ${change} mid-flight at catalog, consent, or completion phases`, async t => {
    const dir = await home(t), service = new ActionService();
    service.registerProvider(contextOnboardingProvider());
    const refused = change === "cancelled" ? { code: "actions.cancelled" } : { code: "account.switched" };

    const makeCall = (ports: ContextOnboardingEntry["ports"]) => {
      const controller = new AbortController();
      let current = true;
      const trigger = () => { if (change === "cancelled") controller.abort(); else current = false; };
      const call = {
        host: { homeActionClient: () => service, actionClient: () => service },
        request: { headers: {} },
        signal: controller.signal,
        assertCurrent: () => { if (!current) throw new ActionError("account.switched", "账号已切换", { text_key: "", kind: "conflict" }); },
        entry: { home: dir, ports },
      };
      return { call, trigger };
    };

    // 1. Mid-flight switch/cancel while acquiring catalog: zero catalog, folder, consent, document, or onboarding completion writes.
    {
      const id = randomUUID();
      withContextJourneys(dir, store => store.create(id));
      let writes = 0;
      const { call, trigger } = makeCall({
        withCatalog: async (_opts, op) => {
          trigger();
          return op({
            createProject: async () => { writes++; return {} as never; },
            addProjectPlugin: () => { writes++; },
            commit: async () => { writes++; },
          } as never);
        },
        folders: async () => { writes++; throw new Error("must not open folders"); },
        consent: async () => { writes++; },
        actions: async () => { writes++; throw new Error("must not bind actions"); },
        take: async () => { writes++; throw new Error("must not invoke taker"); },
      });
      await assert.rejects(
        contextOnboardingDoor.invoke(call, contextOnboardingActions.adopt.definition, { journey: id, body: { title: "Blocked before catalog", blank: true } }),
        refused,
      );
      assert.equal(writes, 0, "no downstream write ran after mid-flight authority loss");
      assert.equal(molisWorkOnboardingStatus(dir, 0).first_run_required, true, "onboarding state remained pending");
      const kept = withContextJourneys(dir, store => store.get(id));
      assert.equal(kept.phase, "selecting", "journey row was not overwritten with adopting/failed");
      assert.equal(kept.adoption, undefined);
    }

    // 2. Mid-flight switch/cancel after catalog commit (during ports.actions, before consent / document import / completion): zero post-switch writes.
    {
      const id = randomUUID();
      withContextJourneys(dir, store => store.create(id));
      selectContextSources(dir, id, { sources: [{ kind: "browser", selected: true, text: "Fact before switch" }] });
      const base = pagesPorts(dir);
      startContextJourney(dir, id, base);
      assert.equal((await waitContextJourney(dir, id)).phase, "arranging");
      const adoption_id = await base.land("Before Consent");
      let consentCalls = 0, takeCalls = 0;
      let trigger!: () => void;
      const built = makeCall({
        ...base,
        actions: async (...args) => {
          const client = await base.actions(...args);
          trigger();
          return client;
        },
        consent: async () => { consentCalls++; },
        take: async (homeDir, projectId, definition) => { takeCalls++; return base.take(homeDir, projectId, definition); },
      });
      trigger = built.trigger;
      await assert.rejects(
        contextOnboardingDoor.invoke(built.call, contextOnboardingActions.adopt.definition, { journey: id, body: { adoption_id } }),
        refused,
      );
      assert.equal(consentCalls, 0, "consent was not recorded after authority loss");
      assert.equal(takeCalls, 0, "document taker was not invoked after authority loss");
      assert.equal(molisWorkOnboardingStatus(dir, 0).first_run_required, true, "onboarding was not completed after authority loss");
      assert.notEqual(withContextJourneys(dir, store => store.get(id)).phase, "failed", "catch did not overwrite journey with failed after authority loss");
    }

    // 3. linkChosenFolders (onboarding.context.select) refuses folder writes when authority is lost during ports.folders.
    {
      const id = randomUUID(), folder = join(dir, `linked-${change}`);
      await mkdir(folder, { recursive: true });
      withContextJourneys(dir, store => store.create(id));
      let folderWrites = 0;
      let trigger!: () => void;
      const built = makeCall({
        withCatalog,
        folders: async () => {
          trigger();
          return fakeBoundActionClient({
            discover: async () => [],
            invoke: async (definition) => {
              if (definition.capability_id.endsWith(".get")) return { directories: [] } as never;
              folderWrites++;
              return {} as never;
            },
          });
        },
      });
      trigger = built.trigger;
      await assert.rejects(
        contextOnboardingDoor.invoke(built.call, contextOnboardingActions.select.definition, {
          journey: id,
          body: { sources: [{ kind: "custom", selected: true, path: folder }] },
        }),
        refused,
      );
      assert.equal(folderWrites, 0, "folder link write stopped after authority loss");
      assert.equal(withContextJourneys(dir, store => store.get(id)).folders, undefined);
    }

    // 4. start and reopen refuse a caller whose authority is already lost before mutating journey state.
    {
      const id = randomUUID();
      withContextJourneys(dir, store => store.create(id));
      selectContextSources(dir, id, { sources: [{ kind: "browser", selected: true, text: "Unstarted" }] });
      const { call, trigger } = makeCall({ withCatalog });
      trigger();
      const preRefused = change === "cancelled" ? { name: "AbortError" } : { code: "account.switched" };
      await assert.rejects(contextOnboardingDoor.invoke(call, contextOnboardingActions.start.definition, { journey: id }), preRefused);
      assert.equal(withContextJourneys(dir, store => store.get(id)).phase, "selecting");
      await assert.rejects(contextOnboardingDoor.invoke(call, contextOnboardingActions.reopen.definition, { journey: id }), preRefused);
    }

    // 5. Retrying a failed adoption transitions phase back to "adopting" & clears failure on first write gate,
    //    and aborting adopt after a concurrent background reading job settled never leaves a stale job in homeSlot.
    {
      const id = randomUUID();
      withContextJourneys(dir, store => {
        const journey = store.create(id);
        journey.phase = "failed";
        journey.failure = { code: "actions.execution_failed", text_key: "common.error.internal" };
        journey.adoption = { title: "Retry Blank", body: "", blank: true, keep: [] };
        store.save(journey);
      });
      const base = pagesPorts(dir);
      let seenPhase: string | undefined, seenFailure: unknown = "unset";
      const { call } = makeCall({
        ...base,
        actions: async (...args) => {
          const snap = withContextJourneys(dir, store => store.get(id));
          seenPhase = snap.phase;
          seenFailure = snap.failure;
          return base.actions(...args);
        },
      });
      const retried = await contextOnboardingDoor.invoke(call, contextOnboardingActions.adopt.definition, { journey: id, body: {} });
      assert.equal(seenPhase, "adopting", "failed-adoption retry transitions phase to adopting before writes");
      assert.equal(seenFailure, undefined, "failed-adoption retry clears previous failure");
      assert.equal(retried.phase, "complete");

      // Settled background reading job while adopt aborts before persistAdoption must not leak in jobs slot.
      const id2 = randomUUID();
      withContextJourneys(dir, store => store.create(id2));
      await stageContextFile(dir, id2, "settled.md", Buffer.from("# Settled\n\nBody."));
      selectContextSources(dir, id2, { sources: [{ kind: "browser", selected: true, text: "Background draft" }] });
      const draftEntered = Promise.withResolvers<void>(), draftRelease = Promise.withResolvers<void>();
      t.after(() => draftRelease.resolve());
      const [draftTaker] = onboardingTakers("drafts");
      assert.ok(draftTaker, "expected built-in drafts taker");
      startContextJourney(dir, id2, {
        ...base,
        withCatalog: async (_opts, op) => op({ listProjectPlugins: () => [draftTaker.plugin_id] } as never),
        take: async () => fakeBoundActionClient({
          discover: async () => [],
          invoke: async () => {
            draftEntered.resolve();
            await draftRelease.promise;
            return { batch: { batch_id: "b1", candidates: [], notes: [] } } as never;
          },
        }),
      });
      await draftEntered.promise;
      assert.equal(withContextJourneys(dir, store => store.get(id2)).phase, "arranging");
      let trigger2!: () => void;
      const built2 = makeCall({
        ...base,
        withCatalog: async (_opts, op) => {
          // Release background drafting and wait until previousReading settles while adopt holds the jobs slot.
          draftRelease.resolve();
          const deadline = Date.now() + 5_000;
          while (Date.now() < deadline && withContextJourneys(dir, store => store.get(id2)).drafts?.status !== "ready") {
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          assert.equal(withContextJourneys(dir, store => store.get(id2)).drafts?.status, "ready");
          await new Promise(resolve => setImmediate(resolve));
          trigger2();
          return op({ createProject: async () => assert.fail("must not write") } as never);
        },
      });
      trigger2 = built2.trigger;
      await assert.rejects(
        contextOnboardingDoor.invoke(built2.call, contextOnboardingActions.adopt.definition, { journey: id2, body: { title: "Aborted over settled read", blank: true } }),
        refused,
      );
      // If previousReading leaked in jobs, removeIdleJourneyStaging would skip id2 even after 31 days.
      await removeIdleJourneyStaging(dir, Date.now() + 31 * 24 * 60 * 60_000);
      assert.equal(withContextJourneys(dir, store => store.get(id2)).staging_removed, true, "settled previousReading was not leaked in jobs slot");
      await assert.rejects(stat(join(dir, "context-onboarding", "journeys", id2)), { code: "ENOENT" });
    }
  });
}

test("P2-8a context-onboarding jobs homeSlot shares running job identity across symlink and realpath Home spellings", async t => {
  const realHome = await home(t);
  const linkBase = await mkdtemp(join(tmpdir(), "molis-context-link-"));
  t.after(() => rm(linkBase, { recursive: true, force: true }));
  const linkHome = join(linkBase, "home-alias");
  await symlink(realHome, linkHome);

  const id = randomUUID();
  withContextJourneys(realHome, store => store.create(id));
  await stageContextFile(realHome, id, "note.md", Buffer.from("# Note\n\nBody."));
  selectContextSources(realHome, id, { sources: [{ kind: "browser", selected: true, text: "Live reading" }] });

  // 1. Start reading via symlink path; read, cleanup, and wait via realpath must see the same active job.
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  startContextJourney(linkHome, id, {
    withCatalog,
    readSource: async () => {
      entered.resolve();
      await release.promise;
      return { name: "test", locator: "upload", files: [{ path: "note.md", bytes: Buffer.from("# Note\n\nBody.") }] };
    },
  });
  await entered.promise;
  assert.equal(readContextJourney(realHome, id).phase, "reading", "realpath read sees active job started via symlink and does not mark actions.stopped");
  assert.equal(await removeIdleJourneyStaging(realHome, Date.now() + 31 * 24 * 60 * 60_000), 0, "cleanup via realpath skips staging of job started via symlink");
  release.resolve();
  const finished = await waitContextJourney(realHome, id);
  assert.equal(finished.phase, "arranging", "waitContextJourney via realpath awaits job started via symlink");

  // 2. Start reading via realpath; reopen via symlink must abort the running job's AbortSignal.
  reopenContextJourney(realHome, id);
  selectContextSources(realHome, id, { sources: [{ kind: "browser", selected: true, text: "Second reading" }] });
  const entered2 = Promise.withResolvers<void>(), release2 = Promise.withResolvers<void>();
  t.after(() => release2.resolve());
  let readSignal: AbortSignal | undefined;
  startContextJourney(realHome, id, {
    withCatalog,
    readSource: async (_home, _source, signal) => {
      readSignal = signal;
      entered2.resolve();
      await release2.promise;
      return { name: "test", locator: "upload", files: [] };
    },
  });
  await entered2.promise;
  const reopened = reopenContextJourney(linkHome, id);
  assert.equal(reopened.phase, "selecting");
  assert.equal(readSignal?.aborted, true, "reopen via symlink aborts job started via realpath");
  release2.resolve();
  await waitContextJourney(realHome, id);
});

test("P2-4② onboarding-staging project-deletion hook defers when journey row or running job remains and propagates DB errors", async t => {
  const dir = await home(t);
  const periodic = createPeriodicTasks();
  t.after(() => periodic.stop());
  registerOnboardingStagingCleanup(dir, periodic);
  const hooks = projectDeletedHooksFor(dir);
  assert.ok(hooks.owners().some(entry => entry.id === "onboarding-staging"), "onboarding-staging hook must be registered");

  const projectId = randomUUID();
  const journeyId = randomUUID();
  withContextJourneys(dir, store => store.create(journeyId, projectId));
  await stageContextFile(dir, journeyId, "draft.md", Buffer.from("# Draft\n\nBody."));
  const stagingDir = join(dir, "context-onboarding", "journeys", journeyId);

  // 1) Predecessor did not clear the project's journey row yet -> hook defers instead of silently completing.
  await assert.rejects(() => hooks.clear("onboarding-staging", projectId), (error: unknown) => error instanceof Error && error.name === "ProjectDeletedDeferred");
  assert.ok((await stat(stagingDir)).isDirectory(), "staging dir stays while deferred");

  // 2) Journey row is deleted, but a background job for that journey ID is still running -> hook defers.
  selectContextSources(dir, journeyId, { sources: [{ kind: "browser", selected: true, text: "Running" }] });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(async () => { release.resolve(); await waitContextJourney(dir, journeyId).catch(() => undefined); });
  startContextJourney(dir, journeyId, {
    withCatalog,
    readSource: async () => {
      entered.resolve();
      await release.promise;
      return { name: "test", locator: "upload", files: [] };
    },
  });
  await entered.promise;
  const db = openHomeSqliteDatabase(dir, "home");
  try { db.prepare("DELETE FROM context_onboarding_journeys WHERE json_extract(body, '$.project_id') = ?").run(projectId); } finally { db.close(); }
  await assert.rejects(() => hooks.clear("onboarding-staging", projectId), (error: unknown) => error instanceof Error && error.name === "ProjectDeletedDeferred");
  assert.ok((await stat(stagingDir)).isDirectory(), "staging dir stays while job is running");

  // 3) Once job settles, hook deletes orphaned staging cleanly.
  release.resolve();
  await waitContextJourney(dir, journeyId).catch(() => undefined);
  assert.equal(await hooks.clear("onboarding-staging", projectId), true);
  await assert.rejects(stat(stagingDir), { code: "ENOENT" });

  // 4) Corrupt/unreadable journey DB with an existing staging directory propagates error rather than marking complete.
  const orphanId = randomUUID();
  await mkdir(join(dir, "context-onboarding", "journeys", orphanId), { recursive: true });
  releaseHeldHomeSqlite(dir);
  await writeFile(homeSqlitePath(dir, "home"), "not-a-sqlite-db");
  await assert.rejects(() => hooks.clear("onboarding-staging", projectId), (error: unknown) => error instanceof Error && /not a database|schema_version_mismatch|format|SQLITE/iu.test(`${(error as { code?: string }).code ?? ""} ${error.message}`));
});
