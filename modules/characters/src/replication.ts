import { syncError } from './sync-errors.js';
import type { DatabaseSync } from "node:sqlite";
import type { CharacterRecord } from "@molis-ai/molis-work-contracts/modules/characters";
import {PERSONAL_SPACE_PROJECT_ID} from "@molis-ai/molis-work-contracts/platform/actions";
import type {AggregateReplicaContext} from "@molis-ai/molis-work-storage";
import {applyRoleScope,exactOptional,invalid,object,readRoleScope,roleKey,roleOrigin} from "./role-replication.js";
import { parseCharacterContent } from "@molis-ai/molis-work-contracts/modules/characters";
import type { SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import {
  createSqliteReplica,
  initializeReplica,
  namespacedReplicaDatabase,
  readDatabaseSpace,
  replicaMarkSql,
  replicaTransaction,
  queueReplicaChange,
} from "@molis-ai/molis-work-storage";

function parseRecord(value: unknown, id: string, actorId: string): CharacterRecord {
  const x = object(value);
  exactOptional(x, ["character_id", "owner_actor_id", "state", "title", "instructions", "host_tools", "created_at", "updated_at"], ["action_tools", "import_snapshot"]);
  if (x.character_id !== id || x.owner_actor_id !== actorId
    || !["active", "disabled", "tombstoned"].includes(String(x.state))
    || typeof x.created_at !== "string" || !Number.isFinite(Date.parse(x.created_at))
    || typeof x.updated_at !== "string" || !Number.isFinite(Date.parse(x.updated_at))) invalid();
  let parsed: ReturnType<typeof parseCharacterContent>;
  try {
    parsed = parseCharacterContent(x);
  } catch { invalid(); }
  return {
    character_id: id,
    owner_actor_id: actorId,
    state: x.state as CharacterRecord["state"],
    title: parsed.title,
    instructions: x.instructions as string,
    host_tools: parsed.host_tools,
    created_at: x.created_at as string,
    updated_at: x.updated_at as string,
    ...(parsed.action_tools === undefined ? {} : { action_tools: parsed.action_tools }),
    ...(parsed.import_snapshot === undefined ? {} : { import_snapshot: parsed.import_snapshot }),
  };
}

/** The baseline owns every trigger. A local store has no active replica state, so its writes do not enqueue uploads. */
const roleTables = ["character_records", "character_origins", "character_members", "character_defaults", "character_adoptions"] as const;
function keyExpression(table:typeof roleTables[number],row:string){
  const owner=`${row}.owner_actor_id`;
  if(table==="character_records"||table==="character_origins")return `json_array(${owner},'character',${row}.character_id)`;
  const project=table==="character_adoptions"?`${row}.scope`:`${row}.project_id`;
  const personal=table==="character_adoptions"?`${project}='${PERSONAL_SPACE_PROJECT_ID}'`:table==="character_defaults"?`${project}=''`:"0";
  return `CASE WHEN ${personal} THEN json_array(${owner},'personal_roles','') ELSE json_array(${owner},'project_roles',${project}) END`;
}

export const CHARACTERS_SYNC_TRIGGERS = roleTables.flatMap(table=>(["INSERT", "UPDATE", "DELETE"] as const).map(event=>{
  const row=event==="DELETE"?"OLD":"NEW";
  const mark=replicaMarkSql(keyExpression(table,row),"1=1","characters");
  const prefix=table==="character_records"?"characters":table;
  return `CREATE TRIGGER ${prefix}_sync_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN ${mark} END;`;
})).join("\n");

export function initializeCharactersReplication(db: DatabaseSync): void {
  const ledger=namespacedReplicaDatabase(db,"characters");
  replicaTransaction(db,()=>{
    if(!initializeReplica(ledger))return;
    const seen=new Set<string>();
    for(const table of roleTables){
      for(const row of db.prepare(`SELECT DISTINCT ${keyExpression(table,"owned")} AS key FROM ${table} owned ORDER BY key`).all()){
        const key=String(row.key);
        if(seen.has(key))continue;
        seen.add(key);
        queueReplicaChange(ledger,key);
      }
    }
  });
}

export function createCharactersReplica(db: DatabaseSync, actorId: string, context: AggregateReplicaContext): SyncReplicaAdapter {
  const binding=readDatabaseSpace(db);
  if(binding?.kind!=="personal"||binding.spaceId!==context.spaceId)throw syncError("scope","角色不属于当前个人空间");
  const keys=(key:string)=>roleKey(key,actorId);
  const scopeOf=(key:ReturnType<typeof keys>)=>key.kind==="project_roles"?key.projectId:null;
  const projectAllowed=(key:ReturnType<typeof keys>)=>key.kind!=="project_roles"||context.canUploadProject(key.projectId);
  return createSqliteReplica(namespacedReplicaDatabase(db,"characters"),{
    authorize:context.authorize,
    conflictState:context.conflictState,
    belongsToProject(key,projectId){return scopeOf(keys(key))===projectId;},
    authorizeKey(key,value){
      const scoped=keys(key);
      if(value===undefined&&!projectAllowed(scoped))throw syncError("scope","角色项目当前不可用");
      if(scoped.kind!=="character"&&value!==null&&value!==undefined){
        const wire=object(value);
        if(wire.spaceId!==context.spaceId||wire.projectId!==scopeOf(scoped))throw syncError("scope","角色同步内容不属于当前空间或项目");
      }
    },
    canUpload(key){
      context.authorize();
      try{return projectAllowed(keys(key));}catch{return false;}
    },
    read(key){
      const scoped=keys(key);
      if(scoped.kind!=="character")return readRoleScope(db,actorId,context.spaceId,scopeOf(scoped));
      const row=db.prepare("SELECT owner_actor_id,record FROM character_records WHERE character_id=?").get(scoped.id);
      if(!row)return null;
      if(row.owner_actor_id!==actorId)throw syncError("scope","角色标识已属于另一位用户");
      const record=parseRecord(JSON.parse(String(row.record)),scoped.id,actorId);
      const provenance=db.prepare("SELECT origin FROM character_origins WHERE character_id=? AND owner_actor_id=?").get(scoped.id,actorId);
      return {format:1,spaceId:context.spaceId,record,...(provenance?{origin:roleOrigin(JSON.parse(String(provenance.origin)))}:{})};
    },
    apply(key,value){
      const scoped=keys(key);
      if(scoped.kind!=="character"){
        if(scoped.kind==="project_roles"&&!projectAllowed(scoped)){
          if(value!==null)throw syncError("dependencies","角色所在项目还未同步或当前不可用");
          // A known recycled project may clear its roles, but an absent project is never recreated.
          try{context.project(scoped.projectId);}catch{context.authorize();return;}
        }
        applyRoleScope(db,actorId,context.spaceId,scopeOf(scoped),value);
        context.authorize();
        return;
      }
      const id=scoped.id;
      const current=db.prepare("SELECT owner_actor_id FROM character_records WHERE character_id=?").get(id);
      if(current&&current.owner_actor_id!==actorId)throw syncError("scope","角色标识已属于另一位用户");
      const previousOrigin=db.prepare("SELECT owner_actor_id FROM character_origins WHERE character_id=?").get(id);
      if(previousOrigin&&previousOrigin.owner_actor_id!==actorId)throw syncError("scope","角色来源已属于另一位用户");
      if(value===null){
        db.prepare("DELETE FROM character_origins WHERE character_id=? AND owner_actor_id=?").run(id,actorId);
        db.prepare("DELETE FROM character_records WHERE character_id=? AND owner_actor_id=?").run(id,actorId);
        context.authorize();
        return;
      }
      const wire=object(value);
      exactOptional(wire,["format","spaceId","record"],["origin"]);
      if(wire.format!==1||wire.spaceId!==context.spaceId)invalid();
      const record=parseRecord(wire.record,id,actorId);
      const origin=roleOrigin(wire.origin??null);
      db.prepare(`INSERT INTO character_records(character_id,owner_actor_id,updated_at,record) VALUES (?,?,?,?)
        ON CONFLICT(character_id) DO UPDATE SET updated_at=excluded.updated_at,record=excluded.record`)
        .run(id,actorId,record.updated_at,JSON.stringify(record));
      if(origin)db.prepare(`INSERT INTO character_origins(character_id,owner_actor_id,origin) VALUES (?,?,?)
        ON CONFLICT(character_id) DO UPDATE SET origin=excluded.origin`).run(id,actorId,JSON.stringify(origin));
      else db.prepare("DELETE FROM character_origins WHERE character_id=? AND owner_actor_id=?").run(id,actorId);
      context.authorize();
    },
  });
}
