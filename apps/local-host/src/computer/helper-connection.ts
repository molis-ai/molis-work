import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { type ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { defaultSelfPids } from "./app-tiers.js";
import { computerErrors, helperFailure, markHelper } from "./computer-errors.js";
import { eachListener } from "@molis-ai/molis-work-host-base";

/**
 * The connection to the macOS computer helper (specs/computer-use D09): local-host opens a Unix socket only this user can
 * reach, launches the helper through LaunchServices so macOS attributes its permissions to the helper itself, and
 * speaks JSON lines with it. The helper exits when the socket closes; a helper that crashed is started again on the
 * next use, at most a few times a minute.
 */
export type HelperPermission = "accessibility" | "screen_recording" | "input_monitoring";

interface HelperPresence {
  readonly locked: boolean;
  readonly screensaver: boolean;
  readonly displays_asleep: boolean;
  readonly on_console: boolean;
  readonly idle_seconds: number;
}

export interface HelperStatus {
  readonly version: string;
  readonly pid: number;
  readonly bundle_id: string;
  readonly permissions: Readonly<Record<HelperPermission, boolean>>;
  readonly presence: HelperPresence;
  readonly watching: boolean;
  /** When the helper last posted an input event, in seconds since 1970 (0 when never). */
  readonly last_synthetic: number;
}

export type HelperEvent =
  | ({ readonly event: "status" } & HelperStatus)
  | { readonly event: "input"; readonly kind: "move" | "click" | "scroll" | "key"; readonly at: number; readonly point: readonly [number, number]; readonly front_pid: number }
  | { readonly event: "front"; readonly pid: number; readonly bundle_id: string }
  | { readonly event: "app_exit"; readonly pid: number; readonly bundle_id: string }
  | { readonly event: "watch_failed" }
  | { readonly event: "closed"; readonly unexpected: boolean };

/** Why the helper cannot be used right now, in a code the driver turns into Prologue's `driver-unavailable`. */
type HelperProblem = "computer.unsupported" | "computer.missing" | "computer.start_failed" | "computer.crashed" | "computer.restarting_too_often";

interface HelperConnectionOptions {
  /** The built `Molis Work Computer Helper.app`; null when this install has none. */
  readonly appPath: string | null;
  /** Starts the helper. Defaults to LaunchServices (`open -n -g`); tests start a stand-in that speaks the same lines. */
  readonly launch?: (appPath: string, args: readonly string[]) => void;
  readonly startTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  /** macOS major version check; the helper needs macOS 14. Defaults to this machine's. */
  readonly platform?: { readonly os: NodeJS.Platform; readonly darwinMajor: number };
}

const MAX_RESTARTS_PER_MINUTE = 3;

function darwinMajor(): number { return Number(os.release().split(".")[0]) || 0; }


export class HelperConnection {
  private server: net.Server | null = null;
  private socket: net.Socket | null = null;
  private readonly pending = new Set<net.Socket>();
  private hello: { resolve(status: HelperStatus): void; reject(error: Error): void } | null = null;
  private socketPath = "";
  private token = "";
  private starting: Promise<HelperStatus> | null = null;
  private last: HelperStatus | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readonly listeners = new Set<(event: HelperEvent) => void>();
  private readonly restarts: number[] = [];
  private closed = false;
  private problemCode: HelperProblem | null = null;
  private epoch = 0;
  get generation(): number { return this.epoch; }

  constructor(private readonly options: HelperConnectionOptions) {}

  /** Why the helper is not usable at all on this install, before anything is started; null when it may be started. */
  unsupported(): ActionError | null {
    const platform = this.options.platform ?? { os: process.platform, darwinMajor: darwinMajor() };
    if (platform.os !== "darwin") return computerErrors.unsupported("Computer control requires macOS 14 or newer", { key: "workbench.side-panel-computer.using-computer-needs-mac-os-14-later" });
    // Darwin 23 is macOS 14, the first with the screenshot interface the helper uses (D11).
    if (platform.darwinMajor < 23) return computerErrors.unsupported("Computer control requires macOS 14 or newer", { key: "workbench.side-panel-computer.using-computer-needs-mac-os-14-later" });
    if (!this.options.appPath || !fs.existsSync(this.options.appPath)) return computerErrors.missing("Computer helper missing", { key: "workbench.computer.error.helper-missing" });
    return null;
  }

  get ready(): boolean { return this.socket !== null && !this.socket.destroyed; }

  /** The last status the helper reported; null before it first started. */
  status(): HelperStatus | null { return this.last; }

  problem(): HelperProblem | null { return this.problemCode; }

  on(listener: (event: HelperEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Starts the helper when it is not running and waits for it to say hello. */
  async ensure(): Promise<HelperStatus> {
    if (this.closed) throw markHelper(computerErrors.closed("Computer helper closed", { key: "common.error.unavailable" }));
    if (this.ready && this.last) return this.last;
    if (this.starting) return this.starting;
    const unsupported = this.unsupported();
    if (unsupported) { this.problemCode = unsupported.code as HelperProblem; throw markHelper(unsupported); }
    const now = Date.now();
    while (this.restarts.length && now - this.restarts[0]! > 60_000) this.restarts.shift();
    if (this.restarts.length >= MAX_RESTARTS_PER_MINUTE) {
      const error = computerErrors.restarting_too_often("Computer helper restart limit reached", { key: "workbench.computer.error.helper-restarts" });
      this.problemCode = "computer.restarting_too_often";
      throw markHelper(error);
    }
    this.restarts.push(now);
    this.starting = this.start().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async start(): Promise<HelperStatus> {
    await this.listen();
    if (this.closed) throw markHelper(computerErrors.closed("Computer helper closed", { key: "common.error.unavailable" }));
    this.token = randomBytes(24).toString("hex");
    const selfPids = defaultSelfPids();
    const args = ["--socket", this.socketPath, "--token", this.token, ...(selfPids.length ? ["--self-pids", selfPids.join(",")] : [])];
    const launch = this.options.launch ?? ((appPath: string, launchArgs: readonly string[]) => {
      // LaunchServices, not a child process: the helper must be its own responsible process (D09). `open` itself gets the person's
      // environment without the Host's own variables (S-103), forwarding only validated Molis Work self-PID markers (C-07).
      const env: NodeJS.ProcessEnv = { ...hostChildEnvironment(process.env) };
      for (const key of ["MOLIS_WORK_DESKTOP_PID", "MOLIS_WORK_SELF_PIDS"] as const) {
        const raw = process.env[key]?.trim();
        if (raw && /^[0-9,\s;]+$/u.test(raw)) env[key] = raw;
      }
      const child = spawn("/usr/bin/open", ["-n", "-g", appPath, "--args", ...launchArgs], { stdio: "ignore", env });
      child.on("error", () => undefined);
      child.unref();
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      const status = await new Promise<HelperStatus>((resolve, reject) => {
        this.hello = { resolve, reject };
        timer = setTimeout(() => {
          this.problemCode = "computer.start_failed";
          reject(markHelper(computerErrors.start_failed("Computer helper startup timed out", { key: "workbench.computer.error.helper-start" })));
        }, this.options.startTimeoutMs ?? 15_000);
        launch(this.options.appPath!, args);
      });
      this.problemCode = null;
      return status;
    } finally {
      clearTimeout(timer);
      this.hello = null;
      for (const socket of this.pending) socket.destroy();
      this.pending.clear();
    }
  }

  private async listen(): Promise<void> {
    if (this.server) return;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "molis-computer-"));
    try {
      fs.chmodSync(directory, 0o700);
      const socketPath = path.join(directory, "helper.sock");
      const server = net.createServer(socket => this.accept(socket));
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, () => { server.off("error", reject); resolve(); });
      });
      this.socketPath = socketPath;
      this.server = server;
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }

  private accept(socket: net.Socket): void {
    // One helper at a time, and only the one that knows the token gets past its first line.
    if (this.closed || !this.hello || this.ready) { socket.destroy(); return; }
    this.pending.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    let trusted = false;
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message: Record<string, unknown>;
        try { message = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        if (!trusted) {
          if (this.closed || !this.hello || !this.pending.delete(socket)) { socket.destroy(); return; }
          const token = typeof message.token === "string" ? Buffer.from(message.token) : Buffer.alloc(0);
          const expected = Buffer.from(this.token);
          if (message.event !== "hello" || token.length !== expected.length || !timingSafeEqual(token, expected)) { socket.destroy(); return; }
          trusted = true; this.epoch++;
          this.socket = socket;
          this.last = message.status as HelperStatus;
          this.hello.resolve(this.last);
          this.hello = null;
          continue;
        }
        this.receive(message);
      }
    });
    socket.on("close", () => {
      this.pending.delete(socket);
      if (this.socket !== socket) return;
      this.socket = null;
      this.rejectOutstanding();
      if (!this.closed) this.problemCode = "computer.crashed";
      this.emit({ event: "closed", unexpected: !this.closed });
    });
    socket.on("error", () => undefined);
  }

  private rejectOutstanding(): void {
    for (const entry of this.waiting.values()) {
      clearTimeout(entry.timer);
      entry.reject(markHelper(computerErrors.crashed("Computer helper exited during a step", { key: "workbench.computer.error.check-result" })));
    }
    this.waiting.clear();
  }

  private receive(message: Record<string, unknown>): void {
    if (typeof message.event === "string") {
      // The helper is this Home's own process; its event lines match the union it declares. Read through `unknown`.
      const event: unknown = message;
      if (message.event === "status") this.last = event as HelperStatus;
      this.emit(event as HelperEvent);
      return;
    }
    const id = typeof message.id === "number" ? message.id : -1;
    const entry = this.waiting.get(id);
    if (!entry) return;
    this.waiting.delete(id);
    clearTimeout(entry.timer);
    if (message.ok === true) entry.resolve(message.result);
    else {
      const error = (message.error ?? {}) as { code?: string; message?: string; partial?: boolean };
      entry.reject(error.code ? helperFailure(error.code, "Computer helper request failed", error.partial)
        : markHelper(computerErrors.failed("Computer helper request failed", { key: "common.error.internal" })));
    }
  }

  private emit(event: HelperEvent): void {
    eachListener("computer", "helper_events", this.listeners, listener => listener(event));
  }

  /** One request; the original caller's optional synchronous fence runs after ensure, before any request is registered or sent. */
  async call<T>(op: string, params: Record<string, unknown> = {}, timeoutMs?: number, assertCurrent?: () => void, onDispatch?: () => void): Promise<T> {
    await this.ensure();
    requireSynchronous(assertCurrent?.());
    const socket = this.socket;
    if (!socket) throw markHelper(computerErrors.crashed("Computer helper is not running", { key: "common.error.unavailable" }));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(markHelper(computerErrors.timeout("Computer helper response timed out", { key: "workbench.computer.error.check-result" })));
      }, timeoutMs ?? this.options.requestTimeoutMs ?? 20_000);
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        const frame = `${JSON.stringify({ id, op, params })}\n`;
        requireSynchronous(assertCurrent?.());
        if (this.socket !== socket || socket.destroyed) throw markHelper(computerErrors.crashed("Computer helper connection lost", { key: "common.error.unavailable" }));
        requireSynchronous(onDispatch?.());
        socket.write(frame);
      } catch (error) { clearTimeout(timer); this.waiting.delete(id); reject(error); }
    });
  }

  /** Stops the helper (it exits when its socket closes) and removes the socket. */
  async close(): Promise<void> {
    this.closed = true;
    this.hello?.reject(markHelper(computerErrors.closed("Computer helper closed", { key: "common.error.unavailable" })));
    this.socket?.destroy();
    this.socket = null;
    this.rejectOutstanding();
    await this.starting?.catch(() => undefined);
    await new Promise<void>(resolve => this.server ? this.server.close(() => resolve()) : resolve());
    this.server = null;
    if (this.socketPath) fs.rmSync(path.dirname(this.socketPath), { recursive: true, force: true });
  }
}
