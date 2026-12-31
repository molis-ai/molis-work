import { t as uiText, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentSurfaceNeed } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { renderSurfaceCard, SURFACE_CARD_STYLES, type SurfaceCardShown } from "@molis-ai/molis-work-app-workbench/board-parts";

/**
 * The component board's 页面和电脑的卡 · 平台区域 (115-4): the one line the shell draws where a round waits for the page or the computer, or went without
 * a look at the page it changed. Each switch it can name, and the narrow step (375px). Drawn with the card's own markup; nothing is turned on.
 */
export function renderSurfaceCardSection(): string {
  const states: ReadonlyArray<readonly [caption: string, need: AgentSurfaceNeed, shown?: SurfaceCardShown]> = [
    [uiText.text("workbench.surface-card-specimens.hand-back"), { hand_back: "browser" }],
    [uiText.text("workbench.surface-card.off-conversation-network"), { blocked: ["conversation-network"] }],
    [uiText.text("workbench.surface-card.off-project-network"), { blocked: ["project-network"] }],
    [uiText.text("workbench.surface-card.off-plugin", { plugin: "Coding" }), { blocked: ["plugin"] }, { closed: { plugin: "Coding", everywhere: true } }],
    [uiText.text("workbench.surface-card.off-ai"), { blocked: ["ai"] }],
    [uiText.text("workbench.surface-card.not-checked"), { blocked: [] }],
  ];
  const card = (need: AgentSurfaceNeed, shown: SurfaceCardShown | undefined, width: number) => `<div class="mw-platform-area surface-card-area" style="width:${width}px">${renderSurfaceCard(need, shown)}</div>`;
  return `<section class="mw-catalog__section" id="surface-card" data-primitive="surface-card"><h2>${escapeHtml(uiText.text("workbench.surface-card-specimens.section"))}</h2>
    <div class="mw-catalog__specimens">
      ${states.map(([caption, need, shown]) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-send-board__stage">${card(need, shown, 560)}${card(need, shown, 375)}</div></figure>`).join("\n      ")}
    </div>
  </section>`;
}

export const SURFACE_CARD_SECTION_STYLES = SURFACE_CARD_STYLES;
