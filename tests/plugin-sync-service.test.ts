import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPluginSyncService, assertPluginSyncDeclarations } from '@molis-ai/molis-work-module-sync-replication';
import type { PluginSyncServicePort } from '@molis-ai/molis-work-module-sync-replication';
import type { SyncAggregateDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';

const manifest: PluginManifest = {
  plugin_uuid: '275d656c-e3bd-47e0-9c40-d293ac8da8d2', name: 'Sync', kind: 'app',
  publisher: { publisher_id: 'example' },
  entrypoints: [], permissions: [], capabilities: {provides: []},
  artifacts: {produces: [], consumes: []}, ui: {contributions: []},
  sync: {protocol_version: 1, collections: [{id: 'records', title: 'Records', schema_version: 1, requires: [], aggregates:[{kind:'record',table:'records',columns:['id','project_id','body'],children:[]}]}]},
};
const definition = (): SyncAggregateDefinition => ({kind: 'record', table: 'records', columns: ['id', 'project_id', 'body'], children: [], validate() {}});
function setup() {
  let calls = 0, active = true;
  const port: PluginSyncServicePort = {
    manifest, tables: new Map([['records', new Set(['id', 'project_id', 'body'])]]),
    assertActive() { if (!active) throw new Error('stopped'); },
    aggregate(_collection, definitions) { calls++; assert.ok(Object.isFrozen(definitions)); assert.ok(Object.isFrozen(definitions[0])); throw new Error('accepted'); },
    sections() { calls++; throw new Error("accepted"); },
    collectionCopy() { calls++; throw new Error("accepted"); },
    collection() { calls++; throw new Error("accepted"); },
    retain() { calls++; },
    copy() { calls++; throw new Error('accepted'); },
  };
  return {client: createPluginSyncService(port), calls: () => calls, stop() {active = false;} };
}
test('sync admission refuses foreign tables, columns and undeclared collections before a library is touched', () => {
  const {client, calls} = setup();
  assert.throws(() => client.aggregate('other', [definition()]), { code: "actions.input_invalid" });
  assert.throws(() => client.aggregate('records', [{...definition(), table: 'molis_storage_space'}]), { code: "actions.input_invalid" });
  assert.throws(() => client.aggregate('records', [{...definition(), columns: ['id', 'secret']} ]), { code: "actions.input_invalid" });
  assert.throws(() => client.aggregate('records', [{...definition(), children: [{table: 'records', parent: 'id', columns: ['id'], orderBy: 'id; DELETE FROM records'}]}]), { code: "plugin.sync_invalid" });
  assert.equal(calls(), 0);
});
test('sync admission freezes accepted owner declarations and rejects a stopped activation', () => {
  const {client, calls, stop} = setup();
  assert.throws(() => client.aggregate('records', [definition()]), /accepted/);
  assert.equal(calls(), 1);
  stop();
  assert.throws(() => client.aggregate('records', [definition()]), /stopped/);
  assert.equal(calls(), 1);
});

test('custom trackers cannot join across project partitions or read platform metadata', () => {
  const {client, calls} = setup();
  const create = () => ({read: () => null, apply() {}, authorizeKey() {}});
  assert.throws(() => client.collection('records', {create, tracking: [{table: 'molis_storage_space', key:[{column:'space_id'}]}]}), { code: "actions.input_invalid" });
  assert.throws(() => client.collection('records', {create, tracking: [{table: 'records',key:[{column:'id'}],lookup:{table:'records',match:[{column:'id',rowColumn:'id'}]}}]}), { code: "actions.input_invalid" });
  assert.equal(calls(), 0);
});


test('existence predicates may inspect only declared owner tables in the same project',()=>{
  const tables=new Map([['boards',new Set(['project_id'])],['goals',new Set(['project_id','id'])]]);
  const declared=(existsAny: import('@molis-ai/molis-work-contracts/platform/plugin-sync').SyncTrackedTable['existsAny']):PluginManifest=>({...manifest,sync:{protocol_version:1,collections:[{id:'records',title:'Records',schema_version:1,requires:[],tracking:[{table:'boards',key:[{column:'project_id'}],existsAny}]}]}});
  assert.doesNotThrow(()=>assertPluginSyncDeclarations(declared([{table:'goals',match:[{column:'project_id',rowColumn:'project_id'}]}]),tables));
  assert.throws(()=>assertPluginSyncDeclarations(declared([{table:'foreign_owner',match:[{column:'project_id',rowColumn:'project_id'}]}]),tables), { code: "actions.input_invalid" });
  assert.throws(()=>assertPluginSyncDeclarations(declared([{table:'goals',match:[{column:'id',rowColumn:'project_id'}]}]),tables),{code:'actions.input_invalid'},'cross-project existence must not authorize a bootstrap mark');
  assert.throws(()=>assertPluginSyncDeclarations(declared([{table:'goals',match:[]}]),tables),{code:'actions.input_invalid'},'an unbound existence must not span the partitions of a shared table');
  // In a partition's own main database (batch 109-1) neither table has a partition column: "any Goal" is the partition's, so no match is needed.
  const own=new Map([['boards',new Set(['id'])],['goals',new Set(['goal_id'])]]);
  const partitionDeclared=(existsAny: import('@molis-ai/molis-work-contracts/platform/plugin-sync').SyncTrackedTable['existsAny']):PluginManifest=>({...manifest,sync:{protocol_version:1,collections:[{id:'records',title:'Records',schema_version:1,requires:[],tracking:[{table:'boards',key:[{scope:'projectId'},{column:'id'}],existsAny}]}]}});
  assert.doesNotThrow(()=>assertPluginSyncDeclarations(partitionDeclared([{table:'goals',match:[]}]),own));
  assert.throws(()=>assertPluginSyncDeclarations(partitionDeclared([{table:'foreign_owner',match:[]}]),own), { code: "actions.input_invalid" });
});

test('sections reject empty, foreign and duplicate owner declarations and ignore object property insertion order',()=>{
  const section={id:'records',tables:[{name:'records',columns:['id','project_id','body'],keys:['project_id','id']}],journalTypes:[],receiptOperations:[],sequenceFields:[]};
  const declaration={journal:false,platform:[],business:[section],kind:'records'} as const;
  const tables=new Map([['records',new Set(['id','project_id','body'])]]);
  const manifestFor=(business:typeof declaration.business|readonly unknown[]):PluginManifest=>({...manifest,sync:{protocol_version:1,collections:[{id:'records',title:'Records',schema_version:1,requires:[],sections:{...declaration,business:business as typeof declaration.business}}]}});
  for(const invalid of [[],[{...section,tables:[{...section.tables[0]!,name:'foreign_owner'}]}],[section,section]])assert.throws(()=>assertPluginSyncDeclarations(manifestFor(invalid),tables), { code: "actions.input_invalid" });
  // A partition's own main database (batch 109-1): a table with no partition column is the library's partition, bound by the platform.
  const whole={...section,tables:[{name:'records',columns:['id','body'],keys:['id']}]},own=new Map([['records',new Set(['id','body'])]]);
  assert.doesNotThrow(()=>assertPluginSyncDeclarations(manifestFor([whole]),own));
  assert.throws(()=>assertPluginSyncDeclarations(manifestFor([{...whole,tables:[{...whole.tables[0]!,projectColumn:'project_id'}]}]),own),{code:'actions.input_invalid'},'a named partition column must exist');
  // Batch 109-1 tail ④: a table that has the partition column while the declaration leaves it out would be read whole as the library's one partition.
  assert.throws(()=>assertPluginSyncDeclarations(manifestFor([whole]),tables),{code:'actions.input_invalid'},'an undeclared project_id column is refused');
  assert.throws(()=>assertPluginSyncDeclarations(manifestFor([{...whole,tables:[{...whole.tables[0]!,columns:['id','body'],projectColumn:'scope'}]}]),new Map([['records',new Set(['id','body','scope'])]])),{code:'actions.input_invalid'},'a named partition column outside the declared columns is refused');
  const port:PluginSyncServicePort={manifest:manifestFor([section]),tables,assertActive(){},sections(){throw new Error('accepted');},aggregate(){throw new Error('unexpected');},copy(){throw new Error('unexpected');},collection(){throw new Error('unexpected');},collectionCopy(){throw new Error('unexpected');},retain(){throw new Error('unexpected');}};
  assert.throws(()=>createPluginSyncService(port).sections('records',{kind:'records',business:[{...section,validate(){}}],platform:[],journal:false}),/accepted/);
});
