import type { PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { t as uiText, escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Why one part of the product cannot be used. `store_too_new` is a store from a newer version; `structure_mismatch` is one at an older
 * version or another shape (zero migration: refused, never converted). `unreadable` is a store that refused for a reason of its own, which
 * the Home plugin ledger has had its own page for.
 */
export type OwnerUnavailableReason = "store_too_new" | "structure_mismatch" | "unreadable";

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
const RELOADS: Readonly<Record<OwnerUnavailableReason, boolean>> = { store_too_new: false, structure_mismatch: true, unreadable: true };
const REASON_TEXT: Readonly<Record<OwnerUnavailableReason, string>> = {
  store_too_new: "workbench.owner-unavailable.store-too-new",
  structure_mismatch: "workbench.owner-unavailable.structure-mismatch",
  unreadable: "workbench.owner-unavailable.unreadable",
};

/**
 * The card in place of the part (定样「某块暂不可用」, 11-04): the part's name, one sentence of why, and the ways out beside it. Nothing else on
 * the page changes. The diagnostic number is a copy button (`data-copy-value`), answered by the page's copy feedback.
 */
export function renderOwnerUnavailableCard(card: OwnerUnavailableCard, announce = true): string {
  const reload = card.reload_href && RELOADS[card.reason]
    ? `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${escapeHtml(card.reload_href)}">${escapeHtml(uiText.text("workbench.owner-unavailable.reload"))}</a>` : "";
  const copy = `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-copy-value="${escapeHtml(card.diagnostic_id)}" aria-label="${escapeHtml(uiText.text("workbench.owner-unavailable.copy-diagnostic", { id: card.diagnostic_id }))}">${icon("copy")}<span>${escapeHtml(card.diagnostic_id)}</span></button>`;
  return `<div class="mw-empty" data-slot="empty" data-owner-unavailable="${card.reason}"${announce ? ' role="alert"' : ""}><span class="mw-empty__mark">${icon("circle-alert")}</span>`
    + `<h2 tabindex="-1">${escapeHtml(uiText.text("workbench.owner-unavailable.title", { part: card.title }))}</h2>`
    + `<p>${escapeHtml(uiText.text(REASON_TEXT[card.reason]))}</p><p>${escapeHtml(uiText.text("workbench.owner-unavailable.rest-works"))}</p>`
    + `<div class="mw-empty__actions">${reload}${copy}</div></div>`;
}

/** What the Host may offer for a project plugin that does not run: start it again, or release its quarantine and start it. */
export type PluginRestartOffer = "restart" | "release-quarantine";

/** The shell can explain why a page is unavailable without starting the plugin client. */
export interface UnavailablePluginStage {
  surface: string;
  label: string;
  reason: string;
  scope: "home" | "project";
  /** Project scope: the plugin's Manifest id, which the restart button names. */
  plugin_id?: string;
  /** Project scope: what the Runtime's supervisor says is wrong with the plugin, and the stable code it gave; absent when it says none. */
  status?: "starting" | "failed" | "blocked";
  code?: string | null;
  /** Project scope: set by the Host only for an instance that failed or was quarantined (never one switched off, blocked or uninstalled). */
  restart?: PluginRestartOffer | null;
  /**
   * Set by the Host when the plugin's data was refused for its version or upgrade: the stage then draws that card, with no restart
   * (starting again cannot change a store).
   */
  upgrade?: OwnerUnavailableCard | null;
  /** Same release of an installed package, recoverable under the existing approval. */
  /** The version before this one is kept, and the person can go back to it right here: it starts on the data they had with it. */
  goes_back?: { plugin_id: string; target: PluginUninstallTarget };
  packageRepair?: { plugin_id: string; target: PluginUninstallTarget; needsFile: boolean; uninstallHref: string };
}

/** A stage drawn for a plugin that did not start, either scope (`renderUnavailablePluginStage`): the shell's amber marks find it by this. */
export const UNAVAILABLE_STAGE = ":is([data-home-plugin-unavailable], [data-project-plugin-unavailable])";

/** An unavailable instance has no page authority or client; only the Host explains why it cannot open, and may offer to start it again. */
export function renderUnavailablePluginStatus(stage: UnavailablePluginStage,
  readText: (text: string, values?: Record<string, string | number>) => string, announce = true): string {
  if (stage.packageRepair) return renderPackageRepair(stage, stage.packageRepair, announce);
  if (stage.upgrade) return renderOwnerUnavailableCard(stage.upgrade, announce);
  if (stage.status === "starting") return `<div class="mw-empty" role="status" aria-busy="true"><h2>${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.plugin-starting", { plugin: stage.label }))}</h2><p>${escapeHtml(stage.reason)}</p></div>`;
  return `<div class="mw-empty"${announce ? ' role="alert"' : ""}><h2>${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.plugin-unavailable", { plugin: stage.label }))}</h2><p>${escapeHtml(stage.reason)}</p>${stage.scope === "home" ? homeHint(stage, readText) : stage.goes_back && !stage.restart ? "" : projectHint(stage, readText)}${wayBack(stage)}${takeOut(stage)}</div>`;
}

export function renderUnavailablePluginStage(stage: UnavailablePluginStage,
  readText: (text: string, values?: Record<string, string | number>) => string): string {
  const dataset = escapeHtml(`${stage.scope}-plugin-unavailable`);
  return `<section class="desktop-work-surface plugin-stage-shell" data-work-surface="${escapeHtml(stage.surface)}" data-work-surface-label="${escapeHtml(stage.label)}" hidden data-${dataset}="workbench" data-${dataset}-stage-shell data-expanded="false">${renderUnavailablePluginStatus(stage, readText)}</section>`;
}

function homeHint(stage: UnavailablePluginStage, _L: (text: string) => string): string {
  return `<a class="mw-btn mw-btn--secondary" href="/plugins/${encodeURIComponent(stage.surface)}">${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.view-plugin-status"))}</a>`;
}

function projectHint(stage: UnavailablePluginStage, _L: (text: string, values?: Record<string, string | number>) => string): string {
  const status = stage.status ? `<p data-project-plugin-status>${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.status-status", { status: stage.status === "failed" ? uiText.text("workbench.unavailable-plugin-stage.failed-start") : uiText.text("workbench.unavailable-plugin-stage.blocked") }))}${stage.code ? ` <code>${escapeHtml(stage.code)}</code>` : ""}</p>` : "";
  const restart = stage.restart && stage.plugin_id
    ? `<button class="mw-btn mw-btn--secondary" type="button" data-project-plugin-restart="${stage.restart}" data-restart-plugin="${escapeHtml(stage.plugin_id)}">${escapeHtml(stage.restart === "restart" ? uiText.text("workbench.unavailable-plugin-stage.restart") : uiText.text("workbench.unavailable-plugin-stage.release-quarantine-restart"))}</button><p role="status" data-project-plugin-restart-status hidden></p>`
    : "";
  return `<p>${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.check-plugin-status-then-reopen"))}</p>${status}${restart}`;
}

/** Nothing of the plugin has to run for the person to have what they keep in it. */
const takeOut = ({ scope, packageRepair, plugin_id = packageRepair?.plugin_id }: UnavailablePluginStage): string => scope !== "project" || !plugin_id ? "" : `<div data-take-out="${escapeHtml(plugin_id)}"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button">${escapeHtml(uiText.text("workbench.plugin-data.export-first"))}</button><p role="alert" hidden></p></div>`;

/** The installed version does not start. Nothing goes back by itself (decision 70): the way is here, and what it does is asked where it is pressed. */
const wayBack = ({ goes_back }: UnavailablePluginStage): string => !goes_back ? "" : `<div data-go-back="${escapeHtml(JSON.stringify(goes_back))}"><p>${escapeHtml(uiText.text("workbench.plugin-update.down-note"))}</p>`
  + `<button class="mw-btn mw-btn--primary" type="button">${escapeHtml(uiText.text("workbench.plugin-update.restore"))}</button><p role="alert" hidden></p></div>`;

function renderPackageRepair(stage: UnavailablePluginStage, repair: NonNullable<UnavailablePluginStage["packageRepair"]>, announce: boolean): string {
  const { plugin_id, target, needsFile, uninstallHref } = repair;
  const label = needsFile ? `<label>${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.original-package"))}
    <input type="file" name="bundle" accept=".json,application/json" required></label>` : "";
  return `<div class="mw-empty"><h2>${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.plugin-unavailable", { plugin: stage.label }))}</h2>
    <p${announce ? ' role="alert"' : ""}>${escapeHtml(stage.reason)}</p>
    <form data-package-repair="${stage.scope}" data-installation="${escapeHtml(JSON.stringify({ plugin_id, target }))}">
      ${label}<button class="mw-btn mw-btn--primary" type="submit">${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.restore-version"))}</button>
      <a class="mw-btn mw-btn--secondary" href="${escapeHtml(uninstallHref)}">${escapeHtml(uiText.text("workbench.unavailable-plugin-stage.uninstall"))}</a>
      <p role="status" hidden></p>
    </form>${takeOut(stage)}</div>`;
}
