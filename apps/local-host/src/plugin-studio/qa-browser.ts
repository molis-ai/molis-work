import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOOPBACK_BIND_HOST, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { HostSurfaceAction, HostSurfaceContext, HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { homeBinding, hostLog, runWithLocale, secretMatches, trackHostListener } from "@molis-ai/molis-work-host-base";
import { type StudioQaBrowserPort, type StudioQaChange, type StudioQaStep, type StudioSandboxRef, studioErrors } from "@molis-ai/molis-work-plugin-studio";
import { BrowserHost, createBrowserSurfaceDriver, fetchHomeBrowser, FIXED_BROWSER, homeBrowser, isBrowserError, type LocatedBrowser } from "@molis-ai/molis-work-service-browser";
import { createFrameAssets } from "../web-assets.js";
import { isWebLocale, WEB_LOCALES } from "../web-locale.js";
import { comes, measureLayout, pageSays, passageOn } from "./qa-layout.js";
import { handlePluginStudioSandboxPreviewHttp } from "./preview.js";

/**
 * The browser QA looks at a draft's page with (S-studio-qa-browser). It is a browser of its own, with a profile that lasts as long as it
 * runs, apart from the side panel's and from the person's. It opens the sandbox preview at an address that serves nothing else: the page
 * the person previews holds the workbench's own session, and an Agent that drives a browser must never be handed that (C-01).
 */

/** How long a page has to draw itself: a sandboxed plugin's first load compiles nothing, but starts its worker. */
const DRAWS_WITHIN_MS = 30_000;
/** How long words stay away before they have gone: a page that empties and is drawn anew with them has let nothing go. */
const GONE_FOR_MS = 500;

/**
 * Outside every call. The first look starts the listener and the browser, and whatever Node starts in a call belongs to it from then on: each
 * page they answer would be taken for a part of that one look, and be refused what it asks in the person's name.
 */
const outsideCalls = AsyncLocalStorage.snapshot();

/** Signs the addresses the person watches a page at; of this process, never written down. */
const VIEW_SECRET = randomBytes(32);
const viewKey = (buildUuid: string, view: string) => createHmac("sha256", VIEW_SECRET).update(`studio-qa-view\0${buildUuid}\0${view}`).digest("hex");

interface Shown {
  readonly context: HostSurfaceContext;
  /** Names this one page to whoever watches it. */
  readonly view: string;
  /** Those who watch it, each told when it is gone. */
  readonly watched: Set<() => void>;
  driver?: HostSurfaceDriver;
  page?: ReturnType<BrowserHost["page"]>;
  address?: string;
  instanceId: string | null;
  locale: string;
  /** The language QA asked to see it in, kept until it asks for another. */
  asked?: string;
}
type ReadyShown = Shown & { readonly driver: HostSurfaceDriver; readonly page: ReturnType<BrowserHost["page"]> };

/** Deterministic per-Home temporary profile folder so `BrowserHost.stopLeftover()` finds and sweeps crash orphans on restart. */
function qaBrowserFolder(home: string): string {
  const realHome = (() => { try { return realpathSync(home); } catch { return resolve(home); } })();
  const hash = sha256Hex(realHome).slice(0, 16);
  const folder = join(realpathSync(tmpdir()), `molis-work-studio-qa-${hash}`);
  const uid = process.getuid?.();
  const existing = lstatSync(folder, { throwIfNoEntry: false });
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory() || (uid !== undefined && existing.uid !== uid))) {
    throw studioErrors.sandbox_unavailable("QA browser profile path is unsafe", { key: "common.error.unavailable" });
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const stat = lstatSync(folder);
  if (stat.isSymbolicLink() || !stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) {
    throw studioErrors.sandbox_unavailable("QA browser profile path is unsafe", { key: "common.error.unavailable" });
  }
  return realpathSync(folder);
}

/** Where the preview is served for QA alone: the platform's static frame files, and the sandbox's own signed addresses (`preview.ts`). */
class PreviewListener {
  #listening: Promise<{ readonly server: http.Server; readonly origin: string }> | undefined;
  constructor(private readonly home: string, private readonly localeFor: (url: URL) => string) {}

  origin(): Promise<string> { return this.#open().then(({ origin }) => origin); }

  #open() {
    return this.#listening ??= outsideCalls(() => new Promise<{ server: http.Server; origin: string }>((resolveOrigin, reject) => {
      const asset = createFrameAssets();
      const server = trackHostListener(http.createServer((request, response) => {
        const refuse = () => { response.writeHead(404, { "cache-control": "no-store" }); response.end(); };
        // A name that only resolves here is another site's (DNS rebinding), and a page elsewhere on this computer sends its own origin.
        if (request.headers.host !== new URL(origin).host || request.method === "POST" && request.headers.origin !== origin) return refuse();
        const url = URL.parse(request.url ?? "/", origin);
        if (!url) return refuse();
        const locale = this.localeFor(url);
        void runWithLocale(isWebLocale(locale) ? locale : "en", async () => {
          if (await asset(request, response, url.pathname) || await handlePluginStudioSandboxPreviewHttp(request, response, url, this.home, origin)) return;
          refuse();
        }).catch(error => { hostLog.warn("plugin-studio", "qa_preview_failed", error); if (!response.headersSent) refuse(); else response.destroy(); });
      }));
      let origin = "";
      server.once("error", reject);
      server.listen(0, LOOPBACK_BIND_HOST, () => {
        const address = server.address();
        origin = loopbackOrigin(typeof address === "object" && address ? address.port : 0);
        // Nothing waits for it: the Home may close with it open.
        server.unref();
        resolveOrigin({ server, origin });
      });
    })).catch(error => { this.#listening = undefined; throw error; });
  }

  async close(): Promise<void> {
    const open = await this.#listening?.catch(() => undefined);
    if (!open) return;
    open.server.closeAllConnections();
    await new Promise<void>(resolveClosed => open.server.close(() => resolveClosed()));
  }
}

export interface StudioQaBrowserOptions {
  /** Which browser it runs; the one the side panel finds unless given. */
  readonly locate?: () => LocatedBrowser | null;
  /** Told the address the preview is served at, the only one the browser may load. */
  readonly opened?: (origin: string) => void;
}

const PREVIEW_BUILD_PATH = /^\/(?:studio-sandbox|api\/plugin-studio\/sandbox-preview)\/([^/]+)/u;

export class StudioQaBrowser implements StudioQaBrowserPort {
  readonly #preview: PreviewListener;
  readonly #shown = new Map<string, Shown>();
  #browser: Promise<{ readonly host: BrowserHost; readonly folder: string }> | undefined;
  #stopping: Promise<void> | undefined;
  #closed = false;

  constructor(private readonly home: string, private readonly options: StudioQaBrowserOptions = {}) {
    this.#preview = new PreviewListener(home, url => this.#localeFor(url));
  }

  #localeFor(url: URL): string {
    const instanceId = url.searchParams.get("i");
    if (instanceId) {
      for (const shown of this.#shown.values()) if (shown.instanceId === instanceId) return shown.locale;
    }
    const buildId = PREVIEW_BUILD_PATH.exec(url.pathname)?.[1];
    if (buildId) {
      const matched = [...this.#shown.entries()].filter(([id]) => id === buildId || id.startsWith(`${buildId}/`));
      if (matched.length === 1) return matched[0]![1].locale;
    }
    return "en";
  }

  async look(sandbox: StudioSandboxRef, address: string, call: { readonly locale: string | null; readonly language?: string; readonly signal?: AbortSignal }): Promise<string> {
    if (call.language !== undefined && !isWebLocale(call.language)) throw unavailable(`There is no interface language "${call.language}"; there are ${WEB_LOCALES.join(", ")}`);
    const shown = await this.#open(sandbox, address, call);
    return this.#read(shown, call.signal);
  }

  async act(sandbox: StudioSandboxRef, address: string, step: StudioQaStep, call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<string> {
    const shown = await this.#open(sandbox, address, call), current = () => { call.signal?.throwIfAborted(); shown.context.assertCurrent(); };
    for (const action of step.action === "drag" ? [await dragOf(step, shown.page, current)] : actionsOf(step, shown.page.snapshot().viewport)) {
      call.signal?.throwIfAborted();
      await shown.driver.perform(action, shown.context, await target(shown));
    }
    return this.#read(shown, call.signal);
  }

  async check(sandbox: StudioSandboxRef, address: string, step: StudioQaStep, { words, goes = false }: StudioQaChange, call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<"met" | "unmet" | "already"> {
    const shown = await this.#open(sandbox, address, call);
    const current = () => { call.signal?.throwIfAborted(); shown.context.assertCurrent(); };
    // What is told outside the page goes by itself after a while, so it is no sign that something went from the page.
    const beside = async () => !goes && (await outside(shown.page)).told.some(told => plain(told) === plain(words));
    // A scroll only brings on the screen what may have been on the page all along, and looking for it may scroll no further.
    const [anywhere, readable] = step.action === "scroll" ? ["seen", "seen"] as const : ["says", "shows"] as const;
    // Use the token from the last observation. Another look would retire it before the press.
    if ((await pageSays(shown.page, anywhere, words, current) || await beside()) !== goes) return "already";
    await this.act(sandbox, address, step, call);
    const so = async () => goes ? !await pageSays(shown.page, anywhere, words, current) : await pageSays(shown.page, readable, words, current) || await beside();
    return await comes(so, current, DRAWS_WITHIN_MS, goes ? GONE_FOR_MS : 0) ? "met" : "unmet";
  }

  async measure(sandbox: StudioSandboxRef, address: string, shows: string, call: { readonly locale: string | null; readonly signal?: AbortSignal }) {
    const shown = await this.#open(sandbox, address, call), current = () => { call.signal?.throwIfAborted(); shown.context.assertCurrent(); };
    return await pageSays(shown.page, "says", shows, current) ? measureLayout(shown.page, shows, current) : null;
  }

  async download(signal?: AbortSignal): Promise<{ name: string; version: string }> {
    const { name } = await fetchHomeBrowser(this.home, signal);
    return { name, version: FIXED_BROWSER.version };
  }

  /** Where the person can watch QA at work on this draft now; null while QA has no page of it open. */
  viewOf(buildUuid: string): string | null {
    const [, shown] = [...this.#shown].reverse().find(([id, { address }]) => id.startsWith(`${buildUuid}/`) && address !== undefined) ?? [];
    return shown ? `/studio-qa/${encodeURIComponent(buildUuid)}/view?v=${shown.view}&k=${viewKey(buildUuid, shown.view)}` : null;
  }

  #viewed(buildUuid: string, view: string | null, key: string | null): Shown | undefined {
    if (!view || !key || !secretMatches(viewKey(buildUuid, view), key)) return undefined;
    return [...this.#shown].find(([id, shown]) => id.startsWith(`${buildUuid}/`) && shown.view === view)?.[1];
  }

  mayWatch(buildUuid: string, view: string | null, key: string | null): boolean { return this.#viewed(buildUuid, view, key) !== undefined; }

  /** The page's frames as they are drawn, until the returned function is called or the page is gone (`over`). */
  watch(buildUuid: string, view: string | null, key: string | null, frame: (jpeg: Buffer) => void, over: () => void): () => void {
    const shown = this.#viewed(buildUuid, view, key);
    if (!shown?.page) { over(); return () => undefined; }
    const { page } = shown, listener = { state: () => undefined, frame }, detach = page.watch(listener);
    page.setVisible(listener, true);
    shown.watched.add(over);
    return () => { shown.watched.delete(over); detach(); };
  }

  async clear(sandbox: StudioSandboxRef): Promise<void> {
    const key = keyOf(sandbox), gone = [...this.#shown].filter(([id]) => id === key || sandbox.conversation === undefined && id.startsWith(`${sandbox.build_uuid}/`));
    if (!gone.length) return;
    for (const [id, shown] of gone) { this.#shown.delete(id); goneFrom(shown); }
    const running = await this.#browser?.catch(() => undefined);
    await Promise.all(gone.map(async ([id, shown]) => {
      await shown.driver?.close().catch(error => hostLog.warn("plugin-studio", "qa_page_close_failed", error));
      await running?.host.closePage(id);
    }));
    // The process goes with its last page: it holds a profile and memory for nobody.
    if (!this.#shown.size) await this.#stop();
  }

  async close(): Promise<void> {
    this.#closed = true;
    const shown = [...this.#shown.values()];
    this.#shown.clear();
    for (const one of shown) goneFrom(one);
    await Promise.allSettled(shown.map(({ driver }) => driver?.close()));
    await this.#stop();
    await this.#preview.close();
  }

  async #stop(): Promise<void> {
    while (this.#stopping) await this.#stopping;
    if (!this.#closed && this.#shown.size > 0) return;
    const pending = this.#browser;
    if (!pending) return;
    this.#browser = undefined;
    const stop = (async () => {
      const running = await pending.catch(() => undefined);
      if (!running) return;
      await running.host.close().catch(error => hostLog.warn("plugin-studio", "qa_browser_close_failed", error));
      rmSync(running.folder, { recursive: true, force: true });
    })();
    this.#stopping = stop;
    try { await stop; } finally { if (this.#stopping === stop) this.#stopping = undefined; }
  }

  async #host(assertCurrent: () => void): Promise<BrowserHost> {
    for (;;) {
      assertCurrent();
      if (this.#stopping) { await this.#stopping; continue; }
      assertCurrent();
      let pending = this.#browser;
      if (!pending) {
        const created = outsideCalls(() => this.#preview.origin().then(origin => {
          if (this.#closed) throw studioErrors.sandbox_unavailable("QA browser closed", { key: "common.error.unavailable" });
          this.options.opened?.(origin);
          const folder = qaBrowserFolder(this.home);
          return { folder, host: new BrowserHost({ homeDirectory: folder, locate: this.options.locate ?? (() => homeBrowser(this.home)), onlyOrigins: () => [origin] }) };
        }));
        pending = created.catch(error => { if (this.#browser === pending) this.#browser = undefined; throw error; });
        this.#browser = pending;
      }
      const { host } = await pending;
      assertCurrent();
      if (this.#browser !== pending) continue;
      return host;
    }
  }

  async #open(sandbox: StudioSandboxRef, address: string, { locale, language, signal }: { readonly locale: string | null; readonly language?: string; readonly signal?: AbortSignal }): Promise<ReadyShown> {
    signal?.throwIfAborted();
    if (this.#closed) throw studioErrors.sandbox_unavailable("QA browser closed", { key: "common.error.unavailable" });
    const key = keyOf(sandbox), asked = language ?? this.#shown.get(key)?.asked, wanted = asked ?? locale, chosenLocale = wanted && isWebLocale(wanted) ? wanted : "en";
    const instanceId = URL.parse(address, "http://127.0.0.1")?.searchParams.get("i") ?? null;
    // Reserve the slot before any `await` so concurrent `clear()` / `close()` invalidates it instead of leaking a page or browser (C-09).
    let shown = this.#shown.get(key);
    const created = !shown;
    if (!shown) {
      const context: HostSurfaceContext = { session_id: key, beforeEffect() {}, assertCurrent: () => {
        if (this.#closed || this.#shown.get(key)?.context !== context) throw unavailable("The page was closed");
      } };
      this.#shown.set(key, shown = { context, instanceId, locale: chosenLocale, view: randomUUID(), watched: new Set() });
    }
    const assertCurrent = () => {
      signal?.throwIfAborted();
      if (this.#closed) throw studioErrors.sandbox_unavailable("QA browser closed", { key: "common.error.unavailable" });
      if (this.#shown.get(key) !== shown) throw unavailable("The page was closed");
    };
    if (asked !== undefined) shown.asked = asked;
    let host: BrowserHost | undefined, navigating = false;
    try {
      const origin = await this.#preview.origin();
      assertCurrent();
      const url = new URL(address, origin).href;
      host = await this.#host(assertCurrent);
      const page = shown.page ?? (shown.page = host.page(key));
      const driver = shown.driver ?? (shown.driver = createBrowserSurfaceDriver(page, undefined, undefined, { framed: true, whole: true }));
      if (shown.address === url && shown.locale === chosenLocale && !page.snapshot().problem) return shown as ReadyShown;
      navigating = true;
      shown.address = undefined;
      shown.locale = chosenLocale;
      shown.instanceId = instanceId;
      await page.ensure();
      assertCurrent();
      const result = await page.navigate(url);
      assertCurrent();
      if (result?.problem) throw unavailable(`The preview did not load (${result.problem.detail})`);
      await this.#drawn(page, assertCurrent);
      assertCurrent();
      shown.address = url;
      return { ...shown, driver, page };
    } catch (error) {
      const keepExisting = Boolean(!navigating && signal?.aborted && !created && shown.address !== undefined && this.#shown.get(key) === shown);
      if (!keepExisting) {
        if (this.#shown.get(key) === shown) this.#shown.delete(key);
        goneFrom(shown);
        await shown.driver?.close().catch(() => undefined);
        await host?.closePage(key).catch(() => undefined);
        if (!this.#shown.size) await this.#stop();
      }
      if (isBrowserError(error) && error.code === "browser.not_found") throw studioErrors.qa_browser_missing("This computer has no browser that can be used", { key: "workbench.plugin-studio.error.qa-browser-missing" });
      throw error;
    }
  }

  /** The preview says itself when the draft's page stands, or why it could not be opened (`sandbox-preview.ts`). */
  async #drawn(page: ReturnType<BrowserHost["page"]>, assertCurrent: () => void): Promise<void> {
    for (const until = Date.now() + DRAWS_WITHIN_MS; ;) {
      assertCurrent();
      // The browser answers a navigation while the page before it still stands, and that one may say that it is ready.
      const { ready, error } = page.snapshot().loading ? { ready: false, error: "" } : await outside(page);
      assertCurrent();
      if (ready) return;
      if (error || Date.now() > until) throw unavailable(error ? `The page failed while it opened: ${error}` : "The page did not finish opening");
      await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
    }
  }

  async #read(shown: ReadyShown, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    shown.context.assertCurrent();
    const text = new TextDecoder().decode(await shown.driver.observe("accessibility-tree", shown.context, await target(shown)));
    signal?.throwIfAborted();
    shown.context.assertCurrent();
    // What the page tells the person through the workbench (a toast) is drawn around it, not in it.
    const { said } = await outside(shown.page);
    return said ? `${text}\n\nSaid outside the page: ${said}` : text;
  }
}

const keyOf = ({ build_uuid, conversation }: StudioSandboxRef): string => conversation === undefined ? build_uuid : `${build_uuid}/${conversation}`;
const unavailable = (message: string) => studioErrors.qa_browser_page(message, { key: "workbench.plugin-studio.error.qa-browser-page" });
const target = async ({ driver, context }: ReadyShown) => ({ identity: await driver.identity(context), scope: await driver.scope(context), assertCurrent: () => context.assertCurrent() });

const plain = (words: string): string => words.replace(/\s+/gu, " ").trim();

/** Whoever watches a page hears that it is gone. */
function goneFrom({ watched }: Shown): void { for (const over of [...watched]) over(); watched.clear(); }

/** What the preview's own document says of the page it frames. `said`: the notices that are drawn there now, `told` each with its parts, since a notice offers what can be done about it beside what it tells. */
async function outside(page: ReturnType<BrowserHost["page"]>): Promise<{ ready: boolean; error: string; said: string; told: string[] }> {
  const session = await page.session();
  // The regions a screen reader is spoken to through keep their last words, long after the notice itself is gone.
  const { result } = await session.send("Runtime.evaluate", { returnByValue: true, expression: `(() => { const { studioSandboxReady, studioSandboxError } = document.body?.dataset ?? {};
    const notices = [...document.querySelectorAll('[role="status"],[role="alert"]')].filter(item => item.checkVisibility() && !item.matches('[data-studio-sandbox-error],[data-mw-announce]')), wordsOf = item => item.innerText.trim();
    return { ready: studioSandboxReady !== undefined || document.querySelector('[data-studio-sandbox-no-client]') !== null, error: studioSandboxError ?? '',
      said: notices.map(wordsOf).filter(Boolean).join('\\n'), told: notices.flatMap(item => [item, ...item.children]).map(wordsOf) }; })()` }) as { result?: { value?: { ready: boolean; error: string; said: string; told: string[] } } };
  return result?.value ?? { ready: false, error: "", said: "", told: [] };
}

const needs = (action: string, field: string) => new ActionError("actions.input_invalid", `${action} needs ${field}`, { kind: "invalid", text_key: "common.error.invalid" });

/** A drag with the mouse: a control is taken hold of in its middle, and a passage gone over from its first letter to its last, or taken hold of at its first. */
async function dragOf({ node, text, by }: StudioQaStep, page: ReturnType<BrowserHost["page"]>, current: () => void): Promise<HostSurfaceAction> {
  const way = by && { x: by.right ?? 0, y: by.down ?? 0 };
  if (way && !way.x && !way.y) throw unavailable("drag needs a way to go: right or down in by, other than 0");
  if (node !== undefined) { if (!way) throw unavailable("drag with a node needs by, how far the control goes"); return { what: "drag", x: 0, y: 0, to_x: way.x, to_y: way.y, node }; }
  if (!text?.trim()) throw unavailable("drag needs the node of a control, or the text of a passage on the screen");
  const at = await passageOn(page, text, current);
  if (!at) throw unavailable(`"${text}" is not on the screen from its beginning to its end: take the words as the page has them, and scroll until all of them are there`);
  return { what: "drag", ...at.from, to_x: way ? at.from.x + way.x : at.to.x, to_y: way ? at.from.y + way.y : at.to.y };
}

/** One step of QA's as the browser's own: a control is pressed where it is now, and typing replaces what a field holds. */
function actionsOf({ action, node, text, keys, to }: StudioQaStep, { width, height }: { readonly width: number; readonly height: number }): HostSurfaceAction[] {
  // Most of a screen, so that a line is never lost between two looks; over the middle, whatever scrolls there.
  if (action === "scroll") return [{ what: "scroll", x: width / 2, y: height / 2, dx: 0, dy: Math.round(height * (to === "up" ? -0.8 : 0.8)) }];
  const press = (clicks: number): HostSurfaceAction => ({ what: "pointer", x: 0, y: 0, button: "left", clicks, ...(node ? { node } : {}) });
  if (action !== "press" && !node) throw needs(action, "node");
  if (action === "click") return [press(1)];
  if (action === "press") { if (!keys?.length) throw needs(action, "keys"); return [{ what: "key", keys }]; }
  if (text === undefined) throw needs(action, "text");
  return [press(1), { what: "key", keys: [process.platform === "darwin" ? "Meta" : "Control", "a"] }, ...(text ? [{ what: "text" as const, text }] : [{ what: "key" as const, keys: ["Backspace"] }])];
}

const browsers = homeBinding<StudioQaBrowser>("studio-qa-browser", {
  release: browser => { void browser.close().catch(error => hostLog.warn("studio", "qa_browser_close_failed", error)); },
});

/** The Home's QA browser. Nothing starts until QA looks at a page. */
export function pluginStudioQaBrowserFor(home: string): StudioQaBrowser {
  const existing = browsers.get(home);
  if (existing) return existing;
  const browser = new StudioQaBrowser(home);
  browsers.bind(home, browser);
  return browser;
}

/** The Home's QA browser when there is one; never makes one. */
export const studioQaBrowserHandle = (home: string): StudioQaBrowser | undefined => browsers.get(home);

/** Closes it as the Host closes. */
export async function closePluginStudioQaBrowser(home: string): Promise<void> {
  const browser = browsers.get(home);
  if (!browser) return;
  browsers.drop(home, browser);
  await browser.close();
}
