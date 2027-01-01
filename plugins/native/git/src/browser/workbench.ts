import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon, mountPluginStage, renderPageHead, renderStateRing, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GitFactoryHost } from "./types.js";

const uiText = globalThis.t;

export const required = requiredQuery(selector => `Git page: ${selector} is missing`);

/** An option list from plain values, keeping the chosen one if it is still there. */
export function setOptions(select: HTMLSelectElement, values: readonly string[], keep?: string): void {
  select.replaceChildren(...values.map((value) => {
    const option = document.createElement("option");
    option.value = value; option.textContent = value;
    return option;
  }));
  if (keep && values.includes(keep)) select.value = keep;
}

interface ButtonOptions { kind?: "ghost" | "secondary" | "primary"; glyph?: PluginIconName; small?: boolean; hidden?: boolean; extra?: string }
/** A button whose words change keeps them in its own span. */
const button = (hook: string, label: string, { kind = "ghost", glyph, small, hidden, extra = "" }: ButtonOptions = {}) =>
  `<button type="button" class="mw-btn mw-btn--${kind}${small ? " mw-btn--sm" : ""}" ${hook}${hidden ? " hidden" : ""} ${extra}>${glyph ? icon(glyph) : ""}<span>${label}</span></button>`;
const iconButton = (hook: string, label: string, glyph: PluginIconName, hidden = false) =>
  `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" ${hook} aria-label="${label}" title="${label}"${hidden ? " hidden" : ""}>${icon(glyph)}</button>`;

/** The page's name and what can be done to the whole repository; then which branch this is and how it stands against its remote. */
function head(manage: string): string {
  return renderPageHead({ directory: true, title: uiText.text("git.directory.name"), className: "git-chrome", countAttrs: { "data-git-repo": true }, actions: `
      ${button("data-git-push", uiText("git.op.push"), { kind: "secondary", glyph: "upload", hidden: true })}${button("data-git-pull", uiText("git.op.pull"), { kind: "secondary", glyph: "download", hidden: true })}
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-git-refresh aria-label="${uiText("git.dir.refresh")}" title="${uiText("git.dir.refresh")}"><span class="mw-spinner" hidden></span>${icon("refresh")}</button>
      <details class="plugin-stage-more git-more"><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("git.more")}" title="${uiText("git.more")}">${icon("more")}</summary><div class="plugin-stage-more-actions">
        ${button("data-git-menu-pull", uiText("git.op.pull"), { glyph: "download" })}
        ${button("data-git-signing-open", uiText("git.signing.open"), { glyph: "settings" })}
        <a class="mw-btn mw-btn--ghost" href="${manage}">${icon("folder-tree")}<span>${uiText("git.stage.manage")}</span></a>
        ${button("data-mw-help-trigger=\"true\" data-help-topic=\"page\" aria-controls=\"mw-help-region\"", uiText("common.help.title"), { glyph: "question" })}
      </div></details>` }) + `
    <p class="git-where"><button type="button" class="git-branch" data-git-branch-toggle aria-haspopup="dialog" aria-expanded="false">${icon("git-branch")}<strong data-git-branch translate="no"></strong>${icon("chevron-down")}</button><span data-git-sync></span>${button("data-git-history", uiText("git.history.title"), { glyph: "history", small: true })}${button("data-git-pr-open", uiText("git.pr.open"), { glyph: "plus", small: true, hidden: true })}</p>`;
}

/** One side of the changes: its files, and what can be done to all of them or to the ones picked. */
const group = (kind: "conflicts" | "staged" | "changes", title: string, all?: string) => `<section class="git-group" data-git-group="${kind}" hidden>
    <h2>${title}<span data-git-count></span>${all ? button(`data-git-all="${all}"`, "", { small: true }) : ""}</h2>
    <div role="listbox"${all ? ' aria-multiselectable="true"' : ""} aria-label="${title}"></div></section>`;

/** Always at hand: what is waiting for the person, how the last operation went, and the message and the commit. */
function foot(): string {
  return `<footer class="git-foot">
    <div class="git-bad" data-git-failed role="alert" hidden>${renderStateRing({ state: "failed", size: 14 })}<p><strong data-git-failed-title></strong><span data-git-failed-why></span></p>${iconButton("data-git-failed-close", uiText("common.control.close"), "x")}</div>
    <div class="git-good" data-git-good hidden>${renderStateRing({ state: "done", size: 16 })}<p><strong data-git-good-title></strong><span data-git-good-what></span></p><span data-git-good-next></span>${iconButton("data-git-good-close", uiText("common.control.close"), "x")}</div>
    <p class="git-say" data-git-sc-status role="status"></p>
    <button type="button" class="git-wait" data-git-waiting hidden>${renderStateRing({ state: "approval", size: 16 })}<span><strong data-git-waiting-state></strong><small data-git-waiting-what></small></span>${icon("chevron-right")}</button>
    <div data-git-conflicts hidden><p class="git-say" data-git-conflict-note></p>${button("data-git-merge-abort", uiText("git.conflict.abort"), { small: true })}</div>
    <div data-git-composer>
      <div class="git-foot-actions"><label for="git-commit-message">${uiText("git.commit.label")}</label>${button("data-git-commit-draft", uiText("git.commit.draft"), { small: true, glyph: "sparkles", hidden: true })}<small data-git-commit-state hidden>${uiText("git.commit.nothing")}</small>${button("data-git-merge-abort", uiText("git.conflict.abort-short"), { small: true, hidden: true })}</div>
      <textarea class="mw-textarea" id="git-commit-message" data-git-commit-message data-fit rows="1" placeholder="${uiText("git.commit.placeholder")}" spellcheck="false"></textarea>
      ${button("data-git-commit", uiText("git.op.commit"), { kind: "primary", small: true, extra: "disabled" })}
    </div>
    <div class="git-say" data-git-draft-status data-state="ready" role="status" hidden><span data-git-draft-note></span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-git-draft-retry hidden>${uiText("common.control.retry")}</button></div>
  </footer>`;
}

function list(manage: string): string {
  return `<div class="plugin-stage-list git-list" data-git-browser hidden>${head(manage)}<section class="git-group pr-group" data-git-pulls aria-label="${uiText("git.pulls.title")}" hidden></section><div class="git-files" data-git-list>
      ${group("conflicts", uiText("git.group.conflicts"))}${group("staged", uiText("git.group.staged"), "unstage")}${group("changes", uiText("git.group.unstaged"), "stage")}
      ${button("data-git-changes-more", uiText("git.list.more-changes"), { small: true, hidden: true })}
    </div>
    <section class="git-clean" data-git-clean hidden><div class="mw-empty"><strong>${uiText("git.projection.working-tree-clean")}</strong><p>${uiText("git.stage.clean-body")}</p></div>
      <h2 class="git-recent" data-git-recent-title>${uiText("git.ops.label")}</h2><ul class="git-log" data-git-recent></ul></section>
    ${foot()}</div>`;
}

/** The open item. One bar and one body; `data-git-for` says which of them an item of that kind uses. */
function detail(): string {
  const layout = (mode: string, label: string) => `<button type="button" class="mw-toggle" data-git-layout="${mode}" aria-pressed="false">${label}</button>`;
  return `<div class="plugin-stage-workspace git-item" data-git-results hidden>
    <header class="plugin-stage-detail-bar"><button type="button" class="plugin-stage-back" data-stage-back data-git-close aria-label="${uiText("git.list.back")}" title="${uiText("git.list.back")}">${icon("chevron-right")}<span>${uiText("git.list.changes")}</span></button>
      <div class="git-path"><h1 data-git-title></h1><span class="git-left" data-git-conflict-left data-git-for="conflict"></span>
        <span class="git-pager" data-git-pager data-git-for="diff conflict" role="group" aria-label="${uiText("git.pager.label")}" hidden>${iconButton('data-git-step="-1"', uiText("git.pager.previous"), "chevron-up")}<button type="button" class="mw-btn" data-git-position aria-haspopup="dialog" aria-expanded="false" title="${uiText("git.pager.files")}"></button>${iconButton('data-git-step="1"', uiText("git.pager.next"), "chevron-down")}</span></div>
      <span class="git-tools" data-git-for="diff">${
        iconButton("data-git-copy", uiText("git.diff.copy"), "copy", true)}${button("data-git-index-action", "", { kind: "secondary", hidden: true })}</span>
      <span class="git-tools" data-git-for="conflict">${iconButton('data-git-conflict-step="-1"', uiText("git.conflict.previous"), "chevron-up")}${iconButton('data-git-conflict-step="1"', uiText("git.conflict.next"), "chevron-down")}${
        button("data-git-conflict-raw", uiText("git.conflict.whole-file"))}${button("data-git-conflict-resolve", uiText("git.conflict.resolve"), { kind: "secondary", extra: "disabled" })}</span>
      <span class="git-tools" data-git-for="pr">${button("data-git-pr-create", uiText("git.op.pr-create"), { kind: "primary", extra: "disabled" })}</span>
    </header>
    <div class="git-body" data-git-body>
      <div class="git-file-head" data-git-for="diff">
        <div class="git-file-title"><span class="mw-diff mw-diff-counts" data-git-counts></span></div>
        <div class="git-by">${icon("git-branch")}<span data-git-location translate="no"></span></div>
        <div class="git-file-tools">
          <div class="mw-toggle-group" data-view-switch data-git-sides role="group" aria-label="${uiText("git.diff.side")}">
            <button type="button" class="mw-toggle" data-git-side="index">${uiText("git.group.staged")}</button>
            <button type="button" class="mw-toggle" data-git-side="worktree">${uiText("git.group.unstaged")}</button>
          </div>
          <span class="mw-toggle-group git-mode" data-view-switch role="group" aria-label="${uiText("git.diff.layout")}" data-git-layouts hidden>${layout("unified", uiText("git.diff.unified"))}${layout("split", uiText("git.diff.split"))}</span>
        </div>
      </div>
      <div class="git-note" data-git-note hidden>${icon("alert")}<span data-git-notice role="status"></span><button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-git-latest hidden>${uiText("git.diff.latest")}</button></div>
      <p class="git-say" data-git-reading data-git-for="diff" role="status"></p>
      <div data-git-for="diff" data-git-diff></div>
      <div class="git-measure" data-git-for="review" data-git-signing-place>${button("data-git-signing-change", uiText("git.signing.change"), { small: true, hidden: true })}<div data-git-signing-said role="status"></div></div>
      <section class="git-measure" data-git-for="review" data-git-reviews aria-label="${uiText("git.result.reviews")}"></section>
      <div data-git-for="conflict">
        <div class="git-note" data-git-conflict-changed hidden>${icon("alert")}<span>${uiText("git.conflict.changed")}</span>${button("data-git-conflict-keep-edit", uiText("git.conflict.keep-edit"), { small: true })}${button("data-git-conflict-use-disk", uiText("git.conflict.use-disk"), { kind: "secondary", small: true })}</div>
        <p class="git-say" data-git-conflict-state role="status"></p>
        <div data-git-conflict-earlier hidden></div>
        <ol class="git-code" data-git-conflict-places translate="no"></ol>
        <textarea class="mw-textarea git-raw" name="conflictText" data-git-conflict-text data-fit rows="14" spellcheck="false" disabled hidden aria-label="${uiText("git.conflict.text-label")}"></textarea>
      </div>
      <div class="git-measure git-pr" data-git-for="pr">
        <div class="git-note" data-git-pr-note hidden>${icon("alert")}<span data-git-pr-said role="status"></span>${button("data-git-pr-next", "", { kind: "secondary", small: true, hidden: true })}</div>
        <div data-git-pr-account></div><div class="pr-card" data-git-pr-card hidden></div>
        <div data-git-pr-form>
        <p class="git-into"><span data-git-pr-from translate="no"></span>${icon("arrow")}<select class="mw-select" data-git-pr-base aria-label="${uiText("git.pr.base-label")}"></select></p>
        <textarea class="mw-textarea git-title" rows="1" data-fit data-git-pr-title aria-label="${uiText("git.pr.title")}" placeholder="${uiText("git.pr.title")}"></textarea>
        <textarea class="mw-textarea git-text" rows="6" data-fit data-git-pr-body aria-label="${uiText("git.pr.body")}" placeholder="${uiText("git.pr.body-hint")}"></textarea>
        <label class="mw-check-row"><input class="mw-check" type="checkbox" data-git-pr-draft><span>${uiText("git.pr.draft")}</span></label></div>
      </div>
      <div class="git-measure" data-git-for="history"><ul class="git-log" data-git-operations></ul>${button("data-git-operations-more", uiText("git.history.older"), { small: true, hidden: true })}</div>
    </div>
  </div>`;
}

/** Preserve the host's frame root and its authority. Only Git's own markup goes inside it. */
export function renderGitStage(host: GitFactoryHost): void {
  const manage = escapeHtml(host.route("/settings/workspaces"));
  mountPluginStage(host.root, {
    dataset: "git-page", label: uiText.text("git.directory.name"),
    body: `${list(manage)}${detail()}
      <div class="mw-popover git-pop" role="dialog" aria-label="${uiText("git.branch.title")}" data-git-branches hidden>
        <input class="mw-input" data-git-branch-name aria-label="${uiText("git.branch.find")}" placeholder="${uiText("git.branch.find")}" autocomplete="off" spellcheck="false"><div data-git-branch-list></div></div>
      <div class="mw-popover git-pop git-signing" role="dialog" aria-label="${uiText("git.signing.title")}" data-git-signing hidden></div>
      <div class="mw-popover git-pop git-hop" role="dialog" aria-label="${uiText("git.pager.files")}" data-git-files hidden></div>
      <p class="mw-sr-only" data-git-heard role="status"></p>
      <div class="git-quiet" data-git-quiet><div class="mw-empty"><span class="mw-empty__mark" data-git-quiet-mark hidden>${icon("folder")}</span><strong data-git-status role="status" tabindex="-1"></strong><p data-git-quiet-help></p>
        <a class="mw-btn mw-btn--secondary" href="${manage}" data-git-quiet-folder hidden>${uiText("git.stage.manage")}</a></div></div>`,
  });
}
