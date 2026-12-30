import { PAGE_CONTROL_INSETS } from "./page-column.js";

/** The matters page (122-2). Its program brings these with it: nothing of them is on a page that shows no matters. */
const DASH = "repeating-linear-gradient(var(--line-strong) 0 3px,transparent 3px 8px)";
/** The line itself, its rail and its dots: the project list draws the same one. */
export const MATTERS_STOP_STYLES = `.mt-stop{--at:20px;--rail:var(--line-strong);position:relative;display:grid;grid-template-columns:38px minmax(0,1fr)}
.mt-stop::before,.mt-stop::after{content:"";position:absolute;left:9px;width:2px;background:var(--rail)}.mt-stop::before{top:0;height:var(--at)}.mt-stop::after{top:var(--at);bottom:0}
.mt-stop:first-child::before,.mt-stop:last-child::after{content:none}
.mt-stop>i{position:absolute;left:10px;top:var(--at);z-index:1;display:grid;place-items:center;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;background:var(--paper);box-shadow:inset 0 0 0 1.5px var(--muted),0 0 0 4px var(--paper)}
.mt-stop>i svg{width:10px;height:10px;stroke-width:3}.mt-stop>div{grid-column:2;min-width:0}
.mt-stop:is([data-stop=done],[data-stop=old]){--rail:var(--ink);color:var(--muted)}.mt-stop:is([data-stop=done],[data-stop=old])>div{display:flex;align-items:center;gap:10px;min-height:40px}
.mt-stop[data-stop=done]>i{width:16px;height:16px;margin:-8px 0 0 -8px;background:var(--ink);color:var(--paper);box-shadow:0 0 0 3px var(--paper)}
.mt-stop[data-stop=old]>i{width:7px;height:7px;margin:-3.5px 0 0 -3.5px;background:var(--ink);box-shadow:none}.mt-stop[data-stop=old] time{min-width:96px;font-size:13px;font-variant-numeric:tabular-nums}
.mt-stop:is([data-stop=now],[data-stop=just],[data-stop=clear]){--at:41px;padding:28px 0 32px}.mt-stop:is([data-stop=now],[data-stop=just],[data-stop=clear])::before{background:var(--ink)}
.mt-stop[data-stop=now]>i{width:14px;height:14px;margin:-7px 0 0 -7px;background:var(--amber);box-shadow:0 0 0 5px color-mix(in srgb,var(--amber) 18%,var(--paper))}
.mt-stop:is([data-stop=just],[data-stop=clear])>i{width:20px;height:20px;margin:-10px 0 0 -10px;background:var(--ink);color:var(--paper);box-shadow:0 0 0 4px var(--paper)}
.mt-stop:is([data-stop=clear],[data-stop=end])::after{background:${DASH}}
.mt-stop:is([data-stop=ahead],[data-stop=running],[data-stop=idle],[data-stop=head]){--rail:${DASH};--at:18px}.mt-stop:is([data-stop=ahead],[data-stop=idle])>i{width:5px;height:5px;margin:-2.5px 0 0 -2.5px;background:var(--line-strong);box-shadow:0 0 0 4px var(--paper)}
.mt-stop[data-stop=running]>i{background:var(--accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 16%,var(--paper))}.mt-stop[data-stop=head]>i{opacity:0}.mt-stop[data-stop=head] small{color:var(--muted);font-size:13px;line-height:36px}
`;
export const MATTERS_STYLES = `
.system-work-surface[data-system-owner="matters"]{container:matters/inline-size;position:relative;display:flex;flex-direction:column;min-height:0;height:100%;overflow:hidden;background:var(--paper);color:var(--ink)}
.mt-head{flex:none;display:flex;align-items:center;gap:8px;padding-block:30px 8px}
.mt-head h1{flex:none;margin:0;font-size:15px;font-weight:600}.mt-head .mw-toggle-group{flex:none;white-space:nowrap}.mt-head h1 span{margin-left:10px;color:var(--muted);font-weight:400}.mt-gap{flex:1}
.mt-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}
.mt-head,.mt-head+.mt-inline,.mt-face,.mt-empty,.mt-wait{box-sizing:border-box;padding-inline:${PAGE_CONTROL_INSETS}}
.mt-face{padding-block:14px 140px}
${MATTERS_STOP_STYLES}.mt-stop:is([data-stop=done],[data-stop=old]){font-size:14px}.mt-lead>time{display:none}.mt-lead{display:flex;align-items:center;gap:2px 10px;min-height:28px;margin:0 0 4px;color:var(--muted);font-size:14px}.mt-lead b{flex:none;color:var(--amber);font-weight:600}.mt-lead span{min-width:0}.mt-lead .mw-btn{margin-left:auto;color:var(--muted)}
[data-stop=just] .mt-lead b{color:var(--ink)}
.mt-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}.mt-heading .mt-title{min-width:0}.mt-heading [data-mt-menu]{flex:none;margin-top:2px;color:var(--muted)}
.mt-title{margin:0 0 10px;outline:none;font-size:28px;font-weight:650;line-height:1.38;letter-spacing:-.018em;overflow-wrap:anywhere;text-wrap:pretty}
.mt-body{font-size:15px;line-height:1.8}.mt-body .work-decision{gap:4px}.mt-body .work-decision:only-child>.work-decision-ask{display:none}.mt-body .work-decision-changes{font-size:15px;line-height:1.7}.mt-body .work-card-actions{margin-top:18px;gap:8px}
.mt-source{display:inline-flex;align-items:center;gap:7px;max-width:100%;min-height:32px;margin:8px 0 0 -8px;padding:0 8px;border:0;border-radius:9px;background:none;color:var(--muted);font:inherit;font-size:13px;text-align:left;cursor:pointer}.mt-source b{flex:none;color:var(--ink-soft);font-weight:500}.mt-source span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mt-source svg{flex:none;width:14px;height:14px}.mt-source svg:last-child{width:11px;height:11px}
.mt-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}.mt-body .work-card-actions .mw-btn,.mt-acts .mw-btn,.mt-scene-acts .mw-btn{min-height:var(--compact-h);padding-inline:10px;font-size:14.5px}
.mt-after{display:grid;grid-template-columns:76px minmax(0,1fr);margin-top:22px;color:var(--muted);font-size:13px;line-height:26px}.mt-after small{font-size:13px}.mt-after ul{margin:0;padding:0;list-style:none}
[data-stop=just] .mt-after li{color:var(--ink);animation:mt-carry .42s var(--ease-quint) backwards;animation-delay:calc(160ms + var(--at) * 200ms)}@keyframes mt-carry{from{opacity:.35;transform:translateX(-6px)}}
.mt-clear{margin:0;color:var(--ink-soft);font-size:15px;line-height:1.8}
/* Two matters that bear on each other (122-3). At rest one line of words, in the column the matters have: at the end of the later one's row, or under the first one's where there is no room. */
.mt-link{flex:none;box-sizing:border-box;min-width:0;max-width:min(46%,220px);padding:6px 0;overflow:hidden;border:0;background:none;color:var(--muted);font:inherit;font-size:13px;line-height:1.65;text-align:start;text-overflow:ellipsis;white-space:nowrap;transition:color var(--dur-arrive) var(--ease-quint)}
button.mt-link{cursor:pointer}.mt-link b{color:var(--ink-soft);font-weight:var(--weight-control,500);transition:color var(--dur-arrive) var(--ease-quint)}[data-aim] .mt-link{color:var(--ink-soft)}[data-aim] .mt-link b{color:var(--ink)}
/* In one line a long name gives way, and what happened to it stays to be read. */
.mt-link[data-at=later]>span{min-width:0;overflow:hidden;text-overflow:ellipsis}.mt-link[data-at=later]>button{flex:none}.mt-link[data-at=later]>[data-named]{display:flex;white-space:pre}.mt-link[data-at=later]>[data-named]>b{min-width:0;overflow:hidden;text-overflow:ellipsis}
.mt-link>button{min-height:24px;margin-inline-start:10px;padding:0;border:0;background:none;color:var(--ink-soft);font:inherit;cursor:pointer}.mt-link>button:hover{color:var(--ink)}
.mt-link:focus-visible,.mt-link>button:focus-visible{outline:var(--focus-stroke);outline-offset:-2px;border-radius:6px}
.mt-link[data-at=first]{display:flex;align-items:center;gap:10px;max-width:100%;margin:12px 0 0;white-space:normal}.mt-link[data-at=first]>svg:first-child{flex:none;width:40px;height:20px;color:var(--ink);fill:none;stroke:currentColor;stroke-width:.6;opacity:.6}.mt-link[data-at=later]{display:none}
.mt-stop:not([data-stop=now])>div>.mt-link[data-at=first]{margin:0 0 6px}.mt-item>.mt-link[data-at=first]{margin:-6px 0 6px 38px}
.mt-row>.mt-of{flex:0 1 auto;color:var(--muted);font-size:13px}
@container matters (min-width:760px){
  .mt-link[data-at=first]{display:none}.mt-link[data-at=later]{display:flex;align-items:center}
  .mt-stop>div:has(>.mt-link[data-at=later]){display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:24px}.mt-stop>div>.mt-row:has(+.mt-link[data-at=later]){width:auto;margin-right:0}.mt-stop>div:has(>.mt-link[data-at=later])>.mt-inside{grid-column:1/-1}.mt-stop>div>.mt-link[data-at=later]{max-width:220px}
  .mt-item-head>.mt-link{margin-inline-start:24px}[data-mt-project] .mt-item-head{padding-right:12px}.mt-item-head:has(>.mt-link[data-at=later]) .mt-item-meta{display:none}
  /* Its paperclip and what can be done with it stay beside the name, so the threads run from there and over neither. */
  .mt-stop:is([data-lane],[data-mt-pair=later])>div>.mt-ref-line{width:fit-content;max-width:calc(100% + 10px)}.mt-stop[data-lane]>div>.mt-ref-line{max-width:calc(100% + 10px - var(--mt-lane,0px))}.mt-stop[data-lane] .mt-ref-line .mt-row small{min-width:0}
  /* The threads run down past the rows between the two: those keep what they say clear of them. */
  [data-lane] :is(.mt-row small,.mt-item-meta){flex:none;min-width:var(--mt-lane,0);text-align:end}[data-lane]:is([data-stop=end],[data-stop=head])>div{padding-right:var(--mt-lane,0)}[data-lane] .mt-source{max-width:calc(100% - var(--mt-lane,0))}
}
[data-aim] :is(.mt-stop,.mt-item,.mt-group>h2,.mt-none):not([data-mt-pair]){opacity:.42}
/* Pressed, both come to the front: their names in the size of a title, what it is about across from them, and nothing round either. */
.mt-links{position:absolute;inset:0;z-index:3;overflow:hidden;pointer-events:none}.mt-links>.mt-scene{pointer-events:auto}
.mt-threads{position:absolute;inset:0;width:100%;height:100%;overflow:visible;color:var(--ink);fill:none;stroke-linecap:round}
.mt-scene{position:absolute;inset:0;box-sizing:border-box;overflow:auto;overscroll-behavior:contain;padding:calc(var(--mt-scene-top,0px) + 20px) 24px 150px var(--mt-scene-x,0px);color:var(--ink)}.mt-scene[hidden]{display:none}.mt-scene:focus{outline:none}@media not (forced-colors:active){.mt-scene{scrollbar-width:none}}
.mt-scene-name{display:block;box-sizing:border-box;width:max-content;max-width:100%;margin:0 0 26px;padding:0;border:0;background:none;color:color-mix(in srgb,var(--ink) 50%,var(--paper));font:inherit;text-align:start;cursor:pointer;transition:color var(--dur-arrive) var(--ease-quint)}.mt-scene-name[aria-pressed=true]{color:var(--ink)}
.mt-scene-word{display:block;font-size:28px;font-weight:460;line-height:1.35;overflow-wrap:anywhere;transform-origin:0 0}.mt-scene-letters,.mt-scene-letter{display:inline-block;font-style:normal}.mt-scene-letter{transition:transform var(--dur-moment) var(--ease-quint)}
.mt-scene-name small{display:block;min-height:20px;margin-top:3px;color:var(--muted);font-size:13px;line-height:1.5;letter-spacing:.03em;transition:color var(--dur-arrive) var(--ease-quint)}.mt-scene-name[aria-pressed=true] small{color:var(--ink-soft)}
.mt-scene-side{margin-top:44px}.mt-scene-side>p{margin:0;color:var(--muted);font-size:13px;line-height:1.6}
.mt-scene-thing{display:inline-flex;align-items:baseline;gap:8px;max-width:100%;margin:4px 0 0;padding:0;border:0;background:none;color:var(--ink);font:inherit;font-size:22px;font-weight:460;line-height:1.4;letter-spacing:.02em;text-align:start;overflow-wrap:anywhere;cursor:pointer;transform-origin:0 0}.mt-scene-thing svg{flex:none;width:14px;height:14px;color:var(--muted);opacity:0;transition:opacity var(--dur-hover)}.mt-scene-thing:is(:hover,:focus-visible) svg{opacity:1}
.mt-scene-says{display:grid;margin-top:20px}.mt-scene-says>div{grid-area:1/1;visibility:hidden;opacity:0;transition:opacity var(--dur-move) var(--ease-quint),visibility var(--dur-move)}.mt-scene-says>[data-on]{visibility:visible;opacity:1}.mt-scene-says p{margin:0 0 6px;color:var(--ink-soft);font-size:15px;line-height:1.75;overflow-wrap:anywhere;text-wrap:pretty}
.mt-scene-acts{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;margin-top:20px}.mt-scene-acts .mw-btn{max-width:100%}.mt-scene-acts [data-slot=button-label]{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mt-scene-choice{min-height:var(--compact-h);padding:0;border:0;background:none;color:var(--ink-soft);font:inherit;font-size:13px;cursor:pointer}.mt-scene-choice:hover{color:var(--ink)}.mt-scene-choice+.mt-scene-choice{padding-inline-start:18px;background:linear-gradient(var(--line-strong),var(--line-strong)) 0 50%/1px 12px no-repeat}
:is(.mt-scene-name,.mt-scene-thing,.mt-scene-choice):focus-visible{outline:var(--focus-stroke);outline-offset:6px;border-radius:6px}.mt-scene:is([data-enter],[data-leave]) .mt-scene-name:focus-visible{outline-color:transparent}
.mt-scene>.mw-btn[data-mt-scene=close]{position:absolute;top:calc(var(--mt-scene-head,24px) - var(--compact-h)/2);right:var(--mt-scene-end,16px);width:var(--compact-h);min-height:var(--compact-h);padding:0;border-color:transparent;background:none;box-shadow:none;color:var(--muted)}.mt-scene>.mw-btn[data-mt-scene=close]:hover{color:var(--ink);background:var(--nav-hover)}
.mt-scene[data-wide]{padding:0}.mt-scene[data-wide]::after{content:"";position:absolute;top:var(--mt-scene-foot,0px);width:1px;height:1px}.mt-scene[data-wide]>:is(.mt-scene-name,.mt-scene-side){position:absolute;margin:0}.mt-scene[data-wide]>.mt-scene-name{left:var(--mt-scene-x);max-width:var(--mt-scene-names);padding-inline-end:calc(var(--n,0)*28px*.07 + 6px)}.mt-scene[data-wide]>.mt-scene-side{right:var(--mt-scene-end);width:var(--mt-scene-side)}
.mt-scene[data-wide]>[aria-pressed=true] .mt-scene-letter{transform:translateX(calc(var(--i)*.07em))}
/* Another project's matters on the personal space's line, and which projects are on it (122-3 ⑤). Chosen at the front of the page, as two matters are. */
.mt-lead span b{color:var(--ink-soft);font-weight:var(--weight-control,500)}
.mt-link>svg{flex:none;width:13px;height:13px;margin-inline-end:6px;vertical-align:-2px;color:var(--muted)}
.mt-scene-side>p:empty{display:none}.mt-scene-title{display:block;margin:4px 0 0;font-size:22px;font-weight:460;line-height:1.4;letter-spacing:.02em;overflow-wrap:anywhere}.mt-scene-title~.mt-scene-says{margin-top:6px}
.mt-scene-reads{display:grid;gap:30px;margin-top:20px}.mt-scene-reads strong{display:block;color:color-mix(in srgb,var(--ink) 50%,var(--paper));font-size:22px;font-weight:460;line-height:1.4;letter-spacing:.02em;overflow-wrap:anywhere;transition:color var(--dur-arrive) var(--ease-quint)}
.mt-scene-reads p{display:-webkit-box;margin:6px 0 0;overflow:hidden;color:var(--muted);font-size:15px;line-height:1.75;overflow-wrap:anywhere;text-wrap:pretty;-webkit-box-orient:vertical;-webkit-line-clamp:5;transition:color var(--dur-arrive) var(--ease-quint)}.mt-scene-reads b{font-weight:560}
.mt-scene-reads>div>.mt-scene-times{display:flex;flex-wrap:wrap;gap:0 18px;font-size:13px;font-variant-numeric:tabular-nums}.mt-scene-times span{min-width:38px;white-space:nowrap}.mt-scene-times [data-went]{color:var(--ink-soft)}.mt-scene-times b{flex-basis:100%}
.mt-scene-reads>[data-on]>strong,.mt-scene-reads>[data-on] b{color:var(--ink)}.mt-scene-reads>[data-on]>p{color:var(--ink-soft)}
.mt-scene[data-shape=reads] .mt-scene-says{margin-top:24px}.mt-scene[data-shape=reads] .mt-scene-says p{margin:0;color:var(--muted);font-size:13px;line-height:1.7}.mt-scene[data-shape=reads] .mt-scene-acts{margin-top:14px}
.mt-scene[data-shape=reads]:not([data-wide]){display:flex;flex-direction:column;align-items:flex-start}.mt-scene[data-shape=reads]:not([data-wide]) :is(.mt-scene-side,.mt-scene-reads){display:contents}.mt-scene[data-shape=reads]:not([data-wide]) .mt-scene-side>p{margin-bottom:18px}
.mt-scene[data-shape=reads]:not([data-wide]) :is(.mt-scene-name,.mt-scene-reads>div){flex:none;margin:0 0 10px;order:1}.mt-scene[data-shape=reads]:not([data-wide]) .mt-scene-reads>div{order:2;margin-bottom:26px}.mt-scene[data-shape=reads]:not([data-wide]) .mt-scene-name:nth-of-type(2){order:3}.mt-scene[data-shape=reads]:not([data-wide]) .mt-scene-reads>div:nth-child(2){order:4}.mt-scene[data-shape=reads]:not([data-wide]) .mt-scene-says{order:5;margin-top:0}.mt-scene[data-shape=reads]:not([data-wide]) .mt-scene-acts{order:6}
.mt-card{position:relative;display:grid;grid-template-columns:minmax(0,auto) 84px minmax(0,1fr);gap:14px 0;align-items:start}.mt-card>svg{grid-area:1/2/span 2/auto;width:84px;height:100%;min-height:96px;color:var(--ink);fill:none;stroke:currentColor;stroke-linecap:round;overflow:visible}.mt-card>svg path{vector-effect:non-scaling-stroke}
.mt-card>span{grid-column:1;max-width:150px;color:var(--ink);font-size:13.5px;line-height:1.55;overflow-wrap:anywhere}.mt-card>div{grid-column:3;min-width:0}.mt-card>span:nth-of-type(2),.mt-card>div:nth-of-type(2){grid-row:2}
.mt-card b{display:block;color:var(--ink);font-size:15px;font-weight:500;line-height:1.4;overflow-wrap:anywhere}.mt-card small{display:block;margin-top:1px;overflow:hidden;color:var(--muted);font-size:12.5px;line-height:1.6;text-overflow:ellipsis;white-space:nowrap}
.mt-card-slot .mt-scene-acts{margin-top:14px}.mt-card-slot .mt-scene-acts .mw-btn{min-height:34px;padding-inline:14px;font-size:13.5px}.mt-card-slot[aria-busy=true] .mt-scene-acts{opacity:.5}.mt-card-over{margin:14px 0 0;color:var(--ink-soft);font-size:13px;line-height:1.7}.mt-card-over:first-child{margin-top:0}
.mt-card-over button{min-height:24px;margin-inline-start:12px;padding:0;border:0;background:none;color:var(--ink);font:inherit;text-decoration:underline;text-underline-offset:3px;cursor:pointer}.mt-card-over button:focus-visible{outline:var(--focus-stroke);outline-offset:3px;border-radius:6px}
.assistant-relation{max-width:560px;margin:14px 0 4px}.assistant-relation .mt-card>span{font-size:14px}.assistant-relation .mt-card-over{font-size:14px}@media (max-width:640px){.mt-card{grid-template-columns:minmax(0,auto) 44px minmax(0,1fr)}.mt-card>svg{width:44px}.mt-card>span{max-width:104px}}
.mt-check{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;margin:22px 0 0 38px;color:var(--muted);font-size:13px;line-height:1.6}.mt-group~.mt-check{margin-left:138px}.mt-check+.mt-away,.mt-check+.mt-away-note{margin-top:6px}
.mt-check>span{min-width:0;overflow-wrap:anywhere}.mt-check>small{flex-basis:100%;min-width:0;font-size:inherit;overflow-wrap:anywhere}.mt-check b{color:var(--ink);font-weight:var(--weight-control,500)}.mt-check>button{min-height:28px;padding:0;border:0;background:none;color:var(--ink-soft);font:inherit;cursor:pointer}.mt-check>button:hover{color:var(--ink)}.mt-check>button:focus-visible{outline:var(--focus-stroke);outline-offset:4px;border-radius:6px}
[data-mt-reading] .mt-face :is(.mt-stop:not([data-stop=now]),.mt-item):not([data-mt-read]){opacity:.5}
.mt-away-note{margin:14px 0 0 38px;color:var(--muted);font-size:13px;line-height:1.6}.mt-group .mt-away-note{margin:4px 0 0 26px}.mt-group .mt-away-note:first-child{margin-top:13px}
.mt-away{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;margin:20px 0 0 38px;color:var(--muted);font-size:13px;line-height:1.6}.mt-group~.mt-away{margin-left:138px}.mt-empty>.mt-away{margin-left:0}
.mt-away>span{min-width:0;overflow-wrap:anywhere}.mt-away>button{min-height:28px;padding:0;border:0;background:none;color:var(--ink-soft);font:inherit;cursor:pointer}.mt-away>button:hover{color:var(--ink)}.mt-away>button:focus-visible{outline:var(--focus-stroke);outline-offset:4px;border-radius:6px}
.mt-scene-side>.mt-scene-says>div>small{display:block;color:var(--muted);font-size:13px;line-height:1.6}.mt-scene-says>div>strong{display:block;margin:4px 0 14px;font-size:22px;font-weight:460;line-height:1.4;letter-spacing:.02em;overflow-wrap:anywhere}
.mt-scene[data-away] .mt-scene-names{display:flex;flex-direction:column;align-items:flex-start;gap:24px;min-width:0}.mt-scene[data-away] .mt-scene-name{margin:0}.mt-scene-name[data-joined]:not([aria-pressed=true]) .mt-scene-word{color:color-mix(in srgb,var(--ink) 78%,var(--paper))}
.mt-scene-name small>svg{width:13px;height:13px;margin-inline-end:5px;vertical-align:-2px}
.mt-scene[data-away]{padding-top:var(--mt-away-top,0px)}.mt-scene[data-spread]{display:grid;grid-template-columns:minmax(0,var(--mt-scene-names)) minmax(0,var(--mt-scene-side));justify-content:space-between;align-content:start;align-items:start;padding-right:var(--mt-scene-end)}
.mt-scene[data-spread] .mt-scene-names{padding-inline-end:12px}.mt-scene[data-spread] .mt-scene-side{position:sticky;top:0;margin-top:8px}.mt-scene[data-spread] .mt-scene-says{margin-top:0}.mt-scene[data-spread] [aria-pressed=true] .mt-scene-letter{transform:translateX(calc(var(--i)*.07em))}
.mt-threads[data-away] path{stroke-dasharray:1;stroke-dashoffset:1}.mt-threads[data-away] [data-on] path{stroke-dashoffset:0}
/* The page under them. */
[data-linked-open] .mt-scroll{overflow:hidden}[data-linked-open] .mt-head{opacity:.26}[data-linked-open][data-linked-alone] .mt-head{opacity:0}.mt-item-name>small[data-tight]{visibility:hidden}[data-linked-open] :is(.mt-stop,.mt-item) :is(small,em,.mt-of,.mt-link,.mt-inside,.mt-clip,.mt-step-action,.mt-list-ref,.mw-btn,.mt-tick),[data-linked-open] .mt-stop>i,[data-linked-open] .mt-head :is(.mw-btn,.mw-toggle-group),[data-linked-open] .mt-face :is(.mt-none,.mt-name,.mt-select,.mt-group .mw-btn){opacity:0!important}[data-linked-open] .mt-stop::before,[data-linked-open] .mt-stop::after{opacity:0}[data-linked-open] :is(.mt-check,.mt-away,.mt-away-note){opacity:0}
[data-linked-open] .mt-face :is(.mt-stop,.mt-item):not([data-mt-pair]) :is(.mt-row,.mt-item-name),[data-linked-open] .mt-stop:not([data-mt-pair])>div{max-width:var(--mt-scene-names);overflow:hidden;white-space:nowrap}
@media (prefers-reduced-motion:no-preference){
  :is(.mt-stop,.mt-item,.mt-group>h2){transition:opacity var(--dur-arrive) var(--ease-quint),transform var(--dur-moment) var(--ease-quint)}.mt-head,.mt-head :is(.mw-btn,.mw-toggle-group),.mt-stop::before,.mt-stop::after,.mt-stop>i,:is(.mt-stop,.mt-item) :is(small,.mt-of,.mt-tick){transition:opacity var(--dur-arrive) var(--ease-quint)}
  .mt-scene[data-enter] .mt-scene-reads>div{animation:mt-write 620ms var(--ease-quint) backwards;animation-delay:340ms}.mt-scene[data-enter] .mt-scene-reads>div:nth-child(2){animation-delay:470ms}.mt-scene[data-enter][data-shape=reads] :is(.mt-scene-says,.mt-scene-acts){animation-delay:520ms}
  :is(.mt-away,.mt-away-note,.mt-check){transition:opacity var(--dur-arrive) var(--ease-quint)}.mt-threads[data-away]{transition:opacity var(--dur-arrive) var(--ease-quint)}.mt-threads[data-leave]{opacity:0}.mt-threads[data-away] path{transition:stroke-dashoffset var(--dur-moment) var(--ease-quint)}.mt-scene[data-away][data-leave] .mt-scene-name{opacity:0;transition:opacity var(--dur-move) var(--ease-quint)}
  [data-at-once] *,[data-at-once] ::before,[data-at-once] ::after{transition:none!important}
  .mt-scene[data-enter] :is(.mt-scene-side>p,.mt-scene-says,.mt-scene-acts,.mt-scene-name small,.mw-btn[data-mt-scene=close]){animation:mt-write var(--dur-arrive) var(--ease-quint) backwards;animation-delay:200ms}.mt-scene[data-enter] :is(.mt-scene-says,.mt-scene-name small){animation-delay:290ms}.mt-scene[data-enter] .mt-scene-acts{animation-delay:380ms}@keyframes mt-write{from{opacity:0;transform:translateX(16px)}}
  .mt-scene[data-leave] :is(.mt-scene-side>:not(.mt-scene-thing),.mt-scene-name small,.mw-btn[data-mt-scene=close]){opacity:0;transition:opacity var(--dur-move) var(--ease-quint)}
}
@media (prefers-reduced-motion:reduce){:is(.mt-links,.mt-link) :is(*){transition:none}}
.mt-inside>:is(.mt-thing,p)+small{margin-top:12px}.mt-inside>.mt-kin-note{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;margin:2px 2px 6px;color:var(--muted);font-size:13px}
.mt-row{display:flex;align-items:center;gap:12px;width:calc(100% + 20px);min-height:40px;margin:0 -10px;padding:0 10px;border:0;border-radius:10px;background:none;color:var(--ink-soft);font:inherit;font-size:15px;text-align:left;cursor:pointer}
.mt-row>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mt-row small{flex:none;margin-left:auto;color:var(--muted);font-size:13px}.mt-row time{flex:none;width:92px;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}
:is(.mt-row,.mt-source,.mt-thing>button):hover:not(:disabled){background:var(--nav-hover);color:var(--ink)}
:is([data-stop=next],[data-stop=far],[data-stop=idle]) .mt-row small{opacity:0}:is([data-stop=next],[data-stop=far],[data-stop=idle]) .mt-row:is(:hover,:focus-visible) small{opacity:1}[data-stop=far] .mt-row{color:var(--muted);font-size:14.5px}
.mt-stop[data-stop=end]{--at:26px;font-size:15px;font-weight:600;line-height:52px}.mt-stop[data-stop=end]>i{width:22px;height:22px;margin:-11px 0 0 -11px;box-shadow:none}.mt-stop[data-stop=end]>i svg{width:16px;height:16px;stroke-width:1.8}
:is([data-stop=ahead],[data-stop=running]) .mt-row{min-height:36px;font-size:14px}[data-stop=idle] .mt-row{min-height:36px;color:var(--ink);font-size:14px}
.mt-ways,.mt-day{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.mt-day>span{margin-right:4px}.mt-day .mw-input{width:auto}
[data-mt-details].mw-btn{margin:12px 0 2px -8px;color:var(--muted);font-weight:450}
.mt-inside{min-width:0;padding:0 0 6px;font-size:14px}.mt-inside-acts{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 0 -8px}
.mt-progress{box-sizing:border-box;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:baseline;gap:10px;width:100%;min-height:32px;padding:6px 0;border:0;border-radius:7px;background:none;color:var(--ink-soft);font:inherit;font-size:13px;text-align:left}
.mt-progress span{overflow-wrap:anywhere}.mt-progress small{max-width:18ch;overflow-wrap:anywhere}.mt-progress :is(time,small){font-size:12px;color:var(--muted)}.mt-progress time{font-variant-numeric:tabular-nums}button.mt-progress{cursor:pointer}button.mt-progress:hover{background:var(--nav-hover);color:var(--ink)}
.mt-thing{display:flex;align-items:center;gap:2px}.mt-thing>button:first-child{flex:1;min-width:0;display:flex;align-items:center;gap:14px;min-height:36px;padding:0 8px;border:0;border-radius:9px;background:none;color:var(--ink);font:inherit;text-align:left;cursor:pointer}.mt-thing span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mt-thing b{max-width:42%;overflow-wrap:anywhere;color:var(--ink-soft);font-size:13px;font-weight:450}.mt-thing[data-gone]{color:var(--muted)}
.mt-group{display:grid;grid-template-columns:112px minmax(0,1fr);padding-bottom:28px}.mt-group>h2{position:sticky;top:0;align-self:start;display:flex;align-items:center;gap:2px;min-height:46px;margin:0;color:var(--muted);font-size:14px;font-weight:500}.mt-group:is(:first-of-type,:hover,:focus-within)>h2{color:var(--ink)}
.mt-group>h2 .mw-btn,.mt-item-head>.mw-btn{opacity:0}:is(.mt-group>h2,.mt-item-head):is(:hover,:focus-within)>.mw-btn,.mt-group>h2>.mw-btn[aria-expanded=true],.mt-item-head>.mw-btn[aria-expanded=true]{opacity:1}
.mt-none{margin:0;color:var(--muted);font-size:14px;line-height:46px}.mt-name{margin:0;width:100%}.mt-name .mw-input{width:100%}
.mt-item{position:relative;margin:0 -12px;border-radius:12px}.mt-item:has(>.mt-item-head:hover){background:var(--nav-hover)}.mt-item[data-open]{margin-block:2px 8px;background:var(--surface-soft)}.mt-item[data-open] :is(.mt-inside,.mt-ways){margin:0;padding:0 12px 12px 38px;background:none}
.mt-item-head{position:relative;display:flex;align-items:center;padding-right:4px}.mt-tick{display:grid;flex:none;place-items:center;width:38px;height:46px;padding:0;border:0;background:none;color:var(--paper);cursor:pointer}.mt-tick>*{grid-area:1/1}.mt-tick i{width:15px;height:15px;box-sizing:border-box;border:1.5px solid var(--line-strong);border-radius:50%}.mt-tick i[data-state=you]{border-color:var(--amber);background:radial-gradient(circle,var(--amber) 0 3px,transparent 3.5px)}.mt-tick i[data-state=running]{border-color:var(--accent);border-right-color:transparent}.mt-tick i[data-state=done]{border-color:var(--muted);background:var(--muted)}.mt-tick>svg{width:10px;height:10px;opacity:0;stroke-width:2.6}button.mt-tick:is(:hover,:focus-visible) i{border-color:var(--ink);background:var(--ink)}button.mt-tick:is(:hover,:focus-visible)>svg{opacity:1}
.mt-item-name{flex:1;min-width:0;display:flex;align-items:center;gap:10px;min-height:46px;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}.mt-item-name>span{flex:0 1 auto;min-width:0;overflow:hidden;font-size:15px;text-overflow:ellipsis;white-space:nowrap}.mt-item-name>svg{flex:none;width:13px;height:13px;color:var(--muted)}.mt-item-name small{flex:1 1 0;min-width:0;overflow:hidden;color:var(--muted);font-size:13px;text-overflow:ellipsis;white-space:nowrap}.mt-item-name em{flex:none;color:var(--muted);font-size:13px;font-style:normal;font-variant-numeric:tabular-nums;white-space:nowrap}
.mt-item[data-gone] .mt-item-name>span,.mt-item[data-past] .mt-item-name>span{color:var(--muted)}.mt-item[data-held]{opacity:.35}.mt-item[data-drop]::after{content:"";position:absolute;right:12px;left:12px;height:2px;border-radius:1px;background:var(--accent)}.mt-item[data-drop=before]::after{top:-1px}.mt-item[data-drop=after]::after{bottom:-1px}.mt-group[data-drop]>h2{color:var(--accent-strong)}
.mt-item>.mt-day,.mt-item>.mt-name{padding:0 12px 12px 38px}.mt-select{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 0 12px;background:var(--paper);font-size:14px}
.mt-empty{padding-block:4vh}.mt-empty p{margin:0 0 16px;color:var(--ink-soft);font-size:17px}.mt-empty .mw-input{height:52px;font-size:17px}.mt-wait{display:grid;gap:16px;padding-block:24px}
.mt-inline{display:flex;gap:6px;align-items:center;box-sizing:border-box;width:100%;padding-block:8px}.mt-inline .mw-input{flex:1;min-width:0}:is(.mt-face,.ml-path) .mt-inline{padding:6px 0;flex-wrap:wrap}.mt-item .mt-inline{padding:6px 12px 12px 38px}:is(.mt-face,.ml-path) .mt-inline .mw-input{flex:1 1 180px}.mt-questions{padding:0 12px 12px 38px}
.mt-jot{width:min(300px,calc(100vw - 20px));padding:10px 12px 8px}.mt-jot .mw-input{width:100%}.mt-jot p{margin:8px 2px 0;color:var(--muted);font-size:12.5px;line-height:1.6}
[data-matters-rail][data-side=line]~[data-directory-list]{display:none}.mt-title:focus-visible{outline:var(--focus-stroke);outline-offset:4px;border-radius:6px}[data-matters-rail]{padding:10px 12px 24px 14px;color:var(--ink);font-size:13px}.mt-rail-head{display:flex;align-items:center;gap:4px;margin:0 0 10px -6px}.mt-rail-head>button:not(.mw-btn){min-height:30px;padding:0 8px;border:0;border-radius:8px;background:none;color:var(--muted);font:inherit;font-weight:500;cursor:pointer}.mt-rail-head>button[aria-pressed=true]{color:var(--ink);font-weight:600}.mt-rail-head .mw-btn{margin-left:auto}
.mt-rail .mt-stop{--at:17px;grid-template-columns:26px minmax(0,1fr)}.mt-rail [data-stop=done]{font-size:13px}.mt-rail [data-stop=done]>div{min-height:34px}.mt-rail [data-stop=done]>i{width:14px;height:14px;margin:-7px 0 0 -7px}.mt-rail [data-stop=done] span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mt-rail :is([data-stop=now],[data-stop=just],[data-stop=clear]){--at:22px;padding:10px 0 16px}.mt-rail [data-stop=now]>i{width:11px;height:11px;margin:-5.5px 0 0 -5.5px;box-shadow:0 0 0 4px color-mix(in srgb,var(--amber) 18%,transparent)}.mt-rail :is([data-stop=just],[data-stop=clear])>i{width:16px;height:16px;margin:-8px 0 0 -8px}
:is(.mt-rail,.mt-strip) .mt-title{display:block;padding:0;border:0;background:none;color:inherit;font-family:inherit;font-size:14px;font-weight:600;line-height:1.5;letter-spacing:0;text-align:left;cursor:pointer}.mt-rail .mt-title{margin:0 0 4px}.mt-rail p{margin:0 0 10px;color:var(--muted);font-size:12.5px;line-height:1.6}.mt-rail .mt-row{min-height:34px;margin-left:-6px;width:calc(100% + 6px);padding:6px;font-size:13px;line-height:1.45}.mt-rail .mt-row>span{display:-webkit-box;white-space:normal;-webkit-box-orient:vertical;-webkit-line-clamp:2}.mt-rail .mt-row small{display:none}.mt-rail [data-stop=end]{--at:20px;font-size:13px;line-height:40px}.mt-rail [data-stop=end]::after{content:none}
body[data-writing] .mt-rail .mt-stop:not([data-stop=now]){opacity:.45;transition:opacity .2s}body[data-writing] [data-matters-rail]:hover .mt-stop{opacity:1}
[data-tab-workspace]:has(>[data-matters-strip]){flex-direction:column}.mt-strip{display:flex;align-items:center;gap:8px;min-height:44px;margin:6px 12px 2px;padding:4px 6px 4px 14px;border-radius:12px;background:var(--surface-soft)}.mt-strip>i{display:grid;flex:none;place-items:center;width:9px;height:9px;border-radius:50%;background:var(--amber)}.mt-strip:not([data-stop=now])>i{width:16px;height:16px;background:var(--ink);color:var(--paper)}.mt-strip>i svg{width:10px;height:10px}.mt-strip .mt-title{flex:1;min-width:0;margin:0;display:-webkit-box;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:2}
/* Keep the clock at the same edge as each stop opens, even on a wrapped title. */
.ml-path{display:flex;flex-direction:column}
.ml-path .mt-line{--paper:var(--popover);flex:none;padding:20px clamp(14px,4cqi,24px) 16px;overflow-wrap:anywhere}
.ml-path .mt-line[data-solo]{margin-block:auto}
.ml-path .mt-stop{--at:20px;--rail:var(--line);grid-template-columns:32px minmax(0,1fr)}
.ml-path .mt-stop::before,.ml-path .mt-stop::after{width:1px;background:var(--line-strong)}
.ml-path .mt-stop[data-stop=done]{font-size:13px}
.ml-path .mt-stop[data-stop=done]>div{min-height:36px;gap:8px}
.ml-path .mt-stop[data-stop=done] span[data-mt-text]{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ml-path .mt-stop time{display:block;order:1;min-width:0;width:auto;margin-left:auto;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.ml-path .mt-stop:is([data-stop=now],[data-stop=just],[data-stop=clear]){--at:28px;padding:12px 0 16px}
.ml-path .mt-stop:is([data-stop=now],[data-stop=just],[data-stop=clear]):first-child{--at:20px;padding-top:4px}
.ml-path .mt-stop[data-stop=now]>i{width:10px;height:10px;margin:-5px 0 0 -5px}
.ml-path .mt-stop:is([data-stop=now],[data-stop=just])>div{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:0 10px;line-height:22px;font-size:13px;--tool:34px}
.ml-path .mt-lead{display:contents;font-size:inherit}.ml-path .mt-lead>b{grid-area:2/1/3/-1}.ml-path .mt-lead>time{grid-area:1/2;line-height:32px}
.ml-path [data-stop=now] .mt-lead>b{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
.ml-path .mt-heading{grid-area:1/1;min-width:0}.ml-path .mt-title{font-size:20px;line-height:1.45;margin:2px 0 5px}
.ml-path .mt-heading [data-mt-menu]{margin-top:0}
.ml-path [data-stop=now]:has([data-mt-off]) .mt-heading{display:contents}
.ml-path [data-stop=now]:has([data-mt-off]) .mt-title{grid-area:1/1}
.ml-path [data-stop=now]:has([data-mt-off])>div:has(>[data-mt-details]) .mt-title{margin-inline-end:var(--tool)}
.ml-path [data-stop=now]:has([data-mt-off]) [data-mt-menu]{grid-area:4/1/5/-1;justify-self:end;align-self:end;margin-inline-end:calc(var(--tool) + 4px);width:var(--tool);height:var(--tool);z-index:1}
.ml-path [data-stop=now]:has([data-mt-off]) [data-mt-details]{grid-area:1/1;justify-self:end;width:var(--tool);height:var(--tool);padding:0;margin:0;border:0;box-shadow:none;background:none}
.ml-path [data-stop=now]:has([data-mt-off]) [data-mt-details]:is(:hover,[aria-expanded=true]){background:var(--nav-hover);color:var(--ink)}
.ml-path [data-stop=now]:has([data-mt-off]) [data-mt-details] [data-slot=button-label]{display:none}
.ml-path :is(.mt-ways,.mt-day,.mt-inside,.mt-inline,.mt-link,[data-mt-details]){grid-column:1/-1;min-width:0}
.ml-path [data-mt-details]{justify-self:start}.ml-path .mt-progress{grid-template-columns:minmax(0,1fr) auto;gap:0 6px}
.ml-path .mt-progress span{grid-area:1/1/2/-1}.ml-path .mt-progress time{order:0;margin:0}
.ml-path .mt-lead>span{grid-area:3/1/4/-1;line-height:1.6}
.ml-path .mt-body,.ml-path .mt-acts{grid-area:4/1/5/-1;min-width:0}
.ml-path .mt-source,.ml-path .mt-after{grid-column:1/-1;justify-self:start;box-sizing:border-box}
.ml-path .mt-body,.ml-path .mt-body .work-decision-changes{font-size:13px;line-height:1.6}
.ml-path .mt-body .work-decision-changes{background:var(--surface-soft);padding:6px 10px;border-radius:8px;gap:5px;margin-block:4px 0}
.ml-path .mt-body .work-decision-changes>li>svg{display:none}
.ml-path .mt-body .work-decision-changes>li b{color:var(--muted);font-weight:400;margin-right:7px}
.ml-path .mt-body .work-card-actions,.ml-path .mt-acts{margin-top:12px;gap:6px}
.ml-path [data-stop=now]:has([data-mt-off]) :is(.mt-acts,.work-decision:last-child .work-card-actions){padding-right:calc(var(--tool) + 4px)}
.ml-path [data-stop=now]:has([data-mt-off]):has([data-mt-menu]) :is(.mt-acts,.work-decision:last-child .work-card-actions){padding-right:calc(2 * var(--tool) + 8px)}
.ml-path .mt-body .work-card-actions .mw-btn,.ml-path .mt-acts .mw-btn{min-height:var(--compact-h);height:auto;max-width:100%;padding:0 10px;font-size:13px;white-space:normal}
.ml-path .mt-lead>[data-mt-off]{grid-area:4/1/5/-1;z-index:1;justify-self:end;align-self:end;width:var(--tool);height:var(--tool);padding:0;border:0;box-shadow:none}
.ml-path [data-mt-off] [data-slot=button-label]{display:none}
.ml-path [data-mt-off]>svg{width:17px;height:17px}
.ml-path .mt-after{display:block;margin-top:8px;font-size:12px;line-height:1.6}.ml-path .mt-after small{font-size:inherit;margin-right:6px}.ml-path .mt-after ul,.ml-path .mt-after li:only-child{display:inline}
.ml-path [data-stop=clear] .mt-title{font-size:17px;font-weight:550}
.ml-path .mt-line[data-solo] [data-stop=clear]{display:flex;align-items:center;flex-direction:column;text-align:center}
.ml-path .mt-line[data-solo] [data-stop=clear]>i{position:static;margin:0 auto 10px;box-shadow:none;background:none;color:var(--green);width:25px;height:25px}
.ml-path .mt-line[data-solo] [data-stop=clear]>i svg{width:100%;height:100%;stroke-width:1.9}
.ml-path [data-stop=clear] .mw-btn{margin-top:10px;min-height:var(--compact-h)}
.ml-path .mt-row{font-size:15px;gap:0 12px;min-height:40px;line-height:1.5}
.ml-path .mt-row>span{white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;padding-block:6px}
.ml-path .mt-row:has(time){display:grid;grid-template-columns:minmax(0,1fr) auto;padding-block:5px}
.ml-path .mt-row>time+[data-mt-text]{padding-block:0}
.ml-path .mt-row time{grid-area:1/2}
.ml-path .mt-wait{padding:14px 20px}
@media(max-width:760px),(pointer:coarse){
  .ml-path :is(.mt-ways,.mt-inline,.mt-day,.mt-inside,.mt-heading) .mw-btn{min-height:var(--compact-h);min-width:var(--compact-h)}
  .ml-path :is(.mt-row,.mt-progress,.mt-thing>button,[data-mt-details],.mt-source,.mt-lead>[data-mt-off]){min-height:44px}
  .ml-path .mt-body .work-card-actions .mw-btn,.ml-path .mt-acts .mw-btn{min-width:var(--compact-h);padding-inline:8px}
  .ml-path .mt-stop:is([data-stop=now],[data-stop=just])>div{--tool:var(--compact-h)}
  .ml-path [data-stop=now] .mt-title{font-size:17px;margin-top:5px}
  .ml-path [data-stop=now] [data-mt-details]{margin-top:-4px}
  .ml-path .mt-stop{grid-template-columns:28px minmax(0,1fr)}
}
@container matters (max-width:640px){.mt-group~:is(.mt-away,.mt-check){margin-left:26px}.mt-head{padding-block:14px 6px}.mt-group{display:block;padding-bottom:18px}.mt-group>h2{position:static;min-height:34px;font-size:13px}}
@media (pointer:coarse){.mt-face :is(.mt-progress,.mt-thing>button,.mw-btn,.mt-link),:is(.mt-link,.mt-card-over,.mt-check,.mt-away)>button{min-height:44px}:is(.mt-link,.mt-card-over,.mt-check,.mt-away)>button{min-width:44px}.mt-face .mw-btn--icon-only{min-width:44px}}
@container matters (max-width:460px){.mt-progress{grid-template-columns:minmax(0,1fr) auto;gap:0 6px}.mt-progress span{grid-area:1/1/2/-1}.mt-heading .mt-title{margin-top:2px}.mt-head h1 span{display:none}.mt-stop{grid-template-columns:30px minmax(0,1fr)}.mt-title{font-size:22px}.mt-head{flex-wrap:wrap}.mt-head [data-mt-arrange]{order:1}.mt-lead{flex-wrap:wrap}.mt-lead>span{flex:0 0 100%;order:3}.mt-after{display:block}.mt-row{flex-wrap:wrap;gap:0 10px;padding-block:6px}.mt-row>span{white-space:normal}.mt-row small{flex:0 0 100%;margin:0}:is([data-stop=next],[data-stop=far],[data-stop=idle]) .mt-row small{display:none}.mt-item-name{flex-wrap:wrap;align-content:center;gap:0 10px;padding-block:8px}.mt-item-name>span{flex:0 0 100%;white-space:normal}.mt-item-name small:empty{display:none}}
@media (hover:none){.mt-group>h2 .mw-btn,.mt-item-head>.mw-btn{opacity:1}}
@media (prefers-reduced-motion:reduce){[data-stop=just] .mt-after li{animation:none}}
`;
