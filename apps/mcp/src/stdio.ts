import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

// R8: how many requests may be unanswered at once, and how many replies may wait for a client that does not read them, so an unpaced client
// cannot grow memory without limit.
const MAX_PENDING_REQUESTS = 32;
/** JSON-RPC's range for errors of the server's own. */
const TOO_MANY_REQUESTS = -32000;
// Includes the launcher handshake and the resident's existing 20-second cold start budget.
const MCP_VALIDATION_TIMEOUT_MS = 30_000;
// R8: keep only the tail of child stderr so a noisy launcher cannot exhaust memory during validation.
const MAX_LAUNCHER_STDERR_BYTES = 4096;

/** Host-owned installation probe; never a model-selected project connection. */
export interface McpLauncherValidationContext {
  runtime_id: string;
  launcher_path: string;
  home_directory: string;
  plan_id: string;
  onProtocolError?(step: "initialize" | "tools/list", code: number): void;
  onStderr?(output: string): void;
}

/**
 * The stdio transport: every request goes to `handleMessage` as it arrives and is answered when it is done, in whatever order that is. What
 * may not run side by side is decided where it is known: the Host orders the work of a project, `LocalMcpServer` the use of its connection.
 */
export async function serveMcpStdio(options: {
  handleMessage(message: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown> | null>;
  onToolsChanged?(notify: () => void): (() => void) | void;
  input?: Readable;
  output?: Writable;
  signal?: AbortSignal;
}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const lines = createInterface({ input, crlfDelay: Infinity });
  /** `counted` while the request takes one of the places. */
  type Running = { message: Record<string, unknown>; controller: AbortController; counted: boolean };
  const running = new Set<Running>();
  let ended = false;
  let initialized = false;
  let unwritten = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let unsubscribeToolsChanged: (() => void) | void;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      unsubscribeToolsChanged?.();
      unsubscribeToolsChanged = undefined;
      options.signal?.removeEventListener("abort", onAbort);
      lines.removeListener("line", onLine);
      lines.removeListener("close", onClose);
      lines.removeListener("error", fail);
      output.removeListener("error", fail);
      lines.close();
    };
    /** Nothing new starts, and what runs is cancelled; the service ends once the last of it has let go. */
    const stop = (reason: string) => {
      ended = true;
      for (const request of running) request.controller.abort(new Error(reason));
      if (!running.size) { cleanup(); resolve(); }
    };
    const fail = (error: unknown) => {
      ended = true;
      for (const request of running) request.controller.abort(new Error("MCP transport failed"));
      cleanup();
      reject(error);
    };
    const onClose = () => stop("MCP input closed");
    const onAbort = () => stop("MCP server shutting down");
    // One line at a time, each written whole: replies finish in any order and a notification may come between them.
    const write = (message: Record<string, unknown>) => {
      if (++unwritten > MAX_PENDING_REQUESTS && !ended) lines.pause();
      const next = writeChain.then(() => new Promise<void>((done, failed) => {
        if (ended) { done(); return; }
        output.write(JSON.stringify(message) + "\n", error => error ? failed(error) : done());
      })).finally(() => { if (--unwritten === MAX_PENDING_REQUESTS && !ended) lines.resume(); });
      writeChain = next.catch(() => {});
      return next;
    };
    /** A line that belongs to no running request: a refusal of the protocol's own, or a notification. */
    const say = (message: Record<string, unknown>) => {
      void write(message).catch(error => { if (!ended) fail(error); });
    };
    const refuse = (id: unknown, code: number, message: string) => say({ jsonrpc: "2.0", id, error: { code, message } });
    unsubscribeToolsChanged = options.onToolsChanged?.(() => {
      if (!ended && initialized) say({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    });
    async function serve(request: Running) {
      const { message, controller } = request;
      try {
        // Started once what the client sent with it has been read: a cancellation or the end of the input behind it still stops it unstarted.
        await new Promise<void>(next => { setImmediate(next); });
        if (controller.signal.aborted) return;
        const response = await options.handleMessage(message, controller.signal);
        // Its place is free before its reply is on the way, so a client that answers the reply with the next request never finds it taken.
        request.counted = false;
        if (controller.signal.aborted || !response || !Object.hasOwn(message, "id")) return;
        await write(response);
        if (message.method === "initialize" && !("error" in response)) initialized = true;
      } catch (error) {
        if (!controller.signal.aborted) fail(error);
      } finally {
        running.delete(request);
        if (ended && !running.size) { cleanup(); resolve(); }
      }
    }
    function onLine(line: string) {
      if (ended || !line.trim()) return;
      let parsed: unknown;
      try { parsed = JSON.parse(line); }
      catch { refuse(null, -32700, "Parse error"); return; }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
        || !("jsonrpc" in parsed) || parsed.jsonrpc !== "2.0" || !("method" in parsed) || typeof parsed.method !== "string"
        || ("id" in parsed && typeof parsed.id !== "string" && typeof parsed.id !== "number")) {
        refuse(null, -32600, "Invalid request");
        return;
      }
      const message = parsed as Record<string, unknown>, method = parsed.method, notification = !Object.hasOwn(message, "id");
      if (notification && !method.startsWith("notifications/")) return;
      if (notification && method === "notifications/cancelled") {
        const params = message.params;
        const id = params && typeof params === "object" && "requestId" in params ? params.requestId : undefined;
        if (typeof id === "string" || typeof id === "number") {
          for (const request of running) if (request.message.id === id) request.controller.abort(new Error("MCP request cancelled"));
        }
        return;
      }
      // What only this process answers is done as soon as it starts, so it neither waits for a place nor takes one.
      const counted = !notification && method !== "ping" && method !== "initialize";
      if (counted && [...running].filter(request => request.counted).length >= MAX_PENDING_REQUESTS) {
        refuse(message.id, TOO_MANY_REQUESTS, `Too many requests in progress (${MAX_PENDING_REQUESTS}). This one was not started; send it again after one of them is answered.`);
        return;
      }
      const request: Running = { message, controller: new AbortController(), counted };
      running.add(request);
      void serve(request);
    }
    lines.on("line", onLine);
    lines.once("close", onClose);
    // readline forwards input errors on its own interface before other input listeners run.
    lines.once("error", fail);
    output.once("error", fail);
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function validateMolisWorkMcpLauncher(context: McpLauncherValidationContext): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(context.launcher_path, [], {
      env: {
        ...process.env,
        MOLIS_WORK_HOME: context.home_directory,
        MOLIS_WORK_MCP_AUDIENCE: "runtime",
        MOLIS_WORK_RUNTIME_ID: context.runtime_id,
        MOLIS_WORK_WORK_CONTEXT_ID: `integration-validation-${context.plan_id}`,
        MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let settled = false;
    let failed = false;
    let buffer = "";
    let stderr = "";
    let expected = 1;
    const finish = (valid: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (!valid && stderr.trim().length > 0) context.onStderr?.(stderr.trim());
      resolve(valid);
    };
    const timer = setTimeout(() => finish(false), MCP_VALIDATION_TIMEOUT_MS);
    child.on("error", () => finish(false));
    // Wait for stdio streams to close so stderr emitted just before exit is delivered to onStderr.
    child.on("close", () => finish(false));
    // CI-MCP-PIPE-01: a launcher can close its input before replying; pipe errors are asynchronous and outlive a pending write.
    // Mark failed and kill the child so close finishes with drained stderr instead of racing ahead of stderr data.
    child.stdin.on("error", () => {
      failed = true;
      if (!settled) child.kill();
    });
    // Streams can split a character across chunks. Decode incrementally and keep only whole characters in the byte budget.
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
      if (Buffer.byteLength(stderr) <= MAX_LAUNCHER_STDERR_BYTES) return;
      const tail = Buffer.from(stderr).subarray(-MAX_LAUNCHER_STDERR_BYTES);
      let start = 0;
      while ((tail[start]! & 0xc0) === 0x80) start++;
      stderr = tail.toString("utf8", start);
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (settled || failed) return;
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines.filter(Boolean)) {
        if (settled) break;
        try {
          const message = JSON.parse(line) as { id?: number; result?: { tools?: unknown[] }; error?: { code: number } };
          if (message.id !== expected) continue;
          if (message.error || !message.result || typeof message.result !== "object") {
            finish(false);
            if (Number.isInteger(message.error?.code)) context.onProtocolError?.(expected === 1 ? "initialize" : "tools/list", message.error!.code);
            break;
          }
          if (expected === 1) {
            expected = 2;
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
          } else {
            finish(Array.isArray(message.result.tools));
          }
        } catch {
          finish(false);
        }
      }
    });
    child.stdin.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "molis-work-validator", version: "1" } },
    })}\n`);
  });
}
