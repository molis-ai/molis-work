import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SiteResponse } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";

export const siteErrors = defineErrorCodes("material.source", {
  subtitles_missing: "invalid",
  insufficient: "invalid",
  invalid_json: "invalid",
  invalid_media: "invalid",
  note_mismatch: "invalid",
  redirect_mismatch: "invalid",
});

// R8: third-party representation fallback used by these two public sites.
export const desktopHeaders = { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36" };

export function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
export function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
export function firstString(value: Record<string, unknown>, keys: string[]): string | undefined { return keys.map(key => value[key]).find((part): part is string => typeof part === "string"); }
export function domain(host: string, base: string): boolean { return host === base || host.endsWith(`.${base}`); }
export function safeReferer(value: string): string { const url = new URL(value); url.search = ""; url.hash = ""; return url.href; }

export function pageHtml(response: SiteResponse): string {
  if (!/text\/html|application\/xhtml\+xml/iu.test(response.type)) throw materialSourceErrors.unsupported("Source did not return HTML", { key: "workbench.material.error.page-unreadable" });
  return new TextDecoder().decode(response.data);
}
/** Balanced JSON extraction with literal-only undefined handling. Never executes source JavaScript. */
export function materialSourceEmbeddedJSON(html: string, name: string): unknown | null {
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

export function publicHttps(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = URL.parse(value.startsWith("//") ? "https:" + value : value);
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
}
