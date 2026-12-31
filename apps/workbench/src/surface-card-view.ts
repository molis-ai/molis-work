import type { AgentSurfaceBlock, AgentSurfaceNeed } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { escapeHtml, icon, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What still keeps the browser from the conversation, and the press that turns it on and has the AI look; `none`: nothing does any more. */
const BLOCKED = {
  "project-network": ["workbench.surface-card.off-project-network", "workbench.surface-card.on-project-network"],
  "conversation-network": ["workbench.surface-card.off-conversation-network", "workbench.surface-card.on-conversation-network"],
  plugin: ["workbench.surface-card.off-plugin", "workbench.surface-card.on-plugin"],
  ai: ["workbench.surface-card.off-ai", "workbench.surface-card.on-ai"],
  none: ["workbench.surface-card.not-checked", "workbench.surface-card.check-now"],
} as const satisfies Record<AgentSurfaceBlock | "none", readonly [said: string, press: string]>;

/** The card has something to say: what the person took and the round waits for, or that it looked at no page. */
export const surfaceCardSays = (need: AgentSurfaceNeed): boolean => Boolean(need.hand_back || need.blocked);

export interface SurfaceCardShown {
  readonly busy?: boolean; readonly refused?: string;
  /** Whose permission is off when that is what keeps it out, and whether it is off in every project. */
  readonly closed?: { readonly plugin: string; readonly everywhere: boolean };
}

/** The platform's one-line card beside a conversation about the page or the computer (115-4): what it is, and the person's one press. A switch that speaks for every project says so
 * beside it. A press counts while its words and the whole line stand uncovered (`data-framed-area-head`, `-foot`). */
export function renderSurfaceCard(need: AgentSurfaceNeed, { busy = false, refused, closed }: SurfaceCardShown = {}): string {
  const off = need.blocked?.[0] ?? "none";
  const [key, press] = need.hand_back ? ["workbench.side-panel-browser.looks-again-after", "workbench.side-panel-browser.hand-back-assistant"] as const : BLOCKED[off];
  const everywhere = !need.hand_back && (off === "ai" || off === "plugin" && closed?.everywhere);
  const said = [uiText.text(key, { plugin: closed?.plugin ?? "" }), everywhere ? uiText.text("workbench.closed-permissions.every-project") : ""].filter(Boolean).join(" · ");
  return `<div class="surface-card" data-surface-card="${need.hand_back ? "hand-back" : "not-checked"}"${busy ? ' aria-busy="true"' : ""} data-framed-area-foot><span class="surface-card__mark" aria-hidden="true">${icon(need.hand_back ? "user" : "globe")}</span>
    <p data-framed-area-head>${escapeHtml(said)}</p>${renderButton({ label: uiText.text(press), variant: "secondary", size: "sm", disabled: busy, attrs: { "data-framed-control": "press" } })}
    ${refused ? `<p class="surface-card__refused" role="alert">${escapeHtml(refused)}</p>` : ""}</div>`;
}
