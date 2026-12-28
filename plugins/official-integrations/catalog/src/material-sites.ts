import { ActionError, defineErrorCodes, isPlatformTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SiteReader, SiteReadPorts, SiteResponse } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { materialSourceErrors, type MaterialSourceContent } from "@molis-ai/molis-work-contracts/services/materials";
import { blobFromBytes, decodeMaterialHTMLEntities } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { rssLocales } from "./locale-files.js";
import { serviceWords } from "./provider-words.js";

const { saysIn: rssMaterialText } = serviceWords("92a2b080-d770-485a-b695-0bac9e9c0c46", "rss", rssLocales);

const siteErrors = defineErrorCodes("material.source", {
  subtitles_missing: "invalid",
  insufficient: "invalid",
  invalid_json: "invalid",
  invalid_media: "invalid",
  note_mismatch: "invalid",
  redirect_mismatch: "invalid",
});

// R8: third-party representation fallback used by these two public sites.
const desktopHeaders = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36" };

function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function firstString(value: Record<string, unknown>, keys: string[]): string | undefined { return keys.map(key => value[key]).find((part): part is string => typeof part === "string"); }
function domain(host: string, base: string): boolean { return host === base || host.endsWith(`.${base}`); }
function safeReferer(value: string): string { const url = new URL(value); url.search = ""; url.hash = ""; return url.href; }

function pageHtml(response: SiteResponse): string {
  if (!/text\/html|application\/xhtml\+xml/iu.test(response.type)) throw materialSourceErrors.unsupported("Source did not return HTML", { key: "rss.material.error.page-unreadable" });
  return new TextDecoder().decode(response.data);
}

/** Balanced JSON extraction with literal-only undefined handling. Never executes source JavaScript. */
function materialSourceEmbeddedJSON(html: string, name: string): unknown | null {
  const marker = html.indexOf(name); if (marker < 0) return null;
  // R8: integration parsing budget for third-party embedded state (marker distance and scanned characters).
  const brace = html.indexOf("{", marker + name.length); if (brace < 0 || brace - marker > 300) return null;
  let depth = 0; let quoted = false; let escaped = false; let end = -1;
  for (let index = brace; index < html.length && index - brace <= 2_000_000; index++) {
    const char = html[index];
    if (quoted) { if (escaped) escaped = false; else if (char === "\\") escaped = true; else if (char === '"') quoted = false; continue; }
    if (char === '"') quoted = true; else if (char === "{") depth++; else if (char === "}" && --depth === 0) { end = index + 1; break; }
  }
  if (end < 0) return null;
  const raw = html.slice(brace, end); let sanitized = ""; quoted = false; escaped = false;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    if (quoted) { sanitized += char; if (escaped) escaped = false; else if (char === "\\") escaped = true; else if (char === '"') quoted = false; continue; }
    if (char === '"') { quoted = true; sanitized += char; continue; }
    if (raw.startsWith("undefined", index) && !/[\w$]/u.test(raw[index - 1] ?? " ") && !/[\w$]/u.test(raw[index + 9] ?? " ")) { sanitized += "null"; index += 8; } else sanitized += char;
  }
  // A page whose embedded state does not parse has no state to read; the caller tries the page's other representations.
  try { return JSON.parse(sanitized); } catch { return null; }
}

function publicHttps(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = URL.parse(value.startsWith("//") ? "https:" + value : value);
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
}

// R8: Bilibili catalog data. The public video reader's minimum usable transcript and processing budgets (E3).
const subtitlesPolicy = { minSegments: 30, minLetters: 200, maxSegments: 10_000, maxSegmentChars: 200_000, maxSeconds: 604_800, responseBytes: 2_000_000 };

// R8: third-party public video and short-link URL formats.
function isBilibiliVideoUrl(url: URL): boolean {
  return url.protocol === "https:" && (url.hostname === "b23.tv" || (domain(url.hostname, "bilibili.com") && url.pathname.startsWith("/video/")));
}

function responseJSON(response: SiteResponse): unknown {
  try { return JSON.parse(new TextDecoder().decode(response.data)); }
  catch { throw siteErrors.invalid_json("Invalid Bilibili response JSON", { key: "rss.material.error.page-unreadable" }); }
}

function metadata(html: string, property: string): string | undefined {
  for (const match of html.matchAll(/<meta\b[^>]*>/giu)) {
    const tag = match[0]; const key = tag.match(/(?:property|name)\s*=\s*["']([^"']+)["']/iu)?.[1];
    if (key?.toLowerCase() === property.toLowerCase()) { const content = tag.match(/content\s*=\s*["']([^"']+)["']/iu)?.[1]; return content ? decodeMaterialHTMLEntities(content) : undefined; }
  }
  return undefined;
}

function apiData(response: SiteResponse): Record<string, unknown> {
  // R8: third-party player API status codes and response fields.
  const json = object(responseJSON(response)); if (typeof json.code === "number" && json.code !== 0) throw ([-403, 403, -101, -412].includes(json.code) ? materialSourceErrors.restricted : materialSourceErrors.unavailable)("Bilibili refused the public player request", { key: "rss.material.error.video-unreadable" });
  return object(json.data);
}

const bilibili: SiteReader = {
  async read(source, response, ports) {
    const requested = new URL(source);
    if (!isBilibiliVideoUrl(requested)) return null;
    ports.signal.throwIfAborted();
    const html = pageHtml(response);
    const final = new URL(response.final_url);
    if (!isBilibiliVideoUrl(final) || final.hostname === "b23.tv") throw siteErrors.redirect_mismatch("Short link did not resolve to a Bilibili video", { key: "rss.material.error.video-redirect" });
    const state = object(materialSourceEmbeddedJSON(html, "__INITIAL_STATE__")); const video = object(state.videoData); const bvid = video.bvid ?? state.bvid; const cid = Number(video.cid ?? state.cid);
    if (typeof bvid !== "string" || !/^BV[A-Za-z\d]+$/u.test(bvid) || !Number.isSafeInteger(cid) || cid <= 0) throw materialSourceErrors.unavailable("Missing or invalid Bilibili video identifiers", { key: "rss.material.error.video-unreadable" });
    // R8: a Bilibili video URL may specify a BV id. A short link and an av id have no BV id to compare.
    for (const url of [requested, final]) {
      const expected = url.hostname === "b23.tv" ? undefined : /^\/video\/(BV[A-Za-z\d]+)(?:\/|$)/u.exec(url.pathname)?.[1];
      if (expected && expected !== bvid) throw siteErrors.redirect_mismatch("Video ID differs from the page data", { key: "rss.material.error.video-mismatch" });
    }
    const query = new URLSearchParams({ bvid, cid: String(cid) }); const headers = { ...desktopHeaders, referer: safeReferer(response.final_url) };
    const playerResponse = await ports.fetch(`https://api.bilibili.com/x/player/v2?${query}`, { headers });
    ports.signal.throwIfAborted();
    const player = apiData(playerResponse);
    let preferred: Intl.Locale;
    try { preferred = new Intl.Locale(ports.locale || "en"); } catch { preferred = new Intl.Locale("en"); }
    function rank(language: unknown): number {
      if (typeof language !== "string") return 2;
      // R8: Bilibili prefixes automatically generated subtitle language tags with "ai-".
      const tag = language.toLowerCase().replace(/^ai-/u, "");
      if (tag === preferred.baseName.toLowerCase()) return 0;
      return tag.split("-")[0] === preferred.language ? 1 : 2;
    }
    const subtitles = array(object(player.subtitle).subtitles).map(object).sort((a, b) => rank(a.lan) - rank(b.lan));
    for (const subtitle of subtitles) {
      ports.signal.throwIfAborted(); const subtitleURL = publicHttps(subtitle.subtitle_url); if (!subtitleURL) continue;
      try {
        const subtitleResponse = await ports.fetch(subtitleURL, { maxBytes: subtitlesPolicy.responseBytes, headers });
        ports.signal.throwIfAborted();
        const value = object(responseJSON(subtitleResponse));
        const body = array(value.body);
        let shortened = false;
        const segments = body.slice(0, subtitlesPolicy.maxSegments).map(object).flatMap(row => {
          const original = typeof row.content === "string" ? row.content.trim() : "";
          const text = cutHead(original, subtitlesPolicy.maxSegmentChars);
          const start = Number(row.from ?? 0), end = Number(row.to ?? start);
          if (!text || !Number.isFinite(start) || start < 0 || start > subtitlesPolicy.maxSeconds
            || !Number.isFinite(end) || end > subtitlesPolicy.maxSeconds) return [];
          if (text.length < original.length) shortened = true;
          return [{ start_seconds: start, end_seconds: Math.max(start, end), text }];
        });
        const letters = segments.reduce((count, segment) => count + (segment.text.match(/\p{L}/gu)?.length ?? 0), 0);
        if (segments.length < subtitlesPolicy.minSegments || letters < subtitlesPolicy.minLetters) continue;
        const issues = body.length > subtitlesPolicy.maxSegments
          ? [ports.text("workbench.material.subtitles-truncated", [{ name: "count", kind: "number", number: subtitlesPolicy.maxSegments }])] : [];
        if (shortened) issues.push(rssMaterialText(ports.locale, "rss.material.subtitle-shortened"));
        return {
          text: segments.map(segment => rssMaterialText(ports.locale, "rss.material.subtitle-line", { start: segment.start_seconds, end: segment.end_seconds, text: segment.text })).join("\n"),
          title: typeof video.title === "string" ? video.title : metadata(html, "og:title"),
          source_url: source, status: response.status, provider: "bilibili", extractor: "bilibili-public-subtitles", segments,
          coverage: { processed_pages: 1, total_pages: 1, status: issues.length ? "partial" : "sufficient", issues },
        };
      } catch (error) {
        ports.signal.throwIfAborted();
        if (!(error instanceof ActionError) || !error.code.startsWith("material.source.") || error.kind === "forbidden" || error.kind === "cancelled") throw error;
      }
    }
    throw siteErrors.subtitles_missing("No usable public subtitles", { key: "common.error.subtitles-missing" });
  },
};

// R8: integration catalog data. Limits for reading this site's embedded state, note and gallery (E3).
const notePolicy = { depth: 16, nodes: 50_000, bodyChars: 200_000, tagChars: 100, images: 20, imageBytes: 25 * 1024 * 1024 };

// R8: Xiaohongshu's public note URLs and embedded state field names.
function noteId(url: URL): string | null {
  if (url.protocol !== "https:" || !domain(url.hostname, "xiaohongshu.com")) return null;
  const match = url.pathname.match(/^\/(?:explore|discovery\/item)\/([A-Za-z\d_-]{1,128})\/?$/u);
  return match?.[1] ?? null;
}

function walkNote(root: unknown, accept: (value: Record<string, unknown>) => unknown): unknown {
  let visited = 0;
  function visit(value: unknown, depth: number): unknown {
    if (depth > notePolicy.depth || ++visited > notePolicy.nodes) return undefined;
    if (Array.isArray(value)) { for (const child of value) { const result = visit(child, depth + 1); if (result !== undefined) return result; } return undefined; }
    const record = object(value); const found = accept(record); if (found !== undefined) return found;
    for (const key of Object.keys(record).sort()) { const result = visit(record[key], depth + 1); if (result !== undefined) return result; } return undefined;
  }
  return visit(root, 0);
}

interface MaterialXiaohongshuPayload { id: string; title?: string; body?: string; tags: string[]; shortened: boolean; images: string[]; kind: "image" | "video" }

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
  chosen ??= walkNote(root, value => firstString(value, ["noteId", "noteID", "note_id"]) === expectedID ? value : undefined) as Record<string, unknown> | undefined;
  if (!chosen) throw siteErrors.note_mismatch("Requested note missing from page data", { key: "rss.material.error.note-mismatch" });
  const title = firstString(chosen, ["title", "displayTitle"])?.trim();
  let shortened = false;
  const bounded = (value: string, limit: number) => {
    const original = value.trim(), kept = cutHead(original, limit);
    if (kept.length < original.length) shortened = true;
    return kept;
  };
  const body = bounded(firstString(chosen, ["desc", "description"]) ?? "", notePolicy.bodyChars);
  const tags = [...new Set(array(chosen.tagList ?? chosen.tags).map(value =>
    bounded(typeof value === "string" ? value : firstString(object(value), ["name", "title"]) ?? "", notePolicy.tagChars)).filter(Boolean))];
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
  return { id: expectedID, title, body, tags, shortened, images, kind: declared?.toLowerCase() === "video" || hasVideoURL(chosen.video ?? chosen.videoInfo) ? "video" : "image" };
}

function extensionFor(type: string): string {
  const mime = type.split(";")[0]!.toLowerCase();
  // R8: third-party MIME types and the JPEG fallback for an untyped gallery response.
  const types: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/gif": "gif" };
  if (Object.hasOwn(types, mime)) return types[mime]!;
  if (mime && mime !== "application/octet-stream" && !mime.startsWith("image/")) throw siteErrors.invalid_media("Gallery response is not an image", { key: "rss.material.extract-failed" });
  return "jpg";
}

/** A public image the page shows, read for its text. Audio and video are not transcribed on this machine (batch 112). */
async function readImage(response: SiteResponse, ports: SiteReadPorts) {
  return ports.extract({
    file_name: rssMaterialText(ports.locale, "rss.material.image-file", { ext: extensionFor(response.type) }),
    blob: blobFromBytes(response.data),
  });
}

const xiaohongshu: SiteReader = {
  async read(source, response, ports) {
    const expected = noteId(new URL(source));
    if (!expected) return null;
    const html = pageHtml(response);
    if (noteId(new URL(response.final_url)) !== expected) throw siteErrors.note_mismatch("Redirect changed the requested note ID", { key: "rss.material.error.note-mismatch" });
    const payload = parseNote(html, expected);
    const parts = [payload.title, payload.body, payload.tags.length ? rssMaterialText(ports.locale, "rss.material.topics", { tags: payload.tags.map(tag => `#${tag}`).join(" ") }) : undefined].filter((text): text is string => !!text);
    const issues: string[] = []; const pages: NonNullable<MaterialSourceContent["pages"]> = []; let acquired = 0; let bytes = 0; let hasMaterial = !!payload.body;
    if (payload.shortened) issues.push(rssMaterialText(ports.locale, "rss.material.note-shortened"));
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
          const image = await ports.fetch(url, { maxBytes: notePolicy.imageBytes - bytes,
            headers: { ...desktopHeaders, accept: "image/*,application/octet-stream", referer: safeReferer(response.final_url) } });
          // A download counts toward the gallery's limit even when the file cannot be read.
          bytes += image.data.length;
          ports.signal.throwIfAborted();
          const extraction = await readImage(image, ports);
          ports.signal.throwIfAborted();
          acquired++;
          if (extraction.text.trim()) {
            hasMaterial = true;
            parts.push(`${rssMaterialText(ports.locale, "rss.material.image-heading", { index: index + 1 })}\n${extraction.text}`);
          }
          pages.push(...extraction.pages.map(page => ({ ...page, number: index + 1 })));
          issues.push(...extraction.coverage.issues);
        } catch (error) {
          ports.signal.throwIfAborted();
          if (error instanceof ActionError && (!error.code.startsWith("material.") || error.kind === "cancelled" || error.kind === "forbidden")) throw error;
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

export const siteReaders = { bilibili, xiaohongshu };
