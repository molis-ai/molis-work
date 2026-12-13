/**
 * A language server over stdio: JSON-RPC with `Content-Length` framing, one handshake, one shutdown.
 *
 * It is deliberately small: the Host asks for definitions, references, formatting and the diagnostics a server pushes, so the
 * client carries the framing, the lifecycle and those notifications, and nothing that would make it a second editor. A server that dies, writes a broken frame or misses its
 * deadline rejects the request in flight and is marked dead; a later call starts a fresh one.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";

/** Where a language server comes from, as the person's configuration names it. */
export interface LanguageServerSpec {
  /** Extensions this server answers for, e.g. `.ts`, `.tsx`. Lowercase, with the dot. */
  readonly extensions: readonly string[];
  readonly command: string;
  readonly args?: readonly string[];
  /** LSP `languageId`, e.g. `typescript`. Defaults to the extension without the dot. */
  readonly languageId?: string;
  /** When the executable is not installed: the npm package at an exact version and the bin it ships (Q5). */
  readonly install?: { readonly package: string; readonly version: string; readonly bin: string };
  readonly initializationOptions?: unknown;
}

export interface LspRequestOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface LspClient {
  /** A request; rejects when the server is gone, answers an error, is cancelled by `signal`, or exceeds an explicit timeout. */
  request<T = unknown>(method: string, params: unknown, options?: number | LspRequestOptions): Promise<T>;
  /** A notification; never waits for an answer. */
  notify(method: string, params: unknown): void;
  /** Hand the server the document text the caller holds. */
  openDocument(input: { readonly path: string; readonly text: string; readonly languageId: string }): number;
  /** Assign a new document version, even when this path was closed and opened again. */
  changeDocument(input: { readonly path: string; readonly text: string }): number;
  /** Tell the server the document is no longer open (a bounded cache evicts the least recently used). */
  closeDocument(input: { readonly path: string }): void;
  /** Listen to what the server pushes (`textDocument/publishDiagnostics`); returns the way to stop listening. */
  onNotification(listener: (method: string, params: unknown) => void): () => void;
  /** Shutdown, then exit; a server that will not go is killed. */
  close(): Promise<void>;
  /** Whether the process is still there. */
  readonly alive: boolean;
}

const MAX_HEADER = 8 * 1024;
/** A frame body is somebody else's process's word: bound it so a broken or hostile server cannot make the Host buffer without limit. */
const MAX_BODY = 16 * 1024 * 1024;

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException(reason !== undefined ? String(reason) : "The operation was aborted.", "AbortError");
}

/** Start one server for one root. `cwd` is where the server resolves its project files. */
export function startLanguageServer(spec: LanguageServerSpec, options: { readonly cwd: string; readonly timeoutMs?: number }): LspClient {
  /*
   * A language server is somebody else's process, configured by the person but not trusted with this Home's own secrets:
   * the Host's own variables never cross (`hostChildEnvironment`, S-103); the rest of the person's environment does, as their own
   * programs see it.
   */
  const env = hostChildEnvironment(process.env);
  const child = spawn(spec.command, [...(spec.args ?? [])], { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"], env });
  return connectLanguageServer(child, options.timeoutMs);
}

export function connectLanguageServer(child: ChildProcess, timeoutMs?: number): LspClient {
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void }>();
  let nextId = 1;
  let documentVersion = 0;
  let buffer = Buffer.alloc(0);
  let alive = child.exitCode === null;
  let stderr = "";
  const listeners = new Set<(method: string, params: unknown) => void>();
  const failAll = (error: Error) => {
    for (const [id, held] of pending) { held.cleanup(); held.reject(error); pending.delete(id); }
  };
  const poison = (reason: string) => {
    alive = false;
    buffer = Buffer.alloc(0);
    failAll(new Error(reason));
    try { child.kill("SIGKILL"); } catch { /* process already gone */ }
  };
  const send = (message: unknown) => {
    if (!alive) throw new Error("the language server is not running");
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...(message as object) }), "utf8");
    child.stdin!.write(`Content-Length: ${body.length}\r\n\r\n`);
    child.stdin!.write(body);
  };
  child.stdout!.on("data", (chunk: Buffer) => {
    if (!alive) return;
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (buffer.length > MAX_HEADER) poison("the language server sent an over-long frame header");
        return;
      }
      const header = buffer.subarray(0, headerEnd).toString("ascii");
      const length = /(^|\r\n)Content-Length: (\d+)(\r\n|$)/i.exec(header)?.at(2);
      if (length === undefined) { poison("the language server sent a frame without Content-Length"); return; }
      const size = Number(length);
      const start = headerEnd + 4;
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BODY) {
        poison(`the language server sent a frame body of ${length} bytes; the maximum is ${MAX_BODY}`);
        return;
      }
      if (buffer.length < start + size) return;
      const body = buffer.subarray(start, start + size).toString("utf8");
      buffer = buffer.subarray(start + size);
      let message: { id?: number | string; result?: unknown; error?: { message?: string }; method?: string; params?: unknown };
      try { message = JSON.parse(body) as typeof message; } catch { continue; }
      if (message === null || typeof message !== "object") continue;
      if (message.method !== undefined && message.id !== undefined) {
        /*
         * The server asks something back (`workspace/configuration`, `window/workDoneProgress/create`, ...). Some servers wait for
         * the answer before they publish anything, so every request is answered: an empty configuration per item, null otherwise.
         * The client offers nothing more than it declared, so no answer grants the server anything.
         */
        const items = (message.params as { items?: unknown[] } | undefined)?.items;
        try { send({ id: message.id, result: message.method === "workspace/configuration" && Array.isArray(items) ? items.map(() => null) : null }); } catch { /* gone */ }
        continue;
      }
      if (message.method !== undefined) { for (const listener of listeners) { try { listener(message.method, message.params); } catch { /* a listener's fault stays its own */ } } continue; }
      if (typeof message.id === "number" && (message.result !== undefined || message.error !== undefined)) {
        const held = pending.get(message.id);
        if (held === undefined) continue;
        pending.delete(message.id);
        held.cleanup();
        if (message.error !== undefined) held.reject(new Error(message.error.message ?? "the language server answered an error"));
        else held.resolve(message.result);
      }
    }
  });
  child.stderr!.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-4_000); });
  child.stdin!.on("error", () => poison("the language server closed its input"));
  child.on("exit", () => { alive = false; failAll(new Error(`the language server exited${stderr ? `: ${stderr.trim().split("\n").at(-1)}` : ""}`)); });
  child.on("error", (error) => { alive = false; failAll(new Error(`the language server could not start: ${error.message}`)); });
  const request = <T>(method: string, params: unknown, options?: number | LspRequestOptions): Promise<T> => new Promise<T>((resolve, reject) => {
    const resolved = typeof options === "number" ? { timeoutMs: options } : options;
    const signal = resolved?.signal;
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const deadline = resolved?.timeoutMs ?? timeoutMs;
    const id = nextId++;
    let timer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      if (!pending.delete(id)) return;
      if (timer !== undefined) clearTimeout(timer);
      reject(abortReason(signal!));
    };
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    if (deadline !== undefined) {
      timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        signal?.removeEventListener("abort", onAbort);
        reject(new Error(`the language server did not answer ${method} within ${deadline} ms`));
      }, deadline);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    pending.set(id, { resolve: (value) => resolve(value as T), reject, cleanup });
    try { send({ id, method, params }); } catch (error) { cleanup(); pending.delete(id); reject(error as Error); }
  });
  return {
    request,
    notify: (method, params) => { if (alive) send({ method, params }); },
    openDocument: ({ path, text, languageId }) => {
      const version = ++documentVersion;
      send({ method: "textDocument/didOpen", params: { textDocument: { uri: fileUri(path), languageId, version, text } } });
      return version;
    },
    changeDocument: ({ path, text }) => {
      const version = ++documentVersion;
      send({ method: "textDocument/didChange", params: { textDocument: { uri: fileUri(path), version }, contentChanges: [{ text }] } });
      return version;
    },
    closeDocument: ({ path }) => {
      if (!alive) return;
      send({ method: "textDocument/didClose", params: { textDocument: { uri: fileUri(path) } } });
    },
    onNotification: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get alive() { return alive; },
    async close() {
      if (!alive) return;
      await Promise.race([
        request("shutdown", null, 2_000).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
      try { send({ method: "exit", params: null }); } catch { /* already gone */ }
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      const killed = setTimeout(() => { alive = false; child.kill("SIGKILL"); }, 1_000);
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1_500))]);
      clearTimeout(killed);
      alive = false;
    },
  };
}

/** The `file:` URI an LSP server expects for a path on this machine. */
export function fileUri(path: string): string {
  return "file://" + path.split("/").map((piece) => encodeURIComponent(piece)).join("/");
}
