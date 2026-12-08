import { escapeAttribute } from "./icon.js";

/**
 * Strict C-05 / C-03 sanitizer and validator for packaged plugin SVG icons (S11).
 *
 * Security invariants:
 * - C-03: `svg_path` MUST be a normalized relative POSIX path inside the package root ending with `.svg` (no `..`, no absolute paths, no symlinks/dotfiles/backslashes/schemes).
 * - C-05: Only pure geometric SVG elements and strictly validated presentation/geometry attributes are reconstructed into a fresh canonical `<svg xmlns="http://www.w3.org/2000/svg">` tree.
 *   Unconditionally strips `<script>`, `on*` event attributes, `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, `<use>`, `<style>`, `<animate*>`, `<set>`, `<handler>`, `<a>`, `<image>`,
 *   `href`/`xlink:href`, `javascript:`/`vbscript:`/`data:` URLs, `@import`/`url()`/`expression()`, XML DOCTYPE/ENTITY/CDATA/processing instructions, and all raw text nodes.
 * - Rendering MUST occur ONLY via `<img src="data:image/svg+xml;charset=utf-8,...">` (never inline untrusted SVG DOM).
 */

const MAX_SVG_INPUT_BYTES = 64 * 1024;
const MAX_SVG_DEPTH = 16;
const MAX_SVG_ELEMENTS = 512;
const MAX_SVG_ATTR_LENGTH = 16 * 1024;
const MAX_SVG_PATH_LENGTH = 256;

const SVG_DATA_URI_PREFIX = "data:image/svg+xml;charset=utf-8,";
const SAFE_SVG_PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

const SAFE_GEOMETRIC_SHAPES = new Set([
  "path", "circle", "ellipse", "rect", "line", "polyline", "polygon",
]);
const SAFE_SVG_ELEMENTS = new Set(["svg", "g", ...SAFE_GEOMETRIC_SHAPES]);
const RAW_TEXT_DROP_ELEMENTS = new Set(["script", "style", "textarea", "title", "xmp"]);

const COMMON_PRESENTATION_ATTRS = new Set([
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit",
  "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "fill-opacity", "fill-rule",
  "clip-rule", "opacity",
]);

const ELEMENT_ALLOWED_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = {
  svg: new Set(["viewbox", "width", "height", "preserveaspectratio", ...COMMON_PRESENTATION_ATTRS]),
  g: new Set(["transform", ...COMMON_PRESENTATION_ATTRS]),
  path: new Set(["d", "transform", ...COMMON_PRESENTATION_ATTRS]),
  circle: new Set(["cx", "cy", "r", "transform", ...COMMON_PRESENTATION_ATTRS]),
  ellipse: new Set(["cx", "cy", "rx", "ry", "transform", ...COMMON_PRESENTATION_ATTRS]),
  rect: new Set(["x", "y", "width", "height", "rx", "ry", "transform", ...COMMON_PRESENTATION_ATTRS]),
  line: new Set(["x1", "y1", "x2", "y2", "transform", ...COMMON_PRESENTATION_ATTRS]),
  polyline: new Set(["points", "transform", ...COMMON_PRESENTATION_ATTRS]),
  polygon: new Set(["points", "transform", ...COMMON_PRESENTATION_ATTRS]),
};

const CANONICAL_ATTR_NAMES: Readonly<Record<string, string>> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
};

const SAFE_COLOR_KEYWORDS = new Set([
  "none", "currentcolor", "transparent",
  "black", "white", "gray", "grey", "silver", "red", "maroon", "yellow", "olive",
  "lime", "green", "aqua", "teal", "blue", "navy", "fuchsia", "purple", "orange",
  "pink", "brown", "cyan", "magenta", "indigo", "violet", "gold", "coral", "crimson",
  "slate", "slategray", "slategrey", "steelblue", "inherit",
]);

const NUMBER_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu;
const DIMENSION_PATTERN = /^(?:\d+\.?\d*|\.\d+)(?:px|%)?$/u;
const VIEWBOX_PATTERN = /^(-?(?:\d+\.?\d*|\.\d+))(?:[\s,]+(-?(?:\d+\.?\d*|\.\d+)))(?:[\s,]+((?:\d+\.?\d*|\.\d+)))(?:[\s,]+((?:\d+\.?\d*|\.\d+)))$/u;
const PATH_DATA_PATTERN = /^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]+$/u;
const POINTS_PATTERN = /^[0-9eE.,+\-\s]+$/u;
const DASHARRAY_PATTERN = /^(?:none|[0-9.,\s]+)$/iu;
const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
const RGB_COLOR_PATTERN = /^rgba?\(\s*(?:\d{1,3}%?\s*,\s*){2}\d{1,3}%?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/iu;
const PRESERVE_ASPECT_RATIO_PATTERN = /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?:\s+(?:meet|slice))?)$/u;
const TRANSFORM_FN_PATTERN = /\b(translate|scale|rotate|skewX|skewY|matrix)\(\s*([-+0-9eE.,\s]+)\s*\)/gu;

const FORBIDDEN_VALUE_PATTERN = /(?:javascript\s*:|vbscript\s*:|data\s*:|url\s*\(|@import|expression\s*\(|<|>|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f])/iu;

/**
 * Validates that `svgPath` is a clean relative POSIX path inside the plugin package root ending with `.svg` (`C-03`).
 * Rejects path traversal (`..`), absolute paths, backslashes, dotfiles, schemes, query/hash, and non-`.svg` extensions.
 */
export function isSafePackagedSvgPath(svgPath: unknown): svgPath is string {
  if (typeof svgPath !== "string" || svgPath.length === 0 || svgPath.length > MAX_SVG_PATH_LENGTH) return false;
  if (svgPath.startsWith("/") || svgPath.startsWith("\\") || svgPath.startsWith("~")) return false;
  if (/^[A-Za-z]:/u.test(svgPath)) return false;
  if (/[\\\0?#%:\s\u0000-\u001f\u007f]/u.test(svgPath)) return false;
  const segments = svgPath.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === ".." || !SAFE_SVG_PATH_SEGMENT.test(segment))) {
    return false;
  }
  const last = segments[segments.length - 1]!;
  return last.endsWith(".svg") && last.length > 4;
}

function decodeXmlEntities(raw: string): string | null {
  let valid = true;
  const decoded = raw.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([A-Za-z]+));/gu, (match, dec?: string, hex?: string, named?: string) => {
    if (dec !== undefined) {
      const code = Number.parseInt(dec, 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        valid = false;
        return "";
      }
      return String.fromCodePoint(code);
    }
    if (hex !== undefined) {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        valid = false;
        return "";
      }
      return String.fromCodePoint(code);
    }
    switch (named) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
      default:
        valid = false;
        return match;
    }
  });
  return valid ? decoded : null;
}

function isSafeColor(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return SAFE_COLOR_KEYWORDS.has(trimmed.toLowerCase()) || HEX_COLOR_PATTERN.test(trimmed) || RGB_COLOR_PATTERN.test(trimmed);
}

function isSafeTransform(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  let lastIndex = 0;
  let matched = false;
  TRANSFORM_FN_PATTERN.lastIndex = 0;
  for (;;) {
    const match = TRANSFORM_FN_PATTERN.exec(trimmed);
    if (!match) break;
    if (trimmed.slice(lastIndex, match.index).replace(/[\s,]/gu, "").length > 0) return false;
    const args = match[2]!.trim().split(/[\s,]+/u).filter(Boolean);
    if (args.length === 0 || args.length > 6 || !args.every(arg => NUMBER_PATTERN.test(arg))) return false;
    lastIndex = match.index + match[0].length;
    matched = true;
  }
  return matched && trimmed.slice(lastIndex).replace(/[\s,]/gu, "").length === 0;
}

function sanitizeSvgAttrValue(attrLower: string, rawValue: string): string | null {
  if (rawValue.length > MAX_SVG_ATTR_LENGTH) return null;
  const decoded = decodeXmlEntities(rawValue);
  if (decoded === null) return null;
  const trimmed = decoded.trim();
  if (!trimmed) return null;
  // Strip whitespace/control chars before checking protocol/function smuggling (e.g. `java\tscript:`).
  const compact = trimmed.replace(/\s+/gu, "");
  if (FORBIDDEN_VALUE_PATTERN.test(trimmed) || FORBIDDEN_VALUE_PATTERN.test(compact)) return null;

  switch (attrLower) {
    case "viewbox": {
      const m = VIEWBOX_PATTERN.exec(trimmed);
      if (!m) return null;
      const w = Number(m[3]), h = Number(m[4]);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
      return `${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
    }
    case "width":
    case "height":
      return DIMENSION_PATTERN.test(trimmed) ? trimmed : null;
    case "x":
    case "y":
    case "x1":
    case "y1":
    case "x2":
    case "y2":
    case "cx":
    case "cy":
    case "r":
    case "rx":
    case "ry":
    case "stroke-width":
    case "stroke-miterlimit":
    case "stroke-dashoffset":
      return NUMBER_PATTERN.test(trimmed) ? trimmed : null;
    case "opacity":
    case "fill-opacity":
    case "stroke-opacity": {
      if (!NUMBER_PATTERN.test(trimmed)) return null;
      const n = Number(trimmed);
      return Number.isFinite(n) && n >= 0 && n <= 1 ? trimmed : null;
    }
    case "fill":
    case "stroke":
      return isSafeColor(trimmed) ? trimmed : null;
    case "stroke-linecap":
      return trimmed === "butt" || trimmed === "round" || trimmed === "square" ? trimmed : null;
    case "stroke-linejoin":
      return trimmed === "miter" || trimmed === "round" || trimmed === "bevel" || trimmed === "arcs" || trimmed === "miter-clip" ? trimmed : null;
    case "fill-rule":
    case "clip-rule":
      return trimmed === "nonzero" || trimmed === "evenodd" ? trimmed : null;
    case "stroke-dasharray":
      return DASHARRAY_PATTERN.test(trimmed) ? trimmed : null;
    case "d":
      return PATH_DATA_PATTERN.test(trimmed) ? trimmed : null;
    case "points":
      return POINTS_PATTERN.test(trimmed) ? trimmed : null;
    case "preserveaspectratio":
      return PRESERVE_ASPECT_RATIO_PATTERN.test(trimmed) ? trimmed : null;
    case "transform":
      return isSafeTransform(trimmed) ? trimmed : null;
    default:
      return null;
  }
}

interface SafeSvgNode {
  readonly tag: string;
  readonly attrs: Array<readonly [string, string]>;
  readonly children: SafeSvgNode[];
}

function serializeNode(node: SafeSvgNode, isRoot: boolean): string {
  const parts: string[] = [];
  if (isRoot) parts.push('xmlns="http://www.w3.org/2000/svg"');
  for (const [name, value] of node.attrs) {
    parts.push(`${name}="${escapeAttribute(value)}"`);
  }
  const attrText = parts.length ? " " + parts.join(" ") : "";
  if (node.children.length === 0) return `<${node.tag}${attrText}/>`;
  return `<${node.tag}${attrText}>${node.children.map(child => serializeNode(child, false)).join("")}</${node.tag}>`;
}

function hasGeometricShape(node: SafeSvgNode): boolean {
  if (SAFE_GEOMETRIC_SHAPES.has(node.tag)) return true;
  return node.children.some(hasGeometricShape);
}

/**
 * Strictly sanitizes untrusted SVG markup into a clean, geometric-only `<svg xmlns="http://www.w3.org/2000/svg">` string (`C-05`).
 * Returns `null` if the input is malformed, exceeds safety limits, uses XML DOCTYPE/ENTITY/CDATA/PI smuggling, or contains no safe geometric SVG content.
 */
export function sanitizeSvgIcon(rawSvg: string): string | null {
  if (typeof rawSvg !== "string") return null;
  const trimmedInput = rawSvg.replace(/^\uFEFF/u, "").trim();
  if (!trimmedInput || trimmedInput.length > MAX_SVG_INPUT_BYTES || new TextEncoder().encode(trimmedInput).byteLength > MAX_SVG_INPUT_BYTES) return null;

  // Strip optional leading XML prolog (`<?xml ...?>`) and XML comments before rejecting any other `<?` or `<!`.
  let source = trimmedInput.replace(/^<\?xml\s[^?]*\?>\s*/iu, "");
  // Remove comments iteratively without ReDoS; reject unclosed comment.
  for (;;) {
    const start = source.indexOf("<!--");
    if (start < 0) break;
    const end = source.indexOf("-->", start + 4);
    if (end < 0) return null;
    source = source.slice(0, start) + source.slice(end + 3);
  }
  // Reject DOCTYPE, ENTITY, CDATA, processing instructions (`<?xml-stylesheet ...?>`), or anything starting with `<!` or `<?`.
  if (source.includes("<!") || source.includes("<?")) return null;

  let index = 0;
  const len = source.length;
  let root: SafeSvgNode | null = null;
  let elementCount = 0;
  const openStack: Array<{ readonly tag: string; readonly node: SafeSvgNode | null }> = [];
  let dropDepth = 0;

  while (index < len) {
    const lt = source.indexOf("<", index);
    if (lt < 0) break;
    index = lt + 1;
    if (index >= len) return null;

    // Closing tag `</name>`
    if (source[index] === "/") {
      index += 1;
      const nameStart = index;
      while (index < len && !/[\s>]/u.test(source[index]!)) index += 1;
      const closeName = source.slice(nameStart, index).toLowerCase();
      while (index < len && /\s/u.test(source[index]!)) index += 1;
      if (index >= len || source[index] !== ">" || !closeName) return null;
      index += 1;

      if (openStack.length === 0) continue;
      const top = openStack[openStack.length - 1]!;
      if (top.tag === closeName) {
        openStack.pop();
        if (top.node === null) dropDepth = Math.max(0, dropDepth - 1);
      } else {
        // Unbalanced closing tag inside dropped subtree: unwind to matching tag if present, else fail closed.
        const matchIdx = openStack.map(entry => entry.tag).lastIndexOf(closeName);
        if (matchIdx < 0) {
          if (dropDepth > 0) continue;
          return null;
        }
        while (openStack.length > matchIdx) {
          const popped = openStack.pop()!;
          if (popped.node === null) dropDepth = Math.max(0, dropDepth - 1);
        }
      }
      continue;
    }

    // Opening or self-closing tag `<name ...>`
    const nameStart = index;
    while (index < len && !/[\s/>]/u.test(source[index]!)) index += 1;
    const rawTagName = source.slice(nameStart, index);
    if (!rawTagName || !/^[A-Za-z][A-Za-z0-9:_-]*$/u.test(rawTagName)) return null;
    const tagLower = rawTagName.toLowerCase();

    // Parse attributes strictly
    const attrs: Array<readonly [string, string]> = [];
    const seenAttrs = new Set<string>();
    let selfClosing = false;
    while (index < len) {
      while (index < len && /\s/u.test(source[index]!)) index += 1;
      if (index >= len) return null;
      if (source[index] === ">") {
        index += 1;
        break;
      }
      if (source[index] === "/" && source[index + 1] === ">") {
        selfClosing = true;
        index += 2;
        break;
      }
      const attrStart = index;
      while (index < len && !/[\s=/>]/u.test(source[index]!)) index += 1;
      const rawAttr = source.slice(attrStart, index);
      if (!rawAttr || !/^[A-Za-z_:][A-Za-z0-9.:_-]*$/u.test(rawAttr)) return null;
      while (index < len && /\s/u.test(source[index]!)) index += 1;
      let rawValue = "";
      if (source[index] === "=") {
        index += 1;
        while (index < len && /\s/u.test(source[index]!)) index += 1;
        const quote = source[index];
        if (quote === '"' || quote === "'") {
          index += 1;
          const valStart = index;
          while (index < len && source[index] !== quote) index += 1;
          if (index >= len) return null;
          rawValue = source.slice(valStart, index);
          index += 1;
        } else {
          // Unquoted attribute value: consume safely (never trust unquoted values on allowlisted elements)
          const valStart = index;
          while (index < len && !/[\s/>]/u.test(source[index]!)) index += 1;
          rawValue = source.slice(valStart, index);
        }
      }
      const attrLower = rawAttr.toLowerCase();
      // Drop all event handlers (`on*`), `href`, `xlink:*`, `xmlns*`, `style`, `id`, `class`, and anything not allowlisted.
      const allowedSet = dropDepth === 0 ? ELEMENT_ALLOWED_ATTRS[tagLower] : undefined;
      if (
        allowedSet?.has(attrLower)
        && !attrLower.startsWith("on")
        && !attrLower.includes(":")
        && !seenAttrs.has(attrLower)
      ) {
        const cleanVal = sanitizeSvgAttrValue(attrLower, rawValue);
        if (cleanVal !== null) {
          seenAttrs.add(attrLower);
          attrs.push([CANONICAL_ATTR_NAMES[attrLower] ?? attrLower, cleanVal]);
        }
      }
    }

    // For raw-text dangerous elements (`script`, `style`, `textarea`, `title`), consume straight to their closing tag
    // so tags inside JS/CSS strings (e.g. `<script>const s="<rect/>";</script>`) can never confuse the parser.
    if (!selfClosing && RAW_TEXT_DROP_ELEMENTS.has(tagLower)) {
      const closePattern = new RegExp(`</${tagLower}\\s*>`, "iu");
      const rest = source.slice(index);
      const match = closePattern.exec(rest);
      if (!match) return null;
      index += match.index + match[0].length;
      continue;
    }

    elementCount += 1;
    if (elementCount > MAX_SVG_ELEMENTS) return null;

    const isSafeElement = dropDepth === 0 && SAFE_SVG_ELEMENTS.has(tagLower) && (root !== null || tagLower === "svg");
    // Disallow nested `<svg>` inside `<svg>` to prevent viewBox/coordinate/script-isolation quirks.
    const allowHere = isSafeElement && !(root !== null && tagLower === "svg");

    if (!allowHere) {
      if (!selfClosing) {
        if (openStack.length >= MAX_SVG_DEPTH * 2) return null;
        openStack.push({ tag: tagLower, node: null });
        dropDepth += 1;
      }
      continue;
    }

    const node: SafeSvgNode = { tag: tagLower, attrs, children: [] };
    if (root === null) {
      root = node;
    } else {
      const parent = openStack[openStack.length - 1]?.node;
      if (!parent) return null;
      parent.children.push(node);
    }

    if (!selfClosing) {
      if (openStack.length >= MAX_SVG_DEPTH) return null;
      openStack.push({ tag: tagLower, node });
    }
  }

  if (!root || openStack.length !== 0 || !hasGeometricShape(root)) return null;
  return serializeNode(root, true);
}

/**
 * Sanitizes raw SVG text (`C-05`) and encodes it as an inert `data:image/svg+xml;charset=utf-8,...` URI
 * suitable ONLY for `<img src="...">` (never inline SVG DOM). Returns `null` if invalid or unsafe.
 */
export function svgIconToDataUri(rawSvg: string): string | null {
  const sanitized = sanitizeSvgIcon(rawSvg);
  return sanitized ? `${SVG_DATA_URI_PREFIX}${encodeURIComponent(sanitized)}` : null;
}

/**
 * Defense-in-depth re-validator for a `data:image/svg+xml;charset=utf-8,...` icon URI.
 * Decodes, re-sanitizes through `sanitizeSvgIcon`, and re-encodes so no untrusted URI can slip through.
 */
export function sanitizeSvgDataUri(uri: unknown): string | null {
  if (typeof uri !== "string" || !uri.startsWith(SVG_DATA_URI_PREFIX)) return null;
  const payload = uri.slice(SVG_DATA_URI_PREFIX.length);
  if (!payload || payload.length > MAX_SVG_INPUT_BYTES * 3) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(payload);
  } catch {
    return null;
  }
  return svgIconToDataUri(decoded);
}

/**
 * Renders a sanitized packaged SVG icon exclusively as an inert `<img>` element (`C-05`).
 * Never renders inline SVG DOM. Returns empty string if the URI fails defense-in-depth re-sanitization.
 */
export function renderPluginIconImg(dataUri: string, className = "mw-plugin-svg-icon"): string {
  const clean = sanitizeSvgDataUri(dataUri);
  if (!clean) return "";
  return `<img${className ? ` class="${escapeAttribute(className)}"` : ""} src="${escapeAttribute(clean)}" alt="" aria-hidden="true" draggable="false">`;
}
