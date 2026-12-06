import type {DatabaseSync} from 'node:sqlite';
import type {BlueprintPartOrigin} from '@molis-ai/molis-work-contracts/modules/characters';
import {PERSONAL_SPACE_PROJECT_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {normalizeMemberSections} from './roles.js';
import {syncError} from './sync-errors.js';

export function invalid():never {
  throw syncError('invalid','角色同步内容无效');
}
export function object(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))invalid();
  return value as Record<string,unknown>;
}
export function exactOptional(value:Record<string,unknown>,required:readonly string[],optional:readonly string[]=[]):void{
  if(required.some(key=>!Object.hasOwn(value,key))
    ||Object.keys(value).some(key=>!required.includes(key)&&!optional.includes(key)))invalid();
}
function text(value:unknown,max=200):string{
  if(typeof value!=='string'||!value.trim()||value.length>max)invalid();
  return value;
}
function date(value:unknown):string{
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))invalid();
  return value;
}

export type RoleKey =
  | {kind:'character';id:string}
  | {kind:'personal_roles'}
  | {kind:'project_roles';projectId:string};
export function roleKey(key:string,actorId:string):RoleKey{
  const parts:unknown=JSON.parse(key);
  if(!Array.isArray(parts)||parts.length!==3||parts[0]!==actorId)invalid();
  if(parts[1]==='character')return {kind:'character',id:text(parts[2])};
  if(parts[1]==='personal_roles'&&parts[2]==='')return {kind:'personal_roles'};
  if(parts[1]==='project_roles'&&parts[2]!==PERSONAL_SPACE_PROJECT_ID)return {kind:'project_roles',projectId:text(parts[2],80)};
  return invalid();
}

export function roleOrigin(input:unknown):BlueprintPartOrigin|null{
  if(input===null)return null;
  const value=object(input),source=object(value.source),part_id=text(value.part_id,500);
  exactOptional(value,['source','part_id']);
  if(source.kind==='package'){
    exactOptional(source,['kind','plugin_id']);
    return {part_id,source:{kind:'package',plugin_id:text(source.plugin_id,500)}};
  }
  if(source.kind==='draft'){
    exactOptional(source,['kind','draft_id','revision']);
    if(typeof source.revision!=='number'||!Number.isSafeInteger(source.revision)||source.revision<1)invalid();
    return {part_id,source:{kind:'draft',draft_id:text(source.draft_id,500),revision:source.revision}};
  }
  return invalid();
}

function savedSection(value:unknown,section:'work_style'|'capabilities'){
  const row=object(value);
  if(section==='work_style'){
    exactOptional(row,['instructions']);
    if(typeof row.instructions!=='string')invalid();
    return normalizeMemberSections({work_style:{instructions:row.instructions}}).work_style;
  }
  exactOptional(row,['host_tools'],['action_tools']);
  return normalizeMemberSections({capabilities:row as Parameters<typeof normalizeMemberSections>[0]['capabilities']}).capabilities;
}

function memberSections(input:unknown){
  const value=object(input);
  exactOptional(value,['work_style','capabilities']);
  const read=(section:'work_style'|'capabilities')=>{
    const row=object(value[section]);
    if(row.mode==='follow'){
      exactOptional(row,['mode']);
      return {mode:'follow'};
    }
    exactOptional(row,['mode','acknowledged','value']);
    if(row.mode!=='override')invalid();
    return {mode:'override',acknowledged:savedSection(row.acknowledged,section),value:savedSection(row.value,section)};
  };
  return {work_style:read('work_style'),capabilities:read('capabilities')};
}

function personalRef(input:unknown){
  const ref=object(input);
  exactOptional(ref,['kind','character_id']);
  if(ref.kind!=='personal')invalid();
  return text(ref.character_id);
}

function projectMemberRef(input:unknown){
  const ref=object(input);
  exactOptional(ref,['kind','member_id']);
  if(ref.kind!=='project')invalid();
  return text(ref.member_id);
}

function memberSnapshot(input:unknown){
  const row=object(input);
  exactOptional(row,['member_id','character_id','state','sections','origin','created_at','updated_at']);
  if(row.state!=='active'&&row.state!=='disabled'&&row.state!=='removed')invalid();
  return {member_id:text(row.member_id),character_id:text(row.character_id),state:row.state,sections:memberSections(row.sections),
    origin:roleOrigin(row.origin),created_at:date(row.created_at),updated_at:date(row.updated_at)};
}

function adoptionReceipt(input:unknown,projectId:string|null,members:ReadonlyMap<string,string>,originals:Set<string>){
  const value=object(input),role=object(value.role);
  exactOptional(value,['outcome','origin','role']);
  if((value.outcome!=='created'&&value.outcome!=='reused')||roleOrigin(value.origin)===null
    ||(role.state!=='active'&&role.state!=='disabled'))invalid();
  roleOrigin(role.origin);
  if(projectId===null){
    exactOptional(role,['layer','state','current','origin']);
    if(role.layer!=='personal')invalid();
    originals.add(personalRef(role.current));
  }else{
    exactOptional(role,['layer','state','current','origin','sections']);
    const ref=object(role.current),sections=object(role.sections);
    exactOptional(ref,['kind','member_id','original']);
    if(role.layer!=='project'||ref.kind!=='project'||members.get(text(ref.member_id))!==personalRef(ref.original))invalid();
    exactOptional(sections,['work_style','capabilities']);
    for(const name of ['work_style','capabilities']){
      const section=object(sections[name]);
      if(section.mode==='follow')exactOptional(section,['mode']);
      else{
        exactOptional(section,['mode','original_changed']);
        if(section.mode!=='override'||typeof section.original_changed!=='boolean')invalid();
      }
    }
  }
  return value;
}

const memberFields='member_id,character_id,state,sections,origin,created_at,updated_at';

export function readRoleScope(db:DatabaseSync,actorId:string,spaceId:string,projectId:string|null){
  const members=projectId===null?[]:db.prepare(`SELECT ${memberFields} FROM character_members WHERE owner_actor_id=? AND project_id=? ORDER BY member_id`)
    .all(actorId,projectId).map(row=>({...row,sections:JSON.parse(String(row.sections)),origin:row.origin===null?null:JSON.parse(String(row.origin))}));
  const row=db.prepare('SELECT selection,updated_at FROM character_defaults WHERE owner_actor_id=? AND project_id=?').get(actorId,projectId??'');
  const selection=row?{selection:JSON.parse(String(row.selection)),updated_at:row.updated_at}:null;
  const adoptions=db.prepare('SELECT request_id,request_digest,receipt,created_at FROM character_adoptions WHERE owner_actor_id=? AND scope=? ORDER BY request_id')
    .all(actorId,projectId??PERSONAL_SPACE_PROJECT_ID).map(row=>({...row,receipt:JSON.parse(String(row.receipt))}));
  return members.length||selection||adoptions.length?{format:1,spaceId,projectId,members,default:selection,adoptions}:null;
}

/** A scope's live members, default and adoption receipts have references that must change together. */
export function applyRoleScope(db:DatabaseSync,actorId:string,spaceId:string,projectId:string|null,input:unknown){
  let members:ReturnType<typeof memberSnapshot>[]=[];
  let defaultRole:{selection:Record<string,unknown>;updated_at:string}|null=null;
  let adoptions:{id:string;digest:string;receipt:Record<string,unknown>;created:string}[]=[];
  if(input!==null){
    const wire=object(input);
    exactOptional(wire,['format','spaceId','projectId','members','default','adoptions']);
    if(wire.format!==1||wire.spaceId!==spaceId||wire.projectId!==projectId||!Array.isArray(wire.members)||!Array.isArray(wire.adoptions))invalid();
    if(projectId===null&&wire.members.length)invalid();
    members=wire.members.map(memberSnapshot);
    const refs=new Map<string,string>(),active=new Set<string>(),originals=new Set<string>();
    for(const member of members){
      if(refs.has(member.member_id)||member.state!=='removed'&&active.has(member.character_id))invalid();
      refs.set(member.member_id,member.character_id);
      originals.add(member.character_id);
      if(member.state!=='removed')active.add(member.character_id);
      if(db.prepare('SELECT 1 FROM character_members WHERE member_id=? AND (owner_actor_id<>? OR project_id<>?)').get(member.member_id,actorId,projectId))invalid();
    }
    if(wire.default!==null){
      const row=object(wire.default),selection=object(row.selection);
      exactOptional(row,['selection','updated_at']);
      if(projectId===null)originals.add(personalRef(selection));
      else if(selection.kind==='assistant')exactOptional(selection,['kind']);
      else if(!refs.has(projectMemberRef(selection)))invalid();
      defaultRole={selection,updated_at:date(row.updated_at)};
    }
    const requests=new Set<string>();
    adoptions=wire.adoptions.map(input=>{
      const row=object(input);
      exactOptional(row,['request_id','request_digest','receipt','created_at']);
      const id=text(row.request_id,500);
      if(requests.has(id)||typeof row.request_digest!=='string'||!/^[0-9a-f]{64}$/u.test(row.request_digest))invalid();
      requests.add(id);
      return {id,digest:row.request_digest,receipt:adoptionReceipt(row.receipt,projectId,refs,originals),created:date(row.created_at)};
    });
    for(const id of originals){
      const row=db.prepare('SELECT owner_actor_id FROM character_records WHERE character_id=?').get(id);
      if(row&&row.owner_actor_id!==actorId)throw syncError('scope','角色原件不属于当前用户');
      if(!row)throw syncError('dependencies','角色原件还未同步');
    }
  }

  if(projectId!==null)db.prepare('DELETE FROM character_members WHERE owner_actor_id=? AND project_id=?').run(actorId,projectId);
  db.prepare('DELETE FROM character_defaults WHERE owner_actor_id=? AND project_id=?').run(actorId,projectId??'');
  db.prepare('DELETE FROM character_adoptions WHERE owner_actor_id=? AND scope=?').run(actorId,projectId??PERSONAL_SPACE_PROJECT_ID);

  const writeMember=db.prepare(`INSERT INTO character_members(owner_actor_id,project_id,${memberFields}) VALUES (?,?,?,?,?,?,?,?,?)`);
  for(const member of members){
    writeMember.run(actorId,projectId,member.member_id,member.character_id,member.state,JSON.stringify(member.sections),
      member.origin?JSON.stringify(member.origin):null,member.created_at,member.updated_at);
  }
  if(defaultRole)db.prepare('INSERT INTO character_defaults(owner_actor_id,project_id,selection,updated_at) VALUES (?,?,?,?)')
    .run(actorId,projectId??'',JSON.stringify(defaultRole.selection),defaultRole.updated_at);
  const writeReceipt=db.prepare('INSERT INTO character_adoptions(owner_actor_id,scope,request_id,request_digest,receipt,created_at) VALUES (?,?,?,?,?,?)');
  for(const row of adoptions)writeReceipt.run(actorId,projectId??PERSONAL_SPACE_PROJECT_ID,row.id,row.digest,JSON.stringify(row.receipt),row.created);
}
