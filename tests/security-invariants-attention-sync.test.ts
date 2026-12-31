import { ATTENTION_SYNC_COLLECTION_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { syncRefusal } from './fixtures/sync-refusal.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePluginManifest } from '@molis-ai/molis-work-plugin-sdk';
import { ATTENTION_ENTRY_COLUMNS, ATTENTION_TABLE_SQL, type PluginSyncCollectionDefinition, type PluginSyncCollectionOwner } from '@molis-ai/molis-work-contracts/platform/plugin';
import { attentionOwnerPlugin } from './fixtures/attention-owner-plugin.js';
import { LocalProjectDatabase, PREINSTALLED_LIST, declaredSyncBinding } from '@molis-ai/molis-work-app-local-host/testing';
import { ATTENTION_SCHEMA_SQL, AttentionDispositions, attentionContentDigest, attentionContentReplicationDefinition } from '@molis-ai/molis-work-service-attention';
import { syncOwnerPair } from './fixtures/runtime-personal-sync.js';
import { FEED_PLUGIN_ID } from '@molis-ai/molis-work-plugin-feed';
import { GOALS_PLUGIN_ID } from '@molis-ai/molis-work-plugin-goals';
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { bindDatabaseSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { initializeReplica, namespacedReplicaDatabase, replicaMarkSql, replicaSchemaSql, type ReplicaDatabase, type ReplicaInputValue, type ReplicaOutputValue } from '@molis-ai/molis-work-sync-journal';
import { createProjectContentReplicaFactory, createProjectReplicaJournal, createProjectReplicaSection } from '@molis-ai/molis-work-module-sync-replication';

const DIGEST = attentionContentDigest({ subject_type: 'feed_item', subject_id: 'missing-on-new-device', reason: 'manual', detail: { source_id: 'saved-source' }, status: 'open' });
const AT = '2026-11-08T00:00:00.000Z';

function fixture(){
 const db=openTestSqlite(':memory:');db.pragma('foreign_keys=ON');db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY);INSERT INTO project_root VALUES('project');CREATE TABLE boards(project_id TEXT PRIMARY KEY);INSERT INTO boards VALUES('project')");
 db.exec(ATTENTION_SCHEMA_SQL);
 const owner=new AttentionDispositions(db);
 const port:ReplicaDatabase={exec:sql=>db.exec(sql),prepare:sql=>db.prepare<ReplicaInputValue[],Record<string,ReplicaOutputValue>>(sql)};
 const space=personalStorageSpace('https://auth.example','work','user');bindDatabaseSpace(port,space);
 db.exec(replicaSchemaSql('attention'));
 const definition=attentionContentReplicationDefinition();
 initializeReplica(namespacedReplicaDatabase(port, 'attention'));
 const mark=(key:string)=>replicaMarkSql(key).replace(/\breplica_/g,'attention_replica_');
 createProjectReplicaSection(port,definition,'').installJournal(mark);
 createProjectReplicaJournal(port,'',[definition]).installJournal(mark);
 const replica=createProjectContentReplicaFactory([definition],'attention','project_attention')(port,{spaceId:space.spaceId,projectId:'project',title:'Test',authorize(){}});
 return {db,owner,replica};
}
const record=(f:ReturnType<typeof fixture>, status: 'open' | 'done' | 'dismissed' = 'done', seenRevision = 1, at = AT)=>
  f.owner.record('project', FEED_PLUGIN_ID, 'entry', { status, seen_revision: seenRevision, seen_incarnation: 'inc-1', content_digest: DIGEST, by: 'user', at });

test('S-132 PCSYNC-14/22 Inbox dispositions restore handling without invoking subject or judgment effects, and isolate invalid rows',t=>{
 const a=fixture(),b=fixture();t.after(()=>[a,b].forEach(f=>f.db.close()));record(a, 'done');
 const mutation=a.replica.next()!;assert.ok(mutation);b.replica.receive({...mutation,revision:1});
 const value=b.owner.get('project', FEED_PLUGIN_ID, 'entry');assert.equal(value?.status,'done');assert.equal(value?.seen_incarnation,'inc-1');assert.equal(value?.content_digest,DIGEST);assert.equal(b.replica.next(),null,'remote restore is not a local modification');
 const before=b.owner.list('project');
 assert.throws(() => record(b, 'dismissed', 0), { code: "attention.revision_conflict", kind: "conflict", text_key: "common.error.conflict" });
 assert.deepEqual(b.owner.list('project'), before);
 let revision=1;for(const [change,code] of [[(r:Record<string,unknown>)=>{r.project_id='other';},'storage.replica_scope_mismatch'],[(r:Record<string,unknown>)=>{r.status='running';},'attention.invalid_reference'],[(r:Record<string,unknown>)=>{r.seen_revision=0;},'attention.invalid_reference'],[(r:Record<string,unknown>)=>{r.content_digest='not-hex';},'attention.invalid_reference']] as const){
  const wire=structuredClone(mutation.value) as {facts:{attention_content:{attention_dispositions:Record<string,unknown>[]}}};change(wire.facts.attention_content.attention_dispositions[0]!);
  b.replica.receive({key:mutation.key,operationId:crypto.randomUUID(),base:1,value:wire,revision:++revision});assert.equal(b.replica.counts().conflicts,1,'invalid content is isolated, not adopted');assert.throws(()=>b.replica.resolve(mutation.key,'remote',revision),{code});assert.deepEqual(b.owner.list('project'),before);
 }
});
test('S-132 PCSYNC-15/17 conflicting disposition branches require explicit resolution instead of silent overwrite',t=>{
 const a=fixture(),b=fixture();t.after(()=>[a,b].forEach(f=>f.db.close()));record(a, 'done', 1, '2026-11-08T00:01:00.000Z');record(b, 'dismissed', 1, '2026-11-08T00:02:00.000Z');
 const mutation=a.replica.next()!;b.replica.receive({...mutation,revision:1});assert.equal(b.replica.counts().conflicts,1);
 b.replica.resolve(mutation.key,'remote',1);const adopted=b.owner.get('project', FEED_PLUGIN_ID, 'entry');assert.equal(adopted?.status,'done');assert.equal(b.replica.next(),null,'adopting remote produces no echo');
});

test('PSD-01 S-132 two retired plugin declarations are rejected and the platform still transfers Attention dispositions', async t => {
  const declarers = PREINSTALLED_LIST.filter(row => row.manifest.sync?.collections.some(c => c.sections)).slice(0, 2);
  assert.equal(new Set(declarers.map(row => row.manifest.plugin_uuid)).size, 2);
  for (const { manifest } of declarers) {
    assert.doesNotThrow(() => parsePluginManifest(manifest));
    const retired = structuredClone(manifest);
    const collection = retired.sync!.collections.find(row => row.sections)!;
    Object.assign(collection, { sections: { ...collection.sections, platform: ['attention'] } });
    assert.throws(() => parsePluginManifest(retired), syncRefusal('sync.section_declaration_invalid'));
  }
  const { source, target } = await syncOwnerPair(t, []);
  await source.sync.run(); await target.sync.run();
  const selection = source.sync.status().collections.find(row => row.group === 'platform' && row.selection.collection_id === 'attention')?.selection;
  assert.ok(selection);
  assert.equal(selection.plugin_uuid, 'system.attention');
  await source.sync.save({ ...source.sync.policy(), selections: [selection] });
  const entryId = '44c-current-attention';
  function withAttention<T>(side: typeof source, use: (owner: AttentionDispositions, projectId: string) => T): T {
    const project = side.project(), db = new LocalProjectDatabase(project.database_path);
    try { return use(new AttentionDispositions(db.db), project.project_id); }
    finally { db.close(); }
  }
  withAttention(source, (owner, project_id) => owner.record(project_id, GOALS_PLUGIN_ID, entryId, { status: 'done', seen_revision: 2, seen_incarnation: 'inc-44c', content_digest: DIGEST, by: 'alice', at: AT }));
  await source.sync.run(); await target.sync.run();
  assert.equal(source.sync.status().error, null); assert.equal(target.sync.status().error, null);
  const copy = withAttention(target, (owner, projectId) => owner.get(projectId, GOALS_PLUGIN_ID, entryId));
  assert.equal(copy?.status, 'done');
  assert.equal(copy?.seen_revision, 2);
});

/** One device's copy of an owner's own library, behind the collection the platform adds to the owner's sync (batch 113 item 20). */
function ownerLibraryDevice(spaceId = 'space', projectId = 'project') {
  const { definition: plugin } = attentionOwnerPlugin();
  const db = openTestSqlite(':memory:');
  db.exec(ATTENTION_TABLE_SQL);
  let definition: PluginSyncCollectionDefinition | undefined;
  const collection = plugin.manifest.sync!.collections.find(row => row.id === ATTENTION_SYNC_COLLECTION_ID)!;
  const context = { project_id: projectId, sync: { spaceId, assertActive() {} } };
  const library = { collection: (_id: string, owned: PluginSyncCollectionDefinition) => (definition = owned, {}) };
  assert.ok(declaredSyncBinding(plugin.manifest, collection, context, library as never, "passive"));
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
  assert.throws(() => target.owner.apply(key, { ...value, entry: { ...value.entry, subject_type: 'undeclared' } }), { code: "host.attention_sync_invalid" });
  assert.throws(() => target.owner.apply(key, { ...value, spaceId: 'another-space' }), { code: "host.attention_sync_scope" });
  assert.throws(() => target.owner.apply(JSON.stringify(['another-project', 'attention', 'entry-1']), value), { code: "host.attention_sync_scope" });
  assert.throws(() => target.owner.apply(key, { ...value, entry: { ...value.entry, revision: 0 } }), { code: "host.attention_sync_invalid" });
  assert.deepEqual(target.row('entry-1'), { status: 'done', revision: 4 }, 'a refused value changes nothing');
  // A newer device's value may carry fields this version does not know, on the value or the entry: they are let be (decision 105).
  target.owner.apply(key, { ...value, format: 2, added: true, entry: { ...value.entry, added_column: 'newer' } });
  assert.deepEqual(target.row('entry-1'), { status: 'done', revision: 4 }, 'the same content with fields this version does not know keeps its revision');
  target.owner.apply(key, null);
  assert.equal(target.row('entry-1'), undefined, 'a removal removes it');
});
