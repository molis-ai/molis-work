import { syncRefusal } from './fixtures/sync-refusal.js';
import {openPagesStore} from "./fixtures/plugin-sync-stores.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { definePluginSyncErrors, inspectActionDeclarations, syncFailureCode, syncReasonText, manifestAdvisories, parsePluginManifest, parsePluginSyncDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import {parseSpaceSyncPolicy,parseSyncRound,validateProjectReplicaJournal,validateSyncSections,createProjectReplicaJournal} from "@molis-ai/molis-work-module-sync-replication";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import {pagesManifest, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";

const hasCode = (code: string) => (error: unknown) => error instanceof ActionError && error.code.endsWith(".sync_"+code.split(".")[1]);
const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "plugin-sync-"));
  const space = personalStorageSpace("https://auth.example", "work", "alice");
  const aHome = join(root, "a"), bHome = join(root, "b");
  ensureStorageSpace(aHome, space); ensureStorageSpace(bHome, space);
  const a = openPagesStore(aHome,'project'), b = openPagesStore(bHome,'project');
  const context = { spaceId: space.spaceId, authorize: () => {}, project: (id:string) => ({title:id}), canUploadProject: () => true, hasArtifact: () => true, hasReference: () => true };
  t.after(() => { a.close(); b.close(); rmSync(root, { recursive: true, force: true }); });
  return { a, b, aHome, bHome, root, space, context, source: a.replica(context), target: b.replica(context) };
}

test("a plugin sync refusal keeps its journal reason and uses the declared word at the display edge", () => {
  const refuse = definePluginSyncErrors("sample", { "sample.error.input_pending": "sample.error.input-pending" } as const);
  const error = refuse("dependencies", "sample.error.input_pending");
  assert.equal(syncFailureCode(error, "unknown"), "sample.error.input_pending");
  assert.equal(error.details?.sync_waiting, true);
  const messages = { "sample.error.input-pending": "Pending" };
  assert.equal(error.text_key, "sample.error.input-pending");
  assert.equal(syncReasonText("sample.error.input_pending", messages)?.text_key, error.text_key);
  assert.equal(syncReasonText("sample.error.no_word", messages), undefined);
});

test("sync declarations are optional, validated, immutable and dependency-aware", () => {
  const { sync: _, ...legacy } = pagesManifest;
  assert.equal(parsePluginManifest(legacy).sync, undefined);
  assert.equal(parsePluginManifest(pagesManifest).sync?.collections[0]?.id, "documents");
  const documents = pagesManifest.sync!.collections[0]!;
  assert.throws(() => parsePluginSyncDeclaration({ ...pagesManifest.sync, collections: [{
    ...documents, adapter: { ...documents.adapter, conflict: "overwrite-local" },
  }] }), hasCode("sync.invalid"));
  const declaration = { protocol_version: 1 as const, collections: [
    { id: "documents", title: "文档", schema_version: 1, requires: ["attachments"] },
    { id: "attachments", title: "附件", schema_version: 1, requires: [] },
    { id: "history", title: "历史", schema_version: 1, requires: [] },
  ] };
  assert.throws(() => parsePluginSyncDeclaration({ ...declaration, collections: [{ ...declaration.collections[0], requires: ["unknown"] }] }), hasCode("sync.invalid"));
  assert.ok(Object.isFrozen(parsePluginSyncDeclaration(declaration).collections));
  // Rejected → allowed (decision 70: no strict-key lock, no install refusal on non-safety grounds). Unknown keys install,
  // are left out of the parsed result, and are named by a build-time advisory instead; cascade_children is one of them.
  const extended = { ...declaration, typo: true, collections: [{ ...declaration.collections[0], cascade_children: true }, ...declaration.collections.slice(1)] };
  const installed = parsePluginManifest({ ...legacy, sync: extended }).sync!;
  assert.deepEqual(installed, declaration);
  assert.equal(Object.hasOwn(installed, "typo") || installed.collections.some(row => Object.hasOwn(row, "cascade_children")), false);
  assert.deepEqual(manifestAdvisories({ ...legacy, sync: extended }).filter(note => note.code === "unknown-sync-field").map(note => note.path),
    ["sync.typo", "sync.collections[0].cascade_children"]);
  assert.deepEqual(manifestAdvisories({ ...legacy, sync: declaration }).filter(note => note.code === "unknown-sync-field"), []);
  for (const [sync, reason] of [
    [null, 'sync.declaration_object_required'],
    [{}, 'sync.collection_count_invalid'],
    [{ ...declaration, collections: [] }, 'sync.collection_count_invalid'],
    [{ ...declaration, collections: [declaration.collections[0]] }, 'sync.collection_unknown'],
    [{ ...declaration, collections: [declaration.collections[1], declaration.collections[1]] }, 'sync.collection_declaration_invalid'],
    [{ ...declaration, collections: [{ ...declaration.collections[0], requires: ["documents"] }] }, 'sync.dependency_cycle'],
    [{ ...declaration, collections: [{ ...declaration.collections[1], schema_version: 0 }] }, 'sync.collection_declaration_invalid'],
    // P2-7: array-coerced enum values must be rejected instead of coerced via String(x).
    [{ ...pagesManifest.sync, collections: [{ ...documents, adapter: { ...documents.adapter, projection: ["owner"] } }] }, 'sync.collection_declaration_invalid'],
    [{ ...pagesManifest.sync, collections: [{ ...documents, adapter: { ...documents.adapter, conflict: ["keep-both"] } }] }, 'sync.collection_declaration_invalid'],
  ] as const) {
    assert.throws(() => parsePluginManifest({ ...legacy, sync }), syncRefusal(reason));
  }
});

// 44B: approval outcomes are a Manifest declaration the platform reads itself; it names only this collection's own declared tables and columns.
test("44B approval outcomes name declared section tables and columns, one subject kind each, and the platform digests the rows itself", async () => {
  const { goalsManifest } = await import("@molis-ai/molis-work-plugin-goals");
  const { approvalOutcomesFromFacts, readApprovalOutcome } = await import("@molis-ai/molis-work-service-permissions");
  const declaration = parsePluginSyncDeclaration(goalsManifest.sync);
  const collection = declaration.collections[0]!;
  assert.deepEqual(collection.approval_outcomes!.map(row => [row.subject_kind, row.table]), [["goal", "goal_event_applied_decisions"], ["goal-tree-proposal", "goal_tree_item_effects"]]);
  const outcomes = collection.approval_outcomes!;
  for (const bad of [
    [{ ...outcomes[0]!, table: "goals_elsewhere" }], [{ ...outcomes[0]!, decision_column: "secret" }], [{ ...outcomes[0]!, section: "governance" }],
    [{ ...outcomes[0]!, subjects: { ...outcomes[0]!.subjects, column: "nope" } }], [outcomes[0]!, { ...outcomes[1]!, subject_kind: "goal" }],
    [{ ...outcomes[0]!, sql: "1=1" }], [],
  ]) assert.throws(() => parsePluginSyncDeclaration({ ...declaration, collections: [{ ...collection, approval_outcomes: bad }] }), (error: unknown) => error instanceof ActionError && (error.code.startsWith("plugin.") || error.code.startsWith("sync.")), JSON.stringify(bad));
  const { sections: _sections, ...bare } = collection;
  assert.throws(() => parsePluginSyncDeclaration({ ...declaration, collections: [bare] }), (error: unknown) => error instanceof ActionError && (error.code.startsWith("plugin.") || error.code.startsWith("sync.")), "outcomes need the collection's sections");
  // The same rows give the same digest from the library and from synced facts; row order does not change it, a missing row does.
  const db = new DatabaseSync(":memory:");
  // Since batch 109-1 the table has no partition column: the library's one `project_root` row says which partition it holds.
  db.exec(`CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('p');
    CREATE TABLE goal_tree_item_effects (effect_id TEXT, proposal_id TEXT, item_id TEXT, approval_id TEXT, result TEXT, runtime_actor_id TEXT, reason TEXT, revision_proposal_id TEXT, materialized_objects_json TEXT, created_at TEXT)`);
  const row = (effect_id: string, item_id: string) => ({ effect_id, proposal_id: "tree", item_id, approval_id: "decision", result: "applied",
    runtime_actor_id: null, reason: null, revision_proposal_id: null, materialized_objects_json: "[]", created_at: "2026-11-23T00:00:00.000Z" });
  for (const value of [row("e2", "b"), row("e1", "a")]) db.prepare("INSERT INTO goal_tree_item_effects VALUES (?,?,?,?,?,?,?,?,?,?)").run(...Object.values(value));
  const read = readApprovalOutcome(db, collection, "p", "decision", { kind: "goal-tree-proposal", id: "tree" })!;
  assert.match(read.digest, /^sha256:[a-f0-9]{64}$/u);
  const facts = { goals: { goal_event_applied_decisions: [] }, governance: { goal_tree_item_effects: [row("e1", "a"), row("e2", "b")] } };
  assert.deepEqual(approvalOutcomesFromFacts(collection, facts).get("decision"), read);
  assert.notEqual(approvalOutcomesFromFacts(collection, { ...facts, governance: { goal_tree_item_effects: [row("e1", "a")] } }).get("decision")!.digest, read.digest);
  assert.equal(readApprovalOutcome(db, collection, "p", "other", { kind: "goal-tree-proposal", id: "tree" }), null);
  assert.throws(() => readApprovalOutcome(db, collection, "p", "decision", { kind: "goal-tree-proposal", id: "another" }), (error: unknown) => error instanceof ActionError && (error.code.startsWith("plugin.") || error.code.startsWith("sync.") || error.code.startsWith("actions.")));
  assert.throws(() => readApprovalOutcome(db, collection, "p", "decision", { kind: "undeclared", id: "tree" }), (error: unknown) => error instanceof ActionError && (error.code.startsWith("plugin.") || error.code.startsWith("sync.") || error.code.startsWith("actions.")));
  db.close();
});

test("BLIND-11 policy wire format belongs to a space, ignores unknown fields and retains exact unavailable selections for repair", () => {
  const selection = { plugin_uuid: "760f271d-1119-4e07-ad4c-bf38070f77d8", collection_id: "drafts"};
  const policy = { spaceId: "space_a", revision: 2, selections: [selection] };
  assert.deepEqual(parseSpaceSyncPolicy(policy, "space_a"), policy);
  const selections = Array.from({ length: 1000 }, (_, i) => ({ ...selection, collection_id: String(i) }));
  selections.push({ ...selection, collection_id: "集".repeat(167) });
  const many = { ...policy, selections };
  assert.deepEqual(parseSpaceSyncPolicy(many, "space_a"), many);
  assert.throws(() => parseSpaceSyncPolicy({ ...many, selections: [...selections, selections[1000]] }, "space_a"), hasCode("sync.invalid"));
  const escaped = { ...selection, collection_id: "\\".repeat(1250) };
  assert.throws(() => parseSpaceSyncPolicy({ ...policy, selections: [escaped] }, "space_a"), hasCode("sync.invalid"));
  assert.throws(() => parseSpaceSyncPolicy(policy, "space_b"), hasCode("sync.scope"));
  // BLIND-11 (Postel): known fields are read and any other field is ignored, so it never names a different collection.
  assert.deepEqual(parseSpaceSyncPolicy({ ...policy, userId: "alice", selections: [{ ...selection, schema_version: 8, future: {} }] }, "space_a"), policy);
  assert.throws(() => parseSpaceSyncPolicy({ ...policy, selections: [selection, { ...selection, schema_version: 8 }] }, "space_a"), hasCode("sync.invalid"));
  // Zero compatibility: a selection without plugin_uuid is invalid, never read from an older field.
  assert.throws(() => parseSpaceSyncPolicy({ ...policy, selections: [{ plugin_id: selection.plugin_uuid, collection_id: "drafts", schema_version: 1 }] }, "space_a"), hasCode("sync.invalid"));
  assert.deepEqual(parseSpaceSyncPolicy({ ...policy, selections: [{ ...selection, cascade_children: true }] }, "space_a").selections, [{ ...selection, cascade_children: true }]);
  assert.throws(() => parseSpaceSyncPolicy({ ...policy, selections: [{ ...selection, cascade_children: "yes" }] }, "space_a"), hasCode("sync.invalid"));
  assert.throws(() => parseSpaceSyncPolicy({ ...policy, revision: -1 }, "space_a"), hasCode("sync.invalid"));

  // P1-09 (native-01 / data-11): parseSyncRound ignores unknown extra keys on top-level summary and each head entry.
  const ns = JSON.stringify([selection.plugin_uuid, selection.collection_id]);
  const round = parseSyncRound({
    format: 2,
    serverHint: "newer-worker",
    policy: { ...policy, note: "future-policy-note", selections: [{ ...selection, future: { v: 1 } }] },
    quota: { limitBytes: 1000, usedBytes: 10, plan: "pro" },
    heads: [{ namespace: ns, revision: 7, etag: "w/7" }],
  }, "space_a");
  assert.equal(round.heads.get(ns), 7);
  assert.equal((round.rawPolicy as Record<string, unknown>).note, "future-policy-note");
  assert.deepEqual(((round.rawPolicy.selections as Array<Record<string, unknown>>)[0] as Record<string, unknown>).future, { v: 1 });
  assert.throws(() => parseSyncRound({ format: 1, policy, quota: { limitBytes: 1000, usedBytes: 0 } }, "space_a"), hasCode("sync.invalid"));
});

// Each delivery goes through the real Host-owned incremental journal; business readers use independent connections.
function deliver(f:ReturnType<typeof fixture>, revision=1) {
 const events=[];
 for(let event=f.source.next();event;event=f.source.next()){
  const received={...event,revision:revision++}; f.target.receive(received);events.push(received);
  assert.deepEqual(f.target.conflicts(),[]); f.source.acknowledge(event.key,event.operationId,received.revision);
 }return events;
}
test("Pages incremental records round-trip drafts, folders, embedded images and identities",t=>{
 const f=fixture(t),folder=f.a.createFolder({title:'设计'});
 const page=f.a.create({folder_id:folder.id,title:'草稿',starred:true,body:{type:'doc',content:[...body('未发布正文').content,{type:'image',attrs:{src:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='}}]}});
 const events=deliver(f);assert.equal(f.b.get(page.id).title,page.title);assert.deepEqual(f.b.get(page.id).body,page.body);assert.deepEqual(f.b.getFolder(folder.id),folder);
 const version=f.b.get(page.id).version;for(const event of events)f.target.receive(event);assert.equal(f.b.get(page.id).version,version,'redelivery is idempotent');
});
test("remote edits move the replica past what an editor read, and concurrent local edits stay as a conflict",t=>{
 const f=fixture(t),page=f.a.create({title:'v1'});deliver(f);const stale=f.b.get(page.id);
 f.a.update(page.id,{title:'remote v2'});deliver(f,2);assert.ok(f.b.get(page.id).version>stale.version);
 f.b.update(page.id,{title:'local edit'});f.a.update(page.id,{title:'remote v3'});const event=f.source.next()!;f.target.receive({...event,revision:3});assert.equal(f.target.conflicts().length,1);assert.equal(f.b.get(page.id).title,'local edit');
 assert.throws(()=>f.target.resolve(event.key,'remote',2), { code: "sync_journal.sync_conflict" });assert.equal(f.b.get(page.id).title,'local edit');f.target.resolve(event.key,'remote',3);assert.equal(f.b.get(page.id).title,'remote v3');
});
test("deletion preserves editor high-water marks, recovery is explicit, and reopening keeps the journal",t=>{
 const f=fixture(t),page=f.a.create({title:'keep'});const [old]=deliver(f);const stale=f.b.get(page.id).version;
 f.a.delete(page.id);deliver(f,2);assert.equal(f.b.list().length,0);f.target.receive(old!);assert.equal(f.b.list().length,0,'old delivery cannot revive a deletion');
 f.target.receive({...old!,operationId:'explicit-restore',base:2,revision:3});assert.deepEqual(f.target.conflicts(),[]);assert.ok(f.b.get(page.id).version>stale);
 const reopened=openPagesStore(f.bHome,'project');try{assert.equal(reopened.replica(f.context).cursor(),f.target.cursor());assert.deepEqual(reopened.replica(f.context).counts(),f.target.counts());}finally{reopened.close();}
});
test("cross-project collisions and unbound local replicas are rejected without changing content",t=>{
 const f=fixture(t),page=f.a.create({title:'source'}),event=f.source.next()!;
 const altered={...event,key:JSON.stringify(['other','document',page.id]),value:{...(event.value as object),project:{id:'other',title:'Other'}}};
 // The library is one partition's (batch 107): a key of another partition is refused before anything is written, so no collision can form.
 assert.throws(()=>f.target.receive({...altered,revision:1}),syncRefusal('pages.error.sync_key_scope'));assert.equal(f.b.list().length,0);assert.deepEqual(f.target.conflicts(),[]);
 f.target.receive({...event,revision:2});assert.equal(f.target.conflicts().length,0);assert.equal(f.b.get(page.id).title,'source');
 const local=openPagesStore(join(f.root,'local'),'project');try{assert.throws(()=>local.replica(f.context),/空间不匹配/);}finally{local.close();}
});
test("a document comes through before the goal it is linked to, and active generation and local-only links block without discarding content",t=>{
 const f=fixture(t),page=f.a.create({goal_id:'goal-1',title:'linked'}),event=f.source.next()!;
 // Goals may not be synced here, or the goal may be gone: the document is still the person's to read, and keeps its link.
 const reader=f.b.replica({...f.context,hasReference:()=>false});reader.receive({...event,revision:1});assert.deepEqual(reader.conflicts(),[]);
 assert.deepEqual(f.b.list().map(row=>[row.title,row.goal_id]),[['linked','goal-1']]);
 f.b.delete(page.id);
 assert.deepEqual(Object.keys((event.value as {record:object}).record).sort(),
   ['body','created_at','folder_id','goal_id','id','starred','title','updated_at']);
 f.source.acknowledge(event.key,event.operationId,1);
 f.b.beginGeneration({request_id:'active',project_id:'project',request_hash:'hash',status:'running',document_id:null,
   inputs:[],instructions:'Draft',title:'Draft',error:null,updated_at:new Date().toISOString()});
 const next=f.a.create({title:'Wait for generation'}),incoming=f.source.next()!;
 f.target.receive({...incoming,revision:2});
 assert.equal(f.target.conflicts().find(row=>row.key===incoming.key)?.reason,'pages.error.sync_generation_busy');
 assert.equal(f.b.list().length,0);
 assert.equal(f.a.get(next.id).title,next.title);
 f.source.acknowledge(incoming.key,incoming.operationId,2);
 // A partial local write must not export a document with a dangling folder reference.
 const original=new DatabaseSync(partitionLibraryFile(f.aHome,'project',PAGES_PLUGIN_ID));
 try { original.prepare("UPDATE pages SET folder_id=? WHERE id=?").run('missing-folder',page.id); }
 finally { original.close(); }
 assert.throws(()=>f.source.next(), { code:'sync_journal.sync_busy',
   details:{reason:'pages.error.sync_folder_pending',sync_key:event.key,sync_waiting:false} });
 assert.equal(f.a.get(page.id).title,page.title);
 f.a.delete(page.id);
 f.a.create({body:{type:'doc',content:[{type:'image',attrs:{src:'blob:local-image'}}]}});assert.throws(()=>{for(let i=0;i<4;i++){const next=f.source.next();if(!next)break;f.source.acknowledge(next.key,next.operationId,2+i);}}, { code: "sync_journal.sync_busy" });
});
test("malformed remote records remain conflicts and never overwrite an existing draft",t=>{
 const f=fixture(t);f.a.create({title:'a'});const event=f.source.next()!;f.b.create({title:'local'});
 let revision=0;for(const patch of [{body:null},{secret:'must not transfer'},{starred:'true'},{created_at:'invalid'},{folder_id:'missing'}]){
  const value=event.value as {project:unknown;record:object};f.target.receive({...event,operationId:'bad:'+revision,revision:++revision,value:{...value,record:{...value.record,...patch}}});assert.equal(f.target.conflicts().length,1);assert.equal(f.b.list().length,1);assert.equal(f.b.list()[0]!.title,'local');
 }
});
test("authority revocation during a remote apply rolls back content and technical cursor",t=>{
 const f=fixture(t);f.a.create({title:'remote'});const event=f.source.next()!;let checks=0;
 const guarded=f.b.replica({...f.context,authorize(){if(++checks>=6)throw new Error('revoked');}});checks=0;assert.throws(()=>guarded.receive({...event,revision:1}),/revoked/);assert.equal(f.b.list().length,0);assert.equal(f.target.cursor(),0);
});
test("business writes from another connection are tracked atomically and project deletion remains pending",t=>{
 const f=fixture(t),page=f.a.create({title:'original'});deliver(f);const db=new DatabaseSync(partitionLibraryFile(f.aHome,'project', PAGES_PLUGIN_ID));
 try{db.exec('BEGIN IMMEDIATE');db.prepare("UPDATE pages SET title='rolled back' WHERE id=?").run(page.id);db.exec('ROLLBACK');assert.equal(f.source.next(),null);
 db.prepare("UPDATE pages SET title='second connection',version=version+1 WHERE id=?").run(page.id);assert.ok(f.source.next());}finally{db.close();}
 deliver(f,2);f.a.delete(page.id);assert.equal(f.source.hasProjectChanges!('project'),true);assert.equal(f.source.hasProjectChanges!('other'),false);deliver(f,3);assert.equal(f.source.hasProjectChanges!('project'),false);
});
test("SLIM-05: existing databases with missing technical tables recreate them idempotently while keeping existing rows",t=>{
 const f=fixture(t);f.a.create({title:'retained'});
 // A store open on the library shares its connection with any other open of it, and that connection has its baseline applied: the library
 // has to be released before it is found without a technical table, the way a restart finds it.
 f.a.close();
 const db=new DatabaseSync(partitionLibraryFile(f.aHome,'project', PAGES_PLUGIN_ID));try{db.exec('DROP TABLE '+f.a.namespace+'_replica_resolutions');}finally{db.close();}
 const reopened=openPagesStore(f.aHome,'project');
 try{
  assert.equal(reopened.list()[0]!.title,'retained');
  const check=new DatabaseSync(partitionLibraryFile(f.aHome,'project', PAGES_PLUGIN_ID),{readOnly:true});
  try{assert.ok(check.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(f.a.namespace+'_replica_resolutions'));}finally{check.close();}
 }finally{reopened.close();}
});

test("PR-28 / P0-29: sync section journal patterns reject regex/SQL metacharacters, avoid ReDoS, and block forged cross-plugin events", () => {
  const baseTable = { name: "notes", columns: ["id", "project_id"], keys: ["id"] };
  const section = (patch: Partial<{ journalTypes: string[]; receiptOperations: string[]; sequenceFields: string[]; journalIgnoredTypes: string[] }>) => ({
    kind: "notes",
    journal: true,
    platform: [] as const,
    ...(patch.journalIgnoredTypes ? { journalIgnoredTypes: patch.journalIgnoredTypes } : {}),
    business: [{
      id: "notes",
      tables: [baseTable],
      journalTypes: patch.journalTypes ?? ["goal.%"],
      receiptOperations: patch.receiptOperations ?? ["set_active_goal"],
      sequenceFields: patch.sequenceFields ?? ["journal_seq"],
    }],
  });
  const tables = new Map([["notes", new Set(["id", "project_id"])]]);
  const manifest = { ...pagesManifest, permissions: [{ permission: "journal:project", reason: "journal" }] };

  const parseViaDeclaration = (sections: ReturnType<typeof section>) => parsePluginSyncDeclaration({
    protocol_version: 1,
    collections: [{ id: "notes", title: "Notes", schema_version: 1, requires: [], sections }],
  });

  // Valid patterns pass both SDK parser and module validator.
  assert.doesNotThrow(() => parseViaDeclaration(section({ journalIgnoredTypes: ["goal.created"] })));
  assert.doesNotThrow(() => validateSyncSections(manifest, section({ journalIgnoredTypes: ["goal.created"] }), tables));

  // Invalid patterns are rejected in both layers.
  const badJournalTypes = ["goal.a|other", "(a+)+b", "goal.[", "%all", "a%b", "goal.a'", "UPPER.a"];
  for (const bad of badJournalTypes) {
    assert.throws(() => parseViaDeclaration(section({ journalTypes: [bad] })), hasCode("sync.invalid"), `parseSyncSections journalTypes: ${bad}`);
    assert.throws(() => validateSyncSections(manifest, section({ journalTypes: [bad] }), tables), { code: "actions.input_invalid" }, `validateSyncSections journalTypes: ${bad}`);
  }
  for (const bad of ["op%", "op|other", "op'"]) {
    assert.throws(() => parseViaDeclaration(section({ receiptOperations: [bad] })), hasCode("sync.invalid"), `receiptOperations: ${bad}`);
    assert.throws(() => validateSyncSections(manifest, section({ receiptOperations: [bad] }), tables), { code: "actions.input_invalid" }, `validateSyncSections receiptOperations: ${bad}`);
  }
  for (const bad of ["seq.field", "seq%", "seq|other"]) {
    assert.throws(() => parseViaDeclaration(section({ sequenceFields: [bad] })), hasCode("sync.invalid"), `sequenceFields: ${bad}`);
    assert.throws(() => validateSyncSections(manifest, section({ sequenceFields: [bad] }), tables), { code: "actions.input_invalid" }, `validateSyncSections sequenceFields: ${bad}`);
  }
  assert.throws(() => parseViaDeclaration(section({ journalIgnoredTypes: ["goal.%"] })), hasCode("sync.invalid"));

  // Runtime journal matching rejects metacharacters, ReDoS patterns in <50ms, and cross-plugin event injection.
  const eventRow = (type: string) => ({
    event_id: "evt-1", project_id: "p1", actor_id: "alice", type,
    object_type: "goal", object_id: "g1", reason: "ok", payload_json: "{}", at: "2026-12-19T00:00:00.000Z",
  });
  const def = (journalTypes: string[]) => [{ id: "goals", assetKind: "goals", tables: [], journalTypes, receiptOperations: [], sequenceFields: [], validate() {} }];
  assert.doesNotThrow(() => validateProjectReplicaJournal({ events: [eventRow("goal.created")], receipts: [] }, "p1", def(["goal.%"])));
  const namespaced = "00000000-0000-4000-8000-000000000001:goal.created";
  assert.doesNotThrow(() => validateProjectReplicaJournal({ events: [eventRow(namespaced)], receipts: [] }, "p1", def(["00000000-0000-4000-8000-000000000001:goal.%"])));
  assert.throws(() => validateProjectReplicaJournal({ events: [eventRow("other.secret")], receipts: [] }, "p1", def(["goal.%"])), { code: "storage.replica_journal_invalid" });
  const startedAt = performance.now();
  for (const bad of [...badJournalTypes, "other.secret"]) {
    assert.throws(
      () => validateProjectReplicaJournal({ events: [eventRow("a".repeat(30) + "!")], receipts: [] }, "p1", def([bad])),
      { code: "storage.replica_journal_invalid" },
      `runtime reject: ${bad}`,
    );
  }
  assert.ok(performance.now() - startedAt < 50, "pattern matching must be linear without RegExp backtracking");

  // Trigger installer rejects invalid patterns before executing SQL.
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT, type TEXT)");
    const journal = createProjectReplicaJournal(db, "p1", def(["goal.a' OR 1=1 --"]));
    assert.throws(() => journal.installJournal(expr => `SELECT ${expr};`), { code: "storage.replica_journal_invalid" });
  } finally {
    db.close();
  }
});

test("P2-7②: source-declarations rejects single-element arrays masquerading as place or attach position strings", () => {
  const baseCommand = pagesManifest.actions?.find(entry => entry.operation === "command" && entry.action.effect === "local_write")!;
  assert.ok(baseCommand, "fixture needs a reversible command from pagesManifest");
  const baseAction = {
    ...baseCommand.action,
    input_schema: { type: "object", properties: { body: { type: "string" } }, required: ["body"] },
  };
  const badPlaces = inspectActionDeclarations([{
    ...baseCommand,
    capability_id: "sample.take",
    action: {
      ...baseAction,
      intake: {
        intake_id: "take",
        item_kind: "sample",
        title: "Take",
        verb: "Save",
        describe: "Save text",
        examples: ["hello"],
        places: [["main"]],
      },
    },
  }], undefined);
  assert.ok(badPlaces.some(problem => problem.includes("intake")), `expected array-coerced places to fail: ${badPlaces.join("; ")}`);

  const badPositions = inspectActionDeclarations([{
    ...baseCommand,
    capability_id: "sample.append",
    action: {
      ...baseAction,
      attach: {
        attach_id: "append",
        item_kind: "sample",
        title: "Append",
        verb: "Append",
        describe: "Append text",
        positions: [["end"]],
      },
    },
  }], undefined);
  assert.ok(badPositions.some(problem => problem.includes("attach")), `expected array-coerced positions to fail: ${badPositions.join("; ")}`);
});
