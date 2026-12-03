export type AttrValue = string | number | boolean | undefined | null;

/** Top-level documents without an icon use an empty data URL to suppress the browser's implicit /favicon.ico request. */
export const NO_FAVICON_LINK = '<link rel="icon" href="data:,">';

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };
export const escapeHtml = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, char => ENTITIES[char]!);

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
