import { documentExtensions } from "@molis-ai/molis-work-contracts/services/material-formats";
import { icon, mountPluginStage, renderBadge, renderButton, renderMenuItem, renderPageHead, renderSelectionBar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PAGES_COMMENT_ICON } from "../ui.js";
import type { PagesImportFile } from "../action-schema.js";
import { openDocument, readDocuments, save } from "./document.js";
import { renderLeaveDialog } from "./leaving.js";
import { readFileAsDataUrl, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { firstCharacters, required, statusOf } from "./dom.js";
import { closeCreate, closeMore, closeMove } from "./context.js";
import { noteFailure } from "./notes.js";
import { renderTemplateDialogs } from "./templates.js";
import { renderVersionDiffDialog, renderWordDialog } from "./versions.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

export function renderPagesComments(): string {
  const assistant = uiText("pages.comments.assistant");
  return `<section class="pages-comments" data-pages-comments aria-label="${uiText("pages.comments.label")}">
    <div class="pages-comment-context">
      <header>
        <div class="pages-comment-document">${icon("note")}<h2 data-comment-title>${uiText("pages.comments.pick-doc")}</h2></div>
        <div class="pages-comment-tabs"><div class="mw-toggle-group" data-view-switch data-slot="toggle-group" role="group" aria-label="${uiText("pages.directory.view-comments")}">
          <button type="button" data-comment-mode="comments" aria-pressed="true" aria-controls="pages-discussion">${uiText("pages.comments.comments")}</button>
          <button type="button" data-comment-mode="notes" aria-pressed="false" aria-controls="pages-notes">${uiText("pages.comments.notes")}</button>
        </div><div data-comment-quick></div></div>
      </header>
      <div id="pages-discussion" data-comment-discussion>
        <div data-comment-start hidden>
          <div class="pages-comment-empty">
            ${icon(PAGES_COMMENT_ICON)}<strong>${uiText("pages.comments.empty")}</strong>
            <p>${uiText("pages.comments.hint")}</p>
          </div>
          <details data-comment-picker hidden>
            <summary>${uiText("pages.comments.threads")} <span class="mw-num" data-comment-count></span>${icon("chevron-down")}</summary>
            <nav data-comment-threads aria-label="${uiText("pages.comments.threads")}"></nav>
          </details>
          ${renderButton({ label: uiText.text("pages.comments.new-whole"), variant: "ghost", size: "sm", iconOnly: true, icon: "plus", attrs: { "data-comment-new": "", title: uiText.text("pages.comments.new-whole") } })}
        </div>
        <figure data-comment-anchor hidden>
          <blockquote data-comment-quote></blockquote>
          <figcaption><span data-comment-detached hidden>${uiText("pages.comments.detached")}</span>
            ${renderButton({ label: uiText.text("pages.comments.locate"), variant: "link", icon: "target", attrs: { "data-comment-locate": "", hidden: true } })}
          </figcaption>
        </figure>
        <div class="pages-comment-messages" data-comment-messages aria-live="polite"></div>
        <p data-comment-run role="status"></p>
      </div>
      <div id="pages-notes" data-comment-notes hidden></div>
      <p data-comment-scope hidden>${uiText("pages.comments.scope-note")}</p>
      <label data-comment-unsaved hidden><input type="checkbox" form="pages-reply" data-comment-include-draft>${uiText("pages.comments.include-draft")}</label>
    </div>
    <div class="pages-comment-failure" hidden data-comment-failure>
      <div data-comment-error role="alert"></div>
      <button type="button" class="mw-btn mw-btn--link" data-comment-reload hidden>${uiText("pages.comments.reload")}</button>
    </div>
    <form id="pages-reply" data-comment-form hidden>
      <div class="pages-comment-composer">
        <div data-comment-replying hidden><strong>${uiText("pages.comments.reply")}</strong><span data-comment-preview></span>
          ${renderButton({ label: uiText.text("pages.comments.reply-cancel"), icon: "x", iconOnly: true, variant: "ghost",
            attrs: { "data-comment-reply": "", title: uiText.text("pages.comments.reply-cancel") } })}
        </div>
        <textarea data-plain-field data-fit data-comment-draft rows="2" aria-label="${uiText("pages.comments.write")}" placeholder="${uiText("pages.comments.write-placeholder")}"></textarea>
        <footer>
          <button class="mw-btn mw-btn--link" type="button" data-comment-ai aria-pressed="false"
            aria-label="@${assistant}" title="@${assistant}">@<span>${assistant}</span></button>
          <span data-comment-shortcut>${uiText("pages.comments.send-hint")}</span>
          <button class="mw-btn mw-btn--primary mw-btn--icon-only mw-btn--sm" type="submit" data-comment-send disabled
            aria-keyshortcuts="Meta+Enter Control+Enter" aria-label="${uiText("pages.comments.send")}">${icon("send")}</button>
        </footer>
      </div>
    </form>
  </section>`;
}

export function mountPagesWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("pages.directory.name"),
    dataset: "pages",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-pages="directory">
      ${renderPageHead({ title: uiText.text("pages.directory.name"), className: "pages-head", search: { label: uiText.text("pages.list.search"), attrs: { "data-pages-search": "" } },
        actions: `<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-context-new="document" data-craft-tip aria-haspopup="dialog" aria-label="${uiText("pages.action.new-from-sentence")}">${icon("sparkles")}</button>
        <div class="pages-create">
          <button class="mw-btn mw-btn--primary" type="button" data-pages-new data-craft-tip aria-label="${uiText("pages.action.new-doc")}">${icon("plus")}<span>${uiText("pages.action.new-doc")}</span></button>
          <button class="mw-btn mw-btn--primary pages-create-more" type="button" data-pages-create-more data-craft-tip aria-expanded="false" aria-haspopup="true" aria-label="${uiText("pages.action.more-new")}">${icon("chevron-down")}</button>
          <div class="mw-menu pages-create-menu" data-pages-create-menu hidden>
            <button class="mw-menu__item" type="button" data-pages-new-blank>${icon("note")}${uiText("pages.action.new-blank")}</button>
            <button class="mw-menu__item" type="button" data-pages-templates>${icon("library")}${uiText("pages.action.from-template")}</button>
            <button class="mw-menu__item" type="button" data-pages-team-control data-pages-join hidden>${icon("link")}${uiText("pages.realtime.join")}</button>
            <button class="mw-menu__item" type="button" data-pages-new-folder>${icon("folder")}${uiText("pages.folder.new")}</button>
          </div>
        </div>`,
        more: { id: "pages-page-more", help: true, items: renderMenuItem({ label: uiText.text("pages.import.open"), iconName: "upload", attrs: { "data-pages-import": "" } }) } })}
      <div class="mw-empty" data-pages-empty hidden>
        <span class="mw-empty__mark">${icon("note")}</span>
        <strong>${uiText("pages.list.empty")}</strong>
        <p>${uiText("pages.list.empty-hint")}</p>
        <p data-placement-target></p>
        <div class="mw-empty__actions">
          <button class="mw-btn mw-btn--secondary" type="button" data-pages-templates>${icon("library")}<span>${uiText("pages.action.from-template")}</span></button>
          <button class="mw-btn mw-btn--secondary" type="button" data-pages-import>${icon("upload")}<span>${uiText("pages.import.existing")}</span></button>
        </div>
      </div>
      <p class="mw-placement-line" data-placement-target></p>
      <p class="pages-search-empty" data-pages-search-empty hidden>${uiText("pages.list.no-match")}</p>
      <div data-pages-rows role="treegrid" aria-multiselectable="true" aria-label="${uiText("pages.doc.name")}"></div>
      <p class="pages-note is-error" data-pages-list-note role="alert" hidden></p>
      ${renderSelectionBar({ count: "", label: uiText.text("pages.list.picked-label"), clearLabel: uiText.text("pages.list.clear"), hidden: true, attrs: { "data-pages-selection": "" },
        actions: [
          renderButton({ label: uiText.text("pages.folder.move"), icon: "folder", variant: "ghost", size: "sm", attrs: { "data-pages-move-picked": "", "aria-haspopup": "true", "aria-expanded": "false" } }),
          renderButton({ label: uiText.text("pages.star.add"), icon: "star", variant: "ghost", size: "sm", attrs: { "data-pages-star-picked": "" } }),
          renderButton({ label: uiText.text("pages.action.delete"), icon: "trash", variant: "ghost", size: "sm", attrs: { "data-pages-delete-picked": "" } }),
        ].join("") })}
    </div>
    <div class="plugin-stage-workspace" data-pages-stage-workspace data-floating-stage hidden>
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-pages-back data-craft-tip aria-label="${uiText("pages.doc.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about">
          <h1 data-pages-editor-title>${uiText("pages.doc.name")}</h1>
          <span data-pages-editor-status role="status" aria-live="polite"></span>
          <span data-pages-is-template hidden>${renderBadge({ label: uiText.text("pages.template.badge") })}</span>
          <span data-placement-slot data-placement-saved="off"></span>
        </div>
        <div class="pages-editor-tools">
          <button class="mw-btn mw-btn--ghost" type="button" data-pages-promote data-pages-artifact-bar data-craft-tip="${uiText("pages.version.save-hint")}">${uiText("pages.version.save")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-compare-versions hidden data-craft-tip aria-label="${uiText("pages.version.compare")}">${icon("git-compare")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-comments-open data-craft-tip aria-label="${uiText("pages.comments.label")}">${icon(PAGES_COMMENT_ICON)}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-star-editor data-craft-tip aria-label="${uiText("pages.star.add")}">${icon("star")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-pages-more data-craft-tip aria-expanded="false" aria-haspopup="true" aria-label="${uiText("pages.action.more")}">${icon("more")}</button>
          <div class="mw-menu pages-more-menu" data-pages-more-menu hidden>
            <label class="pages-more-field" data-pages-team-control hidden>${uiText("pages.realtime.id")}
              <input class="mw-input" data-pages-share-id readonly>
            </label>
            <div data-pages-goal-field hidden>
              <label class="pages-more-field">${uiText("pages.goal.attach")}
                <select class="mw-select pages-folder-select" data-pages-goal aria-label="${uiText("pages.goal.attach")}"></select>
              </label>
              <button class="mw-menu__item" type="button" data-pages-goals-retry hidden>${uiText("pages.goal.retry")}</button>
              <hr>
            </div>
            <button class="mw-menu__item" type="button" data-pages-extract>${icon("sparkles")}${uiText("pages.action.extract")}</button>
            <button class="mw-menu__item" type="button" data-pages-promote>${icon("upload")}${uiText("pages.version.save")}</button>
            <button class="mw-menu__item" type="button" data-pages-save-template>${icon("library")}${uiText("pages.template.save")}</button>
            <hr>
            <button class="mw-menu__item" type="button" data-pages-word>${icon("download")}${uiText("pages.export.word")}</button>
            <button class="mw-menu__item" type="button" data-pages-export="md">${icon("download")}${uiText("pages.export.markdown")}</button>
            <button class="mw-menu__item" type="button" data-pages-export="html">${icon("download")}${uiText("pages.export.html")}</button>
            <button class="mw-menu__item" type="button" data-pages-print>${icon("download")}${uiText("pages.export.print")}</button>
            <hr>
            <button class="mw-menu__item mw-menu__item--danger" type="button" data-pages-delete data-stage-danger>${icon("trash")}${uiText("pages.action.delete")}</button>
          </div>
        </div>
        <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-stage-discard-new>${uiText("pages.action.discard-new")}</button>
      </div>
      <div class="pages-workspace" data-pages-pane="editor" data-draft-kept>
        <textarea class="pages-title" rows="1" data-fit data-pages-title data-plain-field data-draft-kept autocomplete="off" aria-label="${uiText("pages.editor.title")}" placeholder="${uiText("pages.doc.untitled")}"></textarea>
        <div class="pages-editor-host" data-pages-editor data-draft-kept></div>
      </div>
      <p class="pages-note" data-pages-note role="status" hidden></p>
    </div>
    ${renderVersionDiffDialog()}
    ${renderWordDialog()}
    <dialog class="mw-dialog mw-dialog--form creative-confirm" data-pages-confirm>
      <form class="mw-form" method="dialog">
        <div class="mw-form__body"><p data-confirm-text></p><div class="mw-field__error" role="alert" hidden></div></div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" value="cancel" autofocus>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("pages.action.delete")}</button>
        </div>
      </form>
    </dialog>
    ${renderLeaveDialog()}
    <dialog class="mw-dialog mw-dialog--form creative-confirm" data-pages-name aria-labelledby="pages-name-label">
      <form class="mw-form" method="dialog">
        <div class="mw-form__body">
          <p id="pages-name-label" data-name-label></p>
          <textarea class="mw-input" rows="1" data-fit data-name-input autocomplete="off" aria-labelledby="pages-name-label"></textarea>
          <div class="mw-field__error" data-name-error role="alert" hidden></div>
        </div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="button" data-name-cancel>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--primary" value="ok" data-name-ok>${uiText("pages.action.ok")}</button>
        </div>
      </form>
    </dialog>
    <div class="mw-menu pages-move-menu" data-pages-move-menu hidden role="menu"></div>
    <dialog class="mw-dialog mw-dialog--form pages-import-dialog" data-pages-import-dialog aria-labelledby="pages-import-title">
      <div class="mw-form pages-import-content">
        <header class="mw-form__header"><div><h2 id="pages-import-title">${uiText("pages.import.title")}</h2><p>${uiText("pages.import.lead")}</p></div></header>
        <div class="mw-form__body pages-import-fields">
          <label class="pages-import-field">${uiText("pages.import.from")}
            <select class="mw-select" data-pages-import-source>
              <option value="notion">Notion</option>
              <option value="feishu">${uiText("pages.import.feishu")}</option>
              <option value="other">${uiText("pages.import.other")}</option>
            </select>
          </label>
          <p class="pages-import-help" data-pages-import-help></p>
          <label class="pages-import-drop" data-pages-import-drop>
            ${icon("upload")}<strong>${uiText("pages.import.choose")}</strong>
            <span>ZIP · DOCX · Markdown · HTML · TXT · CSV</span>
            <small>${uiText("pages.import.limits")}</small>
            <input type="file" data-pages-import-files multiple accept="${documentExtensions.join(",")}" aria-label="${uiText("pages.import.files-label")}">
          </label>
          <p class="pages-import-limit">${uiText("pages.import.not-imported")}</p>
          <p class="pages-import-status" data-pages-import-status role="status" aria-live="polite"></p>
          <p class="pages-import-status is-error" data-pages-import-latest role="status"></p>
          <div data-pages-import-preview hidden>
            <div class="pages-import-options">
              <label class="mw-check-row"><input type="checkbox" data-pages-import-all checked> ${uiText("pages.import.all")}</label>
              <label class="pages-import-field">${uiText("pages.import.to")}<select class="mw-select" data-pages-import-folder aria-label="${uiText("pages.import.to")}"></select></label>
            </div>
            <ul class="pages-import-warnings" data-pages-import-warnings></ul>
            <div class="pages-import-documents" data-pages-import-documents></div>
          </div>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="button" data-pages-import-close>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-pages-import-submit disabled>${uiText("pages.import.submit")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-pages-import-open hidden>${uiText("pages.import.open-doc")}</button>
        </footer>
      </div>
    </dialog>
    ${renderTemplateDialogs()}
  ` });
}

interface ImportDocument { readonly key: string; readonly title: string; readonly name: string; readonly body: unknown; readonly warnings?: readonly string[] }
interface ImportPreview { readonly warnings?: readonly string[]; readonly documents?: readonly ImportDocument[] }

/** The text of an imported body, for the plain-text preview. */
function importText(node: unknown): string {
  const { type, text, content } = (node ?? {}) as { type?: string; text?: string; content?: unknown[] };
  if (type === "text") return text || "";
  if (type === "hard_break") return "\n";
  const inline = type === "paragraph" || type === "heading" || type === "code_block";
  return (content || []).map(importText).join(inline ? "" : type === "table_row" ? "\t" : "\n");
}

function appendImportWarnings(container: HTMLElement, warnings: readonly string[] | undefined) {
  container.replaceChildren();
  for (const warning of warnings || []) {
    const li = document.createElement("li"); li.textContent = warning; container.append(li);
  }
  container.hidden = !container.childElementCount;
}

const readImportFile = async (_page: PagesPage, file: File): Promise<PagesImportFile> => {
  try {
    const url = await readFileAsDataUrl(file);
    return { name: file.name, data: url.split(",")[1] || "" };
  } catch {
    throw new Error(uiText.text("pages.import.read-failed"));
  }
};

/** The import dialog: choose files, preview what they become, pick which to bring in and where. */
export function bindImport(page: PagesPage) {
  const { bench, host } = page, state = page.importing;
  const dialog = required<HTMLDialogElement>(bench, "[data-pages-import-dialog]");
  const part = <T extends HTMLElement = HTMLElement>(name: string) => required<T>(dialog, `[data-pages-import-${name}]`);
  const filesInput = part<HTMLInputElement>("files"), source = part<HTMLSelectElement>("source"), folder = part<HTMLSelectElement>("folder"), preview = part("preview"), documents = part("documents");
  const status = part("status"), submit = part<HTMLButtonElement>("submit"), open = part<HTMLButtonElement>("open"), close = part<HTMLButtonElement>("close");
  const all = part<HTMLInputElement>("all"), drop = part("drop");
  const base = () => host.pluginRoute("/pages/import");
  const sameProject = () => host.projectId() === state.project && base() === state.base;
  const current = () => sameProject() && !page.lifetime?.signal?.aborted;
  const latest = part("latest"), previews: Array<() => void> = [];
  let retry = false, offline = false;
  const message = (text: string, error = false) => {
    status.textContent = text;
    status.classList.toggle("is-error", error);
  };
  const showFailure = (error: unknown, fallback = uiText.text("pages.import.failed")) => {
    status.classList.add("is-error");
    molisWorkRequest.show(status, error, fallback);
  };
  const help = () => {
    part("help").textContent = source.value === "notion" ? uiText.text("pages.import.help-notion") : source.value === "feishu" ? uiText.text("pages.import.help-feishu") : uiText.text("pages.import.help-other");
  };
  const checks = () => [...documents.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
  const sync = () => {
    const boxes = checks();
    const count = boxes.filter((input) => input.checked).length;
    const locked = state.busy || Boolean(state.submission) || state.finished.length > 0;
    [filesInput, source, folder, all, ...boxes].forEach((input) => { input.disabled = locked; });
    all.checked = boxes.length > 0 && count === boxes.length;
    all.indeterminate = count > 0 && count < boxes.length;
    submit.disabled = state.busy || state.blocked || count === 0 || state.finished.length > 0;
    submit.hidden = state.finished.length > 0;
    submit.textContent = state.busy ? uiText.text("pages.import.processing") : count ? uiText.text("pages.import.submit-count", { count }) : uiText.text("pages.import.submit");
    open.hidden = state.finished.length === 0;
    open.disabled = state.busy;
    open.textContent = retry ? uiText.text("pages.import.retry-open") : uiText.text("pages.import.open-doc");
    close.disabled = state.busy;
    close.textContent = state.finished.length || state.blocked ? uiText.text("pages.import.close") : uiText.text("pages.action.cancel");
    dialog.setAttribute("aria-busy", String(state.busy));
  };
  const request = async <T>(path: string, body: Record<string, unknown>) => {
    if (!sameProject()) throw new Error(uiText.text("pages.import.project-changed"));
    return molisWorkRequest<T>(state.base + path, { method: "POST", body, key: typeof body.request_id === "string" ? body.request_id : undefined, fallback: uiText.text("pages.import.failed") });
  };
  const showPreview = (payload: ImportPreview) => {
    documents.replaceChildren();
    appendImportWarnings(part("warnings"), payload.warnings);
    for (const doc of payload.documents || []) {
      const card = document.createElement("section"); card.className = "pages-import-document";
      const label = document.createElement("label");
      const check = document.createElement("input"); check.type = "checkbox"; check.checked = true; check.value = doc.key;
      const title = document.createElement("strong"); title.textContent = doc.title || uiText.text("pages.doc.untitled");
      label.append(check, title); card.append(label);
      const origin = document.createElement("small"); origin.textContent = doc.name; card.append(origin);
      const warnings = document.createElement("ul"); warnings.className = "pages-import-warnings";
      appendImportWarnings(warnings, doc.warnings); card.append(warnings);
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      const content = document.createElement("div"); content.className = "pages-import-body";
      // Plain text preview never inserts source HTML or follows imported links.
      const text = importText(doc.body), excerpt = firstCharacters(text, 4000);
      const update = () => {
        const full = offline && check.checked && current();
        summary.textContent = full ? uiText.text("pages.import.preview-imported") : uiText.text("pages.import.preview-body");
        content.textContent = full && details.open ? text : excerpt + (excerpt.length < text.length ? "…" : "");
      };
      previews.push(update); details.addEventListener("toggle", update); update();
      details.append(summary, content); card.append(details); documents.append(card);
    }
    preview.hidden = false;
    message(uiText.text("pages.import.parsed"));
  };
  const prepare = async (files: File[]) => {
    if (state.busy || state.submission || state.finished.length || !files.length) return;
    state.busy = true; state.files = []; previews.length = 0; documents.replaceChildren(); preview.hidden = true;
    message(uiText.text("pages.import.reading")); sync();
    try {
      if (files.reduce((size, file) => size + file.size, 0) > 10 * 1024 * 1024) {
        throw new Error(uiText.text("pages.import.too-many"));
      }
      const parsed = [];
      for (const file of files) parsed.push(await readImportFile(page, file));
      const payload = await request<ImportPreview>("/preview", { files: parsed });
      state.files = parsed;
      showPreview(payload);
    } catch (error) { showFailure(error); }
    finally { state.busy = false; filesInput.value = ""; sync(); }
  };
  const openDialog = async () => {
    closeCreate(page); closeMore(page); closeMove(page);
    // A failed save must leave the current page and its editor intact.
    if (page.sel) { clearTimeout(page.saveTimer); await save(page); page.saveTimer = 0; }
    if (!state.submission || state.blocked || state.finished.length || !sameProject()) {
      state.project = host.projectId(); state.base = base(); state.files = []; state.submission = null; state.finished = []; state.blocked = false;
      retry = offline = false; latest.textContent = ""; previews.length = 0;
      filesInput.value = ""; documents.replaceChildren(); preview.hidden = true; message("");
      folder.replaceChildren();
      for (const entry of [{ id: "", title: uiText.text("pages.folder.unfiled") }, ...page.folders]) {
        const option = document.createElement("option"); option.value = entry.id; option.textContent = entry.title || uiText.text("pages.folder.untitled"); folder.append(option);
      }
    }
    help(); sync(); dialog.showModal();
  };
  bench.querySelectorAll("[data-pages-import]").forEach((button) => button.addEventListener("click", () => {
    void openDialog().catch((error) => noteFailure(page, error, uiText.text("pages.error.save")));
  }));
  source.addEventListener("change", help);
  filesInput.addEventListener("change", () => { void prepare([...(filesInput.files ?? [])]); });
  all.addEventListener("change", () => { checks().forEach((input) => { input.checked = all.checked; }); sync(); });
  documents.addEventListener("change", sync);
  drop.addEventListener("dragover", (event) => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
  window.molisDropZone?.(drop, (on) => drop.classList.toggle("is-dragover", on), undefined, uiText.text("pages.import.drop-refused"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault(); event.stopPropagation();
    if (event.dataTransfer) void prepare([...event.dataTransfer.files]);
  });
  dialog.addEventListener("cancel", (event) => { if (state.busy) event.preventDefault(); });
  close.addEventListener("click", () => { if (!state.busy) dialog.close(); });
  // The receipt names the first document. Its body may already have changed or disappeared.
  const imported = () => page.records.find(record => record.id === state.finished[0]?.id);
  const refreshImported = async (ids: readonly string[]) => {
    let failure: unknown;
    try { await readDocuments(page, ids); }
    catch (error) { failure = error; }
    if (page.lifetime?.signal?.aborted) return;
    const code = statusOf(failure);
    offline = sameProject() && (code === 0 || (code !== undefined && code >= 500));
    for (const update of previews) update();
    if (!sameProject()) { latest.textContent = uiText.text("pages.import.project-changed"); return; }
    retry = Boolean(failure) || !imported();
    if (!failure) {
      latest.textContent = retry ? uiText.text("pages.error.not-found") : "";
    } else {
      latest.textContent = uiText.text("pages.import.read-current-failed");
      const cause = document.createElement("span");
      molisWorkRequest.show(cause, failure, uiText.text("pages.error.request"));
      latest.append(" ", cause);
    }
  };
  submit.addEventListener("click", async () => {
    if (state.busy || state.blocked || state.finished.length) return;
    const keys = checks().filter((input) => input.checked).map((input) => input.value);
    if (!keys.length) return;
    state.busy = true;
    state.submission ||= { files: state.files, selected_keys: keys, folder_id: folder.value, request_id: crypto.randomUUID() };
    message(uiText.text("pages.import.importing")); sync();
    try {
      const payload = await request<{ documents?: PagesPage["importing"]["finished"] }>("", state.submission);
      state.finished = payload.documents || [];
      if (page.lifetime?.signal?.aborted) return;
      if (!sameProject()) { message(uiText.text("pages.import.project-changed"), true); return; }
      const receipt = uiText.text("pages.import.imported-count", { count: state.finished.length });
      message(receipt);
      const only = state.finished.length === 1 ? state.finished[0] : undefined;
      window.dispatchEvent(new CustomEvent("molis:placement-result", { detail: { verb: "imported", title: "", note: receipt,
        ...(only && only.id ? { object: { kind: "pages_document", id: only.id } } : {}) } }));
      page.query = ""; if (page.searchInput) page.searchInput.value = "";
      // Keep the successful receipt visible even if refreshing the library fails.
      await refreshImported(state.finished.map(document => document.id));
    } catch (error) {
      const code = statusOf(error);
      if (code !== undefined && [400, 404, 413].includes(code)) state.submission = null;
      state.blocked = code === 409;
      showFailure(error);
      if (!state.blocked && !stepOf(error)) status.append(" " + uiText.text("pages.import.retry-hint"));
    } finally { state.busy = false; sync(); }
  });
  open.addEventListener("click", async () => {
    const target = state.finished[0];
    if (state.busy || !target || page.lifetime?.signal?.aborted) return;
    if (!sameProject()) { latest.textContent = uiText.text("pages.import.project-changed"); return; }
    const selection = page.selectionSeq;
    state.busy = true; sync();
    try {
      if (retry || !imported()) await refreshImported([target.id]);
      if (retry || !current() || selection !== page.selectionSeq) return;
      const record = imported();
      if (await openDocument(page, record, () => current() && imported() === record)) dialog.close();
    } catch (error) {
      if (current()) molisWorkRequest.show(latest, error, uiText.text("pages.error.open"));
    } finally { state.busy = false; sync(); }
  });
}
