import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SidePanelPrimitives } from "./side-panel.js";

/**
 * The 电脑 tab of the side panel (specs/computer-use). The Assistant operates desktop apps through the local Host's
 * computer helper; this tab shows the live picture of the app it is looking at — only that app's window, password
 * fields covered — with a click marker, the current app and what this step is doing, and stop / pause / take over /
 * hand back. It is kept apart from the 浏览器 tab on purpose: two different trust levels. The person watches here and
 * acts on the real apps themselves after taking over; the picture is one-way.
 */
export function renderSideComputer({ icon }: SidePanelPrimitives): string {
  const control = (action: string, label: string, glyph: Parameters<SidePanelPrimitives["icon"]>[0]) =>
    `<button class="side-computer-btn" type="button" data-computer-action="${action}" hidden>${icon(glyph)}<span>${label}</span></button>`;
  return `<div class="side-computer" data-computer>
      <div class="side-computer-approval" data-computer-approval hidden role="alertdialog" aria-live="assertive" aria-label="${uiText("workbench.side-panel-computer.assistant-asks-confirm")}"></div>
      <div class="side-computer-view" data-computer-view role="application" aria-roledescription="${uiText("workbench.side-panel-computer.computer-screen")}" aria-label="${uiText("workbench.side-panel-computer.computer-screen")}">
        <canvas data-computer-canvas aria-hidden="true"></canvas>
        <span class="side-computer-marker" data-computer-marker hidden aria-hidden="true"></span>
        <div class="side-computer-cover" data-computer-cover>
          <div class="side-computer-cover-copy" data-computer-cover-copy>
            <p class="side-computer-cover-title">${uiText("workbench.side-panel-computer.assistant-has-not-started-using-computer-yet")}</p>
            <p>${uiText("workbench.side-panel-computer.when-ask-assistant-use-app-computer-shows-app")}</p>
          </div>
        </div>
      </div>
      <div class="side-computer-strip" data-computer-strip hidden role="status" aria-live="polite">
        <div class="side-computer-doing"><span class="side-computer-app" data-computer-app></span><span class="side-computer-activity" data-computer-activity></span></div>
        <div class="side-computer-controls">
          ${control("pause", uiText.text("workbench.side-panel-computer.pause"), "pause")}${control("handback", uiText.text("workbench.side-panel-computer.hand-back-assistant"), "play")}${control("takeover", uiText.text("workbench.side-panel-computer.take-over"), "switch")}${control("shelf", uiText.text("workbench.side-panel-computer.add-shelf"), "archive")}${control("stop", uiText.text("workbench.side-panel-computer.stop"), "x")}
        </div>
      </div>
      <div class="side-computer-status" data-computer-status hidden></div>
      <p class="side-computer-live" data-computer-live role="status" aria-live="polite"></p>
    </div>`;
}

export const SIDE_COMPUTER_STYLES = String.raw`
.side-computer{position:relative;display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;overflow-wrap:anywhere}
.side-computer-view{position:relative;flex:1;min-height:0;display:grid;place-items:center;background:var(--terminal);overflow:hidden}
.side-computer-view canvas{max-width:100%;max-height:100%;object-fit:contain;image-rendering:auto}
.side-computer-marker{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid var(--accent);background:color-mix(in srgb,var(--accent) 25%,transparent);pointer-events:none;animation:side-computer-ping var(--dur-move) var(--ease-quint)}
@keyframes side-computer-ping{from{transform:scale(1.8);opacity:0}to{transform:scale(1);opacity:1}}
@media (prefers-reduced-motion: reduce){.side-computer-marker{animation:none}}
.side-computer-cover{position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;background:var(--paper);color:var(--muted)}
.side-computer-cover[hidden]{display:none}
.side-computer-cover-title{font:var(--weight-title,600) 15px/1.3 var(--font);color:var(--ink);margin:0 0 6px}
.side-computer-strip{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-top:1px solid var(--line)}
.side-computer-doing{display:flex;flex-direction:column;gap:2px;min-width:0}
.side-computer-app{font:var(--weight-title,600) 12px/1.2 var(--font);color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-computer-activity{font:13px/1.3 var(--font);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.side-computer-activity[data-repeating]{white-space:normal;overflow-wrap:anywhere}
.side-computer-controls{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;max-width:100%}
.side-computer-btn{display:inline-flex;align-items:center;gap:4px;min-height:30px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--ink);cursor:pointer;font:var(--weight-title,600) 12px/1 var(--font)}
.side-computer-btn[hidden]{display:none}
.side-computer-btn[data-computer-action="stop"]{color:var(--red)}
.side-computer-status{flex:0 1 auto;min-height:0;overflow-wrap:anywhere;padding:12px 14px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:10px;font:13px/1.45 var(--font);color:var(--ink);overflow:auto}
.side-computer-status[hidden]{display:none}
.side-computer-status h3{font:var(--weight-title,600) 14px/1.3 var(--font);margin:0}
.side-computer-status .side-computer-perm{display:flex;align-items:center;justify-content:space-between;gap:8px}
.side-computer-approval{position:absolute;left:10px;right:10px;top:10px;z-index:3;padding:12px 14px;max-height:calc(100% - 20px);overflow:auto;overflow-wrap:anywhere;border-radius:var(--r-card);background:var(--amber-soft);box-shadow:var(--lift-2);display:flex;flex-direction:column;gap:10px}
.side-computer-approval[hidden]{display:none}
.side-computer-approval-row{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.side-computer :is(.side-computer-approval,.side-computer-status) .mw-btn{max-width:100%;white-space:normal;height:auto}
@media(pointer:coarse){.side-computer .side-computer-btn,.side-computer .mw-btn{min-height:44px;min-width:44px}}
.side-computer-live{flex:none;margin:0;padding:6px 10px;font:12px/1.3 var(--font);color:var(--muted);min-height:1.3em}
`;

export const SIDE_COMPUTER_SCRIPT = readFileSync(new URL("../dist/side-computer-client.js", import.meta.url), "utf8");
