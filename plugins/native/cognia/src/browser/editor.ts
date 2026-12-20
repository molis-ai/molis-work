import { formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ownSource } from "./labels.js";
import { domainOptions, reload } from "./list.js";
import { filterValue, notice, noticeFailure, part, q, type CogniaPage } from "./page.js";
import { fold, openMaterial, openSheet, publishContext, readMaterial, showMaterial } from "./reading.js";
import type { Detail, Material } from "./types.js";

const uiText = globalThis.t;

const form = (page: CogniaPage) => q<HTMLFormElement>(page, "[data-cognia-editor]");
/** What is on the sheet now. An attachment has no text to write, so its body is never sent back changed. */
function written(page: CogniaPage): { title: string; body: string; domain: string } {
  const data = new FormData(form(page)), base = page.editing!.base;
  return { title: String(data.get("title") ?? ""), body: String(data.get("body") ?? base.body), domain: String(data.get("domain_id") ?? "") };
}
const changed = (now: ReturnType<typeof written>, base: ReturnType<typeof written>): boolean => now.title !== base.title || now.body !== base.body || now.domain !== base.domain;
export const unsaved = (page: CogniaPage): boolean => Boolean(page.editing) && changed(written(page), page.editing!.base);

function follow(page: CogniaPage): void {
  if (!page.editing) return;
  const now = written(page), dirty = changed(now, page.editing.base);
  q<HTMLButtonElement>(page, "[data-cognia-save]").disabled = !dirty || !now.title.trim();
  publishContext(page, dirty);
}

/**
 * Writes a material on the sheet it is read on (the open one, or a new one), in place of a box over the page. The words not saved
 * yet are kept at the platform (`formDraft`): leaving by a link or a reload loses nothing, and they are back the next time.
 */
export async function openEditor(page: CogniaPage, material: Material | null): Promise<void> {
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
  q(page, "[data-cognia-save]").textContent = uiText.text(material ? "cognia.edit.save" : "cognia.add.save");
  const kept = formDraft(page.drafts, "material:" + (material?.id ?? "new"), sheet, { status: part(sheet, "[data-cognia-kept]") });
  page.editing = { id: material?.id ?? null, kept, base, text };
  openSheet(page, "editor", uiText.text(material ? "cognia.edit.title" : "cognia.action.add"));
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

/** Puts the sheet away without asking: what was typed stays kept. */
export function closeEditor(page: CogniaPage): void {
  if (!page.editing) return;
  if (unsaved(page)) page.host.showToast(uiText.text("cognia.edit.kept"));
  putAway(page);
}
function putAway(page: CogniaPage): void {
  page.editing?.kept.stop();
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

/** Saves a new version, or a new material, and reads it. Words typed while it was being saved stay on the sheet, not saved yet. */
async function save(page: CogniaPage): Promise<void> {
  const editing = page.editing;
  if (!editing) return;
  const sent = written(page), path = editing.id ? `/materials/${encodeURIComponent(editing.id)}/update` : "/materials";
  if (!sent.title.trim()) return;
  const { material } = await page.api<{ material: Material }>(path, { title: sent.title, body: sent.body, domain_id: sent.domain || null });
  const here = page.editing === editing;
  if (here && changed(written(page), sent)) {
    Object.assign(editing.base, sent);
    if (!editing.id) { page.editing = { ...editing, id: material.id }; }
    editing.kept.save();
    follow(page);
    await reload(page);
    return;
  }
  await editing.kept.clear();
  if (!here) { await reload(page); return; }
  // The version just written is read before the sheet turns back: editing it again must never start from the old text.
  let detail: Detail | null = null;
  try { detail = await readMaterial(page, material.id, undefined, page.host.scope.signal); }
  catch (error) {
    if (page.editing === editing) { putAway(page); fold(page); }
    await reload(page);
    noticeFailure(page, error, { retry: () => void openMaterial(page, material.id).catch((next: unknown) => noticeFailure(page, next)) });
    return;
  }
  if (page.editing === editing) {
    putAway(page);
    showMaterial(page, detail);
  }
  await reload(page);
}

export function installEditor(page: CogniaPage): void {
  const sheet = form(page), button = q<HTMLButtonElement>(page, "[data-cognia-save]");
  const send = () => page.work.press(button, () => page.work.track(() => save(page))).catch((error: unknown) => {
    noticeFailure(page, error, { retry: () => void send(), check_result: () => void reload(page) });
  }).finally(() => follow(page));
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
