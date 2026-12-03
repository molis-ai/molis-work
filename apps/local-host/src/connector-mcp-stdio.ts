import { spawn, type ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { getDefaultEnvironment, type StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

const GRACE_MS = 2_000;
const groups = process.platform !== "win32";
const pause = () => new Promise<void>(resolve => setTimeout(resolve, GRACE_MS).unref());

/** Whether the program is still there: on POSIX any process of its group (a launcher's child outlives it), on Windows the child itself. */
function running(child: ChildProcess, pid: number): boolean {
  if (!groups) return child.exitCode === null && child.signalCode === null;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
function signal(child: ChildProcess, pid: number, name: NodeJS.Signals): void {
  try { if (groups) process.kill(-pid, name); else child.kill(name); } catch { /* already gone */ }
}

/**
 * A local MCP program over stdio, started as the SDK's `StdioClientTransport` starts it (the same inherited variables, no shell), except
 * that on POSIX it runs as a process group of its own and closing ends the whole group: a launcher (`npx`, `uvx`) and the server it started
 * end together, not only the direct child (C-09). Closing ends stdin first, then sends SIGTERM and, if any of the group is left, SIGKILL,
 * 2 seconds apart. The program's stderr is a stream from the start, so a caller can drain it before connecting.
 */
export class McpProcessGroupTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  readonly stderr = new PassThrough();
  /** The direct child while it runs: what messages are written to. */
  private child?: ChildProcess;
  /**
   * The child this transport started, until `close`: kept after the child itself exits, because on POSIX what it started may still run in
   * its group and closing must still end them.
   */
  private started?: ChildProcess;
  private readonly buffer = new ReadBuffer();

  constructor(private readonly parameters: StdioServerParameters) {}

  /** The direct child's pid (the group's id on POSIX), once started. */
  get pid(): number | null { return this.started?.pid ?? null; }

  start(): Promise<void> {
    if (this.started) throw new Error("MCP stdio transport already started");
    return new Promise((resolve, reject) => {
      const child = spawn(this.parameters.command, this.parameters.args ?? [], { env: { ...getDefaultEnvironment(), ...this.parameters.env },
        cwd: this.parameters.cwd, stdio: ["pipe", "pipe", "pipe"], shell: false, detached: groups, windowsHide: true });
      this.child = child;
      this.started = child;
      child.on("error", error => {
        reject(error);
        this.onerror?.(error);
      });
      child.on("spawn", () => resolve());
      child.on("close", () => {
        if (this.child === child) this.child = undefined;
        this.onclose?.();
      });
      child.stdin?.on("error", error => this.onerror?.(error));
      child.stdout?.on("error", error => this.onerror?.(error));
      child.stdout?.on("data", (chunk: Buffer) => {
        this.buffer.append(chunk);
        for (;;) {
          let message: JSONRPCMessage | null;
          try {
            message = this.buffer.readMessage();
          } catch (error) {
            this.onerror?.(error as Error);
            continue; // That line is dropped.
          }
          if (!message) break;
          this.onmessage?.(message);
        }
      });
      child.stderr?.pipe(this.stderr);
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin) return Promise.reject(new Error("Not connected"));
    return new Promise(resolve => { if (stdin.write(serializeMessage(message))) resolve(); else stdin.once("drain", () => resolve()); });
  }

  async close(): Promise<void> {
    const child = this.started;
    this.child = undefined;
    this.started = undefined;
    this.buffer.clear();
    const pid = child?.pid;
    if (!child || pid === undefined) return;
    const gone = () => child.exitCode !== null || child.signalCode !== null;
    const exited = gone() ? Promise.resolve() : new Promise<void>(resolve => child.once("exit", () => resolve()));
    const settle = () => Promise.race([exited, pause()]);
    try { child.stdin?.end(); } catch { /* already closed */ }
    await settle();
    if (!running(child, pid)) return;
    // A child already gone leaves only what it started: they get the same grace.
    const left = gone();
    signal(child, pid, "SIGTERM");
    await (left ? pause() : settle());
    if (running(child, pid)) signal(child, pid, "SIGKILL");
  }
}
