import assert from 'node:assert/strict';
import test from 'node:test';
import { partitionPluginSyncFixture } from './fixtures/project-plugin-sync.js';
import {feedManifest,createFeedSyncBindings} from '@molis-ai/molis-work-plugin-feed';
import {personalStorageSpace} from '@molis-ai/molis-work-storage';
import {SourcesModule,sourceContentReplicationDefinition,sourceDeletedAt,fromProjectConnection} from '@molis-ai/molis-work-plugin-feed/store';
import { pluginSyncNamespace } from '@molis-ai/molis-work-app-local-host';
import {createProjectReplicaSection,replicaTransaction,type ReplicaDatabase,type ReplicaInputValue,type ReplicaOutputValue} from '@molis-ai/molis-work-storage';
import type {ProjectReplicaDefinition} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type {SourceRecord} from '@molis-ai/molis-work-plugin-feed/contract';

const source=(label:string):SourceRecord=>({project_id:'project',source_id:'source',kind:'github',definition_id:'github.notifications',sync_kind:'github',name:label,description:label+' description',status:'active',enabled:true,origin:'molis_work',config:{connection_id:label+'-connection',repository:'owner/repository'},schedule:{mode:'interval',enabled:true,interval_minutes:30,next_pull_at:'2026-10-19T00:00:00.000Z'},connection_ref:label+'-reference',account_label:label,last_sync_at:'2026-10-18T00:00:00.000Z',last_outcome:'saved',last_error_code:null,imported_at:'2026-10-18T00:00:00.000Z',updated_at:'2026-10-18T00:00:00.000Z'});
// Feed's tables name no partition since batch 109-1 (its library holds one project); the platform reads them under the library's bound
// `sync_context` (`apps/local-host/src/plugin-sync-sections.ts`), and so does this section.
const LIBRARY_PROJECT_SQL=`(SELECT project_id FROM ${pluginSyncNamespace(feedManifest,'source_descriptions')}_context WHERE id=1)`;
const underRoot=(definition:ProjectReplicaDefinition):ProjectReplicaDefinition=>({...definition,tables:definition.tables.map(table=>({...table,where:`? = ${LIBRARY_PROJECT_SQL}`}))});
function fixture(){
 const library=partitionPluginSyncFixture({space:personalStorageSpace('https://auth.example','work','user'),projectId:'project',manifest:feedManifest,bindings:createFeedSyncBindings,collectionId:'source_descriptions'}),db=library.db;
 const port:ReplicaDatabase={exec:sql=>db.exec(sql),prepare:sql=>db.prepare<ReplicaInputValue[],Record<string,ReplicaOutputValue>>(sql)};
 const owner=new SourcesModule({...fromProjectConnection(db),transaction:<T>(op:()=>T)=>replicaTransaction(port,op)});
 return {...library,owner,port,section:createProjectReplicaSection(port,underRoot(sourceContentReplicationDefinition()),'project')};
}
test('S-131 PCSYNC-01/22 Sources portable description excludes connection state and preserves target-only setup',t=>{
 const a=fixture(),b=fixture(),fresh=fixture();t.after(()=>[a,b,fresh].forEach(f=>f.close()));
 a.owner.commands.save(source('source-device'));b.owner.commands.save(source('target-device'));
 const wire=a.section.read();assert.doesNotMatch(JSON.stringify(wire),/source-device-connection|source-device-reference|next_pull_at|repository/);
 assert.equal(wire.feed_sources![0]!.enabled,0);assert.equal(wire.feed_sources![0]!.credential_ref,null);
 const incoming=b.section.validate(wire);replicaTransaction(b.port,()=>{b.section.write(incoming);});
 const target=b.owner.query.get('project','source');assert.equal(target.name,'source-device');assert.equal(target.connection_ref,'target-device-reference');assert.equal(target.config.connection_id,'target-device-connection');assert.equal(target.enabled,true);assert.ok(Date.parse(target.updated_at)>Date.parse(source('target-device').updated_at));
 const newRows=fresh.section.validate(wire);replicaTransaction(fresh.port,()=>{fresh.section.write(newRows);});const newSource=fresh.owner.query.get('project','source');assert.equal(newSource.enabled,false);assert.equal(newSource.status,'paused');assert.equal(newSource.connection_ref,null);assert.deepEqual(newSource.config,{});assert.deepEqual(newSource.schedule,{mode:'manual'});
 // Connection state is refused by Feed's own check on its columns; a field Feed has no column for is kept apart and sent back as it came (PCSYNC-22 below).
 for(const change of [(r:typeof wire)=>{r.feed_sources![0]!.config_json='{"connection_id":"not-permitted"}';},(r:typeof wire)=>{r.feed_sources![0]!.credential_ref='not-permitted';}]){const bad=structuredClone(wire);change(bad);assert.throws(()=>b.section.validate(bad));assert.equal(b.owner.query.get('project','source').connection_ref,'target-device-reference');}
});
test('S-131 PCSYNC-22 Sources keeps fields it has no column for apart from its rows and sends them back as they came; this device\'s setup is never sent; another project is refused',t=>{
 const a=fixture(),b=fixture(),c=fixture(),d=fixture();t.after(()=>[a,b,c,d].forEach(f=>f.close()));
 a.owner.commands.save(source('source-device'));for(const f of [b,c,d])f.owner.commands.save(source('target-device'));
 const mutation=a.replica.next()!,injected=/injected/;
 const rows=(f:typeof b)=>JSON.stringify(f.db.prepare('SELECT * FROM feed_sources').all());
 type Wire={project:{id:string};facts:Record<string,{feed_sources:Record<string,unknown>[]}>};
 const foreign=structuredClone(mutation.value) as Wire;foreign.project.id='other';
 c.replica.receive({...mutation,value:foreign,revision:1});assert.throws(()=>c.replica.resolve(mutation.key,'remote'));
 assert.equal(c.owner.query.get('project','source').name,'target-device','a description of another project never lands');
 // Decision 105 keeps what this version does not know, but a row naming another project is refused even where the column is not declared.
 const otherRow=structuredClone(mutation.value) as Wire;Object.values(otherRow.facts)[0]!.feed_sources[0]!.project_id='other';
 d.replica.receive({...mutation,value:otherRow,revision:1});assert.throws(()=>d.replica.resolve(mutation.key,'remote'),/replica_scope_mismatch/);
 assert.equal(d.owner.query.get('project','source').name,'target-device');
 // A newer device's row may carry fields this version has no column for, here named like connection state.
 const value=structuredClone(mutation.value) as Wire;
 Object.assign(Object.values(value.facts)[0]!.feed_sources[0]!,{connection_ref:'injected-reference',connection_id:'injected-connection',token:'injected-token'});
 b.replica.receive({...mutation,value,revision:1});
 assert.equal(b.replica.conflicts().length,1,'the target has its own unsent setup');
 b.replica.resolve(mutation.key,'remote');
 const stored=b.owner.query.get('project','source');assert.equal(stored.name,'source-device');
 assert.equal(stored.connection_ref,'target-device-reference');assert.equal(stored.config.connection_id,'target-device-connection');
 assert.doesNotMatch(rows(b),injected,'what it has no column for never becomes a column');
 // The next copy this device sends carries them back as they came, and still none of its own connection state.
 b.owner.commands.save({...source('edited-device'),name:'source-device edited'});
 const sent=JSON.stringify(b.replica.next()!.value);
 for(const field of ['"connection_ref":"injected-reference"','"connection_id":"injected-connection"','"token":"injected-token"'])assert.ok(sent.includes(field),field);
 assert.doesNotMatch(sent,/target-device-reference|target-device-connection|edited-device-reference|edited-device-connection/,'this device\'s setup is never sent');
});
test('S-131 PCSYNC-14/17 Sources restores retirement without reviving pulls and rollback retains target setup',t=>{
 const a=fixture(),b=fixture();t.after(()=>[a,b].forEach(f=>f.close()));a.owner.commands.save(source('source-device'));b.owner.commands.save(source('target-device'));
 const original=b.owner.query.get('project','source'),wire=a.section.read(),valid=b.section.validate(wire);valid.feed_sources![0]!.name=null;
 assert.throws(()=>replicaTransaction(b.port,()=>{b.section.write(valid);}));assert.deepEqual(b.owner.query.get('project','source'),original);
 const at='2026-10-18T01:00:00.000Z';a.owner.commands.retire('project','source','retain_history',at);const retired=b.section.validate(a.section.read());replicaTransaction(b.port,()=>{b.section.write(retired);});
 const value=b.owner.query.get('project','source');assert.equal(sourceDeletedAt(value),at);assert.equal(value.enabled,false);assert.deepEqual(value.schedule,{mode:'manual'});assert.equal(value.connection_ref,null);assert.equal(b.owner.events.list('project').length,2);
});
