import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import type { ChromeHarness, CdpParams } from "./cdp.js";

/** The fixed places a test machine keeps Chrome or Chromium; `MOLIS_WORK_TEST_CHROME` is tried first (CI sets it). */
const FIXED_LOCATIONS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
] as const;

/** The Chrome executable browser tests launch, or `null` when the machine has none (the caller skips with its own text). */
export function locateTestChrome(
  env: Readonly<Record<string, string | undefined>> = process.env,
  exists: (path: string) => boolean = existsSync,
): string | null {
  return [env.MOLIS_WORK_TEST_CHROME, ...FIXED_LOCATIONS].find((path): path is string => Boolean(path && exists(path))) ?? null;
}

export interface LaunchHeadlessChromeOptions {
  /** The Chrome executable, usually from `locateTestChrome()`. */
  readonly executable: string;
  /** Where Chrome keeps its profile; a fresh directory per launch keeps runs apart. */
  readonly profileDirectory: string;
  /** Flags added after the standard set, before the start URL. */
  readonly extraArgs?: readonly string[];
  /** How long to wait for Chrome to print its debugger address (default 30 s: a cold Chrome on a loaded CI runner can take over 8 s). */
  readonly startTimeoutMs?: number;
}

export interface LaunchedChrome {
  /** `ws://…` address of the browser-level DevTools endpoint. */
  readonly debuggerUrl: string;
  /** Ends Chrome and releases its stderr pipe. Safe to call after Chrome has already exited. */
  close(): Promise<void>;
}

/** The flags every test browser gets: Chinese locale, no network chatter, no throttling of background pages, and a mouse. */
const STANDARD_ARGS = [
  "--headless=new", "--lang=zh-CN", "--accept-lang=zh-CN", "--disable-gpu", "--disable-background-networking",
  "--disable-component-update", "--disable-extensions", "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--no-first-run",
  "--no-default-browser-check", "--remote-debugging-port=0",
  // Optimization Guide fetches its on-device models (CRX3 files from optimizationguide-pa.googleapis.com/downloads) through
  // Chrome's download service even with the flags above, and those downloads land in the folder `Browser.setDownloadBehavior`
  // gives the page, as `downloads.html(.crdownload)`, with no `Browser.downloadWillBegin` (BL-test-browser-stray-download).
  "--disable-features=OptimizationHints",
  // A desktop with a mouse (hover, fine pointer), as headless Chrome on macOS reports by itself: on Linux it finds no pointing
  // device and reports `hover: none`, which the pages rightly treat as a touch screen. Touch emulation still overrides it.
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
] as const;
const DISABLE_FEATURES = "--disable-features=";
/** Chrome keeps only the last `--disable-features`, so one in `extraArgs` is folded into the standard one instead of replacing it. */
function launchArgs(profileDirectory: string, extraArgs: readonly string[]): string[] {
  const extraFeatures = extraArgs.filter(arg => arg.startsWith(DISABLE_FEATURES)).flatMap(arg => arg.slice(DISABLE_FEATURES.length).split(",")).filter(Boolean);
  const standard = STANDARD_ARGS.map(arg => arg.startsWith(DISABLE_FEATURES) && extraFeatures.length
    ? `${DISABLE_FEATURES}${[...new Set([...arg.slice(DISABLE_FEATURES.length).split(","), ...extraFeatures])].join(",")}` : arg);
  return [...standard, `--user-data-dir=${profileDirectory}`, ...extraArgs.filter(arg => !arg.startsWith(DISABLE_FEATURES)), "about:blank"];
}
const DEBUGGER_LINE = /DevTools listening on (ws:\/\/\S+)/;
/** What of Chrome's stderr is kept: enough to hold the debugger line and the tail an error message quotes. */
const STDERR_WINDOW = 8_192;
const ERROR_TAIL = 700;
const KILL_AFTER_MS = 1_000;
const TERM_AFTER_MS = KILL_AFTER_MS / 2;
const EXIT_GRACE_MS = 100;
/** How long closing waits, after the main process, for the helpers holding its stderr: they still write into the profile while
 * they wind down, so removing the profile right away can fail with ENOTEMPTY (seen on Linux). Bounded, since a helper can hold
 * the pipe for seconds. */
const HELPERS_GRACE_MS = 500;

const activeCleanups = new Set<() => void>();
let cleanupListenersAttached = false;

function detachCleanupListeners(): void {
  if (!cleanupListenersAttached) return;
  cleanupListenersAttached = false;
  process.off("exit", onExitCleanup);
  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
}

function runActiveCleanups(): void {
  const callbacks = [...activeCleanups].reverse();
  activeCleanups.clear();
  detachCleanupListeners();
  for (const cleanup of callbacks) {
    try { cleanup(); } catch { /* Best-effort synchronous teardown during process exit or signal. */ }
  }
}

function onExitCleanup(): void {
  runActiveCleanups();
}

function onSignalCleanup(signal: NodeJS.Signals): void {
  runActiveCleanups();
  if (process.listenerCount(signal) === 0) {
    try { process.kill(process.pid, signal); }
    catch { process.exit(signal === "SIGINT" ? 130 : 143); }
  }
}

const onSigint = (): void => onSignalCleanup("SIGINT");
const onSigterm = (): void => onSignalCleanup("SIGTERM");

function attachCleanupListeners(): void {
  if (cleanupListenersAttached) return;
  cleanupListenersAttached = true;
  process.on("exit", onExitCleanup);
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
}

/**
 * Registers synchronous teardown (orphan Chrome kill, temp profile removal) for `exit`/`SIGINT`/`SIGTERM`.
 * Runs in LIFO order so processes are terminated before their profile directories are removed.
 */
export function registerChromeCleanup(cleanup: () => void): () => void {
  activeCleanups.add(cleanup);
  attachCleanupListeners();
  return () => {
    if (!activeCleanups.delete(cleanup)) return;
    if (activeCleanups.size === 0) detachCleanupListeners();
  };
}

/** Request normal shutdown without treating a protocol reply or a disconnected socket as a process exit. */
function requestBrowserClose(debuggerUrl: string, rejected: () => void): () => void {
  let socket: WebSocket | undefined, sent = false, failed = false;
  const dispose = () => socket?.close();
  const fail = () => { if (!failed) { failed = true; dispose(); rejected(); } };
  try {
    socket = new WebSocket(debuggerUrl);
    socket.addEventListener("open", () => {
      try { socket!.send(JSON.stringify({ id: 1, method: "Browser.close" })); sent = true; }
      catch { fail(); }
    }, { once: true });
    socket.addEventListener("error", fail, { once: true });
    socket.addEventListener("close", () => { if (!sent) fail(); }, { once: true });
    socket.addEventListener("message", event => {
      try { const reply = JSON.parse(String(event.data)); if (reply.id === 1 && reply.error) fail(); }
      catch { fail(); }
    });
  } catch { fail(); }
  return dispose;
}

/** Waits for normal browser exit within the existing signal budget, then briefly for its helpers' stderr. */
async function shutdown(child: ChildProcess, debuggerUrl?: string): Promise<void> {
  const stderr = child.stderr;
  const released = stderr && !stderr.destroyed ? once(stderr, "close").then(() => undefined, () => undefined) : undefined;
  // A child that never started (no pid) emits no `exit`.
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    let terminated = false;
    const terminate = () => {
      if (!terminated && child.exitCode === null && child.signalCode === null) { terminated = true; child.kill("SIGTERM"); }
    };
    let normal: ReturnType<typeof setTimeout> | undefined;
    let dispose: (() => void) | undefined;
    const force = setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
    try {
      if (debuggerUrl) { normal = setTimeout(terminate, TERM_AFTER_MS); dispose = requestBrowserClose(debuggerUrl, terminate); }
      else terminate();
      await exited;
    } finally { clearTimeout(normal); clearTimeout(force); dispose?.(); }
  }
  if (released) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([released, new Promise<void>((resolve) => { timer = setTimeout(resolve, HELPERS_GRACE_MS); })]);
    clearTimeout(timer);
  }
  // Release the pipe when Chrome had already exited, too.
  stderr?.destroy();
}

/** Starts headless Chrome with remote debugging on a free port and resolves once it announces the address. */
export async function launchHeadlessChrome(options: LaunchHeadlessChromeOptions): Promise<LaunchedChrome> {
  const startTimeoutMs = options.startTimeoutMs ?? 30_000;
  const child = spawn(options.executable,
    launchArgs(options.profileDirectory, options.extraArgs ?? []),
    { stdio: ["ignore", "ignore", "pipe"] });
  const unregister = registerChromeCleanup(() => {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  child.once("exit", unregister);
  let debuggerUrl: string;
  try {
    debuggerUrl = await new Promise<string>((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(() => reject(new Error("Chrome debugger did not start")), startTimeoutMs);
      const fail = (error: Error) => { clearTimeout(timer); reject(error); };
      child.once("error", fail);
      // Chrome's last words can still be in the pipe when the exit is reported.
      child.once("exit", () => setTimeout(() => fail(new Error(`Chrome exited before debugger start: ${stderr.slice(-ERROR_TAIL)}`)), EXIT_GRACE_MS));
      // The listener stays attached after the address is found: an unread pipe fills up and blocks Chrome.
      child.stderr!.on("data", (chunk) => {
        stderr = (stderr + String(chunk)).slice(-STDERR_WINDOW);
        const url = stderr.match(DEBUGGER_LINE)?.[1];
        if (url) { clearTimeout(timer); resolve(url); }
      });
    });
  } catch (error) {
    try { await shutdown(child); } finally { unregister(); }
    throw error;
  }
  let closing: Promise<void> | undefined;
  return { debuggerUrl, close: () => closing ??= shutdown(child, debuggerUrl).finally(unregister) };
}

/** A measured element box in the page's viewport coordinates. */
export interface PressBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

const DESCRIBE = `node => node ? node.tagName.toLowerCase() + (node.id ? '#' + node.id : '')
  + (typeof node.className === 'string' && node.className.trim() ? '.' + node.className.trim().split(/\\s+/).slice(0, 3).join('.') : '')
  + ' ' + node.outerHTML.slice(0, 200) : 'nothing'`;

/**
 * A page expression run right before a real press at the centre of `box`. The page can still move between measuring and pressing
 * (a line shown above the target, a row sliding in, a layout settling after a viewport change), so it checks the target is still
 * where it was measured and is what is under the point. It returns null when it is, with a recorder armed for `pressLanding`;
 * otherwise what is wrong, naming what is there instead, so the caller measures again.
 *
 * The page can move even after this check, before the press arrives (a reply ending shrinks the composer and the conversation above
 * it drops 65px: WLN-32 on a loaded runner). A press that reaches another element is held back whole, its pointer and mouse events
 * and its click alike, on the window's capture: the page's own listeners never see it (only one the page put there first would),
 * focus stays where it was, and the caller measures again.
 *
 * It can also move between the press and its release (the same reply ending while the button is held: WLN-32 again). The browser
 * then sends the click to what the press and the release have in common, not to the target, so the press did nothing there. When the
 * target is still in the page, has moved from where it was measured, and the release reached something outside it, the rest of the
 * press is held back too and the caller measures again. A release elsewhere over a target that stayed put (a popover opened on the
 * press, say) is left as it is: that target may have acted on the press.
 */
export function armPress(selector: string, box: PressBox): string {
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  return `(() => {
    const describe = ${DESCRIBE};
    globalThis.__testKitPress?.stop(); delete globalThis.__testKitPress;
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return 'the target is gone';
    const now = element.getBoundingClientRect();
    // Only the centre counts: a target settling its own size about the same centre (a scale-in) is pressed at the same point.
    if (Math.abs(now.x + now.width / 2 - ${x}) > 0.5 || Math.abs(now.y + now.height / 2 - ${y}) > 0.5)
      return 'the target moved from ' + ${JSON.stringify([box.x, box.y, box.width, box.height].map(Math.round).join(","))} + ' to ' + [now.x, now.y, now.width, now.height].map(Math.round).join(',');
    const hit = document.elementFromPoint(${x}, ${y});
    if (!element.contains(hit)) return 'at (' + ${Math.round(x)} + ', ' + ${Math.round(y)} + ') is ' + describe(hit);
    const probe = { landed: undefined };
    const hold = event => { if (event.isTrusted && probe.landed) { event.preventDefault(); event.stopImmediatePropagation(); } };
    const record = event => { if (event.isTrusted && probe.landed === undefined) probe.landed = element.contains(event.target)
      // The target re-rendered between the check and the press: what replaced it counts, another element matching the selector does not.
      || (!element.isConnected && event.target.closest?.(${JSON.stringify(selector)})) ? null : describe(event.target); hold(event); };
    const release = event => {
      if (!event.isTrusted || probe.landed !== null || !element.isConnected || element.contains(event.target)) return;
      const end = element.getBoundingClientRect();
      if (Math.abs(end.x + end.width / 2 - ${x}) > 0.5 || Math.abs(end.y + end.height / 2 - ${y}) > 0.5)
        probe.landed = describe(event.target) + ' (the release: the target had moved to ' + [end.x, end.y, end.width, end.height].map(Math.round).join(',') + ')';
    };
    // Ahead of the page's capture listeners on the document (a menu that closes on a press outside it). A held pointerdown sends no
    // mousedown, so nothing takes focus; the rest of the press is held as it comes.
    const rest = ['mousedown', 'pointerup', 'mouseup', 'click'];
    window.addEventListener('pointerdown', record, true);
    window.addEventListener('pointerup', release, true);
    for (const type of rest) window.addEventListener(type, hold, true);
    globalThis.__testKitPress = { probe, stop: () => { window.removeEventListener('pointerdown', record, true); window.removeEventListener('pointerup', release, true);
      for (const type of rest) window.removeEventListener(type, hold, true); } };
    return null;
  })()`;
}

/**
 * A page expression run after the press: null when the press reached the target (or went into a frame inside it, or the page it
 * opened replaced this one), otherwise the element it reached instead, where it was held back. The caller measures again, and names
 * that element when the last try still misses, rather than letting a later wait time out.
 */
export const pressLanding = `(() => { const press = globalThis.__testKitPress; delete globalThis.__testKitPress; press?.stop();
  return press?.probe.landed ?? null; })()`;

/**
 * True when reading the press recorder failed because the press opened another page (the page's context is gone): nothing was
 * recorded there, as for a press into a frame. Any other failure is real.
 */
export function pressReadLost(error: unknown): boolean {
  return /Execution context was destroyed|Cannot find (default execution )?context|Inspected target navigated or closed|Session with given id not found/i
    .test(error instanceof Error ? error.message : String(error));
}

/** How many times a target that is not where it was measured, or a press held back elsewhere, is measured again before the click fails, naming what is there. */
export const PRESS_ATTEMPTS = 5;

export interface WaitOptions {
  /** How long the expression may stay false. */
  readonly timeoutMs?: number;
  /** Poll interval in the page. */
  readonly pollMs?: number;
  /** A page expression whose text is appended to the timeout error; defaults to the harness's `describe`. */
  readonly describe?: string;
}

/** One attached page. Selectors and expressions come from the test; nothing here knows any product markup. */
export class ChromePage {
  constructor(private readonly browser: ChromeHarness, readonly sessionId: string, readonly targetId: string) {}

  command<T = unknown>(method: string, params: CdpParams = {}, timeoutMs?: number): Promise<T> {
    return this.browser.command<T>(method, params, this.sessionId, timeoutMs);
  }

  /** Evaluates in the page (awaiting a returned promise) and returns the value; an exception fails the test. */
  async evaluate<T = unknown>(expression: string, timeoutMs?: number): Promise<T> {
    const result = await this.command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }

  /** Waits in the page until `expression` is truthy. The timeout error names the expression and the `describe` text. */
  async wait(expression: string, options: WaitOptions = {}): Promise<void> {
    const timeoutMs = options.timeoutMs ?? 14_000;
    const describe = options.describe ?? this.browser.describe;
    const detailExpression = describe ? `'; ' + String(${describe})` : "''";
    await this.evaluate(`new Promise((resolve, reject) => {
      const until = Date.now() + ${timeoutMs};
      const detail = () => { try { return ${detailExpression}; } catch (error) { return '; describe failed: ' + error; } };
      const check = () => {
        if (${expression}) return resolve(true);
        if (Date.now() > until) return reject(new Error('DOM timeout: ' + ${JSON.stringify(expression)} + detail()));
        setTimeout(check, ${options.pollMs ?? 40});
      };
      check();
    })`, Math.max(this.browser.commandTimeoutMs, timeoutMs + 2_000));
  }

  /**
   * Clicks the element's centre with real mouse events. Like a person, it waits (up to `timeoutMs`, default 5 s) for the element
   * to be there, laid out, enabled and on top; one still missing, disabled, hidden or covered then throws, naming why. Right before
   * pressing it checks the element has not moved and is still what is under the point, measuring again if not; one that keeps moving
   * fails naming what is there instead. A press that still reached another element is held back there and the element measured
   * again; one missed on every try fails naming the element the last press reached.
   */
  async click(selector: string, options: { readonly timeoutMs?: number } = {}): Promise<void> {
    const timeoutMs = options.timeoutMs ?? 5_000;
    for (let attempt = 1; ; attempt++) {
      const box = await this.evaluate<PressBox>(`(async () => {
        const selector = ${JSON.stringify(selector)};
        const until = Date.now() + ${timeoutMs};
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        for (;;) {
          const element = document.querySelector(selector);
          let problem = 'Missing';
          if (element) {
            element.scrollIntoView({ block: 'center', behavior: 'instant' });
            await frame();
            const box = element.getBoundingClientRect();
            if (!box.width || !box.height || element.disabled) problem = 'Unavailable';
            else if (!element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) problem = 'Covered';
            else return { x: box.x, y: box.y, width: box.width, height: box.height };
          }
          if (Date.now() > until) throw Error(problem + ' ' + selector);
          await new Promise(resolve => setTimeout(resolve, 40));
        }
      })()`, Math.max(this.browser.commandTimeoutMs, timeoutMs + 2_000));
      const moved = await this.evaluate<string | null>(armPress(selector, box));
      if (moved !== null) {
        if (attempt === PRESS_ATTEMPTS) throw new Error(`Click target ${selector} kept moving away from where it was measured: ${moved}`);
        continue;
      }
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await this.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
      await this.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
      const landed = await this.evaluate<string | null>(pressLanding).catch((error: unknown) => { if (pressReadLost(error)) return null; throw error; });
      if (landed === null) return;
      if (attempt === PRESS_ATTEMPTS) throw new Error(`Click on ${selector} at (${Math.round(point.x)}, ${Math.round(point.y)}) landed on ${landed}`);
    }
  }

  /** Replaces the text of a field the way a person does: focus by click (which waits for the field, as `click` does), select all, type. */
  async fill(selector: string, text: string, options: { readonly timeoutMs?: number } = {}): Promise<void> {
    await this.click(selector, options);
    await this.command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: process.platform === "darwin" ? 4 : 2, commands: ["selectAll"] });
    await this.command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 0 });
    await this.command("Input.insertText", { text });
  }

  /** Sets the viewport and turns reduced motion on, so screenshots and layout checks are steady. */
  async viewport(width: number, height: number, mobile = false): Promise<void> {
    await this.command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await this.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  }

  async screenshot(path: string): Promise<void> {
    const result = await this.command<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(path, Buffer.from(result.data, "base64"));
  }
}
