import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What the Goal chrome writes with: the page's words, its escaping and its icons. */
export interface GoalChromePrimitives {
  readText: (text: string, values?: Record<string, string | number>) => string;
  escapeHtml: (value: unknown) => string;
  icon: (name: PluginIconName) => string;
}

/**
 * The open Goal's bar: the way back, named for where the person came from (the page writes the name, 「‹ 列表」 by default), and the
 * Goal's 「···」, which the page moves here from the document it opens. The title is the document's own heading.
 */
export function renderImmersiveGoalHeader(primitives: GoalChromePrimitives): string {
  const { escapeHtml, icon } = primitives;
  const place = uiText.text("goals.workbench-stage.list");
  return `<header class="goal-node-toolbar"><button class="mw-btn mw-btn--ghost mw-btn--sm goal-node-back" type="button" data-goal-collapse aria-label="${uiText("goals.chrome.back-to", { place })}" title="${uiText("goals.chrome.back-to", { place })}">${icon("chevron-left")}<span data-goal-back-label>${escapeHtml(place)}</span></button><div class="goal-node-end" data-goal-bar-end></div>
  </header>`;
}

export function renderGoalDetailsAside(documentHtml: string): string {
  return `<aside class="goal-details-aside" data-goal-details-aside>
      ${documentHtml}
    </aside>`;
}

