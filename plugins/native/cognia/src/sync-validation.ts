import { contentHash, decodeFile, safeRelativePath } from './content.js';
import { cogniaErrors, requireCognia, type Domain, type Material, type Source } from './types.js';
import type { StoredDraft } from './drafts.js';
export interface KnowledgeVersion { material:Material;data:string }
export interface KnowledgeGraph { domains:Domain[];sources:Source[];materials:Material[];versions:KnowledgeVersion[];drafts:{draft:StoredDraft;archived:number}[] }
export function syncObject(value:unknown):Record<string,unknown>{requireCognia(value&&typeof value==='object'&&!Array.isArray(value),'Expected a knowledge sync object', { key: 'common.error.invalid' });return value as Record<string,unknown>;}
function exact(value:Record<string,unknown>,keys:readonly string[]){requireCognia(Object.keys(value).sort().join(',')===[...keys].sort().join(','),'Unexpected fields in a knowledge sync record', { key: 'common.error.invalid' });}
const text=(value:unknown,max=1000000)=>typeof value==='string'&&value.length<=max;
const id=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=200;
const stamp=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const strings=(value:unknown)=>Array.isArray(value)&&value.length<=10000&&value.every(v=>text(v,1000));
function unique<T>(values:T[],identity:(v:T)=>string){const keys=values.map(identity);requireCognia(new Set(keys).size===keys.length,'Duplicate knowledge sync record', { key: 'common.error.invalid' });}
function material(value:unknown):Material {
 const m=syncObject(value);exact(m,['id','source_id','path','domain_id','role','revision','hash','bytes','updated_at','mime','body','title','tags','aliases','frontmatter',...(m.edited===undefined?[]:['edited'])]);
 requireCognia(id(m.id)&&id(m.source_id)&&(m.domain_id===null||id(m.domain_id))&&['material','wiki','index','log','attachment'].includes(String(m.role))&&Number.isSafeInteger(m.revision)&&Number(m.revision)>0&&Number.isSafeInteger(m.bytes)&&Number(m.bytes)>=0&&text(m.hash,64)&&/^[a-f0-9]{64}$/.test(String(m.hash))&&stamp(m.updated_at)&&text(m.title,10000)&&strings(m.tags)&&strings(m.aliases)&&text(m.frontmatter,2000000)&&text(m.mime,200)&&text(m.body,2000000)&&(m.edited===undefined||m.edited===true),'Invalid synced material fields', { key: 'common.error.invalid' });safeRelativePath(m.path);return value as Material;
}
/** One owner-consistent graph: fixed citations, deleted-material versions and draft adoption share identities. */
export function validateKnowledgeGraph(value:unknown):KnowledgeGraph {
 try{return validatedGraph(value);}catch(error){if(error&&typeof error==='object'&&'code' in error&&typeof error.code==='string'&&error.code.startsWith('cognia.'))throw error;throw cogniaErrors.invalid('Malformed knowledge sync record', { key: 'common.error.invalid' });}
}
function validatedGraph(value:unknown):KnowledgeGraph {
 const graph=syncObject(value);exact(graph,['domains','sources','materials','versions','drafts']);
 for(const rows of Object.values(graph))requireCognia(Array.isArray(rows)&&rows.length<=100000,'Invalid knowledge sync collection', { key: 'common.error.invalid' });
 const g=value as KnowledgeGraph;unique(g.domains,d=>d.id);unique(g.domains,d=>d.name);unique(g.sources,s=>s.id);unique(g.materials,m=>m.id);unique(g.versions,v=>JSON.stringify([v.material?.id,v.material?.revision]));unique(g.drafts,d=>d.draft?.id);
 const domains=new Set(g.domains.map(d=>d.id)),sources=new Set(g.sources.map(s=>s.id));
 for(const d of g.domains){const row=syncObject(d);exact(row,['id','name']);requireCognia(id(d.id)&&typeof d.name==='string'&&!!d.name.trim(),'Invalid synced domain', { key: 'common.error.invalid' });}
 for(const s of g.sources){const row=syncObject(s);exact(row,['id','name','kind','locator','domain_id']);requireCognia(id(s.id)&&typeof s.name==='string'&&!!s.name.trim()&&['obsidian','llm-wiki','markdown'].includes(s.kind)&&['upload','manual','knowledge'].includes(s.locator)&&(s.domain_id===null||domains.has(s.domain_id)),'Invalid synced source or local directory locator', { key: 'common.error.invalid' });}
 const versions=new Map<string,Material>();
 for(const version of g.versions){exact(syncObject(version),['material','data']);const m=material(version.material),decoded=decodeFile({path:m.path,data:version.data});
  requireCognia(decoded.bytes.length===m.bytes&&contentHash(decoded.bytes)===m.hash&&decoded.body===m.body&&decoded.mime===m.mime,'Stored version does not match its original file', { key: 'common.error.invalid' });versions.set(JSON.stringify([m.id,m.revision]),m);
 }
 unique(g.materials,m=>JSON.stringify([m.source_id,m.path]));
 for(const m of g.materials){material(m);const fixed=versions.get(JSON.stringify([m.id,m.revision]));requireCognia(fixed&&JSON.stringify(fixed)===JSON.stringify(m)&&sources.has(m.source_id)&&(m.domain_id===null||domains.has(m.domain_id)),'Current material lacks a matching version, source or domain', { key: 'common.error.invalid' });}
 for(const entry of g.drafts){exact(syncObject(entry),['draft','archived']);const d=syncObject(entry.draft);
  const flags=['uncited','json_invalid','truncated'].filter(key=>d[key]!==undefined);
  const fields=['id','title','body','domain_id','references','mode','saved_id','created_at',...(d.earlier_ids===undefined?[]:['earlier_ids']),...flags];exact(d,fields);
  requireCognia([0,1].includes(entry.archived)&&id(d.id)&&typeof d.title==='string'&&typeof d.body==='string'&&stamp(d.created_at)&&['synthesize','query'].includes(String(d.mode))&&(d.domain_id===null||domains.has(String(d.domain_id)))&&(d.saved_id===null||id(d.saved_id))&&(d.earlier_ids===undefined||Array.isArray(d.earlier_ids)&&d.earlier_ids.every(id))&&flags.every(key=>d[key]===true)&&Array.isArray(d.references),'Invalid synced draft', { key: 'common.error.invalid' });
  unique(entry.draft.references,r=>r.label);
  for(const reference of entry.draft.references){exact(syncObject(reference),['label','material_id','revision','title','path','body']);const fixed=versions.get(JSON.stringify([reference.material_id,reference.revision]));requireCognia(typeof reference.label==='string'&&/^S[1-9][0-9]*$/.test(reference.label)&&fixed&&reference.title===fixed.title&&reference.path===fixed.path&&reference.body===fixed.body,'Draft citation does not match a fixed version', { key: 'common.error.invalid' });}
 }
 return g;
}
