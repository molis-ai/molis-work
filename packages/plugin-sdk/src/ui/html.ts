/** HTTP(S) display links only. Opening a link still requires a user action. */
export function safeExternalHref(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** A mail address the person linked in their own words; text from elsewhere never gets one (`safeExternalHref`). */
export function mailHref(value: unknown): string | null {
  return typeof value === "string" && /^mailto:[^\s\u0000-\u001f\u007f]+$/iu.test(value.trim()) ? value.trim() : null;
}

/** Local relative paths, fragments, queries, or HTTP(S) links only; blocks `javascript:`, `data:`, `//`, backslashes, and control chars (`C-05`). */
export function safeLocalHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\\]/u.test(trimmed)) return null;
  if (trimmed.startsWith("//")) return null;
  if (trimmed.startsWith("#") || trimmed.startsWith("?") || trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return trimmed;
  }
  if (/^[a-z][a-z0-9+.-]*:/iu.test(trimmed)) return safeExternalHref(trimmed);
  return trimmed;
}

export type AttrValue = string | number | boolean | undefined | null;

/** Top-level documents without an icon use an empty data URL to suppress the browser's implicit /favicon.ico request. */
export const NO_FAVICON_LINK = '<link rel="icon" href="data:,">';

/**
 * The one HTML escaper (sweep-20): `& < > " '`, so the result is safe in text and in an attribute quoted either way. It reads nothing
 * outside itself, so a page script written as a string carries this same function as `${escapeHtml}`.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char] ?? char);
}

/** Serialize a JSON value safely for inline `<script>` / HTML embedding (escapes `<`, `>`, `&`, U+2028, U+2029). */
export function safeJsonScriptLiteral(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) return "undefined";
  return json
    .replace(/</gu, "\\u003c")
    .replace(/>/gu, "\\u003e")
    .replace(/&/gu, "\\u0026")
    .replace(/\u2028/gu, "\\u2028")
    .replace(/\u2029/gu, "\\u2029");
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** Whether `name` can be written as an attribute name: not empty, and no whitespace, quote, `<`, `>`, `/`, `=` or control character. */
function attrNameWritable(name: string): boolean {
  if (!name || /[\s"'<>/=]/u.test(name)) return false;
  for (const char of name) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Values are escaped; names are written as they are, so a name that could end the attribute or the tag is refused. */
export function renderAttrs(attrs?: Record<string, AttrValue>): string {
  if (!attrs) return "";
  return Object.entries(attrs)
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([name, value]) => {
      if (!attrNameWritable(name)) throw new TypeError(`Invalid HTML attribute name: ${JSON.stringify(name)}`);
      return value === true ? ` ${name}` : ` ${name}="${escapeHtml(String(value))}"`;
    })
    .join("");
}

/**
 * The glyphs a page can draw with `icon()`. The drawings are the host page's sprite (`#icon-<name>`), not part of this package: a
 * name here that the host's sprite does not carry would draw nothing, so the host's table is typed `Record<PluginIconName, …>`
 * and cannot miss one. The seven `status-*` names draw a state ring instead of a sprite glyph. The list is also what a Manifest's view
 * `icon` is checked against (a name outside it is refused when the Manifest is read), so a package cannot name a glyph the host lacks.
 */
export const PLUGIN_ICON_NAMES = [
  "presentation", "flask", "status-todo", "status-progress", "status-waiting", "status-needs-you", "status-blocked",
  "status-done", "status-cancelled", "accepted", "activity", "alert", "archive", "arrow", "assistant", "back", "bell", "blocked",
  "board", "book", "bookmark", "brand", "bug", "calendar", "check", "chevron-down", "chevron-left", "chevron-right",
  "chevron-up", "circle-alert", "circle", "claim", "clipboard", "clock", "cloud", "code", "columns", "completed",
  "copy", "database", "dot", "download", "edit", "evidence", "external", "eye", "eye-off", "file", "filter", "flag",
  "folder", "folder-open", "folder-tree", "git-branch", "git-compare", "frame", "globe", "grid", "grip", "hash",
  "history", "home", "idea", "image", "impact", "inbox", "info", "input", "key", "library", "link", "list",
  "list-ordered", "lock", "logout", "mail", "maximize", "message", "mic", "minus", "moon", "more", "network", "note",
  "output", "package", "panel", "paperclip", "pause", "pin", "pin-off", "play", "plus", "question", "ready", "redo",
  "refresh", "rejected", "review", "risk", "rows", "rss", "save", "search", "send", "settings", "share", "shield",
  "sidebar", "sparkles", "star", "sun", "switch", "system", "tag", "target", "terminal", "text", "timer", "trash",
  "tree", "tune", "undo", "upload", "user", "waiting", "wand", "workflow", "x", "zap",
] as const;

export type PluginIconName = typeof PLUGIN_ICON_NAMES[number];
