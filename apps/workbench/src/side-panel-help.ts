import { readFileSync } from "node:fs";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SidePanelPrimitives } from "./side-panel.js";

/**
 * Right-side reading view for Scheme A on-demand help ("在右栏继续看", Batch 03 / Batch 40 VUX-55).
 * Hidden until requested via `molis:side-open { tab: "help", target }`. Accepts only plain-text structured
 * sections (zero raw HTML from iframes), shown whole, and renders exclusively via DOM `textContent`.
 */
export function renderSideHelp(primitives: SidePanelPrimitives): string {
  const { icon } = primitives;
  return `<div class="mw-help-side" data-side-help tabindex="-1" role="region" aria-label="${uiText("workbench.side-panel-tab.help")}">
    <div class="mw-help-side__head">
      ${icon("question")}
      <strong class="mw-help-side__title" data-side-help-title>${uiText("workbench.side-panel-tab.help")}</strong>
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm mw-btn--icon-only" data-slot="button" data-side-help-close aria-label="${uiText("common.help.close")}">${icon("x")}</button>
    </div>
    <div class="mw-help-side__ctx" data-side-help-ctx hidden></div>
    <div class="mw-help-side__body" data-side-help-body></div>
  </div>`;
}

export const SIDE_HELP_SCRIPT = readFileSync(new URL("../dist/side-help-client.js", import.meta.url), "utf8");
