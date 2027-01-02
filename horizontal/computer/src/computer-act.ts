import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { HostSurfaceAction, HostSurfacePointerTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isPathWithin } from "@molis-ai/molis-work-storage";
import { hostProcess, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { DeskContext, Target, TreeNode } from "./computer-driver.js";
import { computerErrors, refused } from "./computer-policy.js";

// ── Accessibility node classification & selector resolution ──────────────────

/** AX sometimes supplies the protected role without the secure flag. Never expose its value or run OCR over it. */
export function secureField(node: TreeNode): boolean {
  return Boolean(node.secure || node.subrole === "AXSecureTextField" || node.role === "AXSecureTextField");
}

const CONTAINERS = new Set(["AXGroup", "AXScrollArea", "AXWindow", "AXToolbar", "AXList", "AXTable", "AXOutline", "AXWebArea"]);

/** A container with no name, value or secure text: indentation already says where its children sit. */
export function isUnnamedContainer(node: TreeNode): boolean {
  return CONTAINERS.has(node.role) && !node.name && !node.value && !node.secure;
}

/** A control the model can be asked to hit: a real frame, enabled, and not a label or a container. */
export function nodeIsClickable(node: TreeNode): boolean {
  const frame = node.frame;
  if (!frame || frame[2] <= 0 || frame[3] <= 0 || node.disabled) return false;
  if (node.role === "AXStaticText" || CONTAINERS.has(node.role)) return false;
  return true;
}

/** Why a window picture would be offered: the tree was cut, or nothing in it can be clicked. A complete tree offers none. */
export function modelImageReason(nodes: readonly TreeNode[], cut: boolean): "truncated" | "no-clickable" | null {
  if (cut) return "truncated";
  if (!nodes.some(nodeIsClickable)) return "no-clickable";
  return null;
}

type NodeTree = { nodes: TreeNode[] };

/**
 * `保存`, `AXButton:保存` (raw AX role), or `~保存` (the name contains it, case-insensitively): resolved on the tree
 * read at injection time. Plain substring test stays linear over the whole tree (S-25).
 */
function selector(trimmed: string): (node: TreeNode) => boolean {
  if (trimmed.startsWith("~")) {
    const fragment = trimmed.slice(1).trim().toLowerCase();
    if (!fragment) throw computerErrors.invalid("Empty control name fragment", { key: "workbench.computer.error.name-fragment" });
    return node => (node.name ?? "").toLowerCase().includes(fragment);
  }
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const role = trimmed.slice(0, colon).trim();
    const name = trimmed.slice(colon + 1).trim();
    return node => (node.role === role || node.subrole === role) && (node.name ?? "").trim() === name;
  }
  return node => (node.name ?? "").trim() === trimmed;
}

/**
 * The center of node `[index]` in the tree just read, relative to the window's origin. A node can also be named by
 * its name (`保存`), role and name (`AXButton:保存`) or a part of its name (`~保存`).
 */
export function pointerFromNode(nodeId: string, tree: NodeTree, windowFrame: readonly [number, number, number, number]): { x: number; y: number } {
  const trimmed = nodeId.trim();
  if (!trimmed) throw computerErrors.invalid("Missing control or node", { key: "workbench.computer.error.target-required" });
  const index = Number(/^\[(\d+)\]$/u.exec(trimmed)?.[1] ?? "");
  let node: TreeNode | undefined;
  if (Number.isInteger(index) && index >= 1) node = tree.nodes[index - 1];
  else {
    const match = selector(trimmed);
    const matches = tree.nodes.filter(one => nodeIsClickable(one) && match(one));
    if (matches.length === 0) throw computerErrors.not_found("No matching clickable control", { key: "workbench.computer.error.control-missing", args: { name: trimmed } });
    if (matches.length > 1) throw computerErrors.invalid("Multiple matching clickable controls", { key: "workbench.computer.error.control-ambiguous", args: { name: trimmed, count: matches.length } });
    node = matches[0];
  }
  const frame = node?.frame;
  if (!frame || frame[2] <= 0 || frame[3] <= 0) throw computerErrors.not_found("Control no longer in the window", { key: "workbench.computer.error.control-changed" });
  const [ox, oy] = windowFrame;
  return { x: Math.round(frame[0] - ox + frame[2] / 2), y: Math.round(frame[1] - oy + frame[3] / 2) };
}

// ── Desktop action injection & C-03 file boundary checks ─────────────────────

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
  return CASE_INSENSITIVE_FS ? isPathWithin(root.toLowerCase(), target.toLowerCase()) : isPathWithin(root, target);
}

/** C-03 hard floor for desktop file transfers: credentials, `.git` core directory, and Molis Work's own Home store. */
function isProtectedDesktopPath(candidate: string): boolean {
  if (isCredentialPath(candidate)) return true;
  const normalized = candidate.replaceAll("\\", "/");
  if (normalized.split("/").some(segment => segment.toLowerCase() === ".git")) return true;
  const resolved = path.resolve(candidate);
  const userHome = path.resolve(os.homedir());
  if (isInsideDirectory(path.join(userHome, ".molis-work"), resolved)) return true;
  // Canonicalize `os.homedir()` only (never stat `~/.molis-work`) so symlinked HOME aliases cannot bypass protection.
  const canonicalUserHome = canonicalizeWithExistingAncestor(userHome);
  if (isInsideDirectory(path.join(canonicalUserHome, ".molis-work"), resolved)) return true;
  const configuredHome = path.resolve(hostProcess().configuredHome());
  if (isInsideDirectory(configuredHome, resolved)) return true;
  const canonicalConfiguredParent = path.join(canonicalizeWithExistingAncestor(path.dirname(configuredHome)), path.basename(configuredHome));
  if (isInsideDirectory(canonicalConfiguredParent, resolved)) return true;
  if (process.env.MOLIS_WORK_HOME && isInsideDirectory(canonicalizeWithExistingAncestor(configuredHome), resolved)) return true;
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
  catch { throw refused("outside-target", "File missing or unreadable", { key: "workbench.computer.error.file-missing" }); }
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
      const verbKey = action.button === "right" ? "workbench.computer.inject.right-click" : action.clicks > 1 ? "workbench.computer.inject.double-click" : "workbench.computer.inject.click";
      const verb = readWorkbenchText(verbKey);
      ctx.mark(
        label
          ? readWorkbenchText("workbench.computer.inject.pointer-label", undefined, textArgs({ app: target.name, verb, label }))
          : readWorkbenchText("workbench.computer.inject.pointer-point", undefined, textArgs({ app: target.name, verb, x: String(action.x), y: String(action.y) })),
        { x: action.x, y: action.y },
        label
          ? { key: "workbench.computer.inject.pointer-label", args: { app: target.name, label }, key_args: { verb: verbKey } }
          : { key: "workbench.computer.inject.pointer-point", args: { app: target.name, x: String(action.x), y: String(action.y) }, key_args: { verb: verbKey } },
      );
      return void await helper.call("input.pointer", { pid, point: at(action.x, action.y), button: action.button, clicks: action.clicks,
        ...selfPids, ...(assessed ? { expected_control: assessed.fingerprint } : {}) });
    }
    case "hover":
      await deps.settled();
      await deps.landsOnTarget(at(action.x, action.y));
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.hover", undefined, textArgs({ app: target.name, x: String(action.x), y: String(action.y) })),
        { x: action.x, y: action.y },
        { key: "workbench.computer.inject.hover", args: { app: target.name, x: String(action.x), y: String(action.y) } },
      );
      return void await helper.call("input.hover", { pid, point: at(action.x, action.y), ...selfPids });
    case "scroll":
      await deps.settled();
      await deps.landsOnTarget(at(action.x, action.y));
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.scroll", undefined, textArgs({ app: target.name })),
        { x: action.x, y: action.y },
        { key: "workbench.computer.inject.scroll", args: { app: target.name } },
      );
      return void await helper.call("input.scroll", { pid, point: at(action.x, action.y), dx: action.dx, dy: action.dy, ...selfPids });
    case "drag":
      await deps.settled();
      await deps.landsOnTarget(at(action.x, action.y));
      await deps.landsOnTarget(at(action.to_x, action.to_y));
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.drag", undefined, textArgs({ app: target.name, x: String(action.x), y: String(action.y), toX: String(action.to_x), toY: String(action.to_y) })),
        { x: action.to_x, y: action.to_y },
        { key: "workbench.computer.inject.drag", args: { app: target.name, x: String(action.x), y: String(action.y), toX: String(action.to_x), toY: String(action.to_y) } },
      );
      return void await helper.call("input.drag", { pid, from: at(action.x, action.y), to: at(action.to_x, action.to_y), ...selfPids });
    case "key":
      await deps.settled();
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.key", undefined, textArgs({ app: target.name, keys: action.keys.join(" + ") })),
        null,
        { key: "workbench.computer.inject.key", args: { app: target.name, keys: action.keys.join(" + ") } },
      );
      return void await helper.call("input.key", { pid, keys: action.keys });
    case "text": {
      await deps.settled();
      const field = await deps.focusedField();
      if (field.sensitive) throw refused("outside-target", "Password field focused", { key: "workbench.computer.error.password" });
      const count = [...action.text].length;
      ctx.mark(
        field.label
          ? readWorkbenchText("workbench.computer.inject.type-field", undefined, textArgs({ app: target.name, field: field.label, count }))
          : readWorkbenchText("workbench.computer.inject.type", undefined, textArgs({ app: target.name, count })),
        null,
        field.label
          ? { key: "workbench.computer.inject.type-field", args: { app: target.name, field: field.label, count } }
          : { key: "workbench.computer.inject.type", args: { app: target.name, count } },
      );
      return void await helper.call("input.text", { pid, text: action.text });
    }
    case "menu":
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.menu", undefined, textArgs({ app: target.name, path: action.path.join(" › ") })),
        null,
        { key: "workbench.computer.inject.menu", args: { app: target.name, path: action.path.join(" › ") } },
      );
      return void await helper.call("input.menu", { pid, path: action.path });
    case "wait": {
      const ms = Math.max(0, Math.min(action.ms, 10_000));
      const seconds = String(Math.round(ms / 100) / 10);
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.wait", undefined, textArgs({ app: target.name, seconds })),
        null,
        { key: "workbench.computer.inject.wait", args: { app: target.name, seconds } },
      );
      return void await new Promise(resolve => setTimeout(resolve, ms));
    }
    case "upload": {
      assertNoTraversalSegments(action.from);
      const candidate = path.resolve(path.sep, ...action.from);
      const verified = openVerifiedRegularFile(candidate);
      fs.closeSync(verified.fd);
      const fileName = path.basename(verified.realPath);
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.upload", undefined, textArgs({ app: target.name, file: fileName })),
        null,
        { key: "workbench.computer.inject.upload", args: { app: target.name, file: fileName } },
      );
      await helper.call("file.give", { pid, path: verified.realPath });
      return;
    }
    case "download": {
      if (!deps.documentHash) throw refused("outside-target", "Window document changed or unavailable", { key: "workbench.computer.error.file-changed" });
      const destination = downloadDestination(action.to);
      const document = await helper.call<{ path: string }>("document", { pid });
      if (!document.path || sha256Hex(document.path) !== deps.documentHash) {
        throw refused("outside-target", "Window document changed or unavailable", { key: "workbench.computer.error.file-changed" });
      }
      const precheck = openVerifiedRegularFile(document.path);
      fs.closeSync(precheck.fd);
      const fileName = path.basename(precheck.realPath);
      ctx.mark(
        readWorkbenchText("workbench.computer.inject.download", undefined, textArgs({ app: target.name, file: fileName, destination })),
        null,
        { key: "workbench.computer.inject.download", args: { app: target.name, file: fileName, destination } },
      );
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
