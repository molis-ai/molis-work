import { formDraft, type FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ownSource } from "./labels.js";
import { domainOptions, reload } from "./list.js";
import { filterValue, notice, noticeFailure, part, q, type CogniaPage } from "./page.js";
import { fold, openMaterial, openSheet, publishContext, readMaterial, showMaterial } from "./reading.js";
import type { Editing, Material, Words } from "./types.js";

const uiText = globalThis.t;

const form = (page: CogniaPage) => q<HTMLFormElement>(page, "[data-cognia-editor]");
/** What is on the sheet now. An attachment has no text to write, so its body is never sent back changed. */
function written(page: CogniaPage): Words {
  const data = new FormData(form(page)), base = page.editing!.base;
  return { title: String(data.get("title") ?? ""), body: String(data.get("body") ?? base.body), domain: String(data.get("domain_id") ?? "") };
}
const changed = (now: Words, base: Words): boolean => now.title !== base.title || now.body !== base.body || now.domain !== base.domain;
export const unsaved = (page: CogniaPage): boolean => Boolean(page.editing) && changed(written(page), page.editing!.base);

function follow(page: CogniaPage): void {
  if (!page.editing) return;
  const now = written(page), dirty = changed(now, page.editing.base);
  q<HTMLButtonElement>(page, "[data-cognia-save]").disabled = page.editing.saving || !dirty || !now.title.trim();
  publishContext(page, dirty);
}

/** The sheet's heading and its button say whether this is a new material or one of the library. */
function named(page: CogniaPage): void {
  q(page, "[data-cognia-heading]").textContent = uiText.text(page.editing?.id ? "cognia.edit.title" : "cognia.action.add");
  q(page, "[data-cognia-save]").textContent = uiText.text(page.editing?.id ? "cognia.edit.save" : "cognia.add.save");
}

/**
 * Writes a material on the sheet it is read on (the open one, or a new one), in place of a box over the page. The words not saved
 * yet are kept at the platform (`formDraft`): leaving by a link or a reload loses nothing, and they are back the next time.
 */
export async function openEditor(page: CogniaPage, material: Material | null): Promise<void> {
  // A read still under way would take the sheet from under the words.
  page.opening?.abort();
  closeEditor(page);
  const text = material?.role !== "attachment", chosen = filterValue(page, "domain");
  const base = { title: material?.title ?? "", body: material?.body ?? "", domain: material ? material.domain_id ?? "" : page.state.domains.some(domain => domain.id === chosen) ? chosen : "" };
  if (!material) { page.cur = null; page.draft = null; page.trail = []; }
  const sheet = form(page);
  sheet.innerHTML = `<div class="cognia-page"><textarea class="mw-textarea cognia-title" name="title" rows="1" data-fit spellcheck="false" aria-label="${uiText("cognia.field.title")}" placeholder="${uiText("cognia.field.title")}">${esc(base.title)}</textarea>`
    + `<div class="cognia-meta"><label>${uiText("cognia.edit.put-in")}<select class="mw-select" name="domain_id">${domainOptions(page.state.domains)}</select></label>${
      material && text && !ownSource(material.source_id) ? `<span>${uiText("cognia.edit.keeps-yours")}</span>` : ""}</div><p class="cognia-low" data-cognia-kept role="status" hidden></p>`
    + (text ? `<textarea class="mw-textarea cognia-text" name="body" data-fit aria-label="${uiText("cognia.field.body")}" placeholder="${uiText("cognia.edit.placeholder")}">${esc(base.body)}</textarea>` : "") + "</div>";
  part<HTMLSelectElement>(sheet, "[name=domain_id]").value = base.domain;
  const kept = keepWords(page, material?.id ?? null, sheet);
  page.editing = { id: material?.id ?? null, kept, base, saving: false, follow: () => follow(page) };
  openSheet(page, "editor", "");
  named(page);
  notice(page, "");
  follow(page);
  const focus = part<HTMLTextAreaElement>(sheet, material && text ? "[name=body]" : "[name=title]");
  focus.focus({ preventScroll: true });
  if (material) focus.setSelectionRange(0, 0);
  sheet.scrollTop = 0;
  const editing = page.editing;
  if (await kept.restore() && page.editing === editing) {
    for (const field of sheet.querySelectorAll("textarea")) window.molisFit?.(field);
    follow(page);
  }
}

const keepWords = (page: CogniaPage, id: string | null, sheet: HTMLElement): FormDraft =>
  formDraft(page.drafts, "material:" + (id ?? "new"), sheet, { status: sheet.querySelector<HTMLElement>("[data-cognia-kept]") ?? undefined });

/** Puts the sheet away without asking: what was typed stays kept. */
export function closeEditor(page: CogniaPage): void {
  if (!page.editing) return;
  if (unsaved(page)) page.host.showToast(uiText.text("cognia.edit.kept"));
  putAway(page);
}
function putAway(page: CogniaPage): void {
  if (page.editing) {
    page.editing.left = written(page);
    page.editing.kept.stop();
  }
  page.editing = null;
  form(page).replaceChildren();
}

/** Cancel and Back: words not saved yet are given up only on the person's say. */
export async function leaveEditor(page: CogniaPage): Promise<void> {
  const editing = page.editing;
  if (!editing) return;
  if (unsaved(page)) {
    if (!await page.host.confirm({ title: uiText.text("cognia.edit.discard"), body: uiText.text("cognia.edit.discard-note"), confirmLabel: uiText.text("cognia.edit.discard-action"),
      cancelLabel: uiText.text("cognia.edit.keep-writing"), tone: "danger" }) || page.editing !== editing) return;
    await editing.kept.clear();
  }
  putAway(page);
  const reading = page.cur;
  if (reading && editing.id) showMaterial(page, reading, page.fixedRevision);
  else fold(page);
}

/**
 * The words typed while a save was out, kept as that material's and measured against what was saved: a new material is no longer a
 * new one, so its words must not come back on the next new sheet. The person may go on writing, or have left meanwhile.
 */
function keepRest(page: CogniaPage, editing: Editing, id: string, sent: Words, rest: Words): Promise<void> {
  const cleared = editing.kept.clear();
  editing.kept.stop();
  // A key's starting values are taken from the first form seen for it, so one holding what was saved goes first.
  keepWords(page, id, sheetOf(sent)).stop();
  editing.kept = keepWords(page, id, page.editing === editing ? form(page) : sheetOf(rest));
  editing.kept.save();
  if (page.editing !== editing) editing.kept.stop();
  return cleared;
}
function sheetOf(words: Words): HTMLElement {
  const sheet = document.createElement("form");
  for (const name of ["title", "body"] as const) {
    const field = sheet.appendChild(document.createElement("textarea"));
    field.name = name;
    field.value = words[name];
  }
  return sheet;
}

/** Saves a new version, or a new material, and reads it. Words typed while it was being saved stay on the sheet, not saved yet. */
async function save(page: CogniaPage, editing: Editing): Promise<void> {
  const sent = written(page), path = editing.id ? `/materials/${encodeURIComponent(editing.id)}/update` : "/materials";
  if (!sent.title.trim()) return;
  const { material } = await page.api<{ material: Material }>(path, { title: sent.title, body: sent.body, domain_id: sent.domain || null });
  const here = () => page.editing === editing;
  // The version just written is read before the sheet turns back: editing it again must never start from the old text.
  const read = here() ? await readMaterial(page, material.id, undefined, page.host.scope.signal).then(detail => ({ detail, error: null }), (error: unknown) => ({ detail: null, error })) : null;
  const rest = here() ? written(page) : editing.left ?? sent;
  if (changed(rest, sent)) {
    const kept = keepRest(page, editing, material.id, sent, rest);
    if (here()) {
      Object.assign(editing, { id: material.id, base: sent });
      // Cancel goes back to reading what was saved; when that could not be read, to the list.
      page.cur = read?.detail ?? null;
      page.fixedRevision = undefined;
    }
    await kept;
  } else {
    await editing.kept.clear();
    if (here()) {
      putAway(page);
      if (read?.detail) showMaterial(page, read.detail); else fold(page);
    }
  }
  await reload(page);
  if (read?.error && !here()) noticeFailure(page, read.error, { retry: () => void openMaterial(page, material.id).catch((next: unknown) => noticeFailure(page, next)) });
}

export function installEditor(page: CogniaPage): void {
  const sheet = form(page), button = q<HTMLButtonElement>(page, "[data-cognia-save]");
  const send = async (): Promise<void> => {
    const { editing } = page;
    if (!editing || editing.saving) return;
    editing.saving = true;
    notice(page, "");
    try { await page.work.press(button, () => page.work.track(() => save(page, editing))); }
    catch (error) { noticeFailure(page, error, { retry: () => void send(), check_result: () => void reload(page) }); }
    finally {
      editing.saving = false;
      if (page.editing === editing) { named(page); follow(page); }
    }
  };
  sheet.addEventListener("input", () => follow(page));
  sheet.addEventListener("change", () => follow(page));
  sheet.addEventListener("submit", event => { event.preventDefault(); if (!button.disabled) void send(); });
  sheet.addEventListener("keydown", event => {
    if (composing(event)) return;
    const title = event.target instanceof HTMLTextAreaElement && event.target.name === "title";
    // A title is one line: Enter goes on to the text.
    if (event.key === "Enter" && title && !event.metaKey && !event.ctrlKey) { event.preventDefault(); sheet.querySelector<HTMLElement>("[name=body]")?.focus(); return; }
    if ((event.metaKey || event.ctrlKey) && (event.key === "Enter" || event.key.toLowerCase() === "s")) { event.preventDefault(); sheet.requestSubmit(); }
  });
}
