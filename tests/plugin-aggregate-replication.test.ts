import {openDatasetStore, openFormStore, openLingguangStore, openPptStore} from "./fixtures/plugin-sync-stores.js";
import {partitionLibraryFile} from "./fixtures/plugin-home-stores.js";
interface TestEnvelope {spaceId:string;record:Record<string,unknown>;children:Record<string,Record<string,unknown>[]>}
import type {TestContext} from "node:test";
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {ensureStorageSpace,personalStorageSpace,type AggregateReplicaContext} from '@molis-ai/molis-work-storage';
import type {SyncEvent,SyncReplicaAdapter} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {FormStore} from '@molis-ai/molis-work-plugin-form';
import { DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_PLUGIN_ID } from "@molis-ai/molis-work-plugin-form";
import { PPT_PLUGIN_ID } from "@molis-ai/molis-work-plugin-ppt";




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
  const form=a.create({title:'调查'});
  const edited=a.update(form.id,{questions:[{id:'q',title:'意见',type:'text',required:true}]});
  a.publish(form.id);const answer=a.submit(form.id,{q:'你好'},{requestId:'request-1'});
  f.send(ra,rb);const saved=b.get(form.id);assert.equal(saved.title,'调查');assert.deepEqual(b.listSubmissions(form.id),a.listSubmissions(form.id));
  assert.equal(b.submit(form.id,{q:'你好'},{requestId:'request-1'}).id,answer.id);
  a.update(form.id,{title:'调查修订',questions:[...edited.questions,{id:'q2',title:'补充',type:'text',required:false}]});f.send(ra,rb);assert.ok(b.get(form.id).version>saved.version);
  // A save from an editor that read before the synced write lands on it (decision 70): the question added on the other device stays,
  // and the stamped questions pass the other side's sync check.
  const merged=b.update(form.id,{title:'过期写入',questions:saved.questions,read_version:saved.version,edited:[]});
  assert.deepEqual([merged.title,merged.questions.map(q=>q.id)],['过期写入',['q','q2']]);
  f.send(rb,ra);assert.deepEqual(a.get(form.id).questions,merged.questions);
  a.delete(form.id);f.send(ra,rb);assert.throws(()=>b.get(form.id),/找不到/);
  assert.ok(edited.questions.length===1);
});

test('Form SQL writers share the durable sync journal across connections and restart',t=>{
  const f=fixture(t),a=f.open(openFormStore,0),b=f.open(openFormStore,1);
  const writer=f.open(home=>new DatabaseSync(partitionLibraryFile(home,'project', FORM_PLUGIN_ID)),0);
  const store=new FormStore({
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
  f.send(ra,rb);assert.deepEqual(b.listVersions(d.id),a.listVersions(d.id));assert.deepEqual(b.get(d.id).rows,a.get(d.id).rows);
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
  a.addReply(opened.conversation.id,'怎么做','完成的回复',opened);f.send(ra,rb);
  assert.deepEqual(b.conversation(opened.conversation.id).messages,a.conversation(opened.conversation.id).messages);
  assert.equal(b.create({title:'点子',body:'原文',request_id:'delivery-1'}).id,spark.id);
  const stale=b.get(spark.id);a.update(spark.id,{body:'新原文'});f.send(ra,rb);assert.throws(()=>b.update(spark.id,{body:'旧输入',expected_updated_at:stale.updated_at}),/修改/);
  a.discard([spark.id]);f.send(ra,rb);assert.equal(b.get(spark.id).status,'discarded');assert.equal(rb.next(),null);
});

function storedPublication(file: string, table: "datasets" | "presentations", id: string, value: { revision: number } | { artifact: string }): void {
  const db = new DatabaseSync(file);
  try {
    if ("revision" in value) {
      // Original disk state retained by a build interrupted between its separate writes.
      db.prepare(`UPDATE ${table} SET publication_pending_json=? WHERE id=?`).run(JSON.stringify({ version: 1, source_version: value.revision, actor_id: "alice" }), id);
    } else {
      db.prepare(`UPDATE ${table} SET publication_pending_json=NULL, artifact_id=?, artifact_version=1, version=version+1 WHERE id=?`).run(value.artifact, id);
    }
  } finally { db.close(); }
}

test('Publication is never transferred or overwritten, and missing fixed artifacts wait then retry',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const p=a.create({});
  storedPublication(partitionLibraryFile(f.homes[0]!,'project', PPT_PLUGIN_ID), 'presentations', p.id, { revision: p.version });assert.throws(()=>ra.next(),/发布/);
  storedPublication(partitionLibraryFile(f.homes[0]!,'project', PPT_PLUGIN_ID), 'presentations', p.id, { artifact: 'ppt-'+p.id });f.ready(false);f.send(ra,rb);assert.equal(rb.conflicts()[0]?.waiting,true);assert.throws(()=>b.get(p.id),/找不到/);
  f.ready(true);rb.retryWaiting!();assert.equal(b.get(p.id).artifact_version,1);assert.equal(rb.counts().conflicts,0);
  storedPublication(partitionLibraryFile(f.homes[1]!,'project', PPT_PLUGIN_ID), 'presentations', p.id, { revision: b.get(p.id).version });a.update(p.id,{title:'远端改动'});f.send(ra,rb);assert.equal(rb.counts().conflicts,1);assert.throws(()=>rb.resolve(rb.conflicts()[0]!.key,'remote'),/发布/);assert.ok(b.get(p.id).publication_pending);
});

test('Invalid fields, wrong space, cross-project collisions and oversized payloads do not partially apply',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const p=a.create({title:'safe'});f.send(ra,rb);const source=f.events[0]!;
  for(const change of [(v:TestEnvelope)=>v.spaceId='other',(v:TestEnvelope)=>v.record.slides_json='[]',(v:TestEnvelope)=>v.record.title='x'.repeat(600000)]){
    const v=structuredClone(source.value);change(v);rb.receive({...source,operationId:crypto.randomUUID(),value:v,revision:f.nextRevision()});assert.equal(b.get(p.id).title,'safe');assert.equal(rb.counts().conflicts,1);
  }
  assert.throws(()=>b.replica({...f.context,spaceId:'other'}),/空间/);
  // The library is one partition's: once bound to another, an asset keyed to this one is refused before anything is written.
  const conflicted=rb.conflicts()[0]!.key;
  const db=new DatabaseSync(partitionLibraryFile(f.homes[1]!,'project', PPT_PLUGIN_ID));try{const context=(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'sync\\_%\\_context' ESCAPE '\\'").get() as {name:string}).name;db.prepare(`UPDATE ${context} SET project_id='another-project' WHERE id=1`).run();}finally{db.close();}
  assert.throws(()=>rb.resolve(conflicted,'remote'),/其他分区/);
});

test('SLIM-08: fields this version does not know are ignored on apply, kept out of the library, uploads and held conflicts',t=>{
  const f=fixture(t),a=f.open(openPptStore,0),b=f.open(openPptStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const unknown=(value:unknown)=>{const v=structuredClone(value) as TestEnvelope&{extra?:unknown};v.record.secret='oops';v.extra={from:'newer'};return v;};
  const p=a.create({title:'fresh'}),m=ra.next()!,revision=f.nextRevision();ra.receive({...m,revision});rb.receive({...m,revision,value:unknown(m.value)});
  assert.equal(rb.counts().conflicts,0);assert.equal(b.get(p.id).title,'fresh');
  const db=new DatabaseSync(partitionLibraryFile(f.homes[1]!,'project', PPT_PLUGIN_ID));try{const columns=(db.prepare('PRAGMA table_info(presentations)').all() as {name:string}[]).map(c=>c.name);assert.ok(columns.includes('title'));assert.ok(!columns.includes('secret'));}finally{db.close();}
  b.update(p.id,{title:'本机改动'});const up=rb.next()!;assert.doesNotMatch(JSON.stringify(up.value),/secret|oops|newer/);
  const held={...up,operationId:crypto.randomUUID(),revision:f.nextRevision(),value:unknown(structuredClone(up.value))};(held.value as TestEnvelope).record.title='远端改动';
  a.update(p.id,{title:'设备 A'});ra.receive(held);assert.equal(ra.counts().conflicts,1);
  const stored=(sql:string)=>{const db=new DatabaseSync(partitionLibraryFile(f.homes[0]!,'project', PPT_PLUGIN_ID));try{return JSON.stringify(db.prepare(sql.replace('$',a.namespace)).all());}finally{db.close();}};
  assert.match(stored('SELECT event FROM $_replica_conflicts'),/远端改动/);assert.doesNotMatch(stored('SELECT event FROM $_replica_conflicts'),/secret|oops|newer/);
  ra.resolve(ra.conflicts()[0]!.key,'remote');assert.equal(a.get(p.id).title,'远端改动');const resolution=stored('SELECT remote_json FROM $_replica_resolutions');assert.match(resolution,/远端改动/);assert.doesNotMatch(resolution,/secret|oops|newer/);
});

test('Disabled project and revoked account never yield queued uploads; local Home is not admitted',t=>{
  const f=fixture(t),a=f.open(openPptStore,0);a.create({});const r=a.replica(f.context);f.disable();assert.equal(r.next(),null);f.revoke();assert.throws(()=>r.next(),/REVOKED/);
  const local=join(f.homes[0]!,'local');const s=f.open(()=>openPptStore(local, 'project'),0);assert.throws(()=>s.replica(f.context),/空间/);
});

test('Lingguang waits for missing sparks before restoring a conversation',t=>{
  const f=fixture(t),a=f.open(openLingguangStore,0),b=f.open(openLingguangStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const spark=a.create({title:'关联想法'}),conversation=a.openConversation([spark.id]);
  const first=ra.next()!;ra.receive({...first,revision:1});const second=ra.next()!;assert.match(second.key,/conversation/);
  rb.receive({...second,revision:1});assert.equal(rb.conflicts()[0]?.waiting,true);assert.throws(()=>b.conversation(conversation.conversation.id),/找不到/);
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

test('Dataset historical publication status is preserved as history, never resumed on the target',t=>{
  const f=fixture(t),a=f.open(openDatasetStore,0),b=f.open(openDatasetStore,1),ra=a.replica(f.context),rb=b.replica(f.context);
  const d=a.create({}),file=partitionLibraryFile(f.homes[0]!,'project', DATASET_PLUGIN_ID);
  storedPublication(file, 'datasets', d.id, { revision: d.version });const saved=a.saveVersion(d.id,'发布时快照');
  storedPublication(file, 'datasets', d.id, { artifact: 'dataset-'+d.id });f.send(ra,rb);
  assert.deepEqual(b.listVersions(d.id)[0],saved);assert.equal(b.get(d.id).publication_pending,undefined);
  b.rollback(d.id,saved.id);assert.equal(b.get(d.id).publication_pending,undefined);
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
  const form=fa.create({title:wide(81)});
  fa.update(form.id,{description:wide(2001),questions:[{id:'q1',title:wide(201),type:'text',required:true}]});
  fa.publish(form.id);
  fa.submit(form.id,{q1:wide(4001)},{requestId:'emoji-answer'});
  f.send(fra,frb);
  assert.equal(frb.counts().conflicts,0);
  assert.equal(fb.get(form.id).title,wide(81));
  assert.equal(fb.get(form.id).description,wide(2001));
  assert.equal(fb.get(form.id).questions[0]!.title,wide(201));
  assert.equal(fb.listSubmissions(form.id)[0]!.answers.q1,wide(4001));

  // F-plugins-rest-w2-01 / B2 L1: Lingguang accepts a 50-emoji title and a body past the old 200000 cap (decision 70).
  const la=f.open(openLingguangStore,0),lb=f.open(openLingguangStore,1),lra=la.replica(f.context),lrb=lb.replica(f.context);
  const longBody='长'.repeat(250_000),spark=la.create({title:wide(50),body:longBody});
  f.send(lra,lrb);
  assert.equal(lrb.counts().conflicts,0);
  assert.equal(lb.get(spark.id).title,wide(50));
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
  assert.equal(db.listVersions(table.id)[0]!.note,wide(50));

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
