/**
 * A language server over stdio: JSON-RPC with `Content-Length` framing, one handshake, one shutdown,
 * document symbol extraction, and the pre-review check of a proposed write.
 *
 * It is deliberately small: the Host asks for definitions, references, formatting and the diagnostics a server pushes, so the
 * client carries the framing, the lifecycle and those notifications, and nothing that would make it a second editor. A server that dies, writes a broken frame or misses its
 * deadline rejects the request in flight and is marked dead; a later call starts a fresh one.
 */

import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { signalProgram, startProgram } from "@molis-ai/molis-work-host-base";
import { untilAborted } from "@molis-ai/molis-work-plugin-sdk/execution";
import type { WorkspaceDocumentSymbol } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { AGENT_CHECK_LIMITS, cutAtSpace, type AgentWriteCheckCause, type AgentWriteChecks, type AgentWriteCheckError } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * Why code intelligence cannot check a write, said where it is known: no server is configured for the file type (`no-server`),
 * the server's program is not here and cannot be fetched (`missing`), or the server gave no diagnostics (`silent`). The review card
 * translates the cause. Only an explicit tool report belongs in the source detail on the card.
 */
export class CheckCauseError extends Error {
  readonly report: string;
  constructor(readonly check_cause: AgentWriteCheckCause, message: string, options?: ErrorOptions & { report?: string }) {
    super(message, options);
    this.report = options?.report ?? "";
    this.name = "CheckCauseError";
  }
}

/** The cause a thrown error carries; any other failure (a server that crashed, a request that broke) is `failed`. */
export function checkCauseOf(error: unknown): AgentWriteCheckCause {
  return error instanceof CheckCauseError ? error.check_cause : "failed";
}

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

export function abortReason(signal: AbortSignal): Error {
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
  const child = startProgram(spec.command, spec.args ?? [], { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"], env });
  return connectLanguageServer(child, options.timeoutMs);
}

export function connectLanguageServer(child: ChildProcess, timeoutMs?: number): LspClient {
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void }>();
  let nextId = 1;
  let documentVersion = 0;
  let buffer = Buffer.alloc(0);
  let alive = child.exitCode === null && child.signalCode === null;
  const listeners = new Set<(method: string, params: unknown) => void>();
  const failAll = (error: Error) => {
    for (const [id, held] of pending) { held.cleanup(); held.reject(error); pending.delete(id); }
  };
  const poison = (reason: string) => {
    alive = false;
    buffer = Buffer.alloc(0);
    failAll(new Error(reason));
    signalProgram(child, "SIGKILL");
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
        if (message.error !== undefined) held.reject(new CheckCauseError("failed", "Language server rejected a request", { report: typeof message.error?.message === "string" ? message.error.message : "" }));
        else held.resolve(message.result);
      }
    }
  });
  child.stderr?.resume();
  child.stdin!.on("error", () => poison("the language server closed its input"));
  // What the server started (a TypeScript service's `tsserver`) goes with it, however it ended.
  child.on("exit", () => { alive = false; signalProgram(child, "SIGKILL"); failAll(new Error("The language server exited")); });
  child.on("error", (error) => { alive = false; failAll(new Error("Language server could not start", { cause: error })); });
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
    // Whoever asks next should not wait behind an answer nobody waits for any more.
    const callOff = () => { try { send({ method: "$/cancelRequest", params: { id } }); } catch { /* the server is gone */ } };
    const onAbort = () => {
      if (!pending.delete(id)) return;
      if (timer !== undefined) clearTimeout(timer);
      callOff();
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
        callOff();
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
      const dead = () => !alive || child.exitCode !== null || child.signalCode !== null;
      if (dead()) {
        alive = false;
        return;
      }
      await request("shutdown", null, 2_000).catch(() => undefined);
      if (dead()) {
        alive = false;
        return;
      }
      try { send({ method: "exit", params: null }); } catch { /* already gone */ }
      if (dead()) {
        alive = false;
        return;
      }
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(killed);
          clearTimeout(fallback);
          child.off("exit", finish);
          resolve();
        };
        const killed = setTimeout(() => { alive = false; signalProgram(child, "SIGKILL"); }, 1_000);
        const fallback = setTimeout(finish, 1_500);
        child.once("exit", finish);
        if (dead()) finish();
      });
      alive = false;
    },
  };
}

/** The `file:` URI an LSP server expects for a path on this machine. */
export function fileUri(filePath: string): string {
  return "file://" + filePath.split("/").map((piece) => encodeURIComponent(piece)).join("/");
}

/** R8: LSP documentSymbol has two wire shapes, DocumentSymbol and SymbolInformation.
 * Flat locations must designate the document actually supplied to the server. */
interface SymbolReply {
  name: string;
  range?: WorkspaceDocumentSymbol["range"];
  location?: { uri: string; range: WorkspaceDocumentSymbol["range"] };
  children?: SymbolReply[];
}

export async function documentSymbols(
  client: LspClient,
  spec: LanguageServerSpec,
  document: { path: string; text: string; languageId: string },
  options?: { readonly signal?: AbortSignal },
): Promise<WorkspaceDocumentSymbol[]> {
  const uri = fileUri(document.path);
  const reqOptions = options?.signal ? { signal: options.signal } : undefined;
  await client.request("initialize", {
    processId: null, rootUri: null, workspaceFolders: null,
    capabilities: { textDocument: { documentSymbol: { hierarchicalDocumentSymbolSupport: true } } },
    initializationOptions: spec.initializationOptions,
  }, reqOptions);
  client.notify("initialized", {});
  client.openDocument(document);
  const reply = await client.request<SymbolReply[] | null>("textDocument/documentSymbol", { textDocument: { uri } }, reqOptions);
  const symbols: WorkspaceDocumentSymbol[] = [];
  const lines = document.text.split(/\r\n|\r|\n/u);
  const valid = (pos?: { line: number; character: number }) => pos && Number.isInteger(pos.line) && Number.isInteger(pos.character)
    && pos.line >= 0 && pos.line < lines.length && pos.character >= 0 && pos.character <= lines[pos.line]!.length;
  const pending = [...(reply ?? [])].reverse();
  while (pending.length) {
    const item = pending.pop()!;
    const range = item.location ? item.location.uri === uri && item.location.range : item.range;
    if (range && typeof item.name === "string" && item.name && valid(range.start) && valid(range.end)
      && (range.start.line < range.end.line || (range.start.line === range.end.line && range.start.character <= range.end.character))) {
      symbols.push({ name: item.name, range });
    }
    if (item.children) for (let i = item.children.length - 1; i >= 0; i--) pending.push(item.children[i]!);
  }
  return symbols;
}

// --- Pre-review write check (A4-2, F-1) ---
// Formats the proposed text via the language server and reports only the errors the change brings.
// Never writes a file; when no server answers or it fails, reports "not checked" with its reason — never "no errors".

/** What the round's code intelligence lends the check. */
export interface WriteCheckDeps {
  /** The server for a path, started on demand, and what it said it can do at its handshake. */
  clientFor(file: string): Promise<{ readonly client: LspClient; readonly languageId: string; readonly name: string; readonly capabilities: ServerCapabilities }>;
  /** Close any document the symbol tool previously opened. Its next read takes text from disk again. */
  closeDocument(file: string): void;
}

export interface ServerCapabilities {
  readonly documentFormattingProvider?: unknown;
  readonly documentRangeFormattingProvider?: unknown;
  readonly diagnosticProvider?: unknown;
  readonly executeCommandProvider?: { readonly commands?: readonly string[] };
}

interface TextEditLike { readonly range: { readonly start: Position; readonly end: Position }; readonly newText: string }
interface Position { readonly line: number; readonly character: number }
interface DiagnosticLike { readonly range?: { readonly start?: Position }; readonly severity?: number; readonly code?: string | number; readonly message?: string }

const MAX_ERRORS = 20;
const SETTLE_MS = 400;
const WAIT_MS = 4_000;
/** A look at written files takes its time where a check before a write may not: a server that pushes may first repeat what it found before another of them changed. */
const SETTLE_LANDED_MS = 1_500;
/** The longest such a look goes on. A round does not end before it is over, and a slow server is no reason to hold it: the files left then count as not looked at. */
const LANDED_MS = 15_000;
const TS_REQUEST = "typescript.tsserverRequest";
/** gofmt and rustfmt are the language's own form, so the whole file is theirs; elsewhere only what the change touched is formatted. */
const WHOLE_FILE = new Set(["go", "rust"]);

/** One file as a server is shown it, and the errors it finds in exactly the text it was shown last. */
function shownDocument({ client, languageId, capabilities }: Pick<Awaited<ReturnType<WriteCheckDeps["clientFor"]>>, "client" | "languageId" | "capabilities">, absolute: string) {
  const uri = fileUri(absolute);
  let revision = 0, since = 0;
  let newest: { errors: readonly DiagnosticLike[]; at: number } | undefined;
  let updated: (() => void) | undefined;
  const stop = client.onNotification((method, params) => {
    const report = params as { uri?: string; version?: number; diagnostics?: readonly DiagnosticLike[] } | null;
    if (method !== "textDocument/publishDiagnostics" || report?.uri !== uri || report.version !== revision || !Array.isArray(report.diagnostics)) return;
    newest = { errors: report.diagnostics.filter(isError), at: performance.now() };
    updated?.();
  });
  return {
    uri,
    show(text: string) {
      newest = undefined;
      since = performance.now();
      revision = revision ? client.changeDocument({ path: absolute, text }) : client.openDocument({ path: absolute, text, languageId });
    },
    /** `landed`: one of several shown together, so a server that pushes has had since then to say something of it. */
    async errors({ landed = false, signal }: { readonly landed?: boolean; readonly signal?: AbortSignal } = {}): Promise<readonly DiagnosticLike[]> {
      if (!client.alive) throw new Error("the language server stopped");
      const options = { timeoutMs: WAIT_MS, ...(signal ? { signal } : {}) };
      if (capabilities.diagnosticProvider) {
        const report = await client.request<{ kind?: string; items?: readonly DiagnosticLike[] } | null>("textDocument/diagnostic", { textDocument: { uri } }, options);
        if (report?.kind !== "full" || !Array.isArray(report.items)) throw new CheckCauseError("silent", "the language server gave no diagnostics for this version");
        return report.items.filter(isError);
      }
      if (/^(typescript|javascript)(react)?$/u.test(languageId) && capabilities.executeCommandProvider?.commands?.includes(TS_REQUEST)) {
        return pullTypeScriptErrors(client, uri, options);
      }
      const pushed = new Promise<readonly DiagnosticLike[]>((resolve, reject) => {
        let settle: NodeJS.Timeout | undefined;
        const finish = () => {
          updated = undefined;
          clearTimeout(settle);
          clearTimeout(limit);
          if (!client.alive) reject(new Error("the language server stopped"));
          else if (newest) resolve(newest.errors);
          else reject(new CheckCauseError("silent", "the language server gave no diagnostics for this version"));
        };
        updated = () => {
          if (!newest) return;
          clearTimeout(settle);
          settle = setTimeout(finish, Math.max(0, (landed ? SETTLE_LANDED_MS : SETTLE_MS) - (performance.now() - newest.at)));
        };
        const limit = setTimeout(finish, landed ? Math.max(0, WAIT_MS - (performance.now() - since)) : WAIT_MS);
        updated();
      });
      return signal ? untilAborted(pushed, signal) : pushed;
    },
    /** The server goes by the disk again for it. */
    hide() {
      if (revision) try { client.closeDocument({ path: absolute }); } catch { /* the server is gone */ }
      revision = 0;
    },
    close() { stop(); this.hide(); },
  };
}

/** The proposed text, formatted when the server can, with the facts for the review card. */
export async function checkProposedWrite(deps: WriteCheckDeps, input: { readonly absolute: string; readonly before: string | undefined; readonly after: string }): Promise<{ readonly text: string; readonly checks: AgentWriteChecks }> {
  const extension = path.extname(input.absolute) || path.basename(input.absolute);
  let server: Awaited<ReturnType<WriteCheckDeps["clientFor"]>>;
  try { server = await deps.clientFor(input.absolute); } catch (error) {
    const { cause, reason } = unchecked(error, { cause: "no-server", reason: `no language server answers for ${extension}` });
    return { text: input.after, checks: { diagnostics: { state: "unchecked", cause, reason }, formatting: { state: "unavailable", cause, reason } } };
  }
  const { client, languageId, name, capabilities } = server;
  const document = shownDocument(server, input.absolute);
  try {
    deps.closeDocument(input.absolute);
    // What the server already finds wrong in the file as it is, so only what the change brings is reported.
    let baseline: readonly DiagnosticLike[] | Unchecked = [];
    if (input.before !== undefined) {
      document.show(input.before);
      baseline = await document.errors().catch((error: unknown) => unchecked(error, { cause: "silent", reason: "the language server gave no diagnostics for the file as it is" }));
    }
    document.show(input.after);
    const formatted = await format(client, document.uri, languageId, input, capabilities, name);
    if (formatted.text !== input.after) document.show(formatted.text);
    // A server silent about the file as it is cannot say what the change brings: no second wait for an answer that cannot count.
    if ("cause" in baseline) {
      return { text: formatted.text, checks: { diagnostics: { state: "unchecked", ...baseline }, formatting: formatted.fact } };
    }
    const after = await document.errors().catch((error: unknown) => unchecked(error, { cause: "silent", reason: "the language server gave no diagnostics in time" }));
    const diagnostics: AgentWriteChecks["diagnostics"] = "cause" in after
      ? { state: "unchecked", ...after }
      : told(addedTo(baseline, after), name);
    return { text: formatted.text, checks: { diagnostics, formatting: formatted.fact } };
  } catch (error) {
    const { cause, reason } = unchecked(error, { cause: "failed", reason: "the language server stopped" });
    return { text: input.after, checks: { diagnostics: { state: "unchecked", cause, reason }, formatting: { state: "failed", source: name, reason } } };
  } finally {
    document.close();
  }
}

/** A file a round has written: the server for it as it runs now (none: it went away), the text from before the round's first write of it (none: it is new), and the text on disk (none: it is gone, which others may have errors from). */
export interface LandedText {
  readonly absolute: string;
  readonly server: Awaited<ReturnType<WriteCheckDeps["clientFor"]>> | undefined;
  readonly before: string | undefined;
  readonly text: string | undefined;
  /** The errors it had then, once the server has said so. */
  had?: readonly DiagnosticLike[];
  /** The server was asked for those and did not answer in time. */
  missed?: boolean;
  /** Those of them the work before this round brought about and left standing: they are still its own. */
  readonly left?: ErrorTally;
}

/**
 * The files as they are now, each with the errors that were not there before the round, or the work it goes on from, changed any of them. All are shown to the server before it is
 * asked about one, as they were and then as they are: it goes by what it is shown, and a change to one file brings errors to another. It is asked about
 * one at a time, the newest first, so whoever needs it meanwhile waits for one answer and not for all of them. Those whose errors from before are known
 * go first, and those the server was too slow for go last: one file it takes long over keeps nothing of the others from being told.
 */
export async function checkLandedFiles(files: readonly LandedText[], { closeDocument, signal }: Pick<WriteCheckDeps, "closeDocument"> & { readonly signal: AbortSignal }): Promise<readonly { readonly diagnostics: AgentWriteChecks["diagnostics"]; readonly standing: ErrorTally }[]> {
  const until = performance.now() + LANDED_MS, looks = files.map(file => ({ file, document: file.server ? shownDocument(file.server, file.absolute) : undefined,
    found: { state: "unchecked", ...(file.server ? { cause: "silent", reason: "the language server was too slow to look at every file" } : { cause: "failed", reason: "the language server stopped" }) } as AgentWriteChecks["diagnostics"], standing: new Map() as ErrorTally }));
  const show = (text: (file: LandedText) => string | undefined) => { for (const { file, document } of looks) { const shown = text(file); if (shown === undefined) document?.hide(); else document?.show(shown); } };
  const ask = async ({ document }: typeof looks[number]): Promise<readonly DiagnosticLike[] | Unchecked | undefined> => {
    if (!document || performance.now() > until) return undefined;
    return document.errors({ landed: true, signal }).catch((error: unknown) => { signal.throwIfAborted(); return unchecked(error, { cause: "silent", reason: "the language server gave no diagnostics in time" }); });
  };
  try {
    for (const { file } of looks) { closeDocument(file.absolute); if (file.before === undefined) file.had = []; }
    const newest = looks.filter(({ file }) => file.text !== undefined).reverse();
    for (const group of [newest.filter(({ file }) => file.had), newest.filter(({ file }) => !file.had && !file.missed), newest.filter(({ file }) => !file.had && file.missed)]) {
      if (!group.length) continue;
      if (group.some(({ file }) => !file.had)) {
        show(file => file.before);
        for (const one of group) { const had = await ask(one); if (had && "cause" in had) { one.file.missed = true; one.found = { state: "unchecked", ...had }; } else if (had) one.file.had = had; }
      }
      show(file => file.text);
      for (const one of group) {
        const { had, server } = one.file, now = had && await ask(one);
        if (!now) continue;
        if ("cause" in now) { one.found = { state: "unchecked", ...now }; continue; }
        const added = addedTo(withoutLeft(had!, one.file.left), now);
        one.found = told(added, server!.name); one.standing = tallyOf(added);
      }
    }
    return looks.map(({ found, standing }) => ({ diagnostics: found, standing }));
  } finally {
    for (const { document } of looks) document?.close();
  }
}

/** TypeScript Language Server offers a synchronous pull through its advertised tsserver request. Its push has no version. */
async function pullTypeScriptErrors(client: LspClient, uri: string, options: LspRequestOptions): Promise<readonly DiagnosticLike[]> {
  interface TypeScriptDiagnostic { readonly category: string; readonly code: number; readonly message: string; readonly startLocation?: { readonly line: number } }
  const reports = await Promise.all(["syntacticDiagnosticsSync", "semanticDiagnosticsSync"].map(command =>
    client.request<{ success?: boolean; body?: readonly TypeScriptDiagnostic[] }>("workspace/executeCommand", {
      command: TS_REQUEST, arguments: [command, { file: uri, includeLinePosition: true }],
    }, options)));
  return reports.flatMap(report => {
    if (report?.success !== true || !Array.isArray(report.body)) throw new CheckCauseError("silent", "the language server gave no diagnostics for this version");
    return report.body.filter(item => item.category === "error").map(item => ({
      code: item.code, message: item.message, range: { start: { line: (item.startLocation?.line ?? 1) - 1, character: 0 } },
    }));
  });
}

async function format(client: LspClient, uri: string, languageId: string, input: { readonly before: string | undefined; readonly after: string }, capabilities: ServerCapabilities, name: string): Promise<{ readonly text: string; readonly fact: AgentWriteChecks["formatting"] }> {
  const options = indentation(input.after);
  const whole = WHOLE_FILE.has(languageId) || input.before === undefined;
  const range = whole ? undefined : changedLines(input.before!, input.after);
  if (range === null) return { text: input.after, fact: { state: "unchanged", source: name } };
  const can = whole ? capabilities.documentFormattingProvider : capabilities.documentRangeFormattingProvider;
  if (!can) return { text: input.after, fact: { state: "unavailable", cause: "unsupported", reason: `${name} does not format ${languageId}` } };
  try {
    const edits = whole
      ? await client.request<readonly TextEditLike[] | null>("textDocument/formatting", { textDocument: { uri }, options }, 8_000)
      : await client.request<readonly TextEditLike[] | null>("textDocument/rangeFormatting", { textDocument: { uri }, range, options }, 8_000);
    if (edits !== null && edits !== undefined && !Array.isArray(edits)) throw new Error("invalid LSP formatting edits");
    const text = applyEdits(input.after, edits ?? []);
    if (text === input.after) return { text, fact: { state: "unchanged", source: name } };
    return { text, fact: { state: "formatted", source: name, lines: changedLineCount(input.after, text), as_written: input.after } };
  } catch (error) {
    return { text: input.after, fact: { state: "failed", source: name, reason: toolReport(error) } };
  }
}

const isError = (one: DiagnosticLike) => one.severity === undefined || one.severity === 1;
const keyOf = (one: DiagnosticLike) => `${one.code ?? ""}\u0000${one.message ?? ""}`;

const toldOf = (one: DiagnosticLike): Omit<AgentWriteCheckError, "line"> => ({ code: String(one.code ?? ""), text: cutAtSpace(String(one.message ?? "").split("\n")[0]!, AGENT_CHECK_LIMITS.error) });
/** How many of each error there are, by a mark of what it says: all of them, however many of them are ever told of. */
export type ErrorTally = ReadonlyMap<string, number>;
const markOf = (one: DiagnosticLike) => createHash("sha256").update(keyOf(one)).digest("base64url").slice(0, 16);
function tallyOf(errors: readonly DiagnosticLike[]): ErrorTally {
  const tally = new Map<string, number>();
  for (const mark of errors.map(markOf)) tally.set(mark, (tally.get(mark) ?? 0) + 1);
  return tally;
}
/** What a file had before, but for as many of each kind as were left in it. */
function withoutLeft(had: readonly DiagnosticLike[], left?: ErrorTally): readonly DiagnosticLike[] {
  if (!left?.size) return had;
  const open = new Map(left);
  return had.filter(one => { const mark = markOf(one), still = open.get(mark) ?? 0; if (still > 0) open.set(mark, still - 1); return still === 0; });
}

/** Errors in the new text that the old one did not have, counted per kind so a moved error is not a new one. */
function addedTo(before: readonly DiagnosticLike[], after: readonly DiagnosticLike[]): readonly DiagnosticLike[] {
  const held = new Map<string, number>();
  for (const one of before) held.set(keyOf(one), (held.get(keyOf(one)) ?? 0) + 1);
  return after.filter(one => { const left = held.get(keyOf(one)) ?? 0; if (left > 0) { held.set(keyOf(one), left - 1); return false; } return true; });
}

/** The first of them, with how many more there are. */
function told(added: readonly DiagnosticLike[], source: string): AgentWriteChecks["diagnostics"] {
  if (!added.length) return { state: "clean", source };
  const errors: AgentWriteCheckError[] = added.slice(0, MAX_ERRORS).map(one => ({ ...toldOf(one), line: (one.range?.start?.line ?? 0) + 1 }));
  return { state: "errors", source, errors, more: added.length - errors.length };
}

/** Lines the change touched, as an LSP range on the new text; null when nothing changed. */
function changedLines(before: string, after: string): { readonly start: Position; readonly end: Position } | null {
  if (before === after) return null;
  const a = before.split("\n"), b = after.split("\n");
  let top = 0; while (top < a.length && top < b.length && a[top] === b[top]) top += 1;
  let tail = 0; while (tail < a.length - top && tail < b.length - top && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const last = Math.max(top, b.length - 1 - tail);
  return { start: { line: top, character: 0 }, end: { line: last, character: b[last]?.length ?? 0 } };
}

function changedLineCount(before: string, after: string): number {
  const a = before.split("\n"), b = after.split("\n");
  let count = Math.abs(a.length - b.length);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) count += 1;
  return count;
}

/** The file's own indentation, so a server formats in its style: tabs when lines begin with one, else the smallest space step. */
function indentation(text: string): { readonly tabSize: number; readonly insertSpaces: boolean } {
  const lines = text.split("\n").filter(line => /^\s+\S/u.test(line));
  if (lines.filter(line => line.startsWith("\t")).length > lines.length / 2) return { tabSize: 4, insertSpaces: false };
  const steps = lines.map(line => /^ */u.exec(line)![0].length).filter(width => width > 0);
  return { tabSize: steps.length ? Math.min(8, Math.max(2, Math.min(...steps))) : 2, insertSpaces: true };
}

/** Apply LSP text edits (non-overlapping, positions in the original text) from the end backwards. */
function applyEdits(text: string, edits: readonly TextEditLike[]): string {
  const starts: number[] = [0];
  const ends: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\r") {
      ends.push(i);
      if (text[i + 1] === "\n") i += 1;
      starts.push(i + 1);
    } else if (text[i] === "\n") {
      ends.push(i);
      starts.push(i + 1);
    }
  }
  ends.push(text.length);
  const offset = (at: Position | undefined): number => {
    if (!at || !Number.isInteger(at.line) || !Number.isInteger(at.character)) {
      throw new Error("invalid LSP edit position");
    }
    if (at.line < 0) return 0;
    if (at.line >= starts.length) return text.length;
    return Math.min(ends[at.line]!, starts[at.line]! + Math.max(0, at.character));
  };
  const sorted = edits
    .map((edit, index) => {
      if (!edit || !edit.range || typeof edit.newText !== "string") {
        throw new Error("invalid LSP text edit");
      }
      const start = offset(edit.range.start);
      const end = offset(edit.range.end);
      const rawInverted = edit.range.start.line > edit.range.end.line
        || (edit.range.start.line === edit.range.end.line && edit.range.start.character > edit.range.end.character);
      if (rawInverted || start > end) {
        throw new Error("inverted LSP edit range");
      }
      return { edit, index, start, end };
    })
    .sort((x, y) => (y.start - x.start) || (y.end - x.end) || (y.index - x.index));
  let result = text;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const { edit, start, end } of sorted) {
    if (end > lastStart) throw new Error("overlapping LSP text edits");
    lastStart = start;
    result = result.slice(0, start) + edit.newText + result.slice(end);
  }
  return result;
}

/** The review renders the cause. The optional source detail comes from the tool, never from an exception message. */
const toolReport = (error: unknown) => error instanceof CheckCauseError ? error.report : "";
interface Unchecked { readonly cause: AgentWriteCheckCause; readonly reason: string }
const unchecked = (error: unknown, fallback: Unchecked): Unchecked =>
  error instanceof Error ? { cause: checkCauseOf(error), reason: toolReport(error) } : fallback;
