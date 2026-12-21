import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

// R8: bound queued JSON-RPC requests awaiting serial dispatch so an unpaced client cannot grow memory without limit.
const MAX_PENDING_REQUESTS = 32;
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

/** Serial dispatch with live EOF/cancellation observation while a request is awaiting IO. */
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
  type Pending = { message: Record<string, unknown>; controller: AbortController; wireError?: Record<string, unknown> };
  const queue: Pending[] = [];
  let active: Pending | undefined;
  let running = false;
  let ended = false;
  let initialized = false;
  let writeChain: Promise<void> = Promise.resolve();
  let unsubscribeToolsChanged: (() => void) | void;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      unsubscribeToolsChanged?.();
      unsubscribeToolsChanged = undefined;
      options.signal?.removeEventListener("abort", onAbort);
      lines.removeListener("line", onLine);
      lines.removeListener("close", onClose);
      input.removeListener("error", fail);
      output.removeListener("error", fail);
      lines.close();
    };
    const stop = (reason = "MCP input closed") => {
      ended = true;
      active?.controller.abort(new Error(reason));
      queue.length = 0;
    };
    const fail = (error: unknown) => {
      stop();
      cleanup();
      reject(error);
    };
    const onClose = () => {
      stop();
      if (!running) {
        cleanup();
        resolve();
      }
    };
    const onAbort = () => {
      stop("MCP server shutting down");
      if (!running) {
        cleanup();
        resolve();
      }
    };
    const write = (message: Record<string, unknown>) => {
      const next = writeChain.then(() => new Promise<void>((done, failed) => {
        if (ended) { done(); return; }
        output.write(JSON.stringify(message) + "\n", error => error ? failed(error) : done());
      }));
      writeChain = next.catch(() => {});
      return next;
    };
    unsubscribeToolsChanged = options.onToolsChanged?.(() => {
      if (ended || !initialized) return;
      void write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }).catch(error => {
        if (!ended) fail(error);
      });
    });
    async function drain() {
      if (running) return;
      running = true;
      try {
        while (!ended && queue.length) {
          active = queue.shift()!;
          if (active.controller.signal.aborted) continue;
          try {
            const response = active.wireError ?? await options.handleMessage(active.message, active.controller.signal);
            if (!ended && !active.controller.signal.aborted && response && (active.wireError || Object.hasOwn(active.message, "id"))) {
              await write(response);
              if (!active.wireError && active.message.method === "initialize" && !("error" in response)) {
                initialized = true;
              }
            }
          } catch (error) { if (!active.controller.signal.aborted) throw error; }
          finally { active = undefined; }
        }
      } finally { running = false; if (ended) { cleanup(); resolve(); } }
    }
    function onLine(line: string) {
      if (ended || !line.trim()) return;
      let parsed: unknown, wireError: Record<string, unknown> | undefined;
      try { parsed = JSON.parse(line); }
      catch { wireError = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }; }
      if (!wireError && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) {
        wireError = { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } };
      }
      if (!wireError && parsed && typeof parsed === "object"
        && (!("jsonrpc" in parsed) || parsed.jsonrpc !== "2.0" || !("method" in parsed) || typeof parsed.method !== "string"
          || ("id" in parsed && typeof parsed.id !== "string" && typeof parsed.id !== "number"))) {
        wireError = { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } };
      }
      const message = wireError ? {} : parsed as Record<string, unknown>;
      if (!wireError && !Object.hasOwn(message, "id") && (typeof message.method !== "string" || !message.method.startsWith("notifications/"))) return;
      if (message.method === "notifications/cancelled" && !Object.hasOwn(message, "id")) {
        const params = message.params;
        const id = params && typeof params === "object" && "requestId" in params ? params.requestId : undefined;
        if (typeof id === "string" || typeof id === "number") {
          for (const request of active ? [active, ...queue] : queue) {
            if (request.message.id === id) request.controller.abort(new Error("MCP request cancelled"));
          }
        }
        return;
      }
      if (queue.length >= MAX_PENDING_REQUESTS) { fail(new Error("MCP pending request limit exceeded")); return; }
      queue.push({ message, wireError, controller: new AbortController() });
      void drain().catch(error => { if (!ended) fail(error); });
    }
    lines.on("line", onLine);
    lines.once("close", onClose);
    input.once("error", fail);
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
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > MAX_LAUNCHER_STDERR_BYTES) stderr = stderr.slice(-MAX_LAUNCHER_STDERR_BYTES);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      if (settled || failed) return;
      buffer += chunk.toString("utf8");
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
