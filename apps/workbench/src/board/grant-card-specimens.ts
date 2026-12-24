import { t as uiText, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { grantCardHtml, type GrantCardContent, type GrantCardView } from "@molis-ai/molis-work-app-workbench/board-parts";

/**
 * The component board's 自己跑的确认卡 · 平台区域版 (S-unattended-work): the card the shell draws outside a plugin page's frame before a piece of
 * work may run with nobody there, in every stage and at the narrow step (375px). Drawn with the card's own markup (`grantCardHtml`) in the
 * send card's frame. What it lists is sample data; nothing is turned on.
 */
type Say = (key: string, values?: Record<string, string | number>) => string;

const card = (readText: Say, view: GrantCardView, width: number): string =>
  `<div class="mw-platform-area send-area" data-grant-card-specimen="${view.stage}" style="width:${width}px">${grantCardHtml(readText, view)}</div>`;

/** The section the board places after the send card, whose styles it shares. */
export function renderGrantCardSection(readText: Say): string {
  const mail = "Gmail", list = uiText.text("workbench.grant-card-specimens.list");
  const content: GrantCardContent = { title: uiText.text("workbench.grant-card-specimens.work"), lines: [
    { group: "reads", project: true, by: [uiText.text("workbench.grant-card-specimens.look-up")], except: ["Coding"] },
    { group: "reads", provider: mail, title: uiText.text("workbench.grant-card-specimens.search"), account: "me@example.com" },
    { group: "changes", provider: list, title: uiText.text("workbench.grant-card-specimens.add-row"), about: uiText.text("workbench.grant-card-specimens.subscribers") },
    { group: "changes", provider: list, title: uiText.text("workbench.grant-card-specimens.change-row"), later: true },
    { group: "model", about: uiText.text("workbench.grant-card-specimens.write") },
    { group: "asks", provider: mail, title: uiText.text("workbench.grant-card-specimens.reply"), account: "me@example.com", later: true },
  ] };
  const stages: ReadonlyArray<readonly [string, GrantCardView]> = [
    [uiText.text("workbench.grant-card-specimens.ready"), { stage: "ready", note: "", content }],
    [uiText.text("workbench.grant-card-specimens.turning-on"), { stage: "sending", note: "", content }],
    [uiText.text("workbench.grant-card-specimens.not-on"), { stage: "failed", note: uiText.text("workbench.grant-card-specimens.not-on-note"), content }],
  ];
  const figure = (caption: string, body: string) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-send-board__stage">${body}</div></figure>`;
  return `<section class="mw-catalog__section" id="grant-card" data-primitive="grant-card"><h2>${escapeHtml(uiText.text("workbench.grant-card-specimens.section"))}</h2>
    <div class="mw-catalog__specimens">
      ${stages.map(([caption, view]) => figure(caption, card(readText, view, 560) + (view.stage === "ready" ? card(readText, view, 375) : ""))).join("\n      ")}
      ${figure(uiText.text("workbench.grant-card-specimens.reading-and-gone"), card(readText, { stage: "asking", note: "" }, 560) + card(readText, { stage: "gone", note: uiText.text("workbench.grant-card-specimens.gone-note") }, 560))}
    </div>
  </section>`;
}
