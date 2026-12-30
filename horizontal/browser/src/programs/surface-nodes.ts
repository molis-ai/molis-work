import type { SurfaceElementOutline, SurfaceOutline } from "../surface-node-types.js";

type SurfaceElement = Element & Partial<{
  type: string; labels: NodeListOf<HTMLLabelElement> | null; innerText: string; value: string; disabled: boolean;
  checked: boolean; required: boolean; selectedOptions: HTMLCollectionOf<HTMLOptionElement>; href: string; isContentEditable: boolean;
}>;
interface CapturedOutline extends SurfaceOutline {
  document: Document;
  elements: Array<SurfaceElementOutline & { element: SurfaceElement }>;
}

const clean = (value: unknown) => String(value || "").replace(/\s+/gu, " ").trim();
const sensitive = (el: SurfaceElement) => el.type === "password" || /cc-|one-time-code/iu.test(el.getAttribute("autocomplete") || "");
const nameOf = (el: SurfaceElement) => clean(el.getAttribute("aria-label") || el.labels?.[0]?.innerText || el.getAttribute("title") || el.getAttribute("placeholder") || (el.tagName === "INPUT" ? "" : el.innerText) || el.getAttribute("alt") || el.getAttribute("name") || (el.tagName === "INPUT" && /submit|button/u.test(el.type || "") ? el.value : ""));

/** Both capture and retained-object resolution use the same names and hit test. */
function pointOf(el: SurfaceElement): { x: number; y: number } | null {
  const r = el.getBoundingClientRect(), style = getComputedStyle(el);
  const left = Math.max(0, r.left), right = Math.min(innerWidth - 1, r.right), top = Math.max(0, r.top), bottom = Math.min(innerHeight - 1, r.bottom);
  if (right - left < 2 || bottom - top < 2 || style.visibility !== "visible" || style.display === "none" || style.pointerEvents === "none" || Number(style.opacity) === 0 || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  const x = Math.round((left + right) / 2), y = Math.round((top + bottom) / 2), hit = document.elementFromPoint(x, y);
  return hit && (hit === el || el.contains(hit)) ? { x, y } : null;
}

/** The remote result holds the original DOM objects; no attributes or globals are added to the page. */
export function capture(): CapturedOutline {
  const vw = innerWidth, vh = innerHeight, out: CapturedOutline["elements"] = [];
  const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=""],[contenteditable=true]';
  for (const el of document.querySelectorAll<SurfaceElement>(selector)) {
    const point = pointOf(el);
    if (!point) continue;
    const tag = el.tagName;
    const role = el.getAttribute("role") || (tag === "A" ? "link" : tag === "BUTTON" ? "button" : tag === "SELECT" ? "select" : tag === "TEXTAREA" ? "textarea" : tag === "INPUT" ? "input:" + (el.type || "text") : el.isContentEditable ? "editor" : tag.toLowerCase());
    let value = "";
    if (tag === "INPUT" || tag === "TEXTAREA") value = sensitive(el) ? (el.value ? "(filled, hidden)" : "") : el.value ?? "";
    if (tag === "SELECT") value = clean(el.selectedOptions?.[0]?.text);
    const states: string[] = [];
    if (el.disabled || el.getAttribute("aria-disabled") === "true") states.push("disabled");
    if (el.checked || el.getAttribute("aria-checked") === "true") states.push("checked");
    if (el.getAttribute("aria-expanded") === "true") states.push("expanded");
    if (el.required) states.push("required");
    if (document.activeElement === el) states.push("focused");
    let href = "";
    if (tag === "A") {
      try { const u = new URL(el.href || ""); href = u.origin === location.origin ? u.pathname : u.origin + u.pathname; }
      catch { /* An unreadable address has no outline link. */ }
    }
    out.push({ element: el, role, name: nameOf(el), value, states, ...point, href });
  }
  const text: string[] = [], seen = new Set<string>(), blocks = "h1,h2,h3,h4,p,li,td,th,dt,dd,blockquote,figcaption,[role=heading],[role=alert],[role=status]";
  // Much of what a page says stands in no such element: rows, cards and figures are made of plain ones. Those say what is written directly in them.
  const plain = "div,span,b,strong,em,i,small,time,output,label,legend,caption,header,footer,section,article,aside,main";
  let line: { right: number; middle: number } | null = null;
  for (const el of document.querySelectorAll<HTMLElement>(`${blocks},${plain}`)) {
    const r = el.getBoundingClientRect();
    if (r.height < 1 || r.bottom < 0 || r.top > vh) continue;
    if (el.matches(blocks)) {
      const words = clean(el.innerText);
      if (!words || seen.has(words)) continue;
      seen.add(words); line = null; text.push((/^H[1-4]$/u.test(el.tagName) ? "# " : "") + words);
      continue;
    }
    const words = clean([...el.childNodes].filter(({ nodeType }) => nodeType === 3).map(({ nodeValue }) => nodeValue).join(" "));
    // A block above it has said it already, and what can be pressed is listed by its name.
    if (!words || el.closest(blocks) || el.closest(selector) || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    // What stands beside the last words, as in a row, is on their line.
    const middle = (r.top + r.bottom) / 2, beside: boolean = line !== null && Math.abs(line.middle - middle) < 6 && r.left >= line.right - 1;
    if (beside) text.push(`${text.pop()} · ${words}`); else text.push(words);
    line = { right: r.right, middle };
  }
  // Many pages stand still and scroll a part of themselves: what tells whether there is more is what the middle of the screen scrolls.
  // The body scrolls by itself only under a root that does not: otherwise what it says of scrolling is the document's.
  const scrolls = (el: Element) => el !== document.documentElement && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/u.test(getComputedStyle(el).overflowY)
    && (el !== document.body || getComputedStyle(document.documentElement).overflowY !== "visible");
  let part = document.elementFromPoint(vw / 2, vh / 2);
  while (part && !scrolls(part)) part = part.parentElement;
  const page = document.scrollingElement || document.documentElement, sy = part ? part.scrollTop : scrollY, max = part ? part.scrollHeight - part.clientHeight : page.scrollHeight - vh;
  return { document, path: location.origin + location.pathname, title: document.title, vw, vh, sy: Math.round(sy), max: Math.max(0, Math.round(max)), elements: out, text: text.join("\n") };
}

export function read(this: CapturedOutline): SurfaceOutline {
  const { document: _document, elements, ...outline } = this;
  return { ...outline, elements: elements.map(({ element: _element, ...item }) => item) };
}

export function resolve(this: CapturedOutline, index: number, currentDocument: Document): { x: number; y: number; label: string } | null {
  const el = this.elements[index]?.element;
  if (this.document !== currentDocument || !el || el.ownerDocument !== currentDocument || !el.isConnected || el.matches(":disabled") || el.getAttribute("aria-disabled") === "true" || el.closest("[inert]")) return null;
  const point = pointOf(el);
  return point ? { ...point, label: nameOf(el) || "Unnamed " + (el.getAttribute("role") || el.localName) } : null;
}
