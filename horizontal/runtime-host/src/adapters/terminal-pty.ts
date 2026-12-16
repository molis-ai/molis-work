import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { ActionError, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PtyHostHandlers,
  PtySpawnRequest,
  PtySpawnResult,
} from "@molis-ai/molis-work-contracts/services/runtime-host";

import { resolveLocalExecutable } from "../local-executable.js";
import {
  buildPtyEnvironment,
  loadLoginShellEnvironment,
} from "./terminal-pty-env.js";

export type { PtyHostHandlers, PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";
export {
  buildPtyEnvironment,
  HOST_SEARCH_PATH_ENV,
  hostSearchPath,
  hostSearchPathNow,
  localSearchPath,
  resolveLoginShell,
  resolveNvmBinDirectory,
} from "./terminal-pty-env.js";

// A rolling in-memory preview for reattaching clients. Never truncate the live terminal stream.
const REPLAY_LIMIT = 200_000;
const FORCE_KILL_GRACE_MS = 2_000;

// Keep the compile-time surface local so builds also work without the optional package.
export interface PtyProcess {
  readonly pid: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void;
  resize(cols: number, rows: number): void;
  write(data: string): void;
  kill(signal?: string): void;
}

export interface NodePty {
  spawn(command: string, args: string[], options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: NodeJS.ProcessEnv;
  }): PtyProcess;
}

const require = createRequire(import.meta.url);
let cachedNodePty: NodePty | Error | undefined;

/**
 * The Home's one node-pty loader: every PTY it starts (work terminals, CLI logins) comes from here, so on macOS the package's
 * spawn-helper is made executable before the first spawn. Throws the same readable error each time when the native module is missing.
 */
export function loadNodePty(): NodePty {
  if (cachedNodePty instanceof Error) throw cachedNodePty;
  if (cachedNodePty) return cachedNodePty;
  try {
    const nodePty: NodePty = require("node-pty");
    ensureMacosSpawnHelperExecutable();
    cachedNodePty = nodePty;
    return nodePty;
  } catch (cause) {
    cachedNodePty = new ActionError(
      "actions.unavailable",
      "Failed to load node-pty",
      { text_key: "workbench.runtime-host.error.terminal-unavailable", cause },
    );
    throw cachedNodePty;
  }
}

export function isPtyNativeAvailable(): ActionAvailability {
  try {
    loadNodePty();
    return { available: true };
  } catch (error) {
    if (!(error instanceof ActionError)) throw error;
    return { available: false, code: error.code, reason: error.message, text_key: error.text_key };
  }
}

function ensureMacosSpawnHelperExecutable(): void {
  if (process.platform !== "darwin") return;
  let ptyRoot: string;
  try {
    ptyRoot = path.dirname(require.resolve("node-pty/package.json"));
  } catch {
    return;
  }
  const helpers = [
    path.join(ptyRoot, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
    path.join(ptyRoot, "build", "Release", "spawn-helper"),
  ];
  for (const helper of helpers) {
    try {
      const stat = fs.statSync(helper);
      if (!stat.isFile()) continue;
      if ((stat.mode & 0o111) === 0) fs.chmodSync(helper, 0o755);
    } catch {
      // Prebuild vs source layouts differ; spawn will fail later if the helper is missing.
    }
  }
}

function terminatePtyProcess(session: PtyProcess): void {
  const pid = session.pid;
  if (typeof pid === "number" && pid > 1 && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGHUP");
    } catch {
      // The child may not be a process-group leader.
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      // Process may already have exited.
    }
  }
  try {
    session.kill();
  } catch {
    // Process may already have exited.
  }
}

function forceKillPtyProcess(session: PtyProcess): void {
  const pid = session.pid;
  if (typeof pid === "number" && pid > 1 && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The child may not be a process-group leader or may already have exited.
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Process may already have exited.
    }
  }
  try {
    session.kill("SIGKILL");
  } catch {
    // Process may already have exited.
  }
}

function clipReplay(value: string): string {
  const start = value.length - REPLAY_LIMIT;
  if (start <= 0) return value;
  const code = value.charCodeAt(start);
  return value.slice(code >= 0xdc00 && code <= 0xdfff ? start + 1 : start);
}

export class MolisWorkPtyHost {
  private readonly sessions = new Map<string, PtyProcess>();
  private readonly replay = new Map<string, string>();
  private readonly dying = new Map<PtyProcess, ReturnType<typeof setTimeout>>();
  private readonly goneWatchers = new Map<string, Set<() => void>>();

  /** The Host starts its terminals here, so the login shell environment is read now, in the background, before the first one opens. */
  constructor(private readonly handlers: PtyHostHandlers) {
    void loadLoginShellEnvironment();
  }

  alive(panelId: string): boolean {
    return this.sessions.has(panelId);
  }

  /**
   * `listener` is called once when this panel's running process is gone: it exited on its own or was killed. A panel with no running
   * process is gone already, so it is called at once. The returned function stops listening; calling it more than once is harmless.
   */
  whenGone(panelId: string, listener: () => void): () => void {
    if (!this.sessions.has(panelId)) {
      listener();
      return () => {};
    }
    const watchers = this.goneWatchers.get(panelId) ?? new Set<() => void>();
    watchers.add(listener);
    this.goneWatchers.set(panelId, watchers);
    return () => {
      watchers.delete(listener);
      if (watchers.size === 0 && this.goneWatchers.get(panelId) === watchers) this.goneWatchers.delete(panelId);
    };
  }

  private gone(panelId: string): void {
    const watchers = this.goneWatchers.get(panelId);
    if (!watchers) return;
    this.goneWatchers.delete(panelId);
    for (const listener of watchers) {
      try {
        listener();
      } catch {
        // One listener's failure does not keep the others from hearing it.
      }
    }
  }

  spawn(request: PtySpawnRequest): PtySpawnResult {
    const cols = Math.max(20, Math.floor(request.cols ?? 80));
    const rows = Math.max(8, Math.floor(request.rows ?? 24));
    const existing = this.sessions.get(request.panelId);
    if (existing) {
      existing.resize(cols, rows);
      return { attached: true, started: false, replay: this.replay.get(request.panelId) ?? "" };
    }
    if (request.attachOnly) return { attached: false, started: false, replay: "" };
    const commandName = request.command?.trim();
    if (!commandName) throw new ActionError("actions.input_invalid", "Terminal launch command is missing", { text_key: "workbench.runtime-host.error.command-required" });
    const cwd = request.cwd?.trim() ?? "";
    if (!cwd) throw new ActionError("actions.unavailable", "Terminal requires a project working directory", { text_key: "workbench.runtime-host.error.directory-required" });
    const env = buildPtyEnvironment(request.env ?? {});
    env.PWD = cwd;
    delete env.OLDPWD;
    const command = resolveLocalExecutable(commandName, env.PATH);
    if (!command) throw new ActionError("actions.unavailable", "Terminal command not found", { text_key: "workbench.runtime-host.error.command-missing", text_args: { command: commandName } });
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new ActionError("actions.missing", "Terminal working directory does not exist", { text_key: "workbench.runtime-host.error.directory-missing", text_args: { folder: cwd } });
    }
    const proc = loadNodePty().spawn(command, request.args ?? [], {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env,
    });
    this.replay.set(request.panelId, "");
    proc.onData((data) => {
      if (this.sessions.get(request.panelId) !== proc) return;
      this.replay.set(request.panelId, clipReplay((this.replay.get(request.panelId) ?? "") + data));
      this.handlers.onData(request.panelId, data);
    });
    proc.onExit(({ exitCode, signal }) => {
      const pendingKill = this.dying.get(proc);
      if (pendingKill !== undefined) {
        clearTimeout(pendingKill);
        this.dying.delete(proc);
      }
      if (this.sessions.get(request.panelId) !== proc) return;
      this.sessions.delete(request.panelId);
      this.replay.delete(request.panelId);
      this.gone(request.panelId);
      this.handlers.onExit(request.panelId, { exitCode: exitCode ?? -1, signal: signal ?? 0 });
    });
    this.sessions.set(request.panelId, proc);
    return { attached: false, started: true, replay: "" };
  }

  write(panelId: string, data: string): void {
    const session = this.sessions.get(panelId);
    if (!session) throw new ActionError("actions.missing", "Terminal process not found", { text_key: "workbench.runtime-host.error.terminal-gone" });
    session.write(data);
  }

  resize(panelId: string, cols: number, rows: number): void {
    const session = this.sessions.get(panelId);
    if (session) session.resize(Math.max(20, Math.floor(cols)), Math.max(8, Math.floor(rows)));
  }

  kill(panelId: string): void {
    const session = this.sessions.get(panelId);
    this.sessions.delete(panelId);
    this.replay.delete(panelId);
    if (!session) return;
    this.gone(panelId);
    terminatePtyProcess(session);
    const existingTimer = this.dying.get(session);
    if (existingTimer !== undefined) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      if (!this.dying.has(session)) return;
      this.dying.delete(session);
      forceKillPtyProcess(session);
    }, FORCE_KILL_GRACE_MS);
    timer.unref?.();
    this.dying.set(session, timer);
  }

  killAll(): void {
    for (const [session, timer] of [...this.dying.entries()]) {
      clearTimeout(timer);
      this.dying.delete(session);
      forceKillPtyProcess(session);
    }
    for (const panelId of [...this.sessions.keys()]) this.kill(panelId);
  }
}
