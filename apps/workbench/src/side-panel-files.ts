import { keywordFields } from "./browser/knowledge/keyword-fields.js";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SidePanelPrimitives } from "./side-panel.js";
import { SIDE_FILE_SOURCES_CLIENT_SCRIPT } from "./side-file-sources-client.js";
import { renderMaterialsTools } from "./materials-reader-client.js";

/**
 * The 资料 tab of the side panel (specs/archive/side-panel P3, P8; specs/project-knowledge §8.1, formerly 文件). Lists the file
 * sources plugins declare here with how far each piece's card is organized, finds pieces by their content through
 * `knowledge.search` while filtering, shows a piece's card above its preview, and imports files and online documents. Previews
 * one file; "open in its plugin" goes through the same open target system search uses. Other surfaces (the
 * Assistant's work, a plugin page) open a preview here with `molis:side-open { tab: "files", target }`, where the
 * target names a declared source and subject, or carries a preview of its own (`{ preview: { title, media_type, text | url } }`).
 */
export function renderSideFiles({ readText, icon }: SidePanelPrimitives): string {
  return `<div class="side-files" data-side-files-root>
      <section class="side-files-browse" data-side-files-browse aria-label="${uiText("workbench.side-panel-files.file-list")}">
        <div class="side-files-head">
          <label class="side-files-filter">${icon("search")}<input type="search" data-side-files-filter placeholder="${uiText("workbench.side-panel-files.find-knowledge")}" aria-label="${uiText("workbench.side-panel-files.find-knowledge")}" autocomplete="off"></label>
          <button class="side-files-tool" type="button" data-knowledge-import-open aria-label="${uiText("workbench.side-panel-files.import")}" title="${uiText("workbench.side-panel-files.import")}">${icon("upload")}</button>
          <button class="side-files-tool" type="button" data-side-files-action="refresh" aria-label="${uiText("workbench.side-panel-files.refresh-list")}" title="${uiText("workbench.side-panel-files.refresh-list")}">${icon("refresh")}</button>
        </div>
        <div class="side-files-list" data-side-files-list aria-busy="true"><p class="side-files-note">${uiText("workbench.side-panel-files.loading-materials")}</p></div>
      </section>
      ${renderKnowledgeImportDialog(readText)}
      <template data-side-files-icon>${icon("file")}</template>
      <section class="side-files-preview" data-side-files-preview aria-label="${uiText("workbench.side-panel-files.file-preview")}" hidden>
        <header class="side-files-preview-head">
          <button class="side-files-tool side-files-back" type="button" data-side-files-action="back" aria-label="${uiText("workbench.side-panel-files.back-files")}" title="${uiText("workbench.side-panel-files.back-files")}">${icon("chevron-left")}</button>
          <div class="side-files-preview-title"><strong data-side-files-title></strong><small data-side-files-meta></small></div>
          <span class="side-files-handlers" data-side-files-handlers hidden></span>
          <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-side-files-action="open" hidden>${icon("external")}<span>${uiText("workbench.side-panel-files.open-its-plugin")}</span></button>
        </header>
        <section class="side-files-card" data-side-files-card aria-label="${uiText("workbench.side-panel-files.card")}" hidden></section>
        ${renderMaterialsTools("side-materials")}
        <div class="side-files-body" data-side-files-body tabindex="0"></div>
      </section>
    </div>`;
}

/**
 * Importing into project knowledge from the side panel (specs/project-knowledge PMAT-14): files (several, a folder, or dropped
 * on the list) and online documents, each saved through the 成果库's import (`/api/artifacts/import`) and organized after.
 * Bound by the knowledge bundle (`src/browser/knowledge/import.ts`).
 */
function renderKnowledgeImportDialog(_L: SidePanelPrimitives["readText"]): string {
  return `<dialog class="mw-dialog mw-dialog--form knowledge-import" data-knowledge-import-dialog aria-labelledby="knowledge-import-title">
        <form method="dialog" class="knowledge-import-form" data-knowledge-import-form>
          <header><h2 id="knowledge-import-title">${uiText("workbench.side-panel-files.import")}</h2><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-knowledge-import-close>${uiText("common.control.close")}</button></header>
          <p class="knowledge-import-intro">${uiText("workbench.side-panel-files.imported-files-documents-saved-project-where-its-agents")}</p>
          <div class="knowledge-import-kinds" role="radiogroup" aria-label="${uiText("workbench.side-panel-files.sources")}">
            <label><input type="radio" name="kind" value="files" checked> ${uiText("workbench.side-panel-files.local-file")}</label>
            <label><input type="radio" name="kind" value="online"> ${uiText("workbench.side-panel-files.online-document")}</label>
          </div>
          <div class="knowledge-import-files" data-knowledge-import-local>
            <div class="knowledge-import-drop" data-knowledge-import-drop>
              <span>${uiText("workbench.side-panel-files.drop-files-folders-here")}</span>
              <label class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.side-panel-files.choose-file")}<input type="file" multiple hidden data-knowledge-import-pick></label>
              <label class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.side-panel-files.choose-folder")}<input type="file" multiple webkitdirectory hidden data-knowledge-import-folder></label>
            </div>
            <p class="knowledge-import-help">${uiText("workbench.side-panel-files.import-help")}</p>
            <ul class="knowledge-import-picked" data-knowledge-import-picked></ul>
          </div>
          <div class="knowledge-import-online" data-knowledge-import-online hidden>
            <label>${uiText("workbench.side-panel-files.document-source")}<select class="mw-select" name="source" data-knowledge-import-source></select></label>
            <label>${uiText("workbench.side-panel-files.account-connection")}<select class="mw-select" name="connection_id" data-knowledge-import-connection></select></label>
            <p class="knowledge-import-help" data-knowledge-import-connection-note></p>
            <label>${uiText("workbench.side-panel-files.document-url")}<input class="mw-input" name="url" type="url" autocomplete="off" spellcheck="false" placeholder="https://" data-knowledge-import-url></label>
          </div>
          <p class="knowledge-import-status" data-knowledge-import-status role="status" aria-live="polite"></p>
          <footer><button class="mw-btn mw-btn--secondary mw-btn--md" type="button" data-knowledge-import-close>${uiText("common.control.cancel")}</button>
            <button class="mw-btn mw-btn--primary mw-btn--md" type="button" data-knowledge-import-submit>${uiText("workbench.side-panel-files.imported")}</button></footer>
        </form>
      </dialog>`;
}

export const SIDE_FILES_STYLES = String.raw`
.side-files{display:grid;grid-template-columns:minmax(0,1fr);flex:1;min-height:0}
.side-files-browse,.side-files-preview{display:flex;flex-direction:column;min-height:0;min-width:0}
.side-files-browse[hidden],.side-files-preview[hidden]{display:none}
.side-files-head{display:flex;align-items:center;gap:4px;flex:none;padding:8px;border-bottom:1px solid var(--line)}
.side-files-filter{display:flex;align-items:center;gap:6px;flex:1;min-width:0;height:32px;padding:0 10px;border-radius:8px;background:var(--wash,var(--nav-hover));color:var(--muted)}
.side-files-filter svg{width:14px;height:14px;flex:none}
.side-files-filter input{flex:1;min-width:0;border:0;background:transparent;color:var(--ink);font:inherit;font-size:13px;outline:none}
.side-files-filter:focus-within{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-files-tool{display:inline-grid;place-items:center;flex:none;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint),color var(--dur-hover) var(--ease-quint)}
.side-files-tool svg{width:16px;height:16px}
.side-files-tool:hover{background:var(--nav-hover);color:var(--ink)}
.side-files-tool:focus-visible,.side-files-row:focus-visible,.side-files-body:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-files-list{flex:1;min-height:0;overflow:auto;padding:4px 0 12px}
.side-files-note{margin:16px;color:var(--muted);font-size:13px;line-height:1.6}
.side-files-group{margin:8px 0 0}
.side-files-group>h3{display:flex;align-items:center;gap:6px;margin:0;padding:8px 14px 4px;color:var(--muted);font-size:12px;font-weight:500}
.side-files-folder{margin:0;padding:6px 14px 2px 22px;color:var(--faint,var(--muted));font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-files-row{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:4px 14px 4px 22px;border:0;background:transparent;color:var(--ink);font:inherit;font-size:13px;text-align:left;cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint)}
.side-files-row:hover{background:var(--nav-hover)}
.side-files-row[aria-current=true]{background:var(--nav-active)}
.side-files-row svg{width:15px;height:15px;flex:none;color:var(--muted)}
.side-files-row span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-files-row small{flex:none;color:var(--faint,var(--muted));font-size:11px}
.side-files-more{margin:4px 14px;font-size:12px}
.side-files-preview-head{display:flex;align-items:center;gap:6px;flex:none;padding:6px 8px;border-bottom:1px solid var(--line)}
.side-files-preview-title{display:grid;flex:1;min-width:0}
.side-files-preview-title strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500}
.side-files-preview-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:11px}
.side-files-preview-head .mw-btn[hidden]{display:none}
.side-files-handlers{display:inline-flex;align-items:center;gap:4px;flex:none}
.side-files-handlers[hidden]{display:none}
.side-files-body{position:relative;flex:1;min-height:0;overflow:auto;padding:16px 20px 32px;font-size:13px;line-height:1.7;color:var(--ink)}
.side-files-body pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.side-files-body img{display:block;max-width:100%;height:auto;margin:0 auto;border-radius:8px}
.side-files-body iframe{display:block;width:100%;height:100%;min-height:480px;border:0;border-radius:8px}
.side-files-body.is-frame{padding:0;overflow:hidden}
.side-files-body.is-frame iframe{border-radius:0;min-height:0}
.side-files-body h1,.side-files-body h2,.side-files-body h3{margin:1.2em 0 .5em;line-height:1.35;font-weight:600}
.side-files-body h1{font-size:20px}.side-files-body h2{font-size:17px}.side-files-body h3{font-size:15px}
.side-files-body :is(p,ul,ol,blockquote){margin:0 0 .8em}
.side-files-body blockquote{padding-left:12px;border-left:3px solid var(--line);color:var(--ink-soft,var(--ink))}
.side-files-body code{padding:1px 4px;border-radius:4px;background:var(--wash,var(--nav-hover));font:12px var(--font-mono,ui-monospace,monospace)}
.side-files-body a{color:var(--accent)}
.side-files-body .file-preview-table{overflow:auto;border:1px solid var(--line);border-radius:8px}
.side-files-body .file-preview-table table{border-collapse:collapse;min-width:100%;font-size:12px}
.side-files-body .file-preview-table :is(th,td){border-width:0 0 1px;padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap;max-width:320px;overflow:hidden;text-overflow:ellipsis}
.side-files-body .file-preview-table th{position:sticky;top:0;background:var(--paper);font-weight:600}
.side-files-truncated,.side-files-problem{margin:0 0 12px;padding:8px 12px;border-radius:8px;background:var(--wash,var(--nav-hover));color:var(--ink-soft,var(--ink));font-size:12px}
.side-files-source{margin:0 0 12px;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.side-files-link{padding:0;border:0;background:none;color:var(--accent);font:inherit;text-align:left;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.side-files-link:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:2px}
.side-files-state{flex:none;padding:0 6px;border-radius:4px;background:color-mix(in srgb,var(--tone-attention,var(--amber)) 12%,transparent);color:var(--ink-soft,var(--ink));font-size:11px}
.side-files-hit span{display:grid;gap:1px}
.side-files-hit strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.side-files-hit em{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px;font-style:normal}
.side-files-card{flex:none;display:grid;gap:6px;padding:10px 20px;border-bottom:1px solid var(--line);font-size:12px}
.side-files-card[hidden]{display:none}
.side-files-card p{margin:0;overflow-wrap:anywhere}
.side-files-card-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.side-files-card-error{color:var(--tone-blocked,var(--red))}
.side-files-card-error[hidden]{display:none}
.side-files-card-brief{color:var(--ink);line-height:1.6}
.side-files-card-words{color:var(--muted)}
.side-files-card-actions{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.side-files-card-keep{display:inline-flex;align-items:center;gap:6px;margin-left:auto;color:var(--ink-soft,var(--ink))}
.side-files-card-form{display:grid;gap:8px}
.side-files-card-form label{display:grid;gap:4px;color:var(--ink-soft,var(--ink))}
.side-files-card-form :is(.mw-input,.mw-textarea){width:100%;font-size:13px}
.side-materials-tools{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:4px;flex:none;padding:6px 12px;border-bottom:1px solid var(--line)}
.side-materials-tools[hidden],.side-materials-held[hidden]{display:none}
.side-materials-menu:popover-open{position:fixed;inset:auto;margin:0}
.side-materials-held{display:inline-flex;align-items:center;gap:2px;min-width:0;max-width:100%;padding-left:8px;border-radius:6px;background:var(--wash,var(--nav-hover));color:var(--ink-soft,var(--ink));font-size:12px}
.side-materials-held span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-materials-held .side-files-tool{width:24px;height:24px}
.side-materials-add{margin-left:auto}
.side-materials-problem{flex-basis:100%;margin:2px 0 0;color:var(--tone-blocked,var(--red));font-size:12px}
.side-materials-problem[hidden]{display:none}
.side-materials-passages{position:absolute;z-index:2;top:100%;left:8px;right:8px;max-height:260px;margin:4px 0 0;padding:4px;overflow:auto;list-style:none;border:1px solid var(--line);border-radius:8px;background:var(--paper);box-shadow:var(--lift-3);font-size:12px}
.side-materials-passages:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-materials-passages li{padding:6px 8px;border-radius:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.side-materials-passages li:is([aria-selected="true"],:hover){background:var(--nav-hover)}
.side-files-body .side-materials-text+.side-materials-text{margin-top:0}
.side-materials-more{margin:12px 0 0}
dialog.mw-dialog.knowledge-import{width:min(520px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;padding:20px}
.knowledge-import-form{display:grid;gap:14px}
.knowledge-import-form header{display:flex;align-items:center;justify-content:space-between;gap:12px}
.knowledge-import-form h2{margin:0;font-size:15px;font-weight:var(--weight-title,600)}
.knowledge-import-intro,.knowledge-import-help{margin:0;color:var(--muted);font-size:12px;line-height:1.6}
.knowledge-import-kinds{display:flex;gap:16px;font-size:13px}
.knowledge-import-files,.knowledge-import-online{display:grid;gap:10px}
.knowledge-import-files[hidden],.knowledge-import-online[hidden]{display:none}
.knowledge-import-drop{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:20px 12px;border:1px dashed var(--line);border-radius:10px;color:var(--muted);font-size:13px;text-align:center}
.knowledge-import-drop.is-over{border-color:var(--action,var(--accent));background:var(--nav-hover)}
.knowledge-import-picked{display:grid;gap:2px;max-height:180px;margin:0;padding:0;overflow:auto;list-style:none;font-size:12px}
.knowledge-import-picked li{display:flex;justify-content:space-between;gap:8px;padding:3px 0}
.knowledge-import-picked li span{flex:none;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.knowledge-import-picked li small{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
.knowledge-import-picked li.is-failed small{color:var(--tone-blocked,var(--red))}
.knowledge-import-picked li.is-done small{color:var(--tone-done,var(--green))}
.knowledge-import-online label{display:grid;gap:6px;font-size:13px}
.knowledge-import-online :is(.mw-select,.mw-input){width:100%}
.knowledge-import-status{margin:0;min-height:1em;color:var(--muted);font-size:12px}
.knowledge-import-form footer{display:flex;justify-content:flex-end;gap:8px}
@container side-panel (min-width:720px){
 .side-files{grid-template-columns:minmax(220px,300px) minmax(0,1fr)}
 .side-files-browse{border-right:1px solid var(--line)}
 .side-files-browse[hidden]{display:flex}
 .side-files-back{display:none}
}
`;

/** Factory: the Workbench passes `route`, `readText`, `openRecord(surface, id)` (the search open target) and the shared `kit` (the file preview and `materialsReader`, built once in initialization). */
// Shipped without its full-line comments and indentation (they stay in this source).
export const SIDE_FILES_FACTORY_SCRIPT = String.raw`(host) => {
  const root=document.querySelector('[data-side-files-root]');
  if(!root||document.body.hasAttribute('data-pane-embedded'))return;
  const { readText } = host;
  const $=(selector)=>root.querySelector(selector);
  const list=$('[data-side-files-list]'),filter=$('[data-side-files-filter]'),browse=$('[data-side-files-browse]'),preview=$('[data-side-files-preview]');
  const body=$('[data-side-files-body]'),title=$('[data-side-files-title]'),meta=$('[data-side-files-meta]'),openButton=$('[data-side-files-action="open"]'),handlersBox=$('[data-side-files-handlers]');
  const esc=${escapeHtml};
  const icons={file:root.querySelector('[data-side-files-icon]')?.innerHTML||''};
  const cardBox=$('[data-side-files-card]');
  let sources=[],entries=new Map(),loading=null,current=null,currentFileTarget=null,wide=false,states=new Map(),modelReady=true,found=null,searchTimer=0,searchId=0;
  const get=(path)=>molisWorkRequest(host.route(path),{fallback:globalThis.t.text("workbench.side-panel-files.file-could-not-be-read")});
  const post=(path,body)=>molisWorkRequest(host.route(path),{body,fallback:globalThis.t.text("workbench.side-panel-files.that-did-not-finish")});
  ${SIDE_FILE_SOURCES_CLIENT_SCRIPT}
  // How far each piece's card is organized (project knowledge): only what needs the person's eye is shown on a row.
  const stateText=(item)=>!item?'':item.excluded?globalThis.t.text("workbench.side-panel-files.kept-agents"):item.state==='pending'?(modelReady?globalThis.t.text("workbench.side-panel-files.sorting"):globalThis.t.text("workbench.side-panel-files.waiting")):item.state==='failed'?globalThis.t.text("workbench.side-panel-files.failed"):item.state==='over_quota'?globalThis.t.text("workbench.side-panel-files.over-allowance"):item.changed?globalThis.t.text("workbench.side-panel-files.new-suggestion"):'';
  const stateOf=(kind,id)=>states.get(kind+'\u0000'+id);
  const sizeText=(bytes)=>bytes==null?'':bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(bytes<10240?1:0)+' KB':(bytes/1048576).toFixed(1)+' MB';
  // Where the listed pieces stand, asked of project knowledge by their keys (materials-ui-contract §6): not every card of the project.
  const loadStates=async(items,into)=>{
    const subjects=items.map(item=>item.subject).filter(Boolean);
    for(let at=0;at<subjects.length;at+=500){
      const result=await post('/api/knowledge/states',{subjects:subjects.slice(at,at+500)}).catch(()=>null);
      if(result)modelReady=result.model_ready!==false;
      for(const item of result?.states||[])into.set(item.kind+'\u0000'+item.id,item);
    }
    return into;
  };
  const load=async()=>{
    if(loading)return loading;
    loading=(async()=>{
      list.setAttribute('aria-busy','true');
      try{
        // Every source and its first page in one request (N52), then the states of what it listed.
        const read=await readSideFileSources(get);
        states=await loadStates([...read.pages.values()].flatMap(held=>held.items),new Map());
        sources=read.sources;entries=read.pages;
      }catch(error){sources=[];list.innerHTML='<p class="side-files-note">'+esc(error.message)+'</p>';return;}
      finally{list.setAttribute('aria-busy','false');loading=null;}
      paint();
    })();
    return loading;
  };
  const more=async(sourceId)=>{
    const held=entries.get(sourceId);if(!held?.next)return;
    try{
      const page=(await get('/api/side/files/entries?source='+encodeURIComponent(sourceId)+'&cursor='+encodeURIComponent(held.next))).page;
      if(entries.get(sourceId)!==held)return;
      await loadStates(page.entries,states);
      if(entries.get(sourceId)!==held)return;
      entries.set(sourceId,{items:[...held.items,...page.entries],next:page.next_cursor,error:null});paint();
    }catch(error){
      if(entries.get(sourceId)!==held)return;
      entries.set(sourceId,{...held,error:error?.message||globalThis.t.text("workbench.side-panel-files.file-could-not-be-read")});paint();
    }
  };
  const paint=()=>{
    // The search is sent as typed; only this local name match compares lowercased copies.
    const query=filter.value.trim(),match=query.toLowerCase();
    const groups=sources.map(source=>{
      const held=entries.get(source.id)||{items:[],next:null,error:null};
      const items=held.items.filter(item=>!match||(item.title+' '+item.folder.join('/')).toLowerCase().includes(match));
      if(!items.length&&!held.error)return '';
      const byFolder=new Map();for(const item of items){const key=item.folder.join(' / ');if(!byFolder.has(key))byFolder.set(key,[]);byFolder.get(key).push(item);}
      const rows=[...byFolder.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([folder,rows])=>(folder?'<p class="side-files-folder">'+esc(folder)+'</p>':'')+rows.map(item=>{
        const on=current&&current.source===source.id&&current.kind===item.subject.kind&&current.id===item.subject.id;
        const state=stateText(stateOf(item.subject.kind,item.subject.id));
        return '<button class="side-files-row" type="button" data-side-file data-source="'+esc(source.id)+'" data-kind="'+esc(item.subject.kind)+'" data-id="'+esc(item.subject.id)+'" aria-current="'+(on?'true':'false')+'">'+icons.file+'<span title="'+esc(item.title)+'">'+esc(item.title)+'</span>'+(state?'<small class="side-files-state">'+esc(state)+'</small>':'')+'<small>'+esc(sizeText(item.size))+'</small></button>';
      }).join('')).join('');
      return '<section class="side-files-group"><h3>'+esc(source.title)+'</h3>'+(held.error?'<p class="side-files-note">'+esc(held.error)+'</p>':'')+rows+(held.next&&!query?'<button class="mw-btn mw-btn--ghost mw-btn--sm side-files-more" type="button" data-side-files-more="'+esc(source.id)+'">'+esc(globalThis.t.text("workbench.side-panel-files.load-more"))+'</button>':'')+'</section>';
    }).join('');
    // Pieces found by their content and cards (knowledge.search: what an agent asking the same words finds), above the names that match.
    const hits=query&&found&&found.query===query?found.cards.map(card=>'<button class="side-files-row side-files-hit" type="button" data-knowledge-hit data-kind="'+esc(card.subject.kind)+'" data-id="'+esc(card.subject.id)+'" data-surface="'+esc(card.open?.surface||'')+'" data-open="'+esc(card.open?.id||'')+'">'+icons.file+'<span><strong title="'+esc(card.title)+'">'+esc(card.title)+'</strong><em>'+esc(card.hint||card.brief||'')+'</em></span><small>'+esc(card.plugin_title)+'</small></button>').join(''):'';
    const hitGroup=hits?'<section class="side-files-group"><h3>'+esc(globalThis.t.text("workbench.side-panel-files.found-content"))+'</h3>'+hits+'</section>':'';
    const searching=query&&(!found||found.query!==query);
    const issue=query&&!searching&&found.error?'<p class="side-files-note" role="alert">'+esc(globalThis.t.text("workbench.side-panel-files.search-error"))+' <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-side-files-action="retry-search">'+esc(globalThis.t.text("common.control.retry"))+'</button></p>':'';
    list.innerHTML=(issue+hitGroup+groups)||'<p class="side-files-note">'+esc(searching?globalThis.t.text("workbench.side-panel-files.searching-contents"):query?globalThis.t.text("workbench.side-panel-files.nothing-found"):sources.length?globalThis.t.text("workbench.side-panel-files.these-plugins-have-no-pieces-yet"):globalThis.t.text("workbench.side-panel-files.no-pieces"))+'</p>';
  };
  const find=(source,kind,id)=>(entries.get(source)?.items||[]).find(item=>item.subject.kind===kind&&item.subject.id===id);
  const show=(on)=>{preview.hidden=!on;browse.hidden=on&&!wide;};
  const openLabel=openButton.querySelector('span');
  // A file of the project's folders opens in the main area's reader; another plugin's object in that plugin.
  const setOpen=(target)=>{openButton.hidden=!target;openButton.dataset.surface=target?.surface||'';openButton.dataset.id=target?.id||'';if(openLabel)openLabel.textContent=target?.surface==='materials'?globalThis.t.text("workbench.side-panel-files.open-main"):globalThis.t.text("workbench.side-panel-files.open-its-plugin");};
  const fileTargetOf=(item,content)=>{
    const name=(content?.title||item?.title||'').trim();
    const folder=Array.isArray(item?.folder)&&item.folder.length?item.folder.join('/')+'/':'';
    const path=(content?.path||item?.path||(folder&&name?folder+name:name)||'').trim();
    const mime=(content?.media_type||item?.media_type||'').trim();
    const size=typeof item?.size==='number'?item.size:undefined;
    const base64=content?.encoding==='base64'&&typeof content?.data==='string'?content.data:undefined;
    return {...(name?{name}:{}),...(path?{path}:{}),...(mime?{mime_type:mime}:{}),...(size!==undefined?{size_bytes:size}:{}),...(base64?{content_base64:base64}:{})};
  };
  const handlerLabel=(mode,plugin)=>{
    if(mode==='import')return globalThis.t.text("workbench.file-handlers.import-with-plugin",{plugin});
    if(mode==='export')return globalThis.t.text("workbench.file-handlers.export-with-plugin",{plugin});
    return globalThis.t.text("workbench.file-handlers.open-in-plugin",{plugin});
  };
  const paintFileHandlers=(target)=>{
    currentFileTarget=target;
    if(!handlersBox)return;
    const matched=target?globalThis.molisFileHandlers?.match?.(target,'any')||[]:[];
    const seen=new Set(),buttons=[];
    for(const entry of matched){
      const plugin=entry.plugin_name||entry.surface_id;
      const modes=[...(entry.handler.preview_view?['preview']:[]),...(entry.handler.import_action?['import']:[]),...(entry.handler.export_action?['export']:[])];
      for(const mode of modes){
        const key=entry.surface_id+'\u0000'+mode;
        if(seen.has(key))continue;
        seen.add(key);
        buttons.push('<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-side-files-handler data-handler-surface="'+esc(entry.surface_id)+'" data-handler-mode="'+esc(mode)+'">'+esc(handlerLabel(mode,plugin))+'</button>');
      }
    }
    handlersBox.innerHTML=buttons.join('');
    handlersBox.hidden=!buttons.length;
  };
  // Only same-origin relative paths and raster inline images: a preview never loads another site, a script scheme, control-char scheme-relative bypasses, or a script-bearing data URL (C-05/C-10).
  const safeUrl=(url)=>{
    if(typeof url!=='string'||!url)return '';
    for(let i=0;i<url.length;i++){const c=url.charCodeAt(i);if(c<=0x1f||c===0x7f)return '';}
    if(/^data:image\/(png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/= ]+$/.test(url))return url;
    if(!/^\/(?![\/\\])/.test(url))return '';
    if(typeof URL==='function'){
      try{
        const base=globalThis.location?.origin&&globalThis.location.origin!=='null'?globalThis.location.origin:'http://127.0.0.1';
        const parsed=new URL(url,base);
        if(parsed.origin!==base||!parsed.pathname.startsWith('/'))return '';
        return parsed.pathname+parsed.search+parsed.hash;
      }catch{return '';}
    }
    return url;
  };
  // PDF iframe is un-sandboxed so the built-in PDF viewer can render; restrict strictly to same-origin /api/side/files/raw?... (C-05/C-10).
  const safePdfUrl=(url)=>{
    const checked=safeUrl(url);
    if(!checked||checked.startsWith('data:'))return '';
    const q=checked.indexOf('?');
    if(q<0||q===checked.length-1)return '';
    const pathname=checked.slice(0,q);
    const search=checked.slice(q).split('#')[0];
    if(/\\|%2f|%5c/i.test(pathname)||pathname.split('/').some(seg=>seg==='.'||seg==='..'))return '';
    if(!/^(?:\/projects\/[^\/?#]+)?\/api\/side\/files\/raw$/.test(pathname))return '';
    if(typeof URL==='function'){
      try{
        const base=globalThis.location?.origin&&globalThis.location.origin!=='null'?globalThis.location.origin:'http://127.0.0.1';
        const parsed=new URL(pathname+search,base);
        if(parsed.origin!==base||!/^(?:\/projects\/[^\/]+)?\/api\/side\/files\/raw$/.test(parsed.pathname)||parsed.search.length<=1)return '';
        return parsed.pathname+parsed.search;
      }catch{return '';}
    }
    return pathname+search;
  };
  // The shared preview renderer (design system), the same one the 成果库 uses: Markdown, CSV as a table, plain text.
  const {renderFilePreview,materialsReader}=host.kit;
  const render=(file,note)=>{
    body.classList.remove('is-frame');
    // Where a handed-over page came from: the page itself opens again in the side panel's browser.
    const source=/^https?:\/\//.test(file.source_url||'')?'<p class="side-files-source">'+esc(globalThis.t.text("workbench.side-panel-files.original-page"))+esc(globalThis.t.text("common.punctuation.label-separator"))+'<button class="side-files-link" type="button" data-side-files-action="source" data-url="'+esc(file.source_url)+'">'+esc(file.source_url)+'</button></p>':'';
    const type=file.media_type||'text/plain';
    const safeFileUrl=safeUrl(file.url);
    const pdfUrl=safePdfUrl(file.url)||(file.encoding==='base64'?safePdfUrl(file.raw):'');
    const download=type==='text/plain'&&safeFileUrl.startsWith('/')?'<a class="side-files-link" download href="'+esc(safeFileUrl)+'">'+esc(readText("workbench.browser-ui.download-original-file"))+'</a>':'';
    const head=source+download+(note?'<p class="side-files-problem">'+esc(note)+'</p>':'')+(file.truncated?'<p class="side-files-truncated">'+esc(globalThis.t.text("workbench.side-panel-files.only-beginning-shown-open-its-plugin-full-content"))+'</p>':'');
    if(type==='application/pdf'&&pdfUrl){body.classList.add('is-frame');body.innerHTML=head+'<iframe title="'+esc(file.title)+'" src="'+esc(pdfUrl)+'"></iframe>';return;}
    if(safeFileUrl&&/^image\//.test(type)){body.innerHTML=head+'<img alt="'+esc(file.title)+'" src="'+esc(safeFileUrl)+'">';return;}
    if(file.encoding==='base64'&&/^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(type)&&typeof file.data==='string'&&/^[A-Za-z0-9+/=\s]+$/.test(file.data)){body.innerHTML=head;const img=document.createElement('img');img.alt=file.title||'';img.src='data:'+type+';base64,'+file.data.replace(/\s+/g,'');body.append(img);return;}
    if(file.encoding==='base64'){body.innerHTML=head+'<p class="side-files-note">'+esc(globalThis.t.text("workbench.side-panel-files.kind-file-type-cannot-be-previewed-here-can",{type}))+'</p>';return;}
    body.innerHTML=head+(note&&!file.data?'':renderFilePreview({...file,truncated:false},{escape:esc,text:readText}));
  };
  // A file of the project's folders opens in the platform's reader: quote, pin, read on, add to the task (materials-ui-contract §4).
  const reader=materialsReader({name:'side-materials',ports:true,esc,body,tools:$('[data-side-materials-tools]'),held:$('[data-side-materials-held]'),problem:$('[data-side-materials-problem]'),post,renderFile:(file)=>render(file)});
  const showCardError=(container,error)=>{
    if(!container)return;
    let status=container.querySelector?.('[data-side-card-error]');
    if(!status&&typeof document.createElement==='function'){
      status=document.createElement('p');status.className='side-files-card-error';status.setAttribute('data-side-card-error','');status.setAttribute('role','alert');
      const actions=container.querySelector?.('.side-files-card-actions');
      if(actions?.parentNode===container&&typeof container.insertBefore==='function')container.insertBefore(status,actions);
      else container.append?.(status);
    }
    if(status){status.hidden=false;molisWorkRequest.show(status,error);}
  };
  // The piece's card above its preview: how far it is organized, its brief and keywords, and what the person can do with it.
  const showCard=async(kind,id,request)=>{
    cardBox.hidden=true;cardBox.replaceChildren();
    let card=null;
    try{card=(await get('/api/knowledge/card?kind='+encodeURIComponent(kind)+'&id='+encodeURIComponent(id))).card;}
    catch(error){
      if(current!==request)return;
      cardBox.innerHTML='<p class="side-files-card-error" data-side-card-error role="alert"></p>';
      cardBox.hidden=false;
      const status=cardBox.querySelector('[data-side-card-error]');
      if(status)molisWorkRequest.show(status,error);
      return;
    }
    if(!card||current!==request)return;
    paintCard(card,false);
  };
  const paintCard=(card,editing)=>{
    const state=stateText({state:card.state,excluded:card.excluded,changed:!!card.suggestion})||(card.state==='listed'?globalThis.t.text("workbench.side-panel-files.title-only"):globalThis.t.text("workbench.side-panel-files.organized"));
    const words=globalThis.format.list.text(card.keywords||[]);
    cardBox.innerHTML=editing
      ?'<form class="side-files-card-form" data-side-card-form><label>'+esc(globalThis.t.text("workbench.side-panel-files.title"))+'<input class="mw-input" name="title" value="'+esc(card.title)+'" required></label><label>'+esc(globalThis.t.text("workbench.side-panel-files.brief"))+'<textarea class="mw-textarea" name="brief" rows="3">'+esc(card.brief)+'</textarea></label><div>'+esc(globalThis.t.text("workbench.side-panel-files.keyword"))+'<div data-keyword-fields></div></div><p class="side-files-card-error" data-side-card-error role="alert" hidden></p><div class="side-files-card-actions"><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">'+esc(globalThis.t.text("workbench.side-panel-files.save-card"))+'</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="cancel">'+esc(globalThis.t.text("common.control.cancel"))+'</button></div></form>'
      :'<p class="side-files-card-head"><span class="mw-badge mw-badge--neutral">'+esc(state)+'</span>'+(card.state==='failed'&&card.error?'<span class="side-files-card-error">'+esc(card.error)+'</span>':'')+'</p><p class="side-files-card-error" data-side-card-error role="alert" hidden></p>'+(card.brief?'<p class="side-files-card-brief">'+esc(card.brief)+'</p>':'')+(words?'<p class="side-files-card-words">'+esc(words)+'</p>':'')
        +'<div class="side-files-card-actions"><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="edit">'+esc(globalThis.t.text("workbench.side-panel-files.edit-card"))+'</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="organize">'+esc(globalThis.t.text("workbench.side-panel-files.organize-again"))+'</button><label class="side-files-card-keep"><input type="checkbox" data-side-card="exclude"'+(card.excluded?' checked':'')+'> '+esc(globalThis.t.text("workbench.side-panel-files.kept-agents"))+'</label></div>';
    if(editing){
      const form=cardBox.querySelector('[data-side-card-form]');
      form.readKeywords=(${keywordFields})(()=>{const input=document.createElement('textarea');form.querySelector('[data-keyword-fields]').append(input);return input;},globalThis.t.text("workbench.side-panel-files.keyword"),card.keywords||[]);
    }
    cardBox.hidden=false;cardBox.dataset.kind=card.subject.kind;cardBox.dataset.id=card.subject.id;cardBox.cardRecord=card;
  };
  const cardAction=async(action,control)=>{
    const card=cardBox.cardRecord;if(!card)return;
    let updated=null;
    const status=cardBox.querySelector?.('[data-side-card-error]');
    if(status){status.hidden=true;status.replaceChildren?.();}
    try{
      if(action==='edit'){paintCard(card,true);cardBox.querySelector('input')?.focus();return;}
      if(action==='cancel'){paintCard(card,false);return;}
      if(action==='organize'){await post('/api/knowledge/organize',{subjects:[card.subject]});updated={...card,state:'pending',error:null};}
      if(action==='exclude'){updated=await post('/api/knowledge/exclude',{subject:card.subject,excluded:control.checked});}
      if(updated&&cardBox.cardRecord===card)paintCard(updated,false);
    }catch(error){if(cardBox.cardRecord===card){if(control&&action==='exclude')control.checked=!control.checked;showCardError(cardBox,error);}return;}
    const held=stateOf(card.subject.kind,card.subject.id);if(held&&updated){Object.assign(held,{state:updated.state,excluded:updated.excluded,changed:!!updated.suggestion});paint();}
  };
  cardBox.addEventListener('click',event=>{const control=event.target?.closest?.('[data-side-card]');if(control&&control.type!=='checkbox')void cardAction(control.dataset.sideCard,control);});
  cardBox.addEventListener('change',event=>{const control=event.target?.closest?.('[data-side-card="exclude"]');if(control)void cardAction('exclude',control);});
  cardBox.addEventListener('submit',async event=>{
    event.preventDefault();const form=event.target,card=cardBox.cardRecord;if(!card)return;
    const status=form.querySelector?.('[data-side-card-error]');
    if(status){status.hidden=true;status.replaceChildren?.();}
    const snapshot=()=>({title:form.elements.title.value.trim(),brief:form.elements.brief.value.trim(),keywords:form.readKeywords()});
    const sent=snapshot(),change={};
    for(const key of Object.keys(sent))if(JSON.stringify(sent[key])!==JSON.stringify(card[key]))change[key]=sent[key];
    if(!Object.keys(change).length){paintCard(card,false);return;}
    const save=form.querySelector('[type=submit]');
    if(save.disabled)return;
    save.disabled=true;
    try{
      const next=await post('/api/knowledge/edit',{subject:card.subject,...change});
      if(cardBox.cardRecord===card&&form.isConnected){
        if(JSON.stringify(snapshot())===JSON.stringify(sent))paintCard(next,false);
        else cardBox.cardRecord=next;
      }
    }catch(error){if(cardBox.cardRecord===card&&form.isConnected)showCardError(form,error);}
    finally{save.disabled=false;}
  });
  const wordsAt=at=>globalThis.t.text("common.generated.formatted", { value: { kind: "date", at, style: "datetime-with-seconds" } });
  const openFile=async(sourceId,kind,id,fallback)=>{
    const source=sources.find(item=>item.id===sourceId),item=find(sourceId,kind,id)||fallback||null;
    const request=current={source:sourceId,kind,id};paint();show(true);reader.close();
    // The file shown is the object a selection in it is about: what is in hand on the right (context-landing.ts); one it could not read is not.
    if(source?.plugin_id)body.dataset.assistantContext=JSON.stringify({plugin_id:source.plugin_id,object:{kind,id,title:item?.title||''}});else delete body.dataset.assistantContext;
    title.textContent=item?.title||globalThis.t.text("workbench.side-panel-files.files");title.title=title.textContent;
    const stamp=item?.updated_at?document.createElement('time'):null;
    if(stamp){stamp.dateTime=item.updated_at;stamp.textContent=wordsAt(stamp.dateTime);}
    const details=[source?.title,stamp,sizeText(item?.size)].filter(Boolean);
    meta.replaceChildren(...details.flatMap((detail,index)=>index?[' · ',detail]:[detail]));
    setOpen(item?.open||null);body.innerHTML='<p class="side-files-note">'+esc(globalThis.t.text("workbench.side-panel-files.reading"))+'</p>';body.scrollTop=0;
    const initialTarget=fileTargetOf(item,null);
    paintFileHandlers(initialTarget);
    void showCard(kind,id,request);
    try{
      const result=await get('/api/side/files/content?source='+encodeURIComponent(sourceId)+'&kind='+encodeURIComponent(kind)+'&id='+encodeURIComponent(id)+'&media_type='+encodeURIComponent(item?.media_type||''));
      if(current!==request)return;
      if(!result.content){body.innerHTML='<p class="side-files-note">'+esc(globalThis.t.text("workbench.side-panel-files.plugin-offers-no-preview-can-open-its-plugin"))+'</p>';return;}
      const fullTarget=fileTargetOf(item,result.content);
      paintFileHandlers(fullTarget);
      if(source?.plugin_id==='system.materials'&&await reader.open({item,file:result.content,isCurrent:()=>current===request}))return;
      if(current!==request)return;
      const raw=result.content.encoding==='base64'?host.route('/api/side/files/raw?source='+encodeURIComponent(sourceId)+'&kind='+encodeURIComponent(kind)+'&id='+encodeURIComponent(id)):'';
      render({...result.content,url:'',raw});
    }catch(error){if(current===request){delete body.dataset.assistantContext;body.innerHTML='<p class="side-files-problem">'+esc(error.message)+'</p>';}}
  };
  // A preview another surface hands over (the Assistant's attachment, a result it made): shown as given.
  const openGiven=(given)=>{
    current={source:'',kind:'',id:given.id||given.title||''};paint();show(true);reader.close();delete body.dataset.assistantContext;cardBox.hidden=true;
    title.textContent=given.title||globalThis.t.text("workbench.side-panel-files.files");title.title=title.textContent;meta.textContent=given.meta||'';setOpen(given.open||null);body.scrollTop=0;
    paintFileHandlers(fileTargetOf({title:given.title,media_type:given.media_type},null));
    render({title:given.title||'',media_type:given.media_type||'text/plain',encoding:'utf8',data:given.text||'',url:safeUrl(given.url),truncated:!!given.truncated,source_url:given.source_url||''},given.problem||'');
  };
  root.addEventListener('click',event=>{
    const target=event.target?.nodeType===1?event.target:null;if(!target)return;
    const row=target.closest('[data-side-file]');if(row){void openFile(row.dataset.source,row.dataset.kind,row.dataset.id);return;}
    const hit=target.closest('[data-knowledge-hit]');
    if(hit){const source=sources.find(item=>item.kinds.some(kind=>kind.kind===hit.dataset.kind))?.id;const name=hit.querySelector('strong')?.textContent||'';
      if(source)void openFile(source,hit.dataset.kind,hit.dataset.id,{title:name,subject:{kind:hit.dataset.kind,id:hit.dataset.id},open:hit.dataset.surface?{surface:hit.dataset.surface,id:hit.dataset.open}:null});
      else if(hit.dataset.surface)host.openRecord?.(hit.dataset.surface,hit.dataset.open,name);return;}
    const handlerButton=target.closest('[data-side-files-handler]');
    if(handlerButton&&currentFileTarget){
      document.dispatchEvent(new CustomEvent('molis-work:open-file',{detail:{file:currentFileTarget,mode:handlerButton.dataset.handlerMode||'any',surfaceId:handlerButton.dataset.handlerSurface||undefined}}));
      return;
    }
    const moreButton=target.closest('[data-side-files-more]');if(moreButton){void more(moreButton.dataset.sideFilesMore);return;}
    const action=target.closest('[data-side-files-action]')?.dataset.sideFilesAction;
    if(action==='retry-search'){search();return;}
    if(action==='refresh'){void load();return;}
    if(action==='back'){show(false);current=null;paintFileHandlers(null);reader.close();paint();list.querySelector('[data-side-file]')?.focus();return;}
    if(action==='open'&&openButton.dataset.surface){
      const surface=openButton.dataset.surface,id=openButton.dataset.id,name=title.textContent||'';
      // The person's explicit open of a project-folder file (materials-ui-contract §5): where they read is kept, then the main area shows it.
      if(surface==='materials'){const at=id.indexOf(':');void post('/api/materials/open',{workspace_id:id.slice(0,at),path:id.slice(at+1).split('/')}).then(()=>host.openRecord?.(surface,id,name),reader.say);return;}
      host.openRecord?.(surface,id,name);return;}
    if(action==='source'){const url=target.closest('[data-url]')?.dataset.url;if(url)document.dispatchEvent(new CustomEvent('molis:side-open',{detail:{tab:'browser',target:{url},focus:true}}));return;}
  });
  root.addEventListener('keydown',event=>{if(event.key==='Escape'&&!preview.hidden&&!wide&&!event.target.closest?.('dialog')){event.preventDefault();show(false);current=null;reader.close();paint();}});
  const search=()=>{
    const id=++searchId,query=filter.value.trim();
    clearTimeout(searchTimer);found=null;paint();
    if(!query)return;
    searchTimer=setTimeout(async()=>{
      try{
        const result=await get('/api/knowledge/search?q='+encodeURIComponent(query));
        if(searchId===id&&filter.value.trim()===query){found={query,cards:result.cards||[]};paint();}
      }catch{if(searchId===id&&filter.value.trim()===query){found={query,cards:[],error:true};paint();}}
    },300);
  };
  filter.addEventListener('input',search);
  new ResizeObserver(()=>{wide=root.clientWidth>=720;if(!preview.hidden)browse.hidden=!wide;}).observe(root);
  document.addEventListener('molis-work:plugins-changed',()=>{if(currentFileTarget)paintFileHandlers(currentFileTarget);});
  document.addEventListener('molis:side-shown',async event=>{
    if(event.detail?.tab!=='files'||event.detail?.open===false)return;
    const target=event.detail?.target;
    if(target?.preview){openGiven(target.preview);void load();return;}
    if(target?.subject){
      const request=current={source:target.source||'',kind:target.subject.kind,id:target.subject.id};await load();if(current!==request)return;
      const source=target.source||sources.find(item=>item.kinds.some(kind=>kind.kind===target.subject.kind))?.id;
      if(source)void openFile(source,target.subject.kind,target.subject.id,target.entry||(target.title?{title:target.title,open:target.open||null}:null));
      else openGiven({title:target.title||globalThis.t.text("workbench.side-panel-files.content"),problem:globalThis.t.text("workbench.side-panel-files.cannot-preview-here"),open:target.open});
    }else await load();
  });
}`.replace(/^[ \t]*\/\/.*\n/gm, "").replace(/^[ \t]+/gm, "");
