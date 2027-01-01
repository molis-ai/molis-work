// A small page for running real browser code in Node: elements, text, selectors and events behave as a browser's do, as far
// as the product's pages use them. Nothing here lays out or paints; sizes are fixed numbers.
//
// Add a missing browser method here, not to a copy in one test file: every test below then has it the next time a page
// starts using it. Anything that only makes sense in one test belongs in a subclass in that test.

export type FakeListener = (event: any) => unknown;
export type FakeListenerOptions = boolean | { capture?: boolean; once?: boolean; signal?: AbortSignal };
interface ListenerEntry { type: string; listener: FakeListener; capture: boolean; once: boolean; signal?: AbortSignal; abort?: () => void }

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const dataAttribute = (key: string) => "data-" + key.replace(/[A-Z]/gu, letter => "-" + letter.toLowerCase());
const dataKey = (name: string) => name.slice(5).replace(/-([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase());

function decodeEntities(raw: string): string {
  return raw.replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&amp;/gu, "&");
}

export class FakeEvent {
  target: any = null;
  currentTarget: any = null;
  // As in a browser: an event neither bubbles nor can be prevented unless whoever made it says so.
  bubbles = false;
  cancelable = false;
  defaultPrevented = false;
  propagationStopped = false;
  immediatelyStopped = false;
  isComposing = false;
  button = 0;
  key = "";
  code = "";
  metaKey = false;
  ctrlKey = false;
  altKey = false;
  shiftKey = false;
  detail: any = undefined;
  data: any = undefined;
  newState = "";
  origin = "";
  source: unknown = null;
  constructor(readonly type: string, init: Record<string, unknown> = {}) {
    // Node builds its own MessageEvent on the global Event; what that class answers itself is left to it.
    for (const [key, value] of Object.entries(init)) if (Object.hasOwn(this, key) || !(key in this)) Object.assign(this, { [key]: value });
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
  stopImmediatePropagation() { this.propagationStopped = this.immediatelyStopped = true; }
}

/** What the browser itself sends for a press or a submit. */
const PRESS = { bubbles: true, cancelable: true };

class Listeners {
  private entries: ListenerEntry[] = [];
  get size() { return this.entries.length; }
  count(type: string) { return this.entries.filter(entry => entry.type === type).length; }
  clear() { for (const entry of [...this.entries]) this.drop(entry); }
  add(type: string, listener: FakeListener, options?: FakeListenerOptions) {
    const { capture = false, once = false, signal } = typeof options === "object" ? options : { capture: Boolean(options) };
    if (signal?.aborted || this.entries.some(entry => entry.type === type && entry.listener === listener && entry.capture === capture)) return;
    const entry: ListenerEntry = { type, listener, capture, once, signal };
    if (signal) {
      entry.abort = () => this.drop(entry);
      signal.addEventListener("abort", entry.abort, { once: true });
    }
    this.entries.push(entry);
  }
  remove(type: string, listener: FakeListener, options?: FakeListenerOptions) {
    const capture = typeof options === "object" ? Boolean(options.capture) : Boolean(options);
    const entry = this.entries.find(item => item.type === type && item.listener === listener && item.capture === capture);
    if (entry) this.drop(entry);
  }
  private drop(entry: ListenerEntry) {
    this.entries = this.entries.filter(item => item !== entry);
    if (entry.abort) entry.signal?.removeEventListener("abort", entry.abort);
  }
  /** Runs what listens for this event in the phase asked for, or in both where the event started. */
  run(event: FakeEvent, capture?: boolean): unknown[] {
    return this.entries.filter(entry => entry.type === event.type && (capture === undefined || entry.capture === capture)).map(entry => {
      if (event.immediatelyStopped) return undefined;
      if (entry.once) this.drop(entry);
      return typeof entry.listener === "function" ? entry.listener(event) : (entry.listener as { handleEvent(event: unknown): unknown }).handleEvent(event);
    });
  }
}

export class FakeClassList {
  constructor(private readonly owner: FakeElement) {}
  private names() { return (this.owner.attrs.get("class") ?? "").split(/\s+/u).filter(Boolean); }
  private keep(names: string[]) { if (names.length || this.owner.attrs.has("class")) this.owner.attrs.set("class", names.join(" ")); }
  get length() { return this.names().length; }
  // Work Brief uses the first class as part of a control's identity.
  get 0() { return this.names()[0]; }
  get value() { return this.names().join(" "); }
  set value(raw: string) { this.owner.attrs.set("class", raw); }
  toString() { return this.value; }
  contains(name: string) { return this.names().includes(name); }
  add(...names: string[]) { this.keep([...new Set([...this.names(), ...names.filter(Boolean)])]); }
  remove(...names: string[]) { this.keep(this.names().filter(name => !names.includes(name))); }
  toggle(name: string, force = !this.contains(name)) {
    if (force) this.add(name); else this.remove(name);
    return force;
  }
  forEach(run: (name: string) => void) { this.names().forEach(run); }
  [Symbol.iterator]() { return this.names()[Symbol.iterator](); }
}

export type FakeChild = FakeElement | FakeText;

abstract class FakeNode {
  parentNode: FakeElement | null = null;
  get parentElement(): FakeElement | null { return this.parentNode; }
  abstract textContent: string;
  private beside(step: 1 | -1): FakeChild | null {
    const around = this.parentNode?.childNodes;
    return around?.[around.indexOf(this as unknown as FakeChild) + step] ?? null;
  }
  get nextSibling() { return this.beside(1); }
  get previousSibling() { return this.beside(-1); }
  remove() {
    const around = this.parentNode?.childNodes;
    if (around) around.splice(around.indexOf(this as unknown as FakeChild), 1);
    this.parentNode = null;
  }
  before(...nodes: Array<FakeChild | string>) { for (const node of nodes) this.parentNode?.insertBefore(node, this as unknown as FakeChild); }
  after(...nodes: Array<FakeChild | string>) {
    const next = this.nextSibling;
    for (const node of nodes) this.parentNode?.insertBefore(node, next);
  }
  replaceWith(...nodes: Array<FakeChild | string>) { this.before(...nodes); this.remove(); }
}

export class FakeText extends FakeNode {
  readonly nodeType = 3;
  readonly nodeName = "#text";
  constructor(public data: string) { super(); }
  get textContent() { return this.data; }
  set textContent(value: string) { this.data = value; }
  cloneNode() { return new FakeText(this.data); }
  isEqualNode(other: FakeChild | null) { return other instanceof FakeText && other.data === this.data; }
}

export class FakeElement extends FakeNode {
  readonly nodeType: number = 1;
  readonly tagName: string;
  readonly childNodes: FakeChild[] = [];
  readonly attrs = new Map<string, string>();
  readonly classList: FakeClassList;
  readonly dataset: Record<string, string | undefined>;
  readonly style: Record<string, any>;
  readonly listeners = new Listeners();
  /** A template keeps its markup in a fragment of its own. */
  readonly content?: FakeElement;
  checked = false;
  defaultChecked = false;
  selected = false;
  defaultSelected = false;
  defaultValue = "";
  open = false;
  files: any = null;
  scrollTop = 0;
  scrollLeft = 0;
  offsetLeft = 0;
  clientLeft = 0;
  clientWidth = 800;
  offsetWidth = 240;
  offsetHeight = 120;
  selectionStart = 0;
  selectionEnd = 0;
  onclick: FakeListener | null = null;
  onsubmit: FakeListener | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private written: string | null = null;
  private popover = false;

  constructor(tag: string, readonly ownerDocument: FakeDocument) {
    super();
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
    if (this.tagName === "TEMPLATE") this.content = new FakeElement("#fragment", ownerDocument);
    const { attrs } = this, properties = new Map<string, string>();
    this.dataset = new Proxy({}, {
      has: (_, key) => typeof key === "string" && attrs.has(dataAttribute(key)),
      get: (_, key) => typeof key === "string" ? attrs.get(dataAttribute(key)) : undefined,
      set: (_, key, value) => { if (typeof key === "string") attrs.set(dataAttribute(key), String(value)); return true; },
      deleteProperty: (_, key) => { if (typeof key === "string") attrs.delete(dataAttribute(key)); return true; },
      ownKeys: () => [...attrs.keys()].filter(name => name.startsWith("data-")).map(dataKey),
      getOwnPropertyDescriptor: (_, key) => typeof key === "string" && attrs.has(dataAttribute(key))
        ? { enumerable: true, configurable: true, value: attrs.get(dataAttribute(key)) } : undefined,
    });
    this.style = {
      getPropertyValue: (name: string) => properties.get(name) ?? this.style[name] ?? "",
      setProperty: (name: string, value: string) => { properties.set(name, value); },
      removeProperty: (name: string) => { properties.delete(name); if (typeof this.style[name] === "string") this.style[name] = ""; },
    };
  }

  // What a browser keeps in the attribute itself.
  private text(name: string) { return this.attrs.get(name) ?? ""; }
  get id() { return this.text("id"); }
  set id(value: string) { this.setAttribute("id", value); }
  get className() { return this.text("class"); }
  set className(value: string) { this.setAttribute("class", value); }
  get name() { return this.text("name"); }
  set name(value: string) { this.setAttribute("name", value); }
  get type() { return this.text("type"); }
  set type(value: string) { this.setAttribute("type", value); }
  get title() { return this.text("title"); }
  set title(value: string) { this.setAttribute("title", value); }
  get href() { return this.text("href"); }
  set href(value: string) { this.setAttribute("href", value); }
  get src() { return this.text("src"); }
  set src(value: string) { this.setAttribute("src", value); }
  get role() { return this.getAttribute("role"); }
  set role(value: string | null) { this.reflect("role", value); }
  get ariaLabel() { return this.getAttribute("aria-label"); }
  set ariaLabel(value: string | null) { this.reflect("aria-label", value); }
  get ariaBusy() { return this.getAttribute("aria-busy"); }
  set ariaBusy(value: string | null) { this.reflect("aria-busy", value); }
  private reflect(name: string, value: string | null) { if (value === null) this.removeAttribute(name); else this.setAttribute(name, value); }
  get tabIndex() { return Number(this.attrs.get("tabindex") ?? 0); }
  set tabIndex(value: number) { this.setAttribute("tabindex", String(value)); }
  get rows() { return Number(this.attrs.get("rows") ?? 2); }
  set rows(value: number) { this.setAttribute("rows", String(value)); }
  get draggable() { return this.attrs.get("draggable") === "true"; }
  set draggable(value: boolean) { this.setAttribute("draggable", String(value)); }
  get hidden() { return this.attrs.has("hidden"); }
  set hidden(value: boolean) { this.toggleAttribute("hidden", Boolean(value)); }
  get disabled() { return this.attrs.has("disabled"); }
  set disabled(value: boolean) { this.toggleAttribute("disabled", Boolean(value)); }
  get required() { return this.attrs.has("required"); }
  set required(value: boolean) { this.toggleAttribute("required", Boolean(value)); }
  get inert() { return this.attrs.has("inert"); }
  set inert(value: boolean) { this.toggleAttribute("inert", Boolean(value)); }
  get attributes() { return Array.from(this.attrs, ([name, value]) => ({ name, value })); }

  getAttributeNames() { return [...this.attrs.keys()]; }
  getAttribute(name: string) { return this.attrs.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string) { return this.attrs.has(name.toLowerCase()); }
  setAttribute(name: string, value: string) {
    const key = name.toLowerCase();
    this.attrs.set(key, String(value));
    if (key === "value") this.defaultValue = String(value);
    if (key === "checked") this.checked = this.defaultChecked = true;
    if (key === "selected") this.selected = this.defaultSelected = true;
  }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); }
  toggleAttribute(name: string, force = !this.hasAttribute(name)) {
    if (!force) this.removeAttribute(name);
    else if (!this.hasAttribute(name)) this.setAttribute(name, "");
    return force;
  }

  // Form controls: what is written wins over what the markup gave.
  get options(): FakeElement[] { return this.querySelectorAll("option"); }
  get value(): string {
    if (this.tagName === "SELECT") {
      // Until something is chosen it shows its first option; given a value it does not have, it shows none.
      const options = this.options, chosen = options.find(option => option.selected) ?? (this.written === null ? options[0] : undefined);
      return chosen?.value ?? (options.length ? "" : this.written ?? "");
    }
    if (this.written !== null) return this.written;
    if (this.tagName === "TEXTAREA") return this.textContent;
    return this.attrs.get("value") ?? (this.tagName === "OPTION" ? this.textContent : this.defaultValue);
  }
  set value(value: string) {
    this.written = String(value);
    if (this.tagName === "SELECT") for (const option of this.options) option.selected = option.value === this.written;
  }
  get valueAsNumber() { return Number(this.value); }
  /** A form's controls, by position, by name and through namedItem. */
  get elements(): any {
    const controls = this.querySelectorAll("input, select, textarea, button");
    const namedItem = (name: string) => controls.find(control => control.name === name) ?? null;
    return new Proxy(controls, { get: (target, key) => key === "namedItem" ? namedItem
      : typeof key === "string" && !(key in target) ? namedItem(key) ?? undefined : Reflect.get(target, key) });
  }
  add(option: FakeElement) { this.append(option); }
  requestSubmit() { this.dispatchEvent(new FakeEvent("submit", PRESS)); }
  reset() {
    for (const control of this.elements as FakeElement[]) { control.written = null; control.checked = control.defaultChecked; }
  }

  // The tree.
  get children(): FakeElement[] { return this.childNodes.filter(node => node instanceof FakeElement); }
  get childElementCount() { return this.children.length; }
  get firstChild(): FakeChild | null { return this.childNodes[0] ?? null; }
  get lastChild(): FakeChild | null { return this.childNodes.at(-1) ?? null; }
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null; }
  get lastElementChild(): FakeElement | null { return this.children.at(-1) ?? null; }
  get nextElementSibling(): FakeElement | null {
    const around = this.parentNode?.children ?? [];
    return around[around.indexOf(this) + 1] ?? null;
  }
  get previousElementSibling(): FakeElement | null {
    const around = this.parentNode?.children ?? [];
    return around[around.indexOf(this) - 1] ?? null;
  }
  get isConnected() { return this.ownerDocument.documentElement.contains(this); }
  insertBefore<T extends FakeChild | string>(item: T, before: FakeChild | null): T {
    if (before && before.parentNode !== this) throw new DOMException("Not a child", "NotFoundError");
    const node: FakeChild = typeof item === "string" ? new FakeText(item) : item;
    if (node === before) return item;
    if (node instanceof FakeElement && node.contains(this)) throw new DOMException("Cycle", "HierarchyRequestError");
    if (node instanceof FakeElement && node.tagName === "#FRAGMENT") {
      for (const child of [...node.childNodes]) this.insertBefore(child, before);
      return item;
    }
    node.remove();
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return item;
  }
  append(...items: Array<FakeChild | string>) { for (const item of items) this.insertBefore(item, null); }
  appendChild<T extends FakeChild>(node: T) { return this.insertBefore(node, null); }
  prepend(...items: Array<FakeChild | string>) {
    const first = this.firstChild;
    for (const item of items) this.insertBefore(item, first);
  }
  removeChild<T extends FakeChild>(node: T) {
    if (node.parentNode !== this) throw new DOMException("Not a child", "NotFoundError");
    node.remove();
    return node;
  }
  replaceChildren(...items: Array<FakeChild | string>) {
    for (const node of this.childNodes.splice(0)) node.parentNode = null;
    this.append(...items);
  }
  insertAdjacentElement(position: string, element: FakeElement) { this.place(position, [element]); return element; }
  insertAdjacentHTML(position: string, markup: string) { this.place(position, parseMarkup(markup, this.ownerDocument)); }
  private place(position: string, nodes: FakeChild[]) {
    if (position === "beforebegin") this.before(...nodes);
    else if (position === "afterbegin") this.prepend(...nodes);
    else if (position === "afterend") this.after(...nodes);
    else this.append(...nodes);
  }
  get textContent(): string { return this.childNodes.map(node => node.textContent).join(""); }
  set textContent(value: string) { this.replaceChildren(...(value === "" || value == null ? [] : [String(value)])); }
  get innerText() { return this.textContent; }
  get innerHTML(): string {
    return (this.content ?? this).childNodes.map(node => node instanceof FakeText ? node.data : node.outerHTML).join("");
  }
  set innerHTML(markup: string) { (this.content ?? this).replaceChildren(...parseMarkup(String(markup ?? ""), this.ownerDocument)); }
  get outerHTML(): string {
    const tag = this.tagName.toLowerCase();
    return `<${tag}${this.attributes.map(({ name, value }) => value === "" ? ` ${name}` : ` ${name}="${value}"`).join("")}>${VOID_TAGS.has(tag) ? "" : `${this.innerHTML}</${tag}>`}`;
  }
  cloneNode(deep = false): FakeElement {
    const copy = new FakeElement(this.tagName, this.ownerDocument);
    for (const [name, value] of this.attrs) copy.setAttribute(name, value);
    if (deep) {
      copy.append(...this.childNodes.map(node => node.cloneNode(true)));
      copy.content?.append(...this.content!.childNodes.map(node => node.cloneNode(true)));
    }
    return copy;
  }
  isEqualNode(other: FakeChild | null): boolean {
    return other instanceof FakeElement && other.tagName === this.tagName && other.attrs.size === this.attrs.size
      && [...this.attrs].every(([name, value]) => other.attrs.get(name) === value)
      && other.childNodes.length === this.childNodes.length && this.childNodes.every((node, index) => node.isEqualNode(other.childNodes[index]!));
  }
  contains(node: unknown): boolean {
    for (let current = node as FakeChild | null; current; current = current.parentNode) if (current === this) return true;
    return false;
  }

  // Selectors.
  matches(selector: string) { return matchesSelector(this, selector); }
  closest(selector: string): FakeElement | null {
    for (let current: FakeElement | null = this; current; current = current.parentNode) if (current.matches(selector)) return current;
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.children.flatMap(child => [...(matchesSelector(child, selector, this) ? [child] : []), ...child.querySelectorAll_(selector, this)]);
  }
  /** The same search below a descendant, with `:scope` still the element first asked. */
  private querySelectorAll_(selector: string, scope: FakeElement): FakeElement[] {
    return this.children.flatMap(child => [...(matchesSelector(child, selector, scope) ? [child] : []), ...child.querySelectorAll_(selector, scope)]);
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }

  // Events.
  addEventListener(type: string, listener: FakeListener, options?: FakeListenerOptions) { this.listeners.add(type, listener, options); }
  removeEventListener(type: string, listener: FakeListener, options?: FakeListenerOptions) { this.listeners.remove(type, listener, options); }
  /** Down from the document to this element, then back up; returns what the listeners returned. */
  private send(event: FakeEvent): unknown[] {
    const path: FakeElement[] = [], results: unknown[] = [];
    for (let current: FakeElement | null = this; current; current = current.parentNode) path.push(current);
    event.target ??= this;
    const connected = path.at(-1) === this.ownerDocument.documentElement;
    const visit = (at: FakeElement | FakeDocument, capture?: boolean) => {
      if (event.propagationStopped) return;
      event.currentTarget = at;
      results.push(...at.listeners.run(event, capture));
    };
    if (connected) visit(this.ownerDocument, true);
    for (const at of path.slice(1).reverse()) visit(at, true);
    visit(this);
    const own = event.type === "click" ? this.onclick : event.type === "submit" ? this.onsubmit : null;
    if (own) results.push(own(event));
    if (event.bubbles) {
      for (const at of path.slice(1)) visit(at, false);
      if (connected) visit(this.ownerDocument, false);
    }
    return results;
  }
  dispatchEvent(event: any) { this.send(event); return !event.defaultPrevented; }
  /** The same press, once the work it started has ended. */
  async dispatch(event: FakeEvent) { await Promise.all(this.send(event)); return event; }
  click() {
    if (this.disabled) return;
    const box = this.tagName === "INPUT" && /^(?:checkbox|radio)$/u.test(this.type);
    if (box) this.checked = this.type === "radio" || !this.checked;
    this.dispatchEvent(new FakeEvent("click", PRESS));
    if (box) this.dispatchEvent(new FakeEvent("change", { bubbles: true }));
  }
  focus() { if (this.isConnected && !this.disabled && !this.closest("[hidden]")) this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  get focused() { return this.ownerDocument.activeElement === this; }
  select() {}
  setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
  scrollIntoView() {}
  scrollTo() {}

  // Dialogs and popovers.
  show() { this.open = true; }
  showModal() { this.open = true; }
  close() {
    if (!this.open) return;
    this.open = false;
    // As in a browser, the page hears of it after the call has returned.
    queueMicrotask(() => this.dispatchEvent(new FakeEvent("close")));
  }
  get popoverOpen() { return this.popover; }
  showPopover() { this.turnPopover(true); }
  hidePopover() { this.turnPopover(false); }
  togglePopover(force = !this.popover) { this.turnPopover(force); return force; }
  private turnPopover(open: boolean) {
    if (this.popover === open) return;
    this.popover = open;
    // As in a browser, the page hears of it after the call has returned.
    queueMicrotask(() => this.dispatchEvent(new FakeEvent("toggle", { newState: open ? "open" : "closed" })));
  }

  // Nothing is laid out: what is not hidden is visible, in a box of one size.
  checkVisibility() { return !this.closest("[hidden]"); }
  getClientRects() { return this.checkVisibility() ? [this.getBoundingClientRect()] : []; }
  getBoundingClientRect() { return { x: 24, y: 80, left: 24, top: 80, right: 140, bottom: 112, width: 116, height: 32 }; }
}

export class FakeDocument {
  readonly documentElement: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;
  readonly listeners = new Listeners();
  activeElement: FakeElement | null = null;
  hidden = false;
  visibilityState = "visible";
  constructor(lang = "en") {
    this.documentElement = new FakeElement("html", this);
    this.documentElement.setAttribute("lang", lang);
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
    this.documentElement.append(this.head, this.body);
  }
  get location() { return (globalThis as Record<string, any>).location; }
  createElement(tag: string) { return new FakeElement(tag, this); }
  createTextNode(text: string) { return new FakeText(text); }
  createDocumentFragment() { return new FakeElement("#fragment", this); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector: string) { return [...(this.documentElement.matches(selector) ? [this.documentElement] : []), ...this.documentElement.querySelectorAll(selector)]; }
  getElementById(id: string) { return this.documentElement.querySelector(`[id="${id}"]`); }
  hasFocus() { return true; }
  contains(node: unknown) { return node === this || this.documentElement.contains(node); }
  addEventListener(type: string, listener: FakeListener, options?: FakeListenerOptions) { this.listeners.add(type, listener, options); }
  removeEventListener(type: string, listener: FakeListener, options?: FakeListenerOptions) { this.listeners.remove(type, listener, options); }
  dispatchEvent(event: any) {
    event.target ??= this;
    this.listeners.run(event);
    return !event.defaultPrevented;
  }
  async dispatch(event: FakeEvent) {
    event.target ??= this.body;
    await Promise.all(this.listeners.run(event));
    return event;
  }
}

function parseMarkup(markup: string, document: FakeDocument): FakeChild[] {
  const root = new FakeElement("#fragment", document), open = [root];
  const tokens = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^<>"'])*?)(\/?)>|([^<]+|<)/gu;
  for (const [, closing, tag, attributes, selfClosing, text] of markup.matchAll(tokens)) {
    const last = open.at(-1)!, parent = last.content ?? last;
    if (text !== undefined) parent.append(decodeEntities(text));
    else if (closing) {
      const at = open.findLastIndex(element => element.tagName === closing.toUpperCase());
      if (at > 0) open.length = at;
    } else if (tag) {
      const element = document.createElement(tag);
      for (const [, name, double, single, bare] of attributes!.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu)) {
        element.setAttribute(name!, decodeEntities(double ?? single ?? bare ?? ""));
      }
      parent.append(element);
      if (!selfClosing && !VOID_TAGS.has(tag.toLowerCase())) open.push(element);
    }
  }
  return root.childNodes.splice(0).map(node => { node.parentNode = null; return node; });
}

/** Splits at commas or at combinators, leaving those inside brackets, parentheses and quotes alone. */
function splitOutside(selector: string, separators: RegExp): string[] {
  const parts = [""];
  let depth = 0, quote = "";
  for (let index = 0; index < selector.length; index += 1) {
    const letter = selector[index]!;
    if (quote) { if (letter === "\\") { parts[parts.length - 1] += letter + (selector[index += 1] ?? ""); continue; } if (letter === quote) quote = ""; }
    else if (letter === '"' || letter === "'") quote = letter;
    else if (letter === "[" || letter === "(") depth += 1;
    else if (letter === "]" || letter === ")") depth -= 1;
    if (!quote && depth === 0 && separators.test(letter)) parts.push(letter, "");
    else parts[parts.length - 1] += letter;
  }
  return parts;
}

function matchesSelector(element: FakeElement, selector: string, scope = element): boolean {
  return splitOutside(selector, /,/u).some((group, index) => index % 2 === 0 && group.trim() !== "" && matchesChain(element, group.trim(), scope));
}

function matchesChain(element: FakeElement, chain: string, scope: FakeElement): boolean {
  const steps: Array<{ part: string; by: string }> = [];
  let by = " ";
  for (const piece of splitOutside(chain, /[\s>+~]/u)) {
    if (/^[>+~]$/u.test(piece)) by = piece;
    else if (piece.trim()) { steps.push({ part: piece, by }); by = " "; }
  }
  const reach = (at: FakeElement | null, index: number): boolean => {
    if (!at || !matchesCompound(at, steps[index]!.part, scope)) return false;
    if (index === 0) return steps[0]!.by === " " || at.parentElement === scope;
    if (steps[index]!.by === ">") return reach(at.parentElement, index - 1);
    if (steps[index]!.by === "+") return reach(at.previousElementSibling, index - 1);
    const next = (from: FakeElement) => steps[index]!.by === "~" ? from.previousElementSibling : from.parentElement;
    for (let current = next(at); current; current = next(current)) if (reach(current, index - 1)) return true;
    return false;
  };
  return steps.length > 0 && reach(element, steps.length - 1);
}

const ATTRIBUTE = /^\[\s*([\w:-]+)\s*(?:([~^$*|]?=)\s*(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|([^\]\s]*))\s*)?\]/u;
const PSEUDO: Record<string, (element: FakeElement, scope: FakeElement) => boolean> = {
  "scope": (element, scope) => element === scope,
  "root": element => element === element.ownerDocument.documentElement,
  "checked": element => element.checked || element.selected,
  "disabled": element => element.disabled,
  "enabled": element => !element.disabled,
  "empty": element => element.childNodes.length === 0,
  "focus": element => element.focused,
  "focus-within": element => element.contains(element.ownerDocument.activeElement),
  "popover-open": element => element.popoverOpen,
  "modal": element => element.tagName === "DIALOG" && element.open,
  "first-child": element => !element.previousElementSibling,
  "last-child": element => !element.nextElementSibling,
  // Nothing is under the pointer, and no key moved the focus.
  "hover": () => false,
  "active": () => false,
  "focus-visible": () => false,
};

function matchesCompound(element: FakeElement, compound: string, scope: FakeElement): boolean {
  // Read to its end even once it cannot match, so a part this file does not know is always refused.
  let rest = compound, fits = true;
  const take = (pattern: RegExp) => {
    const match = pattern.exec(rest);
    if (match) rest = rest.slice(match[0].length);
    return match;
  };
  const tag = take(/^(?:\*|[a-zA-Z][\w-]*)/u);
  if (tag && tag[0] !== "*" && element.tagName !== tag[0].toUpperCase()) fits = false;
  while (rest) {
    let match: RegExpExecArray | null;
    if ((match = take(/^\.((?:\\.|[\w-])+)/u))) { if (!element.classList.contains(unescape(match[1]!))) fits = false; }
    else if ((match = take(/^#((?:\\.|[\w-])+)/u))) { if (element.id !== unescape(match[1]!)) fits = false; }
    else if ((match = take(ATTRIBUTE))) {
      const actual = element.getAttribute(match[1]!), operator = match[2];
      if (actual === null) { fits = false; continue; }
      const expected = unescape(match[3] ?? match[4] ?? match[5] ?? "");
      if (operator === "=" && actual !== expected || operator === "^=" && !actual.startsWith(expected) || operator === "$=" && !actual.endsWith(expected)
        || operator === "*=" && !actual.includes(expected) || operator === "~=" && !actual.split(/\s+/u).includes(expected)
        || operator === "|=" && actual !== expected && !actual.startsWith(expected + "-")) fits = false;
    } else if (/^:(?:not|is|where|has)\(/u.test(rest)) {
      const name = rest.slice(1, rest.indexOf("("));
      let depth = 0, end = name.length + 1;
      do { depth += rest[end] === "(" ? 1 : rest[end] === ")" ? -1 : 0; end += 1; } while (depth && end < rest.length);
      const inner = rest.slice(name.length + 2, end - 1);
      rest = rest.slice(end);
      const found = name === "has" ? element.querySelector(inner) !== null : matchesSelector(element, inner, scope);
      if (found === (name === "not")) fits = false;
    } else if ((match = take(/^:([a-z-]+)/u)) && PSEUDO[match[1]!]) { if (!PSEUDO[match[1]!]!(element, scope)) fits = false; }
    // A silent "no match" here would let a page's wrong selector, or a gap in this file, pass as an element that is not there.
    else throw new Error(`fake-page.ts does not know this selector: ${compound}`);
  }
  return fits;
}

const unescape = (raw: string) => raw.replace(/\\(.)/gu, "$1");
