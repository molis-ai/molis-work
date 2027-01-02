import { readFileSync } from "node:fs";
import { SELECTION_BAR_STYLES } from "@molis-ai/molis-work-design-system";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * 「记忆」 (116-3, decision 122): the page of the person's memories, category by category, and the block on the right with one of them. Both are
 * drawn by one program (`src/browser/memory/`), served at `/assets/platform/memory.js` and fetched when either is first opened.
 */
let client: string | null = null;
export function renderMolisWorkMemoryClientScript(): string {
  return client ??= readFileSync(new URL("../memory-client.js", import.meta.url), "utf8").trim();
}
/** Brings that program for the block on the right; part of the workbench's own script. */
export const SIDE_MEMORY_SCRIPT = readFileSync(new URL("../memory-loader.js", import.meta.url), "utf8").trim();

export function renderMemoryStage(): string {
  return `<section class="desktop-work-surface memory-surface" data-work-surface="memory" data-work-surface-label="${uiText("workbench.memory-page.title")}" data-deferred-surface hidden><template data-deferred-content><div class="memory-page" data-memory-page></div></template></section>`;
}
export const renderSideMemory = (): string => `<div class="memory-side" data-side-memory tabindex="-1"></div>`;

export const MEMORY_SURFACE_STYLES = String.raw`${SELECTION_BAR_STYLES}
.memory-surface{height:100%;min-width:0;overflow:hidden;color:var(--ink)}
.memory-page{position:relative;height:100%;overflow:auto;overscroll-behavior:contain}
.memory-axis{box-sizing:border-box;padding-block:38px 96px;padding-inline:var(--mw-page-insets,max(18px,(100% - 680px)/2));font-size:15px;line-height:1.55}
.memory-head{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;align-items:start;margin-bottom:22px}
.memory-head>div:first-child{display:contents}
.memory-head>div:first-child>p{grid-area:2/1/auto/-1}
.memory-head .memory-tools{grid-area:1/2}
.memory-head h1{margin:0;font-size:24px;font-weight:var(--weight-title);line-height:1.35;overflow-wrap:anywhere}
.memory-head p{margin:2px 0 0;font-size:13px;color:var(--muted)}
.memory-tools,.memory-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.memory-tools{flex:none;margin-right:-6px}
.memory-card{margin-top:30px}
.memory-head+.memory-card,.memory-ask+.memory-card{margin-top:0}
.memory-card>header{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px}
.memory-card h2,.memory-title{margin:0;font-size:15px;font-weight:var(--weight-title);line-height:1.4;overflow-wrap:anywhere}
.memory-quiet{opacity:0;transition:opacity var(--dur-hover) var(--ease-quint)}
.memory-card:hover .memory-quiet,.memory-quiet:focus-visible{opacity:1}
.memory-list{display:grid;gap:1px;margin:2px -10px 0;padding:0;list-style:none}
.memory-row{position:relative;display:flex;align-items:center;gap:4px;min-width:0;min-height:40px;border-radius:var(--r-control)}
.memory-row:not(.is-leaving):hover,.memory-row.is-front,.memory-row[data-selected]{background:var(--wash)}
.memory-row__open{display:flex;align-items:center;justify-content:space-between;gap:16px;flex:1;min-width:0;min-height:40px;padding:6px 10px;border:0;border-radius:inherit;background:none;color:inherit;font:inherit;text-align:start;cursor:pointer}
.memory-row__open:focus-visible,.memory-row__check:focus-visible{outline:2px solid var(--focus-stroke);outline-offset:-2px}
.memory-row__words{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.memory-row__tag{flex:none;max-width:42%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--muted)}
.memory-row__check+.memory-row__open:last-child{padding-inline-end:36px}
.memory-row__open+[data-memory-act="move-back"]{margin-inline-end:36px}
.memory-row__check{position:absolute;inset-inline-end:8px;top:11px;display:grid;place-items:center;width:18px;height:18px;padding:0;border:1px solid var(--line-strong,var(--line));border-radius:5px;background:var(--paper);color:var(--paper);opacity:0;cursor:pointer;transition:opacity var(--dur-hover) var(--ease-quint)}
.memory-row__check svg{width:12px;height:12px}
.memory-row:is(:hover,:focus-within,[data-selected]) .memory-row__check{opacity:1}
.memory-row__check[aria-checked=true]{border-color:var(--ink);background:var(--ink)}
.memory-row.is-leaving{padding-inline:10px 4px}
.memory-row.is-leaving .memory-row__words,.memory-words.is-leaving{flex:1;color:var(--muted);text-decoration:line-through;text-decoration-color:var(--line-strong,var(--line))}
.memory-row.is-away .memory-row__words{color:var(--muted)}
.memory-group{margin:20px 0 6px;font-size:12px;font-weight:var(--weight-control);color:var(--muted)}
.memory-list+.memory-group{margin-top:14px}
.memory-always-group+.memory-list{margin-top:12px;padding-top:10px;border-top:1px solid var(--line)}
.memory-none,.memory-hint{margin:4px 0 0;font-size:13px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.memory-hint{font-size:12px}
.memory-fold{margin-top:8px;color:var(--muted)}
.memory-card+.memory-fold{margin-top:26px}
.memory-keys{margin:40px 0 0;font-size:12px;color:var(--muted)}
.memory-ask{margin-bottom:28px;padding:18px 20px;border-radius:var(--r-card);background:var(--wash)}
.memory-ask__q{margin:0;white-space:pre-wrap;font-weight:var(--weight-control);overflow-wrap:anywhere}
.memory-ask__why{margin:4px 0 0;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.memory-ask .memory-actions{margin-top:14px}
.memory-ask__more{margin-inline-start:6px;font-size:12px;color:var(--muted)}
.memory-find{width:100%;margin-bottom:14px}
.memory-waiting{margin-top:24px}
.memory-add{display:grid;gap:12px;margin-top:26px;padding:18px 20px;border-radius:var(--r-card);background:var(--wash)}
.memory-add label,.memory-date{display:grid;gap:6px;font-size:13px;color:var(--ink-soft)}
.memory-add .mw-input{width:100%}
.memory-selection{position:sticky;bottom:18px;z-index:2;display:grid;gap:8px;margin-inline:var(--mw-page-insets,max(18px,(100% - 680px)/2))}
.memory-selection[hidden]{display:none}
.memory-selection .mw-selection-bar{position:static;margin:0}
.memory-selection .memory-choose{max-height:min(320px,46vh);overflow:auto;padding:14px 16px;border-radius:var(--r-card);background:var(--paper);box-shadow:var(--lift-2)}
.memory-choose{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-top:8px}
.memory-choose>:is(.memory-group,.memory-hint){flex-basis:100%;margin:6px 0 0}
.memory-side{min-width:0;outline:none;font-size:15px;line-height:1.65;overflow-wrap:anywhere}
.memory-words{margin:0;font-size:17px;font-weight:var(--weight-control);line-height:1.5;overflow-wrap:anywhere}
.memory-edit{margin:0 -8px;padding:4px 8px;border-radius:var(--r-control);outline:none;overflow-wrap:anywhere;white-space:pre-wrap;cursor:text}
.memory-edit:hover{background:var(--wash)}
.memory-edit:focus{background:var(--wash);box-shadow:inset 0 0 0 1px var(--focus-stroke)}
.memory-edit:empty::before{content:"\200b"}
.memory-said{margin:12px 0 0;padding:12px 14px;border-radius:var(--r-control);background:var(--wash);overflow-wrap:anywhere;white-space:pre-wrap}
.memory-said footer{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;font-size:12px;color:var(--muted);white-space:normal}
.memory-segments{max-width:100%;flex-wrap:wrap}
.memory-segments .mw-toggle{flex:1 1 auto;min-width:0;white-space:normal;overflow-wrap:anywhere}
.memory-ticks,.memory-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.memory-places{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;justify-items:start}
.memory-places .memory-hint{margin:0}
.memory-places .memory-ticks,.memory-places [data-memory-tick],.memory-side .memory-actions .mw-btn,.memory-side .memory-date input{max-width:100%;min-width:0}
.memory-places [data-memory-tick] span,.memory-side .memory-actions [data-slot=button-label],.memory-chip{white-space:normal;overflow-wrap:anywhere}
.memory-ticks .mw-btn[aria-pressed=true]{border-color:var(--ink-soft)}
.memory-chip{display:inline-flex;align-items:center;gap:2px;min-width:0;min-height:30px;padding-inline:11px 2px;border-radius:var(--r-control);background:var(--wash);font-size:13px}
.memory-pieces{margin:10px -2px}
.memory-pieces button{padding:0 2px;border:0;border-radius:4px;background:none;color:inherit;font:inherit;cursor:pointer}
.memory-pieces button:is(:hover,:focus-visible){background:var(--wash);outline:none;box-shadow:inset 0 -2px 0 var(--focus-stroke)}
.memory-pieces button[aria-pressed=true]{background:var(--wash);color:var(--muted)}
.memory-line{display:flex;align-items:center;justify-content:space-between;gap:12px;box-sizing:border-box;min-height:44px;padding-block:6px}
.memory-line>span:first-child{min-width:0;overflow-wrap:anywhere}
.memory-line small{display:block;font-size:12px;line-height:1.5;color:var(--muted)}
.memory-last{margin-top:22px}
[data-memory-one]>.memory-words{margin:6px 0 10px;padding-inline-start:12px;border-inline-start:2px solid var(--green);border-radius:0;line-height:1.65;font-weight:var(--weight-title)}
[data-memory-one]>.memory-hint{display:inline;margin-inline-end:6px}
.memory-setting{padding:7px 0;border-bottom:1px solid var(--line);font-size:13px}
.memory-setting:first-of-type{margin-top:22px;border-top:1px solid var(--line)}
.memory-setting summary{display:flex;align-items:center;gap:8px;min-height:var(--compact-h);color:var(--muted);cursor:pointer;list-style:none}
.memory-setting summary::-webkit-details-marker{display:none}
.memory-setting summary svg{width:15px;height:15px;flex:none}
.memory-setting summary span{margin-left:auto;text-align:end;color:var(--ink);min-width:0;max-width:58%}
.memory-setting summary svg:last-child{width:12px;height:12px}
.memory-setting[open] summary svg:last-child{transform:rotate(90deg)}
.memory-setting[open] summary{margin-bottom:8px}
@container side-panel (width < 250px){
  [data-memory-one]>.memory-hint{display:block}
  .memory-setting summary{display:grid;grid-template-columns:15px 1fr 12px;row-gap:2px}
  .memory-setting summary span{grid-area:2/2;max-width:none;margin:0;text-align:start}
  .memory-setting summary span:empty{display:none}
}
.memory-setting summary:hover{color:var(--ink)}
.memory-side{min-height:100%;display:flex;flex-direction:column}
.memory-side__body{flex:auto}
.memory-side__body:has(>[data-memory-one]){display:flex;flex-direction:column}
.memory-side__body:has(>[data-memory-one]) .memory-all{justify-content:space-between;margin-top:auto;padding-top:18px}
.memory-side .memory-all .mw-btn{padding-inline:6px;box-shadow:none;border-color:transparent;min-height:var(--compact-h)}
.memory-foot{margin-top:18px}
.memory-dids{margin:0;padding:0;list-style:none}
.memory-side .memory-ask{margin-bottom:16px;padding:0;background:none}
.memory-side .memory-said+.memory-said{margin-top:8px}
.memory-dot{position:relative}
.memory-dot::after{content:"";position:absolute;inset:5px 5px auto auto;width:6px;height:6px;border-radius:50%;background:var(--accent)}
.memory-side .memory-actions:not(.memory-last,.memory-all){margin-top:14px}
.memory-all{margin-top:18px}
.memory-side .memory-row__check{display:none}
.memory-named{justify-self:start;margin-top:6px}
.memory-noted{display:flex;flex-wrap:wrap;align-items:center;gap:6px;color:var(--muted)}
.memory-tools.is-words{margin-right:0}
[data-past-parts]{margin-bottom:12px}
.memory-past .memory-group{margin-top:22px}
.memory-past__row{display:block}
.memory-past__row>.memory-row__open{width:100%}
.memory-past__row b{font-weight:var(--weight-title);color:var(--accent-strong)}
.memory-past__row .memory-row__tag{max-width:58%}
.memory-past__in{padding:2px 10px 14px}
.memory-past__said{display:grid;gap:10px;margin:0;padding:0;list-style:none;font-size:13px;line-height:1.65}
.memory-past__said span{font-size:12px;color:var(--muted)}
.memory-past__said p{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
.memory-past__said li:not(.is-hit) p{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.memory-past__said li.is-hit p{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:14;overflow:hidden}
.memory-past__said mark{padding:1px 3px;margin:0 -3px;border-radius:3px;background:var(--accent-soft);color:inherit}
.memory-past__in .memory-actions{margin-top:12px}
.memory-past__left{display:flex;align-items:center;gap:10px;min-height:32px;margin-top:4px;font-size:12px;color:var(--muted)}
.memory-list+.memory-past__left{margin-top:14px}
/* A long category name keeps its line: what is done here stands under it. */
@container plugin-stage (max-width:560px){.memory-head{grid-template-columns:minmax(0,1fr)}.memory-head .memory-tools{grid-area:auto;margin-top:10px}}
@container plugin-stage (max-width:560px){.memory-past__row>.memory-row__open{flex-wrap:wrap;gap:0 12px}.memory-past__row .memory-row__words{flex-basis:100%}.memory-past__row .memory-row__tag{max-width:100%}.memory-past__left{flex-wrap:wrap}}
.memory-looked{display:grid;gap:2px}
.memory-looked__row>summary{display:flex;align-items:baseline;gap:8px;padding:4px 0;cursor:pointer;list-style:none}
.memory-looked__row>summary::-webkit-details-marker{display:none}
.memory-looked__words{flex:1;min-width:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;white-space:pre-line}
.memory-looked__row[open]>summary .memory-looked__words{display:block}
.memory-looked__row>:not(summary){margin:4px 0 8px}
.memory-looked__edit{display:grid;gap:8px}
@container plugin-stage (max-width:760px){
 .memory-tools{margin-right:0}
 .memory-list{margin-inline:0}
 .memory-keys{display:none}
}
@media(pointer:coarse){
 .memory-quiet,.memory-row__check{opacity:1}
 .memory-row,.memory-row__open{min-height:44px}
 .memory-row__check{top:13px}
 .memory-keys{display:none}
}
`;
