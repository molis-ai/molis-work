import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The send card (S-plugin-send-card, browser/plugin-frame/send-card.ts): one send of a plugin that waits for the person, over a place its page keeps,
 * drawn by the shell. What the person reads in it is exactly what goes out, so it is changed here and nowhere else.
 */
export const SEND_CARD_HEIGHTS = { least: 176, most: 460, line: 48 } as const;

export interface SendCardRow { readonly at: readonly (string | number)[]; readonly label: string; readonly kind: "text" | "line" | "fact" | "fixed"; readonly words?: string; readonly needed?: true }

/** `asking` while the platform reads what waits; `gone` when nothing waits here any more, or it cannot be read; `failed` after a send that did not happen. */
export type SendCardStage = "asking" | "ready" | "sending" | "failed" | "gone";
export interface SendCardContent {
  readonly title: string;
  readonly provider: string;
  readonly input: Readonly<Record<string, unknown>>;
  /** Its lines, in order: where each value stands in `input`, and how it is shown. The account has its own line. */
  readonly rows: readonly SendCardRow[];
  readonly press?: string;
  readonly accounts?: readonly { readonly account: string; readonly label: string }[];
}
export interface SendCardView { readonly stage: SendCardStage; readonly note: string; readonly content?: SendCardContent; /** Leaving it is for good (`UiSendCardTarget`). */ readonly drops?: true }
type Say = (key: string, values?: Record<string, string | number>) => string;

const button = (step: string, label: string, look: "primary" | "ghost" | "secondary", disabled = false) =>
  `<button type="button" class="mw-btn mw-btn--sm mw-btn--${look}" data-framed-control="${step}"${disabled ? " disabled" : ""}>${escape(label)}</button>`;
/** The value a row shows, and what is sent with another one there. */
export const sendValue = (input: unknown, at: SendCardRow["at"]): unknown => at.reduce<unknown>((now, step) => (now as Record<string | number, unknown>)?.[step], input);
export function withSendValue<T>(input: T, [step, ...rest]: SendCardRow["at"], value: unknown): T {
  if (step === undefined) return value as T;
  const next = withSendValue((input as Record<string | number, unknown>)[step], rest, value);
  return (Array.isArray(input) ? input.map((item, index) => index === step ? next : item) : { ...input, [step]: next }) as T;
}
/** What has to be written before it can go out. */
export const sendIsBlank = ({ input, rows }: SendCardContent): boolean => rows.some(({ at, needed }) => needed && !String(sendValue(input, at) ?? "").trim());

/** What follows the stage: the account it leaves from, what happened, and what can be pressed. */
export function sendCardFoot(t: Say, { stage, note, content, drops }: SendCardView): string {
  const accounts = content?.accounts, chosen = content?.input.account, busy = stage === "asking" || stage === "sending";
  const from = !accounts ? "" : accounts.length > 1 ? `<label class="send-area__from"><span>${escape(t("workbench.send-card.from"))}</span><select class="mw-select mw-select--sm" data-send-account${stage === "sending" ? " disabled" : ""}>${
    accounts.map(({ account, label }) => `<option value="${escape(account)}"${account === chosen ? " selected" : ""}>${escape(label)}</option>`).join("")}</select></label>`
    : accounts[0] ? `<p class="send-area__from">${escape(t("workbench.send-card.from-account", { account: accounts[0].label }))}</p>` : "";
  const none = accounts?.length === 0, press = content?.press;
  const said = note || (stage === "asking" ? t("workbench.send-card.reading") : stage === "sending" ? t("workbench.send-card.sending") : none ? t("workbench.send-card.no-account") : press ? t("workbench.send-card.at-once", { provider: content!.provider }) : t("workbench.send-card.for-good"));
  return `${from}<div class="send-area__acts">${stage === "gone" ? button("again", t("workbench.send-card.read-again"), "secondary") : button("send", press ?? t("workbench.send-card.send"), "primary", busy || none || Boolean(content && sendIsBlank(content)))}
    ${button("later", t(drops ? "workbench.send-card.drop" : "workbench.send-card.not-now"), "ghost", stage === "sending")}<p class="send-area__note${stage === "failed" || stage === "gone" ? " is-error" : ""}" role="status" data-send-note>${escape(said)}</p></div>`;
}

/** The whole card. The words that go out are put into the fields by the caller, never into markup. */
export function sendCardHtml(t: Say, view: SendCardView): string {
  const { content } = view;
  const facts = content ? content.rows.flatMap(({ label, kind }, index) => kind === "fact" ? [`<span>${escape(label)} <output data-send-value="${index}"></output></span>`] : []).join("") : "";
  const rows = content ? content.rows.map(({ at, label, kind }, index) => {
    if (kind === "fact") return "";
    const id = `send-field-${index}`, name = escape(label);
    if (kind === "fixed") return `<div class="send-area__row"><span>${name}</span><output data-send-value="${index}"></output></div>`;
    // One of a list of things is named by all that is said of it, over its text.
    return `<div class="send-area__row${kind === "text" ? " is-long" : ""}${at.length > 1 ? " is-one-of" : ""}"><label for="${id}">${name}</label>${kind === "text"
      ? `<textarea id="${id}" class="mw-input" data-mw-plain-input data-fit rows="1" data-send-field="${index}"></textarea>` : `<input id="${id}" class="mw-input" data-mw-plain-input data-send-field="${index}" autocomplete="off">`}</div>`;
  }).join("") : "";
  return `<header class="send-area__head" data-framed-area-head><strong>${escape(t("workbench.send-card.title"))}</strong>${content ? `<span>${escape(content.title.startsWith(content.provider) ? content.title : t("workbench.send-card.by", { provider: content.provider, action: content.title }))}</span>` : ""}</header>
    <div class="send-area__body" data-framed-scroll>${facts && `<p class="send-area__facts" translate="no">${facts}</p>`}${rows}</div>
    <footer class="send-area__foot" data-framed-area-foot data-send-foot>${sendCardFoot(t, view)}</footer>`;
}
