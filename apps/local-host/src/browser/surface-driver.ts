import path from "node:path";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BrowserLoadFailureDetail } from "@molis-ai/molis-work-contracts/services/browser";
import type { HostSurfaceAction, HostSurfaceContext, HostSurfaceDriver, HostSurfaceExpectedTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "../ui-error-words.js";
import { shortcutCommands, type BrowserPage } from "./browser-host.js";
import { browserErrors } from "./cdp.js";
import {
  BrowserSurfaceRound, OBSERVATION_ID_PREFIX, observeBrowserSurface, surfacePoint,
  withSurfaceField, withSurfaceFocus, type BrowserSurfaceSession,
} from "./surface-observation.js";

// --- Key chord parsing for CDP Input.dispatchKeyEvent ---

export interface KeyStroke { readonly key: string; readonly code: string; readonly keyCode: number; readonly text?: string }
export interface KeyChord { readonly stroke: KeyStroke; readonly modifiers: number; readonly label: string }

/** CDP `Input.dispatchKeyEvent` modifier bits. */
export const KEY_MODIFIER = { alt: 1, control: 2, meta: 4, shift: 8 } as const;

const MODIFIERS: ReadonlyMap<string, { readonly bit: number; readonly stroke: KeyStroke }> = (() => {
  const alt = { bit: KEY_MODIFIER.alt, stroke: { key: "Alt", code: "AltLeft", keyCode: 18 } };
  const control = { bit: KEY_MODIFIER.control, stroke: { key: "Control", code: "ControlLeft", keyCode: 17 } };
  const meta = { bit: KEY_MODIFIER.meta, stroke: { key: "Meta", code: "MetaLeft", keyCode: 91 } };
  const shift = { bit: KEY_MODIFIER.shift, stroke: { key: "Shift", code: "ShiftLeft", keyCode: 16 } };
  return new Map(Object.entries({ alt, option: alt, control, ctrl: control, meta, cmd: meta, command: meta, shift }));
})();

const NAMED_KEYS: ReadonlyMap<string, KeyStroke> = (() => {
  const named = (key: string, keyCode: number, text?: string, code = key): KeyStroke => ({ key, code, keyCode, ...(text === undefined ? {} : { text }) });
  const escape = named("Escape", 27), del = named("Delete", 46);
  return new Map(Object.entries({
    enter: named("Enter", 13, "\r"), tab: named("Tab", 9), escape, esc: escape, backspace: named("Backspace", 8), delete: del,
    insert: named("Insert", 45), space: named(" ", 32, " ", "Space"), home: named("Home", 36), end: named("End", 35),
    pageup: named("PageUp", 33), pagedown: named("PageDown", 34), arrowup: named("ArrowUp", 38), arrowdown: named("ArrowDown", 40),
    arrowleft: named("ArrowLeft", 37), arrowright: named("ArrowRight", 39),
  }));
})();

/** Each printable key once: its code, virtual key code, and the character it gives without and with Shift. */
const PRINTABLE_KEYS: Map<string, { readonly code: string; readonly keyCode: number; readonly plain: string; readonly shifted: string }> = (() => {
  const rows: (readonly [string, number, string, string])[] = [
    ["Backquote", 192, "`", "~"], ["Minus", 189, "-", "_"], ["Equal", 187, "=", "+"], ["BracketLeft", 219, "[", "{"],
    ["BracketRight", 221, "]", "}"], ["Backslash", 220, "\\", "|"], ["Semicolon", 186, ";", ":"], ["Quote", 222, "'", "\""],
    ["Comma", 188, ",", "<"], ["Period", 190, ".", ">"], ["Slash", 191, "/", "?"],
  ];
  [..."0123456789"].forEach((digit, index) => rows.push([`Digit${digit}`, 48 + index, digit, ")!@#$%^&*("[index]!]));
  for (let at = 0; at < 26; at++) {
    const lower = String.fromCharCode(97 + at), upper = lower.toUpperCase();
    rows.push([`Key${upper}`, 65 + at, lower, upper]);
  }
  const table = new Map<string, { code: string; keyCode: number; plain: string; shifted: string }>();
  for (const [code, keyCode, plain, shifted] of rows) {
    const entry = { code, keyCode, plain, shifted };
    table.set(plain, entry);
    table.set(shifted, entry);
  }
  return table;
})();

const unknownKey = (name: string) => browserErrors.load_failed("Unrecognized browser key", { key: "workbench.browser.error.unknown-key", args: { name } });

/** "Ctrl++" is Control and the plus key; a separator with nothing after it is not a key. */
function chordParts(entry: string): string[] {
  if (entry === " ") return ["Space"];
  const parts: string[] = [];
  for (let rest = entry.trim(); rest;) {
    const at = rest.indexOf("+", 1);
    const part = (at < 0 ? rest : rest.slice(0, at)).trim();
    if (!part) throw unknownKey(entry);
    parts.push(part);
    if (at < 0) break;
    rest = rest.slice(at + 1);
    if (!rest.trim()) throw unknownKey(entry);
  }
  return parts;
}

function strokeOf(name: string, modifiers: number): { stroke: KeyStroke; modifiers: number } {
  const lower = name.toLowerCase();
  const known = NAMED_KEYS.get(lower) ?? MODIFIERS.get(lower)?.stroke;
  if (known) return { stroke: known, modifiers };
  const printable = [...name].length === 1 ? PRINTABLE_KEYS.get(name) : undefined;
  if (printable) {
    // A letter's case comes from Shift; any other shifted character ("!", "?") is typed with Shift held.
    const letter = /^[a-z]$/u.test(printable.plain);
    const shifted = (modifiers & KEY_MODIFIER.shift) !== 0 || !letter && name === printable.shifted;
    const character = shifted ? printable.shifted : printable.plain;
    return { stroke: { key: character, code: printable.code, keyCode: printable.keyCode, text: character }, modifiers: shifted ? modifiers | KEY_MODIFIER.shift : modifiers };
  }
  const fn = /^f([1-9]|1[0-2])$/u.exec(lower);
  if (fn) return { stroke: { key: `F${fn[1]}`, code: `F${fn[1]}`, keyCode: 111 + Number(fn[1]) }, modifiers };
  throw unknownKey(name);
}

/** One key, with any modifiers held. A lone modifier presses that modifier. */
export function parseKeyChord(entries: readonly string[]): KeyChord {
  const parts = entries.flatMap(chordParts);
  if (!parts.length) throw unknownKey("");
  let held = 0;
  const main: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS.get(part.toLowerCase());
    if (modifier) held |= modifier.bit; else main.push(part);
  }
  if (main.length > 1) throw browserErrors.load_failed("Key chord has multiple non-modifier keys", { key: "workbench.browser.error.one-key" });
  const { stroke, modifiers } = strokeOf(main[0] ?? parts.at(-1)!, held);
  return { stroke, modifiers, label: parts.join(" + ") };
}

// --- Surface input dispatch ---

const LOAD_FAILURE_WORDS = {
  forbidden_origin: "workbench.side-panel-browser.problem-load-forbidden-origin",
  unreachable: "workbench.side-panel-browser.problem-load-unreachable",
  name_not_resolved: "workbench.side-panel-browser.problem-load-name-not-resolved",
  network_disconnected: "workbench.side-panel-browser.problem-load-network-disconnected",
  connection_refused: "workbench.side-panel-browser.problem-load-connection-refused",
  timed_out: "workbench.side-panel-browser.problem-load-timed-out",
  cert_error: "workbench.side-panel-browser.problem-load-cert-error",
  blocked_by_client: "workbench.side-panel-browser.problem-load-blocked-by-client",
  aborted: "workbench.side-panel-browser.problem-load-aborted",
  other: "workbench.side-panel-browser.problem-load-unreachable",
} as const satisfies Record<BrowserLoadFailureDetail, string>;

async function dispatchPointer(round: BrowserSurfaceRound, session: BrowserSurfaceSession, action: Extract<HostSurfaceAction, { what: "pointer" }>, dispatched: () => void): Promise<void> {
  const coordinate = action.node === undefined ? { x: action.x, y: action.y, label: await surfacePoint(session, action.x, action.y) } : null;
  const gesture: { pressed: BrowserSurfaceSession["cleanup"] | null } = { pressed: null };
  let failure: unknown;
  const send = async (type: string, clickCount: number) => {
    const target = action.node === undefined ? null : await round.nodes.resolve(action.node, session.assertCurrent);
    try {
      const { x, y, label } = target ?? coordinate!;
      session.assertCurrent(); target?.assertCurrent();
      const inputSession = target?.session ?? session;
      await inputSession.send("Input.dispatchMouseEvent", { type, clickCount, x, y, button: type === "mouseMoved" ? "none" : action.button, buttons: type === "mousePressed" ? 1 : 0 }, () => {
        session.assertCurrent(); target?.assertCurrent();
        round.mark(label
          ? readWorkbenchText("workbench.browser.step.click-label", undefined, textArgs({ origin: round.page.snapshot().origin || readWorkbenchText("workbench.browser.step.blank-page"), label }))
          : readWorkbenchText("workbench.browser.step.click-point", undefined, textArgs({ origin: round.page.snapshot().origin || readWorkbenchText("workbench.browser.step.blank-page"), x: String(x), y: String(y) })), { x, y });
        if (type !== "mouseMoved") dispatched();
        // CDP may receive the press and lose its response. Retain the original session before sending it.
        if (type === "mousePressed") gesture.pressed = target?.session.send ?? session.cleanup;
      });
      if (type === "mouseReleased") gesture.pressed = null;
    } finally { await target?.release(); }
  };
  try {
    await send("mouseMoved", 0);
    for (let click = 1; click <= Math.max(1, Math.min(3, action.clicks)); click++) {
      await send("mousePressed", click); await send("mouseReleased", click);
    }
    await round.settle();
  } catch (error) { failure = error; throw error; }
  finally {
    if (gesture.pressed) {
      try { await gesture.pressed("Input.dispatchMouseEvent", { type: "mouseReleased", x: -1, y: -1, button: action.button, buttons: 0, clickCount: 0 }); }
      catch (error) { throw new AggregateError([failure, error].filter(value => value !== undefined), "Mouse release unconfirmed"); }
    }
  }
}

async function dispatchKey(round: BrowserSurfaceRound, session: BrowserSurfaceSession, keys: readonly string[], dispatched: () => void): Promise<void> {
  const { stroke: key, modifiers, label } = parseKeyChord(keys);
  const command = KEY_MODIFIER.control | KEY_MODIFIER.meta;
  const text = modifiers & command ? undefined : key.text;
  const commands = process.platform === "darwin" ? shortcutCommands(key.code, modifiers, command) : [];
  const up = { type: "keyUp", key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, modifiers };
  let held = false, failure: unknown;
  try {
    const press = () => session.send("Input.dispatchKeyEvent", { ...up, type: text ? "keyDown" : "rawKeyDown", ...(text ? { text } : {}), ...(commands.length ? { commands } : {}) }, () => {
      round.mark(readWorkbenchText("workbench.browser.step.press", undefined, textArgs({ origin: round.page.snapshot().origin || readWorkbenchText("workbench.browser.step.blank-page"), label })), null); dispatched(); held = true;
    });
    const stroke = async () => { await press(); await session.send("Input.dispatchKeyEvent", up, dispatched); held = false; };
    // Every key except pure Tab/Escape navigation is checked against the focused field so shortcuts like Meta+a/c/x and Backspace/Delete cannot bypass sensitive fields.
    const pureNavigation = (key.key === "Tab" && (modifiers & ~KEY_MODIFIER.shift) === 0) || (key.key === "Escape" && modifiers === 0);
    if (!pureNavigation) await withSurfaceFocus(session, field => {
      if (field?.sensitive) throw browserErrors.load_failed("Sensitive field has focus", { key: "workbench.browser.error.sensitive-field" });
      return stroke();
    });
    else await stroke();
    await round.settle();
  } catch (error) { failure = error; throw error; }
  finally {
    if (held) try { await session.cleanup("Input.dispatchKeyEvent", { ...up, modifiers: 0 }); }
    catch (error) { throw new AggregateError([failure, error].filter(value => value !== undefined), "Key release unconfirmed"); }
  }
}

/** Waits in short steps so a cancelled or revoked round stops waiting at once. */
async function waitWithCheck(session: BrowserSurfaceSession, ms: number): Promise<void> {
  for (const until = Date.now() + ms; ;) {
    session.assertCurrent();
    const left = until - Date.now();
    if (left <= 0) return;
    await new Promise(resolve => setTimeout(resolve, Math.min(left, 100)));
  }
}

export async function performBrowserSurface(round: BrowserSurfaceRound, action: HostSurfaceAction, expected: HostSurfaceExpectedTarget): Promise<void> {
  let dispatched = false, knownFailure = false;
  const sent = () => { dispatched = true; };
  try {
    const session = await round.session(expected); session.assertCurrent();
    const origin = round.page.snapshot().origin || readWorkbenchText("workbench.browser.step.blank-page");
    switch (action.what) {
      case "pointer": return await dispatchPointer(round, session, action, sent);
      case "key": return await dispatchKey(round, session, action.keys, sent);
      case "text": {
        await withSurfaceField(session, field => {
          if (field.sensitive) throw browserErrors.load_failed("Sensitive field has focus", { key: "workbench.browser.error.sensitive-field" });
          if (expected.approved_focus !== undefined && field.focus !== expected.approved_focus) throw browserErrors.load_failed("Approved input focus changed", { key: "workbench.prologue.error.focus-changed" });
          return session.send("Input.insertText", { text: action.text }, () => {
            round.mark(field.label
              ? readWorkbenchText("workbench.browser.step.type-field", undefined, textArgs({ origin, field: field.label, count: String([...action.text].length) }))
              : readWorkbenchText("workbench.browser.step.type", undefined, textArgs({ origin, count: String([...action.text].length) })), null); sent();
          });
        });
        round.assertCurrent(); return;
      }
      case "navigate": {
        const address = round.page.resolveAddress(action.url);
        if ("query" in address) throw browserErrors.load_failed("No browser search engine selected", { key: "workbench.side-panel-browser.choose-engine" });
        if ("blocked" in address) throw browserErrors.blocked_scheme("Unsupported browser URL scheme", { key: "workbench.side-panel-browser.problem-blocked-scheme", args: { scheme: address.blocked } });
        const result = await round.page.navigate(address.url, () => { session.assertCurrent(); round.assertDestination(address.url); }, () => { round.mark(readWorkbenchText("workbench.browser.step.open", undefined, textArgs({ target: address.url === "about:blank" ? readWorkbenchText("workbench.browser.step.blank-page") : new URL(address.url).origin })), null); sent(); }, round.assertCurrent);
        if (result?.problem) {
          knownFailure = true;
          throw browserErrors.load_failed(`Browser navigation failed (${result.problem.detail})`, { key: LOAD_FAILURE_WORDS[result.problem.detail] });
        }
        await round.settle(); return;
      }
      case "wait":
        round.mark(readWorkbenchText("workbench.browser.step.wait", undefined, textArgs({ seconds: String(Math.round(Math.min(action.ms, 10_000) / 100) / 10) })), null);
        await waitWithCheck(session, Math.max(0, Math.min(action.ms, 10_000))); return;
      case "upload": {
        const file = path.resolve(path.sep, ...action.from), chooser = round.page.snapshot().file_chooser;
        if (!chooser) throw browserErrors.load_failed("No open file chooser", { key: "workbench.browser.error.file-chooser" });
        await round.page.chooseFiles(chooser.id, [file], session.assertCurrent, () => { round.mark(readWorkbenchText("workbench.browser.step.upload", undefined, textArgs({ origin, file: path.basename(file) })), null); sent(); });
        await round.settle(); return;
      }
      case "download": throw browserErrors.load_failed("Assistant cannot set a download destination", { key: "workbench.browser.error.save-download" });
      default: throw browserErrors.load_failed("Unsupported browser action", { key: "workbench.browser.error.unsupported-action" });
    }
  } catch (error) {
    if (!dispatched || knownFailure) throw error;
    throw Object.assign(browserErrors.load_failed("Browser action completion unconfirmed", { key: "workbench.browser.error.check-result" }), { refusal: "driver-unavailable" as const, partial: true, cause: error });
  }
}

// --- Surface driver factory ---

/** The shared side-panel page admits one exact round. An old cleanup never looks up a replacement by session id. */
export function createBrowserSurfaceDriver(page: BrowserPage, blocked: (origin: string) => boolean = () => false, enabled: () => boolean = () => true): HostSurfaceDriver {
  let active: BrowserSurfaceRound | undefined, closed = false;
  const released = new WeakSet<HostSurfaceContext>();
  const releasing = new Set<Promise<void>>();
  const retiring = new Set<BrowserSurfaceRound>();
  const forExpected = (context: HostSurfaceContext, expected: HostSurfaceExpectedTarget) => {
    requireSynchronous(expected.assertCurrent());
    return roundFor(context, expected);
  };
  const roundFor = async (context: HostSurfaceContext, expected?: HostSurfaceExpectedTarget) => {
    requireSynchronous(expected?.assertCurrent()); requireSynchronous(context.assertCurrent());
    await Promise.all([...retiring].map(round => round.drainInputs()));
    requireSynchronous(expected?.assertCurrent()); requireSynchronous(context.assertCurrent());
    if (closed || released.has(context)) throw browserErrors.load_failed("Browser round released", { key: "workbench.prologue.error.surface-released" });
    if (active && active.context !== context) throw browserErrors.load_failed("Another round holds the browser", { key: "workbench.prologue.error.surface-busy" });
    const round = active ??= new BrowserSurfaceRound(page, context, enabled, blocked);
    await round.ready(); requireSynchronous(expected?.assertCurrent()); round.assertCurrent(); return round;
  };
  const release = (context: HostSurfaceContext): Promise<void> => {
    released.add(context);
    const round = active;
    if (!round || round.context !== context) return Promise.resolve();
    active = undefined;
    retiring.add(round);
    // release invalidates its state synchronously before the first cleanup wait.
    const cleanup = round.release(); releasing.add(cleanup);
    return cleanup.finally(() => { releasing.delete(cleanup); retiring.delete(round); });
  };
  return {
    kind: "browser", project_id: page.projectId,
    async identity(context) {
      const round = await roundFor(context), session = await round.session(); session.assertCurrent();
      return round.identity(session.targetId);
    },
    async scope(context) {
      const round = await roundFor(context); round.assertCurrent();
      if (!page.sourceKnown) throw browserErrors.load_failed("Page origin not confirmed", { key: "workbench.browser.error.site-unconfirmed" });
      return page.snapshot().origin || "about:blank";
    },
    async observe(kind, context, expected) {
      const round = await forExpected(context, expected), bytes = await observeBrowserSurface(round, kind, expected); requireSynchronous(expected.assertCurrent()); round.assertCurrent(); return bytes;
    },
    async readObservationText(id, offset, length, context) {
      if (!id.startsWith(OBSERVATION_ID_PREFIX)) return undefined;
      const round = active;
      if (round?.context !== context) throw browserErrors.load_failed("Browser observation belongs to another round", { key: "workbench.computer.error.observation-expired" });
      await round.ready();
      return round.readObservationText(id, offset, length);
    },
    async perform(action, context, expected) { const round = await forExpected(context, expected); await round.input(() => performBrowserSurface(round, action, expected)); },
    async describeNode(node, context, expected) {
      const round = await forExpected(context, expected), session = await round.session(expected), target = await round.nodes.resolve(node, session.assertCurrent);
      try { target.assertCurrent(); return target.label; }
      finally { await target.release(); session.assertCurrent(); }
    },
    async focusedField(context, expected) {
      const round = await forExpected(context, expected), session = await round.session(expected);
      const field = await withSurfaceField(session, field => field); session.assertCurrent(); return field;
    },
    release,
    async close() { closed = true; if (active) await release(active.context); await Promise.all(releasing); },
    masked: bytes => active?.masked(bytes) ?? false,
  };
}
