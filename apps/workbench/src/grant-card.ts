import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SendCardStage } from "./send-card.js";

/**
 * The card for work that may run with nobody there (S-unattended-work, browser/plugin-frame/send-card.ts), over a place the plugin's page keeps and
 * drawn by the shell: what the person lets run is what is listed, each line in the words of whoever owns the action.
 */
export interface GrantCardLine { readonly group: "reads" | "changes" | "model" | "asks"; readonly provider?: string; readonly title?: string; readonly account?: string; readonly about?: string; readonly later?: true; readonly fresh?: true }
export interface GrantCardContent { readonly title: string; readonly lines: readonly GrantCardLine[] }
export interface GrantCardView { readonly stage: SendCardStage; readonly note: string; readonly content?: GrantCardContent }
type Say = (key: string, values?: Record<string, string | number>) => string;

const button = (step: string, label: string, look: "primary" | "ghost" | "secondary", disabled = false) =>
  `<button type="button" class="mw-btn mw-btn--sm mw-btn--${look}" data-framed-control="${step}"${disabled ? " disabled" : ""}>${escape(label)}</button>`;

export function grantCardFoot(t: Say, { stage, note }: GrantCardView): string {
  const busy = stage === "asking" || stage === "sending";
  const said = note || t(stage === "asking" ? "workbench.grant-card.reading" : stage === "sending" ? "workbench.grant-card.turning-on" : "workbench.grant-card.any-time");
  return `<div class="send-area__acts">${stage === "gone" ? button("again", t("workbench.grant-card.read-again"), "secondary") : button("send", t("workbench.grant-card.turn-on"), "primary", busy)}
    ${button("later", t("workbench.grant-card.not-now"), "ghost", stage === "sending")}<p class="send-area__note${stage === "failed" || stage === "gone" ? " is-error" : ""}" role="status" data-send-note>${escape(said)}</p></div>`;
}

export function grantCardHtml(t: Say, view: GrantCardView): string {
  const { content } = view;
  const line = ({ provider, title, account, about, later, fresh }: GrantCardLine): string => {
    const what = provider && title ? t("workbench.grant-card.action", { provider, action: title }) : about ?? "", more = [provider && title ? about : undefined, account && t("workbench.grant-card.account", { account }), later && t("workbench.grant-card.later")].filter(Boolean) as string[];
    return `<li>${escape(what)}${fresh ? `<em>${escape(t("workbench.grant-card.fresh"))}</em>` : ""}${more.map(text => `<small>${escape(text)}</small>`).join("")}</li>`;
  };
  const group = (name: GrantCardLine["group"], label: string): string => {
    const lines = [...new Set((content?.lines ?? []).filter(one => one.group === name).map(line))];
    return lines.length ? `<div class="send-area__row is-list"><span>${escape(label)}</span><ul>${lines.join("")}</ul></div>` : "";
  };
  return `<header class="send-area__head" data-framed-area-head><strong>${escape(content ? t("workbench.grant-card.title", { title: content.title }) : t("workbench.grant-card.title-unread"))}</strong></header>
    <div class="send-area__body" data-framed-scroll>${group("reads", t("workbench.grant-card.reads"))}${group("changes", t("workbench.grant-card.changes"))}${group("model", t("workbench.grant-card.model"))}${group("asks", t("workbench.grant-card.asks"))}</div>
    <footer class="send-area__foot" data-framed-area-foot data-send-foot>${grantCardFoot(t, view)}</footer>`;
}
