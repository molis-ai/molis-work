// DOM operations used by the shipped clients. Layout and native interaction need a browser.
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const toCamel = (name: string) => name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
const toKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
const escapeHtml = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
const unescapeHtml = (text: string) => text.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, "&");

function splitTop(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && ch === sep) { parts.push(input.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

type Selectable = Pick<MiniElement, "tagName" | "disabled" | "hasAttribute" | "getAttribute"> & {
  readonly checked?: boolean;
  readonly parentElement: Selectable | null;
  readonly classList: { contains(name: string): boolean };
};

function matchSimple(el: Selectable, simple: string): boolean {
  let rest = simple.trim();
  while (rest) {
    if (rest.startsWith(":not(")) {
      let depth = 0, end = -1;
      for (let i = 4; i < rest.length; i++) {
        if (rest[i] === "(") depth++;
        else if (rest[i] === ")") { depth--; if (depth === 0) { end = i; break; } }
      }
      if (end < 0) return false;
      const inner = rest.slice(5, end);
      if (matchSelector(el, inner)) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(":disabled")) { if (!el.disabled) return false; rest = rest.slice(9); }
    else if (rest.startsWith(":enabled")) { if (el.disabled) return false; rest = rest.slice(8); }
    else if (rest.startsWith(":checked")) { if (!el.checked) return false; rest = rest.slice(8); }
    else if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end < 0) return false;
      const expr = rest.slice(1, end);
      const eq = expr.indexOf("=");
      if (eq < 0) { if (!el.hasAttribute(expr.trim())) return false; }
      else {
        const key = expr.slice(0, eq).trim();
        let val = expr.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
        if (el.getAttribute(key) !== val) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (!el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("*")) {
      rest = rest.slice(1);
    } else {
      const m = /^([a-zA-Z0-9_-]+)/u.exec(rest);
      if (!m) return false;
      if (el.tagName !== m[1]!.toUpperCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

export function matchSelector(el: Selectable, selector: string): boolean {
  for (const branch of splitTop(selector, ",")) {
    const tokens: Array<{ rel: " " | ">"; part: string }> = [];
    let cur = "", rel: " " | ">" = " ", depth = 0, quote = "";
    for (let i = 0; i < branch.length; i++) {
      const ch = branch[i]!;
      if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === "(" || ch === "[") { depth++; cur += ch; continue; }
      if (ch === ")" || ch === "]") { depth--; cur += ch; continue; }
      if (depth === 0 && (ch === " " || ch === ">")) {
        if (cur) { tokens.push({ rel, part: cur }); cur = ""; rel = " "; }
        if (ch === ">") rel = ">";
        continue;
      }
      cur += ch;
    }
    if (cur) tokens.push({ rel, part: cur });
    const check = (node: Selectable, idx: number): boolean => {
      if (!matchSimple(node, tokens[idx]!.part)) return false;
      if (idx === 0) return true;
      const needed = tokens[idx]!.rel;
      if (needed === ">") return node.parentElement ? check(node.parentElement, idx - 1) : false;
      for (let up = node.parentElement; up; up = up.parentElement) if (check(up, idx - 1)) return true;
      return false;
    };
    if (tokens.length && check(el, tokens.length - 1)) return true;
  }
  return false;
}

export function miniClassList(el: { className: string }) {
  const list = {
    add: (...names: string[]) => {
      const set = new Set(el.className.split(/\s+/u).filter(Boolean));
      for (const n of names) if (n) set.add(n);
      el.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(el.className.split(/\s+/u).filter(Boolean));
      for (const n of names) set.delete(n);
      el.className = [...set].join(" ");
    },
    toggle: (name: string, force?: boolean) => {
      const has = list.contains(name);
      const next = force ?? !has;
      if (next) list.add(name); else list.remove(name);
      return next;
    },
    contains: (name: string) => el.className.split(/\s+/u).includes(name),
  };
  return list;
}

export function miniDataset(el: Pick<MiniElement, "hasAttribute" | "setAttribute" | "removeAttribute" | "attrs">) {
  return new Proxy<Record<string, string>>({}, {
    has: (_t, prop) => typeof prop === "string" && el.hasAttribute("data-" + toKebab(prop)),
    get: (_t, prop) => typeof prop === "string" ? el.attrs.get("data-" + toKebab(prop)) : undefined,
    set: (_t, prop, val) => { if (typeof prop === "string") el.setAttribute("data-" + toKebab(prop), String(val)); return true; },
    deleteProperty: (_t, prop) => { if (typeof prop === "string") el.removeAttribute("data-" + toKebab(prop)); return true; },
    ownKeys: () => [...el.attrs.keys()].filter(k => k.startsWith("data-")).map(k => toCamel(k.slice(5))),
    getOwnPropertyDescriptor: (_t, prop) => typeof prop === "string" && el.attrs.has("data-" + toKebab(prop))
      ? { configurable: true, enumerable: true, value: el.attrs.get("data-" + toKebab(prop)) } : undefined,
  });
}

export class MiniElement {
  readonly tagName: string;
  parentNode: MiniElement | null = null;
  readonly childNodes: MiniElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  value = "";
  checked = false;
  open = false;
  returnValue = "";
  files: Array<{ size: number; arrayBuffer: () => Promise<ArrayBuffer> }> | null = null;
  translate = true;
  type = "";
  href = "";
  target = "";
  rel = "";
  title = "";
  tabIndex = 0;
  readOnly = false;
  scrollTop = 0;
  // Nothing is laid out here: the page reads itself as narrow and starts at its list.
  readonly clientWidth = 0;
  readonly offsetWidth = 0;
  readonly scrollHeight = 0;
  readonly style: Record<string, string> = {};
  private _text = "";
  private readonly onMutate?: () => void;
  readonly classList = miniClassList(this);
  readonly dataset = miniDataset(this);

  constructor(tag: string, onMutate?: () => void) {
    this.tagName = tag.toUpperCase();
    this.onMutate = onMutate;
  }

  get parentElement(): MiniElement | null { return this.parentNode && this.parentNode.tagName !== "#FRAGMENT" ? this.parentNode : null; }
  get children(): MiniElement[] { return this.childNodes.filter(c => !c.tagName.startsWith("#")); }
  get childElementCount(): number { return this.children.length; }
  hasChildNodes(): boolean { return this.childNodes.length > 0; }
  // What a repaint holds against its last drawing (`paintReading`).
  get nodeType(): number { return this.tagName === "#TEXT" ? 3 : 1; }
  get nodeName(): string { return this.tagName; }
  get nodeValue(): string | null { return this.tagName === "#TEXT" ? this._text : null; }
  set nodeValue(text: string | null) { if (this.tagName === "#TEXT") this._text = text ?? ""; }
  get firstChild(): MiniElement | null { return this.childNodes[0] ?? null; }
  get nextSibling(): MiniElement | null { const all = this.parentNode?.childNodes ?? []; return all[all.indexOf(this) + 1] ?? null; }
  cloneNode(deep = false): MiniElement {
    const copy = new MiniElement(this.tagName, this.onMutate);
    copy._text = this._text;
    for (const [name, value] of this.attrs) copy.setAttribute(name, value);
    if (deep) copy.append(...this.childNodes.map(child => child.cloneNode(true)));
    return copy;
  }
  isEqualNode(other: MiniElement): boolean {
    return this.tagName === other.tagName && this._text === other._text && this.attrs.size === other.attrs.size && [...this.attrs].every(([name, value]) => other.attrs.get(name) === value)
      && this.childNodes.length === other.childNodes.length && this.childNodes.every((child, at) => child.isEqualNode(other.childNodes[at]!));
  }
  get innerHTML(): string {
    return this.childNodes.map(child => child.tagName === "#TEXT" ? escapeHtml(child._text) : `<${child.localName}${[...child.attrs].map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join("")}>${child.innerHTML}</${child.localName}>`).join("");
  }
  set innerHTML(html: string) {
    this.replaceChildren(...parseMiniHtml(html, tag => new MiniElement(tag, this.onMutate)));
  }
  // The SDK's content renderer walks the comparison's elements and attributes before displaying it.
  get localName() { return this.tagName.toLowerCase(); }
  readonly namespaceURI = "http://www.w3.org/1999/xhtml";
  get attributes() { return Array.from(this.attrs, ([name, value]) => ({ name, value, namespaceURI: null })); }
  removeAttributeNode(attribute: { name: string }) { this.removeAttribute(attribute.name); }
  get nextElementSibling(): MiniElement | null {
    const siblings = this.parentNode?.children ?? [];
    const index = siblings.indexOf(this);
    return index >= 0 ? siblings[index + 1] ?? null : null;
  }
  get isConnected(): boolean { return this.tagName === "BODY" || Boolean(this.parentNode?.isConnected); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(v: string) { this.attrs.set("class", v); }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(v: boolean) { if (v) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get disabled(): boolean { return this.attrs.has("disabled"); }
  set disabled(v: boolean) { if (v) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get inert(): boolean { return this.hasAttribute("inert"); }
  set inert(v: boolean) { this.toggleAttribute("inert", v); }
  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text;
  }
  set textContent(v: string) {
    const text = String(v ?? "");
    if (this.tagName === "#TEXT") this._text = text;
    else this.replaceChildren(...(text ? [text] : []));
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name.toLowerCase(), String(value));
    if (name === "value") this.value = String(value);
    if (name === "checked") this.checked = true;
    this.onMutate?.();
  }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); this.onMutate?.(); }
  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force ?? !this.hasAttribute(name);
    if (next) this.setAttribute(name, ""); else this.removeAttribute(name);
    return next;
  }
  append(...nodes: Array<MiniElement | string>) {
    for (const raw of nodes) {
      if (typeof raw === "string") {
        const text = new MiniElement("#TEXT", this.onMutate);
        text._text = raw;
        text.parentNode = this;
        this.childNodes.push(text);
      } else if (raw.tagName === "#FRAGMENT") {
        this.append(...raw.childNodes.splice(0));
      } else {
        raw.remove();
        raw.parentNode = this;
        this.childNodes.push(raw);
      }
    }
  }
  insertBefore(node: MiniElement, ref: MiniElement | null) {
    if (node.tagName === "#FRAGMENT") {
      for (const child of node.childNodes.splice(0)) this.insertBefore(child, ref);
      return node;
    }
    node.remove();
    node.parentNode = this;
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (index < 0) this.childNodes.push(node); else this.childNodes.splice(index, 0, node);
    return node;
  }
  replaceChildren(...nodes: Array<MiniElement | string>) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes.length = 0;
    this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  replaceWith(node: MiniElement) { this.parentNode?.insertBefore(node, this); this.remove(); }
  focus() {}
  select() {}
  scrollIntoView() {}
  showModal() { this.open = true; }
  close(value?: string) {
    if (value !== undefined) this.returnValue = value;
    this.open = false;
    this.dispatchEvent({ type: "close" });
  }
  scrollBy({ top }: { top: number }) { this.scrollTop = Math.max(0, this.scrollTop + top); }
  contains(node: MiniElement | null): boolean { for (let cur = node; cur; cur = cur.parentElement) if (cur === this) return true; return false; }
  checkVisibility(): boolean { return this.isConnected && !this.closest("[hidden]"); }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  matches(selector: string): boolean { return matchSelector(this, selector); }
  closest(selector: string): MiniElement | null {
    for (let cur: MiniElement | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const found: MiniElement[] = [];
    const walk = (node: MiniElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, listener: (event: Record<string, unknown>) => void, options?: { signal?: AbortSignal; once?: boolean }) {
    if (options?.signal?.aborted) return;
    const wrapped = options?.once ? (e: Record<string, unknown>) => { this.removeEventListener(type, wrapped); listener(e); } : listener;
    this.listeners.set(type, [...this.listeners.get(type) ?? [], wrapped]);
    options?.signal?.addEventListener("abort", () => this.removeEventListener(type, wrapped), { once: true });
  }
  removeEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== listener));
  }
  dispatchEvent(event: { type: string; key?: string; detail?: unknown; target?: MiniElement; currentTarget?: MiniElement; button?: number; preventDefault?: () => void; stopPropagation?: () => void }) {
    const target = event.target ?? this;
    let stopped = false;
    const stopPropagation = () => { stopped = true; event.stopPropagation?.(); };
    for (let cur: MiniElement | null = this; cur && !stopped; cur = cur.parentElement) {
      for (const listener of [...cur.listeners.get(event.type) ?? []]) {
        listener({ preventDefault() {}, ...event, stopPropagation, target, currentTarget: cur });
      }
    }
    return true;
  }
  click() { if (!this.disabled && !this.closest("[inert]")) this.dispatchEvent({ type: "click", button: 0 }); }
}

export function parseMiniHtml<T extends {
  readonly tagName: string;
  readonly childNodes: T[];
  setAttribute(name: string, value: string): void;
  append(...nodes: Array<T | string>): void;
}>(html: string, create: (tag: string) => T): T[] {
  const root = create("#FRAGMENT");
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?)*)\s*(\/?)>|([^<]+)/gu;
  for (const match of html.matchAll(token)) {
    const parent = stack.at(-1)!;
    if (match[1]) {
      const closing = match[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tagName === closing) { stack.length = i; break; }
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const el = create(tag);
      for (const attr of (match[3] ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/gu)) {
        const name = attr[1]!;
        const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
        el.setAttribute(name, unescapeHtml(value));
      }
      parent.append(el);
      if (!match[4] && !VOID_TAGS.has(tag)) stack.push(el);
    } else if (match[5]) {
      parent.append(unescapeHtml(match[5]));
    }
  }
  return root.childNodes;
}
