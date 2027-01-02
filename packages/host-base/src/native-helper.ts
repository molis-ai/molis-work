import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { type ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { eachListener } from "./host-log.js";
import { secretMatches } from "./web-sessions.js";

/** What one helper says about itself while the connection is used; each service gives its own codes and words. */
export interface NativeHelperFailures {
  closed(): ActionError;
  startTimedOut(): ActionError;
  /** Left out when only the person starts the helper: nothing goes round by itself, and pressing again is never refused. */
  restartingTooOften?(): ActionError;
  /** The helper went away while a request was waiting: what it did is not known. */
  exitedDuringRequest(): ActionError;
  /** There is no connection to send on: nothing was sent. */
  notRunning(): ActionError;
  requestTimedOut(): ActionError;
  /** The helper answered with an error; `code` is absent when it named none. Raw helper prose (`message`) is never forwarded. */
  refused(answer: { readonly code?: string; readonly partial?: boolean; readonly detail?: Readonly<Record<string, unknown>> }): ActionError;
}

export interface NativeHelperOptions {
  /** The built helper application; null when this install has none. */
  readonly appPath: string | null;
  /** Names the socket's private folder and the log lines, e.g. `computer`. */
  readonly name: string;
  readonly failures: NativeHelperFailures;
  /** Why the helper cannot be used at all on this install, asked before anything is started; null when it may be started. */
  readonly unsupported: () => ActionError | null;
  /** Arguments of this helper's own, after the socket and the token. */
  readonly arguments?: () => readonly string[];
  /** Host variables this helper may be given besides the person's own environment (S-103). */
  readonly environment?: () => Readonly<Record<string, string>>;
  /** Starts the helper. Defaults to LaunchServices (`open -n -g`); tests start a stand-in that speaks the same lines. */
  readonly launch?: (appPath: string, args: readonly string[]) => void;
  readonly startTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
}

export type NativeHelperClosed = { readonly event: "closed"; readonly unexpected: boolean };

const MAX_RESTARTS_PER_MINUTE = 3;

/**
 * The connection to one macOS helper application of this product. The Host opens a Unix socket only this user can reach, launches the
 * helper through LaunchServices so macOS attributes its permissions to the helper itself, lets in only the process that knows the
 * token of this start, and speaks JSON lines with it. The helper exits when the socket closes; one that crashed is started again on
 * the next use, at most a few times a minute when the platform or an AI asks; a start the person asked for is not counted.
 *
 * `Status` is what the helper reports in its hello and its `status` events, `Event` the lines it sends without being asked.
 */
export class NativeHelperConnection<Status, Event extends { readonly event: string }> {
  private server: net.Server | null = null;
  private socket: net.Socket | null = null;
  private readonly pending = new Set<net.Socket>();
  private hello: { resolve(status: Status): void; reject(error: Error): void } | null = null;
  private socketPath = "";
  private token = "";
  private starting: Promise<Status> | null = null;
  private last: Status | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readonly listeners = new Set<(event: Event | NativeHelperClosed) => void>();
  private readonly restarts: number[] = [];
  private closed = false;
  private problemCode: string | null = null;
  private epoch = 0;

  constructor(private readonly helper: NativeHelperOptions) {}

  get generation(): number { return this.epoch; }

  get ready(): boolean { return this.socket !== null && !this.socket.destroyed; }

  /** Why the helper is not usable at all on this install, before anything is started; null when it may be started. */
  unsupported(): ActionError | null { return this.helper.unsupported(); }

  /** The last status the helper reported; null before it first started. */
  status(): Status | null { return this.last; }

  /** The code of what last kept the helper from being used; null while it is fine. */
  problem(): string | null { return this.problemCode; }

  on(listener: (event: Event | NativeHelperClosed) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Starts the helper when it is not running and waits for it to say hello. */
  async ensure(asked?: { readonly by_person: true }): Promise<Status> {
    if (this.closed) throw this.helper.failures.closed();
    if (this.ready && this.last) return this.last;
    if (this.starting) return this.starting;
    const unsupported = this.unsupported();
    if (unsupported) throw this.noted(unsupported);
    const { restartingTooOften } = this.helper.failures, now = Date.now();
    while (this.restarts.length && now - this.restarts[0]! > 60_000) this.restarts.shift();
    if (restartingTooOften && !asked) {
      if (this.restarts.length >= MAX_RESTARTS_PER_MINUTE) throw this.noted(restartingTooOften());
      this.restarts.push(now);
    }
    this.starting = this.start().finally(() => { this.starting = null; });
    return this.starting;
  }

  private noted(error: ActionError): ActionError { this.problemCode = error.code; return error; }

  private async start(): Promise<Status> {
    await this.listen();
    if (this.closed) throw this.helper.failures.closed();
    this.token = randomBytes(24).toString("hex");
    const args = ["--socket", this.socketPath, "--token", this.token, ...(this.helper.arguments?.() ?? [])];
    const launch = this.helper.launch ?? ((appPath: string, launchArgs: readonly string[]) => {
      // LaunchServices, not a child process: the helper must be its own responsible process. `open` itself gets the person's
      // environment without the Host's own variables (S-103), and only what this helper declared besides.
      const child = spawn("/usr/bin/open", ["-n", "-g", appPath, "--args", ...launchArgs],
        { stdio: "ignore", env: { ...hostChildEnvironment(process.env), ...this.helper.environment?.() } });
      child.on("error", () => undefined);
      child.unref();
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      const status = await new Promise<Status>((resolve, reject) => {
        this.hello = { resolve, reject };
        timer = setTimeout(() => reject(this.noted(this.helper.failures.startTimedOut())), this.helper.startTimeoutMs ?? 15_000);
        launch(this.helper.appPath!, args);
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
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `molis-${this.helper.name}-`));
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
          if (message.event !== "hello" || !secretMatches(this.token, message.token)) { socket.destroy(); return; }
          trusted = true; this.epoch++;
          this.socket = socket;
          this.last = message.status as Status;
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
      const exited = this.helper.failures.exitedDuringRequest();
      this.rejectOutstanding();
      if (!this.closed) this.problemCode = exited.code;
      this.emit({ event: "closed", unexpected: !this.closed });
    });
    socket.on("error", () => undefined);
  }

  private rejectOutstanding(): void {
    for (const entry of this.waiting.values()) {
      clearTimeout(entry.timer);
      entry.reject(this.helper.failures.exitedDuringRequest());
    }
    this.waiting.clear();
  }

  private receive(message: Record<string, unknown>): void {
    if (typeof message.event === "string") {
      // The helper is this Home's own process; its event lines match the union it declares. Read through `unknown`.
      const event: unknown = message;
      if (message.event === "status") this.last = event as Status;
      this.emit(event as Event);
      return;
    }
    const id = typeof message.id === "number" ? message.id : -1;
    const entry = this.waiting.get(id);
    if (!entry) return;
    this.waiting.delete(id);
    clearTimeout(entry.timer);
    if (message.ok === true) entry.resolve(message.result);
    else {
      const rawError = (message.error && typeof message.error === "object" && !Array.isArray(message.error) ? message.error : {}) as {
        code?: unknown;
        partial?: unknown;
        detail?: unknown;
      };
      const detail = rawError.detail && typeof rawError.detail === "object" && !Array.isArray(rawError.detail)
        ? rawError.detail as Readonly<Record<string, unknown>>
        : undefined;
      entry.reject(this.helper.failures.refused({
        ...(typeof rawError.code === "string" ? { code: rawError.code } : {}),
        ...(typeof rawError.partial === "boolean" ? { partial: rawError.partial } : {}),
        ...(detail ? { detail } : {}),
      }));
    }
  }

  private emit(event: Event | NativeHelperClosed): void {
    eachListener(this.helper.name, "helper_events", this.listeners, listener => listener(event));
  }

  /** One request; the original caller's optional synchronous fence runs after ensure, before any request is registered or sent. */
  async call<T>(op: string, params: Record<string, unknown> = {}, timeoutMs?: number, assertCurrent?: () => void, onDispatch?: () => void): Promise<T> {
    await this.ensure();
    requireSynchronous(assertCurrent?.());
    const socket = this.socket;
    if (!socket) throw this.helper.failures.notRunning();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(this.helper.failures.requestTimedOut());
      }, timeoutMs ?? this.helper.requestTimeoutMs ?? 20_000);
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        const frame = `${JSON.stringify({ id, op, params })}\n`;
        requireSynchronous(assertCurrent?.());
        if (this.socket !== socket || socket.destroyed) throw this.helper.failures.notRunning();
        requireSynchronous(onDispatch?.());
        socket.write(frame);
      } catch (error) { clearTimeout(timer); this.waiting.delete(id); reject(error); }
    });
  }

  /** Stops the helper (it exits when its socket closes) and removes the socket. */
  async close(): Promise<void> {
    this.closed = true;
    this.hello?.reject(this.helper.failures.closed());
    this.socket?.destroy();
    this.socket = null;
    this.rejectOutstanding();
    await this.starting?.catch(() => undefined);
    await new Promise<void>(resolve => this.server ? this.server.close(() => resolve()) : resolve());
    this.server = null;
    if (this.socketPath) fs.rmSync(path.dirname(this.socketPath), { recursive: true, force: true });
  }
}
