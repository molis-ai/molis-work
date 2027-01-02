import path from "node:path";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { HostSurfaceAction, HostSurfaceExpectedTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { BrowserLoadFailureDetail } from "@molis-ai/molis-work-contracts/services/browser";
import { shortcutCommands } from "./browser-page.js";
import { browserErrors } from "./errors.js";
import { KEY_MODIFIER, parseKeyChord } from "./key-chord.js";
import { surfacePoint, withSurfaceField, withSurfaceFocus } from "./surface-observation.js";
import type { BrowserSurfaceRound, BrowserSurfaceSession } from "./surface-round.js";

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

async function pointer(round: BrowserSurfaceRound, session: BrowserSurfaceSession, action: Extract<HostSurfaceAction, { what: "pointer" }>, dispatched: () => void): Promise<void> {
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

async function key(round: BrowserSurfaceRound, session: BrowserSurfaceSession, keys: readonly string[], dispatched: () => void): Promise<void> {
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

const words = (label: string, point: { x: number; y: number }, named: string, placed: string, origin: string) => label
  ? readWorkbenchText(named, undefined, textArgs({ origin, label }))
  : readWorkbenchText(placed, undefined, textArgs({ origin, x: String(Math.round(point.x)), y: String(Math.round(point.y)) }));

async function drag(round: BrowserSurfaceRound, session: BrowserSurfaceSession, action: Extract<HostSurfaceAction, { what: "drag" }>, origin: string, dispatched: () => void): Promise<void> {
  const held = action.node === undefined ? null : await round.nodes.resolve(action.node, session.assertCurrent);
  let pressed = false, failure: unknown;
  try {
    const from = { x: held?.x ?? action.x, y: held?.y ?? action.y }, to = { x: from.x + action.to_x - action.x, y: from.y + action.to_y - action.y };
    const summary = words(held?.label ?? await surfacePoint(session, from.x, from.y), from, "workbench.browser.step.drag-label", "workbench.browser.step.drag-point", origin);
    if (!held) round.assertPlace();
    await round.page.drag(from, to, (method, params) => session.send(method, params, () => {
      if (params.type === "mousePressed") { held?.assertCurrent(); round.mark(summary, from); dispatched(); pressed = true; }
    }).then(result => { if (params.type === "mouseReleased") pressed = false; return result; }), session.assertCurrent);
    round.mark(summary, to);
  } catch (error) { failure = error; throw error; }
  finally {
    await held?.release();
    if (pressed) try { await session.cleanup("Input.dispatchMouseEvent", { type: "mouseReleased", x: -1, y: -1, button: "left", buttons: 0, clickCount: 0 }); }
    catch (error) { throw new AggregateError([failure, error].filter(value => value !== undefined), "Mouse release unconfirmed"); }
  }
  await round.settle();
}

/** A day, a month, a week, a time or both, as a field that has a picker for it keeps it. */
const PICKED = /^(?:\d{4}-(?:\d{2}(?:-\d{2}(?:T\d{2}:\d{2})?)?|W\d{2})|\d{2}:\d{2})$/u;
/**
 * Such a field takes no text: a person turns its parts one by one, in the order of their own language. It is given the value whole, and the page
 * hears of it as of any other. Answers false for every other field, and where the value is not of its kind: nothing was done then.
 */
async function pick(session: BrowserSurfaceSession, focus: string, value: string, dispatched: () => void): Promise<boolean> {
  const { object } = await session.send("DOM.resolveNode", { backendNodeId: Number(focus) }) as { object?: { objectId?: string } }, objectId = object?.objectId;
  if (!objectId) return false;
  const ask = async (body: string, before?: () => void) => (await session.send("Runtime.callFunctionOn", { objectId, functionDeclaration: `function(value) { ${body} }`, arguments: [{ value }], returnByValue: true }, before) as { result?: { value?: unknown } }).result?.value === true;
  try {
    const takes = `const field = this, type = field.localName === "input" ? field.type : ""; if (!["date", "datetime-local", "month", "week", "time"].includes(type) || field.readOnly || field.disabled) return false; const trial = Object.assign(document.createElement("input"), { type }); trial.value = value; if (trial.value === "") return false;`;
    if (!await ask(`${takes} return true;`)) return false;
    return await ask(`${takes} Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, value); for (const name of ["input", "change"]) field.dispatchEvent(new Event(name, { bubbles: true, composed: true })); return true;`, dispatched);
  } finally { void session.cleanup("Runtime.releaseObject", { objectId }).catch(() => undefined); }
}

/** Waits in short steps so a cancelled or revoked round stops waiting at once. */
async function wait(session: BrowserSurfaceSession, ms: number): Promise<void> {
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
      case "pointer": if (action.node === undefined) round.assertPlace(); return await pointer(round, session, action, sent);
      case "drag": return await drag(round, session, action, origin, sent);
      case "hover": {
        const summary = words(await surfacePoint(session, action.x, action.y), action, "workbench.browser.step.hover-label", "workbench.browser.step.hover-point", origin);
        await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: action.x, y: action.y, button: "none", buttons: 0 }, () => { round.assertPlace(); round.mark(summary, action); sent(); });
        await round.settle(); return;
      }
      case "scroll":
        // Where it scrolls is a place too, but whatever is under it scrolls: a page can be read on from one look.
        await session.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: action.x, y: action.y, button: "none", buttons: 0, deltaX: action.dx, deltaY: action.dy }, () => {
          round.mark(readWorkbenchText("workbench.browser.step.scroll", undefined, textArgs({ origin })), action); round.page.scrolled(); sent();
        });
        await round.settle(); return;
      case "key": return await key(round, session, action.keys, sent);
      case "text": {
        await withSurfaceField(session, async field => {
          if (field.sensitive) throw browserErrors.load_failed("Sensitive field has focus", { key: "workbench.browser.error.sensitive-field" });
          if (expected.approved_focus !== undefined && field.focus !== expected.approved_focus) throw browserErrors.load_failed("Approved input focus changed", { key: "workbench.prologue.error.focus-changed" });
          const written = () => {
            round.mark(field.label
              ? readWorkbenchText("workbench.browser.step.type-field", undefined, textArgs({ origin, field: field.label, count: [...action.text].length }))
              : readWorkbenchText("workbench.browser.step.type", undefined, textArgs({ origin, count: [...action.text].length })), null); round.page.typedInto(); sent();
          };
          if (field.focus !== undefined && PICKED.test(action.text) && await pick(session, field.focus, action.text, written)) return;
          await session.send("Input.insertText", { text: action.text }, written);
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
      case "viewport":
        round.mark(readWorkbenchText(action.mobile ? "workbench.browser.step.width-phone" : "workbench.browser.step.width", undefined, textArgs({ origin, width: String(action.width) })), null);
        await round.page.layOut(action, session.assertCurrent);
        await round.settle(); return;
      case "wait":
        round.mark(readWorkbenchText("workbench.browser.step.wait", undefined, textArgs({ seconds: String(Math.round(Math.min(action.ms, 10_000) / 100) / 10) })), null);
        await wait(session, Math.max(0, Math.min(action.ms, 10_000))); return;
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
