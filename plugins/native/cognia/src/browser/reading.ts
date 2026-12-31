import { composing, toastText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formDraft, type FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { canEditMaterial } from "../types.js";
import { reload } from "./list.js";
import { renderBody, renderLink, renderReferences } from "./markdown.js";
import { domainName, domainOptions, draftFacts, filterValue, libraryUrl, notice, noticeFailure, originOf, ownSource, part, q, whenOf, type CogniaPage, type Detail, type Draft, type Editing, type Link, type Material, type Place, type Words } from "./page.js";
import { hideProof, navigation, peek, position, restore, updateOutline } from "./navigation.js";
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
function openSheet(page: CogniaPage, bar: Bar): void {
  hideProof(page);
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
  for (const menu of page.root.querySelectorAll<HTMLDetailsElement>(".cognia-pane details[open]")) menu.open = false;
  navigation(page);
}

/** Closes the sheet and gives the list back its place; focus goes to the row the person came from. */
export function fold(page: CogniaPage): void {
  page.opening?.controller.abort();
  hideProof(page);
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
const metaLine = (facts: readonly string[]): string => `<div class="cognia-meta">${facts.filter(Boolean).map(fact => `<span>${fact}</span>`).join("")}</div>`;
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
  const facts = [icon(material.source_id === "knowledge" ? "sparkles" : "file") + esc(originOf(material, page.state.sources)),
    icon("folder") + esc(domainName(page, material.domain_id) || uiText.text("cognia.domain.unfiled")), esc(whenOf(material.updated_at)),
    material.revision > 1 ? `<details class="plugin-stage-more cognia-version"><summary>${esc(uiText.text("cognia.reading.version", { number: material.revision }))}${icon("chevron-down")}</summary>
      <div class="plugin-stage-more-actions"><button type="button" class="mw-btn mw-btn--ghost" data-cognia-action="reference" data-id="${esc(material.id)}" data-revision="${material.revision - 1}">${uiText("cognia.reading.version-before")}</button></div></details>` : "", material.edited ? uiText("cognia.reading.edited-kept") : "", ...material.tags.map(tag => "#" + esc(tag))];
  return `<article class="cognia-page"><h1 class="cognia-title" data-cognia-heading tabindex="-1">${esc(material.title)}</h1>${metaLine(facts)}${versionNote(data, fixed)}<div data-cognia-recheck-here hidden></div>`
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
  page.opening?.controller.abort();
  const opening = page.opening = { controller: new AbortController(), refreshing: Boolean(refresh) };
  const signal = AbortSignal.any([opening.controller.signal, page.host.scope.signal, ...(refresh ? [refresh] : [])]);
  // A quiet restore yields to interaction in this frame, even after its read has started.
  const stop = (event: Event) => { if (event.isTrusted) opening.controller.abort(); };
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
  { refresh, quiet, from, trail }: { refresh?: AbortSignal; quiet?: boolean; from?: Place; trail?: Place[] } = {}): Promise<void> {
  const result = await withOpening(page, signal => readMaterial(page, id, revision, signal), { refresh, quiet });
  // What the page reads by itself never takes a sheet that was being written on since.
  if (!result || page.editing && (refresh || quiet)) return;
  if (from && page.editing) {
    if (page.editing.saving) return;
    if (unsaved(page) && page.drafts.state !== "ready") {
      notice(page, uiText.text("cognia.edit.not-kept"));
      return;
    }
  }
  if (refresh) { showMaterial(page, result.value, revision, true); return; }
  page.trail = trail ?? (from ? [...page.trail, from] : []);
  showMaterial(page, result.value, revision);
}

function showMaterial(page: CogniaPage, data: Detail, revision?: number, refresh = false): void {
  const { material } = data, html = materialHtml(page, data, revision);
  // Nothing to see has changed: the selection, the open menu and the place being read stay as they are.
  if (refresh && html === page.drawn && page.cur?.material.revision === material.revision) { page.cur = data; navigation(page); return; }
  // What was typed and not saved is kept for the next time that material is edited.
  closeEditor(page);
  page.draft = null;
  page.fixedRevision = revision;
  page.cur = data;
  publishContext(page);
  if (refresh) { hideProof(page); navigation(page); }
  else openSheet(page, "material");
  const fixed = revision !== undefined && data.current_revision !== revision, text = material.role !== "attachment";
  q<HTMLAnchorElement>(page, "[data-cognia-download]").href = downloadUrl(page, material);
  q(page, "[data-cognia-action=edit-material]").hidden = fixed || !canEditMaterial(material);
  q(page, "[data-cognia-action=delete-material]").hidden = fixed;
  for (const action of page.root.querySelectorAll<HTMLElement>("[data-cognia-action=synthesize-current]")) action.hidden = !text;
  part(q(page, "[data-cognia-action=edit-material]"), "span").textContent =
    uiText.text(page.drafts.entry(readKey(material.id)).value ? "cognia.edit.keep-writing" : "cognia.action.edit");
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
  openSheet(page, "draft");
  q(page, "[data-cognia-action=save-draft]").textContent = uiText.text(draft.replaces ? "cognia.draft.update" : "cognia.draft.save");
  const domain = domainName(page, draft.domain_id);
  paint(page, `<article class="cognia-page"><h1 class="cognia-title" data-cognia-heading tabindex="-1">${esc(draft.title)}</h1>${metaLine([uiText("cognia.draft.by-ai"), esc(draftFacts({ mode: draft.mode, cited: draft.references.length })),
    esc(draft.replaces ? uiText.text(draft.replaces_changed ? "cognia.draft.replaces-changed" : "cognia.draft.replaces") : domain ? uiText.text("cognia.draft.saves-to", { name: domain }) : uiText.text("cognia.draft.saves-unfiled")), esc(whenOf(draft.created_at))])}${draft.references.length ? "" : uncitedNote(Boolean(draft.replaces))}`
    + `<div class="cognia-body">${renderBody(draft.body, draft, draft.references)}</div></article>${aside(renderReferences(draft.references))}`, false);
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
export function placeNow(page: CogniaPage): Place | undefined {
  const view = position(page), proof = page.proof;
  const beforePeek = proof && Math.abs(proof.at - view.top) < 2 ? proof.view.top : view.top;
  const location = { view, cite: proof?.number, beforePeek };
  if (page.draft) return { draft: page.draft.id, ...location };
  if (page.cur) {
    const mode = editorForm(page).querySelector<HTMLElement>("[data-mode][aria-pressed=true]")?.dataset.mode;
    return { material: page.cur.material.id, revision: page.fixedRevision, ...location, editing: Boolean(page.editing),
      preview: mode === "preview" || mode === "saved" ? mode : undefined, write: page.editing?.view,
      raw: q(page, "[data-cognia-action=raw]").getAttribute("aria-pressed") === "true" };
  }
  return undefined;
}

export async function stepBack(page: CogniaPage): Promise<void> {
  const trail = [...page.trail], place = trail.pop();
  if (!place) { fold(page); return; }
  if ("draft" in place) await openDraft(page, place.draft, trail);
  else {
    await openMaterial(page, place.material, place.revision, { trail });
    if (page.trail !== trail || !page.cur) return;
    if (place.editing && canEditMaterial(page.cur.material)) {
      await openEditor(page, page.cur.material);
      if (page.trail !== trail || !page.editing) return;
      if (place.preview && place.write) {
        restore(page, place.write);
        part(editorForm(page), `[data-mode=${place.preview}]`).click();
      }
    } else if (place.raw) toggleRaw(page);
  }
  if (page.trail !== trail) return;
  const button = q(page, ".cognia-sources");
  restore(page, place.view);
  if (place.cite && !button.hidden) {
    peek(page, button, place.cite);
    if (page.proof) page.proof.view.top = place.beforePeek ?? place.view.top;
  }
}

/* ---- writing a material on the same sheet ---- */

const editorForm = (page: CogniaPage) => q<HTMLFormElement>(page, "[data-cognia-editor]");
/** What is on the sheet now. An attachment has no text to write, so its body is never sent back changed. */
function written(page: CogniaPage): Words {
  const data = new FormData(editorForm(page)), base = page.editing!.base;
  // Textareas use LF even when the material came from a file with different line endings.
  const value = (name: "title" | "body") => {
    const field = data.get(name);
    return field === null || field === base[name].replace(/\r\n?/gu, "\n") ? base[name] : String(field);
  };
  return { title: value("title"), body: value("body"), domain: String(data.get("domain_id") ?? base.domain) };
}
const changed = (now: Words, base: Words): boolean => now.title !== base.title || now.body !== base.body || now.domain !== base.domain;
export const unsaved = (page: CogniaPage): boolean => Boolean(page.editing) && changed(written(page), page.editing!.base);

function follow(page: CogniaPage): void {
  if (!page.editing) return;
  const now = written(page), dirty = changed(now, page.editing.base);
  q<HTMLButtonElement>(page, "[data-cognia-save]").disabled = page.editing.saving || !!page.editing.restoring || !dirty || !now.title.trim();
  publishContext(page, dirty);
  // DraftStore also calls follow while it is bringing the words back. The freshly drawn sheet must not clear their version.
  if (page.editing.restoring !== "draft") markRead(page, page.editing, now);
}

/**
 * The version the words kept for a material were written on. They can come back after a reload, over a material changed elsewhere
 * meanwhile, and are then saved as an edit of that version, not of the newer one.
 */
const readKey = (id: string | null) => "material-read:" + (id ?? "new");
/** formDraft keeps text, not the picker. Its original choice distinguishes a move from an untouched domain. */
interface ReadBase { revision?: number; title?: string; body?: string; domain?: { from: string; to: string } }
// formDraft compares fields with the first sheet it saw for this key in this page. Reuse that sheet's starting
// values on a return, so a change in the library does not look like typing done during restore. No extra draft copy.
const firstSheet = new WeakMap<ReadBase, Words>();

function clearRead(page: CogniaPage, id: string | null): void {
  const key = readKey(id);
  if (page.drafts.entry(key).value) page.drafts.edit(key, null);
}

function markRead(page: CogniaPage, editing: Editing, now: Words, saved?: Material): void {
  const { base, id } = editing, key = readKey(id);
  const { value } = page.drafts.entry<ReadBase>(key);
  // While opening the earlier text, a move changes only the picker in the draft.
  const textChanged = now.title !== base.title || now.body !== base.body;
  const revision = editing.restoring === "version" ? value?.revision : textChanged ? editing.revision : undefined;
  const domain = now.domain === base.domain ? undefined : { from: base.domain, to: now.domain };
  if (!saved && value?.revision === revision && value?.domain?.from === domain?.from && value?.domain?.to === domain?.to) return;
  if (!revision && !domain) { clearRead(page, id); return; }
  // A move alone leaves the latest library text intact. Only a merge can make the saved version differ from what was sent.
  const text = saved ? { ...(base.title !== saved.title && { title: base.title }), ...(base.body !== saved.body && { body: base.body }) } : value;
  const next: ReadBase = { ...(revision && { ...text, revision }), domain };
  if (revision) firstSheet.set(next, (!saved && value && firstSheet.get(value)) || base);
  page.drafts.edit(key, next);
}

async function standOnRead(page: CogniaPage, editing: Editing, material: Material | null): Promise<void> {
  const current = () => page.editing === editing && page.host.scope.alive;
  try {
    const readBase = () => page.drafts.read<ReadBase>(readKey(editing.id));
    let basis;
    if (!editing.kept) {
      // restore() returns false both on failure and for an empty form. Read its key once through the same cache
      // before binding the fields, so a failed read can neither write the current material nor forget the draft's base.
      const draft = await page.drafts.read("form-draft:" + formKey(editing.id));
      // Only recovered text already has a base. The first keystroke must keep its version even on immediate Back.
      if (!draft.value && current()) basis = await readBase();
      if (!current() || editing.kept) return;
      const sheet = editorForm(page), fields = sheet.querySelectorAll("textarea");
      for (const field of fields) field.readOnly = false;
      editing.kept = keepWords(page, editing.id, sheet);
      const restored = await editing.kept.restore();
      if (!current()) return;
      if (restored) for (const field of fields) window.molisFit?.(field);
    }
    const { value } = basis ?? await readBase();
    if (!current()) return;
    if (editing.restoring === "draft") {
      const picker = part<HTMLSelectElement>(editorForm(page), "[name=domain_id]");
      if (value?.domain) {
        const { from, to } = value.domain;
        if (to && !page.state.domains.some(domain => domain.id === to)) notice(page, uiText.text("cognia.error.domain-not-found"));
        else {
          picker.value = to;
          editing.base = { ...editing.base, domain: from };
        }
      }
      picker.disabled = false;
      editing.restoring = "version";
    }
    if (editing.kept.restoredAt !== null && material && value?.revision) {
      if (!firstSheet.has(value)) firstSheet.set(value, editing.base);
      const version = value.revision === material.revision ? material : (await readMaterial(page, material.id, value.revision, page.host.scope.signal)).material;
      if (!current()) return;
      editing.base = { ...editing.base, title: value.title ?? version.title, body: value.body ?? version.body };
      editing.revision = value.revision;
    }
  } catch (error) {
    if (!current()) return;
    noticeFailure(page, error, { retry: () => {
      if (!current() || !editing.restoring) return;
      notice(page, "");
      void standOnRead(page, editing, material);
    } });
    return;
  }
  editing.restoring = undefined;
  follow(page);
}

/** The sheet's heading and its button say whether this is a new material or one of the library. */
function named(page: CogniaPage): void {
  navigation(page);
  q(page, "[data-cognia-save]").textContent = uiText.text(page.editing?.id ? "cognia.edit.save" : "cognia.add.save");
}

const formKey = (id: string | null) => "material:" + (id ?? "new");
const keepWords = (page: CogniaPage, id: string | null, sheet: HTMLElement): FormDraft =>
  formDraft(page.drafts, formKey(id), sheet, { status: sheet.querySelector<HTMLElement>("[data-cognia-kept]") ?? undefined });

/**
 * Writes a material on the sheet it is read on (the open one, or a new one), in place of a box over the page. The words not saved
 * yet are kept at the platform (`formDraft`): leaving by a link or a reload loses nothing, and they are back the next time.
 */
export async function openEditor(page: CogniaPage, material: Material | null): Promise<void> {
  // A read still under way would take the sheet from under the words.
  page.opening?.controller.abort();
  closeEditor(page);
  const text = material?.role !== "attachment", chosen = filterValue(page, "domain");
  const id = material?.id ?? null, pending = page.savingEdits?.get(id);
  const base = { title: material?.title ?? "", body: material?.body ?? "", domain: material ? material.domain_id ?? "" : page.state.domains.some(domain => domain.id === chosen) ? chosen : "" };
  if (!material) { page.cur = null; page.draft = null; page.trail = []; }
  const sheet = editorForm(page), top = material ? position(page).top : 0;
  sheet.innerHTML = `<div class="cognia-page"><textarea class="mw-textarea cognia-title" name="title" rows="1" data-fit spellcheck="false" aria-label="${uiText("cognia.field.title")}" placeholder="${uiText("cognia.field.title")}"></textarea>`
    + `<div class="cognia-meta"><label>${uiText("cognia.edit.put-in")}<select class="mw-select" name="domain_id">${domainOptions(page.state.domains)}</select></label>${
      material && text && !ownSource(material.source_id) ? `<span>${uiText("cognia.edit.keeps-yours")}</span>` : ""}</div><p class="cognia-low" data-cognia-kept role="status" hidden></p>`
    + (text ? `<div class="cognia-modes" data-view-switch role="group" aria-label="${uiText("cognia.reading.heading")}">
        <button type="button" aria-pressed="true" data-mode="write">${uiText("cognia.edit.title")}</button>
        <button type="button" aria-pressed="false" data-mode="preview">${uiText("cognia.edit.preview")}</button>
        ${material ? `<button type="button" aria-pressed="false" data-mode="saved">${uiText("cognia.edit.saved")}</button>` : ""}
      </div><div class="cognia-body" hidden></div><textarea class="mw-textarea cognia-text" name="body" data-fit aria-label="${uiText("cognia.field.body")}" placeholder="${uiText("cognia.edit.placeholder")}"></textarea>` : "") + "</div>";
  // Parsing a textarea as HTML drops its first newline.
  // A save can already be in the library although its response has not reached this page.
  const stored = id ? page.drafts.entry<ReadBase>(readKey(id)).value : null;
  const shown = pending?.left ?? (stored && firstSheet.get(stored)) ?? base;
  part<HTMLTextAreaElement>(sheet, "[name=title]").value = shown.title;
  if (text) part<HTMLTextAreaElement>(sheet, "[name=body]").value = shown.body;
  const picker = part<HTMLSelectElement>(sheet, "[name=domain_id]");
  picker.value = pending?.left?.domain ?? base.domain;
  picker.disabled = !pending;
  if (pending) {
    pending.kept = keepWords(page, id, sheet);
    pending.reopenedNew = id === null;
  } else for (const field of sheet.querySelectorAll("textarea")) field.readOnly = true;
  page.editing = pending ?? { id, revision: material?.revision, base, saving: false, restoring: "draft", follow: () => follow(page) };
  openSheet(page, "editor");
  named(page);
  notice(page, "");
  follow(page);
  const focus = part<HTMLTextAreaElement>(sheet, material && text ? "[name=body]" : "[name=title]");
  focus.focus({ preventScroll: true });
  if (material) focus.setSelectionRange(0, 0);
  window.molisFit?.(focus);
  sheet.scrollTop = top;
  if (!pending) await standOnRead(page, page.editing, material);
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
    page.editing.kept?.stop();
  }
  page.editing = null;
  editorForm(page).replaceChildren();
}

/** Back keeps a stored draft. Explicit discard or a draft that could not be kept requires confirmation. */
export async function leaveEditor(page: CogniaPage, discard: boolean): Promise<void> {
  const editing = page.editing;
  if (!editing || (editing.saving && !discard)) return;
  page.opening?.controller.abort();
  const top = editorForm(page).scrollTop;
  let cleared: Promise<void> | undefined;
  // During a save the original words can themselves be a new edit relative to the submitted text.
  if (editing.kept && (editing.saving || unsaved(page)) && (discard || page.drafts.state !== "ready")) {
    if (!await page.host.confirm({ title: uiText.text("cognia.edit.discard"), body: uiText.text("cognia.edit.discard-note"), confirmLabel: uiText.text("cognia.edit.discard-action"),
      cancelLabel: uiText.text("cognia.edit.keep-writing"), tone: "danger" }) || page.editing !== editing) return;
    page.savingEdits?.delete(editing.id);
    putAway(page);
    clearRead(page, editing.id);
    cleared = editing.kept.clear();
  } else closeEditor(page);
  // A save can finish during confirmation. Show the current reader before waiting for draft storage.
  notice(page, "");
  if (page.cur && editing.id) { showMaterial(page, page.cur, page.fixedRevision); restore(page, { top }); }
  else fold(page);
  await cleared;
}

/**
 * The words typed while a save was out, kept as that material's and measured against what was saved: a new material is no longer a
 * new one, so its words must not come back on the next new sheet. The person may go on writing, or have left meanwhile.
 */
function keepRest(page: CogniaPage, editing: Editing, material: Material, sent: Words, rest: Words): Promise<void> {
  const { id, revision } = material;
  const cleared = editing.kept!.clear();
  editing.kept!.stop();
  const wasNew = editing.id === null;
  Object.assign(editing, { id, revision, base: sent });
  markRead(page, editing, rest, material);
  if (wasNew) clearRead(page, null);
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

/** A receipt may arrive after leaving the editor. Follow the current reader, never a historical version. */
async function refreshWritten(page: CogniaPage, id: string): Promise<void> {
  if (!page.editing && (!page.opening || page.opening.refreshing) && page.fixedRevision === undefined && page.cur?.material.id === id) {
    try { await openMaterial(page, id, undefined, { refresh: page.host.scope.signal }); }
    catch (error) { noticeFailure(page, error, { retry: () => void refreshWritten(page, id) }); }
  }
  await reload(page);
}

/** A save met a version written elsewhere since the sheet was opened: say what became of it, with one press to have it the other way. */
function sayMerged(page: CogniaPage, sent: Words, base: Words, previous: Material, material: Material): void {
  const merged = sent.body !== base.body && material.body !== sent.body, theirs = previous.title !== base.title && previous.title !== material.title;
  if (!merged && !theirs) return;
  const message = (title: string) => [merged && uiText.text("cognia.edit.merged"), title].filter(Boolean).join(" ");
  const words = message(theirs ? uiText.text("cognia.edit.title-kept", { title: previous.title }) : "");
  const undo = async (): Promise<void> => {
    const read = { title: material.title, body: material.body, domain_id: material.domain_id };
    await page.api(`/materials/${encodeURIComponent(material.id)}/update`, { ...read, ...(merged && { body: sent.body }), ...(theirs && { title: previous.title }), read: { ...read, undo_merge: true } });
    await refreshWritten(page, material.id);
  };
  page.host.showToast(toastText(words, () => message(uiText.text("cognia.edit.title-kept-short"))), { duration: "long", undo: () => void undo().catch((error: unknown) => noticeFailure(page, error)) });
}

/** Saves a new version, or a new material, and reads it. Words typed while it was being saved stay on the sheet, not saved yet. */
async function save(page: CogniaPage, editing: Editing): Promise<void> {
  const sent = written(page), path = editing.id ? `/materials/${encodeURIComponent(editing.id)}/update` : "/materials";
  if (!sent.title.trim()) return;
  const { base } = editing;
  const { material, previous } = await page.api<{ material: Material; previous?: Material }>(path, { title: sent.title, body: sent.body, domain_id: sent.domain || null,
    ...(editing.id ? { read: { title: base.title, body: base.body, domain_id: base.domain || null } } : {}) });
  const here = () => page.editing === editing;
  // The version just written is read before the sheet turns back: editing it again must never start from the old text.
  const read = here() ? await readMaterial(page, material.id, undefined, page.host.scope.signal).then(detail => ({ detail, error: null }), (error: unknown) => ({ detail: null, error })) : null;
  // An explicit discard, or words on another new sheet, have taken this draft out of the save's hands.
  if (page.savingEdits?.get(editing.id) !== editing) return refreshWritten(page, material.id);
  page.savingEdits.delete(editing.id);
  const rest = here() ? written(page) : editing.left ?? sent;
  if (changed(rest, sent)) {
    const kept = keepRest(page, editing, material, sent, rest);
    if (here()) {
      // Cancel goes back to reading what was saved; when that could not be read, to the list.
      page.cur = read?.detail ?? null;
      page.fixedRevision = undefined;
    }
    await kept;
  } else {
    const cleared = editing.kept!.clear();
    const active = here(), top = active ? editorForm(page).scrollTop : 0;
    if (active) putAway(page);
    clearRead(page, editing.id);
    if (active) {
      if (editing.reopenedNew) await openEditor(page, null);
      else if (read?.detail) { showMaterial(page, read.detail); restore(page, { top }); } else fold(page);
    }
    await cleared;
  }
  if (previous) sayMerged(page, sent, base, previous, material);
  await reload(page);
  if (read?.error && !here()) noticeFailure(page, read.error, { retry: () => void openMaterial(page, material.id).catch((next: unknown) => noticeFailure(page, next)) });
}

export function installEditor(page: CogniaPage): void {
  const sheet = editorForm(page), button = q<HTMLButtonElement>(page, "[data-cognia-save]");
  const send = async (): Promise<void> => {
    const { editing } = page;
    if (!editing?.kept || editing.saving || editing.restoring) return;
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
  sheet.addEventListener("click", event => {
    const tab = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-mode]") : null;
    if (!tab || !page.editing) return;
    const mode = tab.dataset.mode, body = part<HTMLTextAreaElement>(sheet, "[name=body]"), preview = part(sheet, ".cognia-body");
    if (!body.hidden) page.editing.view = position(page);
    for (const item of sheet.querySelectorAll("[data-mode]")) item.setAttribute("aria-pressed", String(item === tab));
    body.hidden = mode !== "write";
    preview.hidden = !body.hidden;
    if (preview.hidden) {
      preview.replaceChildren();
      body.focus({ preventScroll: true });
      if (page.editing.view) restore(page, page.editing.view);
    } else {
      const data = page.cur;
      preview.innerHTML = renderBody(mode === "saved" ? page.editing.base.body : body.value, {}, data?.references ?? [], data?.outgoing);
    }
  });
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
