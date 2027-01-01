import { objectLink, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { escapeHtml, icon, renderBadge, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { fieldText } from "../whole-characters.js";
import { TEMPLATE_CARDS } from "../template-cards.js";
import type { PagesTemplateChoice, PagesTemplateChoices } from "../templates.js";
import { readAllPages, required } from "./dom.js";
import type { DocumentAnswer } from "./dom.js";
import { beginSelection, createPage, openDocument, persist, placed } from "./document.js";
import { pageTail } from "./page.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

/** The workbench carries an object elsewhere only for a press of the last five seconds, and says nothing when it is later than that. */
const PRESS_HOLDS_MS = 3_500;

export function renderTemplateDialogs(): string {
  return `<dialog class="mw-dialog mw-dialog--form pages-template-dialog" data-pages-template-dialog aria-labelledby="pages-template-title">
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><h2 id="pages-template-title">${uiText("pages.action.from-template")}</h2></header>
        <div class="mw-form__body pages-template-list">
          <p data-pages-template-status role="status"></p>
          <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-pages-template-reload hidden>${uiText("pages.template.reload")}</button>
          <div class="pages-template-groups" data-pages-template-list></div>
        </div>
        <div class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("pages.action.cancel")}</button>
        </div>
      </form>
    </dialog>
    <dialog class="mw-dialog mw-dialog--form pages-template-save" data-pages-template-save aria-labelledby="pages-template-save-title">
      <form class="mw-form" data-template-form>
        <header class="mw-form__header"><div><h2 id="pages-template-save-title">${uiText("pages.template.save")}</h2><p data-template-lead role="status">${uiText("pages.template.save-lead")}</p></div></header>
        <div class="mw-form__body">
          <label class="pages-template-name">${uiText("pages.template.name")} <textarea class="mw-input" rows="1" data-fit data-template-name autocomplete="off" required></textarea></label>
          <div class="mw-field__error" data-template-error role="alert" hidden></div>
        </div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" type="button" data-template-cancel>${uiText("pages.action.cancel")}</button>
          <button class="mw-btn mw-btn--primary" type="submit" data-template-store>${uiText("pages.template.save")}</button>
        </footer>
      </form>
    </dialog>`;
}

const personal = (page: PagesPage) => page.host.projectId() === PERSONAL_SPACE_PROJECT_ID;

/** Every template that can be used here, as it is now. */
async function loadTemplates(page: PagesPage) {
  let unreadable = 0, missing = false;
  const templates = await readAllPages<PagesTemplateChoice>("/templates", async path => {
    const read = await page.api<PagesTemplateChoices>("GET", path);
    ({ unreadable, default_missing: missing } = read);
    return read;
  });
  return { templates, unreadable, missing };
}

/** 「新建文档」: from the person's default template where this space has it, else a blank page. */
export async function newDocument(page: PagesPage, folderId?: string): Promise<void> {
  const press = `new:${folderId ?? ""}`;
  if (page.sending.has(press)) return;
  page.sending.add(press);
  const selection = beginSelection(page), project = page.host.projectId();
  try {
    const { templates, unreadable, missing } = await loadTemplates(page);
    const chosen = templates.find(template => template.is_default);
    const unread = missing && unreadable > 0;
    const warning = unread && !chosen ? uiText.text("pages.template.unreadable-blank") : undefined;
    await createPage(page, { ...(chosen ? { template_id: chosen.id } : {}), folder_id: folderId },
      () => page.host.projectId() === project, { selection, warning });
  } finally { page.sending.delete(press); }
}

// ── Choosing a template ──

const lineOf = (template: PagesTemplateChoice) =>
  [template.ordinal ? uiText.text("pages.version.number", { version: template.ordinal }) : "", template.summary].filter(Boolean).join(" · ");

function templateRow(template: PagesTemplateChoice, mine: boolean): string {
  const id = escapeHtml(template.id), glyph = template.source === "builtin" ? TEMPLATE_CARDS[template.id as keyof typeof TEMPLATE_CARDS].icon : "note";
  const tool = (name: string, label: string, sign: Parameters<typeof icon>[0], more: Record<string, string> = {}) =>
    renderButton({ label, icon: sign, iconOnly: true, variant: "ghost", size: "sm", attrs: { [`data-template-${name}`]: template.id, "data-craft-tip": "", ...more } });
  return `<div class="pages-template-row"${template.is_default ? " data-default" : ""}>
      <button class="mw-btn mw-btn--ghost pages-template-item" type="button" data-pages-template="${id}">
        <span class="pages-template-mark">${icon(glyph)}</span>
        <span><strong>${escapeHtml(template.title)}</strong><em>${escapeHtml(lineOf(template))}</em></span>
        ${template.is_default ? renderBadge({ label: uiText.text("pages.template.default") }) : ""}
      </button>
      <span class="pages-template-tools">
        ${tool("default", uiText.text(template.is_default ? "pages.template.unset-default" : "pages.template.set-default"), "pin", { "aria-pressed": String(template.is_default) })}
        ${mine ? tool("edit", uiText.text("pages.template.edit"), "edit") + tool("publish", uiText.text("pages.template.publish"), "upload") : ""}
      </span>
    </div>`;
}

function drawTemplates(page: PagesPage): void {
  const home = personal(page);
  const of = (source: PagesTemplateChoice["source"]) => page.templates.filter(template => template.source === source);
  const group = (title: string, source: PagesTemplateChoice["source"], none = "", rows = of(source)) => !rows.length && !none ? ""
    : `<section class="pages-template-group" data-source="${source}"><h3>${title}</h3>${rows.map(row => templateRow(row, home && row.source === "saved")).join("") || `<p>${none}</p>`}</section>`;
  required(page.bench, "[data-pages-template-list]").innerHTML = home
    ? group(uiText("pages.template.personal"), "saved", uiText("pages.template.none-personal")) + group(uiText("pages.template.builtin"), "builtin")
    : group(uiText("pages.template.published"), "published", uiText("pages.template.none-published")) + group(uiText("pages.template.here"), "saved")
      + `<p class="pages-template-manage"><a href="${escapeHtml(objectLink(PERSONAL_SPACE_PROJECT_ID, { surface: page.host.pluginId }))}">${uiText("pages.template.manage")}</a></p>`
      + group(uiText("pages.template.builtin"), "builtin");
}

export async function openTemplates(page: PagesPage): Promise<void> {
  const dialog = page.templateDialog;
  if (!dialog || dialog.open) return;
  if (page.templates.length) drawTemplates(page); else required(dialog, "[data-pages-template-list]").replaceChildren();
  say(dialog, page.templates.length ? "" : uiText.text("pages.template.loading"));
  dialog.showModal();
  if (!page.sending.has("default")) await showTemplates(page, dialog);
}

function say(dialog: HTMLDialogElement, text: string): void {
  const status = required(dialog, "[data-pages-template-status]");
  status.textContent = text;
  status.hidden = !text;
  required(dialog, "[data-pages-template-reload]").hidden = true;
}

/** A later list or pin takes precedence over a read already in flight. Retrying a read never sends the setting. */
async function showTemplates(page: PagesPage, dialog: HTMLDialogElement, setting?: string | null): Promise<void> {
  const request = ++page.templateRead, project = page.host.projectId();
  const current = () => request === page.templateRead && project === page.host.projectId() && !page.lifetime?.signal?.aborted;
  let saved = false;
  try {
    if (setting !== undefined) {
      const receipt = await page.api<{ template_key: string | null }>("POST", "/templates/default", { template_key: setting });
      if (!current()) return;
      if (receipt?.template_key !== setting) throw Object.assign(new Error(uiText.text("pages.template.unconfirmed")), { recovery: "check_result" });
      saved = true;
      page.templates = page.templates.map(row => ({ ...row, is_default: row.template_key === receipt.template_key }));
      if (!dialog.open) return;
      drawTemplates(page);
      say(dialog, "");
    }
    const { templates, unreadable } = await loadTemplates(page);
    if (!current() || !dialog.open) return;
    page.templates = templates;
    drawTemplates(page);
    say(dialog, unreadable ? uiText.text("pages.template.unreadable", { count: unreadable }) : "");
  } catch (error) {
    if (!current()) return;
    if (!dialog.open) {
      if (setting !== undefined && !saved) throw error;
      return;
    }
    const status = required(dialog, "[data-pages-template-status]");
    status.hidden = false;
    const reason = saved ? document.createElement("span") : status;
    molisWorkRequest.show(reason, error, uiText.text("pages.error.request"));
    if (saved) {
      status.textContent = uiText.text("pages.template.saved-list-failed");
      status.append(" ", reason);
    }
    required(dialog, "[data-pages-template-reload]").hidden = setting !== undefined && !saved && stepOf(error) !== "check_result";
  }
}

/** The buttons beside a template: true when the click was one of them. */
export async function templateClick(page: PagesPage, hit: (selector: string) => HTMLElement | null): Promise<boolean> {
  if (hit("[data-pages-template-reload]")) {
    const dialog = page.templateDialog;
    if (dialog?.open && !page.sending.has("default") && !required(dialog, "[data-pages-template-reload]").hidden) {
      say(dialog, uiText.text("pages.template.loading"));
      await showTemplates(page, dialog);
    }
    return true;
  }
  const chosen = hit("[data-template-default]");
  if (chosen) {
    const template = page.templates.find(item => item.id === chosen.dataset.templateDefault), dialog = page.templateDialog;
    if (!template || !dialog || page.sending.has("default")) return true;
    page.sending.add("default");
    chosen.setAttribute("aria-busy", "true");
    try {
      await showTemplates(page, dialog, template.is_default ? null : template.template_key);
    } finally { page.sending.delete("default"); chosen.removeAttribute("aria-busy"); }
    if (dialog.open) [...page.els("[data-template-default]")].find(button => button.dataset.templateDefault === template.id)?.focus();
    return true;
  }
  const edit = hit("[data-template-edit]");
  if (edit) {
    page.templateDialog?.close();
    const selection = beginSelection(page), project = page.host.projectId();
    const current = () => project === page.host.projectId() && !page.lifetime?.signal?.aborted;
    const result = await page.api<DocumentAnswer>("GET", pageTail(edit.dataset.templateEdit!)).catch(error => {
      if (current() && selection === page.selectionSeq) throw error;
    });
    if (result && selection === page.selectionSeq) await openDocument(page, result.document, current);
    return true;
  }
  const publish = hit("[data-template-publish]");
  if (publish) {
    // The workbench's own window takes over: which projects, and that it is sent, is the person's to say there.
    page.templateDialog?.close();
    window.dispatchEvent(new CustomEvent("molis:placement-request", { detail: { action: "publish", object: { kind: "pages_document", id: publish.dataset.templatePublish } } }));
    return true;
  }
  return false;
}

// ── Keeping a document as one ──


/** Save a copy of the document body as a template in My Workbench within the current space. */
export function openSaveTemplate(page: PagesPage): void {
  const sel = page.sel, dialog = page.el<HTMLDialogElement>("[data-pages-template-save]");
  if (!sel || !dialog || dialog.open) return;
  const form = required<HTMLFormElement>(dialog, "[data-template-form]"), name = required<HTMLTextAreaElement>(dialog, "[data-template-name]");
  const store = required<HTMLButtonElement>(dialog, "[data-template-store]"), cancel = required<HTMLButtonElement>(dialog, "[data-template-cancel]"), error = required(dialog, "[data-template-error]");
  const lead = required(dialog, "[data-template-lead]"), named = required(dialog, ".pages-template-name");
  let busy = false, asked: { readonly title: string; readonly request_id: string } | null = null, waiting: { readonly kind: string; readonly id: string } | null = null;
  // A second Escape can deliver a non-cancelable dialog close. Disabled fields can also leave focus on the body.
  const holdOpen = (event: KeyboardEvent) => { if (event.key === "Escape" && dialog.open) event.preventDefault(); };
  const settle = (on: boolean) => {
    busy = on;
    name.disabled = cancel.disabled = on;
    store.disabled = on || (!waiting && !name.value.trim());
    if (on) {
      dialog.setAttribute("closedby", "none");
      document.addEventListener("keydown", holdOpen, true);
      lead.textContent = uiText.text("pages.status.saving");
    } else {
      dialog.removeAttribute("closedby");
      lead.textContent = waiting ? uiText.text("pages.template.move-lead") : uiText.text("pages.template.save-lead");
    }
  };
  // Only the host can move the template to My Workbench, following a recent press.
  const carry = (object: { readonly kind: string; readonly id: string }) => window.dispatchEvent(new CustomEvent("molis:placement-request", { detail: {
    action: "move", object, to_project_id: PERSONAL_SPACE_PROJECT_ID, note: uiText.text("pages.template.saved-note") } }));
  store.textContent = uiText.text("pages.template.save");
  named.hidden = false;
  const initial = fieldText(page.titleInput.value, sel.title).trim() || uiText.text("pages.doc.untitled");
  name.value = initial;
  name.onkeydown = event => {
    if (event.key !== "Enter" || event.shiftKey || composing(event)) return;
    event.preventDefault();
    store.click();
  };
  dialog.dataset.pageId = sel.id;
  const epoch = page.editorEpoch;
  const active = () => dialog.open && form.onsubmit === submit && page.editorEpoch === epoch && !page.lifetime?.signal?.aborted;
  error.hidden = true;
  settle(false);
  name.oninput = () => { store.disabled = busy || !name.value.trim(); };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    if (waiting) { dialog.close(); carry(waiting); return; }
    const title = fieldText(name.value, initial).trim(), pressed = performance.now();
    if (!title) return;
    // A retry after a lost reply is the same request, so it makes no second template.
    if (asked?.title !== title) asked = { title, request_id: crypto.randomUUID() };
    settle(true); error.hidden = true;
    try {
      if (page.sel?.id === sel.id && (page.saveTimer || page.dirty)) await persist(page);
      if (!active()) return;
      const { document } = await page.api<DocumentAnswer>("POST", pageTail(sel.id, "/template"), asked);
      if (!active()) return;
      const object = { kind: "pages_document", id: document.id };
      if (personal(page)) { dialog.close(); placed({ verb: "saved", title, object, note: uiText.text("pages.template.saved-note") }); return; }
      if (performance.now() - pressed < PRESS_HOLDS_MS) { dialog.close(); carry(object); return; }
      waiting = object;
      store.textContent = uiText.text("pages.template.move");
      named.hidden = true;
    } catch (failure) {
      if (!active()) return;
      error.hidden = false;
      molisWorkRequest.show(error, failure, uiText.text("pages.error.save"));
    } finally {
      document.removeEventListener("keydown", holdOpen, true);
      if (active()) { settle(false); store.focus(); }
    }
  };
  form.onsubmit = submit;
  dialog.showModal();
  name.select();
}
