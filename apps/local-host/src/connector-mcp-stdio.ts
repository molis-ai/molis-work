import { spawn, type ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { getDefaultEnvironment, type StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { inheritableEnvironment, isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";
import { LOCAL_SEARCH_PATH_SYNTAX } from "@molis-ai/molis-work-service-runtime-host";
import { forgetMcpProcessGroup, rememberMcpProcessGroup } from "./connector-mcp-process-groups.js";

const GRACE_MS = 2_000;

/** A declared variable on C-06's block list, named so the person knows which one to take out and why. */
export const startupCodeVariableRefused = (name: string) => connectorErrors["connector.mcp.configuration"](
  `环境变量 ${name} 会让程序启动时执行别处的代码或读取别处的设置，本机程序不能带着它启动；请去掉这个变量后重新准备接入`, { variable: name },
  { key: "workbench.settings-connector-local.error.startup-code-variable", args: { name } });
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
 * A local MCP program over stdio, started as the SDK's `StdioClientTransport` starts it (its small default set of inherited variables, no
 * shell), except that the inherited `PATH` keeps only absolute entries, a declared variable on C-06's block list is refused before
 * anything starts (every stdio MCP server, the person's own and the declared ones, starts here), and on POSIX it runs as a process group
 * of its own and closing ends the whole group: a launcher (`npx`, `uvx`) and the server it started end together, not only the direct child (C-09). Closing ends stdin first, then sends SIGTERM and, if any of the group is left, SIGKILL,
 * 2 seconds apart. Given the Home, the group is written in this Host's ledger file in the Home while it runs, so the Host that next takes
 * the Home's lock ends it if this one crashes before closing it (`endLeftoverMcpProcessGroups`). The program's stderr is a stream from the start, so a caller can drain it before connecting.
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
  /** The ledger row being written for the started group: closing waits for it, so the row is never written after it was taken out. */
  private recorded: Promise<void> = Promise.resolve();

  /** `home`: the Home whose ledger records the group while it runs (POSIX). */
  constructor(private readonly parameters: StdioServerParameters, private readonly home?: string) {}

  /** The direct child's pid (the group's id on POSIX), once started. */
  get pid(): number | null { return this.started?.pid ?? null; }

  start(): Promise<void> {
    if (this.started) throw new Error("MCP stdio transport already started");
    const declared = Object.keys(this.parameters.env ?? {}).find(isStartupCodeVariable);
    if (declared) return Promise.reject(startupCodeVariableRefused(declared));
    return new Promise((resolve, reject) => {
      const child = spawn(this.parameters.command, this.parameters.args ?? [], { env: { ...inheritableEnvironment(getDefaultEnvironment(), LOCAL_SEARCH_PATH_SYNTAX), ...this.parameters.env },
        cwd: this.parameters.cwd, stdio: ["pipe", "pipe", "pipe"], shell: false, detached: groups, windowsHide: true });
      this.child = child;
      this.started = child;
      child.on("error", error => {
        reject(error);
        this.onerror?.(error);
      });
      child.on("spawn", () => {
        if (groups && this.home && child.pid !== undefined)
          this.recorded = rememberMcpProcessGroup(this.home, { pid: child.pid, command: this.parameters.command, args: [...this.parameters.args ?? []] });
        resolve();
      });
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
    try { await this.end(child, pid); }
    finally { if (groups && this.home) { await this.recorded; await forgetMcpProcessGroup(this.home, pid); } }
  }

  private async end(child: ChildProcess, pid: number): Promise<void> {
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
