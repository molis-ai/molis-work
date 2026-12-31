import { t as uiText, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentCheckRow, AgentHeldCheck } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CHECKS_STYLES, renderCatchingUp, renderHeldStep, renderRepositoryAsk } from "@molis-ai/molis-work-app-workbench/board-parts";

/**
 * The component board's 检查卡 · 平台区域版 (S-42): the card the shell draws outside a plugin page's frame when a folder's checks wait for the
 * person, in every question it asks and at the narrow step (375px). Drawn with the card's own markup. The commands are sample data; nothing runs.
 */
const card = (name: string, html: string, width: number): string => `<div class="mw-platform-area checks-area" data-checks-card-specimen="${name}" style="width:${width}px">${html}</div>`;
/** Two cards of one page must not share the id their heading is named by. */
const apart = (html: string, id: string) => html.replaceAll("checks-ask-title", `checks-ask-title-${id}`);

/** The section the board places after the grant card. */
export function renderChecksCardSection(): string {
  const types: AgentCheckRow = { check_id: "specimen-types", display_name: uiText.text("workbench.checks.suggest.types"), when: "after-changes", pace: "batch", command: "pnpm typecheck", origin: "repository", on: false, unseen: true };
  const guard: AgentCheckRow = { check_id: "specimen-guard", display_name: uiText.text("workbench.checks-card-specimens.guard"), when: "before-step", steps: "edit", command: "bash .molis/hooks/guard.sh", origin: "repository", on: false, unseen: true,
    scripts: [{ path: ".molis/hooks/guard.sh", text: "case \"$file\" in\n  deploy/*) exit 2 ;;\nesac" }] };
  const changed: AgentCheckRow = { ...types, was: { display_name: "", when: "after-changes", pace: "batch", command: "pnpm lint" }, command: "pnpm lint --fix", display_name: uiText.text("workbench.checks.suggest.lint") };
  const wider: AgentCheckRow = { ...guard, steps: "all", was: { display_name: guard.display_name, when: "before-step", steps: "edit", command: guard.command } };
  const held: AgentHeldCheck = { check_id: guard.check_id, display_name: guard.display_name, command: guard.command, reason: "program-missing", output: "guard.sh: line 2: jq: command not found" };
  const states: ReadonlyArray<readonly [name: string, caption: string, html: string]> = [
    ["new", uiText.text("workbench.checks-card-specimens.first-seen"), renderRepositoryAsk({ rows: [types, guard], busy: false, look: true })],
    ["scripts", uiText.text("workbench.checks-card-specimens.script-open"), renderRepositoryAsk({ rows: [guard], scripts: guard.check_id, busy: false, look: true })],
    ["changed", uiText.text("workbench.checks-card-specimens.changed"), renderRepositoryAsk({ rows: [changed], busy: false, look: true })],
    ["changed-steps", uiText.text("workbench.checks-card-specimens.changed-steps"), renderRepositoryAsk({ rows: [wider], busy: false, look: true })],
    ["held", uiText.text("workbench.checks-card-specimens.held"), renderHeldStep(held, { busy: false })],
    ["catching-up", uiText.text("workbench.checks-card-specimens.catching-up"), renderCatchingUp()],
  ];
  return `<section class="mw-catalog__section" id="checks-card" data-primitive="checks-card"><h2>${escapeHtml(uiText.text("workbench.checks-card-specimens.section"))}</h2>
    <div class="mw-catalog__specimens">
      ${states.map(([name, caption, html]) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-send-board__stage">${card(name, apart(html, `${name}-wide`), 560)}${name === "new" ? card(name, apart(html, `${name}-narrow`), 375) : ""}</div></figure>`).join("\n      ")}
    </div>
  </section>`;
}

export const CHECKS_CARD_SECTION_STYLES = CHECKS_STYLES;
