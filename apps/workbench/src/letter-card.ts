import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The letter card (S-plugin-letter-card, browser/plugin-frame/letter.ts): a letter over a place a plugin's page keeps, drawn by the shell. What
 * the person reads in it is exactly what goes out, so it is edited here and nowhere else.
 */
export const LETTER_CARD_HEIGHTS = { narrow: 328, wide: 308, line: 48 } as const;

/** `asking` while the mailboxes are read; `none` when no mailbox can send; `unsure` after a send nobody answered. */
export type LetterStage = "asking" | "ready" | "none" | "sending" | "failed" | "unsure" | "sent";
export interface LetterCardView {
  readonly stage: LetterStage;
  readonly note: string;
  readonly accounts: readonly { readonly label: string }[];
  readonly chosen: number;
  readonly services: readonly { readonly service_id: string; readonly title: string }[];
  /** The service whose account has to be signed in again, or allowed to send, before this letter can go out. */
  readonly repair?: string;
  /** Every address the letter goes to. More than one is counted on Send itself, so none goes unseen. */
  readonly recipients: readonly string[];
}

/** The addresses written in the field, one by one. */
export const letterRecipients = (to: string): string[] => to.split(/[,;\n]/u).map(address => address.trim()).filter(Boolean);
/** The shape of an address with nothing in it that is drawn as something else (a direction mark, a zero-width sign). */
export const isLetterAddress = (address: string): boolean => /^[^\s\p{C}@<>,;]+@[^\s\p{C}@<>,;]+$/u.test(address);
type Say = (key: string, values?: Record<string, string | number>) => string;

const button = (step: string, label: string, primary = false, disabled = false) =>
  `<button type="button" class="mw-btn mw-btn--sm mw-btn--${primary ? "primary" : "secondary"}" data-framed-control="${escape(step)}"${disabled ? " disabled" : ""}>${escape(label)}</button>`;

/** The part that follows the stage: where it goes out from, what happened, and what can be pressed. */
export function letterCardFoot(t: Say, view: LetterCardView): string {
  const { stage, accounts, chosen, services, repair } = view, sending = stage === "sending";
  if (stage === "sent") return "";
  const from = accounts.length > 1 ? `<label class="letter-area__from"><span>${escape(t("workbench.letter-card.from"))}</span><select class="mw-select mw-select--sm" data-letter-account${sending ? " disabled" : ""}>${
    accounts.map((account, index) => `<option value="${index}"${index === chosen ? " selected" : ""}>${escape(account.label)}</option>`).join("")}</select></label>`
    : accounts[0] ? `<span class="letter-area__from">${escape(t("workbench.letter-card.from-account", { account: accounts[0].label }))}</span>` : "";
  const said = view.note || t(stage === "asking" ? "workbench.letter-card.finding-mailbox" : stage === "none" ? "workbench.letter-card.no-mailbox" : sending ? "workbench.letter-card.sending" : "workbench.letter-card.cannot-recall");
  const steps = stage === "none" ? services.map((service, index) => button(`connect:${service.service_id}`, t("workbench.letter-card.connect-service", { name: service.title }), index === 0)).join("")
    : (repair ? button(`connect:${repair}`, t("workbench.letter-card.reconnect-service", { name: services.find(service => service.service_id === repair)?.title ?? repair }), true) : "")
      + button("send", stage === "failed" && !accounts.length ? t("common.control.retry") : stage === "failed" || stage === "unsure" ? t("workbench.letter-card.send-again") : view.recipients.length > 1 ? t("workbench.letter-card.send-many", { count: view.recipients.length }) : t("workbench.letter-card.send"), stage !== "unsure" && !repair, stage === "asking" || sending);
  return `${from}<p class="letter-area__note${stage === "failed" || stage === "unsure" ? " is-error" : ""}" role="status" data-letter-note>${escape(said)}</p>
    <div class="letter-area__acts">${steps}${button("copy", t("workbench.letter-card.copy"), false, sending)}</div>`;
}

/** The whole card. The letter's own words are put into the fields by the caller, never into markup. */
export const letterCardHtml = (t: Say, view: LetterCardView): string => view.stage === "sent"
  ? `<p class="letter-area__line" role="status" tabindex="-1" data-framed-area-head data-framed-area-foot>${escape(view.note)}</p>`
  : `<header class="letter-area__head" data-framed-area-head><label for="letter-to">${escape(t("workbench.letter-card.to"))}</label><textarea id="letter-to" class="letter-area__field letter-area__to" data-fit rows="1" inputmode="email" autocomplete="off" spellcheck="false" data-mw-plain-input data-letter="to" placeholder="${escape(t("workbench.letter-card.to-placeholder"))}"></textarea></header>
    <div class="letter-area__body" data-framed-scroll><input class="letter-area__field letter-area__subject" data-mw-plain-input data-letter="subject" aria-label="${escape(t("workbench.letter-card.subject"))}" placeholder="${escape(t("workbench.letter-card.subject"))}">
      <textarea class="letter-area__field letter-area__text" data-mw-plain-input data-letter="text" aria-label="${escape(t("workbench.letter-card.text"))}" placeholder="${escape(t("workbench.letter-card.text-placeholder"))}"></textarea></div>
    <footer class="letter-area__foot" data-framed-area-foot data-letter-foot>${letterCardFoot(t, view)}</footer>`;
