import { escapeHtml, icon, mountPluginStage, renderEmpty, renderSidebar } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GitFactoryHost } from "./types.js";

const uiText = globalThis.t;

/** The compact directory shares the list and toolbar. Source control and results live on the main page. */
export function renderGitBrowserDirectory(compact = false): string {
  return `<section class="git-browser mw-dir" data-git-browser><div class="mw-toolbar git-directory-toolbar"><span class="mw-dir__label">${uiText("git.dir.title")}</span><button class="mw-btn mw-btn--ghost" type="button" data-git-refresh><span class="mw-spinner" hidden></span><span>${uiText("git.dir.refresh")}</span></button></div>
    ${compact ? "" : `<section class="git-sc" data-git-sc aria-label="${uiText("git.dir.source-control")}" hidden>
      <div class="git-sc-branch"><strong data-git-branch></strong><span class="git-sc-sync" data-git-sync></span><button class="mw-btn mw-btn--ghost" type="button" data-git-branch-toggle aria-expanded="false">${uiText("git.branch.toggle")}</button></div>
      <form class="git-sc-form" data-git-branch-form hidden>
        <label class="mw-field"><span class="mw-field__label">${uiText("git.branch.switch-to")}</span><select class="mw-select" data-git-branch-choice aria-label="${uiText("git.branch.switch-label")}"></select></label>
        <button class="mw-btn mw-btn--secondary" type="button" data-git-branch-switch>${uiText("git.branch.switch")}</button>
        <label class="mw-field"><span class="mw-field__label">${uiText("git.branch.new")}</span><input class="mw-input" data-git-branch-name placeholder="${uiText("git.branch.new-example")}" autocomplete="off" spellcheck="false"></label>
        <label class="mw-check-row"><input class="mw-check" type="checkbox" data-git-branch-checkout checked><span>${uiText("git.branch.checkout")}</span></label>
        <button class="mw-btn mw-btn--secondary" type="button" data-git-branch-create>${uiText("git.branch.create")}</button>
        <label class="mw-field"><span class="mw-field__label">${uiText("git.branch.merge-into")}</span><select class="mw-select" data-git-merge-choice aria-label="${uiText("git.branch.merge-label")}"></select></label>
        <button class="mw-btn mw-btn--secondary" type="button" data-git-merge>${uiText("git.branch.merge")}</button>
      </form>
      <label class="mw-sr-only" for="git-commit-message">${uiText("git.commit.label")}</label>
      <textarea class="mw-textarea git-sc-message" id="git-commit-message" data-git-commit-message rows="3" placeholder="${uiText("git.commit.placeholder")}" spellcheck="false"></textarea>
      <div class="git-sc-actions">
        <p class="git-sc-note" data-git-commit-state hidden>${uiText("git.commit.nothing")}</p>
        <button class="mw-btn mw-btn--ghost" type="button" data-git-commit-draft hidden disabled>${uiText("git.commit.draft")}</button>
        <button class="mw-btn mw-btn--primary" type="button" data-git-commit hidden disabled></button>
      </div>
      <div class="git-sc-actions" data-git-sync-actions hidden>
        <button class="mw-btn mw-btn--secondary" type="button" data-git-pull hidden disabled></button>
        <button class="mw-btn mw-btn--secondary" type="button" data-git-push hidden disabled></button>
        <button class="mw-btn mw-btn--ghost" type="button" data-git-pr-toggle aria-expanded="false" hidden disabled>${uiText("git.pr.toggle")}</button>
      </div>
      <form class="git-sc-form" data-git-pr-form hidden>
        <p class="git-sc-note" data-git-pr-support></p>
        <label class="mw-field"><span class="mw-field__label">${uiText("git.pr.base")}</span><select class="mw-select" data-git-pr-base aria-label="${uiText("git.pr.base-label")}"></select></label>
        <label class="mw-field"><span class="mw-field__label">${uiText("git.pr.title")}</span><input class="mw-input" data-git-pr-title></label>
        <label class="mw-field"><span class="mw-field__label">${uiText("git.pr.body")}</span><textarea class="mw-textarea" rows="4" data-git-pr-body></textarea></label>
        <label class="mw-check-row"><input class="mw-check" type="checkbox" data-git-pr-draft><span>${uiText("git.pr.draft")}</span></label>
        <button class="mw-btn mw-btn--secondary" type="button" data-git-pr-create disabled>${uiText("git.pr.toggle")}</button>
      </form>
      <section class="git-sc-conflicts" data-git-conflicts aria-label="${uiText("git.conflict.region")}" hidden>
        <p class="git-sc-note" data-git-conflict-note></p>
        <ul class="git-sc-conflict-list" data-git-conflict-list></ul>
        <div class="git-sc-actions"><button class="mw-btn mw-btn--ghost" type="button" data-git-merge-abort>${uiText("git.conflict.abort")}</button></div>
      </section>
      <div class="git-sc-note" data-git-draft-status data-state="ready" role="status" hidden><span data-git-draft-note></span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-git-draft-retry hidden>${uiText("common.control.retry")}</button></div>
      <p class="git-sc-note" data-git-sc-status role="status"></p>
      <ol class="git-sc-log" data-git-operations aria-label="${uiText("git.ops.label")}"></ol>
      <button type="button" class="mw-btn mw-btn--ghost" data-git-operations-more hidden>${uiText("git.history.older")}</button>
    </section>
    <button class="mw-btn mw-btn--ghost" type="button" data-git-history disabled>${uiText("git.history.title")}</button>
    <button class="mw-btn mw-btn--ghost" type="button" data-git-reopen hidden>${uiText("git.dir.reopen")}</button>`}
    <p data-git-status role="status"></p><div class="mw-dir__list" data-git-list></div>
    <button type="button" class="mw-btn mw-btn--ghost" data-git-changes-more hidden>${uiText("git.list.more-changes")}</button>
  </section>`;
}
function renderGitBrowserResult(): string {
  return `<section class="git-results mw-frame" data-slot="frame" data-git-results hidden aria-label="${uiText("git.diff.label")}">
    <header class="git-reader-head mw-frame__header"><button class="mw-btn mw-btn--ghost" type="button" data-git-close>${uiText("git.list.back")}</button><div class="mw-frame__heading"><h2 data-git-title>${uiText("git.diff.title")}</h2><p data-git-kind>${uiText("git.diff.kind")}</p></div></header><div class="mw-frame__panel">
    <p data-git-scope></p><p data-git-notice role="status"></p>
    <button class="mw-btn mw-btn--secondary" type="button" data-git-index-action hidden></button>
    <section data-git-saved-results hidden aria-label="${uiText("git.result.region")}">
      <label class="mw-field"><span class="mw-field__label">${uiText("git.result.save-label")}</span><select class="mw-select" data-git-result-choice aria-label="${uiText("git.result.choice-label")}"></select></label>
      <button type="button" class="mw-btn mw-btn--ghost" data-git-results-more hidden>${uiText("git.history.older")}</button>
      <p>${uiText("git.result.save-help")}</p>
      <p data-git-result-summary></p><p data-git-result-paths></p><p data-git-result-provenance></p>
      <button class="mw-btn" type="button" data-git-result-save disabled>${uiText("git.result.save")}</button>
      <p data-git-result-status role="status"></p>
    </section>
    <section data-git-reviews aria-label="${uiText("git.result.reviews")}" hidden></section>
        <div class="git-sc-conflict-editor" data-git-conflict-editor hidden>
          <p class="git-sc-note" data-git-conflict-file></p>
          <div class="git-sc-picks" data-git-conflict-picks></div>
          <textarea class="mw-textarea git-sc-conflict-text" rows="14" data-git-conflict-text spellcheck="false" aria-label="${uiText("git.conflict.text-label")}"></textarea>
          <p class="git-sc-note" data-git-conflict-state role="status"></p>
          <details data-git-conflict-current hidden><summary>${uiText("git.conflict.current-file")}</summary><textarea class="mw-textarea git-sc-conflict-text" rows="10" data-git-conflict-disk readonly spellcheck="false" aria-label="${uiText("git.conflict.current-file")}"></textarea></details>
          <div class="git-sc-actions" data-git-conflict-changed hidden><button class="mw-btn mw-btn--secondary" type="button" data-git-conflict-keep-edit>${uiText("git.conflict.keep-edit")}</button><button class="mw-btn mw-btn--ghost" type="button" data-git-conflict-use-disk>${uiText("git.conflict.use-disk")}</button></div>
          <div class="git-sc-actions"><button class="mw-btn mw-btn--primary" type="button" data-git-conflict-resolve disabled>${uiText("git.conflict.resolve")}</button></div>
        </div>
    <div data-git-diff></div></div>
  </section>`;
}


/** Preserve the host's frame root and its authority. Only Git's own markup goes inside it. */
export function renderGitStage(host: GitFactoryHost): void {
  const { root, pluginId } = host;
  root.dataset.companion = pluginId;
  const manage = `<a class="mw-btn mw-btn--ghost companion-manage" href="${escapeHtml(host.route("/settings/workspaces"))}">${icon("folder-tree")}<span>${uiText("git.stage.manage")}</span>${icon("chevron-right")}</a>`;
  const directory = renderSidebar({ className: "companion-directory", header: manage, body: renderGitBrowserDirectory() });
  const empty = renderEmpty({ className: "companion-empty", icon: "git-branch", title: uiText.text("git.stage.empty-title"), body: uiText.text("git.stage.empty-body") });
  mountPluginStage(root, { dataset: "coding-companion", label: uiText.text("git.directory.name"),
    body: `<div class="companion-surface mw-layout-primitives"><div class="companion-layout">${directory}<div class="companion-result">${empty}${renderGitBrowserResult()}</div></div></div>` });
}
