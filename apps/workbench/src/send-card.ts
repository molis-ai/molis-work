import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The send card (S-plugin-send-card, browser/plugin-frame/send-card.ts): one send of a plugin that waits for the person, over a place its page keeps,
 * drawn by the shell. What the person reads in it is exactly what goes out, so it is changed here and nowhere else.
 */
export const SEND_CARD_HEIGHTS = { least: 176, most: 460, line: 48 } as const;

/** `asking` while the platform reads what waits; `gone` when nothing waits here any more, or it cannot be read; `failed` after a send that did not happen. */
export type SendCardStage = "asking" | "ready" | "sending" | "failed" | "gone";
export interface SendCardContent {
  readonly title: string;
  readonly provider: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly labels: Readonly<Record<string, string>>;
  readonly accounts?: readonly { readonly account: string; readonly label: string }[];
}
export interface SendCardView { readonly stage: SendCardStage; readonly note: string; readonly content?: SendCardContent }
type Say = (key: string, values?: Record<string, string | number>) => string;

const button = (step: string, label: string, look: "primary" | "ghost" | "secondary", disabled = false) =>
  `<button type="button" class="mw-btn mw-btn--sm mw-btn--${look}" data-framed-control="${step}"${disabled ? " disabled" : ""}>${escape(label)}</button>`;
/** The fields the person reads: everything that is sent. The account has its own line. */
export const sendFields = ({ input, accounts }: SendCardContent): string[] => Object.keys(input).filter(name => !(accounts && name === "account"));
/** One line for a name or a subject; a box for what is written as text. */
const isLong = (value: string) => value.includes("\n") || value.length > 56;

/** What follows the stage: the account it leaves from, what happened, and what can be pressed. */
export function sendCardFoot(t: Say, { stage, note, content }: SendCardView): string {
  const accounts = content?.accounts, chosen = content?.input.account, busy = stage === "asking" || stage === "sending";
  const from = !accounts ? "" : accounts.length > 1 ? `<label class="send-area__from"><span>${escape(t("workbench.send-card.from"))}</span><select class="mw-select mw-select--sm" data-send-account${stage === "sending" ? " disabled" : ""}>${
    accounts.map(({ account, label }) => `<option value="${escape(account)}"${account === chosen ? " selected" : ""}>${escape(label)}</option>`).join("")}</select></label>`
    : accounts[0] ? `<p class="send-area__from">${escape(t("workbench.send-card.from-account", { account: accounts[0].label }))}</p>` : "";
  const none = accounts?.length === 0, said = note || t(stage === "asking" ? "workbench.send-card.reading" : stage === "sending" ? "workbench.send-card.sending" : none ? "workbench.send-card.no-account" : "workbench.send-card.for-good");
  return `${from}<div class="send-area__acts">${stage === "gone" ? button("again", t("workbench.send-card.read-again"), "secondary") : button("send", t("workbench.send-card.send"), "primary", busy || none)}
    ${button("later", t("workbench.send-card.not-now"), "ghost", stage === "sending")}<p class="send-area__note${stage === "failed" || stage === "gone" ? " is-error" : ""}" role="status" data-send-note>${escape(said)}</p></div>`;
}

/** The whole card. The words that go out are put into the fields by the caller, never into markup. */
export function sendCardHtml(t: Say, view: SendCardView): string {
  const { content } = view;
  const rows = content ? sendFields(content).map((name, index) => {
    const value = content.input[name], label = escape(content.labels[name] ?? name), id = `send-field-${index}`;
    if (typeof value !== "string") return `<div class="send-area__row"><span>${label}</span><output data-send-value="${escape(name)}"></output></div>`;
    return `<div class="send-area__row${isLong(value) ? " is-long" : ""}"><label for="${id}">${label}</label>${isLong(value)
      ? `<textarea id="${id}" class="mw-input" data-mw-plain-input data-fit rows="1" data-send-field="${escape(name)}"></textarea>` : `<input id="${id}" class="mw-input" data-mw-plain-input data-send-field="${escape(name)}" autocomplete="off">`}</div>`;
  }).join("") : "";
  return `<header class="send-area__head" data-framed-area-head><strong>${escape(t("workbench.send-card.title"))}</strong>${content ? `<span>${escape(t("workbench.send-card.by", { provider: content.provider, action: content.title }))}</span>` : ""}</header>
    <div class="send-area__body" data-framed-scroll>${rows}</div>
    <footer class="send-area__foot" data-framed-area-foot data-send-foot>${sendCardFoot(t, view)}</footer>`;
}
