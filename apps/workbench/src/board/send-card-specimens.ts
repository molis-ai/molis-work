import { t as uiText, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SEND_AREA_STYLES, sendCardHtml, type SendCardContent, type SendCardView } from "@molis-ai/molis-work-app-workbench/board-parts";

/**
 * The component board's 发送卡 · 平台区域版 (S-plugin-send-card): the card the shell draws outside a plugin page's frame when a send waits
 * for the person, in every stage and at the narrow step (375px). Drawn with the card's own markup (`sendCardHtml`), so the specimens
 * are what a page shows. The addresses and the letter are sample data; nothing is sent.
 */
type Say = (key: string, values?: Record<string, string | number>) => string;

const ACCOUNT = { account: "specimen-a", label: "me@example.com" }, OTHER = { account: "specimen-b", label: "studio@example.com" };

function letter(accounts: SendCardContent["accounts"]): SendCardContent {
  return {
    title: uiText.text("workbench.send-card-specimens.send-a-letter"), provider: "Gmail", accounts,
    input: { to: "lin@example.com", subject: uiText.text("workbench.send-card-specimens.subject"), body: uiText.text("workbench.send-card-specimens.body"), ...(accounts?.[0] ? { account: accounts[0].account } : {}) },
    rows: [{ at: ["to"], label: uiText.text("workbench.send-card-specimens.to"), kind: "line" }, { at: ["subject"], label: uiText.text("workbench.send-card-specimens.title-field"), kind: "line" }, { at: ["body"], label: uiText.text("workbench.send-card-specimens.body-field"), kind: "text" }],
  };
}

/** One card as the shell holds it. The shell puts the words in as values; a still specimen has them written into the same fields. */
function card(readText: Say, view: SendCardView, width: number): string {
  const { content } = view, words = (index: string) => escapeHtml(String(content!.input[content!.rows[Number(index)]!.at[0]!]));
  const html = sendCardHtml(readText, view)
    .replace(/(<input [^>]*data-send-field="([^"]+)"[^>]*)>/g, (_all, start: string, name: string) => `${start} value="${words(name)}">`)
    .replace(/(<textarea [^>]*)rows="1"([^>]*data-send-field="([^"]+)"[^>]*>)/g, (_all, start: string, rest: string, name: string) => `${start}rows="5"${rest}${words(name)}`)
    .replace(/\b(id|for)="send-field-/g, `$1="send-specimen-${view.stage}-${width}-${content?.accounts?.length ?? "x"}-`);
  return `<div class="mw-platform-area send-area" data-send-card-specimen="${view.stage}" style="width:${width}px">${html}</div>`;
}

/** The section the board places after the connection card. */
export function renderSendCardSection(readText: Say): string {
  const one = letter([ACCOUNT]), two = letter([ACCOUNT, OTHER]), none = letter([]);
  const stages: ReadonlyArray<readonly [string, SendCardView]> = [
    [uiText.text("workbench.send-card-specimens.waiting"), { stage: "ready", note: "", content: one }],
    [uiText.text("workbench.send-card-specimens.two-accounts"), { stage: "ready", note: "", content: two }],
    [uiText.text("workbench.send-card-specimens.no-account"), { stage: "ready", note: "", content: none }],
    [uiText.text("workbench.send-card-specimens.on-its-way"), { stage: "sending", note: "", content: one }],
    [uiText.text("workbench.send-card-specimens.did-not-go"), { stage: "failed", note: uiText.text("workbench.send-card-specimens.did-not-go-note"), content: one }],
  ];
  const figure = (caption: string, body: string) => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-send-board__stage">${body}</div></figure>`;
  return `<section class="mw-catalog__section" id="send-card" data-primitive="send-card"><h2>${escapeHtml(uiText.text("workbench.send-card-specimens.section"))}</h2>
    <div class="mw-catalog__specimens">
      ${stages.map(([caption, view]) => figure(caption, card(readText, view, 560) + (view.stage === "ready" ? card(readText, view, 375) : ""))).join("\n      ")}
      ${figure(uiText.text("workbench.send-card-specimens.reading-and-gone"), card(readText, { stage: "asking", note: "" }, 560) + card(readText, { stage: "gone", note: uiText.text("workbench.send-card-specimens.gone-note") }, 560))}
    </div>
  </section>`;
}

/** The board's layout for the section; the card's own styles are the shell's. */
export const SEND_CARD_SECTION_STYLES = SEND_AREA_STYLES
  + `.mw-send-board__stage{display:flex;flex-wrap:wrap;align-items:flex-start;gap:16px;max-width:100%;overflow-x:auto;padding:16px;border-radius:var(--r-card);background:var(--paper);box-shadow:inset 0 0 0 1px var(--line)}`
  + `.mw-send-board__stage>.mw-platform-area{flex:none}`;
