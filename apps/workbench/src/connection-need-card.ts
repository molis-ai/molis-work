import type { UiConnectionNeedTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The connection card's markup (specs/assistant-service-connections/spec.md §13.5 三第 3 条): one card for a plugin page's place, drawn by
 * the shell outside the frame (browser/plugin-frame/connection-need.ts), and for the Assistant's pending connection (ASC-69), drawn on
 * the Host. Only words, the service's and plugin's names and the person's own account labels go in; never a key or a connection id but
 * the person's own choice buttons.
 */

/** `key` is a service's pasted key, after preparing (§13.5 三第 3 条). */
export type ConnectionNeedStage = "ask" | "key" | "saved" | "choose" | "expired" | "disabled" | "running" | "unsupported" | "other" | "line";
type Say = (text: string, values?: Record<string, string | number>) => string;
/** What the markup reads. */
export interface ConnectionNeedView {
  stage: ConnectionNeedStage; note: string; danger: boolean; busy: boolean; answered: boolean; line?: string;
  read: { service_title: string; reason?: string; connection: { label: string; auth_method?: string } | null } | null;
  accounts: ReadonlyArray<{ connection_id: string; account_label?: string | null; display_name: string }>;
  target?: UiConnectionNeedTarget; auth?: { url: string; unavailable?: boolean }; other?: { label: string };
}

/**
 * A login address the card may open: https, or plain http on this computer (the one spelling of "this computer",
 * `platform/loopback`), never with a user name or password in it (`http://localhost:@evil.example/` is evil.example).
 * The Assistant's card has the same function, written into its script from this one (browser/assistant/connection.ts).
 */
export function isConnectionLoginUrl(value: string): boolean {
  const url = URL.canParse(value) ? new URL(value) : null;
  return Boolean(url && (url.protocol === "https:" || isLoopbackHttpUrl(url)) && !url.username && !url.password);
}

/** The card's heights by width alone (§13.5 三第 2 条, the same steps as the platform area), and the one line it folds into. */
export const CONNECTION_NEED_HEIGHTS = { narrow: 432, wide: 344, line: 48 } as const;

const PART = "connection-need-area__";

/**
 * The card's markup: the platform's header, what the person can do now, and its buttons (§13.5 三第 3 条), one row a stage. The foot
 * holds at most the cancel and the step's own button, two 44px targets in the narrow step, stacked only where they do not fit side by side (ASC-71); the other
 * way (换一个) is a button in the body, under what the card says. Where a key is asked for, what the card answers (a refused key in
 * red) stands right under the field, so the wide step shows it unscrolled.
 */
export function connectionNeedHtml(t: Say, owner: string, entry: ConnectionNeedView & { read: NonNullable<ConnectionNeedView["read"]> }): string {
  const { read, target } = entry, name = { name: read.service_title }, account = read.connection?.label ?? "";
  const replaceKey = read.connection?.auth_method === "token";
  // A button is `step` or `step=words` (the same step under another label); `*` marks the primary one.
  const button = (act: string) => {
    const [id, word = id] = act.replace("*", "").split("="), labels: Record<string, string> = { cancel: t("common.control.cancel"), connect: t("workbench.connection-need-card.connect-name", name),
      save: t("common.control.save"), add: t("workbench.connection-need-card.add-another-account"), other: t("workbench.connection-need-card.use-another"),
      relogin: replaceKey ? t("workbench.connection-need-card.replace-key") : t("workbench.connection-need-card.sign-again-account", { account }),
      enable: t("workbench.connection-need-card.enable-account"), reopen: t("workbench.connection-need-card.open-sign-page-again"), recheck: t("workbench.connection-need-card.recheck"), retry: t("workbench.connection-need-card.connect-again"), settings: t("workbench.connection-need-card.open-service-connections"), switch: t("workbench.connection-need-card.use-here") };
    if (entry.stage === "saved") labels.retry = t("workbench.connection-need-card.check-status");
    return `<button type="button" class="mw-btn mw-btn--sm mw-btn--${act.endsWith("*") ? "primary" : "secondary"}" data-framed-control="${escape(id!)}">${escape(labels[word!] ?? word)}</button>`;
  };
  const buttons = (acts: string) => acts.split(" ").filter(Boolean).map(button).join("");
  const p = (part: string, text: string, more = "") => `<p class="${PART}${part}"${more}>${escape(text)}</p>`, some = (part: string, text: string) => text ? p(part, text) : "";
  if (entry.stage === "line") return `<div class="${PART}line" data-framed-area-head data-framed-area-foot>${p("said", entry.line ?? "", ' role="status" tabindex="-1"')}${entry.answered ? "" : buttons("retry")}</div>`;
  const scope = !target ? "" : target.record_key === undefined ? t("workbench.connection-need-card.owner-uses-every-project", { owner }) : t("workbench.connection-need-card.only-source-uses");
  // [what the card says, the foot's step, another way in the body]
  const rows: Record<Exclude<ConnectionNeedStage, "line">, [string, string, string?]> = {
    // A plugin prepares the method after this click. The Assistant shows this step only for an already prepared browser login.
    ask: [target ? t("workbench.connection-need-card.before-connect", name) : t("workbench.connection-need-card.sign-name-browser-approve-ll-come-back-here", name), "connect*"],
    key: [t("workbench.connection-need-card.enter-key", name), "save*"],
    choose: [t("workbench.connection-need-card.which-name-account-should-use", name), "connect=add"],
    expired: [replaceKey ? t("workbench.connection-need-card.key-needed", { account }) : t("workbench.connection-need-card.account-was-signed-out-sign-again-pick-up", { account }), "relogin*", "other"],
    disabled: [t("workbench.connection-need-card.turned-account-off-turn-back-everything-that-uses", { account }), "enable*", "other"],
    running: entry.auth?.unavailable ? ["", "recheck*", entry.auth.url ? "reopen" : ""] : ["", entry.auth?.url ? "reopen" : ""],
    unsupported: [t("workbench.connection-need-card.name-can-t-be-connected-here-one-step", name), "settings"],
    other: [t("workbench.connection-need-card.signed-account-use-here-instead-nothing-else-changes", { account: entry.other?.label ?? "" }), "switch*"],
    saved: [t("workbench.connection-need-card.saved-unconfirmed"), "retry*"],
  };
  const [text, acts, more = ""] = rows[entry.stage], keyed = entry.stage === "key";
  // Every step that hands over a key or an account says in the fixed header what will use it.
  const fixedScope = keyed || entry.stage === "choose" || entry.stage === "other" ? some("scope", scope) : "";
  const note = p("note" + (entry.danger ? " is-error" : ""), entry.note, ' role="status"');
  const field = keyed ? `<div class="${PART}key"><label class="mw-field"><span class="mw-field__label">${escape(t("workbench.connection-need-card.name-api-key", name))}</span><input class="mw-input" type="password" autocomplete="off" spellcheck="false" data-connection-need-key${entry.busy ? " readonly" : ""}${entry.danger ? ' aria-invalid="true"' : ""}></label></div>`
    + note : "";
  const list = entry.stage === "choose" ? `<div class="mw-choice-group ${PART}accounts" role="group" aria-label="${escape(t("workbench.connection-need-card.accounts"))}">${entry.accounts.map(row =>
    `<button type="button" class="mw-choice" data-slot="choice" data-framed-control="${escape("use:" + row.connection_id)}"><span class="mw-choice__label">${escape(row.account_label || row.display_name)}</span></button>`).join("")}</div>` : "";
  return `<header class="mw-platform-area__head" data-framed-area-head><span class="mw-platform-area__kicker"><svg aria-hidden="true"><use href="#icon-link"></use></svg>${escape(t("workbench.connection-need-card.molis-work-connection"))}</span><span class="mw-platform-area__owner" title="${escape(owner)}">${escape(owner)}</span>`
    // Who may use the account sits in the fixed header while a key is entered or an account picked: it never
    // scrolls out of sight while the step's button can still be pressed (the header showing whole is part of the area's floor, `framed-area.ts`).
    + `${p("title", t("workbench.connection-need-card.connect-name", name))}${fixedScope}</header><div class="mw-platform-area__body" data-framed-scroll${entry.busy ? ' aria-busy="true"' : ""}>`
    + (read.reason ? p("quote", t("workbench.connection-need-card.owner-says-reason", { owner, reason: read.reason })) : "")
    + (entry.stage === "running" && !entry.note && !entry.auth?.unavailable ? p("wait", t("workbench.connection-need-card.waiting-sign-name-browser-once-approve-ll-come", name), ' tabindex="-1"') : "") + some("text", text) + field + list
    + (more ? `<div class="${PART}more">${buttons(more)}</div>` : "")
    + `${keyed ? "" : note}</div><footer class="${PART}foot" data-framed-area-foot>${buttons("cancel " + acts)}</footer>`;
}
