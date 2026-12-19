import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { HostSurfaceAction, HostSurfacePointerTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { resolveConfiguredHome } from "../product-home.js";
import { computerErrors, refused } from "./computer-errors.js";
import type { DeskContext, Target } from "./computer-driver.js";

// macOS system root links (`/var -> /private/var`, `/tmp -> /private/tmp`, `/etc -> /private/etc`) are platform links, not user symlinks.
const OS_ROOT_SYMLINKS = new Set(["/tmp", "/var", "/etc"]);
const COPY_CHUNK_BYTES = 64 * 1024;
const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";

function realPathOf(target: string): string {
  return (fs.realpathSync.native ?? fs.realpathSync)(target);
}

/**
 * Resolve symlinks and on-disk casing for `target` via its deepest existing ancestor without requiring `target` itself
 * to exist, so symlinked aliases (e.g. `/var` vs `/private/var` on macOS) and trailing slashes canonicalize identically.
 */
function canonicalizeWithExistingAncestor(target: string): string {
  const resolved = path.resolve(target);
  let current = resolved;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realPathOf(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const parent = path.dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isInsideDirectory(root: string, target: string): boolean {
  const normalizedRoot = CASE_INSENSITIVE_FS ? path.resolve(root).toLowerCase() : path.resolve(root);
  const normalizedTarget = CASE_INSENSITIVE_FS ? path.resolve(target).toLowerCase() : path.resolve(target);
  const rel = path.relative(normalizedRoot, normalizedTarget);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

/** C-03 hard floor for desktop file transfers: credentials, `.git` core directory, and Molis Work's own Home store. */
function isProtectedDesktopPath(candidate: string): boolean {
  if (isCredentialPath(candidate)) return true;
  const normalized = candidate.replaceAll("\\", "/");
  if (normalized.split("/").some(segment => segment.toLowerCase() === ".git")) return true;
  const resolved = path.resolve(candidate);
  const userHome = path.resolve(os.homedir());
  const defaultHome = path.join(userHome, ".molis-work");
  if (isInsideDirectory(defaultHome, resolved)) return true;
  // Canonicalize `os.homedir()` only (never stat `~/.molis-work`) so symlinked HOME aliases (e.g. `/var` -> `/private/var`)
  // cannot bypass protection of `<realHome>/.molis-work` when `MOLIS_WORK_HOME` is unset.
  const canonicalUserHome = canonicalizeWithExistingAncestor(userHome);
  if (isInsideDirectory(path.join(canonicalUserHome, ".molis-work"), resolved)) return true;
  const configuredHome = path.resolve(resolveConfiguredHome());
  if (isInsideDirectory(configuredHome, resolved)) return true;
  const canonicalConfiguredParent = path.join(canonicalizeWithExistingAncestor(path.dirname(configuredHome)), path.basename(configuredHome));
  if (isInsideDirectory(canonicalConfiguredParent, resolved)) return true;
  if (process.env.MOLIS_WORK_HOME) {
    if (isInsideDirectory(canonicalizeWithExistingAncestor(configuredHome), resolved)) return true;
  }
  return false;
}

/** Reject any symlink component created along `targetPath`, catching both symlinked targets and symlinked parent directories (`C-03`). */
function hasUserSymlinkComponent(targetPath: string): boolean {
  let current = path.resolve(targetPath);
  for (;;) {
    const parent = path.dirname(current);
    if (parent === current) return false;
    if (!OS_ROOT_SYMLINKS.has(current)) {
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) return true;
    }
    current = parent;
  }
}

function assertNoTraversalSegments(segments: readonly string[]): void {
  if (!segments.length) throw refused("outside-target", "Invalid file path", { key: "workbench.computer.error.file-path" });
  for (const segment of segments) {
    if (typeof segment !== "string" || !segment || segment.includes("\0") || segment.split(/[\\/]/u).includes("..")) {
      throw refused("outside-target", "Invalid file path", { key: "workbench.computer.error.file-path" });
    }
  }
}

/** Verify a source file against the C-03 sensitive path floor and symlink escapes, returning an `O_NOFOLLOW` descriptor. */
function openVerifiedRegularFile(candidate: string): { fd: number; realPath: string } {
  if (!candidate || candidate.includes("\0") || !path.isAbsolute(candidate)) {
    throw refused("outside-target", "Invalid file path", { key: "workbench.computer.error.file-path" });
  }
  if (isProtectedDesktopPath(candidate)) {
    throw refused("outside-target", "Protected file path", { key: "workbench.computer.error.protected" });
  }
  if (hasUserSymlinkComponent(candidate)) {
    throw refused("outside-target", "Refused symlink in file path", { key: "workbench.computer.error.link" });
  }
  let stat: fs.Stats;
  try { stat = fs.lstatSync(candidate); }
  catch { throw refused("outside-target", "File missing or unreadable", { key: "workbench.desktop-shelf.file-read-failed" }); }
  if (stat.isSymbolicLink()) throw refused("outside-target", "Refused symlink in file path", { key: "workbench.computer.error.link" });
  if (!stat.isFile()) throw refused("outside-target", "Expected a regular file", { key: "workbench.computer.error.regular-file" });
  let realPath: string;
  try { realPath = realPathOf(candidate); }
  catch { throw refused("outside-target", "Invalid file path", { key: "workbench.computer.error.file-path" }); }
  if (isProtectedDesktopPath(realPath)) {
    throw refused("outside-target", "Protected file path", { key: "workbench.computer.error.protected" });
  }
  let fd: number;
  try {
    fd = fs.openSync(realPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0));
  } catch {
    throw refused("outside-target", "Invalid file path", { key: "workbench.computer.error.file-path" });
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw refused("outside-target", "Expected a regular file", { key: "workbench.computer.error.regular-file" });
    return { fd, realPath };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function copyFileDescriptors(srcFd: number, dstFd: number): void {
  const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  for (;;) {
    const read = fs.readSync(srcFd, buffer, 0, buffer.length, null);
    if (read === 0) break;
    let written = 0;
    while (written < read) {
      written += fs.writeSync(dstFd, buffer, written, read - written);
    }
  }
}

/** A new file in the person's Downloads folder, never overwriting one and strictly bounded by C-03 (`realpath` + `O_NOFOLLOW`). */
function downloadDestination(to: readonly string[]): string {
  assertNoTraversalSegments(to);
  if (to.length === 1 && /[\\/]/u.test(to[0]!)) {
    throw refused("outside-target", "Destination outside Downloads", { key: "workbench.computer.error.downloads" });
  }
  const downloads = path.join(os.homedir(), "Downloads");
  if (hasUserSymlinkComponent(downloads)) {
    throw refused("outside-target", "Refused symlink in file path", { key: "workbench.computer.error.link" });
  }
  let realDownloads: string;
  try {
    realDownloads = realPathOf(downloads);
    if (!fs.lstatSync(realDownloads).isDirectory()) throw new Error("not-directory");
  } catch {
    throw refused("outside-target", "Downloads unavailable", { key: "workbench.computer.error.downloads-unavailable" });
  }
  let destination: string;
  if (to.length === 1) {
    destination = path.join(realDownloads, to[0]!);
  } else {
    const raw = path.resolve(path.sep, ...to);
    if (hasUserSymlinkComponent(path.dirname(raw)) || hasUserSymlinkComponent(raw)) {
      throw refused("outside-target", "Refused symlink in file path", { key: "workbench.computer.error.link" });
    }
    let realParent: string;
    try { realParent = realPathOf(path.dirname(raw)); }
    catch { throw refused("outside-target", "Destination outside Downloads", { key: "workbench.computer.error.downloads" }); }
    if (realParent !== realDownloads) throw refused("outside-target", "Destination outside Downloads", { key: "workbench.computer.error.downloads" });
    destination = path.join(realDownloads, path.basename(raw));
  }
  if (path.dirname(destination) !== realDownloads) throw refused("outside-target", "Destination outside Downloads", { key: "workbench.computer.error.downloads" });
  if (isProtectedDesktopPath(destination)) {
    throw refused("outside-target", "Protected file path", { key: "workbench.computer.error.protected" });
  }
  const existing = fs.lstatSync(destination, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) throw refused("outside-target", "Refused symlink in file path", { key: "workbench.computer.error.link" });
  if (existing) throw computerErrors.file_exists("Download destination exists", { key: "workbench.computer.error.file-exists", args: { name: path.basename(destination) } });
  return destination;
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
        throw refused("outside-target", "Click target changed", { key: "workbench.computer.error.control-changed" });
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
      if (field.sensitive) throw refused("outside-target", "Password field focused", { key: "workbench.computer.error.password" });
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
      assertNoTraversalSegments(action.from);
      const candidate = path.resolve(path.sep, ...action.from);
      const verified = openVerifiedRegularFile(candidate);
      fs.closeSync(verified.fd);
      ctx.mark(`把本机文件 ${path.basename(verified.realPath)} 交给「${target.name}」`, null);
      await helper.call("file.give", { pid, path: verified.realPath });
      return;
    }
    case "download": {
      if (!deps.documentHash) throw refused("outside-target", "Window document changed or unavailable", { key: "workbench.computer.error.file-changed" });
      const destination = downloadDestination(action.to);
      const document = await helper.call<{ path: string }>("document", { pid });
      if (!document.path || createHash("sha256").update(document.path).digest("hex") !== deps.documentHash) {
        throw refused("outside-target", "Window document changed or unavailable", { key: "workbench.computer.error.file-changed" });
      }
      const precheck = openVerifiedRegularFile(document.path);
      fs.closeSync(precheck.fd);
      ctx.mark(`从「${target.name}」取出 ${path.basename(precheck.realPath)}，存到 ${destination}`, null);
      const current = await helper.call<{ path: string }>("document", { pid });
      if (current.path !== document.path) throw refused("outside-target", "Window document changed or unavailable", { key: "workbench.computer.error.file-changed" });
      deps.assertCurrent();
      const source = openVerifiedRegularFile(document.path);
      let dstFd: number | undefined;
      try {
        if (source.realPath !== precheck.realPath) throw refused("outside-target", "Window document changed or unavailable", { key: "workbench.computer.error.file-changed" });
        dstFd = fs.openSync(destination, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
        copyFileDescriptors(source.fd, dstFd);
      } catch (error) {
        if (dstFd !== undefined) {
          fs.closeSync(dstFd);
          dstFd = undefined;
          try { fs.unlinkSync(destination); } catch { /* best-effort cleanup of incomplete destination */ }
        }
        throw error;
      } finally {
        if (dstFd !== undefined) fs.closeSync(dstFd);
        fs.closeSync(source.fd);
      }
      ctx.noteCompleted?.();
      return;
    }
    case "app":
    case "navigate":
      return;
  }
}
