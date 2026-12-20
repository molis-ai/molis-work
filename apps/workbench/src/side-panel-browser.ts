import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SidePanelPrimitives } from "./side-panel.js";

/**
 * The browser tab of the side panel (specs/archive/side-panel P2). The page lives in the local Host's browser; this tab shows
 * its screencast and sends the person's pointer, keys and input-method text back over one socket. The address bar,
 * problems, dialogs, file choosing and downloads are all this tab's; what the assistant does on the page shows here too.
 */
export function renderSideBrowser({ icon }: SidePanelPrimitives): string {
  const tool = (action: string, label: string, glyph: Parameters<SidePanelPrimitives["icon"]>[0], extra = "") =>
    `<button class="side-browser-tool" type="button" data-browser-action="${action}" aria-label="${label}" title="${label}"${extra}>${icon(glyph)}</button>`;
  return `<div class="side-browser" data-browser>
      <form class="side-browser-bar" data-browser-bar role="toolbar" aria-label="${uiText("workbench.side-panel-browser.browser-address-navigation")}">
        ${tool("back", uiText.text("workbench.side-panel-browser.back"), "back", " disabled")}${tool("forward", uiText.text("workbench.side-panel-browser.forward"), "arrow", " disabled")}${tool("reload", uiText.text("workbench.side-panel-browser.refresh"), "refresh")}${tool("stop", uiText.text("workbench.side-panel-browser.stop-loading"), "x", " hidden")}
        <label class="side-browser-address" data-browser-address-field>
          <span class="side-browser-identity" data-browser-identity aria-hidden="true">${icon("globe")}</span>
          <span class="side-browser-lock" data-browser-lock hidden aria-hidden="true">${icon("lock")}</span>
          <input type="text" inputmode="url" data-mw-plain-input data-browser-address placeholder="${uiText("workbench.side-panel-browser.enter-address-search")}" aria-label="${uiText("workbench.side-panel-browser.address")}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go">
        </label>
        ${tool("sites", uiText.text("workbench.side-panel-browser.what-assistant-may-do-sites"), "shield", ' aria-haspopup="true" aria-expanded="false"')}${tool("give", uiText.text("workbench.side-panel-browser.hand-page-assistant"), "sparkles")}
      </form>
      <div class="side-browser-search" data-search-picker hidden role="group" aria-labelledby="browser-search-prompt">
        <strong id="browser-search-prompt">${uiText("workbench.side-panel-browser.choose-engine")}</strong>
        <div class="side-browser-actions-row" data-search-choices></div>
      </div>
      <div class="side-browser-sites" data-browser-sites hidden role="dialog" aria-label="${uiText("workbench.side-panel-browser.what-assistant-may-do-sites")}"></div>
      <div class="side-browser-approval" data-browser-approval hidden role="alertdialog" aria-live="assertive" aria-label="${uiText("workbench.side-panel-browser.assistant-asks-confirm")}"></div>
      <div class="side-browser-strip" data-browser-strip hidden></div>
      <div class="side-browser-view" data-browser-view role="application" aria-roledescription="${uiText("workbench.side-panel-browser.web-page")}" aria-label="${uiText("workbench.side-panel-browser.web-page")}">
        <canvas data-browser-canvas aria-hidden="true"></canvas>
        <textarea class="side-browser-keys-textarea" data-browser-keys aria-label="${uiText("workbench.side-panel-browser.type-into-page")}" autocomplete="off" autocapitalize="off" spellcheck="false" tabindex="-1"></textarea>
        <span class="side-browser-marker" data-browser-marker hidden aria-hidden="true"></span>
        <div class="side-browser-cover" data-browser-cover>
          <div class="side-browser-cover-copy" data-browser-cover-copy>
            <p class="side-browser-cover-title">${uiText("workbench.side-panel-browser.enter-address-above-start-browsing")}</p>
            <p>${uiText("workbench.side-panel-browser.sign-ins-here-separate-own-browser-site-sign")}</p>
          </div>
        </div>
        <div class="side-browser-sheet" data-browser-sheet hidden role="dialog" aria-modal="false" aria-labelledby="side-browser-sheet-title"></div>
      </div>
      <div class="side-browser-control" data-browser-control hidden role="status" aria-live="polite"></div>
      <p class="side-browser-live" data-browser-live role="alert" hidden></p>
      <input type="file" data-browser-file hidden tabindex="-1">
    </div>`;
}

export const SIDE_BROWSER_STYLES = String.raw`
.side-browser{position:relative;display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.side-browser-search{padding:8px;border-bottom:1px solid var(--line)}
.side-browser-search[hidden]{display:none}
.side-browser-bar{display:flex;align-items:center;gap:2px;flex:none;padding:6px 8px;border-bottom:1px solid var(--line)}
.side-browser-tool{display:inline-grid;place-items:center;flex:none;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint),color var(--dur-hover) var(--ease-quint)}
.side-browser-tool svg{width:16px;height:16px}
.side-browser-tool:hover:not(:disabled){background:var(--nav-hover);color:var(--ink)}
.side-browser-tool:disabled{opacity:.4;cursor:default}
.side-browser-tool[hidden]{display:none}
.side-browser-tool:focus-visible,.side-browser-address:focus-within{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-browser-address{display:flex;align-items:center;gap:6px;flex:1;min-width:0;height:32px;margin:0 4px;padding:0 10px;border-radius:8px;background:var(--wash,var(--nav-hover));color:var(--ink)}
.side-browser-address svg{width:14px;height:14px;flex:none;color:var(--muted)}
.side-browser-address [hidden]{display:none}
.side-browser-address input{flex:1;min-width:0;border:0;padding:0;background:transparent;color:inherit;font:inherit;font-size:13px;outline:none}
.side-browser-address input::placeholder{color:var(--faint,var(--muted))}
.side-browser-strip{display:flex;align-items:center;gap:8px;flex:none;padding:8px 12px;border-bottom:1px solid var(--line);font-size:12px;color:var(--ink-soft,var(--ink))}
.side-browser-strip[hidden]{display:none}
.side-browser-strip p{flex:1;min-width:0;margin:0;line-height:1.5}
.side-browser-strip[data-tone=problem]{background:color-mix(in srgb,var(--red) 8%,var(--paper))}
.side-browser-view{position:relative;flex:1;min-height:0;overflow:hidden;background:var(--paper);outline:none;cursor:default}
.side-browser-view:focus-within{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--accent) 40%,transparent)}
.side-browser-view canvas{position:absolute;inset:0;display:block;width:100%;height:100%}
.side-browser-keys-textarea{position:absolute;left:0;top:0;width:1px;height:1px;padding:0;border:0;opacity:0;resize:none;overflow:hidden;font-size:16px;pointer-events:none}
.side-browser-marker{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid var(--accent);background:color-mix(in srgb,var(--accent) 18%,transparent);pointer-events:none;transition:transform var(--dur-move) var(--ease-quint),opacity var(--dur-move) var(--ease-quint)}
.side-browser-marker[hidden]{display:none}
.side-browser-cover{position:absolute;inset:0;display:grid;place-items:center;padding:24px;background:var(--paper);color:var(--muted);font-size:13px;line-height:1.7;text-align:center}
.side-browser-cover[hidden]{display:none}
.side-browser-cover-copy{max-width:340px}
.side-browser-cover-copy p{margin:0 0 8px}
.side-browser-cover-title{color:var(--ink);font-size:15px;font-weight:500}
.side-browser-cover .mw-btn{margin-top:8px}
.side-browser-sheet{position:absolute;left:12px;right:12px;top:12px;display:grid;gap:10px;padding:16px;border:0;border-radius:12px;background:var(--paper);box-shadow:var(--lift-3);font-size:13px;line-height:1.6}
.side-browser-sheet[hidden]{display:none}
.side-browser-sheet h2{margin:0;font-size:13px;font-weight:600}
.side-browser-sheet p{margin:0;overflow-wrap:anywhere;white-space:pre-wrap;max-height:40vh;overflow:auto}
.side-browser-sheet input[type=text]{height:32px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--ink);font:inherit;font-size:13px}
.side-browser-sheet .side-browser-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.side-browser-control{display:flex;align-items:center;gap:8px;flex:none;padding:8px 12px;border-top:1px solid var(--line);font-size:12px}
.side-browser-control[hidden]{display:none}
.side-browser-control p{flex:1;min-width:0;margin:0;line-height:1.5;overflow-wrap:anywhere}
.side-browser-control[data-mode=assistant]{background:var(--surface-soft)}
.side-browser-live{flex:none;margin:0;padding:6px 10px;border-top:1px solid var(--line);font:12px/1.4 var(--font);color:var(--red);overflow-wrap:anywhere}
.side-browser-live[hidden]{display:none}
.side-browser-approval,.side-browser-sites{display:grid;gap:8px;flex:none;padding:12px;border-bottom:1px solid var(--line);font-size:13px;line-height:1.6}
.side-browser-approval{grid-template-columns:minmax(0,1fr);background:var(--amber-soft);max-height:100%;overflow:auto;overflow-wrap:anywhere}
.side-browser-approval .side-browser-actions-row{justify-content:flex-end}
.side-browser :is(.side-browser-approval,.side-browser-control,.side-browser-strip) .mw-btn{max-width:100%;white-space:normal;height:auto}
@media(pointer:coarse){
  .side-browser :is(.mw-btn,.side-browser-tool,.side-browser-address,.side-browser-address input){min-width:44px;min-height:44px}
  .side-browser-address{margin:0;padding-inline:6px}
  @container side-panel (max-width:400px){
    .side-browser-bar{flex-wrap:wrap}
    .side-browser-address{order:-1;flex-basis:100%}
    .side-browser-tool[data-browser-action=sites]{margin-inline-start:auto}
    .side-browser-approval{flex-shrink:1;min-height:0}
  }
}
.side-browser-approval[hidden],.side-browser-sites[hidden]{display:none}
.side-browser-approval-note{margin:0;color:var(--muted)}
.side-browser-approval h2,.side-browser-sites h2{margin:0;font-size:13px;font-weight:600}
.side-browser-approval p,.side-browser-sites p{margin:0;overflow-wrap:anywhere}
.side-browser-approval-copy{display:contents}
.side-browser-approval dl{display:grid;grid-template-columns:fit-content(40%) minmax(0,1fr);gap:2px 12px;margin:0;font-size:12px}
.side-browser-approval dt{color:var(--muted)}.side-browser-approval dd{margin:0;overflow-wrap:anywhere}
.side-browser-actions-row{display:flex;flex-wrap:wrap;gap:8px}
.side-browser-sites ul{display:grid;gap:4px;margin:0;padding:0;list-style:none}
.side-browser-sites li{display:flex;align-items:center;gap:8px;font-size:12px}
.side-browser-toggle{display:flex;align-items:center;gap:8px;font-size:12px}
.side-browser-sites li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(pointer:coarse), (min-width:601px) and (max-width:760px){
  @container side-panel (max-width:420px){
    .side-browser-approval{gap:6px;padding-block:8px}
    .side-browser-approval .side-browser-actions-row{flex-wrap:nowrap;gap:6px}
    .side-browser-approval .mw-btn{flex:1 1 0;min-width:0;padding-inline:6px;white-space:normal;overflow-wrap:anywhere;line-height:1.2;text-align:center}
    .side-browser-approval [data-browser-action=approve-site]{flex-grow:1.6}
  }
}
@media(min-width:601px) and (max-width:760px){
  @container side-panel (max-width:420px){
    .side-browser-approval-copy{display:block;max-height:clamp(26px,calc(33dvh - 159px),120px);overflow:auto}
    .side-browser-approval-copy:focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset,-1px)}
    .side-browser-approval-copy dl{margin-block-start:4px}
    .side-browser:has(.side-browser-sites:not([hidden])){display:grid;grid-template:min-content min-content min-content minmax(0,1fr) min-content/minmax(0,1fr)}
    .side-browser>*{grid-column:1}
    .side-browser-bar{grid-row:1}
    .side-browser-approval{grid-row:2}
    .side-browser-strip{grid-row:3}
    .side-browser-view,.side-browser-sites{grid-row:4}
    .side-browser-control{grid-row:5}
    .side-browser-sites{z-index:1;align-self:start;min-height:0;max-height:100%;grid-template-columns:minmax(0,1fr);overflow:auto;background:var(--paper)}
    .side-browser-sites ul{grid-template-columns:minmax(0,1fr)}
    @media(max-height:750px){
      .side-browser-bar,.side-browser-control{padding-block:4px}
      .side-browser-control p{line-height:1.35;max-height:3lh;overflow:auto;overflow-wrap:anywhere}
      .side-browser-control .mw-btn{flex:none;max-width:52%;white-space:normal;line-height:1.25;text-align:center}
    }
  }
}
@media(prefers-reduced-motion:reduce){.side-browser-marker{transition:none}}
`;

/** Runs once per workbench document; connects the first time the browser tab shows. */
export const SIDE_BROWSER_SCRIPT = readFileSync(new URL("../dist/side-browser-client.js", import.meta.url), "utf8");
