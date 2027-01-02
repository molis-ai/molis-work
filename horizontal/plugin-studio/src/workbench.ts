import { readFileSync } from "node:fs";
import type { UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, renderButton, renderMenuItem, renderPageMore, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BUILDER_PLUGIN_ID, BUILDER_UI_ID } from "./manifest.js";

/**
 * Plugin Studio's page client factory `(host) => ...`, bundled from `src/browser/factory.ts` into
 * `dist/studio-client.js` when `@molis-ai/molis-work-plugin-studio` builds.
 */
export const AGENT_STUDIO_CLIENT_FACTORY_SCRIPT = readFileSync(new URL("./studio-client.js", import.meta.url), "utf8").trim();

/**
 * The ways as a list to choose from, where there is one column for them: a mark, the name and why, as the pages under it have, then what to
 * press, then what the one that is chosen looks like. Names set large and grey, one under another, read there as headings of nothing.
 */
const waysInColumn = (at: string): string => String.raw`${at} .as-ways{grid-template:none/minmax(0,1fr);gap:14px;min-height:0}${at} .as-ways>*{grid-area:auto;align-self:auto;margin:0}
${at} .as-ways__title{display:block;margin-bottom:-8px;color:var(--muted);font-size:13px;font-weight:400;letter-spacing:.03em}
${at} .as-ways>.as-names{display:flex;flex-direction:column;gap:2px;margin-inline:-10px}
${at} .as-names .as-credit{grid-template:auto auto/18px minmax(0,1fr) auto;gap:0 10px;align-items:baseline;padding:7px 10px;color:var(--ink);line-height:1.55}
${at} .as-names .as-credit:hover{background:var(--nav-hover)}${at} .as-names .as-credit[aria-pressed=true]{background:var(--nav-active)}
${at} .as-credit__mark{display:grid;align-self:start;margin-top:4px;color:var(--faint)}${at} [aria-pressed=true]>.as-credit__mark{color:var(--green)}.as-credit__mark svg{width:16px;height:16px}
${at} .as-names .as-name{grid-area:1/2;font-size:15px;font-weight:560;line-height:1.55}${at} .as-names .as-name i{transform:none}
${at} .as-names .as-credit__small{grid-area:1/3;justify-self:end}${at} .as-credit__why{display:block;grid-area:2/2/auto/-1;color:var(--muted);font-size:13px;text-wrap:pretty}
${at} .as-ways>.as-shows{margin-top:10px}${at} .as-shown{gap:14px}${at} .as-shown:not([data-on=true]),${at} .as-shown>figcaption{display:none}${at} .as-sketch{height:180px}`;

/**
 * The Studio's page: one column to talk in, and the tool beside it once there is one. Only the workbench's own tokens, and what is laid out
 * follows the pane's width, not the window's. The seven named motions each stand for something that is really happening: `as-shimmer` it
 * is being made, `as-arrive` a step or a way is there, `as-wiring` it is being tried by QA, `as-wired` the trying is over, `as-click` a press on a way,
 * `as-pop` one more thing is connected, `as-rise` it does something else now.
 */
export const AGENT_STUDIO_STYLES = String.raw`
.pb-surface:has(> .as-shell){padding:0!important;min-height:0;overflow:hidden}
.as-shell{--talk:max(300px,(100% - 20px)*var(--share,.4));position:relative;container:studio/inline-size;height:100%;min-height:0;color:var(--ink);font:14px/1.65 var(--font)}
.as-shell [hidden]{display:none!important}
.as-shell :is(h1,h2,h3,p,ul){margin:0;padding:0}.as-shell ul{list-style:none}
.as-shell>:is(.as-view,.as-work){height:100%;min-height:0}
.as-more{position:absolute;z-index:2;inset:0 8px auto auto;display:flex;align-items:center;height:44px}
/* The tool is laid over the page by the workbench, and a menu that opened there would lie under it: beside a tool it stands over the conversation. */
.as-shell:has(>.as-work[data-beside]:not([hidden])) .as-more{inset-inline-end:calc(100% - var(--talk) + 8px)}
.as-view{overflow:auto;scrollbar-gutter:stable}
.as-settings{display:flex;flex-direction:column;box-sizing:border-box;width:min(100%,680px);min-height:100%;margin:0 auto;padding:32px 24px calc(24px + var(--mw-bar-over,0px));gap:14px}
.as-note{color:var(--muted);font-size:14px;text-wrap:pretty}
/* A name as the project list sets one: the one in view in full ink, its letters opened up; the others stand back by how far they are from it. */
.as-name{min-width:0;font-size:24px;font-weight:460;line-height:1.4;overflow-wrap:anywhere;text-wrap:pretty}.as-name__word{display:inline-block}
.as-name i{display:inline-block;font-style:normal;transition:transform var(--dur-moment,640ms) var(--ease-quint)}
.as-credit{display:grid;align-items:baseline;width:100%;padding:8px 0;border:0;border-radius:var(--r-row,8px);background:none;color:color-mix(in srgb,var(--ink) calc(66% - var(--d,0)*6%),var(--paper));font:inherit;text-align:start;cursor:pointer;transition:color var(--dur-arrive) var(--ease-quint)}
.as-credit__small{justify-self:end;color:var(--muted);font-size:13px;letter-spacing:.03em;text-align:end;text-wrap:balance;transition:color var(--dur-arrive) var(--ease-quint)}
.as-credit:is(:hover,:focus-visible,[aria-pressed=true]){color:var(--ink)}.as-credit:is(:hover,:focus-visible,[aria-pressed=true]) .as-credit__small{color:var(--ink-soft)}
:is(.as-credit:is(:hover,:focus-visible,[aria-pressed=true]),.as-card) .as-name i{transform:translateX(calc(var(--i,0)*.07em))}
.as-start{--axis:minmax(0,1fr) minmax(0,1.45fr);display:grid;grid-template-columns:var(--axis);column-gap:32px;align-content:safe center;box-sizing:border-box;width:min(100%,1080px);min-height:100%;margin:0 auto;padding:32px 24px calc(24px + var(--mw-bar-over,0px))}
.as-start>:is(h1,.as-note){grid-column:2}.as-start>:is(.as-credits,.as-drafts){grid-column:1/-1}
:is(.as-start h1,.as-lead,.as-name,.as-me){word-break:auto-phrase}
.as-start h1{font-size:34px;font-weight:500;line-height:1.3;letter-spacing:-.01em;text-wrap:balance}.as-start>.as-note{margin-top:8px;font-size:15px}
.as-start .as-credit{grid-template-columns:var(--axis);column-gap:32px}.as-credits{margin-top:44px}
.as-drafts{margin-top:30px}.as-drafts h2{margin-inline-start:calc((100% - 32px)/2.45 + 32px);padding-bottom:4px;color:var(--muted);font-size:13px;font-weight:400;letter-spacing:.03em}.as-drafts .as-credit{padding:5px 0}.as-drafts .as-name{font-size:17px;font-weight:440}
.as-start>*{animation:as-arrive .72s var(--ease-quint) both}.as-start>:nth-child(2){animation-delay:.22s}.as-start>:nth-child(3){animation-delay:.42s}.as-start>:nth-child(4){animation-delay:.62s}
.as-pairs{display:flex;flex-direction:column}
.as-pair{display:grid;grid-template-columns:minmax(0,1fr) 18px minmax(0,1fr);gap:0 12px;align-items:center;padding:8px 0;font-size:15px;line-height:1.55;text-align:start}
.as-pair>svg{width:16px;height:16px;color:var(--faint)}
.as-was{color:var(--muted)}.as-will{font-weight:560}
.as-pair--head{padding:0 0 2px;color:var(--muted);font-size:12px}
.as-you{margin-inline-start:9px;padding:1px 7px;border-radius:var(--r-tag,6px);background:var(--blue-soft);color:var(--blue-dark);font-size:12px;white-space:nowrap}
.as-foot{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}
.as-work{display:grid;grid-template:auto minmax(0,1fr)/minmax(0,1fr);height:100%}
.as-work[data-beside]{grid-template-columns:var(--talk) minmax(0,1fr);column-gap:20px}
/* One line over both halves, in their columns: where you are on the left, what the tool is and can be done with it on the right. */
.as-bar{grid-column:1/-1;display:grid;grid-template-columns:subgrid;align-items:center;min-height:44px}
.as-bar__talk,.as-bar__tool{display:flex;align-items:center;gap:4px;min-width:0}.as-bar__talk{padding-inline:12px 48px}.as-bar__tool{padding-inline-end:16px}
.as-bar h1{flex:1;min-width:0;overflow:hidden;font-size:14px;font-weight:600;text-overflow:ellipsis;white-space:nowrap}
.as-turns{flex:none;display:flex;align-items:center;gap:2px;white-space:nowrap;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
.as-cap{flex:1;display:flex;align-items:center;gap:6px;min-width:0;color:var(--muted);font-size:13px}.as-cap>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.as-tools{display:flex;gap:2px}
.as-sides{display:none}
/* Between the two, what stands between two panes of the workbench: a short line at half height, which is taken hold of anywhere along the gap. */
.as-sash{position:absolute;z-index:1;inset:44px auto var(--mw-bar-over,0px) var(--talk);width:20px;cursor:col-resize;touch-action:none;outline:0}.as-work:not([data-beside])>.as-sash{display:none}
.as-sash::before,.as-sash::after{content:"";position:absolute;inset:calc(50% - 28px) calc(50% - .5px);background:var(--line-strong)}
.as-sash::after{inset-inline:calc(50% - 1.5px);border-radius:2px;opacity:0;transition:opacity var(--dur-hover) var(--ease-quint)}.as-sash:is(:hover,:focus-visible,[data-held])::after{opacity:1}.as-sash[data-held]::after{background:var(--accent)}
.as-talk{display:flex;flex-direction:column;gap:30px;overflow:auto;padding:max(20px,7vh) 24px calc(48px + var(--mw-bar-over,0px));scroll-padding-bottom:calc(48px + var(--mw-bar-over,0px));scrollbar-gutter:stable}
.as-talk>*{flex:none;box-sizing:border-box;width:min(100%,1080px);margin-inline:auto}.as-talk>:is(:empty,[hidden]){display:none}
.as-head{display:flex;flex-direction:column;gap:18px}
.as-thread{display:flex;flex-direction:column;gap:12px}
.as-thread>.as-me{overflow-wrap:anywhere;white-space:pre-wrap;font-weight:560}
/* While it is being found out, what the person said is what the screen is about; what they add to it is said after it. */
.as-work[data-stage=talk]:not([data-beside]) .as-talk>*{width:min(100%,680px)}.as-work[data-stage=talk]:not([data-beside]) .as-thread{margin-top:auto}.as-work[data-stage=talk]:not([data-beside]) .as-panel{margin-bottom:auto}
.as-work[data-stage=talk]:not([data-beside]) .as-me:not(.as-me~.as-me){font-size:24px;font-weight:460;line-height:1.5;text-wrap:pretty}.as-work[data-stage=talk]:not([data-beside]) .as-me[data-long]:not(.as-me~.as-me){font-size:18px;line-height:1.65}
.as-work[data-stage=talk]:not([data-beside]) .as-bar h1{visibility:hidden}
.as-receipt{display:flex;margin-top:-8px!important}.as-receipt:empty{display:none}
.as-files{display:flex;flex-wrap:wrap;gap:4px 16px;color:var(--muted);font-size:13px}.as-files span{display:inline-flex;align-items:center;gap:6px}.as-files svg{width:14px;height:14px}
.as-ai{max-width:100%;color:var(--ink-soft);font-size:15px;line-height:1.75;overflow-wrap:anywhere}.as-shell .as-ai :is(ul,ol){padding-inline-start:1.4em;list-style:revert}.as-shell .as-ai>*+*{margin-top:.6em}.as-ai strong{color:var(--ink)}
.as-panel{display:flex;flex-direction:column;gap:24px}
.as-lead{font-size:24px;font-weight:500;line-height:1.4;letter-spacing:-.01em;text-wrap:balance}.as-lead+.as-note{margin-top:-10px;font-size:15px;line-height:1.7}
.as-steps{display:flex;flex-direction:column}
/* The names at the left, what the one in view looks like at the right, nothing drawn between them. */
.as-ways{--small:168px;display:grid;grid-template:1fr auto auto 1fr/minmax(0,1fr) minmax(0,460px);gap:0 64px;min-height:min(60vh,540px)}
.as-names{grid-area:2/1}.as-ways>.as-buttons{grid-area:3/1;margin:24px 0 0 calc(var(--small) + 32px)}.as-ways>.as-shows{grid-area:1/2/-1;align-self:center}
.as-names .as-credit{grid-template-columns:var(--small) minmax(0,1fr);column-gap:32px}.as-ways__title,.as-credit__mark,.as-credit__why{display:none}
.as-shows{display:grid}.as-shown{grid-area:1/1;display:flex;flex-direction:column;gap:14px;margin:0;opacity:0;filter:blur(4px);visibility:hidden;transition:opacity var(--dur-arrive) var(--ease-quint),filter var(--dur-arrive) var(--ease-quint),visibility var(--dur-arrive)}.as-shown[data-on=true]{opacity:1;filter:none;visibility:visible}
.as-shown figcaption{color:var(--ink-soft);font-size:14px;line-height:1.7;text-wrap:pretty}
.as-sketch{display:block;height:280px;border-radius:14px;background:var(--paper);box-shadow:var(--lift-1);overflow:hidden}
.as-sketch iframe{display:block;width:100%;height:100%;border:0;pointer-events:none}
${waysInColumn(".as-work[data-beside]")}
.as-work[data-beside] .as-talk{padding-top:24px}
/* What it is, small, at the left of what there is to say of it. */
.as-row>h2{display:flex;align-items:baseline;justify-content:space-between;gap:9px;margin-bottom:6px;color:var(--muted);font-size:13px;font-weight:400;letter-spacing:.03em}
.as-work[data-stage=pick]:not([data-beside]) :is(.as-head,.as-thread,.as-panel){--small:168px}
.as-work[data-stage=pick]:not([data-beside]) :is(.as-head>.as-look,.as-thread>*,.as-panel>:not(.as-row,[data-sheet])){margin-inline-start:calc(var(--small) + 32px);max-width:680px}
.as-work[data-stage=pick]:not([data-beside]) .as-row{display:grid;grid-template-columns:var(--small) minmax(0,680px);column-gap:32px;align-items:baseline}.as-work[data-stage=pick]:not([data-beside]) .as-row>h2{justify-content:flex-end;margin:0;text-align:end;text-wrap:balance}
.as-head>:is([data-sheet],[data-pad]):empty{display:none}
.as-buttons{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.as-group{display:flex;align-items:baseline;justify-content:space-between;gap:9px;margin-bottom:4px;color:var(--muted);font-size:13px}.as-group a{color:inherit;text-decoration:underline;text-decoration-color:var(--line-strong);text-underline-offset:3px}.as-group a:hover{color:var(--ink)}
.as-pages{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:2px 20px;margin-inline:-10px}
.as-page{display:grid;grid-template-columns:18px minmax(0,1fr);gap:0 10px;width:100%;padding:7px 10px;border:0;border-radius:var(--r-row,8px);background:none;color:inherit;font:inherit;line-height:1.55;text-align:start;cursor:pointer}.as-page:hover{background:var(--nav-hover)}
.as-page>svg{width:16px;height:16px;margin-top:3px;color:var(--green)}.as-page b{font-weight:560}.as-page>span>span{display:block;color:var(--muted);font-size:13px}.as-page[aria-pressed=false]>svg{color:var(--faint)}.as-page[aria-pressed=false] b{color:var(--muted);font-weight:400}
.as-rule{padding:2px 0;font-size:15px}
.as-word{padding:0;border:0;border-bottom:1.5px solid var(--line-strong);background:none;color:inherit;font:inherit;font-weight:600;line-height:1.3;cursor:pointer}.as-word:hover,.as-word[aria-expanded=true]{border-color:var(--ink)}
.as-choices{display:flex;flex-wrap:wrap;gap:6px;padding:6px 0 8px}.as-choices [aria-pressed=true]{background:var(--nav-active);font-weight:600}
.as-uses{container-type:inline-size}.as-uses .as-lines{display:grid;grid-template-columns:minmax(0,1fr);column-gap:28px}@container (min-width:560px){.as-uses .as-lines{grid-template-columns:repeat(2,minmax(0,1fr))}}
.as-uses[data-counting] li{color:var(--muted);transition:color var(--dur-moment,640ms) var(--ease-quint)}.as-uses[data-counting] li[data-on]{color:var(--ink)}
.as-lines li{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:0 10px;align-items:start;padding:5px 0}
.as-mark{display:grid;place-items:center;height:23px;color:var(--muted)}.as-mark svg{width:15px;height:15px}.as-mark i{width:4px;height:4px;border-radius:50%;background:var(--faint)}.as-pop{display:grid;color:var(--green);animation:as-pop .28s cubic-bezier(.3,1.5,.5,1) both}
.as-line{min-width:0;overflow-wrap:anywhere}.as-whose{margin-inline-start:9px;color:var(--muted);font-size:13px}.as-why{display:block;color:var(--muted);font-size:13px;line-height:1.6}
.as-end{color:var(--muted);font-size:13px;line-height:23px;white-space:nowrap}.as-end [data-asks]{color:var(--amber-dark,var(--amber))}.as-end .mw-btn{margin-block:-3px}
.as-now{display:flex;align-items:center;gap:10px;color:var(--ink-soft);font-size:15px}.as-now+.as-note{margin:-10px 0 0 26px}
.as-work[data-stage=make] .as-head>.as-now{gap:12px;color:var(--ink);font-size:24px;font-weight:460;line-height:1.4}
.as-work[data-stage=make] .as-head>.as-now>.as-rise{background:linear-gradient(90deg,var(--ink) 40%,var(--muted) 50%,var(--ink) 60%) 0 0/200% 100%;background-clip:text;color:transparent;animation:as-rise .32s ease both,as-shimmer 3.2s linear infinite}
@media (prefers-reduced-motion:reduce),(forced-colors:active){.as-work[data-stage=make] .as-head>.as-now>.as-rise{background:none;color:inherit}}
.as-counts{width:100%;max-width:520px;border-collapse:collapse;font-size:14px}.as-counts :is(th,td){padding:6px 12px 6px 0;border-top:1px solid var(--line);font-weight:400;text-align:start;vertical-align:baseline}.as-counts thead :is(th,td){border-top:0;color:var(--muted);font-size:13px}.as-counts td:not(:last-child),.as-counts thead th:nth-child(n+2){width:72px;text-align:end;font-variant-numeric:tabular-nums}.as-counts td:last-child{width:1%;padding-inline-end:0;text-align:end;white-space:nowrap}.as-counts [data-less]{color:var(--amber);font-weight:500}.as-counts .as-why{display:block}
.as-told-entries{margin-top:4px;font-size:13px}.as-told-entries>summary{width:fit-content;color:var(--muted);cursor:pointer;list-style:none}.as-told-entries>summary::-webkit-details-marker{display:none}.as-told-entries>summary::after{content:"";display:inline-block;width:5px;height:5px;margin:0 0 3px 8px;border:solid currentColor;border-width:0 1.5px 1.5px 0;rotate:45deg}.as-told-entries[open]>summary::after{rotate:225deg;margin-bottom:0}.as-told-entries>summary:focus-visible{outline:var(--focus-stroke);outline-offset:2px;border-radius:4px}.as-told-entries ul{display:grid;margin:4px 0 0;padding:0;list-style:none}.as-told-entries li{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;padding:6px 0;border-top:1px solid var(--line)}.as-told-entries li>span:first-child{display:grid;flex:1 1 220px;min-width:0;overflow-wrap:anywhere}.as-told-entries .as-note{margin-top:4px;font-size:13px}
.as-look{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px}.as-look>span:nth-of-type(1){flex:1 1 200px}.as-look+.as-look{margin-top:12px}
.as-fold>summary{color:var(--muted);font-size:13px}.as-details>summary{color:var(--muted);font-size:13px}.as-details .mw-collapsible__body{display:flex;flex-direction:column;gap:16px;padding-top:10px}.as-details .mw-collapsible__body>.as-group{margin:0 0 -10px}
.as-questions{display:flex;flex-direction:column;gap:14px;padding-bottom:22px}
.as-pad{display:flex;flex-direction:column;gap:12px;position:relative}
.as-pad svg{display:block;width:100%;height:300px;border-radius:14px;background:#fff;box-shadow:var(--lift-1);touch-action:none;cursor:crosshair}
.as-pad path{fill:none;stroke:#1a1a1a;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.as-pad__hint{position:absolute;inset:0 0 auto;height:300px;display:grid;place-items:center;padding:0 24px!important;color:#666;font-size:13px;text-align:center;pointer-events:none}
.as-tool{display:flex;flex-direction:column;min-height:0;padding:4px 8px var(--mw-bar-over,0px) 0}
.as-work:not([data-beside])>.as-tool{display:none}
.as-stage{flex:1;min-height:0}.as-stage[data-covered]>[data-place]{display:none}
.as-told{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;padding:0 0 8px;color:var(--muted);font-size:13px}.as-told>span{flex:0 1 auto}.as-reason{max-width:100%;max-height:4.95em;overflow:auto;color:var(--ink-soft);font-size:13px;line-height:1.65;overflow-wrap:anywhere}.as-told>.as-reason{flex-basis:100%}
.as-data{display:flex;flex-direction:column;gap:20px;box-sizing:border-box;width:min(100%,668px);margin:0 auto;padding:20px 24px calc(40px + var(--mw-bar-over,0px))}.as-data>div{display:grid;gap:6px}.as-data .mw-object-row__copy>span{white-space:normal}.as-cap [data-theirs]{color:var(--ink)}
.as-tool[data-moving]{align-items:center;justify-content:center}.as-tool[data-moving]>.as-stage{display:none}.as-tool[data-moving]::before{content:attr(data-name);color:var(--muted);font-size:24px;font-weight:460}
.as-card{display:flex;flex-direction:column;align-items:center;justify-content:safe center;gap:12px;box-sizing:border-box;min-height:100%;padding:26px 28px;text-align:center}.as-card .as-name{font-size:30px}.as-card .as-lines{text-align:start}
.as-cap .mw-state-ring{flex:none;animation:as-wiring 1.6s ease-in-out infinite}
.as-cap .as-wired{flex:none;display:grid;color:var(--green);animation:as-wired 1.6s ease both}.as-cap .as-wired svg{width:15px;height:15px}
.as-credit[aria-pressed=true]{animation:as-click .18s ease}
.as-slot{height:100%;overflow:auto;animation:as-arrive .42s ease both}
.as-code{display:grid;grid-template-columns:minmax(120px,200px) minmax(0,1fr);height:100%}
.as-code nav{display:flex;flex-direction:column;padding:12px 6px;overflow:auto}
.as-code nav button{padding:4px 10px;border:0;border-radius:var(--r-row,8px);background:none;color:var(--muted);font:12px/1.6 var(--font-mono);text-align:start;overflow-wrap:anywhere;cursor:pointer}.as-code nav button:hover{background:var(--nav-hover)}.as-code nav [aria-current=true]{background:var(--nav-active);color:var(--ink)}
.as-code pre{margin:0;padding:14px;overflow:auto;font:12px/1.65 var(--font-mono);tab-size:2}
.as-settings header{position:sticky;top:0;z-index:1;display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-inline-start:-10px;background:var(--paper)}.as-settings [role=status]{margin-inline-start:auto}.as-settings h1{font-size:20px;font-weight:640}.as-settings h2{margin-bottom:4px;font-size:13px;font-weight:600}
.as-settings section{display:flex;flex-direction:column;gap:6px;padding-top:8px}
@keyframes as-shimmer{0%{background-position:100% 0}100%{background-position:-100% 0}}
@keyframes as-arrive{from{opacity:0;filter:blur(5px);transform:translateY(6px)}to{opacity:1;filter:none;transform:none}}
@keyframes as-wired{0%,70%{opacity:1}100%{opacity:0}}
@keyframes as-click{50%{transform:scale(.98)}}
@keyframes as-pop{from{transform:scale(0)}to{transform:none}}
@keyframes as-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes as-wiring{50%{opacity:.45}}
.as-arrive{animation:as-arrive .42s ease both}.as-rise{animation:as-rise .32s ease both}
@container studio (max-width:760px){
.as-start{--axis:minmax(0,1fr);padding-inline:18px}.as-start>:is(h1,.as-note){grid-column:1}.as-start h1{font-size:27px}.as-settings{padding-inline:16px}.as-start .as-credit{grid-template-columns:minmax(0,1fr);row-gap:1px}.as-credit__small{justify-self:start;text-align:start}.as-name{font-size:20px}.as-drafts h2{margin-inline-start:0}
.as-pair{grid-template-columns:18px minmax(0,1fr);gap:1px 6px}.as-pair .as-was{grid-column:1/-1;font-size:13px}.as-pair--head{display:none}
${waysInColumn(".as-work")}
.as-work[data-stage=pick]:not([data-beside]) .as-row{display:block}.as-work[data-stage=pick]:not([data-beside]) .as-row>h2{justify-content:flex-start;margin-bottom:6px;text-align:start}.as-work[data-stage=pick]:not([data-beside]) :is(.as-head>.as-look,.as-thread>*,.as-panel>:not(.as-row,[data-sheet])){margin-inline-start:0}
.as-lead,.as-work[data-stage=make] .as-head>.as-now{font-size:21px}
.as-work[data-beside]{grid-template-columns:minmax(0,1fr)}.as-work>.as-sash{display:none}
.as-bar{display:flex;gap:6px;padding-inline-end:48px}.as-bar__talk{flex:1;padding-inline-end:0}.as-bar__tool{padding:0}.as-work[data-beside] .as-sides{display:flex}
.as-work[data-beside][data-side=tool]>.as-bar{flex-wrap:wrap;row-gap:0}.as-work[data-side=tool] .as-bar__tool{flex:1 1 100%;min-height:36px;padding-inline:20px 12px}
/* Whose data it is, and that changes do not count, is read whole; what there is to press stands under it. */
.as-bar__tool:has([data-data]:not([hidden])){flex-wrap:wrap;row-gap:0}.as-bar__tool:has([data-data]:not([hidden]))>.as-cap{flex-basis:100%}.as-bar__tool>.as-cap>span{white-space:normal}.as-bar__tool>[data-data]{margin-inline-start:-4px}
.as-work:not([data-side=tool]) .as-bar__tool,.as-work[data-side=tool] .as-turns{display:none}
.as-shell:has(>.as-work[data-beside]:not([hidden])) .as-more{inset-inline-end:8px}.as-shell:has(>.as-work[data-beside][data-side=tool]:not([hidden])) .as-more{display:none}
.as-talk{padding-inline:16px}.as-tool{padding-inline:12px}
.as-work[data-beside]:not([data-side=tool])>.as-tool,.as-work[data-beside][data-side=tool]>.as-talk{display:none}
.as-code{grid-template:auto minmax(0,1fr)/minmax(0,1fr)}.as-code nav{flex-flow:row wrap}
/* The platform's sheet is agreed to only while all of it is in sight: on a phone it has the whole page to itself. */
.as-shell[data-agreeing] :is(.as-bar,.as-more,.as-thread,.as-questions,.as-panel,.as-head>:not([data-sheet])){display:none!important}
.as-shell[data-agreeing] .as-work{grid-template-rows:minmax(0,1fr)}.as-shell[data-agreeing] .as-talk{padding-block:0;scrollbar-gutter:auto}
}
@media (prefers-reduced-motion:reduce){.as-shell *{animation:none!important;transition:none!important}}
`;

/** The Studio's stage: the start, one draft and the settings, of which one shows. What is in them the page's own client draws (`browser/factory.ts`). */
export function renderAgentStudio(text: (key: string, values?: Record<string, string | number>) => string = uiText): string {
  const w = (key: string) => escapeHtml(text(key));
  const side = (value: string, key: string, on: boolean) => `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-act="side" data-value="${value}" aria-pressed="${on}">${w(key)}</button>`;
  const item = (act: string, key: string, iconName: "code" | "tune" | "trash", danger = false) => renderMenuItem({ label: text(key), iconName, danger, attrs: { "data-act": act } });
  const back = text("plugin-builder.page.back");
  return `<section class="as-shell" data-agent-studio>`
    + `<div class="as-view" data-studio-start></div>`
    + `<div class="as-work" data-studio-work data-side="talk" hidden><header class="as-bar"><div class="as-bar__talk">${renderButton({ label: back, variant: "ghost", icon: "chevron-left", iconOnly: true, attrs: { title: back, "data-act": "home" } })}<h1 data-studio-title translate="no"></h1><span class="as-turns" data-studio-turns hidden></span></div>`
    + `<span class="as-sides mw-toggle-group" role="group">${side("talk", "plugin-builder.page.side.talk", true)}${side("tool", "plugin-builder.page.side.tool", false)}</span><div class="as-bar__tool" data-studio-cap></div></header>`
    + `<div class="as-talk" data-studio-talk tabindex="0" role="region" aria-label="${w("plugin-builder.page.side.talk")}"><div class="as-head" data-studio-head></div><div class="as-thread" data-studio-thread></div><div class="as-questions" data-studio-questions hidden></div><div class="as-panel" data-studio-panel></div></div>`
    + `<div class="as-sash" data-studio-sash role="separator" aria-orientation="vertical" tabindex="0" aria-label="${w("plugin-builder.page.side.resize")}"></div><div class="as-tool" data-studio-tool></div></div>`
    + `<div class="as-view" data-studio-settings hidden></div>`
    + `<div class="as-more" data-studio-more>${renderPageMore({ id: "as-more", help: true, end: true, items: item("code", "plugin-builder.page.code", "code") + item("settings", "plugin-builder.page.settings", "tune") + item("delete", "plugin-builder.page.delete", "trash", true) })}</div><div data-studio-composer></div><input type="file" data-studio-files multiple hidden tabindex="-1" aria-hidden="true">`
    + `</section>`;
}

/** The studio's stage in the workbench (specs/artifact-positioning S4); its client comes with the plugin's workbench pack. */
export function renderStudioStage(text?: Parameters<typeof renderAgentStudio>[0]): string {
  const words = text ?? uiText;
  // The workbench copies the label into the pane's aria-label while the studio is open, so it is in the interface language.
  return '<section class="desktop-work-surface pb-surface" data-work-surface="' + BUILDER_PLUGIN_ID + '" data-work-surface-label="' + words("plugin-builder.workbench.plugin-studio") + '" hidden>' + renderAgentStudio(words) + '</section>';
}

/** The composition may give the contribution a word reader. With no override, the SDK uses the active Studio context. */
export interface BuilderUiModel { readonly primitives?: { text(value: string, values?: Record<string, string | number>): string } }

/** The studio's place in the workbench: its own entry in the plugin list and its stage. */
export const builderUiContribution: UiContribution<BuilderUiModel | null> = {
  descriptor: { contribution_id: BUILDER_UI_ID, kind: 'primary-page', label: 'Plugin Studio',
    surfaces: [{ surface_id: 'workbench', target_slot_id: 'workbench.main', format: 'declarative-html' }], slots: [] },
  render: request => {
    const primitives = request.model?.primitives;
    return renderStudioStage(primitives && ((key, values) => primitives.text(key, values)));
  },
};
