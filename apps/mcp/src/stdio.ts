import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

// R8: bound queued JSON-RPC requests awaiting serial dispatch so an unpaced client cannot grow memory without limit.
const MAX_PENDING_REQUESTS = 32;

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
