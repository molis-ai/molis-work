import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePluginManifest } from '@molis-ai/molis-work-plugin-sdk';
import { ATTENTION_ENTRY_COLUMNS, ATTENTION_TABLE_SQL, type PartitionSyncContext, type PluginSyncCollectionDefinition, type PluginSyncCollectionOwner } from '@molis-ai/molis-work-contracts/platform/plugin';
import { attentionOwnerPlugin } from './fixtures/attention-owner-plugin.js';
import { LocalProjectDatabase, PLATFORM_PLUGIN_REGISTRATIONS, attentionSyncBindings } from '@molis-ai/molis-work-app-local-host';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import { FEED_PLUGIN_ID } from '@molis-ai/molis-work-plugin-feed';
import { GOALS_PLUGIN_ID } from '@molis-ai/molis-work-plugin-goals';
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import {ATTENTION_SCHEMA_SQL,AttentionModule,attentionContentReplicationDefinition} from '@molis-ai/molis-work-module-attention-resumption';
import {bindDatabaseSpace,personalStorageSpace,createProjectContentReplicaFactory,installProjectReplicaJournal,replicaSchemaSql,type ReplicaDatabase,type ReplicaInputValue,type ReplicaOutputValue} from '@molis-ai/molis-work-storage';

function fixture(){
 const db=openTestSqlite(':memory:');db.pragma('foreign_keys=ON');db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY);INSERT INTO project_root VALUES('project');CREATE TABLE boards(project_id TEXT PRIMARY KEY);INSERT INTO boards VALUES('project')");let effects=0;
 db.exec(ATTENTION_SCHEMA_SQL);
 const owner=new AttentionModule(db,{exists:()=>true},{eventSink(){effects++;}});
 const port:ReplicaDatabase={exec:sql=>db.exec(sql),prepare:sql=>db.prepare<ReplicaInputValue[],Record<string,ReplicaOutputValue>>(sql)};
 const space=personalStorageSpace('https://auth.example','work','user');bindDatabaseSpace(port,space);
 db.exec(replicaSchemaSql('attention'));
 const definition=attentionContentReplicationDefinition();installProjectReplicaJournal(port,'attention',[definition],['project']);
 const replica=createProjectContentReplicaFactory([definition],'attention','project_attention')(port,{spaceId:space.spaceId,projectId:'project',title:'Test',authorize(){}});
 return {db,owner,replica,effects:()=>effects};
}
const create=(f:ReturnType<typeof fixture>)=>f.owner.commands.create({project_id:'project',entry_id:'entry',owner_plugin_uuid:FEED_PLUGIN_ID,subject_type:'feed_item',subject_id:'missing-on-new-device',reason:'manual',detail:{source_id:'saved-source'}}).entry;

test('S-132 PCSYNC-14/22 Inbox restores references and fixed history without invoking subject or judgment effects',t=>{
 const a=fixture(),b=fixture();t.after(()=>[a,b].forEach(f=>f.db.close()));const first=create(a);a.owner.commands.setStatus('project',first.entry_id,'done',first.revision);
 const mutation=a.replica.next()!;assert.ok(mutation);b.replica.receive({...mutation,revision:1});
 const value=b.owner.query.get('project','entry');assert.equal(value.status,'done');assert.equal(value.subject_id,'missing-on-new-device');assert.deepEqual(value.detail,{source_id:'saved-source'});assert.equal(b.owner.events.list('project').length,2);assert.equal(b.effects(),0);assert.equal(b.replica.next(),null,'remote restore is not a local modification');
 const before=b.owner.query.list('project'),events=b.owner.events.list('project');
 let revision=1;for(const change of [(r:Record<string,unknown>)=>{r.project_id='other';},(r:Record<string,unknown>)=>{r.status='running';},(r:Record<string,unknown>)=>{r.reason='bad reason!';},(r:Record<string,unknown>)=>{r.completed_at=null;}]){
  const wire=structuredClone(mutation.value) as {facts:{attention_content:{attention_entries:Record<string,unknown>[]}}};change(wire.facts.attention_content.attention_entries[0]!);
  b.replica.receive({key:mutation.key,operationId:crypto.randomUUID(),base:1,value:wire,revision:++revision});assert.equal(b.replica.counts().conflicts,1,'invalid content is isolated, not adopted');assert.throws(()=>b.replica.resolve(mutation.key,'remote',revision));assert.deepEqual(b.owner.query.list('project'),before);assert.deepEqual(b.owner.events.list('project'),events);assert.equal(b.effects(),0);
 }
 // User 12-05 (「同意拆掉（推荐）」): a body copied into the entry's detail is the person's own content and syncs like the rest.
 const c=fixture();t.after(()=>c.db.close());
 const copied=structuredClone(mutation.value) as {facts:{attention_content:{attention_entries:Record<string,unknown>[]}}};copied.facts.attention_content.attention_entries[0]!.detail_json='{"body":"copied content"}';
 c.replica.receive({...mutation,value:copied,revision:1});
 assert.equal(c.replica.counts().conflicts,0,'copied content is adopted, not isolated');assert.deepEqual(c.owner.query.get('project','entry').detail,{body:'copied content'},'and reads back as it was sent');assert.equal(c.effects(),0);assert.equal(c.replica.next(),null);
});
test('S-132 PCSYNC-15/17 equal numeric revisions cannot let a stale editor overwrite an adopted Inbox branch',t=>{
 const a=fixture(),b=fixture();t.after(()=>[a,b].forEach(f=>f.db.close()));create(a);create(b);a.owner.commands.setStatus('project','entry','done',1);b.owner.commands.setStatus('project','entry','dismissed',1);
 const shown=b.owner.query.get('project','entry');assert.equal(shown.revision,2);const mutation=a.replica.next()!;b.replica.receive({...mutation,revision:1});assert.equal(b.replica.counts().conflicts,1);
 b.replica.resolve(mutation.key,'remote',1);const adopted=b.owner.query.get('project','entry');assert.equal(adopted.status,'done');assert.ok(adopted.revision>shown.revision);
 const before=b.owner.events.list('project');assert.throws(()=>b.owner.commands.setStatus('project','entry','open',shown.revision),{code:'attention.revision_conflict'});assert.deepEqual(b.owner.query.get('project','entry'),adopted);assert.deepEqual(b.owner.events.list('project'),before);
});

test('PSD-01 S-132 two retired plugin declarations are rejected and the platform still transfers an Attention item', async t => {
  const declarers = PLATFORM_PLUGIN_REGISTRATIONS.filter(row => row.manifest.sync?.collections.some(c => c.sections)).slice(0, 2);
  assert.equal(new Set(declarers.map(row => row.manifest.plugin_uuid)).size, 2);
  for (const { manifest } of declarers) {
    assert.doesNotThrow(() => parsePluginManifest(manifest));
    const retired = structuredClone(manifest);
    const collection = retired.sync!.collections.find(row => row.sections)!;
    Object.assign(collection, { sections: { ...collection.sections, platform: ['attention'] } });
    assert.throws(() => parsePluginManifest(retired), /同步分区声明不合法/);
  }
  const { source, target } = await syncOwnerPair(t, []);
  await source.sync.run(); await target.sync.run();
  const selection = source.sync.status().collections.find(row => row.group === 'platform' && row.selection.collection_id === 'attention')?.selection;
  assert.ok(selection);
  assert.equal(selection.plugin_uuid, 'system.attention');
  await source.sync.save({ ...source.sync.policy(), selections: [selection] });
  const entryId = '44c-current-attention';
  function withAttention<T>(side: typeof source, use: (owner: AttentionModule, projectId: string) => T): T {
    const project = side.project(), db = new LocalProjectDatabase(project.database_path);
    try { return use(new AttentionModule(db.db, { exists: () => true }), project.project_id); }
    finally { db.close(); }
  }
  const original = withAttention(source, (owner, project_id) => owner.commands.create({ project_id, entry_id: entryId, owner_plugin_uuid: GOALS_PLUGIN_ID, reason: 'manual', subject_type: 'goal', subject_id: '44c-review' }).entry);
  await source.sync.run(); await target.sync.run();
  assert.equal(source.sync.status().error, null); assert.equal(target.sync.status().error, null);
  const copy = withAttention(target, (owner, projectId) => owner.query.get(projectId, entryId));
  assert.equal(copy?.subject_id, original.subject_id);
  assert.equal(copy?.revision, original.revision);
});

/** One device's copy of an owner's own library, behind the collection the platform adds to the owner's sync (batch 113 item 20). */
function ownerLibraryDevice(spaceId = 'space', projectId = 'project') {
  const { definition: plugin } = attentionOwnerPlugin();
  const db = openTestSqlite(':memory:');
  db.exec(ATTENTION_TABLE_SQL);
  let definition: PluginSyncCollectionDefinition | undefined;
  const context = { project_id: projectId, sync: { spaceId, assertActive() {} },
    services: { sync: { collection: (_id: string, owned: PluginSyncCollectionDefinition) => (definition = owned, {}) } } } as PartitionSyncContext;
  assert.equal(attentionSyncBindings(plugin.manifest, context).length, 1);
  const owner: PluginSyncCollectionOwner = definition!.create(db as never, { spaceId, authorize() {}, project() {}, canUploadProject: () => true } as never);
  const write = (entry: Record<string, unknown>) => db.prepare(`INSERT OR REPLACE INTO molis_attention_entries (${ATTENTION_ENTRY_COLUMNS.join(', ')})
    VALUES (${ATTENTION_ENTRY_COLUMNS.map(() => '?').join(', ')})`).run(...ATTENTION_ENTRY_COLUMNS.map(column => entry[column] as string | number | null));
  const row = (entryId: string) => db.prepare('SELECT status, revision FROM molis_attention_entries WHERE entry_id = ?').get(entryId) as { status: string; revision: number } | undefined;
  return { owner, write, row };
}

test('S-132 an owner\'s own library syncs its entries as written; a received revision never goes back and the same content keeps the local one', () => {
  const at = '2026-12-04T00:00:00.000Z', key = JSON.stringify(['project', 'attention', 'entry-1']);
  const entry = { entry_id: 'entry-1', subject_type: 'review', subject_id: 'review-1', reason: 'needs_decision', status: 'open', detail_json: '{}', revision: 1, incarnation: 'incarnation-1', created_at: at, updated_at: at, completed_at: null };
  const source = ownerLibraryDevice(), target = ownerLibraryDevice();
  source.write(entry);
  target.owner.apply(key, source.owner.read(key));
  assert.deepEqual(target.row('entry-1'), { status: 'open', revision: 1 });
  // The same content again keeps the revision the person's handling was recorded against.
  target.owner.apply(key, source.owner.read(key));
  assert.equal(target.row('entry-1')?.revision, 1);
  // The target's owner moved on (revision 3); the source's revision 2 with other content lands past it, never under it.
  target.write({ ...entry, status: 'in_progress', revision: 3 });
  source.write({ ...entry, status: 'done', revision: 2, completed_at: at });
  target.owner.apply(key, source.owner.read(key));
  assert.deepEqual(target.row('entry-1'), { status: 'done', revision: 4 });
  // An older revision with the content already there moves nothing back.
  target.owner.apply(key, source.owner.read(key));
  assert.equal(target.row('entry-1')?.revision, 4);

  // What a device receives is checked as a written entry: a kind the owner never declared, another space or another partition is refused.
  const value = source.owner.read(key) as { format: number; spaceId: string; entry: Record<string, unknown> };
  assert.throws(() => target.owner.apply(key, { ...value, entry: { ...value.entry, subject_type: 'undeclared' } }));
  assert.throws(() => target.owner.apply(key, { ...value, spaceId: 'another-space' }));
  assert.throws(() => target.owner.apply(JSON.stringify(['another-project', 'attention', 'entry-1']), value));
  assert.throws(() => target.owner.apply(key, { ...value, entry: { ...value.entry, revision: 0 } }));
  assert.deepEqual(target.row('entry-1'), { status: 'done', revision: 4 }, 'a refused value changes nothing');
  // A newer device's value may carry fields this version does not know, on the value or the entry: they are let be (decision 105).
  target.owner.apply(key, { ...value, format: 2, added: true, entry: { ...value.entry, added_column: 'newer' } });
  assert.deepEqual(target.row('entry-1'), { status: 'done', revision: 4 }, 'the same content with fields this version does not know keeps its revision');
  target.owner.apply(key, null);
  assert.equal(target.row('entry-1'), undefined, 'a removal removes it');
});
