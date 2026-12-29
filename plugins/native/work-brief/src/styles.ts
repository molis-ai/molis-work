import { READING_INDEX_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The brief page's style sheet; the client bundle carries it minified (tooling/minify-styles.mjs). Controls, cards, notices and marks
 * are the design system's `mw-*`; this only places them, with the design system's semantic variables.
 */
export const WORK_BRIEF_STYLES = READING_INDEX_STYLES.base + READING_INDEX_STYLES.headings + `
[data-work-brief=workbench] [hidden]{display:none!important}
.wb-reader{position:absolute;inset:0;display:flex;flex-direction:column;background:var(--paper);color:var(--ink)}
.wb{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding-block:16px 72px;padding-inline:var(--mw-page-insets,20px)}
.wb-reader > .mw-heading-index:not([hidden],[data-compact]) + .wb .wb-frame{max-width:min(960px,100vw - 104px)}
.wb-h:focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset);border-radius:3px}
.wb-frame{min-width:0;max-width:960px;margin-inline:auto}
.wb .wb-frame :is(.mw-frame__header,.mw-frame__panel){padding-inline:0}
/* Versions open within the header. On a wrapped header the first action is at its left edge. */
.wb-frame .mw-frame__header{position:relative}
.wb-frame .mw-frame__panel{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:28px}
.wb-frame .mw-items{width:100%;grid-template-columns:minmax(0,1fr);align-content:start}
.wb-frame .mw-empty{justify-items:center;text-align:center}
.wb-help{display:contents}
.wb-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.wb-sec{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;min-width:0}
.wb-sec .mw-items{width:100%;grid-template-columns:minmax(0,1fr)}
.wb-h{margin:0;font-size:13px;font-weight:var(--weight-control,560);color:var(--ink-soft)}
.wb-muted{margin:0;font-size:12px;color:var(--muted)}
.wb-pulse{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px 20px}
.wb-pulse li{display:inline-flex;align-items:center;gap:8px;min-width:0}
.wb-plug{font-size:13px;color:var(--ink);overflow-wrap:anywhere}
.wb-claims{margin:0;padding:0 0 0 20px;display:grid;gap:12px}
.wb-claims>li{padding-left:4px;position:relative;border-radius:var(--r-control)}
.wb-claims>li::marker{color:var(--muted);font-size:12px}
.wb-claim__text{max-width:60ch;min-width:0;overflow-wrap:anywhere;font-size:var(--type-reading-size);line-height:var(--type-reading-line-height);color:var(--ink)}
.wb-words{white-space:pre-wrap}
.wb-claim__text .mw-badge{margin-inline-end:6px;vertical-align:1px}
.wb-claim__edit{margin-inline-start:4px;vertical-align:middle;opacity:0;transition:opacity var(--dur-hover) var(--ease-quint)}
.wb-claim:hover .wb-claim__edit,.wb-claim:focus-within .wb-claim__edit{opacity:1}
@media (hover:none){.wb-claim__edit{opacity:1}}
.wb-claim>.mw-alert,.wb-claim>.wb-now{margin-top:8px}
.wb-now{margin:0;font-size:13px;line-height:1.6;color:var(--ink-soft);padding:8px 12px;border-radius:var(--r-control);background:var(--surface-soft);max-width:60ch;overflow-wrap:anywhere}
.wb-thennow{display:flex}
.wb-basis{margin:4px 0 0;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)}
.wb-basis svg{width:var(--icon-sm);height:var(--icon-sm);flex:none}
.wb-anchor{display:inline-block}
.wb-fn{margin-inline-start:4px;height:18px;min-width:22px;padding:0 5px;border:0;border-radius:var(--r-tag);background:var(--accent-soft);color:var(--accent-strong);font-family:inherit;font-size:11px;font-weight:500;line-height:18px;font-variant-numeric:tabular-nums;vertical-align:2px;cursor:pointer;transition:background var(--dur-hover) var(--ease-quint)}
.wb-fn:hover,.wb-fn[aria-expanded=true]{background:color-mix(in srgb,var(--accent) 22%,transparent)}
.wb-fn[data-stale]{background:var(--surface-soft);color:var(--muted);box-shadow:inset 0 0 0 1px var(--line-strong)}
.wb-fn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.wb-pop{position:absolute;z-index:30;top:calc(100% + 6px);left:0;right:0;width:auto;max-width:360px;transform-origin:top left;animation:craft-drop var(--dur-move) var(--ease-quint) both;display:grid;gap:10px;padding:12px}
.wb-pop--end{left:auto;right:0;width:max-content;max-width:min(420px,100%);max-height:65vh;overflow-y:auto;overscroll-behavior:contain;transform-origin:top right}
.wb-pop .mw-preview-card{box-shadow:none;padding:0;background:none}
.wb-pop-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.wb-pop-foot>.wb-slot{flex:1 1 100%}
.wb-pop-foot>.mw-btn{margin-inline-start:auto}
.wb-pop-note{margin:0;max-width:280px;font-size:12px;color:var(--muted)}
.wb-slot{min-width:0;max-width:100%}
.wb-slot[data-wb-covered]{visibility:hidden}
.wb-conflict{display:grid;gap:10px;padding:12px;border-radius:var(--r-card);background:var(--surface-soft);box-shadow:inset 0 0 0 1px var(--line)}
.wb-conflict__title{margin:0;display:flex;align-items:center;gap:6px;font-size:13px;font-weight:var(--weight-control,560)}
.wb-conflict__title svg{width:var(--icon-md);height:var(--icon-md);color:var(--tone-attention)}
.wb-conflict__pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.wb-conflict__pair>*{min-width:0;overflow-wrap:anywhere}
.wb-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.wb-actions--end{justify-content:flex-end;width:100%}
.wb-edit{display:grid;gap:8px;max-width:60ch}
.wb-edit>.wb-actions{justify-content:flex-end}
.wb-actions__aside{margin-inline-end:auto}
.wb-att{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.wb-att>li{display:grid;gap:6px;padding:12px;border-radius:var(--r-card);background:var(--surface-soft)}
.wb-att__why{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:13px;min-width:0;overflow-wrap:anywhere}
.wb-att__why>*{min-width:0}
.wb-change{flex-wrap:wrap}
.wb-next{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr));gap:12px;align-items:start}
.wb-step__why{margin:0;font-size:13px;line-height:1.6;color:var(--ink-soft);overflow-wrap:anywhere}
.wb-step__target{margin:6px 0 0;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.wb-step .mw-card__panel{display:grid;gap:6px}

@media (pointer:coarse){.wb-fn{position:relative}.wb-fn::after{content:"";position:absolute;inset:-13px -11px;min-width:44px;min-height:44px}}
@media (prefers-reduced-motion:reduce){.wb-pop{animation:none}}
/* The pane's own width (the frame's body is the plugin-stage container), not the window's. */
@container plugin-stage (max-width:640px){
.wb{padding-block:12px;padding-inline:var(--mw-page-insets,12px)}
.wb .wb-frame .mw-frame__panel{padding-bottom:72px}
.wb-conflict__pair{grid-template-columns:1fr}
.wb-head-actions{justify-content:flex-start}
.wb-pop--end{left:0;right:auto;transform-origin:top left}
.wb-frame .mw-frame__header{flex-wrap:wrap}
.wb-frame .mw-frame__header>:first-child{flex:1 1 100%}
.wb-frame .mw-frame__action{min-width:0;max-width:100%}
}
`;
