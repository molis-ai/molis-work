import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";
import type { State } from "../../plugins/native/coding/src/browser/main/page.js";
import { codingModule } from "../coding-piece.js";
import { fakeLifetime } from "./fake-client-lifetime.js";
import { MiniElement } from "./mini-element.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./page-text-packs.js";

const mount = codingModule("main/mount-core");

export function typeIn(field: MiniElement, text: string) {
  assert.ok(!field.disabled && !field.readOnly);
  field.value = text;
  field.dispatchEvent({ type: "input" });
}

function after(this: MiniElement, node: MiniElement) { this.parentElement!.insertBefore(node, this.nextElementSibling); }
function prepend(this: MiniElement, ...nodes: (MiniElement | string)[]) { this.replaceChildren(...nodes, ...this.childNodes); }

/** Real Coding page, selectors and event bubbling in an isolated VM. Each test mounts the component it exercises. */
export function codingPageView(locale = "zh") {
  const root = new MiniElement("body"), life = fakeLifetime(), store = new Map<string, string>();
  const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  class Field extends MiniElement {
    selectionStart = 0; selectionEnd = 0;
    override focus() { document.activeElement = this; }
    setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
    select() { this.setSelectionRange(0, this.value.length); }
  }
  class TextArea extends Field {}
  class Button extends MiniElement {}
  function createElement(tag: string) {
    const node = tag === "textarea" ? new TextArea(tag) : tag === "input" ? new Field(tag) : tag === "button" ? new Button(tag) : new MiniElement(tag);
    if (tag === "details") Object.defineProperty(node, "open", { get: () => node.hasAttribute("open"), set: v => node.toggleAttribute("open", v) });
    if (tag === "button") Object.defineProperty(node, "type", { get: () => node.getAttribute("type"), set: v => node.setAttribute("type", v) });
    Object.assign(node.style, { setProperty() {} });
    return Object.assign(node, { after });
  }
  const document = Object.assign(new EventTarget(), { documentElement: new MiniElement("html"), activeElement: null as MiniElement | null,
    createElement, createTextNode: String, querySelector: (selector: string) => root.querySelector(selector) });
  const ctx = createContext({ document, window: { sessionStorage }, sessionStorage, Element: MiniElement, HTMLButtonElement: Button, HTMLTextAreaElement: TextArea,
    CSS: { escape: String }, location: { pathname: "/coding" }, crypto, structuredClone });
  const packs = ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale));
  runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const lifetime = Object.assign(life.mount(), { visible: true,
    listen(node: MiniElement, ...args: Parameters<MiniElement["addEventListener"]>) { node.addEventListener(...args); } });
  const { q: part, turns, input, s }: {
    q(key: string): MiniElement; turns: MiniElement; input: MiniElement; s: Pick<State, "current" | "configurations">;
  } = runInContext(mount, ctx).createPage({
    root, mountPluginClient: () => lifetime, projectId: () => "p", route: String, view: { initial: { data: { sessions: [] } } },
  });
  const q = (key: string) => Object.assign(part(key), { after, prepend });
  return { ctx, document, Field, TextArea, root, q, turns, input, s, lifetime, store, dispose: () => life.unload(), words: pageTextForPacks(locale, packs) };
}
