import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOOPBACK_BIND_HOST, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { HostSurfaceAction, HostSurfaceContext, HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { homeBinding, hostLog, runWithLocale, trackHostListener } from "@molis-ai/molis-work-host-base";
import { type StudioQaBrowserPort, type StudioQaStep, type StudioSandboxRef, studioErrors } from "@molis-ai/molis-work-plugin-studio";
import { BrowserHost, createBrowserSurfaceDriver, isBrowserError, type LocatedBrowser } from "@molis-ai/molis-work-service-browser";
import { fetchHomeBrowser, FIXED_BROWSER, homeBrowser } from "../fixed-browser.js";
import { createFrameAssets } from "../web-assets.js";
import { isWebLocale } from "../web-locale.js";
import { handlePluginStudioSandboxPreviewHttp } from "./preview.js";

/**
 * The browser QA looks at a draft's page with (S-studio-qa-browser). It is a browser of its own, with a profile that lasts as long as it
 * runs, apart from the side panel's and from the person's. It opens the sandbox preview at an address that serves nothing else: the page
 * the person previews holds the workbench's own session, and an Agent that drives a browser must never be handed that (C-01).
 */

/** How long a page has to draw itself: a sandboxed plugin's first load compiles nothing, but starts its worker. */
const DRAWS_WITHIN_MS = 15_000;

interface Shown { readonly driver: HostSurfaceDriver; readonly context: HostSurfaceContext; address?: string }

/** Where the preview is served for QA alone: the platform's static frame files, and the sandbox's own signed addresses (`preview.ts`). */
class PreviewListener {
  #listening: Promise<{ readonly server: http.Server; readonly origin: string }> | undefined;
  constructor(private readonly home: string, private readonly locale: () => string) {}

  origin(): Promise<string> { return this.#open().then(({ origin }) => origin); }

  #open() {
    return this.#listening ??= new Promise<{ server: http.Server; origin: string }>((resolve, reject) => {
      const asset = createFrameAssets();
      const server = trackHostListener(http.createServer((request, response) => {
        const refuse = () => { response.writeHead(404, { "cache-control": "no-store" }); response.end(); };
        const locale = this.locale();
        void runWithLocale(isWebLocale(locale) ? locale : "en", async () => {
          // A name that only resolves here is another site's (DNS rebinding), and a page elsewhere on this computer sends its own origin.
          if (request.headers.host !== new URL(origin).host || request.method === "POST" && request.headers.origin !== origin) return refuse();
          const url = new URL(request.url ?? "/", origin);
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
        resolve({ server, origin });
      });
    }).catch(error => { this.#listening = undefined; throw error; });
  }

  async close(): Promise<void> {
    const open = await this.#listening?.catch(() => undefined);
    if (!open) return;
    open.server.closeAllConnections();
    await new Promise<void>(resolve => open.server.close(() => resolve()));
  }
}

export interface StudioQaBrowserOptions {
  /** Which browser it runs; the one the side panel finds unless given. */
  readonly locate?: () => LocatedBrowser | null;
  /** Told the address the preview is served at, the only one the browser may load. */
  readonly opened?: (origin: string) => void;
}

export class StudioQaBrowser implements StudioQaBrowserPort {
  readonly #preview: PreviewListener;
  readonly #shown = new Map<string, Shown>();
  #browser: Promise<{ readonly host: BrowserHost; readonly folder: string }> | undefined;
  #locale = "en";
  #closed = false;

  constructor(private readonly home: string, private readonly options: StudioQaBrowserOptions = {}) { this.#preview = new PreviewListener(home, () => this.#locale); }

  async look(sandbox: StudioSandboxRef, address: string, call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<string> {
    const shown = await this.#open(sandbox, address, call);
    return this.#read(sandbox, shown, call.signal);
  }

  async act(sandbox: StudioSandboxRef, address: string, step: StudioQaStep, call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<string> {
    const shown = await this.#open(sandbox, address, call);
    for (const action of actionsOf(step)) {
      call.signal?.throwIfAborted();
      await shown.driver.perform(action, shown.context, await target(shown));
    }
    return this.#read(sandbox, shown, call.signal);
  }

  async download(signal?: AbortSignal): Promise<{ name: string; version: string }> {
    const { name } = await fetchHomeBrowser(this.home, signal);
    return { name, version: FIXED_BROWSER.version };
  }

  async clear(sandbox: StudioSandboxRef): Promise<void> {
    const key = keyOf(sandbox), gone = [...this.#shown].filter(([id]) => id === key || sandbox.conversation === undefined && id.startsWith(`${sandbox.build_uuid}/`));
    if (!gone.length) return;
    for (const [id] of gone) this.#shown.delete(id);
    const running = await this.#browser?.catch(() => undefined);
    await Promise.all(gone.map(async ([id, shown]) => {
      await shown.driver.close().catch(error => hostLog.warn("plugin-studio", "qa_page_close_failed", error));
      await running?.host.closePage(id);
    }));
    // The process goes with its last page: it holds a profile and memory for nobody.
    if (!this.#shown.size) await this.#stop();
  }

  async close(): Promise<void> {
    this.#closed = true;
    const shown = [...this.#shown.values()];
    this.#shown.clear();
    await Promise.allSettled(shown.map(({ driver }) => driver.close()));
    await this.#stop();
    await this.#preview.close();
  }

  async #stop(): Promise<void> {
    const running = await this.#browser?.catch(() => undefined);
    this.#browser = undefined;
    if (!running) return;
    await running.host.close();
    rmSync(running.folder, { recursive: true, force: true });
  }

  async #host(): Promise<BrowserHost> {
    if (this.#closed) throw studioErrors.sandbox_unavailable("QA browser closed", { key: "common.error.unavailable" });
    return (this.#browser ??= this.#preview.origin().then(origin => {
      this.options.opened?.(origin);
      const folder = realpathSync(mkdtempSync(join(tmpdir(), "molis-work-studio-qa-")));
      return { folder, host: new BrowserHost({ homeDirectory: folder, locate: this.options.locate ?? (() => homeBrowser(this.home)), onlyOrigins: () => [origin] }) };
    }).catch(error => { this.#browser = undefined; throw error; })).then(({ host }) => host);
  }

  async #open(sandbox: StudioSandboxRef, address: string, { locale, signal }: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<Shown> {
    signal?.throwIfAborted();
    if (locale) this.#locale = locale;
    const key = keyOf(sandbox), url = new URL(address, await this.#preview.origin()).href, page = (await this.#host()).page(key);
    let shown = this.#shown.get(key);
    if (!shown) {
      const context: HostSurfaceContext = { session_id: key, beforeEffect() {}, assertCurrent: () => { if (this.#shown.get(key)?.context !== context) throw unavailable("The page was closed"); } };
      this.#shown.set(key, shown = { context, driver: createBrowserSurfaceDriver(page, undefined, undefined, { framed: true, whole: true }) });
    }
    if (shown.address === url && !page.snapshot().problem) return shown;
    try {
      await page.ensure();
      const result = await page.navigate(url);
      if (result?.problem) throw unavailable(`The preview did not load (${result.problem.detail})`);
      await this.#drawn(page, signal);
      // Its part ended while the page opened: nobody would close this one.
      if (this.#shown.get(key) !== shown) { await page.close(); throw unavailable("The page was closed"); }
      shown.address = url;
      return shown;
    } catch (error) {
      if (isBrowserError(error) && error.code === "browser.not_found") throw studioErrors.qa_browser_missing("This computer has no browser that can be used", { key: "workbench.plugin-studio.error.qa-browser-missing" });
      throw error;
    }
  }

  /** The preview says itself when the draft's page stands, or why it could not be opened (`sandbox-preview.ts`). */
  async #drawn(page: ReturnType<BrowserHost["page"]>, signal?: AbortSignal): Promise<void> {
    for (const until = Date.now() + DRAWS_WITHIN_MS; ;) {
      signal?.throwIfAborted();
      const { ready, error } = await outside(page);
      if (ready) return;
      if (error || Date.now() > until) throw unavailable(error ? `The page failed while it opened: ${error}` : "The page did not finish opening");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  async #read(sandbox: StudioSandboxRef, shown: Shown, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const text = new TextDecoder().decode(await shown.driver.observe("accessibility-tree", shown.context, await target(shown)));
    // What the page tells the person through the workbench (a toast) is drawn around it, not in it.
    const { said } = await outside((await this.#host()).page(keyOf(sandbox)));
    return said ? `${text}\n\nSaid outside the page: ${said}` : text;
  }
}

const keyOf = ({ build_uuid, conversation }: StudioSandboxRef): string => conversation === undefined ? build_uuid : `${build_uuid}/${conversation}`;
const unavailable = (message: string) => studioErrors.qa_browser_page(message, { key: "workbench.plugin-studio.error.qa-browser-page" });
const target = async ({ driver, context }: Shown) => ({ identity: await driver.identity(context), scope: await driver.scope(context), assertCurrent: () => context.assertCurrent() });

/** What the preview's own document says of the page it frames. */
async function outside(page: ReturnType<BrowserHost["page"]>): Promise<{ ready: boolean; error: string; said: string }> {
  const session = await page.session();
  const { result } = await session.send("Runtime.evaluate", { returnByValue: true, expression: `(() => { const { studioSandboxReady, studioSandboxError } = document.body?.dataset ?? {};
    const said = [...document.querySelectorAll('[role="status"],[role="alert"]')].filter(item => !item.hidden && !item.matches('[data-studio-sandbox-error]')).map(item => item.innerText.trim()).filter(Boolean).join('\\n');
    return { ready: studioSandboxReady !== undefined || document.querySelector('[data-studio-sandbox-no-client]') !== null, error: studioSandboxError ?? '', said }; })()` }) as { result?: { value?: { ready: boolean; error: string; said: string } } };
  return result?.value ?? { ready: false, error: "", said: "" };
}

/** One step of QA's as the browser's own: a control is pressed where it is now, and typing replaces what a field holds. */
function actionsOf({ action, node, text, keys }: StudioQaStep): HostSurfaceAction[] {
  const press = (clicks: number): HostSurfaceAction => ({ what: "pointer", x: 0, y: 0, button: "left", clicks, ...(node ? { node } : {}) });
  const missing = (field: string) => new ActionError("actions.input_invalid", `${action} needs ${field}`, { kind: "invalid", text_key: "common.error.invalid" });
  if (action !== "press" && !node) throw missing("node");
  if (action === "click") return [press(1)];
  if (action === "press") { if (!keys?.length) throw missing("keys"); return [{ what: "key", keys }]; }
  if (text === undefined) throw missing("text");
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

/** Closes it as the Host closes. */
export async function closePluginStudioQaBrowser(home: string): Promise<void> {
  const browser = browsers.get(home);
  if (!browser) return;
  browsers.drop(home, browser);
  await browser.close();
}
