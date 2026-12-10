import type {PluginDefinition} from '@molis-ai/molis-work-contracts/platform/plugin';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { MolisWorkLocalHost, discoverRuntimeSyncCollections, molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { PERSONAL_SPACE_PROJECT_ID } from '@molis-ai/molis-work-contracts/platform/actions';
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
 const {execFileSync}=await import('node:child_process'),{copyFileSync,mkdirSync,readFileSync}=await import('node:fs'),{pathToFileURL,fileURLToPath}=await import('node:url');
 const root=mkdtempSync(join(tmpdir(),'sync-public-distribution-')),activeHosts:MolisWorkLocalHost[]=[];t.after(async()=>{try{for(const host of activeHosts)await host.close();}finally{rmSync(root,{recursive:true,force:true});}});const source=fileURLToPath(new URL('../',import.meta.url)),project=join(root,'author');mkdirSync(project);
 for(const file of ['plugin.ts','build.mjs','package.json','README.md'])copyFileSync(join(source,'examples/personal-sync-plugin',file),join(project,file));
 for(const name of ['contracts','plugin-sdk'])execFileSync('pnpm',['--dir',join(source,'packages',name),'pack','--pack-destination',root,'--json'],{stdio:'pipe'});
 execFileSync('npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund','--cache',join(root,'cache'),join(root,'molis-ai-molis-work-contracts-0.0.0.tgz'),join(root,'molis-ai-molis-work-plugin-sdk-0.0.0.tgz')],{cwd:project,stdio:'pipe'});
 execFileSync(process.execPath,['build.mjs'],{cwd:project,stdio:'pipe'});const packed=JSON.parse(execFileSync('npm',['pack','--ignore-scripts','--json','--pack-destination',root],{cwd:project,encoding:'utf8'}));
 assert.deepEqual(packed[0].files.map((file:{path:string})=>file.path).sort(),['README.md','manifest.json','package.json','plugin.js']);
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
