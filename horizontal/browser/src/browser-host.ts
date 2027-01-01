import { browserErrors, isBrowserError } from "./errors.js";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { LOOPBACK_HOSTNAMES, loopbackOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { BrowserPageProblem, BrowserStartFailureDetail } from "@molis-ai/molis-work-contracts/services/browser";
import { atomicWriteFileSync } from "@molis-ai/molis-work-storage";
import { createBrowserPage, type BrowserPage } from "./browser-page.js";
import { CdpConnection, CdpError, type CdpParams } from "./cdp.js";
import { locateBrowser, type LocatedBrowser } from "./locate.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

/**
 * The side panel's browser (specs/archive/side-panel D03/D04): one Chrome-family process per Home, started on first use with
 * its own profile under the Home, and in each project one page per conversation and one of the person's own (Decision 138). The person sees
 * each page through its screencast and drives it through CDP input; the driver of that conversation's AI (specs/archive/side-panel P5) acts on
 * the same page, so what it does is what the person watches. Sign-ins are the profile's: every page has them.
 */
interface BrowserHostOptions {
  readonly homeDirectory: string;
  readonly locate?: () => LocatedBrowser | null;
  /** Origins the pages may never load: the local Host itself serves its control token to whoever loads it. */
  readonly forbiddenOrigins?: () => readonly string[];
  /**
   * For a browser that shows the platform's own pages to an Agent: the only origins anything in it may load, read as it starts. The browser
   * process itself holds it, for every page, frame, worker and request of its own; all else is sent to a proxy that is not there. Its pages'
   * sandboxed frames are drawn in the page's own process, so a look at the page reaches them.
   */
  readonly onlyOrigins?: () => readonly string[];
  readonly launchTimeoutMs?: number;
}

interface Running {
  readonly child: ChildProcess;
  readonly cdp: CdpConnection;
  readonly engine: string;
  readonly downloads: string;
}

// R8 catalog data (Q8): public address-bar search templates. Only an explicit selection enables one.
const BROWSER_SEARCH_ENGINES = [
  { id: "bing", name: "Bing", template: "https://www.bing.com/search?q={query}" },
  { id: "google", name: "Google", template: "https://www.google.com/search?q={query}" },
  { id: "duckduckgo", name: "DuckDuckGo", template: "https://duckduckgo.com/?q={query}" },
  { id: "brave", name: "Brave Search", template: "https://search.brave.com/search?q={query}" },
] as const;

const BROWSER_SEARCH_CHOICES = BROWSER_SEARCH_ENGINES.map(({ id, name }) => ({ id, name }));

export interface BrowserSearch {
  readonly choices: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  selected(): (typeof BROWSER_SEARCH_ENGINES)[number] | undefined;
  select(id: unknown): void;
  resolve(query: string): { url: string } | { query: string };
}

function createBrowserSearch(directory: string): BrowserSearch {
  const file = path.join(directory, "search-engine");
  const selected = () => {
    try {
      const saved = fs.readFileSync(file, "utf8");
      return BROWSER_SEARCH_ENGINES.find(engine => engine.id === saved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };
  return {
    choices: BROWSER_SEARCH_CHOICES,
    selected,
    select(id: unknown): void {
      const engine = BROWSER_SEARCH_ENGINES.find(candidate => candidate.id === id);
      if (!engine) throw browserErrors.load_failed("Unknown browser search engine", { key: "common.error.invalid" });
      atomicWriteFileSync(file, engine.id, { durable: true });
    },
    resolve(query: string): { url: string } | { query: string } {
      const engine = selected();
      return engine ? { url: engine.template.replace("{query}", () => encodeURIComponent(query)) } : { query };
    },
  };
}

/** Pages kept running. Each costs the machine about 75 MB before it has shown anything; one more puts away the longest unused. */
const RUNNING_PAGES = 6;

const pageKey = (projectId: string, conversation: string | null) => JSON.stringify([projectId, conversation]);

export class BrowserHost {
  readonly search: BrowserSearch;
  private running: Promise<Running> | null = null;
  private current: Running | null = null;
  private stopping?: Promise<void>;
  private readonly pages = new Map<string, BrowserPage>();
  private readonly profile: string;
  private readonly downloadDir: string;
  private readonly uploadDir: string;
  private engine: string | null = null;
  private problem: BrowserPageProblem | null = null;
  private closed = false;
  private makingRoom: Promise<void> = Promise.resolve();
  private readonly watchers = new Set<{ readonly projectId: string; readonly told: () => void }>();

  constructor(private readonly options: BrowserHostOptions) {
    const root = path.join(options.homeDirectory, "browser");
    this.search = createBrowserSearch(root);
    this.profile = path.join(root, "profile");
    this.downloadDir = path.join(root, "downloads");
    this.uploadDir = path.join(root, "uploads");
  }

  /** The page of a conversation in a project, or with none the person's own, created on first use. Nothing starts until a page is attached or driven. */
  page(projectId: string, conversation: string | null = null): BrowserPage {
    const key = pageKey(projectId, conversation);
    let page = this.pages.get(key);
    if (!page) this.pages.set(key, page = createBrowserPage(projectId, conversation, this));
    return page;
  }

  existingPage(projectId: string, conversation: string | null = null): BrowserPage | undefined { return this.pages.get(pageKey(projectId, conversation)); }

  /** The project's pages that have been somewhere or are in use, running or put away, the last used first. */
  pagesOf(projectId: string): readonly BrowserPage[] {
    return [...this.pages.values()].filter(page => page.projectId === projectId && page.opened).sort((a, b) => b.usedAt - a.usedAt);
  }

  /** Hears when one of the project's pages may be another than it was: what `pagesOf` says, or how one of them stands. */
  onPagesChanged(projectId: string, told: () => void): () => void {
    const watcher = { projectId, told };
    this.watchers.add(watcher);
    return () => { this.watchers.delete(watcher); };
  }
  pagesChanged(projectId: string): void { for (const watcher of [...this.watchers]) if (watcher.projectId === projectId) watcher.told(); }

  /** Closes a page nobody needs any more. The browser goes on for the others; asked for again, it is a new page. */
  async closePage(projectId: string, conversation: string | null = null): Promise<void> {
    const key = pageKey(projectId, conversation), page = this.pages.get(key);
    this.pages.delete(key);
    await page?.close();
    this.pagesChanged(projectId);
  }

  /** Closes every page of a project (its conversations' and the person's own). */
  async closeProject(projectId: string, beforeClose?: (page: BrowserPage) => Promise<void> | void): Promise<void> {
    const pages = [...this.pages.entries()].filter(([, page]) => page.projectId === projectId);
    for (const [key] of pages) this.pages.delete(key);
    await Promise.all(pages.map(async ([, page]) => {
      await beforeClose?.(page);
      await page.close();
    }));
    if (pages.length) this.pagesChanged(projectId);
  }

  /**
   * One more page is running. Past the number kept, the longest unused go until it holds again; one that may not go (`putAway`) is passed
   * over, and when none may, there are simply more. One at a time, so that two pages starting together do not each send one away.
   * A browser for the platform's own pages is not the person's, and whoever opens one there closes it.
   */
  makeRoom(): Promise<void> {
    if (this.options.onlyOrigins) return Promise.resolve();
    return this.makingRoom = this.makingRoom.then(async () => {
      const running = [...this.pages.values()].filter(page => page.running).sort((a, b) => a.usedAt - b.usedAt);
      let over = running.length - RUNNING_PAGES;
      // The last used is the one that has just started.
      for (const page of running.slice(0, -1)) if (over > 0 && await page.putAway()) over -= 1;
    }).catch((error: unknown) => { hostLog.warn("browser", "put_away_failed", error); });
  }

  get engineName(): string | null { return this.engine; }
  get hostProblem(): BrowserPageProblem | null { return this.problem; }
  get uploadsRoot(): string { return this.uploadDir; }
  downloadPath(guid: string): string { return path.join(this.downloadDir, guid); }

  /** Removes one staged copy: a folder directly in `uploadsRoot`. Any other path, such as a file the Assistant uploads from its own folder, is not ours to remove. */
  removeUpload(directory: string): void {
    if (path.dirname(directory) === this.uploadDir) removeOwnEntries(this.uploadDir, [path.basename(directory)]);
  }

  /** What an earlier browser left. Its pages are gone and with them every use of an upload; a download is opened only through the page that made it. */
  private clearLeftoverFiles(): void {
    removeOwnEntries(this.uploadDir, fs.readdirSync(this.uploadDir));
    removeOwnEntries(this.downloadDir, fs.readdirSync(this.downloadDir)
      .filter(guid => ![...this.pages.values()].some(page => page.download(guid)?.state === "completed")));
  }

  /** The running browser, started if needed. Failures become the page's structured problem. */
  async browser(): Promise<Running> {
    // A replacement must not take the profile while the old process is still exiting.
    if (this.stopping && !this.closed) await this.stopping;
    if (this.closed) throw browserErrors.start_failed("Browser service is closed.", { key: "workbench.side-panel-browser.problem-start-closed" }, { detail: "closed" });
    if (this.current && !this.current.cdp.closed) return this.current;
    this.running ??= this.launch().then(running => {
      this.current = running; this.problem = null;
      return running;
    }, error => {
      this.running = null;
      this.problem = problemFromError(error);
      for (const page of this.pages.values()) page.hostChanged();
      throw error;
    });
    return this.running;
  }

  async restart(): Promise<void> {
    await this.stopProcess();
    this.problem = null;
    for (const page of this.pages.values()) page.hostChanged();
    await Promise.all([...this.pages.values()].filter(page => page.listening).map(page => page.ensure().catch(() => undefined)));
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.stopProcess();
  }

  forbiddenOrigins(): readonly string[] { return this.options.forbiddenOrigins?.() ?? []; }

  private stopProcess(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.running) return Promise.resolve();
    return this.stopping = this.running.then(async running => {
      if (this.current !== running) return;
      this.running = null; this.current = null;
      // Asked to quit, the browser first writes its cookies and site data (so sign-ins last); a signal can cut that short.
      await Promise.race([running.cdp.send("Browser.close").catch(() => undefined), delay(1_000)]);
      running.cdp.close();
      await terminate(running.child, 5_000);
    }, () => undefined).finally(() => { this.stopping = undefined; });
  }

  private async launch(): Promise<Running> {
    const located = (this.options.locate ?? locateBrowser)();
    if (!located) throw browserErrors.not_found("No supported Chrome-family browser found.", { key: "workbench.side-panel-browser.problem-not-found" });
    this.engine = located.name;
    for (const dir of [this.profile, this.downloadDir, this.uploadDir]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    await this.stopLeftover();
    this.clearLeftoverFiles();
    const child = spawn(located.path, [
      `--user-data-dir=${this.profile}`,
      "--remote-debugging-pipe",
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      // macOS would otherwise ask for the login keychain; this profile keeps its own, separate from the person's browser.
      "--use-mock-keychain",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      `--disable-features=${["Translate", "MediaRouter", ...(this.options.onlyOrigins ? ["IsolateSandboxedIframes"] : [])].join(",")}`,
      ...(this.options.onlyOrigins ? confinedTo(this.options.onlyOrigins()) : []),
      "--window-size=1280,800",
      // Headless screencast frames follow the process's scale, not the emulated one: without this a Retina panel gets
      // 1x frames stretched to 2x. Each page still reports the viewer's own ratio (setDeviceMetricsOverride).
      "--force-device-scale-factor=2",
      "about:blank",
    // A program the platform names and starts itself: the person's environment without the Host's own variables (S-103).
    ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], env: hostChildEnvironment(process.env) });
    if (child.pid !== undefined) {
      try { fs.writeFileSync(this.pidFile, String(child.pid), { mode: 0o600 }); }
      catch (error) { await terminate(child); throw error; }
    }
    const cdp = new CdpConnection(child.stdio[3] as Writable, child.stdio[4] as Readable);
    // Until the browser is handed back as running, nothing else owns it: a failure here must not leave it holding the profile.
    try {
      await this.answered(child, cdp, located.name);
      return await this.adopt(child, cdp, located.name);
    } catch (error) {
      cdp.close();
      await terminate(child);
      throw error;
    }
  }

  /** Waits for the started browser's first answer; one that fails or exits instead is refused with the reason it gave. */
  private answered(child: ChildProcess, cdp: CdpConnection, engine: string): Promise<void> {
    const timeoutMs = this.options.launchTimeoutMs ?? 20_000;
    let timer: ReturnType<typeof setTimeout> | undefined, log = "";
    return new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(browserErrors.start_failed("Browser launch timed out.", { key: "workbench.side-panel-browser.problem-start-timeout" }, { detail: "timeout" })), timeoutMs);
      child.stderr!.setEncoding("utf8");
      child.stderr!.on("data", (chunk: string) => { log = (log + chunk).slice(-8000); });
      child.once("error", () => reject(browserErrors.start_failed(`${engine} failed to start.`, { key: "workbench.side-panel-browser.problem-start-engine-failed", args: { engine } }, { detail: "launch_error", engine })));
      // 决定 90 兜底：Chromium stderr 无结构化原因，只用于选择启动失败提示。
      child.once("exit", () => reject(/profile|SingletonLock|in use/iu.test(log)
        ? browserErrors.profile_in_use("Browser profile is in use by another process.", { key: "workbench.side-panel-browser.problem-profile-in-use" })
        : browserErrors.start_failed(`${engine} exited immediately after launch.`, { key: "workbench.side-panel-browser.problem-start-engine-exited", args: { engine } }, { detail: "exited", engine })));
      cdp.send("Browser.getVersion", {}, undefined, timeoutMs + 1_000).then(() => resolve(), async (error: unknown) => {
        // A browser that exits closes its pipes first, and its exit says why.
        if (!(error instanceof CdpError) || error.kind !== "protocol") await delay(1_000);
        reject(error);
      });
    }).finally(() => clearTimeout(timer));
  }

  private async adopt(child: ChildProcess, cdp: CdpConnection, engine: string): Promise<Running> {
    const running: Running = { child, cdp, engine, downloads: this.downloadDir };
    child.stderr!.removeAllListeners("data");
    child.stderr!.resume();
    child.once("exit", () => {
      if (this.current !== running) return;
      this.current = null; this.running = null;
      // The process can be reported gone before its DevTools socket is: close that first, so every page sees a stopped browser.
      running.cdp.close();
      this.problem = this.closed ? null : { code: "browser.crashed" };
      for (const page of this.pages.values()) page.hostChanged();
    });
    // Until the process is gone it holds the profile, and no other browser can take its place: one that is busy is not waited for long.
    cdp.onClose(() => { if (this.current === running) void terminate(child); });
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    // A popup is held at start until its page has adopted it (`Target.attachedToTarget` below). Only when the browser cannot
    // auto-attach does `Target.targetCreated` adopt it instead; doing both races, and the held popup is then never resumed.
    const autoAttached = await cdp.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: [{ type: "page", exclude: false }],
    }).then(() => true, () => false);
    await cdp.send("Browser.setDownloadBehavior", this.options.onlyOrigins
      ? { behavior: "deny" }
      : { behavior: "allowAndName", downloadPath: this.downloadDir, eventsEnabled: true });
    cdp.on("Target.targetInfoChanged", params => this.route(params, (page, info) => page.targetInfo(info)));
    cdp.on("Target.attachedToTarget", params => {
      const info = params.targetInfo as { targetId?: string; type?: string; openerId?: string } | undefined;
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const waitingForDebugger = params.waitingForDebugger === true;
      if (!info?.targetId || info.type !== "page" || !sessionId) return;
      if (!info.openerId) {
        if (waitingForDebugger) void cdp.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => undefined);
        return;
      }
      const owner = [...this.pages.values()].find(page => page.owns(info.openerId!));
      if (owner) {
        void owner.adoptPopup(info.targetId, { sessionId, waitingForDebugger });
      } else {
        void cdp.send("Target.closeTarget", { targetId: info.targetId }).catch(() => undefined);
        if (waitingForDebugger) void cdp.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => undefined);
      }
    });
    cdp.on("Target.targetCreated", params => {
      const info = params.targetInfo as { targetId: string; type: string; openerId?: string };
      if (autoAttached || info.type !== "page" || !info.openerId) return;
      for (const page of this.pages.values()) {
        if (page.owns(info.openerId) && !page.owns(info.targetId) && !page.adopting(info.targetId)) {
          void page.adoptPopup(info.targetId);
        }
      }
    });
    cdp.on("Target.targetDestroyed", params => { for (const page of this.pages.values()) page.targetGone(String(params.targetId), false); });
    cdp.on("Target.targetCrashed", params => { for (const page of this.pages.values()) page.targetGone(String(params.targetId), true); });
    cdp.on("Browser.downloadWillBegin", params => { for (const page of this.pages.values()) page.downloadBegan(params); });
    cdp.on("Browser.downloadProgress", params => { for (const page of this.pages.values()) page.downloadProgressed(params); });
    return running;
  }

  private get pidFile(): string { return path.join(path.dirname(this.profile), "browser.pid"); }

  /** A browser left from an earlier Host that did not shut down holds the profile; stop it if it is really ours. */
  private async stopLeftover(): Promise<void> {
    if (process.platform === "win32") return;
    let pid = 0;
    try { pid = Number(fs.readFileSync(this.pidFile, "utf8")); } catch { return; }
    if (!Number.isInteger(pid) || pid <= 1) return;
    try {
      const { stdout: command } = await run("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", env: hostChildEnvironment(process.env), shell: false });
      if (!command.includes(`--user-data-dir=${this.profile}`)) return;
    } catch { return; /* not running */ }
    // Its pipes closed with the Host that held them, which tells it to quit. It still has the person's recent sign-ins in memory: give it
    // time to write them, and start the next one only once it is gone (two browsers on one profile lose data).
    if (await exited(pid, 5_000)) return;
    try { process.kill(pid, "SIGTERM"); } catch { return; }
    if (await exited(pid, 3_000)) return;
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    await exited(pid, 1_000);
  }

  private route(params: CdpParams, apply: (page: BrowserPage, info: { targetId: string; url: string; title: string }) => void): void {
    const info = params.targetInfo as { targetId: string; url: string; title: string; type: string } | undefined;
    if (!info || info.type !== "page") return;
    for (const page of this.pages.values()) if (page.owns(info.targetId)) apply(page, info);
  }
}

/**
 * What keeps a browser to these origins. Loopback is named with the rest: left out, Chrome reaches every loopback port past the proxy. Port 1
 * answers nobody, so what is not named fails where it starts. WebRTC would go around a proxy, and is held to it.
 */
const confinedTo = (origins: readonly string[]): string[] => ["--proxy-server=http://127.0.0.1:1", `--proxy-bypass-list=${["<-loopback>", ...origins.map(origin => new URL(origin).host)].join(";")}`,
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-background-networking", "--disable-component-update", "--disable-sync"];

/** Removes entries of one of the browser's own temporary directories. A link in it goes, never what it points to; a directory that is itself a link is left alone. */
function removeOwnEntries(directory: string, names: readonly string[]): void {
  if (!fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of names) {
    try { fs.rmSync(path.join(directory, name), { recursive: true, force: true }); }
    catch (error) { hostLog.warn("browser", "temporary_file_not_removed", error); }
  }
}

/** Convert a browser launch error into the structured page problem stored on BrowserHost. */
function problemFromError(error: unknown): BrowserPageProblem {
  if (isBrowserError(error)) {
    const rawDetail = error.details?.detail;
    const detail = rawDetail === "closed" || rawDetail === "timeout" || rawDetail === "launch_error" || rawDetail === "exited" || rawDetail === "other"
      ? rawDetail as BrowserStartFailureDetail
      : undefined;
    const engine = typeof error.details?.engine === "string" ? error.details.engine : undefined;
    return {
      code: error.code,
      ...(detail ? { detail } : {}),
      ...(engine ? { engine } : {}),
    };
  }
  return { code: "browser.start_failed", detail: "other" };
}

/** Waits `graceMs` for a browser already asked to quit, then signals it: SIGTERM, and SIGKILL after 3 s. */
async function terminate(child: ChildProcess, graceMs = 0): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>(resolve => child.once("exit", () => resolve()));
  if (graceMs > 0 && await Promise.race([gone.then(() => true), delay(graceMs).then(() => false)])) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3_000);
  await gone;
  clearTimeout(timer);
}

const run = promisify(execFile);

const delay = (ms: number) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

/** Whether a process that is not our child has gone within `ms`. */
async function exited(pid: number, ms: number): Promise<boolean> {
  for (const until = Date.now() + ms; ;) {
    try { process.kill(pid, 0); } catch { return true; }
    if (Date.now() > until) return false;
    await delay(100);
  }
}

/** A browser host started on first use, forbidding the loopback origin the installation's listener answers on. Its getter also
 * exposes the started instance (or null) so a shutdown can close it without starting one. */
export function lazyBrowserHost(homeDirectory: string, listening: () => unknown, locate?: () => LocatedBrowser | null): (() => BrowserHost) & { current(): BrowserHost | null } {
  let instance: BrowserHost | null = null;
  const getter = () => instance ??= new BrowserHost({ homeDirectory, ...(locate ? { locate } : {}), forbiddenOrigins: () => {
    const address = listening();
    const port = address && typeof address === "object" ? (address as { port?: number }).port ?? 0 : 0;
    return port ? LOOPBACK_HOSTNAMES.map(hostname => loopbackOrigin(port, { hostname })) : [];
  } });
  return Object.assign(getter, { current: () => instance });
}
