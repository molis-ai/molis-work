import { isAbort, setContentHtml } from "@molis-ai/molis-work-plugin-sdk/browser";
import { clipLabel } from "../../clip-label.js";
import { escText, escapeAttr } from "./dom.js";
import { renderBar } from "./bar.js";
import { cap, childUrl, comparisonSources, fileUrl, hasFile, isEditable, itemById, stageBusy } from "./model.js";
import { docHtml, editorHtml, idle, previewPane, welcome } from "./panes.js";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { readText } from "./request.js";
import type { Item, ShelfPage } from "./types.js";

const uiText = globalThis.t;

export function focusEditor(page: ShelfPage): void {
  const editor = page.preview.querySelector<HTMLTextAreaElement>("[data-shelf-editor]");
  if (!editor) return;
  editor.focus();
  const end = editor.value.length;
  editor.setSelectionRange(end, end);
}

/** Opens the item's copy as a download in a browser, where the desktop would hand the file over. */
export const download = (page: ShelfPage, item: Item): void => {
  Object.assign(document.createElement("a"), { href: fileUrl(page, item.item_id), download: item.name || "" }).click();
};

/** The whole copy as text. A copy that cannot be read is said in Shelf's own words, whatever the Host answered. */
export async function readFullText(page: ShelfPage, item: Item, beginEdit = false): Promise<string> {
  const version = page.textVersion;
  const fallback = uiText.text("shelf.preview.could-not-read-this-copy");
  const response = await molisWorkRequest<Response>(fileUrl(page, item.item_id), { as: "response", scope: page.lifetime, fallback });
  if (!response.ok) throw new Error(fallback);
  const text = await response.text();
  page.lifetime.assertCurrent();
  if (version !== page.textVersion) throw new DOMException("Content changed", "AbortError");
  if (beginEdit) {
    const hash = (response.headers.get("etag") ?? "").replace(/^"|"$/g, "");
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error(fallback);
    page.editBase = { id: item.item_id, hash, text };
  }
  page.textCache.set(item.item_id, text);
  return text;
}

/** Hooks the media in the preview to their files and reads the full text of each document on show. */
export function fillReading(page: ShelfPage): void {
  const { preview, host, reading } = page;
  for (const node of preview.querySelectorAll<HTMLElement>("[data-shelf-media]")) {
    if (node instanceof HTMLImageElement) {
      const viewport = document.createElement("div");
      viewport.className = "shelf-zoom";
      viewport.tabIndex = 0;
      node.replaceWith(viewport);
      viewport.append(node);
      page.zooms.push(window.molisMediaZoom!(viewport, node));
    }
    host.loadMedia(node, node.dataset.shelfMedia ?? "");
  }
  for (const node of preview.querySelectorAll<HTMLElement>("[data-shelf-read]")) {
    const item = itemById(page, node.dataset.shelfRead);
    if (!item || page.textCache.has(item.item_id)) continue;
    readFullText(page, item).then((text) => {
      // Same text as the preview shown: re-rendering would only wipe a selection made meanwhile.
      const body = node.querySelector(".shelf-reading");
      if (node.isConnected && body && text !== item.preview_text) setContentHtml(body, reading.render(item, text));
    }).catch((error: unknown) => {
      if (isAbort(error) || !node.isConnected) return;
      const line = document.createElement("p");
      line.className = "shelf-read-error";
      molisWorkRequest.show(line, error, uiText.text("shelf.preview.could-not-read-this-copy"), { retry: () => { line.remove(); fillReading(page); } });
      node.append(line);
    });
  }
}

function fillChildDoc(page: ShelfPage): void {
  const { preview, selectedChild, selected, reading } = page;
  const doc = preview.querySelector<HTMLElement>("[data-shelf-child-doc]");
  if (!doc || !selectedChild) return;
  const fallback = uiText.text("shelf.preview.could-not-read-this-copy");
  readText(page, childUrl(page, selectedChild.item_id, selectedChild.relative), fallback)
    .then((text) => {
      if (!doc.isConnected) return;
      doc.querySelectorAll("p.muted").forEach((node) => node.remove());
      if (!text) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = uiText.text("shelf.preview.empty-file");
        doc.append(empty);
        return;
      }
      const relative = doc.dataset.shelfChildDoc ?? "";
      const child = selected?.children?.find((entry) => entry.relative === relative);
      const holder = document.createElement("div");
      setContentHtml(holder, reading.render(child || { name: relative }, text));
      doc.append(...holder.childNodes);
    })
    .catch((error: unknown) => {
      if (isAbort(error) || !doc.isConnected) return;
      doc.querySelectorAll("p.muted").forEach((node) => node.remove());
      const line = document.createElement("p");
      line.className = "shelf-read-error";
      molisWorkRequest.show(line, error, fallback, { retry: () => { line.remove(); fillChildDoc(page); } });
      doc.append(line);
    });
}

export function expandShelfStage(page: ShelfPage, expanded: boolean): void {
  page.bench.dataset.expanded = expanded ? "true" : "false";
  if (page.stageWorkspace) page.stageWorkspace.hidden = !expanded;
  // The open stage takes the whole page, so its strip, which holds the way back to the lists, is there even with nothing chosen.
  const chrome = page.bench.querySelector<HTMLElement>("[data-shelf-chrome]");
  if (chrome && expanded) chrome.hidden = false;
}
export const syncShelfStage = (page: ShelfPage): void => expandShelfStage(page, Boolean(page.selected || page.selClip || page.composingAction));

/** The title strip above the preview. */
function syncChrome(page: ShelfPage): void {
  const { bench, selected, selClip } = page;
  const chrome = bench.querySelector<HTMLElement>("[data-shelf-chrome]");
  const title = bench.querySelector("[data-shelf-chrome-title]");
  const tag = bench.querySelector("[data-shelf-chrome-tag]");
  if (chrome) chrome.hidden = !(selected || selClip) && bench.dataset.expanded !== "true";
  if (title) title.textContent = selClip ? clipLabel(selClip) : (selected ? selected.name : "");
  if (!tag) return;
  const group = selected?.group === "result" ? uiText.text("shelf.preview.result") : uiText.text("shelf.preview.material");
  tag.textContent = selClip ? uiText.text("shelf.preview.clipboard") : (selected ? group + " · " + cap(selected.kind) : "");
}

/** Which of the strip's buttons the chosen item has use for. */
function syncButtons(page: ShelfPage): void {
  const { bench, host, selected, selClip, projectPrefix, editing } = page;
  const busy = stageBusy(page);
  const on = (selector: string) => bench.querySelector<HTMLElement>(selector);
  const copyBtn = on("[data-shelf-copy-file]");
  if (copyBtn) {
    copyBtn.hidden = !hasFile(selected) || Boolean(selClip);
    copyBtn.textContent = host.nativeFiles ? uiText.text("shelf.preview.copy-file") : uiText.text("shelf.preview.download-file");
  }
  const useBtn = on("[data-shelf-use-material]");
  if (useBtn) useBtn.hidden = !(selected?.group === "result" && hasFile(selected)) || Boolean(selClip);
  const materialBtn = on("[data-shelf-project-material]");
  // Shown for every file on the shelf (batch 113, BM-59..67): one that is not text yet says so when opened, rather than the entry
  // disappearing; while a job runs on it the entry waits, it does not vanish.
  if (materialBtn) {
    materialBtn.hidden = !projectPrefix || !selected || Boolean(selClip) || !hasFile(selected);
    (materialBtn as HTMLButtonElement).disabled = busy;
  }
  const original = on("[data-shelf-original-artifact]"), gone = on("[data-shelf-origin-gone]");
  const source = selected?.artifact_source;
  // The copy stays when its project is deleted (BL-680); there is nowhere to go, so the link gives way to a note that says so.
  const deleted = selected?.origin_project_deleted === true;
  const basePath = source ? (source.project_path || (source.project_id ? "/projects/" + encodeURIComponent(source.project_id) : "")) : "";
  if (original) {
    original.hidden = !source || !basePath || deleted || Boolean(selClip);
    if (source && basePath) (original as HTMLAnchorElement).href = basePath + "/artifacts/versions/" + encodeURIComponent(source.reference.version_uuid);
  }
  if (gone) gone.hidden = !source || !deleted || Boolean(selClip);
  const editBtn = on("[data-shelf-edit]");
  if (editBtn) {
    editBtn.hidden = !(selected && !selClip && hasFile(selected) && isEditable(selected) && !busy);
    editBtn.textContent = editing ? uiText.text("shelf.preview.done-editing") : uiText.text("shelf.preview.edit-copy");
    editBtn.classList.toggle("is-on", editing);
    editBtn.setAttribute("aria-pressed", editing ? "true" : "false");
  }
}

export function syncStage(page: ShelfPage): void {
  const { stage, bench, host, selected, selClip, compare } = page;
  const comparing = Boolean(compare && selected?.group === "result");
  stage.classList.toggle("is-result", Boolean(selected?.group === "result"));
  stage.classList.toggle("is-compare", comparing);
  stage.classList.toggle("is-item", Boolean(selected && !selClip));
  const compareBtn = bench.querySelector("[data-shelf-compare]");
  if (compareBtn) {
    compareBtn.classList.toggle("is-on", comparing);
    compareBtn.setAttribute("aria-pressed", comparing ? "true" : "false");
  }
  syncChrome(page);
  syncButtons(page);
  const context: Record<string, unknown> = { plugin_id: host.pluginId, surface_title: "Shelf" };
  if (selected && !selClip) context.object = { kind: "shelf_item", id: selected.item_id, version: selected.status + ":" + (selected.preview_text || "").length, title: selected.name };
  bench.setAttribute("data-assistant-context", JSON.stringify(context));
}

/** The preview while the person compares a result with the materials it came from. */
function paintComparison(page: ShelfPage, selected: Item): void {
  const { preview } = page;
  const sources = comparisonSources(page);
  if (!page.compareSourceId || !sources.some((item) => item.item_id === page.compareSourceId)) page.compareSourceId = sources[0]?.item_id ?? null;
  const source = sources.find((item) => item.item_id === page.compareSourceId) || null;
  const nav = sources.length > 1
    ? '<div class="shelf-compare-nav">' + sources.map((item) => '<button type="button" class="shelf-source' + (item.item_id === source?.item_id ? " is-on" : "") + '" data-shelf-source="' + escapeAttr(item.item_id) + '">' + escText(item.name) + "</button>").join("") + "</div>"
    : "";
  preview.innerHTML = '<div class="shelf-compare" data-shelf-compare-layout>'
    + '<div data-shelf-compare-pane="source">' + nav + previewPane(page, source, uiText.text("shelf.panes.source") + (source ? " · " + source.name : "")) + "</div>"
    + '<div class="shelf-rule"></div>'
    + '<div data-shelf-compare-pane="result">' + (page.editing ? editorHtml(page, selected) : previewPane(page, selected, uiText.text("shelf.preview.result") + " · " + selected.name)) + "</div>"
    + "</div>";
  renderBar(page, "result");
  focusEditor(page);
  fillReading(page);
}

export function paintPreview(page: ShelfPage): void {
  const { stage, bench, preview, snapshot, selected, selClip } = page;
  if (!page.lifetime.alive || page.composingAction) return;
  page.zooms.splice(0).forEach(zoom => zoom.dispose());
  stage.classList.remove("is-confirm", "is-run", "is-fail");
  const line = bench.querySelector<HTMLElement>("[data-shelf-run-line]");
  if (line) line.hidden = true;
  syncStage(page);
  if (page.compare && selected?.group === "result") { paintComparison(page, selected); return; }
  if (selClip) {
    preview.innerHTML = docHtml(uiText.text("shelf.preview.selecting-only-previews"), clipLabel(selClip), selClip.body) + '<p class="shelf-clip-foot">' + escText(uiText.text("shelf.preview.previewing-a-saved-clip-add")) + "</p>";
    renderBar(page, "clipboard");
    return;
  }
  if (!selected) {
    const shelved = (snapshot.materials || []).length > 0;
    preview.innerHTML = shelved ? idle(page) : welcome(page);
    renderBar(page, shelved ? "none" : "empty");
    return;
  }
  preview.innerHTML = page.editing && isEditable(selected) ? editorHtml(page, selected) : previewPane(page, selected);
  renderBar(page, selected.group === "result" ? "result" : selected.kind);
  focusEditor(page);
  fillChildDoc(page);
  fillReading(page);
}

export function showPreview(page: ShelfPage): void {
  page.compare = false;
  page.compareSourceId = null;
  paintPreview(page);
}

