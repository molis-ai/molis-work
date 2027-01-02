import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { createSyncDocument, createSyncConflictState } from '@molis-ai/molis-work-plugin-sdk';
import { createAtomicFileDocument, createLazyFileSecretStore, createLocalPayloadProtection, ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, initializeReplica, namespacedReplicaDatabase, readReplicaConflictPage, replicaSchemaSql, type ReplicaConflictCursor, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import {PersonalSync, syncNamespace, partitionedReplica, type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';

test('sync status lists unselected collections without reading their business adapter', t => {
  const home=mkdtempSync(join(tmpdir(),'sync-status-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example','test','alice');
  ensureStorageSpace(home,space);
  let reads=0;
  const registration:SyncRegistration={selection:{plugin_uuid:'6af539f5-69ea-4d94-bdf4-599498ac1785',collection_id:'items'},title:'Items',async refresh(){},async prepare(){},withReplica(){reads++;throw new Error('unselected');}};
  const sync=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example',registrations:[registration],authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){throw new Error('no network');}}});
  t.after(()=>sync.close());
  const status=sync.status();
  assert.equal(status.collections.length,1);
  assert.equal(status.collections[0]!.pending,0);
  assert.equal(reads,0);
});

test('QRF-03: one decision after 100 waiting items stays visible through each adapter, partitions and pagination', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-status-pages-'));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const space = personalStorageSpace('https://auth.example','test','alice');
  ensureStorageSpace(home, space);
  const selection = {plugin_uuid:'6af539f5-69ea-4d94-bdf4-599498ac1785',collection_id:'items'};
  const namespace = syncNamespace(selection);
  const policy = {spaceId:space.spaceId,revision:1,selections:[selection]};
  for (const mode of ['document', 'sqlite', 'partitioned']) {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    db.exec(replicaSchemaSql()); initializeReplica(db);
    let restricted = false;
    const authorize = () => {};
    const scope = (_key: string, value?: unknown) => {
      if (restricted && value === 'private') throw Object.assign(new Error('other scope'), {kind:'forbidden'});
    };
    let promote: string | undefined;
    const apply = (key: string) => {
      if (key.startsWith('a') && key !== promote) throw Object.assign(new Error('waiting for input'), {details:{sync_waiting:true}});
      throw new Error('decision required');
    };
    const file = createSyncDocument({spaceId:space.spaceId, storage:createAtomicFileDocument(join(home,mode+'.json'),authorize),
      authorize, authorizeKey:(_data,key,value)=>scope(key,value), initial:()=>({}), validate:()=>({}), observe:()=>new Map(),
      read:()=>null, apply:(_data,key)=>apply(key)}).replica;
    const sqlite = createSqliteReplica(db,{authorize, authorizeKey:scope, wholeJournalConflictPages:true, conflictState:createSyncConflictState, read:()=>null, apply});
    assert.equal(readReplicaConflictPage(sqlite), undefined, 'value-scoped authorization takes precedence over whole-journal paging');
    const partitions = partitionedReplica({home, namespace, authorize, partitions:()=>['docs','db'],
      partition:key=>key.startsWith('a')?'docs':'db', withPartition:(id,fn)=>fn(id==='docs'?file:sqlite)});
    const replica = mode === 'document' ? file : mode === 'sqlite' ? sqlite : partitions;
    const registration: SyncRegistration = {selection, title:'Notes', async refresh(){}, async prepare(){}, withReplica:fn=>fn(replica)};
    const client = new PersonalSync({home, spaceId:space.spaceId, endpoint:'https://sync.example', registrations:[registration],
      authority:{signal:new AbortController().signal, assertCurrent:authorize, async accessToken(){return 'fixture';}}, fetch:async()=>Response.json(policy)});
    try {
      if (!client.status().policy.selections.length) await client.save({...policy,revision:0});
      let revision = 0;
      for (const key of [...Array.from({length:100},(_,i)=>'a'+i),'z-action','y-private']) {
        replica.receive({key, operationId:'other:'+ ++revision, base:0, revision, value:key==='y-private'?'private':'remote'});
      }
      restricted = true;
      const status = client.status();
      const first = status.collections[0]!;
      assert.equal(first.conflicts[0]?.key, 'z-action', mode);
      assert.equal(first.conflicts.length, 100);
      assert.ok(first.nextConflict);
      const last = client.listConflicts(namespace,first.nextConflict);
      assert.equal(last.nextConflict,null);
      const keys = [...first.conflicts,...last.conflicts].map(item=>item.key);
      assert.deepEqual([status.progress.conflicts,status.progress.waiting,keys.length,new Set(keys).size],[1,100,101,101],mode);
      assert.ok(!keys.includes('y-private'));
      // The first decision changed while the person read it. Its position and both counts are unchanged.
      replica.receive({key: 'z-action', operationId:'edit:'+ ++revision, base:0, revision, value:'changed'});
      assert.notEqual(first.conflicts[0]?.reason,'sync.concurrent_edits',mode);
      assert.equal(replica.conflicts().find(item=>item.key === 'z-action')?.reason,'sync.concurrent_edits',mode);
      const updated = client.listConflicts(namespace,first.nextConflict);
      assert.equal(updated.restarted,true,mode);
      assert.equal(updated.conflicts[0]?.reason,'sync.concurrent_edits',mode);
      assert.deepEqual([updated.decisionCount,updated.waitingCount],[1,100]);
      assert.ok(updated.nextConflict);
      assert.deepEqual(client.listConflicts(namespace,updated.nextConflict).conflicts,last.conflicts);
      promote = last.conflicts[0]!.key;
      replica.receive({key: promote, operationId: 'new:'+ ++revision, base:0, revision, value:'updated'});
      const moved = client.listConflicts(namespace, updated.nextConflict);
      assert.equal(moved.restarted,true);
      assert.deepEqual([moved.decisionCount,moved.waitingCount], [2,99]);
      assert.ok(moved.conflicts.slice(0,2).some(item=>item.key === promote && !item.waiting));
    } finally { client.close(); }
  }
});

test('T5 SQLite conflict pages bound owner reads and restart on a committed change of a waiting item', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-bounded-pages-'));
  const database = new DatabaseSync(join(home,'owner.db'));
  t.after(() => { database.close(); rmSync(home, {recursive:true,force:true}); });
  const space = personalStorageSpace('https://auth.example','test','alice');
  ensureStorageSpace(home, space);
  const selection = {plugin_uuid:'6af539f5-69ea-4d94-bdf4-599498ac1785',collection_id:'items'};
  const namespace = syncNamespace(selection);
  for (const name of ['owned', 'other']) {
    database.exec(replicaSchemaSql(name));
    initializeReplica(namespacedReplicaDatabase(database,name));
  }
  const seed = (name: 'owned' | 'other', key: string, waiting: boolean) => namespacedReplicaDatabase(database,name)
    .prepare('INSERT INTO replica_conflicts VALUES (?,?,?,?)')
    .run(key, JSON.stringify({key,operationId:'old:'+key,base:0,revision:1,value:'original'}), 'retained', Number(waiting));
  database.exec('BEGIN');
  for (let i=0; i<10_000; i++) seed('owned', 'item-'+String(i).padStart(5,'0'), i%2===0);
  seed('other', 'foreign-item', false);
  database.exec('COMMIT');

  let rowsRead = 0;
  const observed: ReplicaDatabase = {
    exec: sql => database.exec(sql),
    prepare(sql) {
      const statement = database.prepare(sql);
      return { get: (...args) => statement.get(...args), run: (...args) => statement.run(...args), all(...args) {
        const rows = statement.all(...args);
        rowsRead += rows.length;
        return rows;
      }};
    },
  };
  const journal = namespacedReplicaDatabase(observed,'owned');
  let active = true;
  const authorize = () => { if (!active) throw new Error('owner revoked'); };
  const adapter = () => createSqliteReplica(journal,{
    authorize, wholeJournalConflictPages:true, read:()=>null, apply() { throw new Error('decision needed'); },
  });
  const registration: SyncRegistration = {selection,title:'Items',async refresh(){},async prepare(){},withReplica: run =>
    run(partitionedReplica({home,namespace,authorize,partitions:()=>['owned'],partition:()=> 'owned',
      withPartition:(_id,handle)=>handle(adapter()),singlePartitionConflictPages:true}))};
  const policy = {spaceId:space.spaceId,revision:1,selections:[selection]};
  const client = new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example',registrations:[registration],
    authority:{signal:new AbortController().signal,assertCurrent:authorize,async accessToken(){return 'fixture';}},
    fetch:async()=>Response.json(policy)});
  try {
    await client.save({...policy,revision:0});
    const head = client.status().collections[0]!;
    assert.deepEqual([head.decisionCount,head.waitingCount],[5000,5000]);
    assert.ok(head.nextConflict);
    assert.equal(head.conflicts[0]?.key,'item-00001');
    assert.equal(head.conflicts.at(-1)?.key,'item-00199');
    const unique = new Set(head.conflicts.map(row=>row.key));
    let cursor: ReplicaConflictCursor | null = head.nextConflict;
    let visitedPages = 1;
    while (cursor) {
      rowsRead = 0;
      const page = client.listConflicts(namespace,cursor);
      assert.ok(rowsRead <= 101, `page materialized ${rowsRead} rows`);
      assert.equal(page.restarted,false);
      for (const row of page.conflicts) {
        assert.ok(!unique.has(row.key), row.key);
        unique.add(row.key);
      }
      cursor = page.nextConflict;
      visitedPages++;
    }
    assert.equal(visitedPages,100);
    assert.equal(unique.size,10_000);
    assert.ok(!unique.has('foreign-item'));

    // A rolled-back update must not stale the cursor or change the counts.
    database.exec('BEGIN');
    adapter().receive({key:'item-00000',operationId:'update',revision:2,base:0,value:'updated'});
    database.exec('ROLLBACK');
    assert.equal(client.listConflicts(namespace,head.nextConflict).restarted,false);
    adapter().receive({key:'item-00000',operationId:'update',revision:2,base:0,value:'updated'});
    const restarted = client.listConflicts(namespace,head.nextConflict);
    assert.deepEqual([restarted.restarted,restarted.decisionCount,restarted.waitingCount],[true,5001,4999]);
    assert.equal(restarted.conflicts[0]?.key,'item-00000');
    adapter().resolve('item-00000','local');
    const removed = client.listConflicts(namespace,restarted.nextConflict!);
    assert.deepEqual([removed.restarted,removed.decisionCount,removed.waitingCount],[true,5000,4999]);
    active = false;
    assert.throws(()=>client.listConflicts(namespace), /owner revoked/);
  } finally { client.close(); }
});

test('T6 merges interleaved journals with exact totals, stable cursors and partition switches', async t => {
  const { pagedPartitionedReplica, withConflictPartition } = await import('@molis-ai/molis-work-app-local-host/testing');
  const owners = new Map<string, ReturnType<typeof createSqliteReplica>>();
  const databases: DatabaseSync[] = [];
  for (const id of ['odd', 'even']) {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    t.after(() => db.close());
    db.exec(replicaSchemaSql());
    initializeReplica(db);
    const insert = db.prepare('INSERT INTO replica_conflicts VALUES(?,?,?,?)');
    for (let i=id==='odd'?1:0; i<201; i+=2) insert.run(String(i).padStart(3,'0'),'{}','retained',Number(i>=101));
    const replica = createSqliteReplica(db,{authorize(){},read:()=>null,apply(){}});
    replica.conflicts = () => { throw new Error('unexpected full journal read'); };
    owners.set(id,replica);
  }
  let active = true;
  const adapter = pagedPartitionedReplica({home:'.', namespace:'test', authorize(){if (!active) throw new ActionError('actions.forbidden', 'owner inactive', { text_key: 'common.error.forbidden' });},
    partitions:()=>[...owners.keys()], partition:id=>id, partitionTitle:id=>id,
    withPartition:(id,run)=>run(owners.get(id)!)});
  const page = (after?:ReplicaConflictCursor) => readReplicaConflictPage(adapter,after)!;
  const first = page(), second = page(first.nextConflict!), last = page(second.nextConflict!);
  assert.deepEqual([first.decisionCount,first.waitingCount],[101,100]);
  assert.deepEqual([first.conflicts.length, second.conflicts.length, last.conflicts.length, last.nextConflict],[100,100,1,null]);
  assert.deepEqual([...first.conflicts,...second.conflicts,...last.conflicts].map(row=>Number(row.key)),Array.from({length:201},(_,i)=>i));
  const filtered = withConflictPartition('even',()=>page(first.nextConflict!));
  assert.ok(filtered.restarted);
  assert.deepEqual([filtered.decisionCount,filtered.waitingCount,filtered.conflicts[0].key],[51,50,'000']);
  assert.throws(()=>withConflictPartition('foreign',()=>page()), { code: "actions.forbidden" });
  databases[1].prepare('UPDATE replica_conflicts SET waiting=0 WHERE key=?').run('200');
  assert.equal(page(first.nextConflict!).restarted,true);
  owners.delete('odd');
  assert.equal(page(first.nextConflict!).decisionCount,52);
  active=false;
  assert.throws(()=>page(), { code: "actions.forbidden" });
});

test('T6 a failed or aborted cycle closes all borrowed owner connections and rejects late uses', async () => {
  const { syncOwnerConnection, withSyncOwnerConnections } = await import('@molis-ai/molis-work-app-local-host/testing');
  const borrow = syncOwnerConnection<DatabaseSync>();
  const control = new AbortController();
  let opens = 0;
  const open = () => { opens++; return new DatabaseSync(':memory:'); };
  let db: DatabaseSync;
  await assert.rejects(withSyncOwnerConnections('.',control.signal, async () => {
    db=borrow('project',open).db;
    assert.equal(borrow('project',open).db,db);
    control.abort(); await Promise.resolve();
    assert.equal(db.isOpen,false);
    assert.throws(()=>borrow('project',open), { message: "SYNC_CYCLE_CLOSED" });
    throw new Error('cycle failed');
  }), /cycle failed/);
  const separate = borrow('project',open);
  assert.equal(opens,2);
  separate.release();
  assert.equal(separate.db.isOpen,false);
});

test('T6 warm GET /api/sync polls open zero SQLite handles with the project owners selected', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { stdout } = await promisify(execFile)(process.execPath,['scripts/bench-personal-sync/poll.mjs'],{env:{...process.env,POLLS:'2'}});
  const rows = stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.length,3);
  assert.ok(rows[0].opens.length>0);
  for(const row of rows.slice(1)){
    assert.equal(row.selected,3);
    assert.deepEqual(row.opens,[]);
  }
});

test('T6 B-09 settings joins simultaneous catalog refreshes, invalidates on a local mutation and says so on the page bus', async t => {
  const { LocalPersonalSync, onPlatformChange } = await import('@molis-ai/molis-work-app-local-host/testing');
  const home=mkdtempSync(join(tmpdir(),'sync-directory-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example','fixture','alice');
  ensureStorageSpace(home,space);
  // The page bus is told at most once a second: that second is the fake clock's, ticked below.
  t.mock.timers.enable({apis:['setTimeout']});
  let calls=0,active=true,title='Before';
  const check=()=>{if (!active) throw new ActionError('actions.forbidden', 'owner inactive', { text_key: 'common.error.forbidden' });};
  const registration:SyncRegistration={selection:{plugin_uuid:'6af539f5-69ea-4d94-bdf4-599498ac1785',collection_id:'items'},
    title,async refresh(){},async prepare(){},withReplica(){throw new Error('unselected');}};
  const client=new LocalPersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example',registrations:[],
    authority:{signal:new AbortController().signal,assertCurrent:check,async accessToken(){throw new Error('offline');}},
    discover:async()=>{calls++;await Promise.resolve();return [{...registration,title}];}},
    {home,check,available:()=>'',projectJournals:new Set()});
  t.after(()=>client.close());
  const heard:string[]=[];
  t.after(onPlatformChange(home,topic=>heard.push(topic)));
  await Promise.all([client.settingsStatus(),client.settingsStatus()]);
  assert.equal((await client.settingsStatus()).collections[0].title,'Before');
  assert.equal(calls,1);
  title='After';client.notifyLocalChange();
  assert.deepEqual(heard,['sync'],'a change is said to the pages at once');
  assert.equal((await client.settingsStatus()).collections[0].title,'After');
  assert.equal(calls,2);
  // A burst (a transfer reports every chunk) is said at most once a second, the last change always said.
  client.notifyLocalChange();client.notifyLocalChange();
  assert.deepEqual(heard,['sync']);
  t.mock.timers.tick(1000);
  assert.deepEqual(heard,['sync','sync']);
  t.mock.timers.tick(1000);
  assert.deepEqual(heard,['sync','sync'],'quiet once the changes stop');
  active=false;
  await assert.rejects(client.settingsStatus(), { code: "actions.forbidden" });
});

// Merged from tests/sync-visibility-pages.test.ts: protected SQLite key check, SDK document visibility rebuild, and Runtime SQLite zero warm GET opens.
const KEY_UNAVAILABLE = { code: 'storage.local_payload_key_unavailable', text_key: 'workbench.sync-error.key-unavailable' };

test('T6 protected SQLite checks the current key before returning cached rows or totals', t => {
  const home = mkdtempSync(join(tmpdir(), 'protected-sync-page-'));
  const db = new DatabaseSync(join(home, 'owner.db'));
  t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  db.exec(replicaSchemaSql()); initializeReplica(db);
  const secrets = createLazyFileSecretStore(home), keyRef = 'system:test:sync-page';
  const protection = createLocalPayloadProtection({ authorize() {}, scope: 'test project', keyRef, secrets,
    hasProtectedData: () => Boolean(db.prepare('SELECT 1 FROM replica_conflicts LIMIT 1').get()) });
  let revokeAfterRead = false;
  const guarded = { ...protection, accessRevision() {
    const observed = protection.accessRevision!();
    if (revokeAfterRead) secrets.delete(keyRef);
    return observed;
  } };
  const replica = createSqliteReplica(db, { authorize() {}, protection: guarded, read: () => null, apply() { throw Error('conflict'); } });
  for (let i = 0; i < 112; i++) {
    replica.receive({ key: i === 110 ? '\uE000' : i === 111 ? '😀' : String(i), value: i, base: 0, revision: i + 1, operationId: String(i) });
  }
  const cursor = replica.cursor();
  const first = readReplicaConflictPage(replica)!;
  assert.equal(first.decisionCount, 112);
  const original = secrets.get(keyRef)!;
  const fullRead = t.mock.method(replica, 'conflicts', () => { throw Error('unexpected full scan on a warm page'); });
  const tail = readReplicaConflictPage(replica, first.nextConflict!)!.conflicts;
  assert.equal(tail.length, 12);
  assert.deepEqual(tail.slice(-2).map(row => row.key), ['😀', '\uE000']);
  secrets.delete(keyRef);
  assert.throws(() => readReplicaConflictPage(replica, first.nextConflict!), KEY_UNAVAILABLE);
  assert.throws(() => readReplicaConflictPage(replica), KEY_UNAVAILABLE);
  assert.equal(replica.cursor(), cursor);
  secrets.put(keyRef, original);
  assert.equal(readReplicaConflictPage(replica, first.nextConflict!)!.decisionCount, 112);
  revokeAfterRead = true;
  assert.throws(() => readReplicaConflictPage(replica, first.nextConflict!), KEY_UNAVAILABLE);
  assert.equal(fullRead.mock.callCount(), 0);
});

test('T6 an SDK document rebuilds only on data or visibility changes, including value-only revocation', t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-document-scope-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let permissions = 0, checks = 0;
  const document = createSyncDocument({ spaceId: 'personal', authorize() {}, visibilityRevision: () => String(permissions),
    storage: createAtomicFileDocument(join(home, 'items.json'), () => {}), initial: () => ({}), validate: () => ({}),
    observe: () => new Map(), read: () => null, apply() { throw Error('conflict'); },
    authorizeKey(_data, _key, value) {
      checks++;
      if (permissions && value === 'hidden') throw Object.assign(Error('revoked'), { kind: 'forbidden' });
    } });
  for (let i = 0; i < 209; i++) document.replica.receive({
    key: String(i).padStart(3, '0'), operationId: String(i), revision: i + 1, base: 0, value: i % 4 ? 'public' : 'hidden',
  });
  const cursor = document.replica.cursor(), initial = readReplicaConflictPage(document.replica)!;
  assert.equal(initial.decisionCount, 209);
  checks = 0;
  assert.equal(readReplicaConflictPage(document.replica, initial.nextConflict!)!.conflicts.length, 100);
  assert.equal(checks, 0);
  permissions++;
  const fresh = readReplicaConflictPage(document.replica, initial.nextConflict!)!;
  const remaining = readReplicaConflictPage(document.replica, fresh.nextConflict!)!;
  assert.equal(document.replica.cursor(), cursor);
  assert.equal(fresh.restarted, true);
  assert.deepEqual([fresh.decisionCount, fresh.waitingCount, fresh.conflicts.length, remaining.conflicts.length, remaining.nextConflict], [156, 0, 100, 56, null]);
  assert.ok([...fresh.conflicts, ...remaining.conflicts].every(row => Number(row.key) % 4));
});

test('T6 versioned Runtime SQLite owner renews visibility without a journal write or a warm GET database open', async t => {
  const { stdout } = await promisify(execFile)(process.execPath, ['tests/fixtures/sync-visibility-poll.mjs']);
  const row = JSON.parse(stdout);
  assert.deepEqual(row.opens, [0, 0]);
  assert.deepEqual(row.counts, [220, 165]);
  assert.equal(row.fullReadsOnWarmPages, 0);
  t.diagnostic(stdout.trim());
});
