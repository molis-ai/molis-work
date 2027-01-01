import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import vm from "node:vm";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { MiniElement } from "./mini-element.js";
import { gitManifest } from "@molis-ai/molis-work-plugin-git";
import { MiniElement } from "./mini-element.js";
import { pageClientScript } from "./page-client-script.js";
import { pageRequest } from "./page-request.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./page-text-packs.js";

// Run the shipped Git module in an empty frame and let it draw both panels.

export async function waitUntil(predicate: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(predicate(), `condition not reached: ${what}`);
}

export function mountGitClientHarness(
  t: TestContext,
  reply: (path: string, method: string, body: Record<string, unknown> | undefined, query: URLSearchParams) => unknown | Promise<unknown>,
  options: { locale?: "zh" | "en" | "ja"; sendCard?: UiPluginClientHost["sendCard"]; holdNextShow?: () => boolean; onShowBlocked?: () => Promise<void> } = {},
) {
  const locale = options.locale ?? "zh";
  const packs = ["workbench", "git"].map(owner => shippedPagePack(owner, locale));
  const observers = new Set<() => void>();
  let mutationQueued = false;
  const notifyMutated = () => {
    if (mutationQueued) return;
    mutationQueued = true;
    queueMicrotask(() => { mutationQueued = false; for (const cb of observers) cb(); });
  };

  const body = new MiniElement("body", notifyMutated);
  const root = new MiniElement("section", notifyMutated);
  root.setAttribute("data-work-surface", gitManifest.plugin_uuid);
  body.append(root);

  const requests: string[] = [], aborted: string[] = [];
  const bodies = new Map<string, Record<string, unknown>[]>();
  const blocked = new Set<string>();
  const pending = new Map<string, Array<{ resolve(v: unknown): void; reject(e: unknown): void }>>();
  const drafts = new Map<string, string>();
  const refreshHandlers = new Set<() => unknown>();

  let visible = false, alive = true, viewController = new AbortController();
  const lifeController = new AbortController();
  const visibleEffects: Array<{ start: (signal: AbortSignal) => (() => void) | void; stop?: (() => void) | void }> = [];
  const mountPluginClient = () => ({
    get alive() { return alive; },
    get visible() { return visible; },
    signal: lifeController.signal,
    assertCurrent(signal?: AbortSignal) {
      if (!alive || signal?.aborted) throw new DOMException("Aborted", "AbortError");
    },
    listen(target: MiniElement, type: string, listener: (e: Record<string, unknown>) => void) {
      target.addEventListener(type, listener, { signal: lifeController.signal });
    },
    whenVisible(start: (signal: AbortSignal) => (() => void) | void) {
      const effect: { start: typeof start; stop?: (() => void) | void } = { start };
      visibleEffects.push(effect);
      if (visible) effect.stop = start(viewController.signal);
    },
  });

  const setVisible = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    if (visible) {
      viewController = new AbortController();
      for (const effect of visibleEffects) effect.stop = effect.start(viewController.signal);
    } else {
      viewController.abort(new DOMException("View hidden", "AbortError"));
      for (const effect of visibleEffects) { const stop = effect.stop; effect.stop = undefined; stop?.(); }
    }
  };
  t.after(() => { alive = false; setVisible(false); lifeController.abort(); });

  const route = async (url: string, init: { method?: string; body?: Record<string, unknown>; signal?: AbortSignal } = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const parsed = new URL(url, "http://127.0.0.1");
    const key = `${method} ${parsed.pathname}`;
    if (init.body && method === "POST") bodies.set(key, [...bodies.get(key) ?? [], init.body]);
    requests.push(key);
    if (blocked.has(key)) {
      return await new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        pending.set(key, [...pending.get(key) ?? [], entry]);
        init.signal?.addEventListener("abort", () => {
          aborted.push(key);
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }
    const result = await reply(parsed.pathname, method, init.body, parsed.searchParams);
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return result;
  };

  let decide: ((state: string) => unknown) | undefined;
  let shows = 0;

  class FakeMutationObserver {
    constructor(private readonly callback: () => void) {}
    observe() { observers.add(this.callback); }
    disconnect() { observers.delete(this.callback); }
  }
  const fakeDocument = {
    body,
    documentElement: Object.assign(new MiniElement("html"), { lang: locale }),
    hasFocus: () => visible,
    createElement: (tag: string) => {
      if (tag !== "template") return new MiniElement(tag, notifyMutated);
      const content = new MiniElement("#FRAGMENT");
      return { content, set innerHTML(html: string) { content.innerHTML = html; } };
    },
    createTextNode: (text: string) => Object.assign(new MiniElement("#TEXT", notifyMutated), { textContent: text }),
    createDocumentFragment: () => new MiniElement("#FRAGMENT", notifyMutated),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };

  const sandbox: Record<string, unknown> = {
    document: fakeDocument,
    window: {},
    HTMLElement: MiniElement,
    Element: MiniElement,
    MutationObserver: FakeMutationObserver,
    molisWorkRequest: pageRequest({
      origin: "http://127.0.0.1", token: () => "page", newKey: randomUUID, readText: pageTextForPacks(locale, packs),
      fetch: async (url, init) => Response.json(await route(url, {
        method: init.method, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined, signal: init.signal,
      })),
    }, fakeDocument.createElement),
    crypto: { randomUUID, subtle: globalThis.crypto.subtle },
    URL, URLSearchParams, AbortController, AbortSignal, DOMException, TextEncoder,
    Uint8Array, Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math, Date,
    setTimeout, clearTimeout, queueMicrotask, addEventListener() {}, removeEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const factory = vm.runInContext(pageClientScript("git"), ctx) as (host: unknown) => unknown;

  const host = {
    root,
    pluginId: gitManifest.plugin_uuid,
    route: (path: string) => path,
    pluginRoute: (path: string) => "/git" + path,
    headers: () => ({}),
    mountPluginClient,
    sendCard: options.sendCard,
    onRefresh: (handler: () => unknown) => { refreshHandlers.add(handler); return () => refreshHandlers.delete(handler); },
    drafts: {
      read: async (key: string) => drafts.get(key) ?? null,
      write: async (key: string, value: string | null) => { if (value === null) drafts.delete(key); else drafts.set(key, value); },
      compareAndSwap: async (key: string, expected: string | null, value: string | null) => {
        if ((drafts.get(key) ?? null) !== expected) return false;
        if (value === null) drafts.delete(key); else drafts.set(key, value);
        return true;
      },
    },
    reviews: {
      show: async (_el: unknown, _query: unknown, opts: { onDecision: (state: string) => unknown }) => {
        decide = opts.onDecision;
        shows++;
        if (options.holdNextShow?.()) await options.onShowBlocked?.();
      },
    },
  };
  factory(host);
  Object.assign(root.querySelector("[data-git-diff]")!, { ownerDocument: fakeDocument });

  const q = (selector: string) => {
    const found = root.querySelector(selector);
    assert.ok(found, `missing ${selector}`);
    return found;
  };
  const count = (key: string) => requests.filter(r => r === key).length;
  const fireRefresh = async () => { await Promise.all([...refreshHandlers].map(h => h())); };
  return { root, q, setVisible, count, requests, bodies, aborted, blocked, pending, fireRefresh,
    get shows() { return shows; },
    decide: (state: string) => { assert.ok(decide, "review onDecision registered"); return decide(state); } };
}
