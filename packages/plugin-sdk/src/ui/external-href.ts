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
