import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The letter card (S-plugin-letter-card, browser/plugin-frame/letter.ts): a letter over a place a plugin's page keeps, drawn by the shell. What
 * the person reads in it is exactly what goes out, so it is edited here and nowhere else.
 */
export const LETTER_CARD_HEIGHTS = { narrow: 372, wide: 340, line: 48 } as const;

/** `asking` while the mailboxes are read; `none` when no mailbox can send; `unsure` after a send nobody answered. */
export type LetterStage = "asking" | "ready" | "none" | "sending" | "failed" | "unsure" | "sent";
export interface LetterCardView {
  readonly stage: LetterStage;
  readonly note: string;
  readonly accounts: readonly { readonly label: string }[];
  readonly chosen: number;
  readonly services: readonly { readonly service_id: string; readonly title: string }[];
}
type Say = (key: string, values?: Record<string, string | number>) => string;

const button = (step: string, label: string, primary = false, disabled = false) =>
  `<button type="button" class="mw-btn mw-btn--sm mw-btn--${primary ? "primary" : "secondary"}" data-framed-control="${escape(step)}"${disabled ? " disabled" : ""}>${escape(label)}</button>`;

/** The part that follows the stage: where it goes out from, what happened, and what can be pressed. */
export function letterCardFoot(t: Say, view: LetterCardView): string {
  const { stage, accounts, chosen, services } = view, sending = stage === "sending";
  if (stage === "sent") return "";
  const from = accounts.length > 1 ? `<label class="letter-area__from"><span>${escape(t("workbench.letter-card.from"))}</span><select class="mw-select mw-select--sm" data-letter-account${sending ? " disabled" : ""}>${
    accounts.map((account, index) => `<option value="${index}"${index === chosen ? " selected" : ""}>${escape(account.label)}</option>`).join("")}</select></label>`
    : accounts[0] ? `<span class="letter-area__from">${escape(t("workbench.letter-card.from-account", { account: accounts[0].label }))}</span>` : "";
  const said = view.note || t(stage === "asking" ? "workbench.letter-card.finding-mailbox" : stage === "none" ? "workbench.letter-card.no-mailbox" : sending ? "workbench.letter-card.sending" : "workbench.letter-card.cannot-recall");
  const steps = stage === "none" ? services.map((service, index) => button(`connect:${service.service_id}`, t("workbench.letter-card.connect-service", { name: service.title }), index === 0)).join("")
    : button("send", t(stage === "failed" || stage === "unsure" ? "workbench.letter-card.send-again" : "workbench.letter-card.send"), stage !== "unsure", stage === "asking" || sending);
  return `${from}<p class="letter-area__note${stage === "failed" || stage === "unsure" ? " is-error" : ""}" role="status" data-letter-note>${escape(said)}</p>
    <div class="letter-area__acts">${steps}${button("copy", t("workbench.letter-card.copy"), false, sending)}</div>`;
}

/** The whole card. The letter's own words are put into the fields by the caller, never into markup. */
export const letterCardHtml = (t: Say, view: LetterCardView): string => view.stage === "sent"
  ? `<p class="letter-area__line" role="status" tabindex="-1" data-framed-area-head data-framed-area-foot>${escape(view.note)}</p>`
  : `<header class="letter-area__head" data-framed-area-head><label for="letter-to">${escape(t("workbench.letter-card.to"))}</label><input id="letter-to" class="letter-area__field" type="email" multiple autocomplete="off" spellcheck="false" data-letter="to" placeholder="${escape(t("workbench.letter-card.to-placeholder"))}"></header>
    <div class="letter-area__body" data-framed-scroll><input class="letter-area__field letter-area__subject" data-letter="subject" aria-label="${escape(t("workbench.letter-card.subject"))}" placeholder="${escape(t("workbench.letter-card.subject"))}">
      <textarea class="letter-area__field letter-area__text" data-letter="text" aria-label="${escape(t("workbench.letter-card.text"))}" placeholder="${escape(t("workbench.letter-card.text-placeholder"))}"></textarea></div>
    <footer class="letter-area__foot" data-framed-area-foot data-letter-foot>${letterCardFoot(t, view)}</footer>`;
