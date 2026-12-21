import { icon, mountPluginStage, renderButton, renderSelectionBar } from "@molis-ai/molis-work-plugin-sdk/ui";

const t = globalThis.t;

/** The search box grows with a long question, so it is a textarea; like any search field, what is in it is not unsaved work (`data-draft-kept`). */
export function mountCogniaWorkbench(root: HTMLElement): void {
  const tool = (key: string, action: string, glyph: Parameters<typeof icon>[0], create = false) =>
    `<button type="button" class="mw-btn mw-btn--ghost${create ? " tree-create" : ""}" data-cognia-action="${action}">${icon(glyph)}<span>${t(key)}</span></button>`;
  const item = (key: string, action: string, glyph: Parameters<typeof icon>[0], extra = "") =>
    `<button type="button" class="mw-btn mw-btn--ghost" data-cognia-action="${action}" ${extra}>${icon(glyph)}<span>${t(key)}</span></button>`;
  mountPluginStage(root, { label: "Cognia", dataset: "cognia", body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree cognia-list" data-cognia="directory">
      <header class="plugin-stage-chrome">${tool("cognia.action.import", "import", "upload", true)}${tool("cognia.action.add", "add", "plus")}</header>
      <div class="cognia-find" data-cognia-find hidden>
        <label class="cognia-search">${icon("search")}<textarea class="mw-input" rows="1" data-fit data-draft-kept data-cognia-search spellcheck="false" aria-label="${t("cognia.search.label")}" placeholder="${t("cognia.search.placeholder")}"></textarea></label>
        <div class="cognia-filters"><select class="mw-select" data-cognia-domain aria-label="${t("cognia.field.domain")}"><option value="">${t("cognia.filter.all-domains")}</option></select><select class="mw-select" data-cognia-source aria-label="${t("cognia.field.source")}"><option value="">${t("cognia.filter.all-sources")}</option></select>${
          renderButton({ label: t.text("cognia.manage.title"), icon: "settings", iconOnly: true, variant: "ghost", attrs: { "data-cognia-action": "manage", title: t.text("cognia.manage.title") } })}</div>
      </div>
      <div data-cognia-ask-slot></div>
      <div data-cognia-drafts></div>
      <div class="cognia-rows" data-cognia-rows role="listbox" aria-multiselectable="true" aria-label="${t("cognia.list.label")}" hidden></div>
      <button type="button" class="mw-btn mw-btn--ghost cognia-more" data-cognia-action="more" hidden>${t("cognia.list.more")}</button>
      <div data-cognia-empty><p class="mw-loading cognia-loading">${t("cognia.list.loading")}</p></div>
      ${renderSelectionBar({ count: "", label: t.text("cognia.selection.label"), clearLabel: t.text("cognia.selection.clear"), hidden: true,
        actions: renderButton({ label: t.text("cognia.action.synthesize"), icon: "sparkles", variant: "ghost", size: "sm", attrs: { "data-cognia-action": "synthesize" } })
          + renderButton({ label: t.text("cognia.action.remove-picked"), icon: "trash", variant: "ghost", size: "sm", attrs: { "data-cognia-action": "remove-picked" } }) })}
    </div>
    <section class="plugin-stage-workspace cognia-workspace" data-cognia-workspace hidden>
      <header class="plugin-stage-detail-bar">
        <button type="button" class="plugin-stage-back" data-cognia-action="back" aria-label="${t("cognia.reading.back")}" title="${t("cognia.reading.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about"><h1 data-cognia-heading tabindex="-1">${t("cognia.reading.heading")}</h1><span data-placement-slot data-placement-saved="off"></span></div>
        <div class="cognia-bar-set" data-cognia-bar="material" hidden>
          <button type="button" class="mw-btn mw-btn--secondary" data-cognia-action="edit-material">${t("cognia.action.edit")}</button>
          <details class="plugin-stage-more" data-cognia-more>
            <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${t("cognia.action.more")}" title="${t("cognia.action.more")}">${icon("more")}</summary>
            <div class="plugin-stage-more-actions">${item("cognia.action.synthesize", "synthesize-current", "sparkles")}<a class="mw-btn mw-btn--ghost" data-cognia-download>${icon("download")}<span>${t("cognia.reading.download")}</span></a>${
              item("cognia.reading.view-raw", "raw", "code", 'aria-pressed="false"')}${item("cognia.action.remove", "delete-material", "trash", "data-stage-danger")}</div>
          </details>
        </div>
        <div class="cognia-bar-set" data-cognia-bar="draft" hidden>
          <button type="button" class="mw-btn mw-btn--ghost" data-cognia-action="delete-draft">${t("cognia.draft.remove")}</button>
          <button type="button" class="mw-btn mw-btn--primary" data-cognia-action="save-draft">${t("cognia.draft.save")}</button>
        </div>
        <div class="cognia-bar-set" data-cognia-bar="editor" hidden>
          <button type="button" class="mw-btn mw-btn--ghost" data-cognia-action="back">${t("cognia.dialog.cancel")}</button>
          <button type="submit" class="mw-btn mw-btn--primary" form="cognia-editor" data-cognia-save disabled></button>
        </div>
      </header>
      <div class="cognia-reading" data-cognia-reading></div>
      <form class="cognia-reading cognia-editor" id="cognia-editor" data-cognia-editor hidden></form>
    </section>
    <p class="cognia-notice" role="status" data-cognia-notice hidden></p>
    <form class="mw-popover cognia-synthesis" data-cognia-synthesis role="dialog" aria-label="${t("cognia.action.synthesize")}" hidden></form>
    <input class="cognia-folder" type="file" webkitdirectory multiple data-cognia-folder tabindex="-1" aria-hidden="true" hidden>
    <dialog class="mw-dialog mw-dialog--form cognia-dialog" data-cognia-dialog tabindex="-1" aria-labelledby="cognia-dialog-title"></dialog>
  ` });
}
