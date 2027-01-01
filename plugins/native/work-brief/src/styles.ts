import { READING_INDEX_STYLES, RECURRENCE_EDITOR_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The brief page's style sheet; the client bundle carries it minified (tooling/minify-styles.mjs). Controls, cards, notices and marks
 * are the design system's `mw-*`; this only places them, with the design system's semantic variables.
 */
export const WORK_BRIEF_STYLES = READING_INDEX_STYLES.base + READING_INDEX_STYLES.headings + RECURRENCE_EDITOR_STYLES + `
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
.wb-plug{font-size:13px;color:var(--ink);white-space:nowrap}
.wb-claims{margin:0;padding:0 0 0 20px;display:grid;gap:12px}
.wb-claims>li{padding-left:4px;position:relative;border-radius:var(--r-control)}
.wb-claims>li::marker{color:var(--muted);font-size:12px}
.wb-claim__text{max-width:60ch;min-width:0;overflow-wrap:anywhere;font-size:var(--type-reading-size);line-height:var(--type-reading-line-height);color:var(--ink)}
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
.wb-fn{margin-inline-start:4px;height:18px;min-width:22px;padding:0 5px;border:0;border-radius:var(--r-tag);background:var(--accent-soft);color:var(--accent-strong);font:500 11px/18px inherit;font-variant-numeric:tabular-nums;vertical-align:2px;cursor:pointer;transition:background var(--dur-hover) var(--ease-quint)}
.wb-fn:hover,.wb-fn[aria-expanded=true]{background:color-mix(in srgb,var(--accent) 22%,transparent)}
.wb-fn[data-stale]{background:var(--surface-soft);color:var(--muted);box-shadow:inset 0 0 0 1px var(--line-strong)}
.wb-fn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.wb-pop{position:absolute;z-index:30;box-sizing:border-box;top:calc(100% + 6px);left:0;right:0;width:auto;max-width:360px;transform-origin:top left;animation:craft-drop var(--dur-move) var(--ease-quint) both;display:grid;gap:10px;padding:12px}
.wb-pop>*{min-width:0}
.wb-pop--end{left:auto;right:0;width:max-content;max-width:min(420px,100%);max-height:65vh;overflow-y:auto;overscroll-behavior:contain;transform-origin:top right}
.wb-pop--end .mw-item{flex-wrap:wrap;gap:6px 10px}
.wb-pop .mw-preview-card{box-shadow:none;padding:0;background:none}
.wb-pop-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.wb-pop-foot>.wb-slot{flex:1 1 100%}
.wb-pop-foot>.mw-btn{margin-inline-start:auto}
.wb-pop-note{margin:0;max-width:min(280px,100%);font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.wb-slot{min-width:0;max-width:100%}
.wb-slot[data-wb-covered]{visibility:hidden}
.wb-conflict{display:grid;gap:10px;padding:12px;border-radius:var(--r-card);background:var(--surface-soft);box-shadow:inset 0 0 0 1px var(--line)}
.wb-conflict__title{margin:0;display:flex;align-items:center;gap:6px;font-size:13px;font-weight:var(--weight-control,560)}
.wb-conflict__title svg{width:var(--icon-md);height:var(--icon-md);color:var(--tone-attention)}
.wb-conflict__pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.wb-conflict__pair>*{min-width:0;overflow-wrap:anywhere}
.wb-conflict__pair p{white-space:pre-wrap}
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

/* Scheduled issues (117-4): the issue is the page. Its sentences are the largest words, the rhythm is one line above them, and nothing is boxed but what opens. */
.wi{max-width:760px;margin-inline:auto;color:var(--ink);--wi-hang:10px}
.wi :is(h1,h2,h3,p,ul){margin:0}
.wi ul{list-style:none;padding:0}
.wi-space{flex:1}
.wi-title{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-height:var(--control-h)}
.wi-title h1{min-width:0;overflow-wrap:anywhere;font-size:var(--type-page-title-size,22px);font-weight:640;letter-spacing:-.01em}
.wi-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px}
.wi-note{font-size:13px;line-height:1.7;color:var(--muted)}
.wi-link{position:relative;padding:0;border:0;border-bottom:1px solid var(--line-strong);background:none;color:var(--ink-soft);font:inherit;font-size:13px;line-height:1.35;white-space:nowrap;cursor:pointer}
.wi-link::after{content:"";position:absolute;inset:-6px -4px}
.wi-link:hover{color:var(--ink);border-color:currentColor}
.wi :is(.wi-link,.wi-word,.wi-chip,.wi-item,.wi-step,.wi-main,.wi-source):focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset);border-radius:var(--r-control)}
/* The sentence that sets a rhythm. */
.wi-at{position:relative;display:inline-block}
.wi-kept{white-space:nowrap}
.wi-word{position:relative;padding:0;border:0;border-bottom:1.5px solid var(--line-strong);background:none;color:inherit;font:inherit;line-height:1.2;white-space:nowrap;cursor:pointer}
.wi-word:hover,.wi-word[aria-expanded=true]{border-color:var(--accent)}
.wi-headline{margin-block:46px 34px!important;font-size:30px;line-height:1.62;font-weight:640;letter-spacing:-.015em;text-wrap:balance}
.wi:not(:lang(en)) :is(.wi-headline,.wi-say){word-break:keep-all;overflow-wrap:anywhere}
.wi-say{flex:1;min-width:0;font-size:20px;line-height:1.75}
.wi-menu{position:absolute;z-index:30;box-sizing:border-box;top:calc(100% + 6px);left:0;min-width:200px;max-width:min(320px,calc(100vw - 24px));padding:4px;border-radius:var(--r-card);background:var(--popover);box-shadow:var(--lift-3);font-size:13px;font-weight:400;line-height:1.5;letter-spacing:0;animation:craft-drop var(--dur-move) var(--ease-quint) both}
.wi-menu .mw-menu{box-shadow:none;background:none;padding:0;border:0;width:auto}
.wi-menu .mw-menu__item{white-space:normal;overflow-wrap:anywhere}
.wi-menu--end{left:auto;right:0}
.wi-time{display:flex;align-items:center;gap:8px;margin-top:4px;padding:8px 8px 4px;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
.wi-time span{flex:1;white-space:nowrap}
.wi-time .mw-input{width:132px}
.wi-focus{display:block}
.wi-focus>span{display:block;margin-bottom:6px;color:var(--muted);font-size:13px}
.wi-focus textarea{display:block;width:100%;height:auto;min-height:42px;padding:10px 14px;line-height:22px}
.wi-pattern{margin-block:4px 18px;padding:16px;border-radius:var(--r-card);background:var(--paper)}
.wi-first .wi-pattern{background:var(--surface-soft)}
.wi-pattern>.wi-row{margin-top:14px}
.wi-reads{margin-top:26px}
.wi-reads h2,.wi :is(.wi-steps,.wi-earlier)>h2{font-size:13px;font-weight:var(--weight-control,560);color:var(--muted)}
.wi-reads ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 36px;margin-top:6px;font-size:15px;line-height:22px}
.wi-reads label{display:flex;align-items:center;gap:8px;min-height:36px}
.wi-reads label>span:first-of-type{flex:1;min-width:0}
.wi-reads li svg{width:14px;height:14px;color:var(--muted)}
.wi-reads .wi-note{margin-top:10px}
.wi-begin{margin-top:34px}
.wi-begin .wi-note{margin-inline-start:6px}
/* Every rhythm on one line; each opens under it. */
.wi-line{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;min-height:36px;margin-inline-start:calc(-1 * var(--wi-hang))}
.wi-line>.wi-note{padding-inline-start:var(--wi-hang)}
.wi-chip{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 var(--wi-hang);border:0;border-radius:var(--r-control);background:none;color:var(--ink-soft);font:inherit;font-size:13px;white-space:nowrap;cursor:pointer}
.wi-chip>span{color:var(--muted)}
.wi-chip svg{width:12px;height:12px;color:var(--muted);transition:transform var(--dur-move) var(--ease-quint)}
.wi-chip:hover,.wi-chip[aria-expanded=true]{background:var(--surface-soft);color:var(--ink)}
.wi-chip[aria-expanded=true] svg{transform:rotate(180deg)}
.wi-chip--add[aria-expanded=true] svg{transform:rotate(45deg)}
.wi-chip:is([data-off],.wi-chip--add){color:var(--muted)}
.wi-fold{display:grid;grid-template-rows:0fr;opacity:0;visibility:hidden;transition:grid-template-rows .28s var(--ease-quint),opacity .18s,visibility 0s .28s}
.wi-fold>.wi-fold__in{min-width:0;overflow:hidden}
.wi-fold[data-open]{grid-template-rows:1fr;opacity:1;visibility:visible;transition:grid-template-rows .28s var(--ease-quint),opacity .24s .04s,visibility 0s}
.wi-fold[data-open]:has(.wi-menu)>.wi-fold__in{overflow:visible}
.wi-panel{margin:6px 0 4px;padding:20px 22px 16px;border-radius:var(--r-card);background:var(--surface-soft)}
.wi-top{flex-wrap:nowrap;align-items:flex-start;gap:18px}
.wi-top .mw-switch{margin-top:7px}
.wi-panel>:is(.wi-focus,.wi-note,.wi-reads,.wi-row:last-child){margin-top:14px}
.wi-panel textarea{background:var(--paper)}
/* One being written, or ready beside the one that is read. */
.wi-strip,.wi-ask{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;min-height:48px;margin-top:14px;padding:8px 8px 8px 16px;border-radius:var(--r-card);background:var(--surface-soft);font-size:15px}
.wi-strip strong{font-weight:560}
.wi-strip .wi-note{margin-inline-start:6px}
.wi-strip+.wi-issue{padding-top:28px}
.wi-ask{justify-content:space-between;margin-top:26px}
/* The issue. */
.wi-issue{padding-block:38px 8px}
.wi-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 12px;margin-bottom:16px;color:var(--muted);font-size:13px}
.wi-head h2{color:var(--ink);font-size:15px;font-weight:620;font-variant-numeric:tabular-nums}
.wi-head h2:focus{outline:none}
.wi :is(.wi-claim,.wi-big,.wi-doing){font-size:20px;line-height:1.72;font-weight:480;letter-spacing:-.005em;text-wrap:pretty}
.wi-claim{margin-bottom:12px!important;overflow-wrap:anywhere}
.wi-issue[data-page] .wi-claim{font-size:17px;line-height:1.85;font-weight:400}
.wi-issue h3{margin-block:26px 6px;font-size:15px;font-weight:620}
.wi-words{border-radius:4px;outline:none;-webkit-box-decoration-break:clone;box-decoration-break:clone;transition:background-color var(--dur-hover)}
.wi-words:hover{background:var(--surface-soft);box-shadow:0 0 0 4px var(--surface-soft)}
.wi-words:focus{background:none;box-shadow:none;text-decoration:underline;text-decoration-color:var(--line-strong);text-decoration-thickness:1px;text-underline-offset:7px}
.wi-source{position:relative;display:inline-block;box-sizing:border-box;text-align:center;text-decoration:none;height:18px;min-width:18px;margin-inline-start:5px;padding:0 5px;border:0;border-radius:var(--r-tag);background:var(--surface-soft);color:var(--muted);font-family:inherit;font-size:11px;font-weight:500;line-height:18px;letter-spacing:0;font-variant-numeric:tabular-nums;vertical-align:4px;cursor:pointer}
.wi-source::after{content:"";position:absolute;inset:-7px -4px}
.wi-source:hover{background:var(--accent-soft);color:var(--accent-strong)}
.wi-source:disabled{cursor:default;opacity:.6}
.wi-tag{display:inline-block;margin-inline-end:10px;padding:0 8px;border-radius:var(--r-tag);background:var(--surface-soft);color:var(--ink-soft);font-size:12px;line-height:20px;font-weight:530;letter-spacing:0;white-space:nowrap;vertical-align:3px}
.wi-head .wi-tag{margin:0;vertical-align:0}
.wi-edited,.wi-unsourced{margin-inline-start:12px;color:var(--muted);font-size:12px;font-weight:400;letter-spacing:0;white-space:nowrap}
.wi-gap{margin-top:18px!important;color:var(--muted);font-size:15px;line-height:1.7}
.wi-gap strong{color:var(--tone-blocked,var(--danger));font-weight:530}
.wi-why{margin-top:-4px!important;color:var(--muted);font-size:15px}
.wi-why+.wi-row,.wi-big+.wi-row{margin-top:18px}
.wi-raw{font-size:17px;line-height:1.85;white-space:pre-wrap;overflow-wrap:anywhere}
.wi-coverage{margin-top:28px!important;color:var(--muted);font-size:13px;line-height:1.75;text-wrap:pretty}
.wi-doing{display:flex;align-items:center;flex-wrap:wrap;gap:10px;min-height:38px}
.wi-looked{display:flex;flex-wrap:wrap;gap:4px 18px;margin-block:12px 18px!important;color:var(--muted);font-size:13px;line-height:26px}
.wi-looked li{display:inline-flex;align-items:center;gap:5px}
.wi-looked li svg{width:13px;height:13px;color:var(--tone-success,var(--accent))}
.wi-looked li[data-state=reading]{color:var(--ink);font-weight:560}
.wi-steps,.wi-earlier{margin-top:30px}
.wi :is(.wi-item,.wi-step,.wi-main){display:flex;align-items:baseline;gap:14px;box-sizing:border-box;width:calc(100% + 2 * var(--wi-hang));min-height:40px;margin-inline:calc(-1 * var(--wi-hang));padding:9px var(--wi-hang);border:0;border-radius:var(--r-control);background:none;color:inherit;font:inherit;font-size:15px;line-height:22px;text-align:start}
.wi :is(button.wi-item,.wi-step,.wi-main){cursor:pointer}
.wi :is(button.wi-item,.wi-step,.wi-main):hover,.wi-item[aria-current=true]{background:var(--surface-soft)}
.wi-steps>h2,.wi-earlier>h2{margin-bottom:6px!important}
.wi :is(.wi-step,.wi-main) small{flex:1;min-width:0;color:var(--muted);font-size:13px}
.wi-step svg{width:12px;height:12px;align-self:center;color:var(--muted)}
.wi-day{flex:none;min-width:84px;color:var(--muted);font-size:13px;white-space:nowrap;font-variant-numeric:tabular-nums}
.wi-kind{flex:none;width:52px;color:var(--muted);font-size:13px}
.wi-opening{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wi-opening svg{width:13px;height:13px;margin-inline-end:7px;vertical-align:-2px}
.wi-item[data-quiet] .wi-opening{color:var(--muted)}
.wi-main{margin-top:14px!important}
.wi-main svg{width:14px;height:14px;align-self:center;color:var(--muted)}
@media (pointer:coarse){.wi :is(.wi-chip,.wi-item,.wi-step,.wi-main,.mw-btn){min-height:44px}.wi-link::after{inset:-13px -8px}.wi-source::after{inset:-14px -13px}.wi-word::after{content:"";position:absolute;inset:-10px -2px}}
@media (prefers-reduced-motion:reduce){.wi-fold,.wi-fold[data-open],.wi-chip svg{transition:none}.wi-menu{animation:none}}
@container plugin-stage (max-width:640px){
/* The page's own inset is this narrow here; more would be cut off. */
.wi{--wi-hang:3px}
.wi-line{gap:4px 14px}
.wi-at{max-width:100%}
.wi-word{white-space:normal;text-align:start;overflow-wrap:anywhere}
.wi-menu{max-width:min(320px,calc(100cqi - 16px))}
.wi-chip{max-width:100%;white-space:normal;height:auto;min-height:32px;padding-block:4px;text-align:start}
.wi-chip:is(:hover,[aria-expanded=true]){background:none}
.wi-top{gap:12px}
.wi-headline{margin-block:26px!important;font-size:24px}
.wi :is(.wi-claim,.wi-big,.wi-doing){font-size:17px}
.wi-say{font-size:17px}
.wi-panel{padding:16px 16px 12px}
.wi-reads ul{display:block}
.wi-reads label{min-height:44px}
.wi-wide,.wi-chip--add span{display:none}
.wi-day{min-width:64px}
.wi-item{gap:10px}
.wi-begin .wi-note{margin-inline-start:0}
.wi :is(.wi-step,.wi-main){flex-wrap:wrap;gap:2px 10px}
.wi :is(.wi-step,.wi-main) small{flex-basis:100%}
.wi .wi-step{position:relative;padding-inline-end:28px}
.wi-step svg{position:absolute;inset-inline-end:6px;top:calc(50% - 6px)}
}

@media (pointer:coarse){.wb-fn{position:relative}.wb-fn::after{content:"";position:absolute;inset:-13px -11px;min-width:44px;min-height:44px}}
@media (prefers-reduced-motion:reduce){.wb-pop{animation:none}}
/* The pane's own width (the frame's body is the plugin-stage container), not the window's. */
@container plugin-stage (max-width:640px){
.wb{padding-block:12px;padding-inline:var(--mw-page-insets,12px)}
.wb .wb-frame .mw-frame__panel{padding-bottom:72px}
.wb-conflict__pair{grid-template-columns:1fr}
.wb-frame .mw-frame__header{flex-wrap:wrap;gap:12px;padding-block-start:4px}
.wb-frame .mw-frame__heading{flex:1 1 154px;overflow-wrap:anywhere}
.wb-frame .mw-frame__action{min-width:0;max-width:100%;margin-inline-start:auto}
}
`;
