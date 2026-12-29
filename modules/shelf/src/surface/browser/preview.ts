import { contentHtml, isAbort, setContentHtml } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { clipLabel, editableFile } from "../../action-schema.js";
import { SHELF_WRITE_BODY_BYTES } from "../../contract.js";
import { escText, escapeAttr, post, readText, showFailure } from "./dom.js";
import { showSlide, type DocumentView } from "./slides.js";
import { usePane } from "./material-use.js";
import { beginSelection, cap, childOf, childUrl, comparisonSources, fileUrl, hasFile, isChildPreview, isEditable, isFailed, itemById, releaseRun, renderBar, stageBusy, syncShelfLayout, UNREAD, type Item, type Reading, type ShelfPage, type SnapshotAnswer } from "./model.js";

const uiText = globalThis.t;

const safeUrl = (value: string): string => {
  try {
    const url = new URL(value);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
};

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', "#39": "'" };
/** Markdown's escapes (`\*`, `&lt;`) stand for the character itself: each is set aside while the marks are read, and put back as text. */
const setAside = (value: string): string => value.replace(/`[^`]+`|\\([!-/:-@[-`{-~])|&(lt|gt|amp|quot|#39);/g, (whole, mark?: string, entity?: string) =>
  mark || entity ? "\0" + (mark ?? ENTITIES[entity!]!).charCodeAt(0) + "\0" : whole);
const putBack = (value: string, write: (character: string) => string): string => value.replace(/\0(\d+)\0/g, (_, code: string) => write(String.fromCharCode(Number(code))));

const inline = (value: string): string =>
  putBack(setAside(String(value).replaceAll("\0", "")).split(/(`[^`]+`|\[[^\]]+\]\([^\s)]+\))/g).map((part) => {
    if (part.startsWith("`") && part.endsWith("`")) return "<code>" + escText(part.slice(1, -1)) + "</code>";
    const link = part.match(/^\[([^\]]+)\]\(([^\s)]+)\)$/);
    if (link) {
      const url = safeUrl(putBack(link[2], character => character));
      return url ? '<a href="' + escapeAttr(url) + '" target="_blank" rel="noopener noreferrer">' + escText(link[1]) + "</a>" : escText(link[1]);
    }
    return escText(part).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/\*([^*]+)\*/g, "<em>$1</em>");
  }).join(""), escText);

/** A `|` behind a backslash belongs to the cell. */
const EDGE = /(?<=(?<!\\)(?:\\\\)*)\|/;
const cells = (line: string): string[] => {
  const row = line.trim().replace(/^\|/, "").split(EDGE).map((value) => value.trim());
  return row.length > 1 && !row.at(-1) ? row.slice(0, -1) : row;
};
const FENCE = /^\s*`{3}/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}/;
const ITEM = /^\s*(?:([-+*])|\d+[.)])\s+(.+)$/;

function fenced(lines: string[], at: number): [string, number] {
  const language = lines[at].replace(FENCE, "").trim();
  const code: string[] = [];
  let index = at + 1;
  while (index < lines.length && !FENCE.test(lines[index])) code.push(lines[index++]);
  return ['<pre class="shelf-code"><code' + (language ? ' data-language="' + escapeAttr(language) + '"' : "") + ">" + escText(code.join("\n")) + "</code></pre>", index + 1];
}

function table(lines: string[], at: number): [string, number] {
  const head = cells(lines[at]);
  const rows: string[][] = [];
  let index = at + 2;
  while (index < lines.length && lines[index].includes("|") && lines[index].trim()) rows.push(cells(lines[index++]));
  const body = rows.map((row) => "<tr>" + head.map((_, n) => "<td>" + inline(row[n] || "") + "</td>").join("") + "</tr>").join("");
  return ['<div class="shelf-table-scroll"><table><thead><tr>' + head.map((cell) => "<th>" + inline(cell) + "</th>").join("") + "</tr></thead><tbody>" + body + "</tbody></table></div>", index];
}

function mdList(lines: string[], at: number, ordered: boolean): [string, number] {
  const rows: string[] = [];
  let index = at;
  while (index < lines.length) {
    const row = lines[index].match(ITEM);
    if (!row || Boolean(row[1]) === ordered) break;
    rows.push("<li>" + inline(row[2]) + "</li>");
    index++;
  }
  const tag = ordered ? "ol" : "ul";
  return ["<" + tag + ">" + rows.join("") + "</" + tag + ">", index];
}

function paragraph(lines: string[], at: number): [string, number] {
  const text = [lines[at]];
  let index = at + 1;
  while (index < lines.length && lines[index].trim() && !/^(#{1,6}\s|>\s?|\s*[-+*]\s|\s*\d+[.)]\s|\s*`{3})/.test(lines[index]) && !(index + 1 < lines.length && TABLE_RULE.test(lines[index + 1]))) text.push(lines[index++]);
  return ["<p>" + inline(text.join("\n")).replace(/\n/g, "<br>") + "</p>", index];
}

function block(lines: string[], at: number): [string, number] {
  const line = lines[at];
  if (FENCE.test(line)) return fenced(lines, at);
  const heading = line.match(/^(#{1,6})\s+(.+)$/);
  if (heading) return ["<h" + heading[1].length + ">" + inline(heading[2]) + "</h" + heading[1].length + ">", at + 1];
  if (at + 1 < lines.length && line.includes("|") && TABLE_RULE.test(lines[at + 1])) return table(lines, at);
  if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) return ["<hr>", at + 1];
  if (/^>\s?/.test(line)) {
    const quote: string[] = [];
    let index = at;
    while (index < lines.length && /^>\s?/.test(lines[index])) quote.push(lines[index++].replace(/^>\s?/, ""));
    return ["<blockquote>" + markdown(quote.join("\n")) + "</blockquote>", index];
  }
  const item = line.match(ITEM);
  return item ? mdList(lines, at, !item[1]) : paragraph(lines, at);
}

function markdown(text: string): string {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let at = 0;
  while (at < lines.length) {
    if (!lines[at].trim()) { at++; continue; }
    const [html, next] = block(lines, at);
    blocks.push(html);
    at = next;
  }
  return blocks.join("");
}

/** Safe, dependency-free reading views for the Shelf's file copies. */
export const reading: Reading = {
  markdown,
  render(item: { name?: string; kind?: string }, text: string): string {
    const ext = String(item.name || "").split(".").pop()?.toLowerCase() ?? "";
    if (item.kind === "url") {
      const url = safeUrl(String(text).trim());
      return url ? '<p><a class="shelf-source-link" href="' + escapeAttr(url) + '" target="_blank" rel="noopener noreferrer">' + escText(text) + "</a></p>" : '<pre class="shelf-plain">' + escText(text) + "</pre>";
    }
    if (item.kind === "markdown" || item.kind === "website" || ["md", "markdown"].includes(ext)) return markdown(text);
    // Parsing JSON to lay it out again would round large integers and remove repeated keys.
    if (ext === "json") return '<pre class="shelf-code"><code>' + escText(text) + "</code></pre>";
    return '<pre class="' + (item.kind === "text" ? "shelf-plain" : "shelf-code") + '">' + escText(text) + "</pre>";
  },
};

/** Shows why something could not be read, in the preview. */
export const showProblem = (page: ShelfPage, title: string, error: unknown): void => {
  if (isAbort(error)) return;
  page.preview.innerHTML = '<div class="shelf-preview-inner shelf-doc"><h1 class="shelf-title">' + escText(title) + '</h1><p></p></div>';
  showFailure(page.preview.querySelector<HTMLElement>(".shelf-doc > p:last-child")!, error);
};

function failedPane(page: ShelfPage, item: Item): string {
  const back = item.source_item_ids.some(id => itemById(page, id))
    ? '<div class="shelf-cta"><button type="button" class="shelf-primary" data-shelf-retry>' + escText(uiText.text("shelf.panes.back-to-materials-then-retry")) + "</button></div>"
    : "";
  return '<div class="shelf-preview-inner shelf-doc"><p class="shelf-kicker tone-clay">' + escText(uiText.text("shelf.panes.this-action-did-not-finish")) + '</p><h1 class="shelf-title">' + escText(item.name) + "</h1><p>"
    + escText(item.failure_reason || uiText.text("shelf.panes.the-job-failed")) + '</p><p class="muted">' + escText(uiText.text("shelf.panes.the-materials-are-still-on")) + "</p>" + usePane(item) + back + "</div>";
}

/** A finished result is most often for the page it was made beside. */
const nextStep = (item: Item): string => item.group === "result" && !item.sensitive && hasFile(item) ? '<div class="shelf-next"><button type="button" class="shelf-paper" data-shelf-put="page">' + escText(uiText.text("shelf.put.page")) + "</button></div>" : "";

/** A file that is no text and no picture: what the platform reads out of it is shown (`fillReading`), never its bytes. */
const isOpaque = (item: { kind: string; name: string }): boolean => item.kind === "file" && !editableFile(item.kind, item.name);
const muted = (words: string): string => '<p class="muted">' + escText(words) + "</p>";
const noPreview = (): string => muted(uiText.text("shelf.panes.no-preview"));

function folderPane(page: ShelfPage, item: Item): string {
  const { selectedChild } = page;
  const child = selectedChild && selectedChild.item_id === item.item_id ? childOf(item, selectedChild.relative) : undefined;
  if (child) {
    const url = childUrl(page, item.item_id, child.relative);
    const kicker = '<p class="shelf-kicker">' + escText(item.name + " / " + child.relative) + "</p>";
    if (child.kind === "image") return '<div class="shelf-preview-inner">' + kicker + '<img alt="' + escapeAttr(child.name) + '" data-shelf-media="' + url + '"></div>';
    if (child.kind === "pdf") return '<div class="shelf-preview-inner">' + kicker + '<iframe class="shelf-pdf-frame" title="' + escapeAttr(child.name) + '" data-shelf-media="' + url + '"></iframe></div>';
    if (isOpaque(child)) return '<div class="shelf-preview-inner shelf-doc">' + kicker + '<h1 class="shelf-title">' + escText(child.name) + "</h1>" + noPreview() + "</div>";
    return '<div class="shelf-preview-inner shelf-doc" data-shelf-child-doc="' + escapeAttr(child.relative) + '">' + kicker + '<h1 class="shelf-title">' + escText(child.name) + '</h1><p class="muted">' + escText(uiText.text("shelf.panes.reading-this-file")) + "</p></div>";
  }
  const rows = (item.children || []).map((entry) => "<p>" + escText(entry.relative) + "</p>").join("");
  return '<div class="shelf-preview-inner shelf-doc"><p class="shelf-kicker">' + escText(uiText.text("shelf.composer.folder")) + '</p><h1 class="shelf-title">' + escText(item.name) + '</h1><p class="muted">'
    + escText(item.reference_only ? uiText.text("shelf.panes.folder-name-only") : uiText.text("shelf.panes.open-folder", { count: (item.children || []).length })) + "</p>" + rows + "</div>";
}

function previewPane(page: ShelfPage, item: Item | null | undefined, kicker?: string): string {
  if (item && isFailed(item) && !hasFile(item)) return failedPane(page, item);
  if (item && item.kind === "folder") return folderPane(page, item);
  if (!item) return '<div class="shelf-preview-inner shelf-doc"><p class="shelf-kicker">' + escText(kicker || uiText.text("shelf.panes.source")) + '</p><p class="muted">' + escText(uiText.text("shelf.panes.the-source-material-is-no")) + "</p></div>";
  const label = kicker || item.name;
  // No copy to show, or a document nothing is read out of: say which, and ask for nothing.
  const closed = item.reference_only ? UNREAD.reference_only : item.sensitive && isOpaque(item) ? UNREAD.sensitive : null;
  if (closed) return '<div class="shelf-preview-inner shelf-doc"><p class="shelf-kicker">' + escText(label) + "</p>" + muted(uiText.text(closed)) + "</div>";
  if (item.kind === "pdf") {
    const text = item.preview_text ? '<div class="shelf-doc" style="margin-top:24px"><p class="muted">' + escText(item.preview_text) + "</p></div>" : "";
    return '<div class="shelf-preview-inner"><p class="shelf-kicker">' + escText(label) + '</p><iframe class="shelf-pdf-frame" title="' + escapeAttr(item.name) + '" data-shelf-media="' + fileUrl(page, item.item_id) + '"></iframe>' + text + "</div>";
  }
  if (item.kind === "image") return '<div class="shelf-preview-inner"><p class="shelf-kicker">' + escText(label) + '</p><img alt="' + escapeAttr(item.name) + '" data-shelf-media="' + fileUrl(page, item.item_id) + '"></div>';
  if (isOpaque(item)) {
    const heading = page.compare ? '<p class="shelf-kicker">' + escText(label) + "</p>" : "";
    return '<div class="shelf-preview-inner shelf-doc" data-shelf-document="' + escapeAttr(item.item_id) + '">' + heading + usePane(item) + '<div class="shelf-reading">' + contentHtml(muted(uiText.text("shelf.panes.reading-this-file"))) + "</div></div>";
  }
  const text = page.textCache.get(item.item_id) ?? item.preview_text ?? "";
  return '<div class="shelf-preview-inner shelf-doc" data-shelf-read="' + escapeAttr(item.item_id) + '"><p class="shelf-kicker">' + escText(label) + "</p>" + usePane(item) + nextStep(item) + '<div class="shelf-reading">' + contentHtml(page.reading.render(item, text)) + "</div></div>";
}

function editorHtml(page: ShelfPage, item: Item): string {
  const ext = String(item.name || "").split(".").pop()?.toLowerCase() ?? "";
  const code = ext !== "md" && ext !== "txt" && ext !== "markdown";
  return '<div class="shelf-editor-wrap"><p class="shelf-edit-hint">' + escText(uiText.text("shelf.panes.editing-a-copy-the-original")) + '</p><p class="shelf-edit-hint" data-shelf-edit-status role="status" hidden></p><textarea class="shelf-editor' + (code ? " is-code" : "") + '" data-shelf-editor spellcheck="false">' + escText(page.editDraft) + "</textarea></div>";
}

export function focusEditor(page: ShelfPage): void {
  const editor = page.preview.querySelector<HTMLTextAreaElement>("[data-shelf-editor]");
  if (!editor) return;
  editor.focus();
  const end = editor.value.length;
  editor.setSelectionRange(end, end);
}

/** Saves the items' copies to the computer in a browser, where the desktop would hand the files over. False when the person let them go. */
export async function saveCopies(page: ShelfPage, items: readonly Item[]): Promise<boolean> {
  const fallback = uiText.text("shelf.preview.could-not-read-this-copy");
  return page.host.downloadAll(await Promise.all(items.map(async item => {
    const response = await molisWorkRequest<Response>(fileUrl(page, item.item_id), { as: "response", scope: page.lifetime, fallback });
    if (!response.ok) throw new Error(fallback);
    return { blob: await response.blob(), filename: item.name || "" };
  })));
}

/** The whole copy as text. A copy that cannot be read is said in Shelf's own words, whatever the Host answered. */
async function readFullText(page: ShelfPage, item: Item, beginEdit = false): Promise<string> {
  const version = page.textVersion;
  const fallback = uiText.text("shelf.preview.could-not-read-this-copy");
  const { text, response } = await readText(page, fileUrl(page, item.item_id), fallback);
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

/** Only the current document owns the shared pager. A comparison reads the whole source. */
async function fillDocument(page: ShelfPage, node: HTMLElement, number?: number): Promise<void> {
  const id = node.dataset.shelfDocument!, body = node.querySelector<HTMLElement>(".shelf-reading")!;
  if (node.ariaBusy === "true") return;
  const deck = !page.compare && itemById(page, id)?.name.toLowerCase().endsWith(".pptx");
  const at = number ?? page.slideNumbers.get(id) ?? 1;
  const fallback = uiText.text("shelf.preview.could-not-read-this-copy");
  const signal = page.documentReads.signal;
  node.ariaBusy = "true";
  try {
    const saved = page.documents.get(id);
    const view = saved && (deck ? saved.slide?.number === at : !saved.slide) ? saved
      : await molisWorkRequest<DocumentView>(page.api + "/items/" + encodeURIComponent(id) + "/text" + (deck ? "?slide=" + at : ""), { scope: page.lifetime, signal, fallback });
    if (!node.isConnected || signal.aborted) return;
    page.documents.set(id, view);
    if (view.slide) {
      page.slideNumbers.set(id, view.slide.number);
      showSlide(page, body, view.slide, view.text);
    } else setContentHtml(body, view.text ? page.reading.markdown(view.text) : noPreview());
    if (view.truncated) body.insertAdjacentHTML("beforeend", muted(uiText.text("shelf.panes.document-start")));
    page.preview.scrollTop = 0;
    if (!number) revealShelfPreview(page);
  } catch (error) {
    if (!isAbort(error) && node.isConnected && !signal.aborted) molisWorkRequest.show(body, error, fallback, { retry: () => { void fillDocument(page, node, number); } });
  } finally { node.ariaBusy = "false"; }
}

export function turnSlide(page: ShelfPage, step: number): void {
  const node = page.preview.querySelector<HTMLElement>("[data-shelf-document]");
  const slide = node && page.documents.get(node.dataset.shelfDocument!)?.slide;
  if (node && slide && !page.compare && slide.number + step >= 1 && slide.number + step <= slide.total)
    void fillDocument(page, node, slide.number + step);
}

function fillReading(page: ShelfPage): void {
  const { preview, host, reading } = page;
  for (const node of preview.querySelectorAll<HTMLElement>("[data-shelf-document]")) void fillDocument(page, node);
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
    .then(({ text }) => {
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

/** Keep the file and tools visible together when they fit, otherwise align the file at the top. */
function revealShelfPreview(page: ShelfPage): void {
  const row = page.directory.querySelector<HTMLElement>(".shelf-row[aria-expanded=true]");
  if (!row || !page.stageWorkspace || page.stageWorkspace.hidden || page.directory.classList.contains("is-detail")) return;
  const list = page.directory.querySelector<HTMLElement>(".shelf-side-scroll")!;
  const frame = list.getBoundingClientRect(), top = row.getBoundingClientRect().top;
  const bottom = page.stageWorkspace.getBoundingClientRect().bottom;
  const delta = Math.min(top - frame.top, Math.max(0, bottom - frame.bottom));
  if (delta) list.scrollTop += delta;
}

export function syncOpenRow(page: ShelfPage): void {
  const { directory, selected, selClip, selectedChild } = page;
  directory.querySelector(".shelf-row[aria-expanded]")?.removeAttribute("aria-expanded");
  if (page.bench.dataset.expanded !== "true") return;
  const row = [...directory.querySelectorAll<HTMLElement>(".shelf-row.is-on")].find(entry => selClip
    ? entry.dataset.shelfClip === selClip.clip_id
    : entry.dataset.shelfItem === selected?.item_id && entry.dataset.shelfChild === selectedChild?.relative);
  row?.setAttribute("aria-expanded", "true");
}

export function expandShelfStage(page: ShelfPage, expanded: boolean): void {
  page.bench.dataset.expanded = expanded ? "true" : "false";
  if (page.stageWorkspace) page.stageWorkspace.hidden = !expanded;
  if (!expanded) page.bench.classList.remove("is-reading");
  syncOpenRow(page);
  syncShelfLayout(page);
  if (expanded) revealShelfPreview(page);
  const chrome = page.bench.querySelector<HTMLElement>("[data-shelf-chrome]");
  if (chrome && expanded) chrome.hidden = false;
}
export const syncShelfStage = (page: ShelfPage): void => expandShelfStage(page, Boolean(page.selected || page.selClip));

function syncChrome(page: ShelfPage): void {
  const { bench, selected, selClip } = page;
  const chrome = bench.querySelector<HTMLElement>("[data-shelf-chrome]");
  const title = bench.querySelector<HTMLElement>("[data-shelf-chrome-title]");
  const tag = bench.querySelector("[data-shelf-chrome-tag]");
  if (chrome) chrome.hidden = !(selected || selClip) && bench.dataset.expanded !== "true";
  if (title) title.textContent = title.title = selClip ? clipLabel(selClip) : (selected ? selected.name : "");
  if (!tag) return;
  const group = selected?.group === "result" ? uiText.text("shelf.preview.result") : uiText.text("shelf.preview.material");
  tag.textContent = selClip ? uiText.text("shelf.preview.clipboard") : (selected ? group + " · " + cap(selected.kind) : "");
}

function syncButtons(page: ShelfPage): void {
  const { bench, host, selected, selClip, projectPrefix, editing } = page;
  const busy = stageBusy(page);
  const on = (selector: string) => bench.querySelector<HTMLElement>(selector);
  // Keep file actions within reach on both mouse and touch.
  const open = on("[data-shelf-open-file]");
  if (open) open.hidden = !host.nativeFiles || !hasFile(selected) || selected.group === "result" ||
    selected.kind === "folder" || Boolean(selClip || editing || page.selectedChild);
  const copyBtn = on("[data-shelf-copy-file]");
  if (copyBtn) {
    copyBtn.hidden = !hasFile(selected) || Boolean(selClip || editing) || isChildPreview(page) || (!host.nativeFiles && selected.kind === "folder");
    copyBtn.title = host.nativeFiles ? uiText.text("shelf.preview.copy-file") : uiText.text("shelf.preview.download-file");
    copyBtn.setAttribute("aria-label", copyBtn.title);
    copyBtn.innerHTML = host.nativeFiles ? icon("copy") : icon("download");
  }
  const deletion = on("[data-shelf-file-action=delete]")!;
  deletion.hidden = Boolean(editing || page.selectedChild || !(selected || selClip));
  deletion.textContent = !hasFile(selected) ? uiText.text("shelf.rows.delete-entry") : uiText.text("shelf.rows.delete-copy");
  on("[data-shelf-file-action=copy]")!.hidden = !selClip;
  const hide = on("[data-shelf-file-action=hide]")!;
  hide.hidden = deletion.hidden || !selected;
  hide.textContent = hasFile(selected) ? uiText.text("shelf.rows.hide-from-list-keep-the") : uiText.text("shelf.rows.hide-record");
  on("[data-shelf-arrange]")!.hidden = selected?.group !== "material" || isChildPreview(page);
  const putBtn = on("[data-shelf-put='']");
  if (putBtn) putBtn.hidden = !hasFile(selected) || Boolean(selClip || selected.sensitive) || isChildPreview(page);
  const materialBtn = on("[data-shelf-project-material]");
  if (materialBtn) {
    materialBtn.hidden = !projectPrefix || Boolean(selClip) || !hasFile(selected) || Boolean(selected.sensitive) || selected.kind === "folder";
    (materialBtn as HTMLButtonElement).disabled = busy;
  }
  const original = on("[data-shelf-original-artifact]"), gone = on("[data-shelf-origin-gone]");
  const source = selected?.artifact_source;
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
    editBtn.title = editing ? uiText.text("shelf.preview.done-editing") : uiText.text("shelf.preview.edit-copy");
    editBtn.setAttribute("aria-label", editBtn.title);
    editBtn.innerHTML = editing ? escText(editBtn.title) : icon("edit");
    editBtn.classList.toggle("is-on", editing);
    editBtn.setAttribute("aria-pressed", editing ? "true" : "false");
  }
}

function syncStage(page: ShelfPage): void {
  const { stage, bench, selected, selClip, compare } = page;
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
  syncShelfContext(page);
}

export function syncShelfContext(page: ShelfPage): void {
  const { bench, host, selected, selClip } = page;
  const context: Record<string, unknown> = { plugin_id: host.pluginId, surface_title: uiText.text("shelf.directory.name") };
  if (selected && !selClip && !selected.sensitive && !page.selectedChild) {
    const revision = itemById(page, selected.item_id)?.edited_hash ?? selected.origin_hash;
    context.object = { kind: "shelf_item", id: selected.item_id, version: selected.status + ":" + revision, title: selected.name };
  }
  bench.setAttribute("data-assistant-context", JSON.stringify(context));
}

function paintComparison(page: ShelfPage, selected: Item): void {
  const sources = comparisonSources(page);
  if (!page.compareSourceId || !sources.some((item) => item.item_id === page.compareSourceId)) page.compareSourceId = sources[0]?.item_id ?? null;
  const source = sources.find((item) => item.item_id === page.compareSourceId) || null;
  const nav = sources.length > 1
    ? '<div class="shelf-compare-nav">' + sources.map((item) => '<button type="button" class="shelf-source' + (item.item_id === source?.item_id ? " is-on" : "") + '" data-shelf-source="' + escapeAttr(item.item_id) + '">' + escText(item.name) + "</button>").join("") + "</div>"
    : "";
  page.preview.innerHTML = '<div class="shelf-compare" data-shelf-compare-layout>'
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
  if (!page.lifetime.alive) return;
  bench.querySelector<HTMLElement>("[data-shelf-more-menu]:popover-open")?.hidePopover();
  page.zooms.splice(0).forEach(zoom => zoom.dispose());
  page.documentReads.abort();
  bench.querySelector<HTMLElement>("[data-shelf-pager]")!.hidden = true;
  preview.scrollTop = 0;
  page.documentReads = new AbortController();
  if (stage.classList.contains("is-run")) {
    page.pending = null;
    releaseRun(page);
  }
  stage.classList.remove("is-confirm", "is-run", "is-fail");
  const line = bench.querySelector<HTMLElement>("[data-shelf-run-line]");
  if (line) line.hidden = true;
  syncStage(page);
  if (page.compare && selected?.group === "result") { paintComparison(page, selected); return; }
  if (selClip) {
    preview.innerHTML = '<div class="shelf-preview-inner shelf-doc"><div class="shelf-plain" aria-label="' + escapeAttr(uiText.text("shelf.preview.selecting-only-previews")) + '">' + escText(selClip.body) + '</div></div><p class="shelf-clip-foot">' + escText(uiText.text("shelf.preview.previewing-a-saved-clip-add")) + "</p>";
    renderBar(page, "clipboard");
    return;
  }
  if (!selected) {
    const shelved = (snapshot.materials || []).length > 0;
    preview.replaceChildren();
    renderBar(page, shelved ? "none" : "empty");
    return;
  }
  preview.innerHTML = page.editing && isEditable(selected) ? editorHtml(page, selected) : previewPane(page, selected);
  renderBar(page, selected.group === "result" ? "result" : selected.kind);
  focusEditor(page);
  fillChildDoc(page);
  fillReading(page);
}

function editBody(text: string, hash: string) {
  const body = { text, expected_content_hash: hash };
  if (new TextEncoder().encode(JSON.stringify(body)).length > SHELF_WRITE_BODY_BYTES) {
    throw new Error(uiText.text("shelf.edit.json-buffer-limit", { bytes: SHELF_WRITE_BODY_BYTES }));
  }
  return body;
}

/** Saves the copy being edited; saves go one after another, and a failure stays on the page with the typed text. */
export async function saveCopy(page: ShelfPage, id: string | undefined, text: string): Promise<void> {
  if (!id) return;
  const base = page.editBase;
  const next = page.editWrites.catch(() => undefined).then(async () => {
    if (base?.id === id && base.text === text) return;
    const before = page.snapshot;
    const payload = await post<SnapshotAnswer & { content_hash: string }>(page, "/items/" + encodeURIComponent(id) + "/edit", editBody(text, base?.id === id ? base.hash : ""));
    if (base?.id === id) { base.hash = payload.content_hash; base.text = text; }
    return { before, payload };
  });
  page.editWrites = next;
  try {
    const saved = await next;
    if (!saved || !page.lifetime.alive) return;
    const { before, payload } = saved;
    // A save acknowledges one copy. A later drop or another window may already have changed the list.
    const moved = page.snapshot !== before;
    if (!moved) page.snapshot = payload.snapshot;
    page.loadVersion++;
    page.textVersion++;
    page.textCache.clear();
    const current = itemById(page, id);
    const matches = current && (current.edited_hash ?? current.origin_hash) === payload.content_hash;
    if (base?.id === id) base.checkList = moved && !!current && !matches;
    if (matches) page.textCache.set(id, text);
    if (page.selected?.item_id !== id) return;
    if (matches) {
      page.selected = current;
      syncStage(page);
    }
    const status = page.preview.querySelector<HTMLElement>("[data-shelf-edit-status]");
    if (status) status.hidden = true;
  } catch (error) {
    if (!page.lifetime.alive) return;
    const status = page.preview.querySelector<HTMLElement>("[data-shelf-edit-status]");
    if (page.selected?.item_id === id && status && !isAbort(error)) {
      status.hidden = false;
      status.dataset.mwState = "failed";
      const retry = () => { if (page.selected?.item_id === id) void flushEdit(page).catch(() => {}); };
      molisWorkRequest.show(status, error, uiText.text("shelf.request.shelf-request-failed"), { retry, retry_save: retry });
      status.prepend(uiText.text("shelf.edit.the-copy-was-not-saved"), " ");
    }
    throw error;
  }
}

export async function flushEdit(page: ShelfPage): Promise<void> {
  const base = page.editBase;
  while (page.editing && base && page.editBase === base && page.lifetime.alive) {
    if (page.editTimer) { page.lifetime.clearTimeout(page.editTimer); page.editTimer = 0; }
    const editor = page.preview.querySelector<HTMLTextAreaElement>("[data-shelf-editor]");
    if (!editor) return;
    const text = editor.value;
    await saveCopy(page, base.id, text);
    // The person can keep typing before the save answers. Drain that edit before leaving.
    if (editor.value === text && !page.editTimer) return;
  }
}

export async function startEdit(page: ShelfPage): Promise<void> {
  const item = page.selected;
  if (!item || !isEditable(item) || stageBusy(page) || page.editLoading) return;
  beginSelection(page);
  page.editLoading = true;
  const button = page.bench.querySelector<HTMLButtonElement>("[data-shelf-edit]");
  if (button) button.disabled = true;
  try {
    const text = await readFullText(page, item, true);
    // Back in the list meanwhile, picking it there does not open it: an editor nobody sees would save over whatever is picked next.
    if (page.selected?.item_id !== item.item_id || page.selClip || page.bench.dataset.expanded !== "true") return;
    editBody(text, page.editBase?.hash ?? "");
    page.editDraft = text;
    page.editing = true;
    paintPreview(page);
  } catch (error) {
    if (!page.lifetime.alive) return;
    if (!isAbort(error)) page.stickyHint = { error };
    renderBar(page, page.lastBarKind);
  } finally {
    page.editLoading = false;
    if (button) button.disabled = false;
  }
}
