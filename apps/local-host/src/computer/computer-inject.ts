import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HostSurfaceAction, HostSurfacePointerTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { refused } from "./computer-errors.js";
import type { DeskContext, Target } from "./computer-driver.js";

/** A new file in the person's Downloads folder, never overwriting one. */
function downloadDestination(to: readonly string[]): string {
  const downloads = path.join(os.homedir(), "Downloads");
  if (to.some(segment => segment === "..")) throw new Error("取出文件的位置不能含「..」");
  const resolved = to.length === 1 ? path.join(downloads, to[0]!) : path.resolve(path.sep, ...to);
  if (path.dirname(resolved) !== downloads) throw new Error("从应用取出的文件只能存进「下载」文件夹");
  if (fs.existsSync(resolved)) throw new Error(`「下载」里已经有 ${path.basename(resolved)}，换个文件名`);
  return resolved;
}

/** One desktop action, after the driver has chosen the point. The landing check runs on that point, immediately before it is sent. */
export async function injectDesktopAction(action: HostSurfaceAction, target: Target, at: (x: number, y: number) => [number, number], pid: number, deps: {
  helper: DeskContext["helper"];
  ctx: DeskContext;
  assertCurrent(): void;
  settled(): Promise<void>;
  landsOnTarget(point: [number, number]): Promise<void>;
  pointerTarget(x: number, y: number): Promise<{ label: string; fingerprint: string }>;
  focusedField(): Promise<{ label: string; sensitive: boolean }>;
  documentHash?: string;
  assessedPointer?: HostSurfacePointerTarget;
  selfPids?: readonly number[];
}): Promise<void> {
  const { helper, ctx } = deps;
  const selfPids = deps.selfPids?.length ? { self_pids: [...deps.selfPids] } : {};
  switch (action.what) {
    case "pointer": {
      await deps.settled();
      const { label, fingerprint } = await deps.pointerTarget(action.x, action.y);
      const assessed = deps.assessedPointer;
      if (assessed && (assessed.x !== action.x || assessed.y !== action.y || assessed.fingerprint !== fingerprint)) {
        throw refused("outside-target", "原点击位置的控件已变化，请重新观察");
      }
      const verb = action.button === "right" ? "右键点击" : action.clicks > 1 ? "双击" : "点击";
      ctx.mark(`在「${target.name}」${verb}${label ? `「${label}」` : `（${action.x}, ${action.y}）`}`, { x: action.x, y: action.y });
      return void await helper.call("input.pointer", { pid, point: at(action.x, action.y), button: action.button, clicks: action.clicks,
        ...selfPids, ...(assessed ? { expected_control: assessed.fingerprint } : {}) });
    }
    case "hover":
      await deps.settled();
      await deps.landsOnTarget(at(action.x, action.y));
      ctx.mark(`在「${target.name}」把鼠标移到（${action.x}, ${action.y}）`, { x: action.x, y: action.y });
      return void await helper.call("input.hover", { pid, point: at(action.x, action.y), ...selfPids });
    case "scroll":
      await deps.settled();
      await deps.landsOnTarget(at(action.x, action.y));
      ctx.mark(`在「${target.name}」滚动`, { x: action.x, y: action.y });
      return void await helper.call("input.scroll", { pid, point: at(action.x, action.y), dx: action.dx, dy: action.dy, ...selfPids });
    case "drag":
      await deps.settled();
      await deps.landsOnTarget(at(action.x, action.y));
      await deps.landsOnTarget(at(action.to_x, action.to_y));
      ctx.mark(`在「${target.name}」从（${action.x}, ${action.y}）拖到（${action.to_x}, ${action.to_y}）`, { x: action.to_x, y: action.to_y });
      return void await helper.call("input.drag", { pid, from: at(action.x, action.y), to: at(action.to_x, action.to_y), ...selfPids });
    case "key":
      await deps.settled();
      ctx.mark(`在「${target.name}」按下 ${action.keys.join(" + ")}`, null);
      return void await helper.call("input.key", { pid, keys: action.keys });
    case "text": {
      await deps.settled();
      const field = await deps.focusedField();
      if (field.sensitive) throw refused("outside-target", "焦点在密码类输入框里：助理不替用户输入密码，请用户自己完成");
      ctx.mark(`在「${target.name}」${field.label ? `的「${field.label}」里` : ""}输入 ${[...action.text].length} 个字`, null);
      return void await helper.call("input.text", { pid, text: action.text });
    }
    case "menu":
      ctx.mark(`在「${target.name}」选择菜单 ${action.path.join(" › ")}`, null);
      return void await helper.call("input.menu", { pid, path: action.path });
    case "wait": {
      const ms = Math.max(0, Math.min(action.ms, 10_000));
      ctx.mark(`等待「${target.name}」（${Math.round(ms / 100) / 10} 秒）`, null);
      return void await new Promise(resolve => setTimeout(resolve, ms));
    }
    case "upload": {
      const file = path.resolve(path.sep, ...action.from);
      ctx.mark(`把本机文件 ${path.basename(file)} 交给「${target.name}」`, null);
      await helper.call("file.give", { pid, path: file });
      return;
    }
    case "download": {
      if (!deps.documentHash) throw refused("outside-target", "原观察没有可核对的窗口文件，请重新观察");
      const destination = downloadDestination(action.to);
      const document = await helper.call<{ path: string }>("document", { pid });
      if (!document.path || createHash("sha256").update(document.path).digest("hex") !== deps.documentHash) {
        throw refused("outside-target", "原窗口的文件已变化，请重新观察");
      }
      ctx.mark(`从「${target.name}」取出 ${path.basename(document.path)}，存到 ${destination}`, null);
      const current = await helper.call<{ path: string }>("document", { pid });
      if (current.path !== document.path) throw refused("outside-target", "原窗口的文件已变化，请重新观察");
      deps.assertCurrent();
      try { fs.copyFileSync(document.path, destination, fs.constants.COPYFILE_EXCL); }
      catch (error) {
        // EXCL refusing an existing destination proves no write; other copy failures may have left bytes.
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) ctx.noteInjected();
        throw error;
      }
      ctx.noteCompleted?.();
      ctx.noteInjected();
      return;
    }
    case "app":
    case "navigate":
      return;
  }
}
