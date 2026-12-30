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
 * The Studio's page: one column to talk in, and the tool beside it once there is one. Only the workbench's own tokens, and what is laid out
 * follows the pane's width, not the window's. The seven named motions each stand for something that is really happening: `as-shimmer` not made
 * yet, `as-arrive` a step or a way is there, `as-wiring` it is being tried by QA, `as-wired` the trying is over, `as-click` a press on a way,
 * `as-pop` one more thing is connected, `as-rise` it does something else now.
 */
export const AGENT_STUDIO_STYLES = String.raw`
.pb-surface:has(> .as-shell){padding:0!important;min-height:0;overflow:hidden}
.as-shell{position:relative;container:studio/inline-size;height:100%;min-height:0;color:var(--ink);font:14px/1.65 var(--font)}
.as-shell [hidden]{display:none!important}
.as-shell :is(h1,h2,h3,p,ul){margin:0;padding:0}.as-shell ul{list-style:none}
.as-shell>:is(.as-view,.as-work){height:100%;min-height:0}
.as-more{position:absolute;z-index:2;inset:0 8px auto auto;display:flex;align-items:center;height:44px}
/* The tool is laid over the page by the workbench, and a menu that opened there would lie under it: beside a tool it stands over the conversation. */
.as-shell:has(>.as-work[data-beside]:not([hidden])) .as-more{inset-inline-end:calc(100% - max(300px,(100% - 20px)*.4) + 8px)}
.as-view{overflow:auto;scrollbar-gutter:stable}
.as-start,.as-settings{display:flex;flex-direction:column;box-sizing:border-box;width:min(100%,680px);min-height:100%;margin:0 auto;padding:32px 24px calc(24px + var(--mw-bar-over,0px));gap:14px}
.as-start{justify-content:flex-end}
.as-start h1{font-size:32px;font-weight:640;line-height:1.3;letter-spacing:-.02em;text-wrap:balance}
.as-note{color:var(--muted);font-size:14px;text-wrap:pretty}
.as-pairs{display:flex;flex-direction:column;margin:10px -12px}
.as-pair{display:grid;grid-template-columns:minmax(0,1fr) 18px minmax(0,1fr);gap:0 12px;align-items:center;padding:8px 0;font-size:15px;line-height:1.55;text-align:start}
button.as-pair{padding:12px;border:0;border-radius:var(--r-card,12px);background:none;color:inherit;font:inherit;font-size:15px;cursor:pointer}
button.as-pair:hover{background:var(--nav-hover)}
.as-pair>svg{width:16px;height:16px;color:var(--faint)}
.as-was{color:var(--muted)}.as-will{font-weight:560}
.as-pair--head{padding:0 0 2px;color:var(--muted);font-size:12px}
.as-you{margin-inline-start:9px;padding:1px 7px;border-radius:var(--r-tag,6px);background:var(--blue-soft);color:var(--blue-dark);font-size:12px;white-space:nowrap}
.as-drafts{display:flex;flex-direction:column;gap:2px;margin-top:8px}.as-drafts h2{color:var(--muted);font-size:12px;font-weight:500}
.as-drafts button{display:block;width:calc(100% + 20px);margin:0 -10px;padding:6px 10px;border:0;border-radius:var(--r-row,8px);background:none;color:inherit;font:inherit;text-align:start;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.as-drafts button:hover{background:var(--nav-hover)}
.as-foot{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}
.as-work{display:grid;grid-template:auto minmax(0,1fr)/minmax(0,1fr);height:100%}
.as-work[data-beside]{grid-template-columns:minmax(300px,2fr) minmax(0,3fr);column-gap:20px}
/* One line over both halves, in their columns: where you are on the left, what the tool is and can be done with it on the right. */
.as-bar{grid-column:1/-1;display:grid;grid-template-columns:subgrid;align-items:center;min-height:44px}
.as-bar__talk,.as-bar__tool{display:flex;align-items:center;gap:4px;min-width:0}.as-bar__talk{padding-inline:12px 48px}.as-bar__tool{padding-inline-end:16px}
.as-bar h1{flex:1;min-width:0;overflow:hidden;font-size:14px;font-weight:600;text-overflow:ellipsis;white-space:nowrap}
.as-turns{flex:none;display:flex;align-items:center;gap:2px;white-space:nowrap;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
.as-cap{flex:1;display:flex;align-items:center;gap:6px;min-width:0;color:var(--muted);font-size:13px}.as-cap>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.as-tools{display:flex;gap:2px}
.as-sides{display:none}
.as-talk{overflow:auto;padding:12px 24px calc(48px + var(--mw-bar-over,0px));scroll-padding-bottom:calc(48px + var(--mw-bar-over,0px));scrollbar-gutter:stable}
.as-talk>*{box-sizing:border-box;width:min(100%,860px);margin-inline:auto}
.as-thread{display:flex;flex-direction:column;gap:14px;padding-bottom:18px}
.as-work[data-stage=talk]:not([data-beside]) .as-talk>*{width:min(100%,680px)}
.as-thread>.as-me{align-self:flex-end;max-width:min(88%,540px);padding:8px 14px;border-radius:16px;background:var(--rail);overflow-wrap:anywhere;white-space:pre-wrap}
.as-receipt{display:flex;justify-content:flex-end;margin-top:-10px!important}.as-receipt:empty{display:none}
.as-files{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin-bottom:-6px!important}.as-files span{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:var(--r-tag,6px);background:var(--paper);box-shadow:var(--lift-1);font-size:12px}.as-files svg{width:13px;height:13px;color:var(--muted)}
.as-ai{max-width:100%;overflow-wrap:anywhere}.as-ai>*+*{margin-top:.6em}
.as-panel{display:flex;flex-direction:column;gap:18px}
.as-lead{font-size:20px;font-weight:640;line-height:1.45;letter-spacing:-.015em;text-wrap:balance}.as-lead+.as-note{margin-top:-14px}
.as-steps{display:flex;flex-direction:column}
.as-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}
.as-option{display:flex;flex-direction:column;padding:0;border:0;border-radius:16px;background:var(--paper);box-shadow:var(--lift-1);color:inherit;font:inherit;text-align:start;overflow:hidden;cursor:pointer;transition:box-shadow var(--dur-hover) ease,transform var(--dur-hover) ease}
.as-option:hover{box-shadow:var(--lift-2);transform:translateY(-2px)}.as-option:active{animation:as-click .2s ease}
.as-option[aria-pressed=true]{box-shadow:0 0 0 1.5px var(--ink)}
.as-sketch{display:block;height:176px;background:var(--rail)}.as-sketch--none{display:grid;place-items:center;color:var(--faint)}.as-sketch--none svg{width:26px;height:26px}.as-options:not([data-sketches]) .as-sketch{display:none}
.as-sketch iframe{display:block;width:100%;height:100%;border:0;pointer-events:none}
.as-option__words{display:flex;flex-direction:column;gap:2px;padding:12px 15px 15px}.as-option__words b{font-weight:600}.as-option__words span{color:var(--muted);font-size:13px;line-height:1.6}
.as-own{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;color:var(--muted);font-size:13px}.as-own>span:first-child{flex:1 1 280px}.as-own b{color:var(--ink);font-weight:600}
.as-panel>:is([data-sheet],[data-pad]):empty{display:none}
.as-buttons{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.as-group{display:flex;align-items:baseline;justify-content:space-between;gap:9px;margin-bottom:4px;color:var(--muted);font-size:13px}.as-group a{color:inherit;text-decoration:underline;text-decoration-color:var(--line-strong);text-underline-offset:3px}.as-group a:hover{color:var(--ink)}
.as-pages{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:2px 20px;margin-inline:-10px}
.as-page{display:grid;grid-template-columns:18px minmax(0,1fr);gap:0 10px;width:100%;padding:7px 10px;border:0;border-radius:var(--r-row,8px);background:none;color:inherit;font:inherit;line-height:1.55;text-align:start;cursor:pointer}.as-page:hover{background:var(--nav-hover)}
.as-page>svg{width:16px;height:16px;margin-top:3px;color:var(--green)}.as-page b{font-weight:560}.as-page>span>span{display:block;color:var(--muted);font-size:13px}.as-page[aria-pressed=false]>svg{color:var(--faint)}.as-page[aria-pressed=false] b{color:var(--muted);font-weight:400}
.as-rule{padding:2px 0;font-size:15px}
.as-word{padding:0;border:0;border-bottom:1.5px solid var(--line-strong);background:none;color:inherit;font:inherit;font-weight:600;line-height:1.3;cursor:pointer}.as-word:hover,.as-word[aria-expanded=true]{border-color:var(--ink)}
.as-choices{display:flex;flex-wrap:wrap;gap:6px;padding:6px 0 8px}.as-choices [aria-pressed=true]{background:var(--nav-active);font-weight:600}
.as-uses{container-type:inline-size}.as-uses .as-lines{display:grid;grid-template-columns:minmax(0,1fr);column-gap:28px}@container (min-width:560px){.as-uses .as-lines{grid-template-columns:repeat(2,minmax(0,1fr))}}
.as-lines li{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:0 10px;align-items:start;padding:5px 0}
.as-mark{display:grid;place-items:center;height:23px;color:var(--muted)}.as-mark svg{width:15px;height:15px}.as-mark i{width:4px;height:4px;border-radius:50%;background:var(--faint)}.as-pop{display:grid;color:var(--green);animation:as-pop .28s cubic-bezier(.3,1.5,.5,1) both}
.as-line{min-width:0;overflow-wrap:anywhere}.as-whose{margin-inline-start:9px;color:var(--muted);font-size:13px}.as-why{display:block;color:var(--muted);font-size:13px;line-height:1.6}
.as-end{color:var(--muted);font-size:13px;line-height:23px;white-space:nowrap}.as-end [data-asks]{color:var(--amber-dark,var(--amber))}.as-end .mw-btn{margin-block:-3px}
.as-now{display:flex;align-items:center;gap:10px;font-size:15px;font-weight:560}.as-now+.as-note{margin:-14px 0 0 24px}
.as-look{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px}.as-look>span:nth-of-type(1){flex:1 1 200px}
.as-fold>summary{color:var(--muted);font-size:13px}.as-details>summary{color:var(--muted);font-size:13px}.as-details .mw-collapsible__body{display:flex;flex-direction:column;gap:16px;padding-top:10px}.as-details .mw-collapsible__body>.as-group{margin:0 0 -10px}
.as-questions{display:flex;flex-direction:column;gap:14px;padding-bottom:22px}
.as-pad{display:flex;flex-direction:column;gap:12px;position:relative}
.as-pad svg{display:block;width:100%;height:300px;border-radius:14px;background:#fff;box-shadow:var(--lift-1);touch-action:none;cursor:crosshair}
.as-pad path{fill:none;stroke:#1a1a1a;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.as-pad__hint{position:absolute;inset:0 0 auto;height:300px;display:grid;place-items:center;padding:0 24px!important;color:#666;font-size:13px;text-align:center;pointer-events:none}
.as-tool{display:flex;flex-direction:column;min-height:0;padding:4px 16px calc(16px + var(--mw-bar-over,0px)) 0}
.as-work:not([data-beside])>.as-tool{display:none}
.as-stage{flex:1;min-height:0;padding:8px;border-radius:18px;background:var(--paper);box-shadow:var(--lift-1)}
.as-stage[data-shown=qa]{animation:as-wiring 1.6s ease-in-out infinite}
.as-slot{height:100%;overflow:auto;animation:as-arrive .42s ease both}
.as-plain,.as-growing{display:flex;flex-direction:column;gap:14px;padding:26px 28px}.as-plain{align-items:flex-start}
.as-growing span{display:block}.as-growing .mw-skeleton{display:block;width:100%;height:14px;animation:as-shimmer 1.5s linear infinite}
.as-code{display:grid;grid-template-columns:minmax(120px,200px) minmax(0,1fr);height:100%}
.as-code nav{display:flex;flex-direction:column;padding:12px 6px;overflow:auto}
.as-code nav button{padding:4px 10px;border:0;border-radius:var(--r-row,8px);background:none;color:var(--muted);font:12px/1.6 var(--font-mono);text-align:start;overflow-wrap:anywhere;cursor:pointer}.as-code nav button:hover{background:var(--nav-hover)}.as-code nav [aria-current=true]{background:var(--nav-active);color:var(--ink)}
.as-code pre{margin:0;padding:14px;overflow:auto;font:12px/1.65 var(--font-mono);tab-size:2}
.as-settings header{display:flex;align-items:center;gap:8px;margin-inline-start:-10px}.as-settings h1{font-size:20px;font-weight:640}.as-settings h2{margin-bottom:4px;font-size:13px;font-weight:600}
.as-settings section{display:flex;flex-direction:column;gap:6px;padding-top:8px}
@keyframes as-shimmer{0%{background-position:100% 0}100%{background-position:-100% 0}}
@keyframes as-arrive{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
@keyframes as-wired{0%,70%{opacity:1}100%{opacity:0}}
@keyframes as-click{50%{transform:scale(.98)}}
@keyframes as-pop{from{transform:scale(0)}to{transform:none}}
@keyframes as-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes as-wiring{50%{box-shadow:0 0 0 1.5px var(--blue)}}
.as-arrive{animation:as-arrive .42s ease both}.as-rise{animation:as-rise .32s ease both}
@container studio (max-width:760px){
.as-start h1{font-size:27px}.as-start,.as-settings{padding-inline:16px}
.as-pair{grid-template-columns:18px minmax(0,1fr);gap:1px 6px}.as-pair .as-was{grid-column:1/-1;font-size:13px}.as-pair--head{display:none}
.as-option{flex-direction:row}.as-sketch{flex:none;width:44%;height:136px}
.as-work[data-beside]{grid-template-columns:minmax(0,1fr)}
.as-bar{display:flex;gap:6px;padding-inline-end:48px}.as-bar__talk{flex:1;padding-inline-end:0}.as-bar__tool{padding:0}.as-cap{display:none}.as-work[data-beside] .as-sides{display:flex}
.as-work:not([data-side=tool]) .as-bar__tool,.as-work[data-side=tool] .as-turns{display:none}
.as-shell:has(>.as-work[data-beside]:not([hidden])) .as-more{inset-inline-end:8px}.as-shell:has(>.as-work[data-beside][data-side=tool]:not([hidden])) .as-more{display:none}
.as-talk{padding-inline:16px}.as-tool{padding-inline:12px}
.as-work[data-beside]:not([data-side=tool])>.as-tool,.as-work[data-beside][data-side=tool]>.as-talk{display:none}
.as-code{grid-template:auto minmax(0,1fr)/minmax(0,1fr)}.as-code nav{flex-flow:row wrap}
/* The platform's sheet is agreed to only while all of it is in sight: on a phone it has the whole page to itself. */
.as-shell:has(.as-sheet) :is(.as-bar,.as-more,.as-thread,.as-questions,.as-panel>:not([data-sheet])){display:none!important}
.as-shell:has(.as-sheet) .as-work{grid-template-rows:minmax(0,1fr)}.as-shell:has(.as-sheet) .as-talk{padding-block:0;scrollbar-gutter:auto}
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
    + `<div class="as-talk" data-studio-talk tabindex="0" role="region" aria-label="${w("plugin-builder.page.side.talk")}"><div class="as-thread" data-studio-thread></div><div class="as-questions" data-studio-questions hidden></div><div class="as-panel" data-studio-panel></div></div>`
    + `<div class="as-tool" data-studio-tool></div></div>`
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
