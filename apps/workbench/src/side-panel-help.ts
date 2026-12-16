import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Right-side reading view for Scheme A on-demand help ("在右栏继续看", Batch 03 / Batch 40 VUX-55).
 * Hidden until requested via `molis:side-open { tab: "help", target }`. Accepts only plain-text structured
 * sections (zero raw HTML from iframes), shown whole, and renders exclusively via DOM `textContent`.
 */
export function renderSideHelp(): string {
  return `<div class="mw-help-side" data-side-help tabindex="-1" role="region" aria-label="${uiText("workbench.side-panel-tab.help")}">
    <strong class="mw-help-side__title" data-side-help-title hidden></strong>
    <div class="mw-help-side__ctx" data-side-help-ctx hidden></div>
    <div class="mw-help-side__body" data-side-help-body></div>
  </div>`;
}

export const SIDE_HELP_SCRIPT = readFileSync(new URL("../dist/side-help-client.js", import.meta.url), "utf8");
