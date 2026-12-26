import { requestsOver } from "./fixtures/plugin-requests.js";
import { syncRefusal } from './fixtures/sync-refusal.js';
import {openDatasetStore, openFormStore, openLingguangStore, openPptStore, ownerSyncFixture} from "./fixtures/plugin-sync-stores.js";
import {partitionLibraryFile} from "./fixtures/plugin-home-stores.js";
interface TestEnvelope {spaceId:string;record:Record<string,unknown>;children:Record<string,Record<string,unknown>[]>}
import type {TestContext} from "node:test";
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { type AggregateReplicaContext } from '@molis-ai/molis-work-module-sync-replication';
import type {SyncEvent,SyncReplicaAdapter} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {FormStore} from '@molis-ai/molis-work-plugin-form';
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_PLUGIN_ID } from "@molis-ai/molis-work-plugin-form";
import { createPptPlugin, PPT_DATABASE, PPT_PLUGIN_ID, PptStore } from "@molis-ai/molis-work-plugin-ppt";




function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'plugin-replication-')),homes=[join(root,'a'),join(root,'b')];
  const space=personalStorageSpace('http://127.0.0.1:8787','work','alice');homes.forEach(h=>ensureStorageSpace(h,space));
  let active=true,enabled=true,ready=true,revision=0;
  const context:AggregateReplicaContext={spaceId:space.spaceId,authorize(){if(!active)throw new Error('REVOKED');},canUploadProject:p=>enabled&&p==='project',project(p){assert.equal(p,'project');return {title:'测试项目'};},hasArtifact:()=>ready};
  const stores:{close():void}[]=[];
  // The one partition both devices sync: each library is that partition's own (U2).
  const open=<S extends {close():void}>(factory:(home:string,partition:string)=>S,i:number):S=>{const s=factory(homes[i]!,'project');stores.push(s);return s;};
  const events:SyncEvent[]=[];
  function send(a:SyncReplicaAdapter,b:SyncReplicaAdapter){for(let i=0;i<40;i++){const m=a.next();if(!m)return;const e={...m,revision:++revision};events.push(e);a.receive(e);b.receive(e);}throw new Error('replication echo');}
  t.after(()=>{stores.forEach(s=>s.close());rmSync(root,{recursive:true,force:true});});
  return {homes,space,context,open,send,events,nextRevision:()=>++revision,disable:()=>enabled=false,revoke:()=>active=false,ready:(v:boolean)=>ready=v};
}

test('Form transfers captured questions, idempotent submissions and tombstones; a stale editor save merges into remote writes',t=>{
  const f=fixture(t),a=f.open(openFormStore,0),b=f.open(openFormStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const form=a.create({title:'调查'}), extra='q'.repeat(81);
  const edited=a.update(form.id,{questions:[{id:'q',title:'意见',type:'text',required:true}]});
  a.publish(form.id);const answer=a.submit(form.id,{q:'你好'},{requestId:'request-1'});
  f.send(ra,rb);const saved=b.get(form.id);assert.equal(saved.title,'调查');assert.deepEqual(b.listSubmissions(form.id),a.listSubmissions(form.id));
  assert.equal(b.submit(form.id,{q:'你好'},{requestId:'request-1'}).id,answer.id);
  a.update(form.id,{title:'调查修订',questions:[...edited.questions,{id:extra,title:'补充',type:'text',required:false}]});f.send(ra,rb);assert.ok(b.get(form.id).version>saved.version);
  // A save from an editor that read before the synced write lands on it (decision 70): the question added on the other device stays,
  // and the stamped questions pass the other side's sync check.
  const merged=b.update(form.id,{title:'过期写入',questions:saved.questions,read_version:saved.version,edited:[]});
  assert.deepEqual([merged.title,merged.questions.map(q=>q.id)],['过期写入',['q',extra]]);
  f.send(rb,ra);assert.deepEqual(a.get(form.id).questions,merged.questions);
  a.delete(form.id);f.send(ra,rb);assert.throws(()=>b.get(form.id),{code:"form.not_found",text_key:"form.error.not-found"});
  assert.ok(edited.questions.length===1);
});

test('Form SQL writers share the durable sync journal across connections and restart',t=>{
  const f=fixture(t),a=f.open(openFormStore,0),b=f.open(openFormStore,1);
  const writer=f.open(home=>new DatabaseSync(partitionLibraryFile(home,'project', FORM_PLUGIN_ID)),0);
  const store=new FormStore({ requests: requestsOver(writer),
    get:(sql,params=[])=>writer.prepare(sql).get(...params),
    all:(sql,params=[])=>writer.prepare(sql).all(...params),
    run:(sql,params=[])=>writer.prepare(sql).run(...params),
  },'project');
  const form=store.create({title:'Runtime 写入'});
  store.update(form.id,{questions:[{id:'q',title:'反馈',type:'text'}]});
  store.publish(form.id);
  store.submit(form.id,{q:'另一连接写入的答卷'},{requestId:'runtime-answer'});
  const reopened=f.open(openFormStore,0);
  f.send(reopened.replica(f.context),b.replica(f.context));
  assert.equal(b.get(form.id).title,'Runtime 写入');
  assert.equal(b.listSubmissions(form.id)[0]?.answers.q,'另一连接写入的答卷');
  store.delete(form.id);
  f.send(a.replica(f.context),b.replica(f.context));
  assert.throws(()=>b.get(form.id),{code:'form.not_found'});
  assert.equal(b.replica(f.context).next(),null);
});

test('Dataset transfers saved immutable snapshots and permits owner rollback on another device',t=>{
  const f=fixture(t),a=f.open(openDatasetStore,0),b=f.open(openDatasetStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const d=a.create({title:'预算'});a.importCsv(d.id,'项目,金额\n设计,100\n开发,200');const version=a.saveVersion(d.id,'原始版本');a.update(d.id,{title:'最新预算'});
  f.send(ra,rb);assert.deepEqual(b.versionPage(d.id, {}).items,a.versionPage(d.id, {}).items);assert.deepEqual(b.get(d.id).rows,a.get(d.id).rows);
  b.rollback(d.id,version.id);assert.equal(b.get(d.id).title,'预算');f.send(rb,ra);assert.equal(a.get(d.id).title,'预算');
});

test('PPT preserves slides, notes and colors; both sides survive conflicts and restart',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const d=a.create({title:'方案'});a.update(d.id,{color_primary:'#123456',slides:[{id:'slide',title:'首页',bullets:['内容'],notes:'讲者备注'}]});f.send(ra,rb);
  assert.deepEqual(b.get(d.id).slides,a.get(d.id).slides);assert.equal(b.get(d.id).color_primary,'#123456');
  a.update(d.id,{title:'设备 A'});b.update(d.id,{title:'设备 B'});f.send(ra,rb);
  assert.equal(rb.counts().conflicts,1);assert.equal(b.get(d.id).title,'设备 B');
  const again=f.open(openPptStore,1).replica(f.context);assert.equal(again.counts().conflicts,1);again.resolve(again.conflicts()[0]!.key,'remote');assert.equal(b.get(d.id).title,'设备 A');assert.equal(again.next(),null);
  const db=new DatabaseSync(partitionLibraryFile(f.homes[1]!,'project', PPT_PLUGIN_ID));try{const backup=db.prepare('SELECT local_json FROM '+b.namespace+'_replica_resolutions').get()!;assert.match(String(backup.local_json),/设备 B/);}finally{db.close();}
});

test('Lingguang restores completed conversation turns, ordering and workflow idempotency without generating replies',t=>{
  const f=fixture(t),a=f.open(openLingguangStore,0),b=f.open(openLingguangStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const spark=a.create({title:'点子',body:'原文',request_id:'delivery-1'});const opened=a.openConversation([spark.id]);
  a.addReply(opened.conversation.id,'怎么做','完成的回复');f.send(ra,rb);
  assert.deepEqual(b.conversation(opened.conversation.id).messages,a.conversation(opened.conversation.id).messages);
  assert.equal(b.create({title:'点子',body:'原文',request_id:'delivery-1'}).id,spark.id);
  a.update(spark.id,{body:'新原文'});f.send(ra,rb);assert.equal(b.update(spark.id,{body:'旧输入'}).body,'旧输入');f.send(rb,ra);
  a.discard([spark.id]);f.send(ra,rb);assert.equal(b.get(spark.id).status,'discarded');assert.equal(rb.next(),null);
});

test("PPT sync delivers slides and colors independently of fixed versions", t => {
  const f = fixture(t), a = f.open(openPptStore, 0), b = f.open(openPptStore, 1);
  const ra = a.replica(f.context), rb = b.replica(f.context);
  const { id } = a.create({ title: "稿件" });
  const edited = a.update(id, { slides: [{ title: "计划", notes: "讲者备注", bullets: ["一", "二"] }], color_primary: "#abc123" });
  f.ready(false);
  f.send(ra, rb);
  assert.deepEqual(rb.conflicts(), []);
  assert.deepEqual(b.get(id).slides, edited.slides);
  assert.equal(b.get(id).color_primary, "#abc123");
  b.update(id, { title: "新标题" });
  f.send(rb, ra);
  assert.equal(a.get(id).title, "新标题");
});

test('Invalid fields, wrong space, cross-project collisions and oversized payloads do not partially apply',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const p=a.create({title:'safe'});f.send(ra,rb);const source=f.events[0]!;
  for(const change of [(v:TestEnvelope)=>v.spaceId='other',(v:TestEnvelope)=>v.record.slides_json='[]',(v:TestEnvelope)=>v.record.title='x'.repeat(600000)]){
    const v=structuredClone(source.value) as TestEnvelope;change(v);rb.receive({...source,operationId:crypto.randomUUID(),value:v,revision:f.nextRevision()});assert.equal(b.get(p.id).title,'safe');assert.equal(rb.counts().conflicts,1);
  }
  assert.throws(()=>b.replica({...f.context,spaceId:'other'}),/空间/);
  // The library is one partition's: once bound to another, an asset keyed to this one is refused before anything is written.
  const conflicted=rb.conflicts()[0]!.key;
  const db=new DatabaseSync(partitionLibraryFile(f.homes[1]!,'project', PPT_PLUGIN_ID));try{// One journal per collection: the plugin's own and the platform's for its fixed versions.
    for(const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'sync\\_%\\_context' ESCAPE '\\'").all() as {name:string}[])db.prepare(`UPDATE ${name} SET project_id='another-project' WHERE id=1`).run();}finally{db.close();}
  assert.throws(()=>rb.resolve(conflicted,'remote'),syncRefusal('sync.asset_partition_mismatch'));
});

// Decision 105: a device on an older version keeps what a newer one added and sends it back; what its copy lacks keeps this device's value.
// Copies here go through JSON as they do on the wire, so a key named __proto__ arrives as an ordinary own key.
const wire=(value:unknown)=>JSON.parse(JSON.stringify(value)) as TestEnvelope&Record<string,unknown>;
const libraryCount=(file:string,sql:string)=>{const db=new DatabaseSync(file);try{return Number((db.prepare(sql).get() as {n:number}).n);}finally{db.close();}};

test('SLIM-08 decision 105: fields this version does not know stay out of the library, survive edits and held conflicts, and go back as they came',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const hostile='a";DROP TABLE presentations;--',long='k'.repeat(100000);
  const unknown=(value:unknown)=>{const v=wire(value),record=JSON.stringify(v.record).slice(1);
    return JSON.parse(JSON.stringify({extra:{from:'newer'},...v,record:'@'}).replace('"record":"@"',`"record":{"secret":"oops","__proto__":{"polluted":true},${JSON.stringify(hostile)}:"quoted",${JSON.stringify(long)}:"long",${record}`)) as TestEnvelope&Record<string,unknown>;};
  const carried=(value:unknown)=>{const v=wire(value),r=v.record;return [v.extra,r.secret,Object.getOwnPropertyDescriptor(r,'__proto__')?.value,r[hostile],r[long]];};
  const p=a.create({title:'fresh'}),m=ra.next()!,revision=f.nextRevision();ra.receive({...m,revision});rb.receive({...m,revision,value:unknown(m.value)});
  assert.equal(rb.counts().conflicts,0);assert.equal(b.get(p.id).title,'fresh');
  const file=partitionLibraryFile(f.homes[1]!,'project',PPT_PLUGIN_ID);
  const db=new DatabaseSync(file);try{const columns=(db.prepare('PRAGMA table_info(presentations)').all() as {name:string}[]).map(c=>c.name);assert.ok(columns.includes('title'));assert.ok(!columns.some(c=>['secret','__proto__',hostile].includes(c)),'what it has no column for never becomes a column');}finally{db.close();}
  assert.equal(({} as Record<string,unknown>).polluted,undefined,'a key named __proto__ stays data, never a prototype');
  b.update(p.id,{title:'本机改动'});const up=rb.next()!;rb.receive({...up,revision:f.nextRevision()});
  assert.deepEqual(carried(up.value),[{from:'newer'},'oops',{polluted:true},'quoted','long'],'what this version does not know goes back as it came');
  assert.equal(wire(up.value).record.title,'本机改动','the fields this version declares are this device\'s');
  // A held copy keeps its own fields; choosing it applies them.
  const held={...up,operationId:crypto.randomUUID(),revision:f.nextRevision(),value:wire(up.value)};held.value.record.title='远端改动';held.value.record.secret='remote';
  a.update(p.id,{title:'设备 A'});ra.receive(held);assert.equal(ra.counts().conflicts,1);
  ra.resolve(ra.conflicts()[0]!.key,'remote');assert.equal(a.get(p.id).title,'远端改动');
  a.update(p.id,{title:'设备 A 再改'});const after=ra.next()!;assert.deepEqual(carried(after.value),[{from:'newer'},'remote',{polluted:true},'quoted','long']);
  // Deleted on either side, the kept fields go with the record.
  const kept=(home:number,namespace:string)=>libraryCount(partitionLibraryFile(f.homes[home]!,'project',PPT_PLUGIN_ID),`SELECT COUNT(*) AS n FROM ${namespace}_replica_extras`);
  assert.deepEqual([kept(0,a.namespace),kept(1,b.namespace)],[1,1]);
  ra.receive({...after,revision:f.nextRevision()});a.delete(p.id);const gone=ra.next()!;assert.equal(gone.value,null);
  const deletion={...gone,revision:f.nextRevision()};ra.receive(deletion);assert.equal(kept(0,a.namespace),0,'this device\'s accepted deletion');
  rb.receive(deletion);assert.equal(kept(1,b.namespace),0,'another device\'s deletion');
});

test('Decision 105: a copy lacking declared fields keeps this device\'s values; a new record takes column defaults, and one without a required field waits as a conflict',t=>{
  const f = fixture(t), a = f.open(openPptStore, 0), ra = a.replica(f.context);
  // Simulate a newer PPT receiver with a declared default. The current deck no longer has any defaulted publication columns.
  const plugin = createPptPlugin();
  const schema = PPT_DATABASE.schema.replace("color_primary TEXT NOT NULL", "color_primary TEXT NOT NULL DEFAULT '#123456'");
  const receiver = ownerSyncFixture(f.homes[1]!, { ...plugin, manifest: { ...plugin.manifest, databases: { partition: { ...PPT_DATABASE, schema } } } }, "project");
  t.after(() => receiver.close());
  const b = new PptStore(receiver.sql, "project"), rb = receiver.replica(f.context);
  const p=a.create({title:'方案'});a.update(p.id,{description:'两台都有的说明'});f.send(ra,rb);
  a.update(p.id,{title:'新标题'});const m=ra.next()!,older=wire(m.value);delete older.record.description;delete older.record.color_primary;
  const revision=f.nextRevision();ra.receive({...m,revision});rb.receive({...m,revision,value:older});
  assert.deepEqual(rb.conflicts().map(c=>c.reason),[]);assert.deepEqual([b.get(p.id).title,b.get(p.id).description],['新标题','两台都有的说明']);
  // A record this device has never seen: columns with a default take it.
  const q=a.create({title:'新稿'}),n=ra.next()!,fresh=wire(n.value);delete fresh.record.color_primary;
  const second=f.nextRevision();ra.receive({...n,revision:second});rb.receive({...n,revision:second,value:fresh});
  assert.equal(rb.counts().conflicts,0);assert.equal(b.get(q.id).color_primary,"#123456");
  // `description` is NOT NULL without a default: such a record is held, nothing of it written, and the full copy settles it.
  const r=a.create({title:'第三稿'});a.update(r.id,{description:'说明'});const o=ra.next()!,lacking=wire(o.value);delete lacking.record.description;
  const third=f.nextRevision();ra.receive({...o,revision:third});rb.receive({...o,revision:third,value:lacking});
  assert.equal(rb.counts().conflicts,1);assert.throws(()=>b.get(r.id),{code:"ppt.not_found",text_key:"ppt.error.not-found"});
  // A later full copy takes the held one's place; choosing it writes the record.
  rb.receive({...o,operationId:crypto.randomUUID(),revision:f.nextRevision()});assert.equal(rb.counts().conflicts,1);
  rb.resolve(rb.conflicts()[0]!.key,'remote');assert.equal(rb.counts().conflicts,0);
  assert.equal(b.get(r.id).description,'说明');
});

test('Decision 105: child rows and child tables this version does not know make the round trip; a child this device deleted takes its fields with it',t=>{
  const f=fixture(t),a=f.open(openDatasetStore,0),b=f.open(openDatasetStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const d=a.create({title:'预算'});a.importCsv(d.id,'项目,金额\n设计,100');a.saveVersion(d.id,'第一版');a.saveVersion(d.id,'第二版');
  const m=ra.next()!,newer=wire(m.value),versions=newer.children.dataset_versions!;
  versions[0]!.reviewer='alice';versions[1]!.reviewer='bob';newer.children.comments=[{id:'c1',dataset_id:d.id,text:'看过了'}];
  const revision=f.nextRevision();ra.receive({...m,revision});rb.receive({...m,revision,value:newer});
  assert.equal(rb.counts().conflicts,0);assert.equal(b.versionPage(d.id, {}).items.length,2);
  const file=partitionLibraryFile(f.homes[1]!,'project',DATASET_PLUGIN_ID);
  assert.equal(libraryCount(file,"SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='comments'"),0,'an unknown child table is never created');
  b.update(d.id,{title:'预算修订'});const up=wire(rb.next()!.value);
  assert.deepEqual(up.children.dataset_versions!.map(v=>v.reviewer),['alice','bob']);assert.deepEqual(up.children.comments,[{id:'c1',dataset_id:d.id,text:'看过了'}]);
  rb.receive({...rb.next()!,revision:f.nextRevision()});
  // This device removes the first saved version: its kept field does not come back, the other's does.
  const db=new DatabaseSync(file);try{db.prepare('DELETE FROM dataset_versions WHERE id=?').run(String(versions[0]!.id));}finally{db.close();}
  b.update(d.id,{title:'预算再修订'});const next=wire(rb.next()!.value);
  assert.deepEqual(next.children.dataset_versions!.map(v=>[v.id,v.reviewer]),[[versions[1]!.id,'bob']]);assert.doesNotMatch(JSON.stringify(next),/alice/);
});

// Decision 70 / SLIM-20: hardcoded client-side 100 MB caps are retired (sync server enforces dynamic account quota);
// unknown Decision 105 fields exceeding the retired 100 MB limit replicate without a hardcoded client byte refusal.
test('Decision 105 / SLIM-20: unknown fields replicate without a hardcoded client 100 MB cap',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const p=a.create({title:'safe'});f.send(ra,rb);a.update(p.id,{title:'改动'});const m=ra.next()!,big=wire(m.value);
  big.extra='x'.repeat(100_000_001);
  rb.receive({...m,operationId:crypto.randomUUID(),value:big,revision:f.nextRevision()});
  assert.equal(rb.counts().conflicts,0);assert.equal(b.get(p.id).title,'改动');
});

test('Disabled project and revoked account never yield queued uploads; local Home is not admitted',t=>{
  const f=fixture(t),a=f.open(openPptStore,0);a.create({});const r=a.replica(f.context);f.disable();assert.equal(r.next(),null);f.revoke();assert.throws(()=>r.next(),/REVOKED/);
  const local=join(f.homes[0]!,'local');const s=f.open(()=>openPptStore(local, 'project'),0);assert.throws(()=>s.replica(f.context),/空间/);
});

test('Lingguang waits for missing sparks before restoring a conversation',t=>{
  const f=fixture(t),a=f.open(openLingguangStore,0),b=f.open(openLingguangStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const spark=a.create({title:'关联想法'}),conversation=a.openConversation([spark.id]);
  const first=ra.next()!;ra.receive({...first,revision:1});const second=ra.next()!;assert.match(second.key,/conversation/);
  rb.receive({...second,revision:1});assert.equal(rb.conflicts()[0]?.waiting,true);assert.throws(()=>b.conversation(conversation.conversation.id),{code:"lingguang.not_found",text_key:"lingguang.error.conversation-not-found"});
  rb.receive({...first,revision:2});rb.retryWaiting!();assert.equal(rb.counts().conflicts,0);assert.equal(b.conversation(conversation.conversation.id).sparks[0]!.id,spark.id);assert.equal(rb.next(),null);
});

test('A lost receipt stays frozen across connections while later local edits remain queued',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const p=a.create({title:'第一版'}),mutation=ra.next()!;
  a.update(p.id,{title:'后来的编辑'});const reopened=f.open(openPptStore,0).replica(f.context);assert.deepEqual(reopened.next(),mutation);
  const receipt={...mutation,revision:f.nextRevision()};reopened.receive(receipt);rb.receive(receipt);assert.equal(b.get(p.id).title,'第一版');
  f.send(reopened,rb);assert.equal(b.get(p.id).title,'后来的编辑');assert.equal(reopened.counts().pending,0);
});

test('Remote deletion and recreation cannot reset a target editor version',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const p=a.create({});f.send(ra,rb);const original=f.events[0]!;
  for(let i=0;i<4;i++){a.update(p.id,{title:'版'+i});f.send(ra,rb);}
  const version=b.get(p.id).version;a.delete(p.id);f.send(ra,rb);rb.receive({...original,operationId:'restore',revision:f.nextRevision()});assert.ok(b.get(p.id).version>version);
  // An editor that read before the deletion saves on top of the recreated record: its version keeps rising, never back to one an editor already read.
  const restored=b.get(p.id).version;assert.ok(b.update(p.id,{title:'过期输入',read_version:version}).version>restored);
});

test('Owner rollback rolls back child and root sync journal entries together',t=>{
  const f=fixture(t),a=f.open(openFormStore,0),b=f.open(openFormStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const form=a.create({});f.send(ra,rb);
  const db=new DatabaseSync(partitionLibraryFile(f.homes[0]!,'project', FORM_PLUGIN_ID));try{db.exec('BEGIN');db.prepare('UPDATE forms SET title=? WHERE id=?').run('never commit',form.id);db.exec('ROLLBACK');}finally{db.close();}
  assert.equal(ra.next(),null);assert.notEqual(a.get(form.id).title,'never commit');
});

test('Dataset snapshots can travel and roll back without waiting for the fixed-version collection', t => {
  const f = fixture(t), a = f.open(openDatasetStore, 0), b = f.open(openDatasetStore, 1);
  const table = a.create({ title: "初稿" });
  const saved = a.saveVersion(table.id, "快照");
  a.update(table.id, { title: "修改稿" });
  f.ready(false);
  f.send(a.replica(f.context), b.replica(f.context));
  assert.equal(b.get(table.id).title, "修改稿");
  assert.deepEqual(b.versionPage(table.id, {}).items, [saved]);
  assert.equal(b.rollback(table.id, saved.id).title, "初稿");
});

test('Form rejects a tampered captured answer and a child ID owned by another form atomically',t=>{
  const f=fixture(t),a=f.open(openFormStore,0),b=f.open(openFormStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const d=a.create({});a.update(d.id,{questions:[{id:'rating',title:'评分',type:'rating',required:true}]});a.submit(d.id,{rating:'5'});f.send(ra,rb);
  const source=f.events[0]!,bad=structuredClone(source.value) as TestEnvelope;bad.children.submissions[0].answers_json=JSON.stringify({rating:'99'});
  rb.receive({...source,operationId:'invalid-answer',value:bad,revision:f.nextRevision()});assert.equal(rb.counts().conflicts,1);assert.equal(b.listSubmissions(d.id)[0]!.answers.rating,'5');
  const other=b.create({}),row=b.submit(other.id,{});const collision=structuredClone(source.value) as TestEnvelope;collision.children.submissions[0].id=row.id;
  rb.receive({...source,operationId:'wrong-child-owner',value:collision,revision:f.nextRevision()});assert.equal(b.listSubmissions(other.id)[0]!.id,row.id);assert.equal(b.listSubmissions(d.id)[0]!.answers.rating,'5');
});

test('Form, Lingguang, Dataset and PPT sync validate limits by Unicode code points and carry a Lingguang body of any length',t=>{
  const f=fixture(t),wide=(n:number)=>'😀'.repeat(n);
  // F-plugins-rest-01: Form has no length bound (B2 F2): an 81-emoji title, 2001-emoji description, 201-emoji question title and 4001-emoji answer sync whole.
  const fa=f.open(openFormStore,0),fb=f.open(openFormStore,1),fra=fa.replica(f.context),frb=fb.replica(f.context);
  const sourceText='2024. 回顾\r\n\r\n- '+wide(3000);
  const form=fa.create({title:wide(81),source_text:sourceText});
  fa.update(form.id,{description:wide(2001),questions:[{id:'q1',title:wide(201),type:'text',required:true}]});
  fa.publish(form.id);
  fa.submit(form.id,{q1:wide(4001)},{requestId:'emoji-answer'});
  f.send(fra,frb);
  assert.equal(frb.counts().conflicts,0);
  assert.equal(fb.get(form.id).title,wide(81));
  assert.equal(fb.get(form.id).description,wide(2001));
  assert.equal(fb.get(form.id).source_text,sourceText);
  assert.equal(fb.get(form.id).questions[0]!.title,wide(201));
  assert.equal(fb.listSubmissions(form.id)[0]!.answers.q1,wide(4001));

  // F-plugins-rest-w2-01 / B2 L1: Lingguang accepts a 50-emoji title and a body past the old 200000 cap (decision 70).
  const la=f.open(openLingguangStore,0),lb=f.open(openLingguangStore,1),lra=la.replica(f.context),lrb=lb.replica(f.context);
  const longBody='长'.repeat(250_000),spark=la.create({title:wide(100),body:longBody});
  f.send(lra,lrb);
  assert.equal(lrb.counts().conflicts,0);
  assert.equal(lb.get(spark.id).title,wide(100));
  assert.equal(lb.get(spark.id).body,longBody);

  // F-plugins-rest-w2-01: Dataset accepts emoji title, column name and snapshot note; no length bound (B2 D2).
  const da=f.open(openDatasetStore,0),db=f.open(openDatasetStore,1),dra=da.replica(f.context),drb=db.replica(f.context);
  const table=da.create({title:wide(50)});
  da.update(table.id,{description:wide(1200),columns:[{id:'c1',name:wide(50),type:'text'}]});
  da.saveVersion(table.id,wide(50));
  f.send(dra,drb);
  assert.equal(drb.counts().conflicts,0);
  assert.equal(db.get(table.id).title,wide(50));
  assert.equal(db.get(table.id).columns[0]!.name,wide(50));
  assert.equal(db.versionPage(table.id, {}).items[0]!.note,wide(50));

  // F-plugins-rest-w2-01: PPT accepts 50-emoji deck/slide titles, 120-emoji bullet and 1500-emoji notes.
  const pa=f.open(openPptStore,0),pb=f.open(openPptStore,1),pra=pa.replica(f.context),prb=pb.replica(f.context);
  const deck=pa.create({title:wide(50)});
  pa.update(deck.id,{description:wide(1200),slides:[{id:'s1',title:wide(50),bullets:[wide(120)],notes:wide(1500)}]});
  f.send(pra,prb);
  assert.equal(prb.counts().conflicts,0);
  assert.equal(pb.get(deck.id).title,wide(50));
  assert.equal(pb.get(deck.id).slides[0]!.bullets[0],wide(120));
  assert.equal(pb.get(deck.id).slides[0]!.notes,wide(1500));
});

test('Decision 105: PPT slides_json and Lingguang envelope, record, children and source_json keep unknown extra fields across round-trip and held conflicts',t=>{
  const f=fixture(t);
  // PPT: unknown field inside slides_json survives replication and local title edit without rejection.
  const pa=f.open(openPptStore,0),pb=f.open(openPptStore,1),pra=pa.replica(f.context),prb=pb.replica(f.context);
  const deck=pa.create({title:'PPT v1'});
  const pm=pra.next()!,pptWire=wire(pm.value);
  const slides=JSON.parse(String(pptWire.record.slides_json)) as Record<string,unknown>[];
  slides[0]!.future_layout='split';
  pptWire.record.slides_json=JSON.stringify(slides);
  const rev1=f.nextRevision();pra.receive({...pm,revision:rev1});prb.receive({...pm,revision:rev1,value:pptWire});
  assert.deepEqual(prb.conflicts(),[]);
  pb.update(deck.id,{title:'PPT B'});
  const pptUp=wire(prb.next()!.value);
  assert.equal((JSON.parse(String(pptUp.record.slides_json)) as Record<string,unknown>[])[0]!.future_layout,'split');

  // Lingguang: unknown fields on envelope, project, record, child row, child table and source_json survive round-trip and held conflict.
  const la=f.open(openLingguangStore,0),lb=f.open(openLingguangStore,1),lra=la.replica(f.context),lrb=lb.replica(f.context);
  const spark=la.create({title:'Spark',body:'Body',request_id:'req-1',source:{kind:'page',id:'p-1',title:'Page'}});
  const lm=lra.next()!,lgWire=wire(lm.value);
  lgWire.envelope_tag='lg-v2';
  (lgWire as unknown as {project:Record<string,unknown>}).project.project_tag='lg-proj';
  lgWire.record.future_mood='bright';
  const sourceJson=JSON.parse(String(lgWire.record.source_json)) as Record<string,unknown>;
  sourceJson.future_origin='clipper';
  lgWire.record.source_json=JSON.stringify(sourceJson);
  lgWire.children.spark_requests![0]!.request_meta='kept';
  lgWire.children.spark_annotations=[{id:'a1',spark_id:spark.id,note:'future'}];
  const rev2=f.nextRevision();lra.receive({...lm,revision:rev2});lrb.receive({...lm,revision:rev2,value:lgWire});
  assert.deepEqual(lrb.conflicts(),[]);
  lb.update(spark.id,{body:'Body B'});
  const lgUp=wire(lrb.next()!.value);
  assert.equal(lgUp.envelope_tag,'lg-v2');
  assert.equal((lgUp as unknown as {project:Record<string,unknown>}).project.project_tag,'lg-proj');
  assert.equal(lgUp.record.future_mood,'bright');
  assert.equal((JSON.parse(String(lgUp.record.source_json)) as Record<string,unknown>).future_origin,'clipper');
  assert.equal(lgUp.children.spark_requests![0]!.request_meta,'kept');
  assert.deepEqual(lgUp.children.spark_annotations,[{id:'a1',spark_id:spark.id,note:'future'}]);

  la.update(spark.id,{body:'Body A conflict'});
  const lgConflict=wire(lgUp);
  lgConflict.record.body='Remote wins';
  lgConflict.record.future_mood='resolved';
  lra.receive({...lm,operationId:crypto.randomUUID(),revision:f.nextRevision(),value:lgConflict});
  assert.equal(lra.counts().conflicts,1);
  lra.resolve(lra.conflicts()[0]!.key,'remote');
  la.update(spark.id,{body:'Body A again'});
  const lgAfter=wire(lra.next()!.value);
  assert.equal(lgAfter.record.future_mood,'resolved');
  assert.equal(lgAfter.envelope_tag,'lg-v2');
  assert.deepEqual(lgAfter.children.spark_annotations,[{id:'a1',spark_id:spark.id,note:'future'}]);
});
