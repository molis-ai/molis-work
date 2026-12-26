import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalProjectDatabase } from '@molis-ai/molis-work-app-local-host/testing';
import { GoalProjectApplication } from './fixtures/goal-application.js';
import { runtimeGoalSync, goalWire } from './fixtures/runtime-goal-sync.js';
import { createProjectChunkedContent } from '@molis-ai/molis-work-app-local-host/testing';
import { withMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { DatabaseSync } from 'node:sqlite';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { createProjectReplicaSection, emptyProjectReplicaRows, receiveProjectReplicaRows, receiveProjectSections, validateProjectReplicaRows, withProjectReplicaExtras, withProjectSectionsExtras } from '@molis-ai/molis-work-module-sync-replication';
import type { SyncBlobReference, ProjectReplicaDefinition, ProjectReplicaRows, ProjectReplicaRow } from '@molis-ai/molis-work-contracts/platform/sync-transport';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'molis-goal-content-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space); let active = true;
  const codec = createProjectChunkedContent(space.spaceId, key => { const value=JSON.parse(key);if(!Array.isArray(value)||value.length!==3||value[1]!=='project_goals'||value[0]!==value[2])throw new Error('INVALID_KEY');return value[0]; }, () => { if (!active) throw new Error('REVOKED'); });
  const key = JSON.stringify(['project', 'project_goals', 'project']);
  const value = { format: 1, spaceId: space.spaceId, project: { id: 'project', title: '目标' }, facts: { goals: { text: '中文🙂'.repeat(300000) } }, journal: { events: [] } };
  const encoded = codec.encode(key, value);
  const read = async (ref: SyncBlobReference) => { const blob = encoded.blobs.find(b => b.digest === ref.digest && b.size === ref.size); assert.ok(blob); return blob.bytes; };
  return { codec, key, value, encoded, read, revoke: () => { active = false; } };
}

test('S-126 PCSYNC-11 large Goal content preserves Unicode and exact bytes with small D1 metadata', async t => {
  const f = fixture(t);
  assert.ok(f.encoded.blobs.length > 1); assert.ok(Buffer.byteLength(JSON.stringify(f.encoded.value)) < 4096);
  assert.ok(JSON.stringify(f.encoded.value).startsWith('{"format":2,"spaceId":'), 'the chunked encoding says 2, first on the wire');
  assert.deepEqual(await f.codec.decode(f.key, f.encoded.value, f.read), f.value);
  assert.deepEqual(f.codec.encode(f.key, f.value), f.encoded, 'retry uses stable parts');
  const small = { ...f.value, facts: {} }, inline = f.codec.encode(f.key, small);
  assert.equal(inline.value, small); assert.deepEqual(inline.blobs, []);
  assert.equal(await f.codec.decode(f.key, small, async () => { throw new Error('unexpected read'); }), small);
  await assert.rejects(() => f.codec.decode(f.key, f.value, f.read), { code: 'host.replica_limit' }, 'large values cannot bypass the content manifest');
});

test('S-126 PCSYNC-01 malformed or foreign Goal manifests are refused before any byte read', async t => {
  const f = fixture(t);
  type Wire = { format: number; spaceId: string; project: { id: string; title: string }; content: { size: number; digest: string; parts: SyncBlobReference[] } };
  const foreign = 'host.replica_scope_mismatch', invalid = 'host.replica_invalid';
  const edits: Array<[(wire: Wire) => void, string]> = [
    [w => { w.spaceId = 'foreign'; }, foreign], [w => { w.project.id = 'foreign'; }, foreign], [w => { w.format = 3; }, invalid],
    [w => { w.content.size = 100000001; }, invalid], [w => { w.content.parts.pop(); }, invalid],
    [w => { w.content.parts.at(-1)!.digest = '../../file'; }, invalid], [w => { w.content.parts.at(-1)!.size++; }, invalid],
  ];
  for (const [edit, code] of edits) {
    const wire = structuredClone(f.encoded.value) as Wire; edit(wire); let reads = 0;
    await assert.rejects(() => f.codec.decode(f.key, wire, async ref => { reads++; return f.read(ref); }), { code });
    assert.equal(reads, 0, 'even a bad last part is rejected before reading the first');
  }
  await assert.rejects(() => f.codec.decode(JSON.stringify(['project', 'artifact', 'project']), f.encoded.value, f.read), { message: "INVALID_KEY" });
});

test('S-126 PCSYNC-06/12 Goal decode rejects damaged, reordered, relabelled and late content', async t => {
  const f = fixture(t);
  await assert.rejects(() => f.codec.decode(f.key, f.encoded.value, async ref => { const bytes = Buffer.from(await f.read(ref)); bytes[0] ^= 1; return bytes; }), { code: "host.replica_invalid" });
  const wire = structuredClone(f.encoded.value) as { content: { parts: SyncBlobReference[] }; project: { title: string } };
  [wire.content.parts[0], wire.content.parts[1]] = [wire.content.parts[1]!, wire.content.parts[0]!];
  await assert.rejects(() => f.codec.decode(f.key, wire, f.read), { code: 'host.replica_invalid' }, 'whole body digest rejects reordered individually valid parts');
  const relabelled = structuredClone(f.encoded.value) as { project: { title: string } }; relabelled.project.title = '另一个标题';
  await assert.rejects(() => f.codec.decode(f.key, relabelled, f.read), { code: "host.replica_invalid" });
  await assert.rejects(() => f.codec.decode(f.key, f.encoded.value, async ref => { const bytes = await f.read(ref); f.revoke(); return bytes; }), /REVOKED/);
  assert.throws(() => f.codec.encode(f.key, f.value), /REVOKED/);
});

test('S-115 PCSYNC-01/14 Goal content cannot create a target project or owner, and a bad Goal owner unit is held and never applied',async t=>{
  const root=mkdtempSync(join(tmpdir(),'goal-prepare-owner-'));
  const homes=[join(root,'source'),join(root,'target')],space=personalStorageSpace('https://auth.example.test','work','alice');
  homes.forEach(home=>ensureStorageSpace(home,space));let active=true;
  const authorize=()=>{if(!active)throw new Error('REVOKED');};
  const project=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async catalog=>{const created=await catalog.createProject({display_name:'Actual Goal',actor_id:'alice'});catalog.addProjectPlugin({project_id:created.project_id,plugin_id:builtinPluginUuid('goals'),actor_id:'alice'});return created;});
  const database=new LocalProjectDatabase(project.database_path);
  try{const app=new GoalProjectApplication(database);app.initializeBoard({project_id:project.project_id,actor_id:'alice',idempotency_key:'fixture-board'});app.goalEvents.createIntent({project_id:project.project_id,goal_id:'goal',title:'Portable Goal',actor_id:'runtime:fixture',actor_kind:'runtime',idempotency_key:'intent'});}finally{database.close();}
  const runtimes=homes.map(home=>runtimeGoalSync(home,space.spaceId,'alice',authorize));t.after(async()=>{try{for(const runtime of runtimes)await runtime.close();}finally{rmSync(root,{recursive:true,force:true});}});
  const [source,target]=runtimes.map(runtime=>runtime.registration);
  await source!.refresh();await target!.refresh();assert.equal(target!.available!(),false);
  const catalogProjects=()=>runtimes[1]!.withCatalog({homeDirectory:homes[1]},catalog=>catalog.listProjects());
  assert.deepEqual(await catalogProjects(),[]);
  const next=source!.withReplica(replica=>replica.next());assert.ok(next);
  const event={...next,revision:1};
  type Unit={project:{id:string};facts:Record<string,ProjectReplicaRows>;journal:{events:ProjectReplicaRow[];receipts:ProjectReplicaRow[]}};
  const original=goalWire(next.value) as Unit;assert.ok(original.journal.events.length>0);
  // SLIM-08 / decision 105: a field this version does not know is kept, so the refusals are a missing key, a cell of the wrong type and another project.
  const goal=(wire:Unit)=>wire.facts.goals!.goals![0]! as Record<string,unknown>;
  const mutations:[(wire:Unit)=>void,string][]=[
    [wire=>{delete goal(wire)[Object.keys(goal(wire))[0]!];},'storage.replica_identity_invalid'],
    [wire=>{goal(wire)[Object.keys(goal(wire))[0]!]={not:'a cell'};},'storage.replica_value_invalid'],
    [wire=>{wire.project.id='foreign';},'host.replica_scope_mismatch'],
    [wire=>{wire.journal.events.push({...wire.journal.events[0]!});},'storage.replica_journal_invalid'],
    [wire=>{wire.journal.events[0]!.payload_json=JSON.stringify({event_cursor:'@event:missing'});},'storage.replica_sequence_missing'],
    [wire=>{wire.journal.events[0]!.type='unrelated.owner.event';},'storage.replica_journal_invalid'],
  ];
  active=false;await assert.rejects(()=>target!.prepare(event),/REVOKED/);active=true;
  assert.deepEqual(await runtimes[1]!.withCatalog({homeDirectory:homes[1]},catalog=>catalog.listProjects()),[]);
  await assert.rejects(()=>target!.prepare(event),/SYNC_OWNER_NOT_INSTALLED/,'even valid Goal content cannot install a project owner');
  await runtimes[1]!.withCatalog({homeDirectory:homes[1]},async catalog=>{await catalog.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},authorize);await catalog.addProjectPlugin({project_id:project.project_id,plugin_id:builtinPluginUuid('goals'),actor_id:'alice'});});
  await target!.refresh();
  for(const [index,[mutate,code]] of mutations.entries()){
    const value=structuredClone(next.value);mutate(goalWire(value) as Unit);
    target!.withReplica(replica=>replica.receive({...event,operationId:'invalid-'+index,revision:index+1,value}));
    assert.equal(target!.withReplica(replica=>replica.conflicts().length),1);
    assert.throws(()=>target!.withReplica(replica=>replica.resolve(event.key,'remote')),{code});
    const database=new LocalProjectDatabase((await catalogProjects())[0]!.database_path);try{assert.throws(()=>new GoalProjectApplication(database).goalQueries.getGoal(project.project_id,'goal'), { code: "goals.not_found" });}finally{database.close();}
  }
  active=false;assert.throws(()=>target!.withReplica(replica=>replica.receive({...event,revision:10})),/REVOKED/);active=true;
  await target!.prepare(event);target!.withReplica(replica=>{replica.receive({...event,revision:10});if(replica.conflicts().length)replica.resolve(event.key,'remote');});
  const received=await runtimes[1]!.withCatalog({homeDirectory:homes[1]},catalog=>catalog.listProjects());assert.equal(received.length,1);
  const restored=target!.withReplica(replica=>{assert.deepEqual(replica.conflicts(),[]);return replica.counts();});
  assert.deepEqual(restored,{pending:0,conflicts:0});
  // SLIM-08 / decision 105 round trip through the journal section: a newer device's envelope and row fields are kept, applied or held;
  // the shared journal is the platform's own format, so a field on one of its events is not.
  const later=()=>{const value=structuredClone(next.value),wire=goalWire(value) as Unit&Record<string,unknown>;wire.added_later={from:'newer'};goal(wire).added_later='newer';wire.journal.events[0]!.added_later='newer';return value;};
  target!.withReplica(replica=>replica.receive({...event,operationId:'later-apply',revision:11,value:later()}));
  assert.deepEqual(target!.withReplica(replica=>replica.counts()),{pending:0,conflicts:0},'extra fields alone are not a refusal');
  const targetDatabase=async()=>new LocalProjectDatabase((await catalogProjects())[0]!.database_path);
  let local=await targetDatabase();try{new GoalProjectApplication(local).goalEvents.createIntent({project_id:project.project_id,goal_id:'local-goal',title:'Local Goal',actor_id:'runtime:fixture',actor_kind:'runtime',idempotency_key:'local-intent'});}finally{local.close();}
  target!.withReplica(replica=>replica.receive({...event,operationId:'later-conflict',revision:12,value:later()}));
  const held=target!.withReplica(replica=>{assert.equal(replica.conflicts().length,1);return replica.inspectConflict!(event.key);});
  assert.ok(held);const heldWire=goalWire(structuredClone(held.remote)) as Unit&Record<string,unknown>;
  assert.deepEqual([heldWire.added_later,goal(heldWire).added_later,heldWire.journal.events[0]!.added_later],[{from:'newer'},'newer',undefined],'the held copy keeps what the newer device sent');
  target!.withReplica(replica=>replica.resolve(event.key,'remote'));
  assert.deepEqual(target!.withReplica(replica=>replica.counts()),{pending:0,conflicts:0});
  local=await targetDatabase();try{assert.equal(new GoalProjectApplication(local).goalQueries.getGoal(project.project_id,'goal').title,'Portable Goal');}finally{local.close();}
});

test('SLIM-08 decision 105 project sections: present cells keep the owner refusals, what a copy lacks stays this device\'s, and what it carries beyond the declaration goes back as it came', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE notes (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, body TEXT NOT NULL, tag TEXT NOT NULL DEFAULT 'none', meta_json TEXT);
    CREATE TABLE marks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, label TEXT NOT NULL);`);
  const definition: ProjectReplicaDefinition = { id: 'notes', assetKind: 'notes', tables: [{ name: 'notes', columns: ['id', 'project_id', 'body', 'tag', 'meta_json'], keys: ['id'] }, { name: 'marks', columns: ['id', 'project_id', 'label'], keys: ['id'] }], journalTypes: [], receiptOperations: [], sequenceFields: [], validate() {} };
  const section = createProjectReplicaSection(db, definition, 'p');
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all().map(row => ({ ...row }));
  section.write({ notes: [{ id: 'n1', project_id: 'p', body: 'mine', tag: 'local', meta_json: '{"a":1}' }, { id: 'n2', project_id: 'p', body: 'gone', tag: 'local', meta_json: null }], marks: [{ id: 'm1', project_id: 'p', label: 'kept' }] });
  // The checks on what a copy does carry stay.
  const note = (fields: Record<string, unknown>) => ({ notes: [{ id: 'n1', project_id: 'p', body: 'x', ...fields }] });
  for (const [value, refusal] of [
    [null, /replica_tables_invalid/], [{ notes: {} }, /replica_rows_invalid/], [note({ body: {} }), /replica_value_invalid/],
    [note({ meta_json: 3 }), /replica_json_invalid/], [note({ project_id: 'other' }), /replica_scope_mismatch/],
    [{ notes: [{ project_id: 'p', body: 'x' }] }, /replica_identity_invalid/], [note({ id: '' }), /replica_identity_invalid/],
    [{ notes: [{ id: 'n1', project_id: 'p' }, { id: 'n1', project_id: 'p' }] }, /replica_identity_invalid/],
  ] as const) assert.throws(() => receiveProjectReplicaRows(value, definition, 'p'), refusal);
  assert.throws(() => receiveProjectReplicaRows(note({ meta_json: '{' }), definition, 'p'), SyntaxError);
  assert.throws(() => validateProjectReplicaRows({ notes: [{ id: 'n1', project_id: 'p' }], marks: [] }, definition, 'p'), /replica_columns_invalid/, 'this device\'s own rows are complete');
  // A newer device's copy, as it arrives off the wire: an extra table, extra row fields (one named __proto__), no `marks`, and rows lacking columns.
  const wire = JSON.parse('{"notes":[{"id":"n1","project_id":"p","body":"theirs","added_later":1,"__proto__":{"polluted":true}},{"id":"n3","project_id":"p","body":"new"}],"later_table":[{"x":1}]}');
  const received = receiveProjectReplicaRows(wire, definition, 'p');
  assert.deepEqual(Object.keys(received.rows), ['notes'], 'a table the copy does not carry is not read');
  assert.equal(JSON.stringify(received.extras), '{"tables":{"later_table":[{"x":1}]},"rows":{"notes":{"[\\"n1\\"]":{"added_later":1,"__proto__":{"polluted":true}}}}}');
  assert.equal(({} as Record<string, unknown>).polluted, undefined, 'a key named __proto__ stays data');
  section.write(section.validate(section.fillFrom(received.rows)));
  assert.deepEqual(rows('notes'), [
    { id: 'n1', project_id: 'p', body: 'theirs', tag: 'local', meta_json: '{"a":1}' },
    { id: 'n3', project_id: 'p', body: 'new', tag: 'none', meta_json: null },
  ], 'a missing column keeps this device\'s value or takes its default; a row the copy lacks is removed');
  assert.deepEqual(rows('marks'), [{ id: 'm1', project_id: 'p', label: 'kept' }], 'a table the copy does not carry is left untouched');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='later_table'").get()!.n, 0);
  assert.ok(!db.prepare('PRAGMA table_info(notes)').all().some(column => column.name === 'added_later'));
  // Sent back: the kept fields return on their row, declared fields win, and the unknown table goes back as it came.
  const sent = withProjectReplicaExtras(definition, section.read(), { ...received.extras, rows: { notes: { '["n1"]': { added_later: 1, body: 'stale' } } } });
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), { later_table: [{ x: 1 }], notes: [{ id: 'n1', project_id: 'p', body: 'theirs', tag: 'local', meta_json: '{"a":1}', added_later: 1 }, { id: 'n3', project_id: 'p', body: 'new', tag: 'none', meta_json: null }], marks: [{ id: 'm1', project_id: 'p', label: 'kept' }] });
  // A new row without a NOT NULL column that has no default cannot be written; inside the apply transaction nothing of it lands.
  const before = rows('notes');
  db.exec('BEGIN');
  assert.throws(() => section.write(section.validate(section.fillFrom({ notes: [{ id: 'n4', project_id: 'p', tag: 'x' }] }))), /NOT NULL/);
  db.exec('ROLLBACK');
  assert.deepEqual(rows('notes'), before);
  // Another device's deletion empties every declared table of this project.
  section.write(emptyProjectReplicaRows(definition));
  assert.deepEqual([rows('notes'), rows('marks')], [[], []]);
});

test('SLIM-08 decision 105 project sections envelope: a part the copy lacks is left for this device; unknown envelope, project and part fields go back as they came; scope stays refused', () => {
  const definitions: ProjectReplicaDefinition[] = ['first', 'second'].map(id => ({ id, assetKind: 'notes', tables: [{ name: `${id}_rows`, columns: ['id', 'project_id'], keys: ['id'] }], journalTypes: [], receiptOperations: [], sequenceFields: [], validate() {} }));
  const context = { spaceId: 'space', projectId: 'p' }, refuse = { invalid: (): never => { throw new Error('invalid'); }, mismatch: (): never => { throw new Error('mismatch'); } };
  const copy = (fields: Record<string, unknown> = {}) => ({ format: 1, spaceId: 'space', project: { id: 'p', title: '项目', colour: 'blue' }, facts: { first: { first_rows: [{ id: 'r1', project_id: 'p' }] }, later_part: { x: 1 } }, added_later: true, ...fields });
  const received = receiveProjectSections(copy(), definitions, context, refuse);
  assert.deepEqual(Object.keys(received.facts), ['first'], 'a declared part the copy lacks is not read, so this device keeps it');
  assert.deepEqual(received.extras, { envelope: { added_later: true }, project: { colour: 'blue' }, facts: { later_part: { x: 1 } } });
  const back = withProjectSectionsExtras({ format: 1, spaceId: 'space', project: { id: 'p', title: '本机标题' }, facts: { first: { first_rows: [] }, second: { second_rows: [] } } }, definitions, received.extras);
  assert.deepEqual(back, { added_later: true, format: 1, spaceId: 'space', project: { colour: 'blue', id: 'p', title: '本机标题' }, facts: { later_part: { x: 1 }, first: { first_rows: [] }, second: { second_rows: [] } } });
  for (const [fields, refusal] of [[{ spaceId: 'other' }, /mismatch/], [{ project: { id: 'other', title: '项目' } }, /mismatch/], [{ format: 2 }, /mismatch/], [{ facts: undefined }, /invalid/]] as const)
    assert.throws(() => receiveProjectSections(copy(fields), definitions, context, refuse), refusal);
  const missing = copy(); delete (missing as Record<string, unknown>).facts;
  assert.throws(() => receiveProjectSections(missing, definitions, context, refuse), /invalid/, 'the envelope itself must be there');
});
