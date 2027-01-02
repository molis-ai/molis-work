import { NO_JUDGE } from "./fixtures/judgment-provider.js";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import {personalSyncFixture} from './fixtures/personal-sync-coordinator.js';
import { runtimePersonalSync, syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import {openFormStore,openDatasetStore,openPptStore,openLingguangStore,openWorkflowsStore,openJellyStore,openTodoStore} from './fixtures/plugin-sync-stores.js';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {ATTENTION_OVERVIEW_SOURCE, LocalProjectDatabase, homeAgentDefinitions, partitionPluginScope, personalConfigRegistrations, pluginSyncDatabaseDeclaration, homeLayoutsSyncSelection, homePicture, homePiecesSyncSelection, keepHomePicture} from '@molis-ai/molis-work-app-local-host/testing';
import type { SyncEvent, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {AttentionDispositions, attentionContentDigest} from '@molis-ai/molis-work-service-attention';
import { APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION, appearanceSelectionActions, type UiAppearanceSelection } from '@molis-ai/molis-work-contracts/platform/ui';
import { bindActionClient, type ActionCallContext } from '@molis-ai/molis-work-contracts/platform/actions';
import { ActionService } from '@molis-ai/molis-work-kernel';
import { createAppearanceOwner } from '@molis-ai/molis-work-service-appearance';
import { blueprintActions, type BlueprintDraftResult } from '@molis-ai/molis-work-contracts/services/blueprints';
import { blueprintProvider } from '@molis-ai/molis-work-service-blueprints';
import { createFunctionsService } from '@molis-ai/molis-work-module-judgment-rules';
import { createHomeLayouts, createSurfaceCorrections } from '@molis-ai/molis-work-service-surfaces';
import type { Blueprint } from '@molis-ai/molis-work-contracts/platform/blueprints';
import { ASSISTANT_PLUGIN_ID } from '@molis-ai/molis-work-contracts/services/assistant';
import { syncNamespace, type SyncSelection } from '@molis-ai/molis-work-module-sync-replication';
import { applySqliteBaseline, ensureStorageSpace, openAssetBlobStore, openPartitionLibrary, openSqliteConnection } from '@molis-ai/molis-work-storage';
import { openOverviewIndex } from '@molis-ai/molis-work-service-search';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext } from 'node:test';
import {formManifest} from '@molis-ai/molis-work-plugin-form';
import {datasetManifest} from '@molis-ai/molis-work-plugin-dataset';
import {pptManifest} from '@molis-ai/molis-work-plugin-ppt';
import {lingguangManifest} from '@molis-ai/molis-work-plugin-lingguang';
import {workflowsManifest} from '@molis-ai/molis-work-plugin-workflows';
import {jellyManifest} from '@molis-ai/molis-work-plugin-jelly';
import {todoManifest} from '@molis-ai/molis-work-plugin-todo';
import {SCHEDULE_DATABASE, SCHEDULE_PLUGIN_ID, scheduleManifest} from '@molis-ai/molis-work-plugin-schedule';
import {FEED_DATABASE, FEED_PLUGIN_ID, feedManifest,FeedOutRuleStore} from '@molis-ai/molis-work-plugin-feed';
import {GOALS_PLUGIN_ID, goalsActions} from '@molis-ai/molis-work-plugin-goals';
import { person } from './fixtures/home-runtime.js';
import {SourcesModule} from '@molis-ai/molis-work-plugin-feed/store';
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { openCharacters } from './fixtures/characters-store.js';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import { CHARACTER_PLUGIN_ID } from '@molis-ai/molis-work-contracts/modules/characters';
test('Host exposes and transfers all registered creative collections through the shared coordinator',{timeout:60000},async t=>{
  const f=personalSyncFixture(t),previous=process.env.MOLIS_WORK_SYNC_LOCAL;process.env.MOLIS_WORK_SYNC_LOCAL='1';
  t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_LOCAL;else process.env.MOLIS_WORK_SYNC_LOCAL=previous;});t.mock.method(globalThis,'fetch',f.transport);
  const name='多插件项目\r\n  '.repeat(500)+'末行';
  const project=await withMolisWorkProjectCatalog({homeDirectory:f.homes[0]},async c=>{
    const p=await c.createProject({display_name:'多插件项目',actor_id:'alice'});
    for(const plugin_id of ['form','dataset','ppt','lingguang','workflows','schedule','feed','todo','jelly'].map(builtinPluginUuid))c.addProjectPlugin({project_id:p.project_id,plugin_id,actor_id:'alice'});
    c.renameProject(p.project_id,name,'alice',p.display_name);return c.getProject(p.project_id);
  });
  await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},async c=>{await c.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},()=>{});for(const plugin_id of ['form','dataset','ppt','lingguang','workflows','schedule','feed','todo','jelly'].map(builtinPluginUuid))c.addProjectPlugin({project_id:project.project_id,plugin_id,actor_id:'alice'});});
  const sourceRuntime=await runtimePersonalSync(f.homes[0],f.space),targetRuntime=await runtimePersonalSync(f.homes[1],f.space);f.closeWith(()=>sourceRuntime.close());f.closeWith(()=>targetRuntime.close());const a=sourceRuntime.sync,b=targetRuntime.sync;
  const factories=[openFormStore,openDatasetStore,openPptStore,openLingguangStore];
  const ids=factories.map(open=>{const s=open(f.homes[0],project.project_id);try{return s.create({title:'跨设备业务内容'}).id;}finally{s.close();}});
  const workflow=(()=>{const s=openWorkflowsStore(f.homes[0], project.project_id);try{
    const flow=s.create({title:'跨设备流程',steps:[{step_id:'step-write',type:'ai',how:'write',instructions:'写一段',uses:[]}]});
    return {id:flow.workflow_id,run:s.beginRun(flow).run_id};
  }finally{s.close();}})();
  const jelly=(()=>{const s=openJellyStore(f.homes[0],project.project_id);try{const now=new Date().toISOString();return s.write(store=>store.insert('item',{id:'sync-item',title:'跨设备日程',kind:'event',category_id:'uncategorized',notes:'同步内容',start_date:'2026-12-24',end_date:'2026-12-24',start_time:null,end_time:null,time_zone:null,reminder_minutes:null,completed_at:null,revision:1,created_at:now,updated_at:now})).id;}finally{s.close();}})();
  // Todo and Jelly keep a library in each partition since batch 108: these are the project's.
  const todo=(()=>{const s=openTodoStore(f.homes[0],undefined,project.project_id);try{return s.create({title:'跨设备待办'},{actor:'user',actorId:'alice'}).item.id;}finally{s.close();}})();
  const character=(()=>{const s=openCharacters(f.homes[0],LOCAL_PERSON_ACTOR_ID);try{
    return s.service.create({title:'跨设备角色',instructions:'核对事实',host_tools:null}).character_id;
  }finally{s.close();}})();
  const scheduleScopeA=partitionPluginScope(f.homes[0],project.project_id,SCHEDULE_PLUGIN_ID,SCHEDULE_PLUGIN_ID);
  const feedScopeA=partitionPluginScope(f.homes[0],project.project_id,FEED_PLUGIN_ID,FEED_PLUGIN_ID);
  const scheduleDecl=pluginSyncDatabaseDeclaration(scheduleManifest,SCHEDULE_DATABASE);
  const feedDecl=pluginSyncDatabaseDeclaration(feedManifest,FEED_DATABASE);
  openPartitionLibrary({homeDirectory:f.homes[0],partitionRoot:scheduleScopeA.root,pluginUuid:scheduleScopeA.plugin_id,initialize:db=>applySqliteBaseline(db,scheduleScopeA.libraryPath(),scheduleDecl)}).close();
  openPartitionLibrary({homeDirectory:f.homes[0],partitionRoot:feedScopeA.root,pluginUuid:feedScopeA.plugin_id,initialize:db=>applySqliteBaseline(db,feedScopeA.libraryPath(),feedDecl)}).close();
  const scheduleDbA=openSqliteConnection(scheduleScopeA.libraryPath());
  const feedDbA=openSqliteConnection(feedScopeA.libraryPath());
  let feedRuleId='';
  try{
    scheduleDbA.prepare(`INSERT INTO schedule_tasks (task_id,title,instructions,repeat,enabled,created_at,updated_at) VALUES (?,?,?,?,1,?,?)`).run('sync-task','跨设备提醒','检查进展','{"rule":{"unit":"day","every":1},"start":"2026-10-14","time":"09:00","time_zone":null}','2026-10-14T00:00:00.000Z','2026-10-14T00:00:00.000Z');
    feedRuleId=new FeedOutRuleStore(fromProjectConnection(feedDbA)).create(project.project_id,{name:'跨设备捕捉',match:{contains:'发布'},enabled:true}).rule_id;
    new SourcesModule(fromProjectConnection(feedDbA)).commands.save({project_id:project.project_id,source_id:'portable-source',kind:'github',definition_id:'github.notifications',sync_kind:'github',name:'跨设备来源',description:'只同步描述与历史',status:'active',enabled:true,origin:'molis_work',config:{connection_id:'this-device-only-connection'},schedule:{mode:'interval',enabled:true,interval_minutes:30,next_pull_at:null},connection_ref:'this-device-only-reference',account_label:'This device',last_sync_at:null,last_outcome:null,last_error_code:null,imported_at:'2026-10-18T00:00:00.000Z',updated_at:'2026-10-18T00:00:00.000Z'});
  }finally{scheduleDbA.close();feedDbA.close();}
  await a.run();await b.run();
  const selections=[formManifest,datasetManifest,pptManifest,lingguangManifest,workflowsManifest,jellyManifest,todoManifest,scheduleManifest,feedManifest].flatMap(m=>m.sync!.collections.map(c=>({plugin_uuid:m.plugin_uuid,collection_id:c.id})));
  selections.push({plugin_uuid:CHARACTER_PLUGIN_ID,collection_id:'records'});
  for(const selection of selections){const available=a.status().collections.find(row=>row.selection.plugin_uuid===selection.plugin_uuid&&row.selection.collection_id===selection.collection_id);assert.ok(available,selection.plugin_uuid+' '+selection.collection_id+' '+JSON.stringify(a.status().collections));assert.deepEqual(available.selection,selection);}assert.ok(a.status().collections.some(c=>c.selection.plugin_uuid==='io.molis.work.module.projects.v1'));assert.equal(a.policy().selections.length,0,'all current owner collections are opt-in');
  await a.save({...a.policy(),selections});for(let round=0;round<4;round++){await a.run();await b.run();}assert.equal(a.status().error,null);assert.equal(b.status().error,null);
  factories.forEach((open,i)=>{const s=open(f.homes[1],project.project_id);try{assert.equal(s.get(ids[i]!).title,'跨设备业务内容');}finally{s.close();}});
  const received=openWorkflowsStore(f.homes[1], project.project_id);try{
    assert.equal(received.get(workflow.id).title,'跨设备流程');
    assert.equal(received.run(workflow.run).title,'跨设备流程');
    assert.throws(()=>received.assertOwnRun(workflow.run),{code:'workflows.invalid',text_key:'workflows.error.run-other-device'});
  }finally{received.close();}
  const receivedJelly=openJellyStore(f.homes[1],project.project_id);try{
    assert.equal(receivedJelly.read(store=>store.get('item',jelly))?.title,'跨设备日程');
  }finally{receivedJelly.close();}
  const receivedTodo=openTodoStore(f.homes[1],undefined,project.project_id);try{
    assert.equal(receivedTodo.get(todo,{actor:'user',actorId:'alice'}).title,'跨设备待办');
  }finally{receivedTodo.close();}
  const receivedCharacter=openCharacters(f.homes[1],LOCAL_PERSON_ACTOR_ID);try{
    assert.equal(receivedCharacter.service.get(character)?.title,'跨设备角色');
  }finally{receivedCharacter.close();}
  const scheduleScopeB=partitionPluginScope(f.homes[1],project.project_id,SCHEDULE_PLUGIN_ID,SCHEDULE_PLUGIN_ID);
  const feedScopeB=partitionPluginScope(f.homes[1],project.project_id,FEED_PLUGIN_ID,FEED_PLUGIN_ID);
  const receivedSchedule=openSqliteConnection(scheduleScopeB.libraryPath());
  const receivedFeed=openSqliteConnection(feedScopeB.libraryPath());try{
    const task=receivedSchedule.prepare('SELECT enabled,title FROM schedule_tasks WHERE task_id=?').get('sync-task') as {enabled:number;title:string};
    assert.equal(task.title,'跨设备提醒');assert.equal(task.enabled,0);
    const rule=new FeedOutRuleStore(fromProjectConnection(receivedFeed)).get(project.project_id,feedRuleId);
    assert.equal(rule.name,'跨设备捕捉');assert.equal(rule.enabled,false,'received capture rules cannot run before local opt-in');
    const source=new SourcesModule(fromProjectConnection(receivedFeed)).query.get(project.project_id,'portable-source');assert.equal(source.name,'跨设备来源');assert.equal(source.enabled,false);assert.equal(source.connection_ref,null);assert.deepEqual(source.config,{});assert.deepEqual(source.schedule,{mode:'manual'});
  }finally{receivedSchedule.close();receivedFeed.close();}
  for(const client of [a,b])for(const collection of client.status().collections)assert.deepEqual(collection.conflicts,[],collection.selection.plugin_uuid+' '+collection.selection.collection_id);
  const before=f.events.length;await a.run();await b.run();assert.equal(f.events.length,before,'no replication echo');
  assert.doesNotMatch(JSON.stringify(f.events),/this-device-only-connection|this-device-only-reference/,'source setup never enters the transport');
});

const personalPrompt = 'Check the saved facts.\n' + 'Read the full instruction.\n'.repeat(800) + 'Done.';
const configIds = ['appearance', 'surfaces', 'prompt_overrides', 'blueprints', 'judgment_rules', 'attention'];
const promptKey = ASSISTANT_PLUGIN_ID + '/assistant-base';
const configText = { literal: 'Personal planning' };
const configBlueprint: Blueprint = {
  title: configText, purpose: { audience: configText, work: configText, inputs: configText, outputs: configText, first_result: configText },
  parts: [{ part_id: 'note', layer: 'personal', required: false, proposal: { kind: 'content', type: 'notes.outline.v1', body: {} } }],
  steps: [{ step_id: 'next', title: configText, part_ids: ['note'] }],
  example_task: { title: configText, input: configText, step_ids: ['next'], result: { part_id: 'note', location: configText } },
};
const configAppearance: UiAppearanceSelection = {
  skin: { id: 'soft-workbench', revision: 1 }, font: { policy: 'pinned', scheme: { id: 'system-sans', revision: 1 } }, mono: null,
};
const configSlot = { kind: 'home' } as const;
const now = () => '2026-11-20T00:00:00.000Z';
const noop = () => {};
function appearanceClient(home: string, actor: string) {
  const owner = createAppearanceOwner(home, { locale: { defaultLocale: 'en', isSupported: (value): value is 'en' => value === 'en',
    readFailed: noop, writeFailed: noop, writeSucceeded: noop }, listenerFailed: noop });
  const dispatcher = new ActionService();
  const close = dispatcher.registerProvider(owner.provider());
  const client = bindActionClient(dispatcher, () => ({ actor_id: actor, audience: 'user' as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null,
    permissions: [APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION] }));
  return { client, close() { close(); owner.close(); } };
}

async function platformConfigPair(t: TestContext, plugins: readonly string[] = []) {
  // Attention is a platform registration even when Inbox is not running on either Home.
  const pair = await syncOwnerPair(t, plugins);
  const { source, owner } = pair;
  const withProject = <T>(side: typeof source, run: (db: LocalProjectDatabase['db'], projectId: string) => T): T => {
    const project = side.project();
    const store = new LocalProjectDatabase(project.database_path);
    try { return run(store.db, project.project_id); } finally { store.close(); }
  };
  const appearance = appearanceClient(source.home, owner);
  t.after(appearance.close);
  await appearance.client.invoke(appearanceSelectionActions.apply, {
    choice: { kind: 'selection', selection: configAppearance } });
  const caller: Pick<ActionCallContext, 'actor_id' | 'audience' | 'principal'> = { actor_id: owner, audience: 'user', principal: { kind: 'human', entry: 'workbench' } };
  const pin = async (position: number, expected_revision: string) => {
    const store = new LocalProjectDatabase(source.project().database_path);
    try {
      await createSurfaceCorrections(store.db, caller).correct({ slot: configSlot, subject: { kind: 'goal', id: 'saved-goal' },
        correction: 'pin', position, expected_revision }, { beforeEffect: async () => {}, current: noop }, now);
    } finally { store.close(); }
  };
  await pin(2, '0');
  const digest = attentionContentDigest({ subject_type: 'goal', subject_id: 'saved-goal', reason: 'manual', detail: {}, status: 'open' });
  withProject(source, (db, projectId) => {
    new AttentionDispositions(db).record(projectId, GOALS_PLUGIN_ID, 'persisted-attention', {
      status: 'done', seen_revision: 1, seen_incarnation: 'inc-persisted', content_digest: digest, by: owner, at: now(),
    });
  });
  const definitions = homeAgentDefinitions(source.home);
  definitions.prompts.save(promptKey, personalPrompt, allowedEditor(owner));
  const draftHandlers = (home: string) => {
    const provider = blueprintProvider({ home, locale: () => 'en', access: async () => { throw new Error('unused'); }, packs: () => [], projectExists: async () => false, ensureProject: async () => {}, notify: () => {} });
    const draftCaller = { actor_id: owner, project_id: null, audience: 'user', principal: { kind: 'human', entry: 'workbench' }, permissions: [], locale: 'en', beforeEffect: async () => {} } as never;
    const save = provider.handlers.find(h => h.capability_id === blueprintActions.draftSave.capability_id)!;
    const read = provider.handlers.find(h => h.capability_id === blueprintActions.draftRead.capability_id)!;
    return {
      saveDraft: (input: unknown) => save.handle(draftCaller, input) as Promise<BlueprintDraftResult>,
      readDraft: (draftId: string) => read.handle(draftCaller, { draft_id: draftId }) as Promise<{ draft: BlueprintDraftResult['draft'] }>,
    };
  };
  const blueprints = draftHandlers(source.home);
  const draft = (await blueprints.saveDraft({ blueprint: configBlueprint, expected_revision: null })).draft;
  assert.equal(draft.source.kind, 'draft');
  const draftId = draft.source.draft_id;
  const functions = createFunctionsService({ home: source.home, provider: NO_JUDGE });
  let rule: ReturnType<typeof functions.createChoice>;
  try { rule = functions.createChoice({ name: 'Personal test rule', function_key: 'personal_test_rule' }); }
  finally { functions.close(); }

  async function read(side: typeof source) {
    const skin = appearanceClient(side.home, owner);
    const decisions = createFunctionsService({ home: side.home, provider: NO_JUDGE });
    try {
      const selected = await skin.client.invoke(appearanceSelectionActions.get, {});
      const [surfaces, attention] = withProject(side, (db, projectId) => [
        createSurfaceCorrections(db, caller).read(configSlot).corrections.map(row => row.position),
        new AttentionDispositions(db).get(projectId, GOALS_PLUGIN_ID, 'persisted-attention')?.status ?? null,
      ] as const);
      const prompt = homeAgentDefinitions(side.home).prompts.view(promptKey);
      const present = decisions.getByKey(rule.function_key);
      let blueprint = null;
      try { blueprint = (await draftHandlers(side.home).readDraft(draftId)).draft.blueprint.title; }
      catch (error) { assert.equal((error as { code?: string }).code, 'actions.missing'); }
      return [selected.selection, surfaces, prompt.user ? prompt.body : null, blueprint, present?.name ?? null, attention];
    } finally { skin.close(); decisions.close(); }
  }
  async function editAll() {
    const selection = await appearance.client.invoke(appearanceSelectionActions.apply, { choice: { kind: 'restore' } });
    await pin(3, '1');
    const prompt = definitions.prompts.view(promptKey).user;
    assert.ok(prompt);
    definitions.prompts.save(promptKey, 'Recheck the saved facts.', allowedEditor(owner));
    // A large valid blueprint travels through the production chunk codec, across a part boundary.
    const title = { literal: 'Updated planning'.repeat(66_000) };
    await blueprints.saveDraft({ draft_id: draftId, expected_revision: 1, blueprint: { ...configBlueprint, title } });
    const decisions = createFunctionsService({ home: source.home, provider: NO_JUDGE });
    try { decisions.update(rule.id, { name: 'Updated personal rule' }); }
    finally { decisions.close(); }
    withProject(source, (db, projectId) => {
      new AttentionDispositions(db).record(projectId, GOALS_PLUGIN_ID, 'persisted-attention', {
        status: 'open', seen_revision: 1, seen_incarnation: 'inc-persisted', content_digest: digest, by: owner, at: '2026-11-08T00:01:00.000Z',
      });
    });
    return [selection.selection, [3], 'Recheck the saved facts.', title, 'Updated personal rule', 'open'];
  }
  return { ...pair, read, editAll };
}

test('AC-M1-04 each platform configuration has independent consent, restores through its owner and survives reopening', { timeout: 120_000 }, async t => {
  const { source, target, read, editAll, space } = await platformConfigPair(t);
  await source.sync.run();
  await target.sync.run();
  assert.deepEqual(source.sync.policy().selections, []);
  const original = await read(target);
  const expected = [configAppearance, [2], personalPrompt, configText, 'Personal test rule', 'done'];
  assert.notDeepEqual(original, expected);
  const selections: SyncSelection[] = [];
  for (const [index, id] of configIds.entries()) {
    const found = source.sync.status().collections.filter(row => row.selection.collection_id === id && row.group === 'platform');
    assert.equal(found.length, 1, id);
    selections.push(found[0]!.selection);
    await source.sync.save({ ...source.sync.policy(), selections: [...selections] });
    await source.sync.run();
    await target.sync.run();
    assert.equal(source.sync.status().error, null, id);
    assert.equal(target.sync.status().error, null, id);
    assert.deepEqual(await read(target), [...expected.slice(0, index + 1), ...original.slice(index + 1)], id);
  }
  const updated = await editAll();
  await source.sync.run();
  await target.sync.run();
  assert.deepEqual(await read(target), updated);
  await target.close();
  const reopened = await runtimePersonalSync(target.home, space);
  try {
    assert.deepEqual(await read({ ...target, ...reopened }), updated);
    assert.equal(reopened.sync.policy().selections.length, 6);
  } finally { await reopened.close(); }
});

test('AC-M1-05 SLIM-08 all six adapters reject oversize, physical paths and suspected credentials before owner writes and ignore a harmless unknown field', { timeout: 120_000 }, async t => {
  const { source, target, owner, space, read } = await platformConfigPair(t);
  const make = (side: typeof source) => {
    const selections = side.sync.status().collections.filter(row => row.group === 'platform' && configIds.includes(row.selection.collection_id)).map(row => row.selection);
    return personalConfigRegistrations({ home: side.home, actor: owner, spaceId: space.spaceId, authorize: noop,
      catalog: side.withCatalog, readCatalog: side.readCatalog, selected: () => ({ revision: 1, selections }) });
  };
  // The six adapters M1-B2 added; the person settings of batch 106 have their own refusals (security-invariants-person-settings).
  const origins = make(source).filter(row => configIds.includes(row.selection.collection_id));
  const attention = origins.find(row => row.selection.collection_id === 'attention')!;
  const project = source.project();
  const sourceOnlyPath = '/private/tmp/only-on-source';
  await source.withCatalog({ homeDirectory: source.home }, catalog =>
    catalog.commit(() => catalog.renameProject(project.project_id, sourceOnlyPath, owner, project.display_name)));
  assert.throws(() => attention.withReplica(replica => replica.next()), (error: unknown) => error instanceof Error && /\.sync_invalid$/u.test(String((error as { code?: string }).code ?? "")), 'attention does not publish a physical path used as the project title');
  await source.withCatalog({ homeDirectory: source.home }, catalog =>
    catalog.commit(() => catalog.renameProject(project.project_id, project.display_name, owner, sourceOnlyPath)));

  const targetById = new Map(make(target).map(row => [syncNamespace(row.selection), row]));
  const original = await read(target);
  for (const origin of origins) {
    const destination = targetById.get(syncNamespace(origin.selection))!;
    const mutation = origin.withReplica(replica => replica.next());
    assert.ok(mutation?.value, origin.title);
    for (const [index, mark] of [
      'x'.repeat(1024 * 1024), '/private/tmp/only-on-source', ['token', 'dummy-payload-value'].join('='), 'synthetic-only',
    ].entries()) {
      const value = structuredClone(mutation.value) as Record<string, unknown>;
      if (index === 3) value.clientSecret = mark;
      else if (origin.selection.collection_id === 'attention') {
        const facts = value.facts as { attention_content: { attention_dispositions: { by_actor: string }[] } };
        facts.attention_content.attention_dispositions[0]!.by_actor = mark;
      } else if (origin.selection.collection_id === 'appearance') {
        (value.selection as { skin: { id: string } }).skin.id = mark;
      } else if (origin.selection.collection_id === 'surfaces') {
        (value.data as Array<{ subject_id: string }>)[0]!.subject_id = mark;
      } else if (origin.selection.collection_id === 'prompt_overrides') {
        (value.data as { overrides: Array<{ body: string }> }).overrides[0]!.body = mark;
      } else if (origin.selection.collection_id === 'blueprints') {
        (value.data as { blueprint: { title: { literal: string } } }).blueprint.title.literal = mark;
      } else (value.data as { instructions: string }).instructions = mark;
      const event = { ...mutation, value, revision: index + 1, operationId: 'invalid-config-' + index };
      if (index === 0 && origin.selection.collection_id === 'blueprints') {
        // The wire codec, not the decoded draft, owns the inline payload limit.
        await assert.rejects(destination.content!.decode(event.key, value, async () => assert.fail('inline has no chunks')),
          { code: 'plugin.sync_limit', details: { reason: 'sync.chunk_manifest_missing', sync_waiting: false } });
      } else assert.throws(() => destination.withReplica(replica => replica.receive(event)), (error: unknown) => error instanceof Error && 'code' in error && (error.code === 'actions.input_invalid' || error.code === 'storage.sync_sections_invalid'), origin.title);
      assert.equal(destination.withReplica(replica => replica.counts().conflicts), 0, origin.title);
      assert.deepEqual(await read(target), original, origin.title);
    }
  }
  // SLIM-08: a harmless field this version does not know is ignored, not refused, and never reaches the owner's library.
  for (const id of ['appearance', 'prompt_overrides', 'surfaces', 'attention']) {
    const origin = origins.find(row => row.selection.collection_id === id)!, destination = targetById.get(syncNamespace(origin.selection))!;
    const mutation = origin.withReplica(replica => replica.next())!;
    const value = structuredClone(mutation.value) as Record<string, unknown>;
    value.added_later = { note: 'NEWER_VERSION_FIELD' };
    if (id === 'prompt_overrides') (value.data as Record<string, unknown>).added_later = 'NEWER_VERSION_FIELD';
    if (id === 'attention') (value.facts as { attention_content: { attention_dispositions: Record<string, unknown>[] } }).attention_content.attention_dispositions[0]!.added_later = 'NEWER_VERSION_FIELD';
    destination.withReplica(replica => {
      replica.receive({ ...mutation, value, revision: 10, operationId: 'newer-' + id });
      for (const held of replica.conflicts()) replica.resolve(held.key, 'remote');
    });
    assert.equal(destination.withReplica(replica => replica.counts().conflicts), 0, id);
  }
  const after = JSON.stringify(await read(target));
  assert.notEqual(after, JSON.stringify(original), 'the copies were taken');
  assert.doesNotMatch(after, /NEWER_VERSION_FIELD|added_later/u);
});

test('AC-M1-06 local space, another account, and a revoked account cannot read or write any platform configuration replica', { timeout: 120_000 }, async t => {
  const { source, owner, space } = await platformConfigPair(t);
  const local = mkdtempSync(join(tmpdir(), 'm1-b2-local-'));
  t.after(() => rmSync(local, { recursive: true, force: true }));
  ensureStorageSpace(local);
  const selections = source.sync.status().collections.filter(row => row.group === 'platform' && configIds.includes(row.selection.collection_id)).map(row => row.selection);
  for (const [home, actor, authorize] of [[local, owner, noop], [source.home, 'other-account', noop],
    [source.home, owner, () => { throw new Error('TEST_LEASE_REVOKED'); }]] as const) {
    const registrations = personalConfigRegistrations({ home, actor, spaceId: space.spaceId, authorize, catalog: source.withCatalog,
      readCatalog: source.readCatalog, selected: () => ({ revision: 1, selections }) });
    assert.equal(registrations.length, 10, "the six of M1-B2, the person settings of batch 106, the home layout of batch 113, what the person put on it, and who the Assistant is to them");
    const refusal = authorize === noop ? { code: 'actions.forbidden', text_key: 'common.error.forbidden' } : { message: 'TEST_LEASE_REVOKED' };
    for (const registration of registrations) {
      await assert.rejects(registration.refresh(), refusal);
      assert.throws(() => registration.withReplica(replica => replica.counts()), refusal);
      assert.throws(() => registration.withReplica(replica => replica.receive({ key: 'foreign', revision: 1, base: 0, operationId: 'forged', value: null })),
        refusal);
    }
  }
});

test('HOME-L5 the home layout goes between the person\'s own devices: only their row leaves and arrives (one row replacing another is HOME-L3)', { timeout: 120_000 }, async t => {
  const { source, target, owner, space } = await platformConfigPair(t);
  const ready = { beforeEffect: async () => undefined, current: noop };
  const mine = { blocks: [{ id: 'a', kind: 'platform' as const, block: 'outline' as const, count: 5 }] }, theirs = { blocks: [{ id: 'b', kind: 'platform' as const, block: 'since' as const, hidden: true as const }] };
  const layouts = <T>(side: typeof source, run: (db: LocalProjectDatabase['db']) => T | Promise<T>) => {
    const store = new LocalProjectDatabase(side.project().database_path);
    return Promise.resolve(run(store.db)).finally(() => store.close());
  };
  await layouts(source, async db => { await createHomeLayouts(db, { actor_id: owner }).save({ layout: mine }, ready, now); await createHomeLayouts(db, { actor_id: 'someone-else' }).save({ layout: theirs }, ready, now); });
  const selections = source.sync.status().collections.filter(row => row.group === 'platform' && row.selection.collection_id === 'home_layouts').map(row => row.selection);
  assert.equal(selections.length, 1, 'the home layout is its own platform collection');
  const make = (side: typeof source) => personalConfigRegistrations({ home: side.home, actor: owner, spaceId: space.spaceId, authorize: noop,
    catalog: side.withCatalog, readCatalog: side.readCatalog, selected: () => ({ revision: 1, selections }) }).find(row => row.selection.collection_id === 'home_layouts')!;
  const event = make(source).withReplica(replica => replica.next());
  assert.ok(event?.value, 'the person\'s layout is ready to go');
  assert.doesNotMatch(JSON.stringify(event.value), /"since"/u, 'another person\'s row does not leave the device');
  make(target).withReplica(replica => replica.receive({ ...event, revision: 1 }));
  assert.deepEqual(await layouts(target, db => createHomeLayouts(db, { actor_id: owner }).read()), { layout: mine, can_undo: true });
  assert.deepEqual(await layouts(target, db => createHomeLayouts(db, { actor_id: 'someone-else' }).read()), { layout: null, can_undo: false }, 'another person\'s row never arrives');
});

test('HOME-L6 what the person put on their home goes with its arrangement: a picture with its file, a page with its code, and one still shown there outlives its removal elsewhere', { timeout: 120_000 }, async t => {
  const { source, target, owner, space } = await platformConfigPair(t);
  const ready = { beforeEffect: async () => undefined, current: noop }, png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(200_000, 7)]);
  const homeOf = <T>(side: typeof source, run: (home: ReturnType<typeof createHomeLayouts>) => T | Promise<T>) => {
    const store = new LocalProjectDatabase(side.project().database_path);
    return Promise.resolve(run(createHomeLayouts(store.db, { actor_id: owner }))).finally(() => store.close());
  };
  const person = { actor_id: owner, project_id: source.project().project_id };
  const { asset, media_type } = await keepHomePicture(source.home, person, png, { signal: AbortSignal.timeout(10_000), beforeEffect: async () => undefined });
  const block = (id: string) => ({ id: 'block-' + id, kind: 'piece' as const, piece_id: id }), page = { kind: 'page' as const, html: '<a href="/x/y">去</a>', css: 'a { background: url(/a/b.png) }', js: 'const at = 4 / 2, r = /a\\/b/;', asked: '一块' };
  const pieces = [{ piece_id: 'pic', content: { kind: 'picture' as const, asset, media_type, pixel_width: 4, pixel_height: 4, alt: '门口' } }, { piece_id: 'page', content: page },
    { piece_id: 'ink', content: { kind: 'ink' as const, view_width: 100, view_height: 100, strokes: [{ tone: 'ink' as const, size: 3, points: Array.from({ length: 60_000 }, (_, at) => at % 100) }] } },
    { piece_id: 'key', content: { ...page, js: 'const api_key = "sk-ant-REDACTED";' } }];
  await homeOf(source, home => home.save({ layout: { blocks: pieces.map(piece => block(piece.piece_id)) }, pieces }, ready, now));
  const layouts = source.sync.status().collections.find(row => row.selection.collection_id === 'home_layouts')!.selection;
  const both = async () => { await source.sync.run(); await target.sync.run(); await source.sync.run(); assert.equal(source.sync.status().error, null); assert.equal(target.sync.status().error, null); };
  await source.sync.save({ ...source.sync.policy(), selections: [layouts] });
  await both();
  const there = await homeOf(target, home => home.pieces());
  assert.deepEqual(there.map(piece => piece.piece_id).sort(), ['ink', 'page', 'pic'], 'C-02: what holds a credential does not leave; the rest comes with the arrangement, chosen once');
  assert.deepEqual(there.find(piece => piece.piece_id === 'page')!.content, page);
  const chunks: Uint8Array[] = []; for await (const chunk of openAssetBlobStore(target.home).stream(homePicture(target.home, person, asset).asset_uuid)) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), png);
  // A drawing taken off and out of undo's reach goes from both.
  const showing = (...ids: string[]) => ({ layout: { blocks: ids.map(block) } });
  await homeOf(source, home => home.save(showing('pic', 'page', 'key'), ready, now)); await homeOf(source, home => home.save(showing('page', 'pic', 'key'), ready, now));
  await both();
  const ids = async (side: typeof source) => (await homeOf(side, home => home.pieces())).map(piece => piece.piece_id).sort();
  assert.deepEqual(await ids(target), ['page', 'pic']);
  // The arrangement that names a piece that is not here can still be changed.
  await homeOf(target, home => home.save(showing('key', 'pic'), ready, now));
  const selections = [homeLayoutsSyncSelection, homePiecesSyncSelection];
  const pieces_ = <T>(run: (replica: SyncReplicaAdapter) => T) => personalConfigRegistrations({ home: target.home, actor: owner, spaceId: space.spaceId, authorize: noop, catalog: target.withCatalog, readCatalog: target.readCatalog,
    selected: () => ({ revision: 1, selections }) }).find(row => row.selection.collection_id === 'home_pieces')!.withReplica(run);
  const key = JSON.stringify([person.project_id, 'home_pieces', 'pic']);
  assert.equal(pieces_(replica => replica.next()), null, 'nothing of it waits to go');
  pieces_(replica => replica.receive({ operationId: 'gone-elsewhere', key, base: 1, value: null, revision: 9_000 } satisfies SyncEvent));
  assert.deepEqual(await ids(target), ['page', 'pic'], 'a removal made elsewhere does not empty a block this page shows');
  assert.equal(pieces_(replica => replica.next())?.key, key, 'and the piece goes out again for the others');
});

test('AP-04 synced attention_dispositions invalidate and refresh ATTENTION_OVERVIEW_SOURCE in search.db', { timeout: 60_000 }, async t => {
  // The entry's owner is installed on both Homes: an owner's entries are read only while it is (batch 113 item 20).
  const { source, target, owner, space } = await platformConfigPair(t, ['goals'].map(builtinPluginUuid));
  const sourceProject = source.project(), targetProject = target.project();
  // Starting Goals on target creates its partition library and registers it as an installed owner.
  await bindActionClient(target.actions(), () => ({ ...person(['goals:read'], targetProject.project_id), actor_id: owner })).invoke(goalsActions.list, {});
  // Seed an open Goals attention entry in target's Goals partition library; source records an in_progress disposition to sync to target.
  const entryAt = '2026-11-08T00:00:00.000Z';
  const entryDigest = attentionContentDigest({ subject_type: 'goal_decision', subject_id: 'open-goal', reason: 'goal_decision', detail: {}, status: 'open' });
  const targetGoalsOwnDb = openSqliteConnection(partitionPluginScope(target.home, targetProject.project_id, GOALS_PLUGIN_ID, GOALS_PLUGIN_ID).libraryPath());
  try {
    targetGoalsOwnDb.prepare(
      `INSERT INTO molis_attention_entries (entry_id, subject_type, subject_id, status, reason, detail_json, revision, incarnation, created_at, updated_at, completed_at)
       VALUES (?, 'goal_decision', 'open-goal', 'open', 'goal_decision', '{}', 1, 'inc-open', ?, ?, NULL)`,
    ).run('synced-open-attention', entryAt, entryAt);
  } finally {
    targetGoalsOwnDb.close();
  }
  const sourceStore = new LocalProjectDatabase(sourceProject.database_path);
  try {
    new AttentionDispositions(sourceStore.db).record(sourceProject.project_id, GOALS_PLUGIN_ID, 'synced-open-attention', {
      status: 'in_progress', seen_revision: 1, seen_incarnation: 'inc-open', content_digest: entryDigest, by: owner, at: '2026-11-08T00:05:00.000Z',
    });
  } finally {
    sourceStore.close();
  }
  const selections = source.sync.status().collections.filter(row => row.group === 'platform' && row.selection.collection_id === 'attention').map(row => row.selection);
  const makeAttention = (side: typeof source) => personalConfigRegistrations({
    home: side.home, actor: owner, spaceId: space.spaceId, authorize: noop,
    catalog: side.withCatalog, readCatalog: side.readCatalog, selected: () => ({ revision: 1, selections }),
  }).find(row => row.selection.collection_id === 'attention')!;
  const origin = makeAttention(source), destination = makeAttention(target);
  const event = origin.withReplica(replica => replica.next());
  assert.ok(event, 'source has an attention mutation ready to sync');

  const index = openOverviewIndex({ homeDirectory: target.home, partitionRoot });
  const attentionRowIds = () => index.rows({ partitions: [targetProject.project_id], kinds: ['notification'], page_size: 50 }).items
    .filter(row => row.install_id === ATTENTION_OVERVIEW_SOURCE).map(row => row.row_id);
  try {
    index.stage({
      partition_id: targetProject.project_id,
      install_id: ATTENTION_OVERVIEW_SOURCE,
      plugin_id: ATTENTION_OVERVIEW_SOURCE,
      path: targetProject.database_path,
      kinds: ['notification'],
      table: 'attention',
    }).publish();
    assert.deepEqual(index.state(targetProject.project_id, ATTENTION_OVERVIEW_SOURCE), { dirty: false });
    assert.deepEqual(attentionRowIds(), []);
    // Read-only counts() does not mark or refresh ATTENTION_OVERVIEW_SOURCE.
    destination.withReplica(replica => replica.counts());
    assert.deepEqual(index.state(targetProject.project_id, ATTENTION_OVERVIEW_SOURCE), { dirty: false });
    assert.deepEqual(attentionRowIds(), []);
    // Receiving synced attention_dispositions triggers partitionChanged(target.home, projectId, ATTENTION_OVERVIEW_SOURCE), refreshing the cached overview rows.
    destination.withReplica(replica => replica.receive({ ...event, revision: 1 }));
    // A row is named by its owner and the entry: entry ids are unique only within one owner (batch 113 item 20).
    assert.ok(attentionRowIds().includes(`${GOALS_PLUGIN_ID}:synced-open-attention`),
      'synced open attention_dispositions must invalidate and refresh ATTENTION_OVERVIEW_SOURCE in search.db');
  } finally {
    index.close();
  }
});
