import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSyncDocument, createSyncConflictState } from '@molis-ai/molis-work-plugin-sdk';
import { createAtomicFileDocument, createSqliteReplica, initializeReplica, namespacedReplicaDatabase, readReplicaConflictPage, replicaSchemaSql, type ReplicaConflictCursor, type ReplicaDatabase } from '@molis-ai/molis-work-storage';
import {PersonalSync, syncNamespace, partitionedReplica, type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';

test('sync status lists unselected collections without reading their business adapter', t => {
  const home=mkdtempSync(join(tmpdir(),'sync-status-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example','test','alice');
  ensureStorageSpace(home,space);
  let reads=0;
  const registration:SyncRegistration={selection:{plugin_id:'6af539f5-69ea-4d94-bdf4-599498ac1785',publisher_id:'example',publisher_signature:'sig',collection_id:'items',schema_version:1},title:'Items',async refresh(){},async prepare(){},withReplica(){reads++;throw new Error('unselected');}};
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
  const selection = {plugin_id:'6af539f5-69ea-4d94-bdf4-599498ac1785',publisher_id:'example',publisher_signature:'sig',collection_id:'items',schema_version:1};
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
      promote = last.conflicts[0]!.key;
      replica.receive({key: promote, operationId: 'new:'+ ++revision, base:0, revision, value:'updated'});
      const moved = client.listConflicts(namespace, first.nextConflict);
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
  const selection = {plugin_id:'6af539f5-69ea-4d94-bdf4-599498ac1785',publisher_id:'example',publisher_signature:'sig',collection_id:'items',schema_version:1};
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
