import { partitionPluginSyncFixture } from './fixtures/project-plugin-sync.js';
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { codeBundle, packageAuthor, packageManifest, PACKAGE_ACTIONS } from "./fixtures/code-package.js";
import { operationsOf, operate, person as installPerson, ref } from "./fixtures/home-sandbox.js";
import { syncOwnerPair } from "./fixtures/runtime-personal-sync.js";
import type {PluginDefinition} from '@molis-ai/molis-work-contracts/platform/plugin';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { MolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host';
import { pluginInstallActions, pluginSyncDatabaseDeclaration, discoverRuntimeSyncCollections, molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host/testing';
import { runWithLocale } from '@molis-ai/molis-work-host-base';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { createPersonalNotesSample } from '../examples/personal-sync-plugin/plugin.js';
import { partitionInstallation } from './fixtures/home-runtime.js';

async function hosts(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'runtime-sync-host-')), space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  const homes = ['a', 'b'].map(name => join(root, name)); homes.forEach(home => ensureStorageSpace(home, space));
  const samples = homes.map(() => createPersonalNotesSample());
  // Since batch 109-3 a plugin runs in partitions only, never in the Home: each Home's sample runs in its personal space, the partition the two
  // Homes of one storage space share by id, so the notes that were the Home's are the personal space's and keep one key on both sides.
  const owners = homes.map((home, i) => new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [samples[i]!.definition] } }));
  t.after(async () => { try { for (const host of owners) await host.close(); } finally { rmSync(root, { recursive: true, force: true }); } });
  let active = true; const authorize = () => { if (!active) throw new Error('ACCOUNT_REVOKED'); };
  const catalogRuns=owners.map((host,i)=>host.configurePersonalPlanning(homes[i]!,withMolisWorkProjectCatalog));
  const personal = await Promise.all(owners.map(async (host, i) => {
    const project = await catalogRuns[i]!({ homeDirectory: homes[i]! }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    await host.withProject(reference, () => {}, { activatePlugins: true });
    return { project_id: project.project_id, reference };
  }));
  const discover = async (i: number) => (await discoverRuntimeSyncCollections(homes[i]!, space.spaceId, owners[i]!, catalogRuns[i]!, authorize)).find(row => row.selection.plugin_uuid === samples[i]!.definition.manifest.plugin_uuid)!;
  return { space, homes, owners, samples, personal, discover, revoke() { active = false; } };
}

test('S-136 PCSYNC-01/15/25 actual Host discovers independent SDK data and namespaces bytes without inventing business owners', async t => {
  const f = await hosts(t), a = await f.discover(0), b = await f.discover(1);
  assert.ok(a); assert.ok(b); const bytes = Buffer.from([0, 255, 128, 13, 10]);
  f.samples[0]!.edit('same-key', { text: 'portable original', attachment: bytes.toString('base64') });
  const mutation = a.withReplica(replica => replica.next())!;
  assert.deepEqual(JSON.parse(mutation.key), [PERSONAL_SPACE_PROJECT_ID, 'same-key']);
  // The notes are the personal space's own: its pending note counts there. A partition instance answers only for the partitions it runs in,
  // so another project is refused, never read as clean (project-sync-children: an unknown scope never means clean).
  assert.equal(a.withReplica(replica=>replica.hasProjectChanges!(PERSONAL_SPACE_PROJECT_ID)),true,'the pending note is the personal space\'s own');
  assert.throws(()=>a.withReplica(replica=>replica.hasProjectChanges!('unrelated-project')),{code:'actions.plugin_unavailable'},'the personal space\'s notes invent no other project\'s owner');
  assert.deepEqual(mutation.value, { sync_runtime: 1, spaceId: f.space.spaceId, projectId: PERSONAL_SPACE_PROJECT_ID, value: { text: 'portable original', attachment: bytes.toString('base64') } });
  const encoded = a.content!.encode(mutation.key, mutation.value);
  const value = await b.content!.decode(mutation.key, encoded.value, async ref => encoded.blobs.find(blob => blob.digest === ref.digest)!.bytes);
  await b.prepare({ ...mutation, value, revision: 1 });
  b.withReplica(replica => replica.receive({ ...mutation, value, revision: 1 }));
  assert.deepEqual(f.samples[1]!.read().notes['same-key'], f.samples[0]!.read().notes['same-key']);
  assert.equal(b.withReplica(replica => replica.next()), null);
  a.withReplica(replica => replica.acknowledge(mutation.key, mutation.operationId, 1));
  f.samples[0]!.edit('same-key', null); const deletion = a.withReplica(replica => replica.next())!;
  assert.equal(deletion.value, null); b.withReplica(replica => replica.receive({ ...deletion, revision: 2 }));
  assert.equal(f.samples[1]!.read().notes['same-key'], undefined);
});

test('S-136 PCSYNC-01/06/25 actual Host refuses malformed scope, inner tombstones, stopped installations and late account writes', async t => {
  const f = await hosts(t), a = await f.discover(0), b = await f.discover(1);
  f.samples[0]!.edit('note', { text: 'never overwrite me', attachment: null });
  const mutation = a.withReplica(replica => replica.next())!, event = { ...mutation, revision: 1 };
  for (const value of [{ ...(mutation.value as object), spaceId: 'another-space' }, { ...(mutation.value as object), projectId: 'another-project' }, { ...(mutation.value as object), value: null }]) {
    await assert.rejects(() => b.prepare({ ...event, value }), { code: 'actions.input_invalid' });
    assert.throws(() => b.withReplica(replica => replica.receive({ ...event, value })), { code: 'actions.input_invalid' });
  }
  for (const [key, code] of [[`[ "${PERSONAL_SPACE_PROJECT_ID}","note"]`, 'actions.input_invalid'], [`["${PERSONAL_SPACE_PROJECT_ID}","note",0]`, 'actions.input_invalid'], ['["unknown-project","note"]', 'actions.plugin_unavailable']]) await assert.rejects(() => b.prepare({ ...event, key }), { code });
  assert.deepEqual(f.samples[1]!.read(), { notes: {} });
  const { platform, install: installation } = await partitionInstallation(f.owners[1]!, f.personal[1]!, f.samples[1]!.definition.manifest.plugin_uuid);
  await platform.runtime.stop(installation.install_id);
  assert.equal(b.available!(), false); assert.equal(await f.discover(1), undefined, 'discovery never re-enables a stopped installation');
  assert.throws(() => b.withReplica(replica => replica.receive(event)), { code: 'actions.plugin_unavailable' });
  f.revoke(); assert.throws(() => a.withReplica(replica => replica.next()), /ACCOUNT_REVOKED/); await assert.rejects(() => f.discover(0), /ACCOUNT_REVOKED/);
});

test('S-136 S-127 PCSYNC-15 Host conflict and recovery values retain the same scope as normal SDK transport',async t=>{
  const f=await hosts(t),a=await f.discover(0),b=await f.discover(1);
  f.samples[0]!.edit('note',{text:'base',attachment:null});const initial=a.withReplica(r=>r.next())!;
  a.withReplica(r=>r.acknowledge(initial.key,initial.operationId,1));b.withReplica(r=>r.receive({...initial,revision:1}));
  f.samples[0]!.edit('note',{text:'remote',attachment:null});f.samples[1]!.edit('note',{text:'local',attachment:Buffer.from('retained bytes').toString('base64')});
  const next=a.withReplica(r=>r.next())!;b.withReplica(r=>r.receive({...next,revision:2}));
  const inspected=b.withReplica(r=>r.inspectConflict!(next.key));assert.ok(inspected);
  const local={sync_runtime:1,spaceId:f.space.spaceId,projectId:PERSONAL_SPACE_PROJECT_ID,value:f.samples[1]!.read().notes.note};
  assert.deepEqual(inspected.local,local);assert.deepEqual(inspected.remote,next.value);
  const encoded=b.content!.encode(next.key,inspected.local),decoded=await b.content!.decode(next.key,encoded.value,async ref=>encoded.blobs.find(blob=>blob.digest===ref.digest)!.bytes);assert.deepEqual(decoded,local);
  b.withReplica(r=>r.resolve(next.key,'remote',inspected.revision,inspected.state));
  const retained=b.withReplica(r=>{const record=r.recoveries!()[0]!;return r.inspectRecovery!(record.id);});assert.ok(retained);
  assert.deepEqual(retained.local,local);assert.deepEqual(retained.remote,next.value);
  assert.deepEqual(f.samples[1]!.read().notes.note,{text:'remote',attachment:null});
});

test('S-136 PCSYNC-01/25 project instances keep identical local keys separate through the real Host composition', async t => {
  const home = mkdtempSync(join(tmpdir(), 'runtime-sync-project-')), space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space);
  const template = createPersonalNotesSample(), samples = new Map<string, ReturnType<typeof createPersonalNotesSample>>();
  const definition = { ...template.definition, async start(context: Parameters<typeof template.definition.start>[0]) {
    assert.ok(context.project_id); const sample = createPersonalNotesSample(); samples.set(context.project_id!, sample); return sample.definition.start(context);
  } };
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [definition] } });
  t.after(async () => { try { await host.close(); } finally { rmSync(home, { recursive: true, force: true }); } });
  const withCatalog=host.configurePersonalPlanning(home,withMolisWorkProjectCatalog);
  const projects = await withCatalog({ homeDirectory: home }, async catalog => [
    await catalog.createProject({ display_name: 'First', actor_id: 'alice' }), await catalog.createProject({ display_name: 'Second', actor_id: 'alice' }),
  ]);
  for(const project of projects) await host.withProject(molisWorkHostProjectReference({databasePath:project.database_path,projectId:project.project_id}),()=>{}, {activatePlugins:true});
  const registration = (await discoverRuntimeSyncCollections(home, space.spaceId, host, withCatalog, () => {})).find(row => row.selection.plugin_uuid === definition.manifest.plugin_uuid)!;
  assert.ok(registration); assert.equal(samples.size, 2);
  projects.forEach((project, i) => samples.get(project.project_id)!.edit('same-key', { text: `project ${i}`, attachment: null }));
  const first = registration.withReplica(replica => replica.next())!, [firstProject] = JSON.parse(first.key);
  assert.equal((first.value as { projectId: string }).projectId, firstProject);
  const second = registration.withReplica(replica => replica.next({ excludeKeys: [first.key] }))!;
  assert.notEqual(first.key, second.key); assert.notEqual((first.value as { projectId: string }).projectId, (second.value as { projectId: string }).projectId);
  const forged = { ...first, revision: 1, value: { ...(first.value as object), projectId: JSON.parse(second.key)[0] } };
  assert.throws(() => registration.withReplica(replica => replica.receive(forged)), { code: 'actions.input_invalid' });
  registration.withReplica(replica => replica.acknowledge(first.key, first.operationId, 1));
  assert.equal(registration.withReplica(replica => replica.counts()).pending, 1);
  assert.equal(registration.withReplica(replica => replica.next())!.key, second.key);
});

// PCSYNC-25: the same author source runs with only packed public packages, outside the workspace resolver.
test('an independently packed SDK sample installs in clean developer folders and keeps real Home activations separate',{timeout:90000},async t=>{
 const {execFileSync}=await import('node:child_process'),{cpSync,mkdirSync,readFileSync}=await import('node:fs'),{pathToFileURL,fileURLToPath}=await import('node:url');
 const root=mkdtempSync(join(tmpdir(),'sync-public-distribution-')),activeHosts:MolisWorkLocalHost[]=[];t.after(async()=>{try{for(const host of activeHosts)await host.close();}finally{rmSync(root,{recursive:true,force:true});}});const source=fileURLToPath(new URL('../',import.meta.url)),project=join(root,'author');mkdirSync(project);
 for(const file of ['plugin.ts','build.mjs','package.json','README.md','locales'])cpSync(join(source,'examples/personal-sync-plugin',file),join(project,file),{recursive:true});
 for(const name of ['contracts','plugin-sdk'])execFileSync('pnpm',['--dir',join(source,'packages',name),'pack','--pack-destination',root,'--json'],{stdio:'pipe'});
 execFileSync('npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund','--cache',join(root,'cache'),join(root,'molis-ai-molis-work-contracts-0.0.0.tgz'),join(root,'molis-ai-molis-work-plugin-sdk-0.0.0.tgz')],{cwd:project,stdio:'pipe'});
 execFileSync(process.execPath,['build.mjs'],{cwd:project,stdio:'pipe'});const packed=JSON.parse(execFileSync('npm',['pack','--ignore-scripts','--json','--pack-destination',root],{cwd:project,encoding:'utf8'}));
 assert.deepEqual(packed[0].files.map((file:{path:string})=>file.path).sort(),['README.md','locales/en.json','locales/ja.json','locales/zh.json','manifest.json','package.json','plugin.js']);
 const module=await import(pathToFileURL(join(project,'plugin.js')).href),definition=module.default as PluginDefinition;
 assert.deepEqual(JSON.parse(readFileSync(join(project,'manifest.json'),'utf8')),definition.manifest);assert.doesNotMatch(readFileSync(join(project,'plugin.js'),'utf8'),/from ['"](?:@molis-ai\/molis-work-(?:storage|app|service|plugin-runtime)|@prologue)/);
 const space=personalStorageSpace('https://auth.example.test','work','distribution-user'),homes=['a','b'].map(name=>join(root,name));homes.forEach(home=>ensureStorageSpace(home,space));
 // Since batch 109-3 a plugin runs in partitions only: each Home activates the packed sample in its own personal space.
 const hosts=homes.map(home=>new MolisWorkLocalHost({homeDirectory:home,completeText:null,pluginFixtures:{project:[definition]}}));activeHosts.push(...hosts);
 const caller={actor_id:'web-user',project_id:PERSONAL_SPACE_PROJECT_ID,audience:'user' as const, principal: { kind: "human" as const, entry: "workbench" as const },permissions:['storage:private']},read=definition.manifest.actions!.find(action=>action.capability_id.endsWith('.read'))!,change=definition.manifest.actions!.find(action=>action.capability_id.endsWith('.change'))!;
 const catalogRuns=hosts.map((host,i)=>host.configurePersonalPlanning(homes[i]!,withMolisWorkProjectCatalog));
 const personal=await Promise.all(hosts.map(async(host,i)=>{const project=await catalogRuns[i]!({homeDirectory:homes[i]!},catalog=>catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
  const reference=molisWorkHostProjectReference({databasePath:project.database_path,projectId:project.project_id});await host.withProject(reference,()=>{},{activatePlugins:true});return{project_id:project.project_id,reference};}));
 for(const host of hosts)await discoverRuntimeSyncCollections(homes[hosts.indexOf(host)]!,space.spaceId,host,catalogRuns[hosts.indexOf(host)]!,()=>{});
 const first=hosts[0]!.actionClient(personal[0]!.reference),second=hosts[1]!.actionClient(personal[1]!.reference),value={text:'Only Home A',attachment:null},updated={text:'Updated Home A',attachment:null};
 assert.deepEqual(await first.invoke(caller,change,{id:'note',value}),{saved:true,previous:null});assert.deepEqual(await first.invoke(caller,read,{id:'note'}),{value});assert.deepEqual(await second.invoke(caller,read,{id:'note'}),{value:null},'one imported definition must not leak its last started document into another Home');
 assert.deepEqual(await first.invoke(caller,change,{id:'note',value:updated}),{saved:true,previous:value});assert.deepEqual(await first.invoke(caller,read,{id:'note'}),{value:updated});
 await assert.rejects(()=>first.invoke({...caller,actor_id:'foreign'},read,{id:'note'}),{code:'actions.owner_mismatch'});
 const binding=(await discoverRuntimeSyncCollections(homes[0]!,space.spaceId,hosts[0]!,catalogRuns[0]!,()=>{})).find(row=>row.selection.plugin_uuid===definition.manifest.plugin_uuid)!;
 const {platform,install:installed}=await partitionInstallation(hosts[0]!,personal[0]!,definition.manifest.plugin_uuid);await platform.runtime.stop(installed.install_id);
 assert.equal(binding.available!(),false);assert.throws(()=>binding.withReplica(replica=>replica.next()),{code:'actions.plugin_unavailable'});
});

test('S-136 A6 a newly installed declaration replicates between two databases and preserves an unsent edit against a remote delete', {timeout: 120_000}, async t => runWithLocale('ja', async () => {
  const timezone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  t.after(() => { if (timezone === undefined) delete process.env.TZ; else process.env.TZ = timezone; });
  const { source, target } = await syncOwnerPair(t, [], 2);
  const pluginId = 'c2d3e4f5-6789-4bcd-8ef0-223344556677';
  const selection = {plugin_uuid: pluginId, collection_id: 'notes'};
  const bundle = codeBundle(packageAuthor(), (files, manifest) => {
    const actions = manifest.actions!.map(action => action.capability_id !== PACKAGE_ACTIONS.add ? action : {
      ...action, action: { ...action.action, input_schema: { type: 'object', properties: {
        id: {type: 'string'}, text: {type: ['string', 'null']},
      }, required: ['id','text'] } },
    });
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start({ project_id, services: { database } }) {
      return { actions: [
        { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, handle: () => database.all('SELECT id,text FROM notes ORDER BY id') },
        { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)}, async handle(caller, {id, text}) {
          await database.transaction(tx => text === null
            ? tx.run('DELETE FROM notes WHERE id=?', [id])
            : tx.run('INSERT INTO notes(id,text,project_id) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text', [id,text,project_id]));
          return true;
        } }
      ] };
    } };`;
    return { ...manifest, actions, databases: {partition: {
      version: 1, schema: "CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, text TEXT NOT NULL, project_id TEXT NOT NULL, device_only TEXT DEFAULT 'local');"
        + "CREATE TABLE IF NOT EXISTS marks(id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id), project_id TEXT NOT NULL);",
      read_permission: 'storage:private', write_permission: 'storage:private',
    }}, sync: { protocol_version: 1, collections: [{ id: selection.collection_id, title: 'Notes', schema_version: 1, requires: [], cascade_children: true,
      adapter: { projection: 'declared', conflict: 'keep-both' },
      aggregates: [{ kind: 'note', table: 'notes', columns: ['id','text','project_id'], children: [
        {table:'marks', parent:'note_id', columns:['id','note_id','project_id'], orderBy:'id'},
      ] }],
    }] } };
  }, {pluginId});
  const install = async (side: typeof source) => {
    const caller = installPerson(side.project().project_id), client = side.actions();
    const preview = await client.invoke(caller, ref(pluginInstallActions.preview), {bundle}) as {preview_id: string};
    await client.invoke(caller, ref(pluginInstallActions.confirm), {preview_id: preview.preview_id, consent: true});
    const views = await operationsOf(client, caller, pluginId);
    return {
      write: (id: string, text: string | null) => operate(client, caller, views, 'notes.add', {id, text}),
      read: () => operate(client, caller, views, 'notes.list', {}),
    };
  };
  const left = await install(source), right = await install(target);
  await source.sync.refreshCatalog();
  assert.deepEqual(source.sync.status().collections.find(row => row.selection.plugin_uuid === pluginId)?.selection, selection,
    'an unrecognized cascade flag in a package grants no access to other collections');
  assert.ok(!source.sync.policy().selections.some(row => row.plugin_uuid === pluginId));
  // This transport returns two events per download page. The coordinator must reach the final record on its own.
  const pages = ['朝のメモ', '昼休み', '記録  そのまま', '次の日', '最後のページ'].map((text, i) => ({id: 'page-' + i, text}));
  for (const row of pages) await left.write(row.id, row.text);
  await source.sync.save({...source.sync.policy(), selections: [selection]});
  await source.sync.run();
  await target.sync.run();
  assert.equal(source.sync.status().error, null);
  assert.equal(target.sync.status().error, null);
  assert.deepEqual(await right.read(), pages);
  const a = await source.bind(pluginId), b = await target.bind(pluginId);
  const revision = b.withReplica(r => r.cursor()) + 1;
  await left.write('draft', 'from the other device');
  const first = a.withReplica(r => r.next())!;
  const wire = first.value as {value: {record: unknown}};
  assert.deepEqual(wire.value.record, {id:'draft', text:'from the other device', project_id:source.project().project_id});
  const codec = a.content!.encode(first.key, first.value);
  const value = await b.content!.decode(first.key, codec.value, async ref => codec.blobs.find(blob => blob.digest === ref.digest)!.bytes);
  b.withReplica(r => r.receive({...first, value, revision}));
  a.withReplica(r => r.acknowledge(first.key, first.operationId, revision));
  assert.deepEqual(await right.read(), [{id:'draft', text:'from the other device'}, ...pages]);
  assert.equal(b.withReplica(r => r.next()), null);
  const local = '編集した原文  \n\n  still local';
  await right.write('draft', local);
  await left.write('draft', null);
  const tombstone = a.withReplica(r => r.next())!;
  assert.equal(tombstone.value, null);
  const project = target.project();
  await target.host.closeProject(molisWorkHostProjectReference({projectId: project.project_id, databasePath: project.database_path}));
  const sleeping = await target.bind(pluginId);
  const other = target.project(1).project_id;
  const foreignKey = JSON.stringify([other, JSON.stringify([other,'note','draft'])]);
  assert.throws(() => sleeping.withReplica(r => r.receive({...tombstone, key: foreignKey, revision: revision + 1})), {code:'actions.plugin_unavailable'});
  // Even an admitted outer partition cannot submit another project's inner aggregate identity.
  const nested = JSON.stringify([project.project_id, JSON.stringify([other,'note','draft'])]);
  assert.throws(() => sleeping.withReplica(r => r.receive({...tombstone, key: nested, revision: revision + 1})), {code:'actions.forbidden'});
  sleeping.withReplica(r => r.receive({...tombstone, revision: revision + 1}));
  const conflict = sleeping.withReplica(r => r.inspectConflict!(tombstone.key));
  assert.ok(conflict);
  assert.deepEqual((conflict.local as {value:{record:unknown}}).value.record, {id:'draft', text:local, project_id:project.project_id});
  assert.equal(conflict.remote, null);
  assert.deepEqual(await right.read(), [{id:'draft', text:local}, ...pages]);
  sleeping.withReplica(r => r.resolve(tombstone.key, 'remote', conflict.revision, conflict.state));
  assert.deepEqual(await right.read(), pages);
  const forged = {...wire.value, children: {marks: [{id:'foreign', note_id:'draft', project_id:other}]}};
  sleeping.withReplica(r => r.receive({...first, operationId: 'foreign-child', value: {...wire, value: forged}, base: revision + 1, revision: revision + 2}));
  assert.deepEqual(await right.read(), pages, 'a child in another partition cannot recreate the deleted business row');
  assert.ok(sleeping.withReplica(r => r.inspectConflict!(first.key)), 'a refused remote input is retained for inspection');
  const switchStorage = (enabled: boolean) => target.host.permissions!.service.patchToggle(
    {principal: {kind: 'human', entry: 'workbench'}, project_id: project.project_id},
    {scope: {kind:'partition', partitionId:project.project_id}, subjectKey: 'plugin:' + pluginId, capability: capability.service('storage:private'), enabled});
  await switchStorage(false);
  assert.equal(sleeping.available!(), false);
  assert.throws(() => sleeping.withReplica(r => r.conflicts()), {code:'actions.forbidden'});
  await switchStorage(true);
  await target.withCatalog({homeDirectory:target.home}, catalog => {
    catalog.setPartitionPluginDisabled(project.project_id, pluginId, LOCAL_PERSON_ACTOR_ID, true);
  });
  assert.equal(sleeping.available!(), false);
  assert.throws(() => sleeping.withReplica(r => r.receive({...first, revision: revision + 2})), {code:'actions.forbidden'});
}));

test('S-136 A6 declared sections cannot move a child to another member through an existing parent', t => {
  const projectId = 'member-a', other = 'member-b';
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  const definition: PluginDefinition = {
    manifest: { ...packageManifest('notes'), databases: { partition: { version: 1,
      schema: 'CREATE TABLE note_groups(id TEXT PRIMARY KEY, project_id TEXT NOT NULL);'
        + 'CREATE TABLE lines(id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES note_groups(id), project_id TEXT NOT NULL, detail TEXT NOT NULL);',
      read_permission: 'storage:private', write_permission: 'storage:private',
    } }, sync: { protocol_version: 1, collections: [{ id: 'lines', title: 'Lines', schema_version: 1, requires: [],
      adapter: {projection:'declared', conflict:'keep-both'},
      sections: {kind:'notes', journal:false, platform:[], business:[{id:'text', journalTypes:[], receiptOperations:[], sequenceFields:[],
        tables:[{name:'lines', columns:['id','group_id','project_id','detail'], keys:['id'], parent:{table:'note_groups', key:'id', column:'group_id'}}]}]},
    }] } }, async start() { return {}; },
  };
  const open = () => {
    const side = partitionPluginSyncFixture({space, projectId, definition, collectionId:'lines'});
    t.after(() => side.close());
    const group = side.db.prepare('INSERT INTO note_groups VALUES (?,?)');
    group.run('here', projectId);
    group.run('elsewhere', other);
    return side;
  };
  const source = open(), target = open();
  const insert = source.db.prepare('INSERT INTO lines VALUES (?,?,?,?)');
  insert.run('entry', 'here', projectId, '原文');
  insert.run('other-member', 'here', other, 'separate');
  const sent = source.replica.next()!;
  const wire = sent.value as {facts:{text:{lines: {id:string; group_id:string; detail:string}[]}}};
  assert.deepEqual(wire.facts.text.lines.map(row => row.id), ['entry']);
  target.replica.receive({...sent, revision:1});
  const read = () => target.db.prepare('SELECT group_id,detail FROM lines WHERE id=?').get('entry');
  assert.equal(read()?.detail, '原文');
  const changed = structuredClone(wire);
  changed.facts.text.lines[0]!.group_id = 'elsewhere';
  target.replica.receive({...sent, value:changed, base:1, revision:2, operationId:'move-to-other-member'});
  assert.equal(read()?.group_id, 'here');
  assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM lines WHERE group_id=?').get('elsewhere')!.n, 0);
  assert.ok(target.replica.inspectConflict!(sent.key));
});

test('S-136 A6 a declaration cannot claim the platform journal as a business collection', () => {
  const partition = {version:1, schema:'CREATE TABLE events(id TEXT PRIMARY KEY, payload TEXT);',
    read_permission:'storage:private', write_permission:'storage:private'};
  const manifest = {...packageManifest('notes'), databases: {partition}, sync: {protocol_version:1 as const, collections: [{
    id:'entries', title:'Entries', schema_version:1, requires:[], adapter:{projection:'declared', conflict:'keep-both'} as const,
    aggregates:[{kind:'entry', table:'events', columns:['id','payload'], children:[]}],
  }]}};
  assert.throws(() => pluginSyncDatabaseDeclaration(manifest, partition), {code:'actions.forbidden'});
});

test('PR-42 / P0-32: bindRuntimeSyncCollection forwards binding.locate and scopeRuntimeReplica prefixes project links', async t => {
  const { bindRuntimeSyncCollection } = await import('@molis-ai/molis-work-module-sync-replication');
  const { runtimeSyncRegistration } = await import('@molis-ai/molis-work-app-local-host/testing');
  const { pluginManifestDigest } = await import('@molis-ai/molis-work-plugin-runtime');
  const root = mkdtempSync(join(tmpdir(), 'sync-locate-pr42-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(root, space);

  const pluginId = '00000000-0000-4000-8000-000000000042';
  const manifest = {
    plugin_uuid: pluginId, name: 'Locate Probe',
    publisher: { publisher_id: 'molis' }, entrypoints: [{ deployment: 'local' as const, entrypoint: './index.js' }],
    permissions: [{ permission: 'storage:private', reason: 'sync' }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    sync: { protocol_version: 1 as const, collections: [{ id: 'notes', title: 'Notes', schema_version: 1, requires: [] }] },
  };
  const digest = pluginManifestDigest(manifest);
  const installRecord = {
    install_id: 'inst-42', plugin_id: pluginId, deployment: 'local' as const, state: 'running' as const,
    installation_generation: 1, package_digest: digest, grants: ['storage:private'],
    installed_at: '2026-12-19T00:00:00.000Z', updated_at: '2026-12-19T00:00:00.000Z',
    recovery_count: 0, last_error_code: null, execution: 'sandbox' as const,
  };
  const makeReplica = (locateFn?: (key: string) => string | null) => ({
    authorizeKey() {}, next: () => null, acknowledge() {}, receive() {}, cursor: () => 0,
    counts: () => ({ pending: 0, conflicts: 0, waiting: 0 }), conflicts: () => [], resolve() {},
    ...(locateFn ? { locate: locateFn } : {}),
  });
  const bindingLocate = (key: string) => key === 'abs' ? '/projects/already/?openPlugin=other' : `/?openPlugin=${pluginId}&openRecord=${encodeURIComponent(key)}`;
  const instance = {
    install_id: 'inst-42', active: () => true,
    contribution: { sync: [{ collection_id: 'notes', replica: makeReplica(), locate: bindingLocate }] },
  };
  const bound = await bindRuntimeSyncCollection(
    {
      manifest: (id: string) => id === pluginId ? manifest : undefined,
      enabledPluginIds: () => [pluginId],
      ensureStarted: async () => instance as never,
    } as never,
    pluginId,
    'notes',
    { authorize() {}, record: () => installRecord as never },
  );
  assert.ok(bound);
  assert.equal(bound.replica.locate?.('n1'), `/?openPlugin=${pluginId}&openRecord=n1`);

  // Non-null projectId prefixes /?... links with /projects/<encoded>; leaves /projects/... untouched.
  const projectReg = runtimeSyncRegistration(root, space.spaceId, [{ projectId: 'proj/1', binding: bound }], () => {});
  projectReg.withReplica(replica => {
    assert.equal(replica.locate?.(JSON.stringify(['proj/1', 'n1'])), `/projects/proj%2F1/?openPlugin=${pluginId}&openRecord=n1`);
    assert.equal(replica.locate?.(JSON.stringify(['proj/1', 'abs'])), '/projects/already/?openPlugin=other');
  });

  // Null projectId leaves /?... links untouched.
  const homeReg = runtimeSyncRegistration(root, space.spaceId, [{ projectId: null, binding: bound }], () => {});
  homeReg.withReplica(replica => {
    assert.equal(replica.locate?.(JSON.stringify([null, 'n1'])), `/?openPlugin=${pluginId}&openRecord=n1`);
  });
});
