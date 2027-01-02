import { icon, renderPageHead } from "@molis-ai/molis-work-plugin-sdk/ui";

const t = globalThis.t;
const KINDS: Record<string, string> = { bug: "issues.kind.bug", experience: "issues.kind.experience", feature: "issues.kind.feature" };
const types = (name: string) => `<div class="mw-toggle-group" role="group" aria-label="${t("issues.editor.type")}" data-issue-types="${name}">${Object.keys(KINDS)
  .map(value => `<button type="button" aria-pressed="false" data-type="${value}">${t(KINDS[value]!)}</button>`).join("")}</div>`;
const shots = (key: string) => `<div class="issues-shots" data-issue-${key}></div>`;

const modelUse = (id: string, words: string) =>
  `<p class="issues-meta" id="${id}" data-issue-model-use>${words}<span> ${t("issues.shots.model-use")}</span></p>`;

/**
 * One column everywhere (side panel, stage, full page): write at the top, your Issues below, a record replaces the
 * list when opened. A capture needs words or a picture and one keystroke; the selected model suggests the title and type after it is sent.
 */
export function renderIssuesWorkbench(root: HTMLElement, side: boolean): void {
  root.dataset.issues = "workbench";
  root.dataset.issuesStageShell = "";
  root.toggleAttribute("data-issue-side", side);
  root.dataset.expanded = "false";
  root.innerHTML = `<div class="issues" data-issue-root>
    <section class="issues-home" data-issue-home>
      ${side ? "" : renderPageHead({ directory: true, title: t.text("issues.directory.name"), countAttrs: { "data-issue-count": "" }, more: { id: "issues-page-more", help: true } })}
      <p class="mw-alert mw-alert--info issues-gone" data-issue-gone role="status" hidden></p>
      <form class="issues-composer" data-issue-composer>
        <textarea data-fit name="description" rows="${side ? 2 : 3}" aria-label="${t("issues.composer.label")}" placeholder="${t("issues.composer.placeholder")}"></textarea>
        ${shots("thumbs")}
        ${modelUse("issues-record-use", t("issues.composer.model-use"))}
        <div class="issues-bar">
          <button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" data-issue-pick aria-label="${t("issues.composer.add-shot")}" title="${t("issues.composer.add-shot")}">${icon("image")}</button>
          <span class="issues-tip" data-issue-tip role="status"></span>
          <button type="submit" class="mw-btn mw-btn--primary mw-btn--sm" data-issue-submit aria-describedby="issues-record-use">${t("issues.composer.record")}<span class="mw-btn__key" data-issue-key></span></button>
        </div>
      </form>
      <p class="mw-alert mw-alert--danger" data-issue-list-error role="alert" hidden></p>
      ${side ? `<div class="issues-recent" hidden>
        <strong>${t("issues.list.recent")}</strong>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" data-issue-find aria-label="${t("issues.list.find")}" aria-expanded="false">${icon("search")}</button>
        <input class="mw-input" type="search" data-issue-filter aria-label="${t("issues.list.find")}" placeholder="${t("issues.list.find")}" hidden>
        <span role="status" hidden>${t("issues.list.unmatched")}</span>
      </div>` : ""}
      <ol class="issues-list" data-issue-list aria-label="${t("issues.list.title")}" aria-busy="true"></ol>
      <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm issues-more" data-issue-more hidden>${t("issues.list.more")}</button>
    </section>
    <article class="issues-detail" data-issue-detail hidden>
      <header class="issues-detail-bar">
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-issue-back>${icon("chevron-left")}<span>${t("issues.detail.all")}</span></button>
        <span></span>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-issue-edit>${t("issues.detail.edit")}</button>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-issue-delete>${t("issues.detail.delete")}</button>
      </header>
      <div class="issues-page" data-issue-page>
        <div data-issue-view>
          <p class="issues-meta"><span class="mw-badge" data-issue-type></span> <span data-issue-when></span></p>
          <h1 data-issue-title></h1>
          <div class="issues-prose" data-issue-text></div>
          ${shots("view-shots")}
          <p class="issues-meta" data-issue-source></p>
        </div>
        <form class="issues-editor" data-issue-editor hidden novalidate>
          <p class="issues-flag" data-issue-flag role="status" hidden></p>
          <textarea class="mw-textarea" data-fit name="title" rows="1" aria-label="${t("issues.editor.title")}" placeholder="${t("issues.editor.title")}"></textarea>
          ${types("edit")}
          <textarea class="mw-textarea" data-fit name="description" aria-label="${t("issues.editor.description")}" placeholder="${t("issues.editor.description")}"></textarea>
          ${shots("edit-shots")}
          ${modelUse("issues-organize-use", t("issues.editor.model-use"))}
          <div class="issues-bar">
            <button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" data-issue-pick aria-label="${t("issues.composer.add-shot")}" title="${t("issues.composer.add-shot")}">${icon("image")}</button>
            <span class="issues-tip" data-issue-tip role="status"></span>
            <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-issue-cancel>${t("issues.editor.cancel")}</button>
            <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-issue-redo aria-describedby="issues-organize-use" hidden>${t("issues.editor.redo")}</button>
            <button type="submit" class="mw-btn mw-btn--primary mw-btn--sm" data-issue-save>${t("issues.editor.save")}</button>
          </div>
        </form>
      </div>
    </article>
    <input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden data-issue-files>
    <dialog class="mw-dialog issues-preview" data-issue-preview aria-label="${t("issues.shots.preview")}">
      <form method="dialog"><header><button class="mw-btn mw-btn--secondary mw-btn--sm" data-issue-zoom type="button">${t("issues.shots.actual-size")}</button><button class="mw-btn mw-btn--secondary mw-btn--sm">${t("issues.shots.close")}</button></header><div class="issues-preview-body"><div class="issues-preview-view" data-issue-picture><img alt=""></div></div></form>
    </dialog>
    <dialog class="mw-dialog mw-dialog--form" data-issue-dialog aria-labelledby="issue-dialog-title">
      <form method="dialog" class="mw-dialog__shell mw-form"><div class="mw-form__body"><h2 id="issue-dialog-title"></h2><p></p></div>
        <footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" value="cancel">${t("issues.editor.cancel")}</button><button class="mw-btn mw-btn--danger" value="confirm"></button></footer>
      </form>
    </dialog>
  </div>`;
}
