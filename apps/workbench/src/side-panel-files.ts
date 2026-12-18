import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SidePanelPrimitives } from "./side-panel.js";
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
          <label class="side-files-filter">${icon("search")}<input type="search" data-mw-plain-input data-side-files-filter placeholder="${uiText("workbench.side-panel-files.find-knowledge")}" aria-label="${uiText("workbench.side-panel-files.find-knowledge")}" autocomplete="off"></label>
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
.side-files-browse.is-over{outline:var(--focus-stroke);outline-offset:-2px;background:var(--accent-soft)}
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
.side-files-preview-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px;flex:none;padding:6px 8px;border-bottom:1px solid var(--line)}
.side-files-preview-title{display:grid;flex:1;min-width:4em}
.side-files-preview-title strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500}
.side-files-preview-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:11px}
.side-files-preview-head .mw-btn[hidden]{display:none}
.side-files-handlers{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;max-width:100%}
.side-files-handlers[hidden]{display:none}
.side-files-body{position:relative;flex:1;min-height:0;overflow:auto;padding:16px 20px 32px;font-size:13px;line-height:1.7;color:var(--ink)}
.side-files-body pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.side-files-preview[data-returnable] .file-preview-text{background:transparent;font:inherit}
.side-files-preview[data-returnable] mark{background:var(--accent-soft);color:var(--ink);box-shadow:0 0 0 2px var(--accent-soft);border-radius:var(--r-xs,4px)}
.side-files-image{height:100%;min-height:96px;border-radius:var(--r-row)}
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
.side-files-state{max-width:42%;overflow-wrap:anywhere}
.side-files-state[data-tone=problem]{color:var(--red)}
.side-files-state[data-tone=attention]{color:var(--amber)}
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
.side-materials-held>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(pointer:coarse){.side-files :is(.side-files-tool,.side-files-row,.side-files-filter,.side-files-filter input,.mw-btn){min-height:44px;min-width:44px}}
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
 [data-side-files-preview]:not([data-returnable]) .side-files-back{display:none}
}
`;
