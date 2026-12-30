import { syncRefusal } from './fixtures/sync-refusal.js';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createSyncDocument, defineErrorCodes, parseSyncDocumentValue, readFields, readRow, type SyncDocumentStorage } from '@molis-ai/molis-work-plugin-sdk';
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, SqlitePluginPrivateStorage } from '@molis-ai/molis-work-plugin-runtime';
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';

const NOTES_PLUGIN_ID = '0420c694-8c8b-4234-8a69-735df17e0c58';
type Data = { items: { id: string; body: string }[] };
const errors = defineErrorCodes('fixture', { invalid: 'invalid', waiting: 'conflict', revoked: 'forbidden', unavailable: 'unavailable' });
function fixture(storage?: SyncDocumentStorage) {
  let text: string | null = null, active = true, missing = false, bad = false, unavailable = false;
  const port = storage ?? { read: () => text, compareAndSet(expected, value) { if (expected !== text) return false; text = value; return true; } };
  const open = (visibleKey?: string) => createSyncDocument<Data>({ spaceId: 'personal:alice', storage: port,
    authorizeKey(_data, key) { if (visibleKey && key !== visibleKey) throw errors.revoked('outside project', { key: "" }); },
    authorize() { if (!active) throw errors.revoked('revoked', { key: "" }); }, initial: () => ({ items: [] }),
    validate(value) {
      if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)
        || value.items.some(row => !row || typeof row.id !== 'string' || typeof row.body !== 'string')
        || new Set(value.items.map(row => row.id)).size !== value.items.length) throw errors.invalid('invalid facts', { key: "" });
      return value as Data;
    },
    locate(data,key){return data.items.some(row=>row.id===key)?`/?openPlugin=${NOTES_PLUGIN_ID}&openItem=${encodeURIComponent(key)}`:null;},
    observe: data => new Map(data.items.map(row => [row.id, createHash('sha256').update(row.body).digest('hex')])),
    read(data, key) { if (bad) throw new SyntaxError('PRIVATE_DOCUMENT_SENTINEL'); if(unavailable&&key==='one')throw errors.unavailable('PRIVATE_ORIGINAL_PATH', { key: "" }); return data.items.find(row => row.id === key)?.body ?? null; },
    apply(data, key, value) {
      if (missing) throw errors.waiting('missing', { key: "" }, { sync_waiting: true });
      if (value !== null && typeof value !== 'string') { data.items.length = 0; throw errors.invalid('PRIVATE_DOCUMENT_SENTINEL', { key: "" }); }
      data.items = data.items.filter(row => row.id !== key);
      if (typeof value === 'string') data.items.push({ id: key, body: value });
    },
  });
  const doc = open();
  const edit = (key: string, body: string | null) => doc.update(data => { data.items = data.items.filter(row => row.id !== key); if (body !== null) data.items.push({ id: key, body }); });
  return { doc, open, edit, port, raw: () => text, setRaw: (value: string) => { text = value; }, revoke: () => { active = false; }, missing: (value: boolean) => { missing = value; }, bad: () => { bad = true; }, unavailable(value:boolean){unavailable=value;} };
}

test('a copy this device could not take in, and never had, is not deleted elsewhere when the person keeps this device\'s side', () => {
  const f = fixture(), incoming = { operationId: 'remote:1', key: 'item', base: 0, revision: 1, value: { newer: true } };
  f.doc.replica.receive(incoming);
  assert.equal(f.doc.replica.conflicts().length, 1);
  assert.equal(f.doc.replica.inspectConflict!('item')!.local_deletion, undefined);
  f.doc.replica.resolve('item', 'local', 1);
  assert.deepEqual([f.doc.replica.counts(), f.doc.replica.next()], [{ pending: 0, conflicts: 0 }, null]);
  const [kept] = f.doc.replica.recoveries!();
  f.doc.replica.restoreRecovery!(kept!.id, 'local', kept!.revision);
  assert.equal(f.doc.replica.next(), null);

  // This person's own deletion still goes out when it meets a change made elsewhere.
  f.edit('own', 'first'); const own = f.doc.replica.next()!; f.doc.replica.acknowledge(own.key, own.operationId, 2);
  f.edit('own', null); f.doc.replica.receive({ operationId: 'remote:3', key: 'own', base: 2, revision: 3, value: 'changed there' });
  assert.equal(f.doc.replica.inspectConflict!('own')!.local_deletion, true);
  f.doc.replica.resolve('own', 'local', 3);
  assert.deepEqual([f.doc.replica.next()!.key, f.doc.replica.next()!.value], ['own', null]);
});

test('PCSYNC-05/15 document commits journal additions/deletions atomically and ACK only the frozen prefix', () => {
  const f = fixture(); f.edit('__proto__', 'first'); const frozen = f.doc.replica.next()!;
  f.edit('__proto__', 'second'); assert.deepEqual(f.open().replica.next(), frozen);
  assert.throws(() => f.doc.replica.receive({ ...frozen, value: 'forged receipt', revision: 1 }), { code: 'plugin.sync_invalid' });
  assert.throws(() => f.doc.replica.acknowledge(frozen.key, 'wrong operation', 1), { code: "plugin.sync_invalid" });
  f.doc.replica.acknowledge(frozen.key, frozen.operationId, 1);
  assert.equal(f.doc.replica.cursor(), 0); assert.equal(f.doc.replica.counts().pending, 1);
  const second = f.doc.replica.next()!; assert.equal(second.value, 'second'); assert.equal(second.base, 1);
  f.doc.replica.receive({ ...second, revision: 2 }); assert.deepEqual(f.doc.replica.counts(), { pending: 0, conflicts: 0 });
  f.edit('healthy', 'new'); f.edit('__proto__', null);
  const deletion = f.doc.replica.next({ deletionsOnly: true })!; assert.equal(deletion.key, '__proto__'); assert.equal(deletion.value, null);
  f.doc.replica.acknowledge(deletion.key, deletion.operationId, 3); assert.equal(f.doc.replica.counts().pending, 1);
  assert.equal(f.open().read().items.length, 1);
});

test('PCSYNC-14/15/16 document conflicts preserve both bodies, validate CAS choices, and never echo remote writes', () => {
  const f = fixture(); f.edit('item', 'local'); const operation = f.doc.replica.next()!;
  f.doc.replica.receive({ ...operation, operationId: 'other:1', value: 'remote', revision: 2 });
  assert.equal(f.doc.replica.inspectConflict!('item')!.local, 'local');
  assert.throws(() => f.doc.replica.resolve('item', 'remote', 1), { code: "plugin.sync_conflict" });
  f.doc.replica.resolve('item', 'remote', 2); assert.equal(f.doc.read().items[0]!.body, 'remote'); assert.equal(f.doc.replica.next(), null);
  const history = f.doc.replica.recoveries!()[0]!;
  assert.equal(f.doc.replica.inspectRecovery!(history.id)!.local, 'local');
  assert.equal(f.doc.replica.inspectRecovery!(history.id)!.hasRemote, true);
  f.doc.replica.restoreRecovery!(history.id, 'local', 2); assert.equal(f.doc.read().items[0]!.body, 'local');
  assert.throws(() => f.doc.replica.restoreRecovery!(history.id, 'remote', 2), { code: "plugin.sync_conflict" });
  assert.ok(f.doc.replica.next());
  const other = fixture(); other.doc.replica.receive({ operationId: 'remote:1', key: 'item', base: 0, revision: 1, value: 'first' });
  other.doc.replica.receive({ operationId: 'remote:2', key: 'item', base: 1, revision: 2, value: { invalid: true } });
  assert.equal(other.doc.read().items[0]!.body, 'first'); assert.doesNotMatch(JSON.stringify(other.doc.replica.conflicts()), /PRIVATE_DOCUMENT/);
  other.doc.replica.receive({ operationId: 'remote:1', key: 'item', base: 0, revision: 1, value: 'older' }, { retry: true });
  assert.equal(other.doc.replica.inspectConflict!('item')!.revision, 2);
});

test('a remote document deletion stays selectable when inspecting the retained event after reopening', () => {
  const f = fixture();
  f.edit('note', '保留  原文');
  f.doc.replica.receive({ key: 'note', operationId: 'remove', base: 0, revision: 1, value: null });
  f.doc.replica.resolve('note', 'local', 1);
  const upload = f.doc.replica.next()!;
  f.doc.replica.acknowledge('note', upload.operationId, 2);
  const { replica } = f.open();
  const saved = replica.inspectRecovery!(replica.recoveries!()[0]!.id)!;
  assert.deepEqual([saved.hasRemote, saved.remote, saved.local], [true, null, '保留  原文']);
  replica.restoreRecovery!(saved.id, 'remote', saved.revision);
  assert.deepEqual(f.open().read().items, []);
  assert.equal(replica.next()!.value, null);
});

// ARCV-12 keeps the public replica's diagnostic and the original storage bytes on a malformed read.
test('PCSYNC-14 document isolates unavailable reads, waits for dependencies and keeps malformed source byte intact', () => {
  const f = fixture(); f.edit('one', 'unique'); const source = f.raw(); f.bad();
  assert.throws(() => f.doc.replica.next(), error => {
    assert.ok(error instanceof Error && 'details' in error);
    assert.deepEqual(error.details, {reason:'sync.content_format_invalid', sync_key:'one', sync_waiting:false});
    assert.doesNotMatch(String(error), /PRIVATE_DOCUMENT/);
    return true;
  });
  assert.equal(f.raw(), source);
  const waiting = fixture(); waiting.missing(true);
  const event = { operationId: 'remote:1', key: 'one', base: 0, revision: 1, value: 'saved' };
  waiting.doc.replica.receive(event); assert.equal(waiting.doc.replica.conflicts()[0]!.waiting, true);
  waiting.missing(false); waiting.doc.replica.retryWaiting!(); assert.equal(waiting.doc.read().items[0]!.body, 'saved'); assert.equal(waiting.doc.replica.next(), null);
  const invalid = fixture(); invalid.setRaw('{PRIVATE_DOCUMENT_SENTINEL');
  assert.throws(() => invalid.doc.read(), { code: 'plugin.sync_invalid' }); assert.equal(invalid.raw(), '{PRIVATE_DOCUMENT_SENTINEL');
  const scope = JSON.parse(waiting.raw()!); scope.spaceId = 'personal:bob'; waiting.setRaw(JSON.stringify(scope));
  assert.throws(() => waiting.doc.read(), { code: 'plugin.sync_scope' });
  const before = f.raw();
  assert.throws(() => f.doc.update(data => { data.items.push({ id: 'one', body: 'duplicate' }); }), { code: 'fixture.invalid' });
  assert.equal(f.raw(), before);
});

test('S-135 PCSYNC-14 explicit temporary byte unavailability keeps the original queue and never exposes private diagnostics', () => {
  const f=fixture();f.edit('one','original');f.edit('healthy','another item');f.unavailable(true);const before=f.raw();
  assert.throws(()=>f.doc.replica.next(),error=>{
    assert.ok(error&&typeof error==='object'&&'code' in error&&'kind' in error&&'details' in error);
    assert.equal(error.code,'plugin.sync_unavailable');assert.equal(error.kind,'unavailable');assert.deepEqual(error.details,{sync_key:'one',reason:'sync.asset_unavailable',sync_waiting:false});
    assert.doesNotMatch(String(error),/PRIVATE_ORIGINAL_PATH/);return true;
  });
  assert.equal(f.raw(),before);const healthy=f.doc.replica.next({excludeKeys:['one']})!;assert.equal(healthy.key,'healthy');
  f.doc.replica.acknowledge(healthy.key,healthy.operationId,1);f.unavailable(false);assert.equal(f.open().replica.next()!.value,'original');
});

test('S-135 PCSYNC-15/16 JSON comparison rejects newer local text even when the remote revision is unchanged', () => {
  const f=fixture();f.edit('one','before');f.doc.replica.receive({operationId:'remote',key:'one',base:0,revision:1,value:'remote'});
  const shown=f.doc.replica.inspectConflict!('one')!;f.edit('one','new local');
  assert.throws(()=>f.doc.replica.resolve('one','remote',shown.revision,shown.state),syncRefusal('sync.comparison_changed'));
  assert.equal(f.doc.read().items[0]!.body,'new local');assert.equal(f.doc.replica.recoveries!().length,0);
  const current=f.doc.replica.inspectConflict!('one')!;f.doc.replica.resolve('one','remote',current.revision,current.state);
  assert.equal(f.doc.replica.inspectRecovery!(f.doc.replica.recoveries!()[0]!.id)!.local,'new local');
});

test('S-135 PCSYNC-06/25 public document uses real private-KV CAS and rejects revoked and contended writes without replay', () => {
  const db = new DatabaseSync(':memory:'); db.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL);
  const manifest: PluginManifest = { plugin_uuid: NOTES_PLUGIN_ID, name: 'Notes',
    publisher: { publisher_id: 'example' }, entrypoints: [{ deployment: 'local', entrypoint: './index.js' }], permissions: [{ permission: 'storage:private', reason: 'notes' }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } };
  let active = true;
  const context = { plugin_id: manifest.plugin_uuid, install_id: 'notes-install', provider_id: manifest.plugin_uuid, installation_generation: '1', deployment: 'local' as const, grants: ['storage:private'], requireGrant() { if (!active) throw errors.revoked('revoked', { key: "" }); } };
  try {
    const absent = { read: () => null } as SyncDocumentStorage;
    assert.throws(() => createSyncDocument({ spaceId: 'personal:alice', storage: absent, authorize() {},authorizeKey(){}, initial: () => ({}), validate: value => value,
      observe: () => new Map(), read: () => null, apply() {} }), { code: 'plugin.sync_unsupported' });
    const kv = new SqlitePluginPrivateStorage(db).forPlugin(context, manifest);
    const f = fixture({ read: () => kv.get('notes'), compareAndSet: (before, after) => kv.compareAndSet!('notes', before, after) });
    f.edit('one', 'persisted'); assert.equal(f.open().read().items[0]!.body, 'persisted');
    let count = 0;
    const contested = fixture({ read: () => kv.get('notes'), compareAndSet: (before, after) => { count++; kv.set('notes', kv.get('notes')! + ' '); return kv.compareAndSet!('notes', before, after); } });
    assert.throws(() => contested.doc.update(data => { data.items[0]!.body = 'stale'; }), { code: 'plugin.sync_conflict' });
    assert.equal(count, 1); assert.equal(f.doc.read().items[0]!.body, 'persisted');
    const before = kv.get('notes'); active = false;
    assert.throws(() => f.doc.replica.next(), { code: 'fixture.revoked' }); active = true; assert.equal(kv.get('notes'), before);
    assert.throws(() => f.doc.update(async data => { data.items[0]!.body = 'async must refuse'; }), { code: 'plugin.sync_invalid' });
    assert.equal(kv.get('notes'), before);
  } finally { db.close(); }
});


test('PCSYNC-16/25 owner location is read-only, unavailable for deleted content and rechecks authorization',()=>{
 const f=fixture();f.edit('one','local body');const before=f.raw();
 assert.equal(f.doc.replica.locate!('one'),`/?openPlugin=${NOTES_PLUGIN_ID}&openItem=one`);assert.equal(f.raw(),before,'locating must not freeze or acknowledge content');
 f.edit('one',null);assert.equal(f.doc.replica.locate!('one'),null);f.revoke();assert.throws(()=>f.doc.replica.locate!('one'),{code:'fixture.revoked'});
});


test('PCSYNC-20/25 document project inspection includes retained old ownership and deleted current ownership until ACK',()=>{
 type ScopeData={items:Record<string,{project:string}>;deleted:Record<string,string>};let raw:string|null=null;
 const doc=createSyncDocument<ScopeData>({spaceId:'personal:alice',authorize(){},authorizeKey(){},storage:{read:()=>raw,compareAndSet(expected,next){if(expected!==raw)return false;raw=next;return true;}},initial:()=>({items:{},deleted:{}}),validate:value=>value as ScopeData,
  observe:data=>new Map(Object.entries(data.items).map(([id,value])=>[id,JSON.stringify(value)])),read:(data,key)=>data.items[key]??null,
  apply(data,key,value){if(value===null)delete data.items[key];else data.items[key]=value as {project:string};},
  belongsToProject(data,key,projectId,retained){return (data.items[key]?.project??data.deleted[key])===projectId||retained.some(row=>!!row.value&&(row.value as {project:string}).project===projectId);}
 });
 doc.update(data=>{data.items.one={project:'a'};});const frozen=doc.replica.next()!;
 doc.update(data=>{data.items.one={project:'b'};});doc.update(data=>{delete data.items.one;data.deleted.one='b';});
 const before=raw;assert.equal(doc.replica.hasProjectChanges!('a'),true);assert.equal(doc.replica.hasProjectChanges!('b'),true);assert.equal(raw,before);
 doc.replica.acknowledge(frozen.key,frozen.operationId,1);assert.equal(doc.replica.hasProjectChanges!('a'),false);assert.equal(doc.replica.hasProjectChanges!('b'),true);
 const deletion=doc.replica.next()!;assert.equal(deletion.value,null);doc.replica.acknowledge(deletion.key,deletion.operationId,2);assert.equal(doc.replica.hasProjectChanges!('b'),false);
});


test('a local document deletion keeps no copy here, still goes out as a deletion, and needs no readable original',()=>{
 const f=fixture();f.edit('unuploaded','unique original');f.edit('unuploaded',null);
 assert.equal(f.doc.read().items.length,0);assert.deepEqual(f.doc.replica.recoveries!(),[]);assert.doesNotMatch(f.raw()!,/unique original/);
 const deletion=f.doc.replica.next()!;assert.deepEqual([deletion.key,deletion.base,deletion.value],['unuploaded',0,null]);
 const missing=fixture();missing.edit('one','its stored file is gone');missing.unavailable(true);missing.edit('one',null);missing.unavailable(false);
 assert.equal(missing.doc.read().items.length,0);assert.equal(missing.doc.replica.next()!.value,null);
});

test('an SDK document at any version but the current one is refused without rewriting its original bytes',()=>{
 const current=readFileSync(new URL('./fixtures/sync-document-v1.json',import.meta.url),'utf8');const accepted=fixture();accepted.setRaw(current);accepted.doc.read();
 const bytes=JSON.stringify({...JSON.parse(current),version:2});const f=fixture();f.setRaw(bytes);assert.throws(()=>f.doc.read(),{code:'plugin.sync_invalid'});assert.equal(f.raw(),bytes);
 // P2-7: array-coerced history choice must be rejected instead of coerced via String(x).
 assert.throws(() => parseSyncDocumentValue({ version: 1, spaceId: 'space-1', device: 'device-1', seq: 1, cursor: 0, data: {},
   changes: [], heads: [], outbox: [], conflicts: [],
   history: [{ id: 'h1', key: 'k', revision: 1, choice: ['local'], at: '2026-12-28T00:00:00.000Z', local: 'a', remote: 'b', hasRemote: true }],
 }, 'space-1', data => data), { code: 'plugin.sync_invalid' });
});

// ARCV-12 also covers key authority on retained recovery entries.
test('S-137 SDK documents require explicit pure key authority and retain historical project scope',()=>{
 type Row={project:string;body:string};type Scoped={items:Record<string,Row>};
 let raw:string|null=null,active=true,hidden=false,reads=0,failDuringKey=false,unknownFailure=false;
 const authorize=()=>{if(!active)throw errors.revoked('ACCOUNT_STOPPED', { key: "" });};
 const owner={spaceId:'personal:alice',authorize,storage:{read:()=>raw,compareAndSet(expected:string|null,value:string){if(expected!==raw)return false;raw=value;return true;}},
  authorizeKey(data:Scoped,key:string,value?:unknown){
   if(failDuringKey){active=false;throw errors.revoked('key refused', { key: "" });}if(unknownFailure)throw new Error('OWNER_FAILED');
   const candidate=value&&typeof value==='object'&&'project' in value?value.project:null;
   if(hidden&&(data.items[key]?.project==='a'||candidate==='a'))throw errors.revoked('hidden project', { key: "" });
  },
  initial:():Scoped=>({items:{}}),validate:(value:unknown)=>value as Scoped,observe:(data:Scoped)=>new Map(Object.entries(data.items).map(([key,value])=>[key,JSON.stringify(value)])),
  read(data:Scoped,key:string){reads++;return data.items[key]??null;},apply(data:Scoped,key:string,value:unknown){if(value===null)delete data.items[key];else data.items[key]=value as Row;},
 };
 const {authorizeKey:_missing,...undeclared}=owner;
 assert.throws(()=>createSyncDocument(undeclared as typeof owner),{code:'plugin.sync_unsupported'},'missing authority is never an implicit global grant');
 const doc=createSyncDocument(owner);doc.replica.authorizeKey!('one');assert.equal(reads,0,'key authorization does not export a snapshot');assert.equal(raw,null,'authorization does not initialize or commit a document');
 assert.throws(()=>doc.replica.authorizeKey!(''),{code:'plugin.sync_invalid'});
 doc.update(data=>{data.items.one={project:'a',body:'local A'};});const frozen=doc.replica.next()!;
 doc.replica.receive({...frozen,operationId:'remote-1',revision:1,value:{project:'b',body:'remote B'}});doc.replica.resolve('one','remote',1);
 const retained=doc.replica.recoveries!()[0]!;
 doc.update(data=>{data.items.one={project:'b',body:'new local B'};});
 doc.replica.receive({key:'one',operationId:'remote-2',base:1,revision:2,value:{project:'a',body:'remote A'}});
 hidden=true;const before=raw;
 assert.deepEqual(doc.replica.recoveries!(),[],'a saved hidden local branch remains hidden after the current row moves');assert.deepEqual(doc.replica.conflicts(),[],'a saved remote branch cannot borrow the current row scope');
 const forbidden=(error:unknown)=>!!error&&typeof error==='object'&&'kind' in error&&error.kind==='forbidden';
 assert.throws(()=>doc.replica.inspectRecovery!(retained.id),forbidden);assert.throws(()=>doc.replica.inspectConflict!('one'),forbidden);
 assert.throws(()=>doc.replica.resolve('one','local',2),forbidden);
 for(const choice of ['local','remote'] as const)assert.throws(()=>doc.replica.restoreRecovery!(retained.id,choice,1),forbidden);
 assert.throws(()=>doc.replica.receive({key:'one',operationId:'late',base:2,revision:3,value:{project:'a',body:'late'}}),forbidden);assert.equal(raw,before,'denied history operations never reach document CAS');
 hidden=false;doc.update(data=>{data.items.frozen={project:'a',body:'frozen A'};});const pending=doc.replica.next()!;assert.equal(pending.key,'frozen');
 doc.update(data=>{data.items.frozen={project:'b',body:'moved B'};});hidden=true;const queued=raw;
 assert.throws(()=>doc.replica.next(),forbidden);assert.throws(()=>doc.replica.acknowledge(pending.key,pending.operationId,4),forbidden);assert.equal(raw,queued,'frozen payload scope governs retries and late receipts');
 failDuringKey=true;assert.throws(()=>doc.replica.recoveries!(),/ACCOUNT_STOPPED/);failDuringKey=false;active=true;unknownFailure=true;assert.throws(()=>doc.replica.recoveries!(),/OWNER_FAILED/);
});

// SLIM-08 (D-03): a receiver reads what it knows. A missing required field is refused, an unknown one is ignored and
// never passed on, and each owner keeps its own refusal.
class Refused extends Error {}
const refuse = (): never => { throw new Refused(); };

test('SLIM-08 readFields returns a fresh object with only the named fields and refuses a missing one', () => {
  const value = { id: 'a', title: 'T', note: null, added_later: { nested: true } };
  const read = readFields(value, ['id', 'title', 'note'], refuse);
  assert.deepEqual(read, { id: 'a', title: 'T', note: null }); assert.notEqual(read, value);
  const bare = Object.assign(Object.create(null) as Record<string, unknown>, { id: 'b', extra: 1 });
  assert.deepEqual({ ...readFields(bare, ['id'], refuse) }, { id: 'b' });
  assert.throws(() => readFields({ id: 'a' }, ['id', 'title'], refuse), Refused);
  assert.throws(() => readFields({ id: 'a', title: undefined }, ['id', 'title'], refuse), Refused);
  for (const other of [null, undefined, 'text', 1, ['id']]) assert.throws(() => readFields(other, ['id'], refuse), Refused);
});

test('SLIM-08 readRow takes only the declared columns and refuses a cell that is not text, a finite number or null', () => {
  assert.deepEqual(readRow({ id: 'a', size: 2, note: null, extra: [1] }, ['id', 'size', 'note'], refuse), { id: 'a', size: 2, note: null });
  for (const cell of [true, { a: 1 }, [1], Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1n]) {
    assert.throws(() => readRow({ id: 'a', size: cell }, ['id', 'size'], refuse), Refused);
  }
  assert.throws(() => readRow({ id: 'a' }, ['id', 'size'], refuse), Refused);
});

test('SLIM-08 a held conflict stores the copy this version reads, not the fields it does not know', () => {
  type Rows = { items: { id: string; body: string }[] };
  let text: string | null = null;
  const doc = createSyncDocument<Rows>({ spaceId: 'personal:alice', authorizeKey() {}, authorize() {}, initial: () => ({ items: [] }),
    storage: { read: () => text, compareAndSet(expected, value) { if (expected !== text) return false; text = value; return true; } },
    validate: value => value as Rows, observe: data => new Map(data.items.map(row => [row.id, row.body])),
    read: (data, key) => { const row = data.items.find(item => item.id === key); return row ? { body: row.body } : null; },
    readReceived: (_key, value) => { const { body } = readFields(value, ['body'], refuse); return { body }; },
    apply(data, key, value) { const { body } = readFields(value, ['body'], refuse); data.items = data.items.filter(row => row.id !== key); data.items.push({ id: key, body: String(body) }); },
  });
  doc.update(data => { data.items.push({ id: 'item', body: 'local' }); }); const operation = doc.replica.next()!;
  doc.replica.receive({ ...operation, operationId: 'other:1', value: { body: 'remote', added_later: 'PRIVATE_NEWER_FIELD' }, revision: 2 });
  assert.deepEqual(doc.replica.inspectConflict!('item')!.remote, { body: 'remote' });
  doc.replica.resolve('item', 'remote', 2); assert.equal(doc.read().items[0]!.body, 'remote');
  assert.doesNotMatch(String(text), /PRIVATE_NEWER_FIELD/);
});

test('a sync document reads a frozen upload past 100 MB: no byte cap of the SDK, the account quota is the service\'s to answer', () => {
  const value = { body: 'x'.repeat(100_000_001) };
  const state = parseSyncDocumentValue({ version: 1, spaceId: 'space-1', device: 'device-1', seq: 1, cursor: 0, data: {},
    changes: [{ key: 'notes/1', seq: 1 }], heads: [], outbox: [{ through: 1, operation: { operationId: 'op-1', key: 'notes/1', base: 0, value } }],
    conflicts: [], history: [] }, 'space-1', data => data);
  assert.equal(state.outbox.length, 1);
});

test('document recovery lists older visible versions even after other projects resolve conflicts', () => {
  const f = fixture();
  for (let revision = 1; revision <= 51; revision++) {
    const key = revision === 1 ? 'mine' : 'other';
    f.edit(key, 'local');
    f.doc.replica.receive({ key, operationId: 'remote:' + revision, revision, base: 0, value: 'remote' });
    f.doc.replica.resolve(key, 'remote', revision);
  }
  const scoped = f.open('mine').replica;
  const versions = scoped.recoveries!();
  assert.deepEqual(versions.map(row => row.key), ['mine']);
  assert.equal(scoped.inspectRecovery!(versions[0]!.id)!.local, 'local');
});

test('waiting items outside the current project cannot block a ready change inside it', () => {
  const f = fixture();
  f.missing(true);
  for (let revision = 1; revision <= 21; revision++) {
    const key = revision === 21 ? 'mine' : 'other-' + revision;
    f.doc.replica.receive({ key, operationId: 'remote:' + revision, revision, base: 0, value: 'received' });
  }
  f.missing(false);
  f.open('mine').replica.retryWaiting!();
  assert.deepEqual(f.open().read().items, [{ id: 'mine', body: 'received' }]);
  assert.equal(f.open().replica.conflicts().length, 20);
});
