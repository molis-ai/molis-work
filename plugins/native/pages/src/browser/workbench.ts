import { documentExtensions } from "@molis-ai/molis-work-contracts/services/material-formats";
import { escapeHtml, icon, mountPluginStage, renderButton, renderSelectionBar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PAGES_COMMENT_ICON } from "../ui.js";
import { TEMPLATE_CARDS } from "../template-cards.js";
import type { PagesImportFile } from "../action-schema.js";
import { openDocument, readDocuments, save } from "./document.js";
import { readFileAsDataUrl, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PagesVersionChoice, PagesVersionDiffResult } from "../operations.js";
import { firstCharacters, required, statusOf, withCursor } from "./dom.js";
import { pageTail } from "./page.js";
import { closeCreate, closeMore, closeMove } from "./context.js";
import { noteFailure } from "./notes.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

export function renderPagesComments(): string {
  return `<section class="pages-comments" data-pages-comments aria-label="${uiText("pages.comments.label")}">
    <div class="pages-comment-context">
      <header>
        <div class="pages-comment-document">${icon("note")}<h2 data-comment-title>${uiText("pages.comments.pick-doc")}</h2></div>
        <div class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${uiText("pages.directory.view-comments")}">
          <button type="button" data-comment-mode="comments" aria-pressed="true" aria-controls="pages-discussion">${uiText("pages.comments.comments")}</button>
          <button type="button" data-comment-mode="notes" aria-pressed="false" aria-controls="pages-notes">${uiText("pages.comments.notes")}</button>
        </div>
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
          ${renderButton({ label: uiText.text("pages.comments.new-whole"), variant: "link", icon: "plus", attrs: { "data-comment-new": "" } })}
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
          <button class="mw-btn mw-btn--link" type="button" data-comment-ai aria-pressed="false">@${uiText("pages.comments.assistant")}</button>
          <span data-comment-shortcut>${uiText("pages.comments.send-hint")}</span>
          <button class="mw-btn mw-btn--primary mw-btn--icon-only" type="submit" data-comment-send disabled
            aria-keyshortcuts="Meta+Enter Control+Enter" aria-label="${uiText("pages.comments.send")}">${icon("send")}</button>
        </footer>
      </div>
    </form>
  </section>`;
}

function renderVersionDiffDialog(): string {
  return `<dialog class="mw-dialog mw-dialog--form pages-version-diff" data-pages-version-diff aria-labelledby="pages-version-diff-title">
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><h2 id="pages-version-diff-title">${uiText("pages.version.compare")}</h2></header>
        <div class="mw-form__body">
          <div class="pages-version-pickers">
            <label>${uiText("pages.version.before")} <select class="mw-select" data-pages-version-before></select></label>
            <label>${uiText("pages.version.after")} <select class="mw-select" data-pages-version-after></select></label>
          </div>
          <button class="mw-btn mw-btn--ghost" type="button" data-pages-version-more hidden>${uiText("pages.version.more")}</button>
          <p data-pages-version-status role="status"></p>
          <div data-pages-version-result></div>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="submit">${uiText("pages.version.close")}</button>
        </footer>
      </form>
    </dialog>`;
}

export function mountPagesWorkbench(root: HTMLElement): void {
  const templates = Object.entries(TEMPLATE_CARDS).map(([id, item]) =>
    `<button class="mw-btn mw-btn--ghost pages-template-item" type="button" data-pages-template="${escapeHtml(id)}">
      <span class="pages-template-mark">${icon(item.icon)}</span>
      <span><strong>${globalThis.say(item.title)}</strong><em>${globalThis.say(item.summary)}</em></span>
    </button>`
  ).join("");
  mountPluginStage(root, {
    label: "Pages",
    dataset: "pages",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-pages="directory">
      <header class="plugin-stage-chrome pages-stage-chrome">
        <div class="pages-create">
          <button class="mw-btn mw-btn--ghost tree-create" type="button" data-pages-new data-craft-tip aria-label="${uiText("pages.action.new-doc")}">${icon("plus")}<span>${uiText("pages.action.new-doc")}</span></button>
          <button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-context-new="document" data-craft-tip aria-haspopup="dialog" aria-label="${uiText("pages.action.new-from-sentence")}">${icon("sparkles")}</button>
          <button class="mw-btn mw-btn--ghost pages-create-more" type="button" data-pages-create-more data-craft-tip aria-expanded="false" aria-haspopup="true" aria-label="${uiText("pages.action.more-new")}">${icon("chevron-down")}</button>
          <div class="mw-menu pages-create-menu" data-pages-create-menu hidden>
            <button class="mw-menu__item" type="button" data-pages-templates>${icon("library")}${uiText("pages.action.from-template")}</button>
            <button class="mw-menu__item" type="button" data-pages-team-control data-pages-join hidden>${icon("link")}${uiText("pages.realtime.join")}</button>
            <button class="mw-menu__item" type="button" data-pages-new-folder>${icon("folder")}${uiText("pages.folder.new")}</button>
          </div>
        </div>
        <button class="mw-btn mw-btn--ghost pages-import-trigger" type="button" data-pages-import data-craft-tip aria-label="${uiText("pages.import.open")}">${icon("upload")}<span>${uiText("pages.import.open")}</span></button>
      </header>
      <label class="pages-search mw-input-group">
        ${icon("search")}
        <input class="mw-input" data-pages-search type="search" autocomplete="off" placeholder="${uiText("pages.list.search")}" aria-label="${uiText("pages.list.search")}">
      </label>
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
      <p class="pages-placement-line" data-placement-target></p>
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
            <label class="pages-more-field">${uiText("pages.goal.attach")}
              <select class="mw-select pages-folder-select" data-pages-goal aria-label="${uiText("pages.goal.attach")}"></select>
            </label>
            <hr>
            <button class="mw-menu__item" type="button" data-pages-extract>${icon("sparkles")}${uiText("pages.action.extract")}</button>
            <button class="mw-menu__item" type="button" data-pages-promote>${icon("upload")}${uiText("pages.version.save")}</button>
            <hr>
            <button class="mw-menu__item" type="button" data-pages-export="md">${icon("download")}${uiText("pages.export.markdown")}</button>
            <button class="mw-menu__item" type="button" data-pages-export="html">${icon("download")}${uiText("pages.export.html")}</button>
            <button class="mw-menu__item" type="button" data-pages-print>${icon("download")}${uiText("pages.export.print")}</button>
            <hr>
            <button class="mw-menu__item mw-menu__item--danger" type="button" data-pages-delete data-stage-danger>${icon("trash")}${uiText("pages.action.delete")}</button>
          </div>
        </div>
      </div>
      <div class="pages-workspace" data-pages-pane="editor" data-draft-kept>
        <input class="pages-title" data-pages-title data-plain-field data-draft-kept autocomplete="off" placeholder="${uiText("pages.doc.untitled")}">
        <div class="pages-editor-host" data-pages-editor data-draft-kept></div>
      </div>
      <p class="pages-note" data-pages-note role="status" hidden></p>
    </div>
    ${renderVersionDiffDialog()}
    <dialog class="mw-dialog mw-dialog--form creative-confirm" data-pages-confirm>
      <form class="mw-form" method="dialog">
        <div class="mw-form__body"><p data-confirm-text></p><div class="mw-field__error" role="alert" hidden></div></div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" value="cancel" autofocus>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("pages.action.delete")}</button>
        </div>
      </form>
    </dialog>
    <dialog class="mw-dialog mw-dialog--form creative-confirm" data-pages-name aria-labelledby="pages-name-label">
      <form class="mw-form" method="dialog">
        <div class="mw-form__body">
          <p id="pages-name-label" data-name-label></p>
          <input class="mw-input" data-name-input autocomplete="off" aria-labelledby="pages-name-label">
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
    <dialog class="mw-dialog mw-dialog--form pages-template-dialog" data-pages-template-dialog>
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><h2>${uiText("pages.action.from-template")}</h2></header>
        <div class="mw-form__body pages-template-list" data-pages-template-list>${templates}</div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("pages.action.cancel")}</button>
        </div>
      </form>
    </dialog>
  ` });
}

interface ImportDocument { readonly key: string; readonly title: string; readonly name: string; readonly body: unknown; readonly warnings?: readonly string[] }
interface ImportPreview { readonly warnings?: readonly string[]; readonly documents?: readonly ImportDocument[] }

/** The text of an imported body, for the plain-text preview. */
function importText(node: unknown): string {
  const { type, text, content } = (node ?? {}) as { type?: string; text?: string; content?: unknown[] };
  if (type === "text") return text || "";
  return (content || []).map(importText).join(type === "doc" ? "\n" : " ");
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
    close.disabled = state.busy;
    close.textContent = state.finished.length ? uiText.text("pages.import.done") : state.blocked ? uiText.text("pages.import.close") : uiText.text("pages.action.cancel");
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
      const summary = document.createElement("summary"); summary.textContent = uiText.text("pages.import.preview-body");
      const content = document.createElement("div"); content.className = "pages-import-body";
      // Plain text preview never inserts source HTML or follows imported links.
      const text = importText(doc.body), preview = firstCharacters(text, 4000); content.textContent = preview + (preview.length < text.length ? "…" : "");
      details.append(summary, content); card.append(details); documents.append(card);
    }
    preview.hidden = false;
    message(uiText.text("pages.import.parsed"));
  };
  const prepare = async (files: File[]) => {
    if (state.busy || state.submission || state.finished.length || !files.length) return;
    state.busy = true; state.files = []; documents.replaceChildren(); preview.hidden = true;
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
      message(uiText.text("pages.import.imported-count", { count: state.finished.length }));
      const only = state.finished.length === 1 ? state.finished[0] : undefined;
      window.dispatchEvent(new CustomEvent("molis:placement-result", { detail: { verb: "imported", title: "", note: uiText.text("pages.import.receipt-note", { count: state.finished.length }),
        ...(only && only.id ? { object: { kind: "pages_document", id: only.id } } : {}) } }));
      if (sameProject()) {
        page.query = ""; if (page.searchInput) page.searchInput.value = "";
        // Keep the successful receipt visible even if refreshing the library fails.
        await readDocuments(page, state.finished.map(document => document.id)).catch(() => {});
      }
    } catch (error) {
      const code = statusOf(error);
      if (code !== undefined && [400, 404, 413].includes(code)) state.submission = null;
      state.blocked = code === 409;
      showFailure(error);
      if (!state.blocked && !stepOf(error)) status.append(" " + uiText.text("pages.import.retry-hint"));
    } finally { state.busy = false; sync(); }
  });
  open.addEventListener("click", async () => {
    if (!sameProject()) {
      message(uiText.text("pages.import.project-changed"), true); return;
    }
    const imported = state.finished[0];
    if (imported) { try { await openDocument(page, imported); dialog.close(); } catch (error) { showFailure(error, uiText.text("pages.error.save")); } }
  });
}

const changeLabel = {
  equal: "pages.version.equal", modified: "pages.version.modified", added: "pages.version.added", removed: "pages.version.removed",
} as const;

function renderVersionDiff(container: HTMLElement, diff: PagesVersionDiffResult) {
  const doc = container.ownerDocument;
  const fragment = doc.createDocumentFragment();
  const appendText = (parent: Node, tag: string, text: string) => {
    const element = doc.createElement(tag);
    element.textContent = text;
    parent.appendChild(element);
  };
  if (diff.title_changed) {
    const title = doc.createElement("section");
    appendText(title, "h3", uiText.text("pages.version.title-change"));
    appendText(title, "p", uiText.text("pages.version.previous-title", { title: diff.before_title }));
    appendText(title, "p", uiText.text("pages.version.next-title", { title: diff.after_title }));
    fragment.append(title);
  }
  const list = doc.createElement("ul");
  for (const row of diff.paragraphs) {
    const item = doc.createElement("li");
    item.className = "pages-version-block";
    appendText(item, "h3", uiText.text(changeLabel[row.kind]));
    if (row.before_text !== null && row.before_index !== null && row.kind !== "equal") {
      appendText(item, "p", uiText.text("pages.version.previous-block", { index: row.before_index }));
      appendText(item, "pre", row.before_text);
    }
    if (row.after_text !== null && row.after_index !== null) {
      const location = row.kind === "equal" && row.before_index !== null
        ? uiText.text("pages.version.same-block", { before: row.before_index, after: row.after_index })
        : uiText.text("pages.version.next-block", { index: row.after_index });
      appendText(item, "p", location);
      appendText(item, "pre", row.after_text);
    }
    list.append(item);
  }
  fragment.append(list);
  container.replaceChildren(fragment);
}

export function openVersionDiff(page: PagesPage) {
  const sel = page.sel;
  const dialog = page.el<HTMLDialogElement>("[data-pages-version-diff]");
  const before = dialog?.querySelector<HTMLSelectElement>("[data-pages-version-before]");
  const after = dialog?.querySelector<HTMLSelectElement>("[data-pages-version-after]");
  const status = dialog?.querySelector<HTMLElement>("[data-pages-version-status]");
  const result = dialog?.querySelector<HTMLElement>("[data-pages-version-result]");
  const more = dialog?.querySelector<HTMLButtonElement>("[data-pages-version-more]");
  if (!sel || sel.fixed_ordinal < 2 || !dialog || dialog.open || !before || !after || !status || !result || !more) return;
  const projectId = page.host.projectId(), epoch = page.editorEpoch;
  const active = () => dialog.open && page.editorEpoch === epoch && page.host.projectId() === projectId;
  before.replaceChildren(); after.replaceChildren();
  result.replaceChildren(); more.hidden = true;
  let sequence = 0;
  const update = async (signal?: AbortSignal) => {
    const requested = ++sequence;
    const current = () => active() && requested === sequence && !signal?.aborted;
    if (!current()) return;
    result.replaceChildren();
    if (!before.value || !after.value) {
      status.textContent = uiText.text("pages.version.missing");
      return;
    }
    if (before.value === after.value) {
      status.textContent = uiText.text("pages.version.different");
      return;
    }
    status.textContent = uiText.text("pages.version.loading");
    const query = new URLSearchParams({ before: before.value, after: after.value });
    try {
      const diff = await page.api<PagesVersionDiffResult>("GET", pageTail(sel.id, "/versions/diff?" + query), undefined, signal);
      if (!current()) return;
      status.textContent = uiText.text(diff.identical ? "pages.version.identical" : "pages.version.summary", { ...diff.summary });
      renderVersionDiff(result, diff);
    } catch (error) {
      if (current()) {
        molisWorkRequest.show(status, error, statusOf(error) === 404 ? uiText.text("pages.version.missing") : uiText.text("pages.error.request"));
      }
    }
  };
  let cursor: string | null = null, loading = 0;
  const versions = async (append: boolean, signal?: AbortSignal) => {
    if (!active() || signal?.aborted) return;
    const seq = ++loading;
    const current = () => active() && seq === loading && !signal?.aborted;
    let next = append ? cursor : null;
    const values: PagesVersionChoice[] = [];
    const seen = new Set<string>();
    more.disabled = true;
    try {
      // Restore the visible window and both selections by identity, even across a page boundary.
      do {
        const rows: Page<PagesVersionChoice> = await page.api("GET", withCursor(pageTail(sel.id, "/versions"), next), undefined, signal);
        if (!current()) return;
        for (const row of rows.items) {
          if (!seen.has(row.version_uuid)) values.push(row);
          seen.add(row.version_uuid);
        }
        next = rows.next_cursor;
      } while (!append && next !== null && (values.length < before.options.length ||
        (before.value && !seen.has(before.value)) || (after.value && !seen.has(after.value))));
      const left = before.value, right = after.value;
      const initial = !before.options.length;
      if (!append) { before.replaceChildren(); after.replaceChildren(); }
      for (const { version_uuid, ordinal } of values) {
        const option = dialog.ownerDocument.createElement("option");
        option.value = version_uuid;
        option.textContent = uiText.text("pages.version.number", { version: ordinal });
        before.append(option); after.append(option.cloneNode(true));
      }
      // An unavailable selection must not silently become a different version.
      before.value = initial ? (values[1] ?? values[0])?.version_uuid ?? "" : left;
      after.value = initial ? values[0]?.version_uuid ?? "" : right;
      cursor = next;
      more.hidden = cursor === null;
      if (!append || initial) await update(signal);
    } catch (error) {
      if (current()) { molisWorkRequest.show(status, error, uiText.text("pages.error.request")); more.hidden = false; }
    } finally { if (current()) more.disabled = false; }
  };
  more.onclick = () => { void versions(cursor !== null); };
  before.onchange = after.onchange = () => { void update(); };
  const off = page.host.onRefresh?.(({ target, signal }) => {
    if (target?.topics && !target.topics.some(t => t === "self" || t === "view:directory")) return;
    if (target?.subjects && !target.subjects.some(s => s.kind === "pages_document" && s.id === sel.id)) return;
    return versions(false, signal);
  });
  dialog.onclose = () => {
    off?.();
    sequence++;
    loading++;
    result.replaceChildren();
  };
  dialog.dataset.pageId = sel.id;
  dialog.showModal();
  status.textContent = uiText.text("pages.version.loading");
  void versions(false);
}
