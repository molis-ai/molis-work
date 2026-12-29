/**
 * Shared stateless HTML content vocabulary and pure allowlist sanitizer (`BL-381`, `C-05`).
 * Zero dependencies, Node and browser safe; safe to embed directly with `.toString()` in client scripts.
 */
export const SAFE_HTML_CONTENT_TAGS = /* @__PURE__ */ Object.freeze([
  "p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol", "li",
  "strong", "em", "del", "code", "pre", "hr", "a", "table", "thead", "tbody", "tr", "th", "td",
  "details", "summary", "sup", "sub", "kbd",
] as const);

export const SAFE_HTML_NON_TEXT_TAGS = /* @__PURE__ */ Object.freeze([
  "script", "style", "textarea", "option", "xmp", "noscript", "template", "iframe", "object", "embed",
  "svg", "math", "form", "noembed", "noframes", "title", "plaintext",
] as const);

export interface HtmlSanitizeOptions {
  readonly allowedTags?: readonly string[];
  readonly nonTextTags?: readonly string[];
  readonly nestingLimit?: number;
}

/**
 * Linear-time allowlist HTML fragment sanitizer (`C-05`).
 * Self-contained with zero module-level references so callers can serialize it via `.toString()`.
 */
export function sanitizeHtmlFragment(html: string, options?: HtmlSanitizeOptions): string {
  const allowedTags = new Set(options?.allowedTags ?? [
    "p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol", "li",
    "strong", "em", "del", "code", "pre", "hr", "a", "table", "thead", "tbody", "tr", "th", "td",
    "details", "summary", "sup", "sub", "kbd",
  ]);
  const nonTextTags = new Set(options?.nonTextTags ?? [
    "script", "style", "textarea", "option", "xmp", "noscript", "template", "iframe", "object", "embed",
    "svg", "math", "form", "noembed", "noframes", "title", "plaintext",
  ]);
  const voidTags = new Set(["br", "hr"]);
  const nestingLimit = options?.nestingLimit ?? 30;
  const rawTextDrop = new Set(["script", "style", "textarea", "title", "xmp", "noembed", "noframes", "noscript", "plaintext"]);
  const attrAllow: Record<string, Set<string>> = {
    a: new Set(["href", "title"]),
    code: new Set(["class"]),
    details: new Set(["open"]),
    th: new Set(["colspan", "rowspan", "align"]),
    td: new Set(["colspan", "rowspan", "align"]),
  };
  const escapeText = (value: string) => value.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escapeAttr = (value: string) => value
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
  const decodeEntities = (value: string) => value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec?: string, hex?: string, named?: string) => {
    if (dec !== undefined || hex !== undefined) {
      const code = Number.parseInt(dec ?? hex ?? "", hex !== undefined ? 16 : 10);
      if (!Number.isSafeInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
      return String.fromCodePoint(code);
    }
    const map: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    return map[(named ?? "").toLowerCase()] ?? whole;
  });
  const safeHref = (raw: string): string | null => {
    const decoded = decodeEntities(raw).trim();
    if (!decoded || /[\u0000-\u001f\u007f]/u.test(decoded)) return null;
    try {
      const url = new URL(decoded);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
    } catch {
      return null;
    }
  };
  const source = String(html ?? "");
  const out: string[] = [];
  const stack: Array<{ tag: string; emitted: boolean; dropped: boolean }> = [];
  let dropDepth = 0;
  let index = 0;
  const len = source.length;
  while (index < len) {
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      if (dropDepth === 0) out.push(escapeText(source.slice(index)));
      break;
    }
    if (lt > index && dropDepth === 0) out.push(escapeText(source.slice(index, lt)));
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      index = end < 0 ? len : end + 3;
      continue;
    }
    if (source[lt + 1] === "!" || source[lt + 1] === "?") {
      const end = source.indexOf(">", lt + 2);
      index = end < 0 ? len : end + 1;
      continue;
    }
    let pos = lt + 1;
    const closing = source[pos] === "/";
    if (closing) pos += 1;
    const nameStart = pos;
    while (pos < len && /[A-Za-z0-9:-]/.test(source[pos]!)) pos += 1;
    const tag = source.slice(nameStart, pos).toLowerCase();
    if (!tag || !/^[a-z]/.test(tag)) {
      if (dropDepth === 0) out.push("&lt;");
      index = lt + 1;
      continue;
    }
    if (closing) {
      const closeGt = source.indexOf(">", pos);
      index = closeGt < 0 ? len : closeGt + 1;
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]!.tag === tag) {
          for (let j = stack.length - 1; j >= i; j -= 1) {
            const popped = stack.pop()!;
            if (popped.dropped) dropDepth = Math.max(0, dropDepth - 1);
            else if (popped.emitted && dropDepth === 0) out.push(`</${popped.tag}>`);
          }
          break;
        }
      }
      continue;
    }
    // Parse attributes up to closing `>` or `/>`.
    const attrs: Array<[string, string]> = [];
    let selfClosing = false;
    while (pos < len) {
      while (pos < len && /\s/.test(source[pos]!)) pos += 1;
      if (pos >= len) break;
      if (source[pos] === ">") { pos += 1; break; }
      if (source[pos] === "/" && source[pos + 1] === ">") { selfClosing = true; pos += 2; break; }
      // A slash outside a value that did not end the tag is not an attribute name.
      if (source[pos] === "/") { pos += 1; continue; }
      const attrStart = pos;
      while (pos < len && !/[\s=/>]/.test(source[pos]!)) pos += 1;
      const attrName = source.slice(attrStart, pos).toLowerCase();
      while (pos < len && /\s/.test(source[pos]!)) pos += 1;
      let attrVal = "";
      let hasVal = false;
      if (source[pos] === "=") {
        hasVal = true;
        pos += 1;
        while (pos < len && /\s/.test(source[pos]!)) pos += 1;
        const quote = source[pos];
        if (quote === '"' || quote === "'") {
          pos += 1;
          const valStart = pos;
          while (pos < len && source[pos] !== quote) pos += 1;
          attrVal = source.slice(valStart, pos);
          if (pos < len) pos += 1;
        } else {
          const valStart = pos;
          // Keep paths intact without consuming the tag's closing marker.
          while (pos < len && !/[\s>]/.test(source[pos]!) && !source.startsWith("/>", pos)) pos += 1;
          attrVal = source.slice(valStart, pos);
        }
      }
      if (attrName && !attrName.startsWith("on") && attrName !== "style" && !attrName.includes(":")) {
        attrs.push([attrName, hasVal ? attrVal : ""]);
      }
    }
    index = pos;
    if (nonTextTags.has(tag)) {
      if (!selfClosing) {
        if (rawTextDrop.has(tag)) {
          const closeRe = new RegExp(`</${tag}\\s*>`, "gi");
          closeRe.lastIndex = index;
          const found = closeRe.exec(source);
          index = found ? found.index + found[0].length : len;
        } else {
          stack.push({ tag, emitted: false, dropped: true });
          dropDepth += 1;
        }
      }
      continue;
    }
    if (dropDepth > 0) {
      if (!selfClosing && !voidTags.has(tag)) stack.push({ tag, emitted: false, dropped: false });
      continue;
    }
    const emit = allowedTags.has(tag) && stack.filter(item => item.emitted).length < nestingLimit;
    if (emit) {
      const allowedAttrs = attrAllow[tag];
      const rendered: string[] = [];
      let hasSafeHref = false;
      const seen = new Set<string>();
      for (const [name, value] of attrs) {
        if (!allowedAttrs?.has(name) || seen.has(name)) continue;
        if (tag === "a" && name === "href") {
          const clean = safeHref(value);
          if (clean) {
            seen.add(name);
            rendered.push(`href="${escapeAttr(clean)}"`);
            hasSafeHref = true;
          }
          continue;
        }
        if (tag === "code" && name === "class") {
          const tokens = decodeEntities(value).trim().split(/\s+/).filter(tok => /^language-[A-Za-z0-9_+-]+$/.test(tok));
          if (tokens.length) { seen.add(name); rendered.push(`class="${escapeAttr(tokens.join(" "))}"`); }
          continue;
        }
        if (tag === "details" && name === "open") {
          seen.add(name);
          rendered.push("open");
          continue;
        }
        if ((tag === "th" || tag === "td") && (name === "colspan" || name === "rowspan")) {
          if (/^\d{1,4}$/.test(value.trim())) { seen.add(name); rendered.push(`${name}="${value.trim()}"`); }
          continue;
        }
        if ((tag === "th" || tag === "td") && name === "align") {
          const align = value.trim().toLowerCase();
          if (align === "left" || align === "center" || align === "right") { seen.add(name); rendered.push(`align="${align}"`); }
          continue;
        }
        seen.add(name);
        rendered.push(`${name}="${escapeAttr(decodeEntities(value))}"`);
      }
      if (tag === "a" && hasSafeHref) rendered.push('target="_blank"', 'rel="noopener noreferrer"');
      out.push(`<${tag}${rendered.length ? " " + rendered.join(" ") : ""}>`);
    }
    if (!selfClosing && !voidTags.has(tag)) stack.push({ tag, emitted: emit, dropped: false });
  }
  while (stack.length > 0) {
    const popped = stack.pop()!;
    if (popped.dropped) dropDepth = Math.max(0, dropDepth - 1);
    else if (popped.emitted && dropDepth === 0) out.push(`</${popped.tag}>`);
  }
  return out.join("");
}
