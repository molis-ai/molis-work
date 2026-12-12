import path from "node:path";
import type { HostSurfaceAction, HostSurfaceExpectedTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { readWorkbenchText } from "../ui-error-words.js";
import { shortcutCommands } from "./browser-host.js";
import { browserErrors } from "./errors.js";
import { KEY_MODIFIER, parseKeyChord } from "./key-chord.js";
import { surfacePoint, withSurfaceField, withSurfaceFocus } from "./surface-observation.js";
import type { BrowserSurfaceRound, BrowserSurfaceSession } from "./surface-round.js";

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
        round.mark(`在 ${round.page.snapshot().origin || "空白页"} 点击${label ? `「${label}」` : `（${x}, ${y}）`}`, { x, y });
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
      catch (error) { throw new AggregateError([failure, error].filter(value => value !== undefined), "无法确认原鼠标手势已释放"); }
    }
  }
}

async function key(round: BrowserSurfaceRound, session: BrowserSurfaceSession, keys: readonly string[], dispatched: () => void): Promise<void> {
  const { stroke: key, modifiers, label } = parseKeyChord(keys);
  const command = KEY_MODIFIER.control | KEY_MODIFIER.meta;
  const text = modifiers & command ? undefined : key.text;
  const paste = (key.code === "KeyV" && (modifiers & command) !== 0) || (key.key === "Insert" && (modifiers & KEY_MODIFIER.shift) !== 0);
  const commands = process.platform === "darwin" ? shortcutCommands(key.code, modifiers, command) : [];
  const up = { type: "keyUp", key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, modifiers };
  let held = false, failure: unknown;
  try {
    const press = () => session.send("Input.dispatchKeyEvent", { ...up, type: text ? "keyDown" : "rawKeyDown", ...(text ? { text } : {}), ...(commands.length ? { commands } : {}) }, () => {
      round.mark(`在 ${round.page.snapshot().origin || "空白页"} 按下 ${label}`, null); dispatched(); held = true;
    });
    const stroke = async () => { await press(); await session.send("Input.dispatchKeyEvent", up, dispatched); held = false; };
    // A key that types or pastes is checked against the focused field; with focus on a button or the page itself it types nowhere.
    if (text || paste) await withSurfaceFocus(session, field => {
      if (field?.sensitive) throw browserErrors.load_failed("焦点在密码类输入框里，助理不能替用户输入");
      return stroke();
    });
    else await stroke();
    await round.settle();
  } catch (error) { failure = error; throw error; }
  finally {
    if (held) try { await session.cleanup("Input.dispatchKeyEvent", { ...up, modifiers: 0 }); }
    catch (error) { throw new AggregateError([failure, error].filter(value => value !== undefined), "无法确认原按键已释放"); }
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
    const origin = round.page.snapshot().origin || "空白页";
    switch (action.what) {
      case "pointer": return await pointer(round, session, action, sent);
      case "key": return await key(round, session, action.keys, sent);
      case "text": {
        await withSurfaceField(session, field => {
          if (field.sensitive) throw browserErrors.load_failed("焦点在密码类输入框里，助理不能替用户输入");
          if (expected.approved_focus !== undefined && field.focus !== expected.approved_focus) throw browserErrors.load_failed("原批准的输入焦点已变化，请重新观察");
          return session.send("Input.insertText", { text: action.text }, () => {
            round.mark(`在 ${origin} ${field.label ? `的「${field.label}」里` : ""}输入 ${[...action.text].length} 个字`, null); sent();
          });
        });
        round.assertCurrent(); return;
      }
      case "navigate": {
        const address = round.page.resolveAddress(action.url);
        if ("query" in address) throw browserErrors.load_failed(readWorkbenchText("workbench.side-panel-browser.choose-engine"));
        if ("blocked" in address) throw browserErrors.blocked_scheme(`只能打开网页地址，不能打开「${address.blocked}:」`);
        const result = await round.page.navigate(address.url, () => { session.assertCurrent(); round.assertDestination(address.url); }, () => { round.mark(`打开 ${address.url === "about:blank" ? "空白页" : new URL(address.url).origin}`, null); sent(); }, round.assertCurrent);
        if (result?.errorText) { knownFailure = true; throw browserErrors.load_failed(result.errorText); }
        await round.settle(); return;
      }
      case "wait":
        round.mark(`等待页面（${Math.round(Math.min(action.ms, 10_000) / 100) / 10} 秒）`, null);
        await wait(session, Math.max(0, Math.min(action.ms, 10_000))); return;
      case "upload": {
        const file = path.resolve(path.sep, ...action.from), chooser = round.page.snapshot().file_chooser;
        if (!chooser) throw browserErrors.load_failed("网页现在没有在等待选择文件：先点击网页上的上传按钮。");
        await round.page.chooseFiles(chooser.id, [file], session.assertCurrent, () => { round.mark(`向 ${origin} 上传 ${path.basename(file)}`, null); sent(); });
        await round.settle(); return;
      }
      case "download": throw browserErrors.load_failed("侧栏浏览器里的下载由用户在下载提示里保存；助理不能把文件存到本机指定位置。");
      default: throw browserErrors.load_failed("这个动作不能在侧栏浏览器中执行");
    }
  } catch (error) {
    if (!dispatched || knownFailure) throw error;
    throw Object.assign(browserErrors.load_failed("无法确认这次输入是否完整完成，请检查原页面。"), { refusal: "driver-unavailable" as const, partial: true, cause: error });
  }
}
