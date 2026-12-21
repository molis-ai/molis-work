import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { canEditMaterial } from "../types.js";
import { closeEditor } from "./editor.js";
import { originOf } from "./labels.js";
import { draftFacts } from "./list.js";
import { renderBody, renderLink, renderReferences } from "./markdown.js";
import { domainName, q, whenOf, type CogniaPage } from "./page.js";
import { libraryUrl } from "./request.js";
import type { Detail, Draft, Link, Material, Place } from "./types.js";

const uiText = globalThis.t;
type Bar = "material" | "draft" | "editor";

/**
 * Tells the resident Assistant what the page shows: this page, and the material open in the reader if there is one. Words not saved to the
 * library yet are normally kept as a draft; only while they are not does leaving the page ask first.
 */
export function publishContext(page: CogniaPage, unsaved = false): void {
  const material = page.cur?.material;
  const context: Record<string, unknown> = { plugin_id: page.host.pluginId, surface_title: uiText.text("cognia.directory.name") };
  if (material) context.object = { kind: "cognia_material", id: material.id, version: material.revision, title: material.title };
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
  q(page, "[data-cognia-workspace]").hidden = true;
  const directory = q(page, "[data-cognia=directory]");
  directory.scrollTop = page.listScroll;
  const row = [page.listFocus, id].flatMap(key => key ? directory.querySelector<HTMLElement>(`[data-cognia-id="${CSS.escape(key)}"], [data-id="${CSS.escape(key)}"]`) ?? [] : [])[0];
  (row ?? q(page, "[data-cognia-search]")).focus({ preventScroll: true });
}

/** A line of facts under a title; an empty one is left out. */
export const metaLine = (facts: readonly string[]): string => `<p class="cognia-meta">${facts.filter(Boolean).map(fact => `<span>${fact}</span>`).join("")}</p>`;

const beside = (title: string, rows: readonly string[]): string => rows.length ? `<section><h2>${uiText(title)}</h2>${rows.map(row => `<div class="cognia-beside">${row}</div>`).join("")}</section>` : "";
const byTarget = (links: readonly Link[]): Link[] => [...new Map(links.map(link => [link.material_id ?? link.target, link])).values()];

/** A text whose first heading only repeats the title does not say it twice. */
const withoutTitle = (body: string, title: string): string => {
  const first = /^\s*#\s+(.+?)\s*(?:\r?\n|$)/u.exec(body);
  return first?.[1] === title ? body.slice(first[0].length) : body;
};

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
const downloadUrl = (page: CogniaPage, material: Material): string => libraryUrl(page.host, `/materials/${encodeURIComponent(material.id)}/download?revision=${material.revision}`);

function materialHtml(page: CogniaPage, data: Detail, fixed: number | undefined): string {
  const { material } = data, text = data.json_invalid ? material.body : withoutTitle(material.body.replace(material.frontmatter, ""), material.title);
  const facts = [esc(originOf(material, page.state.sources)), esc(domainName(page, material.domain_id) || uiText.text("cognia.domain.unfiled")), esc(whenOf(material.updated_at)),
    material.revision > 1 ? esc(uiText.text("cognia.reading.version", { number: material.revision })) : "", material.edited ? uiText("cognia.reading.edited-kept") : "", ...material.tags.map(tag => "#" + esc(tag))];
  return `<article class="cognia-page">${versionNote(data, fixed)}<h2 class="cognia-title">${esc(material.title)}</h2>${metaLine(facts)}`
    + (material.source_id === "knowledge" && !data.references.length ? uncitedNote() : "")
    + (material.role === "attachment" ? attachment(page, material) : `<div class="cognia-body" data-cognia-body>${renderBody(text, data, data.references, data.outgoing)}</div>`) + "</article>"
    + aside(renderReferences(data.references)
      + beside("cognia.reading.outgoing", byTarget(data.outgoing).map(link => renderLink(link, link.label)))
      + beside("cognia.reading.backlinks", data.incoming.map(from => renderLink({ target: "", label: from.title, status: "resolved", material_id: from.id }, from.title))));
}
const aside = (html: string): string => html ? `<aside class="cognia-aside">${html}</aside>` : "";
/** A reply that cites nothing is the person's to check, so it says so before its text. */
const uncitedNote = (): string => `<div class="cognia-note" data-wait role="status">${icon("alert")}<span>${uiText("cognia.draft.uncited-note")}</span></div>`;

export function readMaterial(page: Pick<CogniaPage, "api">, id: string, revision?: number, signal?: AbortSignal): Promise<Detail> {
  return page.api<Detail>("/materials/" + encodeURIComponent(id) + (revision ? "?revision=" + encodeURIComponent(String(revision)) : ""), undefined, signal);
}

/** Opens a material (one fixed version when `revision` is given). Only the one opened last takes the reader: an earlier one, or folding, answered late does not. */
export async function openMaterial(page: CogniaPage, id: string, revision?: number,
  { refresh, quiet, from }: { refresh?: AbortSignal; quiet?: boolean; from?: Place } = {}): Promise<void> {
  page.opening?.abort();
  const opening = new AbortController();
  page.opening = opening;
  const signal = AbortSignal.any([opening.signal, page.host.scope.signal, ...(refresh ? [refresh] : [])]);
  // A quiet restore yields to interaction in this frame, even after its read has started.
  const stop = (event: Event) => { if (event.isTrusted) opening.abort(); };
  if (quiet) {
    document.addEventListener("pointerdown", stop, true);
    document.addEventListener("keydown", stop, true);
  }
  let data: Detail;
  try {
    data = await readMaterial(page, id, revision, signal);
  } catch (error) {
    if (signal.aborted) return;
    throw error;
  } finally {
    if (page.opening === opening) page.opening = undefined;
    if (quiet) {
      document.removeEventListener("pointerdown", stop, true);
      document.removeEventListener("keydown", stop, true);
    }
  }
  // What the page reads by itself never takes a sheet that was being written on since.
  if (signal.aborted || page.editing && (refresh || quiet)) return;
  if (refresh) { showMaterial(page, data, revision, true); return; }
  page.trail = from ? [...page.trail, from] : [];
  showMaterial(page, data, revision);
}

export function showMaterial(page: CogniaPage, data: Detail, revision?: number, refresh = false): void {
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
    : renderBody(withoutTitle(data.material.body.replace(data.material.frontmatter, ""), data.material.title), data, data.references, data.outgoing);
}

/** A draft the model wrote, read like a material before it is saved or thrown away. */
export async function openDraft(page: CogniaPage, id: string, from?: Place[]): Promise<void> {
  page.opening?.abort();
  const opening = page.opening = new AbortController(), signal = AbortSignal.any([opening.signal, page.host.scope.signal]);
  let draft: Draft;
  try { ({ draft } = await page.api<{ draft: Draft }>(`/drafts/${encodeURIComponent(id)}`, undefined, signal)); }
  catch (error) { if (signal.aborted) return; throw error; }
  finally { if (page.opening === opening) page.opening = undefined; }
  if (signal.aborted) return;
  closeEditor(page);
  page.cur = null;
  page.fixedRevision = undefined;
  page.draft = draft;
  page.trail = from ?? [];
  publishContext(page);
  openSheet(page, "draft", uiText.text("cognia.draft.title"));
  const domain = domainName(page, draft.domain_id);
  paint(page, `<article class="cognia-page"><h2 class="cognia-title">${esc(draft.title)}</h2>${metaLine([uiText("cognia.draft.by-ai"), esc(draftFacts({ mode: draft.mode, cited: draft.references.length })),
    esc(domain ? uiText.text("cognia.draft.saves-to", { name: domain }) : uiText.text("cognia.draft.saves-unfiled")), esc(whenOf(draft.created_at))])}${draft.references.length ? "" : uncitedNote()}`
    + `<div class="cognia-body">${renderBody(draft.body, draft, draft.references)}</div></article>${aside(renderReferences(draft.references))}`, false);
}

function paint(page: CogniaPage, html: string, refresh: boolean): void {
  const reading = q(page, "[data-cognia-reading]"), held = reading.contains(document.activeElement);
  reading.innerHTML = html;
  page.drawn = html;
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
