import { t as uiText, escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Why one part of the product cannot be used. `store_too_new` is a store from a newer version; `structure_mismatch` is one at an older
 * version or another shape (zero migration: refused, never converted); the `upgrade_*` reasons come from a plugin's own tables. `unreadable`
 * is a store that refused for a reason of its own, which the Home plugin ledger has had its own page for.
 */
export type OwnerUnavailableReason = "upgrade_failed" | "upgrade_activation_failed" | "store_too_new" | "structure_mismatch" | "unreadable";

/** What the card says. The Host decides every field; the card only draws it. */
export interface OwnerUnavailableCard {
  /** The part's name in the person's words: a plugin's name, a project's, a settings page's. */
  readonly title: string;
  readonly reason: OwnerUnavailableReason;
  /** The number to quote (`D-` and eight hex digits), the same one the Host's log carries. */
  readonly diagnostic_id: string;
  /** Where 「重新加载」 goes; null when there is no page to reload into. */
  readonly reload_href: string | null;
}

/** A store from a newer version stays refused however often the page reloads. */
const RELOADS: Readonly<Record<OwnerUnavailableReason, boolean>> = { upgrade_failed: true, upgrade_activation_failed: true, store_too_new: false, structure_mismatch: true, unreadable: true };
const REASON_TEXT: Readonly<Record<OwnerUnavailableReason, string>> = {
  upgrade_failed: "workbench.owner-unavailable.upgrade-failed", store_too_new: "workbench.owner-unavailable.store-too-new",
  upgrade_activation_failed: "workbench.settings-plugins.retry-start",
  structure_mismatch: "workbench.owner-unavailable.structure-mismatch",
  unreadable: "workbench.owner-unavailable.unreadable",
};

/**
 * The card in place of the part (定样「某块暂不可用」, 11-04): the part's name, one sentence of why, and the ways out beside it. Nothing else on
 * the page changes. The diagnostic number is a copy button (`data-copy-value`), answered by the page's copy feedback.
 */
export function renderOwnerUnavailableCard(card: OwnerUnavailableCard, announce = true): string {
  const reload = card.reload_href && RELOADS[card.reason]
    ? `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${escapeHtml(card.reload_href)}">${escapeHtml(uiText.text(card.reason === "upgrade_activation_failed" ? "workbench.settings-plugins.install-plugin-package" : "workbench.owner-unavailable.reload"))}</a>` : "";
  const copy = `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-copy-value="${escapeHtml(card.diagnostic_id)}" aria-label="${escapeHtml(uiText.text("workbench.owner-unavailable.copy-diagnostic", { id: card.diagnostic_id }))}">${icon("copy")}<span>${escapeHtml(card.diagnostic_id)}</span></button>`;
  return `<div class="mw-empty" data-slot="empty" data-owner-unavailable="${card.reason}"${announce ? ' role="alert"' : ""}><span class="mw-empty__mark">${icon("circle-alert")}</span>`
    + `<h2 tabindex="-1">${escapeHtml(uiText.text("workbench.owner-unavailable.title", { part: card.title }))}</h2>`
    + `<p>${escapeHtml(uiText.text(REASON_TEXT[card.reason]))}</p><p>${escapeHtml(uiText.text("workbench.owner-unavailable.rest-works"))}</p>`
    + `<div class="mw-empty__actions">${reload}${copy}</div></div>`;
}
