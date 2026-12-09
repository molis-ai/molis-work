import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { ProjectCopyAsset } from '@molis-ai/molis-work-contracts/services/placement';
import { artifactOriginalSource, artifactProjectCopyOwnerId } from '@molis-ai/molis-work-module-artifacts';
import { applySqliteBaseline, assertSqliteLibraryReady, bindDatabaseSpace, LocalSqliteStorage, namespacedReplicaDatabase,
  initializeReplica, queueReplicaChange, readDatabaseSpace, readStorageSpace, replicaSchemaSql, STORAGE_SPACE_SCHEMA_SQL,
  type ReplicaDatabase, type ReplicaInputValue, type ReplicaOutputValue } from '@molis-ai/molis-work-storage';

export const header = 'team_copy', parts = 'team_copy_parts';
export const partSize = 64 * 1024;
export const refused = () => new ActionError('actions.conflict', '团队项目复制内容与当前空间或所有者不匹配');
export const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
export interface CopyEntry {owner:string; plugin:string; publisher:string; signature:string; asset:ProjectCopyAsset}
export interface Original {digest:string; size:number; chunks:string[]}
export interface CopyPacket {project:string; space:string; entries:CopyEntry[]; originals:Original[]}
const baseline = {version:1, schema:STORAGE_SPACE_SCHEMA_SQL + replicaSchemaSql(header) + replicaSchemaSql(parts) +
  'CREATE TABLE team_copy_items (journal TEXT, key TEXT, value TEXT NOT NULL, restored INTEGER NOT NULL, PRIMARY KEY(journal,key));'};

export function withCopyStage<T>(home:string, spaceId:string, check:()=>void, run:(db:ReplicaDatabase)=>T):T {
  check();
  const space = readStorageSpace(home);
  if (space?.kind !== 'team' || space.spaceId !== spaceId) throw refused();
  const path = join(home, 'team-project-copies.db');
  assertSqliteLibraryReady(path);
  const file = new LocalSqliteStorage(path);
  try {
    applySqliteBaseline(file.db, path, baseline);
    bindDatabaseSpace(file.db, space);
    const db:ReplicaDatabase = {exec:sql=>file.db.exec(sql), prepare:sql=>file.db.prepare<ReplicaInputValue[],Record<string,ReplicaOutputValue>>(sql)};
    for (const journal of [header,parts]) initializeReplica(namespacedReplicaDatabase(db,journal));
    check();
    return run(db);
  } finally { file.close(); }
}

export function pendingTeamCopyProjects(home:string):Set<string> {
  const ids=new Set<string>();
  const space=readStorageSpace(home);
  const path=join(home,'team-project-copies.db');
  if(space?.kind!=='team'||!existsSync(path))return ids;
  assertSqliteLibraryReady(path);
  const file=new LocalSqliteStorage(path,{readonly:true});
  try{
    if(readDatabaseSpace(file.db)?.spaceId!==space.spaceId)throw refused();
    for(const row of file.db.prepare('SELECT key FROM team_copy_items WHERE journal=? AND restored=0').all(header) as {key:string}[])ids.add(JSON.parse(row.key)[0]);
    return ids;
  }finally{file.close();}
}

export function putCopyItem(db:ReplicaDatabase, journal:string, key:string, value:unknown, origin:boolean) {
  const prior = db.prepare('SELECT value FROM team_copy_items WHERE journal=? AND key=?').get(journal,key);
  if (prior) {
    if (!isDeepStrictEqual(JSON.parse(String(prior.value)),value)) throw refused();
    return;
  }
  db.prepare('INSERT INTO team_copy_items(journal,key,value,restored) VALUES(?,?,?,?)').run(journal,key,JSON.stringify(value),Number(origin));
  if (origin) queueReplicaChange(namespacedReplicaDatabase(db,journal),key);
}

export function artifactCopyEntry(project:string, asset:ProjectCopyAsset):CopyEntry {
  const value=asset.value as {bundle:{projectId:string}};
  if (value.bundle.projectId!==project) throw refused();
  return {owner:artifactProjectCopyOwnerId,plugin:'',publisher:'',signature:'',
    asset:{key:asset.key,value:{bundle:value.bundle,sourceProjectId:project}}};
}

// Only references returned by the artifact owner after validating the fork reach its file reader.
export async function stageProjectCopy(home:string, packet:CopyPacket, refs:Map<string,number>, check:()=>void) {
  const write=(journal:string,key:string,value:unknown)=>withCopyStage(home,packet.space,check,db=>{
    db.exec('BEGIN IMMEDIATE');
    try { putCopyItem(db,journal,key,value,true); check(); db.exec('COMMIT'); }
    catch(error){db.exec('ROLLBACK');throw error;}
  });
  for(const [digest,size] of refs){
    const ref:Original={digest,size,chunks:[]};
    const source=artifactOriginalSource(home,packet.project,ref,check);
    const hash=createHash('sha256');
    for(let offset=0;offset<size;offset+=partSize){
      const data=Buffer.alloc(Math.min(partSize,size-offset));
      if(await source.readPart!(offset,data)!==data.length) throw refused();
      hash.update(data);
      const chunk=sha(data);
      ref.chunks.push(chunk);
      write(parts,JSON.stringify([packet.project,chunk]),{project:packet.project,space:packet.space,chunk,data:data.toString('hex')});
    }
    if(hash.digest('hex')!==digest) throw refused();
    packet.originals.push(ref);
  }
  write(header, JSON.stringify([packet.project]),packet);
}
