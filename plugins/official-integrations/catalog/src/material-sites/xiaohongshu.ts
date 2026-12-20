import { ActionError, isPlatformTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SiteReader, SiteReadPorts } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { materialSourceErrors, type MaterialSourceContent } from "@molis-ai/molis-work-contracts/services/materials";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { array, desktopHeaders, publicHttps, domain, firstString, materialSourceEmbeddedJSON, object, pageHtml, safeReferer, siteErrors } from "./shared.js";
import { rssMaterialText } from "./words.js";

// R8: integration catalog data. Limits for reading this site's embedded state, note and gallery (E3).
const notePolicy = { depth: 16, nodes: 50_000, bodyChars: 200_000, tagChars: 100, images: 20, imageBytes: 25 * 1024 * 1024 };
// R8: Xiaohongshu's public note URLs and embedded state field names.
function noteId(url: URL): string | null {
  if (url.protocol !== "https:" || !domain(url.hostname, "xiaohongshu.com")) return null;
  const match = url.pathname.match(/^\/(?:explore|discovery\/item)\/([A-Za-z\d_-]{1,128})\/?$/u);
  return match?.[1] ?? null;
}
function walk(root: unknown, accept: (value: Record<string, unknown>) => unknown): unknown {
  let visited = 0;
  function visit(value: unknown, depth: number): unknown {
    if (depth > notePolicy.depth || ++visited > notePolicy.nodes) return undefined;
    if (Array.isArray(value)) { for (const child of value) { const result = visit(child, depth + 1); if (result !== undefined) return result; } return undefined; }
    const record = object(value); const found = accept(record); if (found !== undefined) return found;
    for (const key of Object.keys(record).sort()) { const result = visit(record[key], depth + 1); if (result !== undefined) return result; } return undefined;
  }
  return visit(root, 0);
}
interface MaterialXiaohongshuPayload { id: string; title?: string; body?: string; tags: string[]; images: string[]; kind: "image" | "video" }
function parseNote(html: string, expectedID: string): MaterialXiaohongshuPayload {
  const root = materialSourceEmbeddedJSON(html, "__INITIAL_STATE__");
  // Xiaohongshu sometimes returns only a login/challenge page. Both outcomes refuse extraction.
  // R8: classify third-party login/challenge text only when no structured state was returned.
  if (!root) throw (/登录|login|captcha|验证/iu.test(html) ? materialSourceErrors.restricted : materialSourceErrors.unavailable)("No readable public note data", { key: "rss.material.error.page-unreadable" });
  const rootObject = object(root); let chosen: Record<string, unknown> | undefined;
  for (const container of [object(rootObject.note).noteDetailMap, rootObject.noteDetailMap]) {
    const entry = object(object(container)[expectedID]); if (Object.keys(entry).length === 0) continue;
    const note = Object.keys(object(entry.note)).length ? object(entry.note) : entry;
    const embeddedID = firstString(note, ["noteId", "noteID", "note_id"]); if (!embeddedID || embeddedID === expectedID) { chosen = note; break; }
  }
  chosen ??= walk(root, value => firstString(value, ["noteId", "noteID", "note_id"]) === expectedID ? value : undefined) as Record<string, unknown> | undefined;
  if (!chosen) throw siteErrors.note_mismatch("Requested note missing from page data", { key: "rss.material.error.note-mismatch" });
  const title = firstString(chosen, ["title", "displayTitle"])?.trim();
  const body = firstString(chosen, ["desc", "description"])?.trim().slice(0, notePolicy.bodyChars);
  const tags = [...new Set(array(chosen.tagList ?? chosen.tags).map(value => typeof value === "string" ? value : firstString(object(value), ["name", "title"])).filter((value): value is string => !!value).map(value => value.trim().slice(0, notePolicy.tagChars)))];
  const images = [...new Set(array(chosen.imageList ?? chosen.images).map(value => publicHttps(firstString(object(value), ["urlDefault", "urlPre", "url"]))).filter((value): value is string => !!value))];
  // Videos are not transcribed; all that matters is whether the note carries one: an https address under one of a video's stream keys
  // (a cover image's address elsewhere in the block does not count).
  const streamKeys = new Set(["masterurl", "backupurls", "streamurl", "urldefault", "urlpre", "url"]);
  let visited = 0;
  function hasVideoURL(value: unknown, key = "", depth = 0): boolean {
    if (depth > notePolicy.depth || ++visited > notePolicy.nodes) return false;
    if (typeof value === "string") return streamKeys.has(key.toLowerCase()) && !!publicHttps(value);
    if (Array.isArray(value)) return value.some(child => hasVideoURL(child, key, depth + 1));
    return Object.entries(object(value)).some(([name, child]) => hasVideoURL(child, name, depth + 1));
  }
  const declared = firstString(chosen, ["type", "noteType"]);
  return { id: expectedID, title, body, tags, images, kind: declared?.toLowerCase() === "video" || hasVideoURL(chosen.video ?? chosen.videoInfo) ? "video" : "image" };
}
function extensionFor(type: string): string {
  const mime = type.split(";")[0]!.toLowerCase();
  // R8: third-party MIME types and the JPEG fallback for an untyped gallery response.
  const types: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/gif": "gif" };
  if (types[mime]) return types[mime]!;
  if (mime && mime !== "application/octet-stream" && !mime.startsWith("image/")) throw siteErrors.invalid_media("Gallery response is not an image", { key: "rss.material.extract-failed" });
  return "jpg";
}
/** A public image the page shows, read for its text. Audio and video are not transcribed on this machine (batch 112). */
async function remoteImage(url: string, referer: string, ports: SiteReadPorts, maxBytes: number) {
  const response = await ports.fetch(url, { maxBytes, headers: { ...desktopHeaders, accept: "image/*,application/octet-stream", referer: safeReferer(referer) } });
  const extraction = await ports.extract({
    file_name: rssMaterialText(ports.locale, "rss.material.image-file", { ext: extensionFor(response.type) }),
    bytes: response.data,
  });
  return { extraction, bytes: response.data.length };
}
export const xiaohongshu: SiteReader = {
  async read(source, response, ports) {
    const expected = noteId(new URL(source));
    if (!expected) return null;
    const html = pageHtml(response);
    if (noteId(new URL(response.final_url)) !== expected) throw siteErrors.note_mismatch("Redirect changed the requested note ID", { key: "rss.material.error.note-mismatch" });
    const payload = parseNote(html, expected);
    const parts = [payload.title, payload.body, payload.tags.length ? rssMaterialText(ports.locale, "rss.material.topics", { tags: payload.tags.map(tag => `#${tag}`).join(" ") }) : undefined].filter((text): text is string => !!text);
    const issues: string[] = []; const pages: NonNullable<MaterialSourceContent["pages"]> = []; let acquired = 0; let bytes = 0; let hasMaterial = !!payload.body;
    if (payload.kind === "video") issues.push(ports.text("workbench.material.video-note-text"));
    else {
      if (payload.images.length > notePolicy.images) issues.push(ports.text("workbench.material.gallery-truncated", [{ name: "count", kind: "number", number: notePolicy.images }]));
      for (const [index, url] of payload.images.slice(0, notePolicy.images).entries()) {
        ports.signal.throwIfAborted();
        if (bytes >= notePolicy.imageBytes) {
          issues.push(ports.text("workbench.material.gallery-size-limit", [{ name: "size", kind: "number", number: notePolicy.imageBytes / (1024 * 1024) }]));
          break;
        }
        try {
          const result = await remoteImage(url, response.final_url, ports, notePolicy.imageBytes - bytes);
          bytes += result.bytes;
          acquired++;
          if (result.extraction.text.trim()) {
            hasMaterial = true;
            parts.push(`${rssMaterialText(ports.locale, "rss.material.image-heading", { index: index + 1 })}\n${result.extraction.text}`);
          }
          pages.push(...result.extraction.pages.map(page => ({ ...page, number: index + 1 })));
          issues.push(...result.extraction.coverage.issues);
        } catch (error) {
          ports.signal.throwIfAborted();
          if (error instanceof ActionError && !error.code.startsWith("material.")) throw error;
          // The fetch and extraction ports localize their own failures; never show raw developer error messages.
          const reason = error instanceof ActionError && error.text_key && isPlatformTextKey(error.text_key)
            ? ports.text(error.text_key, error.text_args ? textArgs(error.text_args) : undefined)
            : ports.text("workbench.material.extract-failed");
          issues.push(ports.text("workbench.material.gallery-image-failed", [
            { name: "index", kind: "number", number: index + 1 },
            { name: "reason", kind: "text", text: reason },
          ]));
          if ((error as { code?: string } | null)?.code === "material.native_unavailable") break;
        }
      }
      if (payload.images.length) issues.push(ports.text("workbench.material.images-text-only"));
    }
    const text = parts.filter(Boolean).join("\n\n");
    if (!text || !hasMaterial) throw siteErrors.insufficient("Note has no readable body or image text", { key: "rss.material.error.note-empty" });
    return { text, title: payload.title, source_url: source, status: response.status, provider: "xiaohongshu", extractor: "xiaohongshu-public-page", coverage: { status: issues.length ? "partial" : "sufficient", issues: [...new Set(issues)], processed_pages: acquired, total_pages: payload.kind === "video" ? 1 : payload.images.length }, pages };
  },
};
