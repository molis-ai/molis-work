import { resolveCatalogSay, type CatalogSay } from "@molis-ai/molis-work-design-board";
import { escapeHtml, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentReviewDocument, AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_REVIEW_STYLES, renderAgentReviewSurface } from "@molis-ai/molis-work-app-workbench/board-parts";

/**
 * The component board's 一轮待批 section: the parts 105-1b scheme D added (docs/design/batch-review-105-1b/README.md 「组件板新增」):
 * the round's group with its head and fold, the one-question card, the summary that submits the round together, and the card a
 * submission handed back because its content changed. Drawn by the product's own `renderAgentReviewSurface`; the page script
 * (scripts/client/agent-review.ts) lays the person's choices on, so a state the script draws is set here the way it sets it.
 * The paths and commands are sample data; nothing is read from a Home and nothing is submitted.
 */

const AT = "2026-12-15T09:00:00.000Z";
const later = (seconds: number) => new Date(Date.parse(AT) + seconds * 1000).toISOString();

function row(run: string, id: string, document: AgentReviewDocument, requested_at: string): AgentReviewRow {
  return {
    decisions: { approve: { available: true }, reject: { available: true } },
    request: { review_id: `${run}:${id}`, reference: { owner: { kind: "agent-review", project_id: "board-sample", plugin_id: "board-plugin", install_id: "board-install" }, id: `${run}:${id}`, version: "sample-1" },
      run: { run_id: run, session_id: "board-session" }, project_id: "board-sample", plugin_id: "board-plugin", kind: document.kind, document, requested_at },
  } as AgentReviewRow;
}

const edit = (): AgentReviewDocument => ({ kind: "text-edit", target_path: "src/parser.ts", exists: true, before_text: "export const limit = 1;\nexport const retry = 0;\n", after_text: "export const limit = 1;\nexport const retry = 3;\nexport const backoff = 200;\n" });
const check = (): AgentReviewDocument => ({ kind: "command", command: "pnpm", args: ["test", "--", "parser.test.ts"], cwd: ".", timeout_ms: 120000, env_allowlist: ["PATH"], escalate: false });
const install = (args: string[]): AgentReviewDocument => ({ kind: "command", command: "npm", args: ["install", ...args], cwd: ".", timeout_ms: 120000, env_allowlist: ["PATH"], escalate: false, grants: { paths: [], network: true } });

const deck = (rows: readonly AgentReviewRow[]) => renderAgentReviewSurface({ rows, primitives: { escape: escapeHtml, icon, formatDate: value => value } });

function figure(caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-review-deck-specimen">${body}</div></figure>`;
}

/** The summary page, as the page script shows it after the last card: the cards' sheet put away, the summary shown. */
const onSummary = (html: string) => html.replace(" data-deck-sheet>", " data-deck-sheet hidden>").replace(/(data-deck-summary[^>]*?) hidden>/, "$1>");

/** The first card as a submission handed it back: what it was, what it is now (the page script fills these from the Host's answer). */
function handedBack(html: string, was: string, now: string): string {
  return html.replace('data-deck-returned role="note" hidden><p data-deck-returned-text></p><dl data-deck-returned-diff hidden>',
    `data-deck-returned role="note"><p data-deck-returned-text>${escapeHtml(uiText.text("workbench.agent-review.deck-returned-changed"))}</p><dl data-deck-returned-diff>`)
    .replace("<dd translate=\"no\" data-deck-was></dd>", `<dd translate="no" data-deck-was>${escapeHtml(was)}</dd>`)
    .replace("<dd translate=\"no\" data-deck-now></dd>", `<dd translate="no" data-deck-now>${escapeHtml(now)}</dd>`);
}

export function renderReviewDeckSection(explicitSay?: CatalogSay): string {
  const say = resolveCatalogSay(explicitSay);
  const round = (run: string) => [row(run, "edit", edit(), later(0)), row(run, "check", check(), later(1)), row(run, "install", install(["zod"]), later(2))];
  const figures = [
    figure(say("workbench.catalog-review-deck.first"), deck(round("board-round-first"))),
    figure(say("workbench.catalog-review-deck.summary"), onSummary(deck(round("board-round-summary")))),
    figure(say("workbench.catalog-review-deck.returned"), handedBack(deck([row("board-round-returned", "install", install(["zod@4"]), later(0)), row("board-round-returned", "check", check(), later(1))]), "npm install zod", "npm install zod@4")),
    figure(say("workbench.catalog-review-deck.single"), deck([row("board-round-single", "check", check(), later(0))])),
  ].join("");
  return `<section class="mw-catalog__section" id="review-deck" data-primitive="review-deck"><h2>${escapeHtml(say("workbench.catalog-review-deck.title"))}</h2>`
    + `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-review-deck.note"))}</p><div class="mw-catalog__specimens mw-review-deck-specimens">${figures}</div></section>`;
}

export const REVIEW_DECK_SECTION_STYLES = `${AGENT_REVIEW_STYLES}
  .mw-review-deck-specimens { grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); }
  .mw-review-deck-specimen { width: min(100%, 480px); min-width: 0; }
`;
