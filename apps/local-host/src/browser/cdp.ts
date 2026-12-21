import fs, { readFileSync } from "node:fs";
import path, { join } from "node:path";
import { ActionError, defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BrowserProblemCode } from "@molis-ai/molis-work-contracts/services/browser";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { atomicWriteFileSync } from "@molis-ai/molis-work-storage";
import { WebSocket } from "ws";
import { hostLog } from "../host-log.js";

export const browserErrors = defineErrorCodes("browser", {
  not_found: "invalid",
  start_failed: "invalid",
  profile_in_use: "invalid",
  load_failed: "invalid",
  blocked_scheme: "invalid",
  invalid: "invalid",
  project_missing: "not_found",
  page_missing: "conflict",
  download_missing: "not_found",
});

/** The original BrowserError domain, including codes the page state reports without raising. */
export function isBrowserError(error: unknown): error is ActionError & { readonly code: BrowserProblemCode } {
  return error instanceof ActionError && [
    "browser.not_found", "browser.start_failed", "browser.profile_in_use", "browser.crashed",
    "browser.page_crashed", "browser.load_failed", "browser.blocked_scheme",
  ].includes(error.code);
}

/**
 * One DevTools connection to the browser, with page sessions multiplexed over it (`Target.attachToTarget` with
 * `flatten`). Only CDP, no automation library: the same stance as Prologue's reference driver, and the protocol the
 * side panel's screencast, input and the assistant's driver all share.
 */
export type CdpParams = Record<string, unknown>;
type CdpResult = Record<string, unknown>;
type CdpEventHandler = (params: CdpParams, sessionId: string | undefined) => void;

export class CdpError extends Error {
  constructor(readonly method: string, message: string, readonly kind: "timeout" | "closed" | "transport" | "protocol" = "protocol") {
    super(message);
    this.name = "CdpError";
  }
}

export class CdpConnection {
  private nextId = 0;
  private readonly waiting = new Map<number, { resolve(value: CdpResult): void; reject(error: Error): void; method: string }>();
  private readonly handlers = new Map<string, Set<CdpEventHandler>>();
  private closedReason: string | null = null;
  private readonly closeHandlers = new Set<(reason: string) => void>();

  private constructor(private readonly socket: WebSocket) {
    socket.on("message", raw => this.receive(String(raw)));
    socket.on("close", () => this.fail("Browser connection lost"));
    socket.on("error", () => this.fail("Browser connection failed"));
  }

  static open(url: string, timeoutMs = 10_000): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
      const timer = setTimeout(() => {
        socket.terminate();
        reject(browserErrors.start_failed("Timed out connecting to the browser endpoint", { key: "workbench.side-panel-browser.problem-start-timeout" }, { detail: "timeout" }));
      }, timeoutMs);
      socket.once("open", () => { clearTimeout(timer); resolve(new CdpConnection(socket)); });
      socket.once("error", error => { clearTimeout(timer); reject(error); });
    });
  }

  get closed(): boolean { return this.closedReason !== null; }

  send(method: string, params: CdpParams = {}, sessionId?: string, timeoutMs = 30_000, beforeSend?: () => void): Promise<CdpResult> {
    if (this.closedReason !== null) return Promise.reject(new CdpError(method, this.closedReason, "closed"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.waiting.delete(id)) return;
        reject(new CdpError(method, `Browser command timed out after ${timeoutMs} ms`, "timeout"));
      }, timeoutMs);
      this.waiting.set(id, {
        method,
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      try {
        const frame = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
        requireSynchronous(beforeSend?.());
        this.socket.send(frame, error => {
          if (!error) return;
          const held = this.waiting.get(id);
          this.waiting.delete(id);
          held?.reject(new CdpError(method, "Failed to send browser command", "transport"));
        });
      } catch (error) { this.waiting.delete(id); clearTimeout(timer); reject(error); }
    });
  }

  on(method: string, handler: CdpEventHandler): () => void {
    let set = this.handlers.get(method);
    if (!set) this.handlers.set(method, set = new Set());
    set.add(handler);
    return () => { set!.delete(handler); };
  }

  onClose(handler: (reason: string) => void): () => void {
    if (this.closedReason !== null) { handler(this.closedReason); return () => undefined; }
    this.closeHandlers.add(handler);
    return () => { this.closeHandlers.delete(handler); };
  }

  close(): void {
    try { this.socket.close(); } catch { /* already gone */ }
    this.fail("Browser connection closed");
  }

  private receive(text: string): void {
    let frame: { id?: number; method?: string; params?: CdpParams; result?: CdpResult; error?: { message?: string }; sessionId?: string };
    try { frame = JSON.parse(text); } catch { return; }
    if (typeof frame.id === "number") {
      const held = this.waiting.get(frame.id);
      if (!held) return;
      this.waiting.delete(frame.id);
      if (frame.error) held.reject(new CdpError(held.method, frame.error.message ?? "Browser rejected the command"));
      else held.resolve(frame.result ?? {});
      return;
    }
    if (typeof frame.method !== "string") return;
    for (const handler of this.handlers.get(frame.method) ?? []) {
      try { handler(frame.params ?? {}, frame.sessionId); } catch (error) { hostLog.warn("browser", "cdp_handler_failed", error, { method: frame.method }); }
    }
  }

  private fail(reason: string): void {
    if (this.closedReason !== null) return;
    this.closedReason = reason;
    for (const held of this.waiting.values()) held.reject(new CdpError(held.method, reason));
    this.waiting.clear();
    for (const handler of this.closeHandlers) handler(reason);
    this.closeHandlers.clear();
  }
}

// --- Locate local Chrome-family browser ---

/**
 * Which Chrome-family browser on this machine the side panel drives (specs/archive/side-panel D03). Only browsers that speak
 * CDP qualify; none is bundled. `MOLIS_WORK_BROWSER_PATH` names one explicitly (tests, unusual installs).
 */
export interface LocatedBrowser { readonly path: string; readonly name: string }

const MAC_BROWSERS: ReadonlyArray<readonly [string, string]> = [
  ["Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  ["Chromium", "/Applications/Chromium.app/Contents/MacOS/Chromium"],
  ["Microsoft Edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
  ["Brave", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
  ["Google Chrome Canary", "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"],
];
const LINUX_BROWSERS = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];
const WINDOWS_BROWSERS: ReadonlyArray<readonly [string, string]> = [
  ["Google Chrome", "Google\\Chrome\\Application\\chrome.exe"],
  ["Microsoft Edge", "Microsoft\\Edge\\Application\\msedge.exe"],
  ["Brave", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
];

const isExecutableFile = (candidate: string): boolean => {
  try { fs.accessSync(candidate, fs.constants.X_OK); return fs.statSync(candidate).isFile(); } catch { return false; }
};

export function locateBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): LocatedBrowser | null {
  const explicit = env.MOLIS_WORK_BROWSER_PATH?.trim();
  if (explicit) return isExecutableFile(explicit) ? { path: explicit, name: path.basename(explicit) } : null;
  if (platform === "darwin") {
    const home = env.HOME ?? "";
    for (const [name, candidate] of MAC_BROWSERS) {
      if (isExecutableFile(candidate)) return { path: candidate, name };
      const personal = path.join(home, candidate);
      if (home && isExecutableFile(personal)) return { path: personal, name };
    }
    return null;
  }
  if (platform === "win32") {
    const roots = [env["PROGRAMFILES"], env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter((root): root is string => !!root);
    for (const [name, relative] of WINDOWS_BROWSERS) for (const root of roots) {
      const candidate = path.join(root, relative);
      if (isExecutableFile(candidate)) return { path: candidate, name };
    }
    return null;
  }
  // Only absolute `PATH` entries are searched (C-06): a relative one would resolve against whatever the Host's working directory is.
  for (const command of LINUX_BROWSERS) {
    const found = resolveLocalExecutable(command, env.PATH ?? "");
    if (found) return { path: found, name: command };
  }
  return null;
}

// --- Address-bar search engine selection ---

// R8 catalog data (Q8): public address-bar search templates. Only an explicit selection enables one.
const SEARCH_ENGINES = [
  { id: "bing", name: "Bing", template: "https://www.bing.com/search?q={query}" },
  { id: "google", name: "Google", template: "https://www.google.com/search?q={query}" },
  { id: "duckduckgo", name: "DuckDuckGo", template: "https://duckduckgo.com/?q={query}" },
  { id: "brave", name: "Brave Search", template: "https://search.brave.com/search?q={query}" },
];

export class BrowserSearch {
  private readonly file: string;
  readonly choices = SEARCH_ENGINES.map(({ id, name }) => ({ id, name }));

  constructor(directory: string) { this.file = join(directory, "search-engine"); }

  selected() {
    try {
      const saved = readFileSync(this.file, "utf8");
      return SEARCH_ENGINES.find(engine => engine.id === saved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  select(id: unknown): void {
    const engine = SEARCH_ENGINES.find(candidate => candidate.id === id);
    if (!engine) throw browserErrors.load_failed("Unknown browser search engine", { key: "common.error.invalid" });
    atomicWriteFileSync(this.file, engine.id, { durable: true });
  }

  resolve(query: string): { url: string } | { query: string } {
    const engine = this.selected();
    return engine ? { url: engine.template.replace("{query}", () => encodeURIComponent(query)) } : { query };
  }
}
