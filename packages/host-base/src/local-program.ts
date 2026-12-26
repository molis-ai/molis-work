import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

/**
 * A local program the Host starts, and stopping it with everything it started itself. Killing only the direct child leaves its children
 * running (Git's transport and hooks, npm's workers, a language server's helpers), and a child that still holds the output pipe keeps the
 * Host waiting for a run it has already cancelled. What the program may inherit is C-06's list (`contracts/platform/local-process`); each
 * caller picks from it, this file never builds an environment.
 */

const GROUPS = process.platform !== "win32";
const POLL_MS = 50;
const KILL_SETTLE_MS = 500;
/** How often a group whose program has ended is looked at for what that left running. */
const GROUP_LEFT_MS = 1_000;
/** How long a program has after SIGTERM before SIGKILL. */
export const PROGRAM_STOP_GRACE_MS = 2_000;

/** Dead handles whose process group is already empty: never probe or signal their recycled PID again. */
const drained = new WeakSet<ChildProcess>();
const poll = () => new Promise<void>(resolve => { setTimeout(resolve, POLL_MS).unref(); });

/** Ends a process group with this process, also when that is killed outright and has no moment to stop anything itself. */
export interface ProgramWarden { watch(group: number): boolean; forget(group: number): void }
let warden: ProgramWarden | undefined;
/** The Host says who watches, before it starts a program. One started without a warden is stopped as the Host stops, and not when it is killed. */
export function programsEndWithHost(who: ProgramWarden): void { warden = who; }

/**
 * Starts a program that stays (a language server, the Codex app server) or that its caller reads itself: the leader of a process group of its own, so stopping
 * it reaches what it started, and ended with the Host however that ends.
 */
export function startProgram<Child extends ChildProcess = ChildProcess>(program: string, argv: readonly string[], options: Omit<SpawnOptions, "shell" | "detached" | "windowsHide">): Child {
  const child = spawn(program, [...argv], { ...options, shell: false, detached: GROUPS, windowsHide: true }), group = child.pid;
  if (group !== undefined && warden?.watch(group)) {
    // Its number may belong to someone else once nothing of the group is left, which may be after the program itself.
    const over = () => { if (programRunning(child)) setTimeout(over, GROUP_LEFT_MS).unref(); else warden!.forget(group); };
    child.once("exit", over);
  }
  return child as Child;
}

/** Whether any process of the group `pid` leads is still there. */
export function processGroupRunning(pid: number): boolean {
  if (!GROUPS) return false;
  try { process.kill(-pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Signals the group `pid` leads; false when there is none. */
export function signalProcessGroup(pid: number, signal: NodeJS.Signals): boolean {
  if (!GROUPS) return false;
  try { process.kill(-pid, signal); return true; } catch { return false; }
}

/** Whether the program, or anything it started, still runs. */
export function programRunning(child: ChildProcess): boolean {
  if (drained.has(child) || child.pid === undefined) return false;
  if (child.exitCode === null && child.signalCode === null) return true;
  if (processGroupRunning(child.pid)) return true;
  drained.add(child);
  return false;
}

/** Signals the program and what it started. A program that leads no group (one the caller did not start here) is signalled alone. */
export function signalProgram(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!programRunning(child)) return;
  if (child.pid !== undefined && signalProcessGroup(child.pid, signal)) return;
  try { child.kill(signal); } catch { /* already gone */ }
}

/** SIGTERM to the program and what it started, SIGKILL to what is still there after the grace. Resolves once they are gone or killed. */
export async function endProgram(child: ChildProcess, graceMs = PROGRAM_STOP_GRACE_MS): Promise<void> {
  if (!programRunning(child)) return;
  signalProgram(child, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && programRunning(child)) await poll();
  if (programRunning(child)) {
    signalProgram(child, "SIGKILL");
    const killDeadline = Date.now() + KILL_SETTLE_MS;
    while (Date.now() < killDeadline && programRunning(child)) await poll();
  }
}

export interface ProgramRun {
  readonly program: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Written to the program's input, which is closed after it: a program that reads its input never waits for more. */
  readonly stdin?: string;
  /** Bytes of standard output and error together the Host holds in memory (L5); one more stops the run. */
  readonly output_limit: number;
  readonly signal?: AbortSignal | undefined;
  /** Omitted waits until the program ends, exceeds `output_limit` or `signal` aborts. */
  readonly timeout_ms?: number | undefined;
  /** An open file the program writes its output to instead of the Host's memory. */
  readonly stdout_fd?: number | undefined;
}
export interface ProgramResult { readonly exit_code: number; readonly stdout: Buffer; readonly stderr: Buffer }

/** Why the Host stopped a run before it ended by itself; the caller says it in its own words. */
export class ProgramStopped extends Error {
  constructor(readonly reason: "cancelled" | "timeout" | "output_limit") { super(`Program stopped: ${reason}`); }
}

/** Runs one program to its end, without a shell. A run the Host stops takes what the program started with it, then rejects. */
export function runProgram(request: ProgramRun): Promise<ProgramResult> {
  if (request.signal?.aborted) return Promise.reject(new ProgramStopped("cancelled"));
  return new Promise((resolve, reject) => {
    const child = startProgram(request.program, request.argv, { cwd: request.cwd, env: { ...request.env }, stdio: ["pipe", request.stdout_fd ?? "pipe", "pipe"] });
    let stopped: ProgramStopped | undefined;
    let stopping: Promise<void> | undefined;
    let settled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => stop("cancelled");
    const cleanup = () => {
      clearTimeout(deadline);
      request.signal?.removeEventListener("abort", onAbort);
    };
    const stop = (reason: ProgramStopped["reason"]) => {
      if (stopped) return;
      stopped = new ProgramStopped(reason);
      cleanup();
      stopping = endProgram(child);
    };
    deadline = request.timeout_ms === undefined ? undefined : setTimeout(() => stop("timeout"), request.timeout_ms);
    deadline?.unref();
    request.signal?.addEventListener("abort", onAbort, { once: true });
    if (request.signal?.aborted) onAbort();
    const settle = (done: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      done();
    };
    const out: Buffer[] = [], err: Buffer[] = [];
    let size = 0;
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > request.output_limit) stop("output_limit"); else into.push(chunk);
    };
    child.stdout?.on("data", collect(out));
    child.stderr!.on("data", collect(err));
    child.stdin!.on("error", () => undefined);
    child.on("error", error => settle(() => reject(error)));
    child.on("close", code => {
      const finish = () => {
        programRunning(child);
        settle(() => stopped ? reject(stopped) : resolve({ exit_code: code ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(err) }));
      };
      if (stopping) void stopping.finally(finish);
      else finish();
    });
    child.stdin!.end(request.stdin ?? "");
  });
}
