import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FilePreviewContent } from "@molis-ai/molis-work-design-system";
import type { FilesHost } from "./types.js";

export interface PreviewContent extends FilePreviewContent {
  source_url?: string;
  url?: string;
  raw?: string;
}

// Only same-origin relative paths and raster inline images: a preview never loads another site, a script scheme, control-char scheme-relative bypasses, or a script-bearing data URL (C-05/C-10).
export const safeUrl = (url: unknown) => {
  if (typeof url !== "string" || !url) return "";
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return "";
  }
  if (/^data:image\/(png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/= ]+$/.test(url)) return url;
  if (!/^\/(?![\/\\])/.test(url)) return "";
  if (typeof URL === "function") {
    try {
      const base = globalThis.location?.origin && globalThis.location.origin !== "null" ? globalThis.location.origin : "http://127.0.0.1";
      const parsed = new URL(url, base);
      if (parsed.origin !== base || !parsed.pathname.startsWith("/")) return "";
      return parsed.pathname + parsed.search + parsed.hash;
    } catch {
      return "";
    }
  }
  return url;
};
// PDF iframe is un-sandboxed so the built-in PDF viewer can render; restrict strictly to same-origin /api/side/files/raw?... (C-05/C-10).
const safePdfUrl = (url: unknown) => {
  const checked = safeUrl(url);
  if (!checked || checked.startsWith("data:")) return "";
  const q = checked.indexOf("?");
  if (q < 0 || q === checked.length - 1) return "";
  const pathname = checked.slice(0, q);
  const search = checked.slice(q).split("#")[0];
  if (/\\|%2f|%5c/i.test(pathname) || pathname.split("/").some((seg) => seg === "." || seg === "..")) return "";
  if (!/^(?:\/projects\/[^\/?#]+)?\/api\/side\/files\/raw$/.test(pathname)) return "";
  if (typeof URL === "function") {
    try {
      const base = globalThis.location?.origin && globalThis.location.origin !== "null" ? globalThis.location.origin : "http://127.0.0.1";
      const parsed = new URL(pathname + search, base);
      if (parsed.origin !== base || !/^(?:\/projects\/[^\/]+)?\/api\/side\/files\/raw$/.test(parsed.pathname) || parsed.search.length <= 1)
        return "";
      return parsed.pathname + parsed.search;
    } catch {
      return "";
    }
  }
  return pathname + search;
};
// The shared preview renderer (design system), the same one the 成果库 uses: Markdown, CSV as a table, plain text.
export function renderPreview(body: HTMLElement, { readText, kit: { renderFilePreview } }: FilesHost, file: PreviewContent, note?: string) {
  body.classList.remove("is-frame");
  // Where a handed-over page came from: the page itself opens again in the side panel's browser.
  const source = /^https?:\/\//.test(file.source_url || "")
    ? '<p class="side-files-source">' +
      esc(globalThis.t.text("workbench.side-panel-files.original-page")) +
      esc(globalThis.t.text("common.punctuation.label-separator")) +
      '<button class="side-files-link" type="button" data-side-files-action="source" data-url="' +
      esc(file.source_url) +
      '">' +
      esc(file.source_url) +
      "</button></p>"
    : "";
  const type = file.media_type || "text/plain";
  const safeFileUrl = safeUrl(file.url);
  const pdfUrl = safePdfUrl(file.url) || (file.encoding === "base64" ? safePdfUrl(file.raw) : "");
  const download =
    type === "text/plain" && safeFileUrl.startsWith("/")
      ? '<a class="side-files-link" download href="' +
        esc(safeFileUrl) +
        '">' +
        esc(readText("common.artifact.download-original-file")) +
        "</a>"
      : "";
  const head =
    source +
    download +
    (note ? '<p class="side-files-problem">' + esc(note) + "</p>" : "") +
    (file.truncated
      ? '<p class="side-files-truncated">' +
        esc(globalThis.t.text("workbench.side-panel-files.only-beginning-shown-open-its-plugin-full-content")) +
        "</p>"
      : "");
  if (type === "application/pdf" && pdfUrl) {
    body.classList.add("is-frame");
    body.innerHTML = head + '<iframe title="' + esc(file.title) + '" src="' + esc(pdfUrl) + '"></iframe>';
    return;
  }
  const bytes = file.encoding === "base64" && /^[A-Za-z0-9+/=\s]*$/.test(file.data) ? file.data.replace(/\s+/g, "") : null;
  const image = /^image\//.test(type) && (safeFileUrl ||
    (bytes && /^image\/(png|jpeg|gif|webp|avif)$/.test(type) ? "data:" + type + ";base64," + bytes : ""));
  if (image) {
    body.innerHTML = head + '<div class="side-files-image"><img alt="' + esc(file.title) + '" src="' + esc(image) + '"></div>';
    return window.molisMediaZoom?.(body.querySelector<HTMLElement>(".side-files-image")!, body.querySelector<HTMLImageElement>("img")!);
  }
  if (file.encoding === "base64") {
    // The raw viewer only serves PDFs and raster images. Offer the complete original as a download, never a truncated prefix.
    const original = bytes !== null && !file.truncated
      ? '<a class="side-files-link" download="' + esc(file.title) + '" href="data:application/octet-stream;base64,' + bytes + '">' +
        esc(readText("workbench.browser-ui.download-original-file")) + "</a>"
      : "";
    body.innerHTML =
      head +
      '<p class="side-files-note">' +
      esc(globalThis.t.text("workbench.side-panel-files.no-preview", { type })) +
      "</p>" + original;
    return;
  }
  body.innerHTML = head + (note && !file.data ? "" : renderFilePreview({ ...file, truncated: false }, { escape: esc, text: readText }));
}
