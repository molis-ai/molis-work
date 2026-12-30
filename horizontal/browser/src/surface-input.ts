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
      case "pointer": return await pointer(round, session, action, sent);
      case "key": return await key(round, session, action.keys, sent);
      case "text": {
        await withSurfaceField(session, field => {
          if (field.sensitive) throw browserErrors.load_failed("Sensitive field has focus", { key: "workbench.browser.error.sensitive-field" });
          if (expected.approved_focus !== undefined && field.focus !== expected.approved_focus) throw browserErrors.load_failed("Approved input focus changed", { key: "workbench.prologue.error.focus-changed" });
          return session.send("Input.insertText", { text: action.text }, () => {
            round.mark(field.label
              ? readWorkbenchText("workbench.browser.step.type-field", undefined, textArgs({ origin, field: field.label, count: [...action.text].length }))
              : readWorkbenchText("workbench.browser.step.type", undefined, textArgs({ origin, count: [...action.text].length })), null); sent();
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
      case "scroll": {
        const { x, y, dx, dy } = action;
        // Whatever scrolls under that point does, in the page or in a frame of it, as it does under the person's own wheel.
        await session.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy }, () => { round.mark(readWorkbenchText("workbench.browser.step.scroll", undefined, textArgs({ origin })), null); sent(); });
        await round.settle(); return;
      }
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
