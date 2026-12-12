import { PPT_PLUGIN_ID } from "./contract.js";
import { syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { syncError } from "./sync-errors.js";
import { PPT_PLUGIN_ID, PPT_SUBJECT_KIND } from "./contract.js";
import type { SyncAggregateDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";


export const pptAggregates:readonly SyncAggregateDefinition[]=[{
  kind: PPT_SUBJECT_KIND, copy: { kind: `${PPT_PLUGIN_ID}:${PPT_SUBJECT_KIND}` }, table: "presentations",
  columns: ["id", "title", "description", "color_primary", "color_background", "color_text", "slides_json", "created_at", "updated_at"],
  children: [], versionColumn: "version",
  validate({record:r}){
    for(const k of ['id','title','description','slides_json'])check(typeof r[k]==='string');
    check(String(r.id).trim().length>0);
    for(const k of ['created_at','updated_at'])check(typeof r[k]==='string'&&Number.isFinite(Date.parse(r[k])));
    for(const k of ['color_primary','color_background','color_text'])check(typeof r[k]==='string'&&/^#[0-9a-f]{6}$/i.test(r[k]));
    const slides:unknown=JSON.parse(String(r.slides_json));check(Array.isArray(slides)&&slides.length>0);
    const ids=new Set<string>();
    slides.forEach((s,i)=>{
      check(s&&typeof s==='object'&&!Array.isArray(s)&&['bullets','id','notes','order','title'].every(k=>k in s)&&Object.keys(s).every(k=>['bullets','id','notes','order','title','added_at_version','changed_at_version','copy_of'].includes(k)));
      // The merge stamps (packages/plugin-sdk item-merge) and the mark on a copy kept from a save both sides changed.
      for(const k of ['added_at_version','changed_at_version'])check(s[k]===undefined||(Number.isSafeInteger(s[k])&&s[k]>=0));
      check(s.copy_of===undefined||(typeof s.copy_of==='string'&&s.copy_of.length>0));
      check(typeof s.id==='string'&&s.id.trim().length>0&&!exceedsCharacters(s.id,80)&&!ids.has(s.id));ids.add(s.id);
      check(s.order===i+1&&typeof s.title==='string'&&typeof s.notes==='string');
      check(Array.isArray(s.bullets)&&s.bullets.every((v:unknown)=>typeof v==='string'));
    });
  },
}];
function check(value:unknown):asserts value{if(!value)throw syncError("invalid",'ppt.error.sync_record_invalid');}

export const pptSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "presentations", title: "演示稿", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: PPT_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(pptAggregates),
  }],
};
