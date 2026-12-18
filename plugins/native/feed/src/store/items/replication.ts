import {feedErrors,FEED_CONTENT_REPLICA_ID,FEED_ITEM_PROVIDERS,type FeedItemProvider} from '../../contract/feed.js';
import type {ProjectReplicaDefinition,ProjectReplicaRow,ProjectReplicaRows} from '@molis-ai/molis-work-contracts/platform/sync-transport';
const dispositions=['inbox','saved','promoted','archived'];
const date=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const id=(v:unknown)=>typeof v==='string'&&!!v.trim();
const nullableText=(v:unknown)=>v===null||typeof v==='string';
const evidence=/^molis-work-evidence\/sha256\/[a-f0-9]{64}$/;
const researchRef=/^research:\S+$/;
const validContentRef=(ref:string)=>evidence.test(ref)||researchRef.test(ref);
const itemColumns='item_id source_id signal_id signal_revision kind title summary body source_kind source_label provider external_id url origin_status priority tags_json author disposition ignored_from ignored_attention_json read_at revision source_created_at source_updated_at imported_at updated_at'.split(' ');
const materialColumns='material_id item_id canonical_url title source_name published_at preview content_hash content_ref content_available content_type character_count captured_at provenance_json imported_at updated_at'.split(' ');
/**
 * Only saved messages/materials/dispositions and fixed history. No Provider/Listener/Attention or execution facts: an ignored item names
 * the Inbox entries ignoring closed (`ignored_attention_json`), Feed's own, so undoing it puts them back; the entries travel on their own.
 * The check is the shape and the types; a title or summary is as long as this device stored it (no business length).
 */
export function feedContentReplicationDefinition():ProjectReplicaDefinition{
 return {id:FEED_CONTENT_REPLICA_ID,assetKind:'project_feed',tables:[
  {name:'feed_items',columns:itemColumns,keys:['item_id']},
  {name:'feed_materials',columns:materialColumns,keys:['material_id']},
  {name:'feed_item_events',columns:'event_id item_id type payload_json at'.split(' '),keys:['event_id']},
 ],journalTypes:[],receiptOperations:[],sequenceFields:[],validate,
 // A copy may lack the column (decision 105): its rows keep this device's value, whose body is already here.
 contentRefs(rows){return [...new Set(rows.feed_materials!.flatMap(r=>typeof r.content_ref==='string'&&evidence.test(r.content_ref)?[r.content_ref]:[]))].sort();},
 // Only an ignored item says where it was: a copy from a version without those columns keeps this device's values on its rows
 // (decision 105), so a row that is not ignored there is written saying nothing.
 restore(rows,local){const previous=new Map(local.feed_items!.map(r=>[r.item_id,r]));return {...rows,feed_items:rows.feed_items!.map(r=>r.disposition==='archived'?r:{...r,ignored_from:null,ignored_attention_json:'[]'}).map(r=>{const old=previous.get(r.item_id);if(!old)return r;const revision=Math.max(Number(r.revision),Number(old.revision)+1);if(!Number.isSafeInteger(revision))invalid();return {...r,revision};})};},
 };
}
/** Where an ignored item was (schema.ts): a destination and the Inbox entries ignoring closed. Any other row's are cleared by `restore`. */
function ignoredShape(r:ProjectReplicaRow):void{
 if(r.disposition!=='archived')return;
 if(r.ignored_from!==null&&!['inbox','saved','promoted'].includes(String(r.ignored_from)))invalid();
 const kept:unknown=JSON.parse(String(r.ignored_attention_json));
 if(!Array.isArray(kept))invalid();
 for(const e of kept as unknown[]){const o=e as Record<string,unknown>;if(!o||typeof o!=='object'||Array.isArray(o)||!id(o.entry_id)||!id(o.reason)||!['open','in_progress'].includes(String(o.status))||!o.detail||typeof o.detail!=='object'||Array.isArray(o.detail))invalid();}
}
function jsonObject(value:unknown):void{const v=JSON.parse(String(value));if(!v||typeof v!=='object'||Array.isArray(v))invalid();}
function strings(row:ProjectReplicaRow,keys:readonly string[]):void{if(keys.some(k=>typeof row[k]!=='string'))invalid();}
function validate(rows:ProjectReplicaRows):void{
 const items=new Map<string,ProjectReplicaRow>(),dedupe=new Set<string>(),signals=new Set<string>();
 for(const r of rows.feed_items!){
  strings(r,['kind','title','summary','source_kind','source_label','origin_status','priority']);
  if(!FEED_ITEM_PROVIDERS.includes(r.provider as FeedItemProvider))invalid();
  if(!id(r.item_id)||items.has(String(r.item_id))||!dispositions.includes(String(r.disposition))||!Number.isSafeInteger(r.revision)||Number(r.revision)<1||['source_id','signal_id','body','external_id','url','author'].some(k=>!nullableText(r[k]))||['source_created_at','source_updated_at'].some(k=>r[k]!==null&&!date(r[k]))||['imported_at','updated_at'].some(k=>!date(r[k]))||r.read_at!==null&&!date(r.read_at))invalid();
  if(r.signal_id===null?r.signal_revision!==null:!Number.isSafeInteger(r.signal_revision)||Number(r.signal_revision)<1)invalid();
  const tags:unknown=JSON.parse(String(r.tags_json));if(!Array.isArray(tags)||tags.some(v=>typeof v!=='string'))invalid();
  ignoredShape(r);
  if(r.source_id!==null&&r.external_id!==null){const key=JSON.stringify([r.source_id,r.external_id]);if(dedupe.has(key))invalid();dedupe.add(key);}
  if(r.signal_id!==null){if(signals.has(String(r.signal_id)))invalid();signals.add(String(r.signal_id));}items.set(String(r.item_id),r);
 }
 for(const r of rows.feed_materials!){
  strings(r,['title','source_name','preview']);if(!id(r.material_id)||!items.has(String(r.item_id))||['canonical_url','content_hash','content_ref','content_type'].some(k=>!nullableText(r[k]))||!date(r.imported_at)||!date(r.updated_at)||['published_at','captured_at'].some(k=>r[k]!==null&&!date(r[k]))||![0,1].includes(r.content_available as number)||r.character_count!==null&&(!Number.isSafeInteger(r.character_count)||Number(r.character_count)<0))invalid();
  if(r.content_ref!==null&&!validContentRef(String(r.content_ref))||r.content_available===1&&r.content_ref===null)invalid();jsonObject(r.provenance_json);
 }
 const events=['created','updated','read','restored','saved','promoted','archived','inbox','deleted'].map(v=>'feed_item.'+v);
 for(const r of rows.feed_item_events!){if(!id(r.event_id)||!id(r.item_id)||!events.includes(String(r.type))||!date(r.at))invalid();jsonObject(r.payload_json);}
}
function invalid():never{throw feedErrors.request_invalid('Invalid replicated Feed item, material, state or history', { key: 'common.error.invalid' });}
