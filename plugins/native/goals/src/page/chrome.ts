import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What the Goal chrome writes with: the page's words, its escaping and its icons. */
export interface GoalChromePrimitives {
  readText: (text: string, values?: Record<string, string | number>) => string;
  escapeHtml: (value: unknown) => string;
  icon: (name: PluginIconName) => string;
}

export function renderImmersiveGoalHeader(title: string, primitives: GoalChromePrimitives): string {
  const { escapeHtml, icon } = primitives;
  return `<header class="goal-node-toolbar"><button class="goal-node-back" type="button" data-goal-collapse aria-label="${uiText("goals.chrome.back-goal-canvas")}" title="${uiText("goals.chrome.back-goal-canvas")}">${icon("chevron-right")}</button><div class="goal-node-heading"><h1 data-workspace-goal-title tabindex="-1">${escapeHtml(title)}</h1><span data-workspace-goal-status></span></div>
  </header>`;
}

export function renderGoalDetailsAside(documentHtml: string): string {
  return `<aside class="goal-details-aside" data-goal-details-aside>
      ${documentHtml}
    </aside>`;
}

