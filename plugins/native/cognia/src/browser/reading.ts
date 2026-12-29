import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formDraft, type FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { canEditMaterial } from "../types.js";
import { reload } from "./list.js";
import { renderBody, renderLink, renderReferences } from "./markdown.js";
import { domainName, domainOptions, draftFacts, filterValue, libraryUrl, notice, noticeFailure, originOf, ownSource, part, q, whenOf, type CogniaPage, type Detail, type Draft, type Editing, type Link, type Material, type Place, type Words } from "./page.js";
import { paintRechecks } from "./recheck.js";

const uiText = globalThis.t;
type Bar = "material" | "draft" | "editor";

/**
 * Tells the resident Assistant what the page shows: this page, and the material open in the reader if there is one. Words not saved to the
 * library yet are normally kept as a draft; only while they are not does leaving the page ask first.
 */
export function publishContext(page: CogniaPage, unsaved = false): void {
  const material = page.cur?.material;
  const context: Record<string, unknown> = { plugin_id: page.host.pluginId, surface_title: uiText.text("cognia.directory.name") };
  if (material) context.object = { kind: "cognia_material", id: material.id, version: material.revision + ":" + material.hash, title: material.title };
  if (material && unsaved) Object.assign(context, { unsaved: true, ...(page.drafts.state === "ready" ? { draft_kept: true } : {}) });
  page.root.setAttribute("data-assistant-context", JSON.stringify(context));
}

/** Gives the sheet to one of its three uses, remembering where the list was when it leaves the front. */
export function openSheet(page: CogniaPage, bar: Bar, heading: string): void {
  const directory = q(page, "[data-cognia=directory]");
  if (page.root.dataset.expanded !== "true") {
    const active = document.activeElement;
    const row = active && directory.contains(active) ? active.closest<HTMLElement>("[data-cognia-id], [data-id]")?.dataset : undefined;
    page.listFocus = row?.cogniaId ?? row?.id ?? null;
    page.listScroll = directory.scrollTop;
  }
  page.root.dataset.expanded = "true";
  q(page, "[data-cognia-workspace]").hidden = false;
  for (const name of ["material", "draft", "editor"] as const) q(page, `[data-cognia-bar=${name}]`).hidden = name !== bar;
  q(page, "[data-cognia-reading]").hidden = bar === "editor";
  if (bar === "editor") page.outline.update([]);
  q(page, "[data-cognia-editor]").hidden = bar !== "editor";
  q<HTMLDetailsElement>(page, "[data-cognia-more]").open = false;
  q(page, "[data-cognia-heading]").textContent = heading;
}

/** Closes the sheet and gives the list back its place; focus goes to the row the person came from. */
export function fold(page: CogniaPage): void {
  page.opening?.abort();
  const id = page.cur?.material.id ?? page.draft?.id ?? null;
  if (page.root.dataset.expanded !== "true" && !page.cur && !page.draft && !page.editing) return;
  closeEditor(page);
  page.cur = null;
  page.draft = null;
  page.fixedRevision = undefined;
  page.trail = [];
  publishContext(page);
  page.root.dataset.expanded = "false";
  page.outline.update([]);
  q(page, "[data-cognia-workspace]").hidden = true;
  const directory = q(page, "[data-cognia=directory]");
  directory.scrollTop = page.listScroll;
  const row = [page.listFocus, id].flatMap(key => key ? directory.querySelector<HTMLElement>(`[data-cognia-id="${CSS.escape(key)}"], [data-id="${CSS.escape(key)}"]`) ?? [] : [])[0];
  (row ?? q(page, "[data-cognia-search]")).focus({ preventScroll: true });
}

/** A line of facts under a title; an empty one is left out. */
const metaLine = (facts: readonly string[]): string => `<p class="cognia-meta">${facts.filter(Boolean).map(fact => `<span>${fact}</span>`).join("")}</p>`;
const beside = (title: string, rows: readonly string[]): string => rows.length ? `<section><h2>${uiText(title)}</h2>${rows.map(row => `<div class="cognia-beside">${row}</div>`).join("")}</section>` : "";
const byTarget = (links: readonly Link[]): Link[] => [...new Map(links.map(link => [link.material_id ?? link.target, link])).values()];
const aside = (html: string): string => html ? `<aside class="cognia-aside">${html}</aside>` : "";
/** A reply that cites nothing is the person's to check, so it says so before its text. */
const uncitedNote = (replaces = false): string => `<div class="cognia-note" data-wait role="status">${icon("alert")}<span>${uiText("cognia.draft.uncited-note")}${replaces ? `<br>${uiText("cognia.draft.uncited-ends-recheck")}` : ""}</span></div>`;
const downloadUrl = (page: CogniaPage, material: Material): string => libraryUrl(page.host, `/materials/${encodeURIComponent(material.id)}/download?revision=${material.revision}`);

/** A text whose first heading only repeats the title does not say it twice. */
function bodyOf(material: Material): string {
  const stripped = material.body.replace(material.frontmatter, "");
  const first = /^\s*#\s+(.+?)\s*(?:\r?\n|$)/u.exec(stripped);
  return first?.[1] === material.title ? stripped.slice(first[0].length) : stripped;
}

/** What stands above a version that is not the library's present one. */
function versionNote(data: Detail, fixed: number | undefined): string {
  if (fixed === undefined || data.current_revision === fixed) return "";
  const gone = data.current_revision === null;
  return `<div class="cognia-note" role="status">${icon("history")}<span>${esc(uiText.text(gone ? "cognia.reading.version-gone" : "cognia.reading.version-cited", { number: fixed }))}</span>${
    gone ? "" : renderButton({ label: uiText.text("cognia.reading.version-now"), variant: "secondary", size: "sm", attrs: { "data-cognia-action": "current", "data-id": data.material.id } })}</div>`;
}

function attachment(page: CogniaPage, material: Material): string {
  const extension = /\.[^.]+$/u.exec(material.path)?.[0] ?? "";
  const name = material.title.toLocaleLowerCase().endsWith(extension.toLocaleLowerCase()) ? material.title : material.title + extension;
  return `<div class="cognia-file"><span>${icon("paperclip")}</span><div><strong>${esc(name)}</strong><small>${uiText("cognia.reading.attachment-note")}</small></div>`
    + `<a class="mw-btn mw-btn--secondary" href="${esc(downloadUrl(page, material))}">${icon("download")}<span>${uiText("cognia.reading.download")}</span></a></div>`;
}

function materialHtml(page: CogniaPage, data: Detail, fixed: number | undefined): string {
  const { material } = data, text = data.json_invalid ? material.body : bodyOf(material);
  const facts = [esc(originOf(material, page.state.sources)), esc(domainName(page, material.domain_id) || uiText.text("cognia.domain.unfiled")), esc(whenOf(material.updated_at)),
    material.revision > 1 ? `${esc(uiText.text("cognia.reading.version", { number: material.revision }))} <button type="button" class="cognia-link" data-cognia-action="reference" data-id="${esc(material.id)}" data-revision="${material.revision - 1}">${uiText("cognia.reading.version-before")}</button>` : "", material.edited ? uiText("cognia.reading.edited-kept") : "", ...material.tags.map(tag => "#" + esc(tag))];
  return `<article class="cognia-page">${versionNote(data, fixed)}<div data-cognia-recheck-here hidden></div><h2 class="cognia-title">${esc(material.title)}</h2>${metaLine(facts)}`
    + (material.source_id === "knowledge" && !data.references.length ? uncitedNote() : "")
    + (material.role === "attachment" ? attachment(page, material) : `<div class="cognia-body" data-cognia-body>${renderBody(text, data, data.references, data.outgoing)}</div>`) + "<section data-cognia-recheck-citing hidden></section></article>"
    + aside(renderReferences(data.references)
      + beside("cognia.reading.outgoing", byTarget(data.outgoing).map(link => renderLink(link, link.label)))
      + beside("cognia.reading.backlinks", data.incoming.map(from => renderLink({ target: "", label: from.title, status: "resolved", material_id: from.id }, from.title))));
}

export function readMaterial(page: Pick<CogniaPage, "api">, id: string, revision?: number, signal?: AbortSignal): Promise<Detail> {
  return page.api<Detail>("/materials/" + encodeURIComponent(id) + (revision ? "?revision=" + encodeURIComponent(String(revision)) : ""), undefined, signal);
}

/** Runs one reader fetch so a newer selection or fold cancels it cleanly. */
async function withOpening<T>(page: CogniaPage, run: (signal: AbortSignal) => Promise<T>,
  { refresh, quiet }: { refresh?: AbortSignal; quiet?: boolean } = {}): Promise<{ value: T } | null> {
  page.opening?.abort();
  const opening = page.opening = new AbortController();
  const signal = AbortSignal.any([opening.signal, page.host.scope.signal, ...(refresh ? [refresh] : [])]);
  // A quiet restore yields to interaction in this frame, even after its read has started.
  const stop = (event: Event) => { if (event.isTrusted) opening.abort(); };
  if (quiet) { document.addEventListener("pointerdown", stop, true); document.addEventListener("keydown", stop, true); }
  try {
    const value = await run(signal);
    return signal.aborted ? null : { value };
  } catch (error) {
    if (signal.aborted) return null;
    throw error;
  } finally {
    if (page.opening === opening) page.opening = undefined;
    if (quiet) { document.removeEventListener("pointerdown", stop, true); document.removeEventListener("keydown", stop, true); }
  }
}

/** Opens a material (one fixed version when `revision` is given). Only the one opened last takes the reader: an earlier one, or folding, answered late does not. */
export async function openMaterial(page: CogniaPage, id: string, revision?: number,
  { refresh, quiet, from }: { refresh?: AbortSignal; quiet?: boolean; from?: Place } = {}): Promise<void> {
  const result = await withOpening(page, signal => readMaterial(page, id, revision, signal), { refresh, quiet });
  // What the page reads by itself never takes a sheet that was being written on since.
  if (!result || page.editing && (refresh || quiet)) return;
  if (refresh) { showMaterial(page, result.value, revision, true); return; }
  page.trail = from ? [...page.trail, from] : [];
  showMaterial(page, result.value, revision);
}

function showMaterial(page: CogniaPage, data: Detail, revision?: number, refresh = false): void {
  const { material } = data, html = materialHtml(page, data, revision);
  // Nothing to see has changed: the selection, the open menu and the place being read stay as they are.
  if (refresh && html === page.drawn && page.cur?.material.revision === material.revision) { page.cur = data; return; }
  // What was typed and not saved is kept for the next time that material is edited.
  closeEditor(page);
  page.draft = null;
  page.fixedRevision = revision;
  page.cur = data;
  publishContext(page);
  if (refresh) q(page, "[data-cognia-heading]").textContent = material.title;
  else openSheet(page, "material", material.title);
  const fixed = revision !== undefined && data.current_revision !== revision, text = material.role !== "attachment";
  q<HTMLAnchorElement>(page, "[data-cognia-download]").href = downloadUrl(page, material);
  q(page, "[data-cognia-action=edit-material]").hidden = fixed || !canEditMaterial(material);
  q(page, "[data-cognia-action=delete-material]").hidden = fixed;
  q(page, "[data-cognia-action=synthesize-current]").hidden = !text;
  const raw = q(page, "[data-cognia-action=raw]");
  raw.hidden = !text || Boolean(data.json_invalid);
  const asWritten = refresh && !raw.hidden && raw.getAttribute("aria-pressed") === "true";
  raw.setAttribute("aria-pressed", "false");
  paint(page, html, refresh);
  if (asWritten) toggleRaw(page);
}

/** The text as it was written, Markdown marks and all, in the place of the one drawn from it; the same press goes back. */
export function toggleRaw(page: CogniaPage): void {
  const raw = q(page, "[data-cognia-action=raw]"), on = raw.getAttribute("aria-pressed") !== "true", data = page.cur;
  if (!data) return;
  raw.setAttribute("aria-pressed", String(on));
  q(page, "[data-cognia-body]").innerHTML = on ? `<pre>${esc(data.material.body)}</pre>`
    : renderBody(bodyOf(data.material), data, data.references, data.outgoing);
  if (on) page.outline.update([]);
  else updateOutline(page);
}

/** A draft the model wrote, read like a material before it is saved or thrown away. */
export async function openDraft(page: CogniaPage, id: string, from?: Place[]): Promise<void> {
  const result = await withOpening(page, async signal => (await page.api<{ draft: Draft }>(`/drafts/${encodeURIComponent(id)}`, undefined, signal)).draft);
  if (!result) return;
  const draft = result.value;
  closeEditor(page);
  page.cur = null;
  page.fixedRevision = undefined;
  page.draft = draft;
  page.trail = from ?? [];
  publishContext(page);
  openSheet(page, "draft", uiText.text("cognia.draft.title"));
  q(page, "[data-cognia-action=save-draft]").textContent = uiText.text(draft.replaces ? "cognia.draft.update" : "cognia.draft.save");
  const domain = domainName(page, draft.domain_id);
  paint(page, `<article class="cognia-page"><h2 class="cognia-title">${esc(draft.title)}</h2>${metaLine([uiText("cognia.draft.by-ai"), esc(draftFacts({ mode: draft.mode, cited: draft.references.length })),
    esc(draft.replaces ? uiText.text(draft.replaces_changed ? "cognia.draft.replaces-changed" : "cognia.draft.replaces") : domain ? uiText.text("cognia.draft.saves-to", { name: domain }) : uiText.text("cognia.draft.saves-unfiled")), esc(whenOf(draft.created_at))])}${draft.references.length ? "" : uncitedNote(Boolean(draft.replaces))}`
    + `<div class="cognia-body">${renderBody(draft.body, draft, draft.references)}</div></article>${aside(renderReferences(draft.references))}`, false);
}

/** The reader already removed the repeated title and rendered Markdown. Never interpret the raw text again. */
function updateOutline(page: CogniaPage): void {
  const reading = q(page, "[data-cognia-reading]");
  const body = reading.querySelector(".cognia-body");
  if (!body) { page.outline.update([]); return; }
  const headings = [...body.querySelectorAll<HTMLElement>("h3,h4,h5,h6")];
  const first = headings.reduce((level, node) => Math.min(level, Number(node.tagName[1])), 6);
  const sidebar = reading.querySelector<HTMLElement>(".cognia-aside");
  const sections = headings.map(target => ({
    target, title: target.textContent.trim(), level: Math.min(3, Number(target.tagName[1]) - first + 1),
  }));
  const links = sidebar ? [...sidebar.querySelectorAll<HTMLElement>("section > h2")].map(target => ({
    target, title: target.textContent, level: 1, sidebar,
  })) : [];
  page.outline.update([...sections, ...links].filter(item => item.title));
}

function paint(page: CogniaPage, html: string, refresh: boolean): void {
  const reading = q(page, "[data-cognia-reading]"), held = reading.contains(document.activeElement);
  reading.innerHTML = html;
  page.drawn = html;
  paintRechecks(page);
  updateOutline(page);
  if (refresh) { if (held) q(page, "[data-cognia-heading]").focus({ preventScroll: true }); return; }
  reading.scrollTop = 0;
  if (document.hasFocus()) q(page, "[data-cognia-heading]").focus();
}

/** Where the reader is now, to come back to after a link or a citation. */
export const placeNow = (page: CogniaPage): Place | undefined => page.draft ? { draft: page.draft.id }
  : page.cur ? { material: page.cur.material.id, ...(page.fixedRevision === undefined ? {} : { revision: page.fixedRevision }) } : undefined;

/** One step back: to the text a link was followed from, or to the list. */
export async function stepBack(page: CogniaPage): Promise<void> {
  const trail = [...page.trail], place = trail.pop();
  if (!place) { fold(page); return; }
  if ("draft" in place) { await openDraft(page, place.draft, trail); return; }
  await openMaterial(page, place.material, place.revision);
  if (page.cur?.material.id === place.material) page.trail = trail;
}

/* ---- writing a material on the same sheet ---- */

const editorForm = (page: CogniaPage) => q<HTMLFormElement>(page, "[data-cognia-editor]");
/** What is on the sheet now. An attachment has no text to write, so its body is never sent back changed. */
function written(page: CogniaPage): Words {
  const data = new FormData(editorForm(page)), base = page.editing!.base;
  // Textareas expose every line break as LF. Keep the original when this field was not edited.
  const value = (name: "title" | "body") => {
    const field = data.get(name);
    return field === null || field === base[name].replaceAll("\r\n", "\n").replaceAll("\r", "\n") ? base[name] : String(field);
  };
  return { title: value("title"), body: value("body"), domain: String(data.get("domain_id") ?? "") };
}
const changed = (now: Words, base: Words): boolean => now.title !== base.title || now.body !== base.body || now.domain !== base.domain;
export const unsaved = (page: CogniaPage): boolean => Boolean(page.editing) && changed(written(page), page.editing!.base);

function follow(page: CogniaPage): void {
  if (!page.editing) return;
  const now = written(page), dirty = changed(now, page.editing.base);
  q<HTMLButtonElement>(page, "[data-cognia-save]").disabled = page.editing.saving || !!page.editing.restoring || !dirty || !now.title.trim();
  publishContext(page, dirty);
  // DraftStore also calls follow while it is bringing the words back. The freshly drawn sheet must not clear their version.
  const { id, base, restoring, revision } = page.editing;
  if (id && !restoring) markRead(page, id, now.title !== base.title || now.body !== base.body ? revision : undefined);
}

/**
 * The version the words kept for a material were written on. They can come back after a reload, over a material changed elsewhere
 * meanwhile, and are then saved as an edit of that version, not of the newer one.
 */
const readKey = (id: string) => "material-read:" + id;
/** A version suffices except when the library merged a field the writer had not yet seen. */
interface ReadBase { revision: number; title?: string; body?: string }
// formDraft compares fields with the first sheet it saw for this key in this page. Reuse that sheet's starting
// values on a return, so a change in the library does not look like typing done during restore. No extra draft copy.
const firstSheet = new WeakMap<ReadBase, Words>();

/** Remembers the version while there are words to keep; an earlier one stays, since they were written on it. */
function markRead(page: CogniaPage, id: string, revision?: number): void {
  const { value } = page.drafts.entry<ReadBase>(readKey(id)), wanted = revision === undefined ? null : value ?? { revision };
  if (value === wanted) return;
  if (wanted && page.editing) firstSheet.set(wanted, page.editing.base);
  page.drafts.edit(readKey(id), wanted);
}

async function standOnRead(page: CogniaPage, editing: Editing, material: Material, restored: boolean): Promise<void> {
  if (page.editing !== editing) return;
  try {
    const { value } = await page.drafts.read<ReadBase>(readKey(material.id));
    if (page.editing !== editing) return;
    if (restored && value) {
      if (!firstSheet.has(value)) firstSheet.set(value, editing.base);
      const version = value.revision === material.revision ? material : (await readMaterial(page, material.id, value.revision, page.host.scope.signal)).material;
      if (page.editing !== editing) return;
      editing.base = { ...editing.base, title: value.title ?? version.title, body: value.body ?? version.body };
      editing.revision = value.revision;
    }
  } catch (error) {
    if (page.editing !== editing) return;
    if (restored) {
      noticeFailure(page, error, { retry: () => {
        if (page.editing !== editing || !editing.restoring) return;
        notice(page, "");
        void standOnRead(page, editing, material, restored);
      } });
      return;
    }
  }
  editing.restoring = false;
  follow(page);
}

/** The sheet's heading and its button say whether this is a new material or one of the library. */
function named(page: CogniaPage): void {
  q(page, "[data-cognia-heading]").textContent = uiText.text(page.editing?.id ? "cognia.edit.title" : "cognia.action.add");
  q(page, "[data-cognia-save]").textContent = uiText.text(page.editing?.id ? "cognia.edit.save" : "cognia.add.save");
}

const keepWords = (page: CogniaPage, id: string | null, sheet: HTMLElement): FormDraft =>
  formDraft(page.drafts, "material:" + (id ?? "new"), sheet, { status: sheet.querySelector<HTMLElement>("[data-cognia-kept]") ?? undefined });

/**
 * Writes a material on the sheet it is read on (the open one, or a new one), in place of a box over the page. The words not saved
 * yet are kept at the platform (`formDraft`): leaving by a link or a reload loses nothing, and they are back the next time.
 */
export async function openEditor(page: CogniaPage, material: Material | null): Promise<void> {
  // A read still under way would take the sheet from under the words.
  page.opening?.abort();
  closeEditor(page);
  const text = material?.role !== "attachment", chosen = filterValue(page, "domain");
  const id = material?.id ?? null, pending = page.savingEdits?.get(id);
  const base = { title: material?.title ?? "", body: material?.body ?? "", domain: material ? material.domain_id ?? "" : page.state.domains.some(domain => domain.id === chosen) ? chosen : "" };
  if (!material) { page.cur = null; page.draft = null; page.trail = []; }
  const sheet = editorForm(page);
  sheet.innerHTML = `<div class="cognia-page"><textarea class="mw-textarea cognia-title" name="title" rows="1" data-fit spellcheck="false" aria-label="${uiText("cognia.field.title")}" placeholder="${uiText("cognia.field.title")}"></textarea>`
    + `<div class="cognia-meta"><label>${uiText("cognia.edit.put-in")}<select class="mw-select" name="domain_id">${domainOptions(page.state.domains)}</select></label>${
      material && text && !ownSource(material.source_id) ? `<span>${uiText("cognia.edit.keeps-yours")}</span>` : ""}</div><p class="cognia-low" data-cognia-kept role="status" hidden></p>`
    + (text ? `<textarea class="mw-textarea cognia-text" name="body" data-fit aria-label="${uiText("cognia.field.body")}" placeholder="${uiText("cognia.edit.placeholder")}"></textarea>` : "") + "</div>";
  // Parsing a textarea as HTML drops its first newline.
  // A save can already be in the library although its response has not reached this page.
  const stored = id ? page.drafts.entry<ReadBase>(readKey(id)).value : null;
  const shown = pending?.left ?? (stored && firstSheet.get(stored)) ?? base;
  part<HTMLTextAreaElement>(sheet, "[name=title]").value = shown.title;
  if (text) part<HTMLTextAreaElement>(sheet, "[name=body]").value = shown.body;
  part<HTMLSelectElement>(sheet, "[name=domain_id]").value = pending?.left?.domain ?? base.domain;
  const kept = keepWords(page, id, sheet);
  if (pending) {
    pending.kept = kept;
    pending.reopenedNew = id === null;
  }
  page.editing = pending ?? { id, revision: material?.revision, kept, base, saving: false, restoring: !!material, follow: () => follow(page) };
  openSheet(page, "editor", "");
  named(page);
  notice(page, "");
  follow(page);
  const focus = part<HTMLTextAreaElement>(sheet, material && text ? "[name=body]" : "[name=title]");
  focus.focus({ preventScroll: true });
  if (material) focus.setSelectionRange(0, 0);
  sheet.scrollTop = 0;
  if (pending) return;
  const editing = page.editing, restored = await kept.restore();
  if (page.editing !== editing) return;
  if (restored) for (const field of sheet.querySelectorAll("textarea")) window.molisFit?.(field);
  if (material) await standOnRead(page, editing, material, restored);
  else follow(page);
}

/** Puts the sheet away without asking: what was typed stays kept. */
function closeEditor(page: CogniaPage): void {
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
  editorForm(page).replaceChildren();
}

/** Cancel and Back: words not saved yet are given up only on the person's say. */
export async function leaveEditor(page: CogniaPage): Promise<void> {
  const editing = page.editing;
  if (!editing) return;
  if (unsaved(page)) {
    if (!await page.host.confirm({ title: uiText.text("cognia.edit.discard"), body: uiText.text("cognia.edit.discard-note"), confirmLabel: uiText.text("cognia.edit.discard-action"),
      cancelLabel: uiText.text("cognia.edit.keep-writing"), tone: "danger" }) || page.editing !== editing) return;
    page.savingEdits?.delete(editing.id);
    void editing.kept.clear();
  }
  putAway(page);
  if (editing.id) markRead(page, editing.id);
  const reading = page.cur;
  if (reading && editing.id) showMaterial(page, reading, page.fixedRevision);
  else fold(page);
}

/**
 * The words typed while a save was out, kept as that material's and measured against what was saved: a new material is no longer a
 * new one, so its words must not come back on the next new sheet. The person may go on writing, or have left meanwhile.
 */
function keepRest(page: CogniaPage, editing: Editing, material: Material, sent: Words, rest: Words): Promise<void> {
  const { id, revision } = material;
  const cleared = editing.kept.clear();
  editing.kept.stop();
  const saved: ReadBase = { revision, ...(sent.title !== material.title && { title: sent.title }),
    ...(sent.body !== material.body && { body: sent.body }) };
  firstSheet.set(saved, sent);
  page.drafts.edit(readKey(id), saved);
  // A key's starting values are taken from the first form seen for it, so one holding what was saved goes first.
  keepWords(page, id, sheetOf(sent)).stop();
  editing.kept = keepWords(page, id, page.editing === editing ? editorForm(page) : sheetOf(rest));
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

/** A save met a version written elsewhere since the sheet was opened: say what became of it, with one press to have it the other way. */
function sayMerged(page: CogniaPage, sent: Words, base: Words, previous: Material, material: Material): void {
  const merged = sent.body !== base.body && material.body !== sent.body, theirs = previous.title !== base.title && previous.title !== material.title;
  if (!merged && !theirs) return;
  const said = [...(merged ? [uiText.text("cognia.edit.merged")] : []), ...(theirs ? [uiText.text("cognia.edit.title-kept", { title: previous.title })] : [])];
  // A toast longer than the frame limit would lose its undo button. Keep the complete title for undo.
  if (said.join(" ").length > 4_000) said[said.length - 1] = uiText.text("cognia.edit.title-kept-short");
  const undo = async (): Promise<void> => {
    const read = { title: material.title, body: material.body, domain_id: material.domain_id };
    await page.api(`/materials/${encodeURIComponent(material.id)}/update`, { ...read, ...(merged && { body: sent.body }), ...(theirs && { title: previous.title }), read: { ...read, undo_merge: true } });
    if (!page.editing && !page.opening && page.fixedRevision === undefined && page.cur?.material.id === material.id) {
      await openMaterial(page, material.id, undefined, { refresh: page.host.scope.signal });
    }
    await reload(page);
  };
  page.host.showToast(said.join(" "), { duration: "long", undo: () => void undo().catch((error: unknown) => noticeFailure(page, error)) });
}

/** Saves a new version, or a new material, and reads it. Words typed while it was being saved stay on the sheet, not saved yet. */
async function save(page: CogniaPage, editing: Editing): Promise<void> {
  const sent = written(page), path = editing.id ? `/materials/${encodeURIComponent(editing.id)}/update` : "/materials";
  if (!sent.title.trim()) return;
  const { base } = editing;
  const { material, previous } = await page.api<{ material: Material; previous?: Material }>(path, { title: sent.title, body: sent.body, domain_id: sent.domain || null,
    ...(editing.id ? { read: { title: base.title, body: base.body, domain_id: base.domain || null } } : {}) });
  if (previous) sayMerged(page, sent, base, previous, material);
  const here = () => page.editing === editing;
  // The version just written is read before the sheet turns back: editing it again must never start from the old text.
  const read = here() ? await readMaterial(page, material.id, undefined, page.host.scope.signal).then(detail => ({ detail, error: null }), (error: unknown) => ({ detail: null, error })) : null;
  // An explicit discard, or words on another new sheet, have taken this draft out of the save's hands.
  if (page.savingEdits?.get(editing.id) !== editing) return reload(page);
  page.savingEdits.delete(editing.id);
  const rest = here() ? written(page) : editing.left ?? sent;
  if (changed(rest, sent)) {
    const kept = keepRest(page, editing, material, sent, rest);
    if (here()) {
      Object.assign(editing, { id: material.id, revision: material.revision, base: sent });
      // Cancel goes back to reading what was saved; when that could not be read, to the list.
      page.cur = read?.detail ?? null;
      page.fixedRevision = undefined;
    }
    await kept;
  } else {
    const cleared = editing.kept.clear();
    if (here()) {
      putAway(page);
      if (editing.reopenedNew) await openEditor(page, null);
      else if (read?.detail) showMaterial(page, read.detail); else fold(page);
    }
    if (editing.id) markRead(page, editing.id);
    await cleared;
  }
  await reload(page);
  if (read?.error && !here()) noticeFailure(page, read.error, { retry: () => void openMaterial(page, material.id).catch((next: unknown) => noticeFailure(page, next)) });
}

export function installEditor(page: CogniaPage): void {
  const sheet = editorForm(page), button = q<HTMLButtonElement>(page, "[data-cognia-save]");
  const send = async (): Promise<void> => {
    const { editing } = page;
    if (!editing || editing.saving || editing.restoring) return;
    editing.saving = true;
    const key = editing.id, saves = page.savingEdits ??= new Map();
    saves.set(key, editing);
    notice(page, "");
    try { await page.work.press(button, () => page.work.track(() => save(page, editing))); }
    catch (error) {
      noticeFailure(page, error, { ...(page.editing === editing && { retry: () => { if (page.editing === editing) void send(); } }), check_result: () => void reload(page) });
    }
    finally {
      if (saves.get(key) === editing) saves.delete(key);
      editing.saving = false;
      if (page.editing === editing) { named(page); follow(page); }
    }
  };
  const edited = () => {
    const editing = page.editing;
    // Typing after explicitly opening New again starts a separate draft. An untouched sheet still follows its save.
    if (editing?.reopenedNew && page.savingEdits?.get(null) === editing) {
      page.savingEdits.delete(null);
      page.editing = { ...editing, saving: false, reopenedNew: false };
    }
    follow(page);
  };
  sheet.addEventListener("input", edited);
  sheet.addEventListener("change", edited);
  sheet.addEventListener("submit", event => { event.preventDefault(); if (!button.disabled) void send(); });
  sheet.addEventListener("keydown", event => {
    if (composing(event)) return;
    const title = event.target instanceof HTMLTextAreaElement && event.target.name === "title";
    // Enter moves to the body. Shift+Enter inserts a line break in the title.
    if (event.key === "Enter" && title && !event.shiftKey && !event.metaKey && !event.ctrlKey) { event.preventDefault(); sheet.querySelector<HTMLElement>("[name=body]")?.focus(); return; }
    if ((event.metaKey || event.ctrlKey) && (event.key === "Enter" || event.key.toLowerCase() === "s")) { event.preventDefault(); sheet.requestSubmit(); }
  });
}
