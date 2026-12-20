/**
 * Code intelligence on the Host side: the executor behind the SDK's official coding pack.
 *
 * The pack declares `coding.find-symbol` and leaves `coding.symbol-index` to the App; this is that App side. It answers a
 * symbol's definition and references by asking a language server the person configured, starting it on demand per file
 * type and closing it when the round ends. Downloads are off by default; with the person's `downloads: "allow"` and an
 * explicit registry, a missing server is fetched into the isolated tools root (Q5). Without either, the file type is refused
 * and the tool reports itself unavailable.
 */

import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { symbolPage, locationPage, type LocationLike, type SymbolPageInput } from "./symbol-page.js";
import { hitsHardSensitive, type ToolRunner } from "@prologue/sdk";
import { fileUri, startLanguageServer, type LanguageServerSpec, type LspClient } from "./lsp-client.js";
import { ensureTool, installStartNotice, type ToolInstallSpec } from "./tool-fetcher.js";
import { checkProposedWrite, type ServerCapabilities } from "./write-check.js";
import { CheckCauseError } from "./check-cause.js";
import { codeIntelligenceReadiness, type FindProgram } from "./readiness.js";

import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { FIND_SYMBOL_TOOL, noSymbolServer } from "./symbol-tools.js";

export type { LanguageServerSpec, LspRequestOptions } from "./lsp-client.js";
export { ensureTool } from "./tool-fetcher.js";
export type { ToolInstallSpec } from "./tool-fetcher.js";

export interface CodeIntelligence {
  /** The `coding.symbol-index` executor; the official coding pack's `coding.find-symbol` calls it. */
  readonly symbolIndex: ToolRunner;
  /** Format and check a proposed write before it is reviewed (A4-2); `path` is inside this round's directory, the file may be new. */
  checkWrite(input: { readonly path: string; readonly before: string | undefined; readonly after: string }): ReturnType<typeof checkProposedWrite>;
  /** Which languages the round's directory uses and whether each one's program is here (A4); starts and downloads nothing. */
  readiness(): ReturnType<typeof codeIntelligenceReadiness>;
  close(): Promise<void>;
}

/**
 * The servers every round knows without configuration (A4: TypeScript/JavaScript, Python, Rust, Go), after the person's own entries,
 * which win for an extension they name. They are used only from this machine (an absolute path or a name on PATH) and never
 * downloaded; one that is not there makes its file type "not checked", with that reason.
 */
const TS = ["typescript-language-server", "--stdio"] as const;
export const BUILTIN_LANGUAGE_SERVERS: readonly LanguageServerSpec[] = [
  { command: TS[0], args: [TS[1]], extensions: [".ts", ".mts", ".cts"], languageId: "typescript" },
  { command: TS[0], args: [TS[1]], extensions: [".tsx"], languageId: "typescriptreact" },
  { command: TS[0], args: [TS[1]], extensions: [".js", ".mjs", ".cjs"], languageId: "javascript" },
  { command: TS[0], args: [TS[1]], extensions: [".jsx"], languageId: "javascriptreact" },
  { command: "pyright-langserver", args: ["--stdio"], extensions: [".py", ".pyi"], languageId: "python" },
  { command: "rust-analyzer", extensions: [".rs"], languageId: "rust" },
  { command: "gopls", extensions: [".go"], languageId: "go" },
];

const MAX_EXTENSIONS = 16;
const MAX_TEXT_CHARS = 2_000_000;
const MAX_SYMBOL_CHARS = 200;

/**
 * Validate what a configuration file says about language servers. **Wrong entries are refused, not skipped**: a typo in a
 * command should not silently leave a file type without intelligence.
 */
export interface LanguageServerSettings {
  /** Whether the person lets the Host download a tool that is not installed (Q5). Default: off. */
  readonly downloads: boolean;
  /** The registry a download comes from; the platform does not pick one silently per package. */
  readonly registry?: string;
  readonly servers: readonly LanguageServerSpec[];
}

/** The whole file: the person's download switch, the registry, and each server. */
export function languageServerSettings(value: unknown): LanguageServerSettings {
  const input = value as { readonly servers?: unknown; readonly downloads?: unknown; readonly registry?: unknown };
  const servers = languageServersFrom(value);
  const downloads = input.downloads === undefined ? false : input.downloads === "allow" ? true : input.downloads === "deny" ? false : (() => { throw new Error('language-servers.json downloads must be "allow" or "deny"'); })();
  if (input.registry !== undefined && (typeof input.registry !== "string" || !/^https:\/\/[^\s]+$/u.test(input.registry))) {
    throw new Error("language-servers.json registry must be an https URL");
  }
  // A person who allows downloads must also say where they come from: no silent default registry in production config.
  if (downloads && input.registry === undefined) throw new Error('language-servers.json needs an explicit registry (an https URL) when downloads is "allow"');
  return { downloads, servers, ...(input.registry === undefined ? {} : { registry: input.registry }) };
}

export function languageServersFrom(value: unknown): readonly LanguageServerSpec[] {
  const input = value as { readonly servers?: unknown };
  if (input === null || typeof input !== "object" || !Array.isArray(input.servers)) throw new Error("language-servers.json must be an object with a servers list");
  if (input.servers.length > 32) throw new Error("language-servers.json lists more than 32 servers");
  return input.servers.map((entry, index) => {
    const server = entry as Partial<LanguageServerSpec>;
    const where = `language-servers.json servers[${index}]`;
    if (typeof server.command !== "string" || server.command.length === 0 || server.command.includes("\u0000")) throw new Error(`${where}.command must be a non-empty program`);
    const extensions = server.extensions;
    if (!Array.isArray(extensions) || extensions.length === 0 || extensions.length > MAX_EXTENSIONS ||
      extensions.some((one) => typeof one !== "string" || !/^\.[A-Za-z0-9]+$/.test(one))) {
      throw new Error(`${where}.extensions must list at least one extension such as ".ts"`);
    }
    if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((one) => typeof one !== "string"))) throw new Error(`${where}.args must be strings`);
    if (server.languageId !== undefined && (typeof server.languageId !== "string" || server.languageId.length === 0)) throw new Error(`${where}.languageId must be a non-empty string`);
    const install = (server as { readonly install?: unknown }).install;
    if (install !== undefined) {
      const one = install as Partial<ToolInstallSpec>;
      if (typeof one.package !== "string" || !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu.test(one.package)) throw new Error(`${where}.install.package must be a package name`);
      if (typeof one.version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/u.test(one.version)) throw new Error(`${where}.install.version must be an exact version`);
      if (typeof one.bin !== "string" || one.bin.length === 0) throw new Error(`${where}.install.bin must name the executable the package ships`);
    }
    return {
      command: server.command,
      extensions: extensions.map((one) => one.toLowerCase()),
      ...(server.args === undefined ? {} : { args: [...server.args] }),
      ...(server.languageId === undefined ? {} : { languageId: server.languageId }),
      ...(server.initializationOptions === undefined ? {} : { initializationOptions: server.initializationOptions }),
      ...(install === undefined ? {} : { install: install as ToolInstallSpec }),
    };
  });
}

/** The server for a path, by extension. */
export function serverFor(servers: readonly LanguageServerSpec[], file: string): { readonly spec: LanguageServerSpec; readonly languageId: string } | undefined {
  const extension = path.extname(file).toLowerCase();
  const spec = servers.find((one) => one.extensions.includes(extension));
  return spec === undefined ? undefined : { spec, languageId: spec.languageId ?? extension.slice(1) };
}

function isRelativeInside(relative: string): boolean {
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * A path inside the round's root, or a refusal — the executor never reads outside the directory it was given.
 *
 * **Both sides are resolved through symlinks** before comparing: a link inside the root that points outside it would
 * otherwise pass a plain string-prefix check and read a file the round was never granted.
 */
function isProtectedWorkspacePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "");
  if (!normalized) return false;
  if (hitsHardSensitive(normalized)) return true;
  return normalized.split("/").some(part => {
    const lower = part.toLowerCase();
    return lower === ".git" || lower === "node_modules";
  });
}

async function insideRoot(root: string, candidate: string, select?: SelectPrompt): Promise<string> {
  const lexicalRelative = path.relative(root, candidate);
  if (isProtectedWorkspacePath(lexicalRelative)) throw new Error(toolReply(TOOL_PROMPTS.symbolOutside, select));
  const real = await realpath(candidate).catch(() => {
    throw new Error(toolReply(TOOL_PROMPTS.symbolNoFile, select));
  });
  const resolvedRelative = path.relative(root, real);
  if (!isRelativeInside(resolvedRelative) || isProtectedWorkspacePath(resolvedRelative)) {
    throw new Error(toolReply(TOOL_PROMPTS.symbolOutside, select));
  }
  return real;
}

/** Like `insideRoot`, for a file that may not exist yet: its directory must, inside the root. */
async function insideRootForWrite(rootPath: string, requested: string): Promise<string> {
  if (isProtectedWorkspacePath(requested)) throw new Error(`"${requested}" is outside this round's directory`);
  const root = await realpath(path.resolve(rootPath));
  const candidate = path.resolve(rootPath, requested);
  const parent = await realpath(path.dirname(candidate)).catch(() => { throw new Error(`"${requested}" is in no directory of this round`); });
  const absolute = path.join(parent, path.basename(candidate));
  const relative = path.relative(root, absolute);
  if (!isRelativeInside(relative) || isProtectedWorkspacePath(relative)) {
    throw new Error(`"${requested}" is outside this round's directory`);
  }
  const existing = await lstat(absolute).catch(() => undefined);
  if (existing?.isSymbolicLink()) {
    const realTarget = await realpath(absolute).catch(() => undefined);
    const realRelative = realTarget ? path.relative(root, realTarget) : undefined;
    if (!realTarget || !realRelative || !isRelativeInside(realRelative) || isProtectedWorkspacePath(realRelative)) {
      throw new Error(`"${requested}" is outside this round's directory`);
    }
    return realTarget;
  }
  return absolute;
}

/** Q5: an applicable local command is used first; only when it is not there is the tool fetched into the isolated root. */
async function resolveSpec(
  spec: LanguageServerSpec,
  tools: { readonly root: string; readonly allow: () => boolean | Promise<boolean>; readonly registry?: string } | undefined,
  findProgram: FindProgram,
  signal: AbortSignal,
  onInstallStarted?: () => void,
): Promise<LanguageServerSpec> {
  const local = findProgram(spec.command);
  if (local !== null) return { ...spec, command: local };
  if (spec.install === undefined) throw new CheckCauseError("missing", `${spec.command} is not on this machine`);
  if (tools === undefined) throw new CheckCauseError("missing", `no ${spec.install.package} is installed and this Host has no tools directory to fetch it into`);
  const tool = await ensureTool(spec.install, {
    toolsRoot: tools.root,
    signal, onInstallStarted,
    allow: tools.allow,
    findProgram,
    ...(tools.registry === undefined ? {} : { registry: tools.registry }),
  });
  return { ...spec, command: tool.command };
}

function waitWithSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = () => signal.reason instanceof Error
    ? signal.reason
    : new DOMException(signal.reason !== undefined ? String(signal.reason) : "The operation was aborted.", "AbortError");
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(aborted());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Negotiate the server features used by the symbol and write checks. */
async function initializeServer(client: LspClient, rootPath: string, initializationOptions: unknown): Promise<ServerCapabilities> {
  const started = await client.request<{ readonly capabilities?: ServerCapabilities }>("initialize", {
    processId: process.pid,
    rootUri: fileUri(rootPath),
    capabilities: {
      textDocument: {
        definition: { linkSupport: false },
        references: {},
        documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        formatting: {}, rangeFormatting: {}, publishDiagnostics: { versionSupport: true }, diagnostic: {},
      },
    },
    workspaceFolders: [{ uri: fileUri(rootPath), name: path.basename(rootPath) || "work" }],
    ...(initializationOptions === undefined ? {} : { initializationOptions: initializationOptions }),
  });
  return started?.capabilities ?? {};
}

/**
 * One round's code intelligence: servers start on first use and are closed together. `servers` is what the person's
 * configuration lists; `rootPath` is this round's directory.
 */
export function createCodeIntelligence(input: {
  readonly selectPrompt?: SelectPrompt;
  readonly servers: readonly LanguageServerSpec[];
  readonly rootPath: string;
  readonly timeoutMs?: number;
  /** Q5: where a not-yet-installed server is fetched to, and whether the person allows it. */
  readonly tools?: { readonly root: string; readonly allow: () => boolean | Promise<boolean>; readonly registry?: string };
  /** Finds a server's program, and npm for a download, on this machine; the Host's `resolveLocalExecutable`. */
  readonly findProgram: FindProgram;
}): CodeIntelligence {
  const select = input.selectPrompt;
  const clients = new Map<string, LspClient>();
  const starting = new Map<string, Promise<LspClient>>();
  const spawning = new Set<LspClient>();
  const texts = new Map<string, string>();
  const openWith = new Map<string, LspClient>();
  const fileOperations = new Map<string, Promise<unknown>>();
  const abilities = new WeakMap<LspClient, ServerCapabilities>();
  // A round reads a bounded number of files: handing the model an unbounded cache would hold whole trees in memory.
  const MAX_OPEN_DOCUMENTS = 64;
  const lifetime = new AbortController();
  let closed = false;

  const ensureClient = (key: string, resolved: LanguageServerSpec, spec: LanguageServerSpec): Promise<LspClient> => {
    const existing = clients.get(key);
    if (existing !== undefined && existing.alive) return Promise.resolve(existing);
    const inFlight = starting.get(key);
    if (inFlight !== undefined) return inFlight;
    const launch = (async () => {
      if (closed) throw new Error("this round has ended; code intelligence is closed");
      const client = startLanguageServer(resolved, { cwd: input.rootPath, ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }) });
      spawning.add(client);
      try {
        const capabilities = await initializeServer(client, input.rootPath, spec.initializationOptions);
        if (closed) throw new Error("this round has ended; code intelligence is closed");
        abilities.set(client, capabilities);
        client.notify("initialized", {});
        clients.set(key, client);
        return client;
      } catch (error) {
        // A server that never finished its handshake (or raced with round close) is not reusable.
        if (clients.get(key) === client) clients.delete(key);
        await client.close().catch(() => undefined);
        if (closed) throw new Error("this round has ended; code intelligence is closed");
        throw new CheckCauseError("failed", "Language server handshake failed", { cause: error, report: `${path.basename(resolved.command)}: initialize` });
      } finally {
        spawning.delete(client);
        starting.delete(key);
      }
    })();
    starting.set(key, launch);
    return launch;
  };

  const closeDocument = (file: string) => {
    openWith.get(file)?.closeDocument({ path: file });
    texts.delete(file);
    openWith.delete(file);
  };
  const withDocument = async <T>(file: string, operation: () => Promise<T>): Promise<T> => {
    const previous = fileOperations.get(file);
    const current = Promise.resolve(previous).catch(() => undefined).then(operation);
    fileOperations.set(file, current);
    try { return await current; }
    finally { if (fileOperations.get(file) === current) fileOperations.delete(file); }
  };

  const clientFor = async (file: string, callSignal?: AbortSignal, onInstallStarted?: () => void): Promise<{ readonly client: LspClient; readonly languageId: string; readonly name: string; readonly capabilities: ServerCapabilities }> => {
    if (closed) throw new Error("this round has ended; code intelligence is closed");
    const found = serverFor(input.servers, file);
    if (found === undefined) {
      throw new CheckCauseError("no-server", `no language server is configured for ${path.extname(file) || "this file"}; ${FIND_SYMBOL_TOOL} reports itself unavailable`);
    }
    const installSignal = callSignal ? AbortSignal.any([lifetime.signal, callSignal]) : lifetime.signal;
    const resolved = await resolveSpec(found.spec, input.tools, input.findProgram, installSignal, onInstallStarted);
    callSignal?.throwIfAborted();
    const key = `${resolved.command}\u0000${(resolved.args ?? []).join("\u0000")}`;
    const ensured = ensureClient(key, resolved, found.spec);
    const client = callSignal ? await waitWithSignal(ensured, callSignal) : await ensured;
    return { client, languageId: found.languageId, name: path.basename(resolved.command), capabilities: abilities.get(client) ?? {} };
  };

  const open = async (absolute: string, callSignal?: AbortSignal, onInstallStarted?: () => void): Promise<{ readonly client: LspClient; readonly text: string }> => {
    // The server (or its absence) is decided first: a file type nobody configured gets the honest message, not a broken call.
    const { client, languageId } = await clientFor(absolute, callSignal, onInstallStarted);
    const text = await readFile(absolute, "utf8");
    if (text.length > MAX_TEXT_CHARS) throw new ActionError("actions.input_too_large",
      fillPrompt(toolReply(TOOL_PROMPTS.symbolSize, select), { limit: MAX_TEXT_CHARS }), { text_key: "common.error.too-large" });
    const previous = texts.get(absolute);
    // A restarted server has never seen the document, even when its text did not change while it was down.
    if (previous === undefined || openWith.get(absolute) !== client) {
      client.openDocument({ path: absolute, text, languageId });
      openWith.set(absolute, client);
    } else if (previous !== text) {
      client.changeDocument({ path: absolute, text });
    }
    texts.delete(absolute); texts.set(absolute, text);
    for (const held of texts.keys()) {
      if (texts.size <= MAX_OPEN_DOCUMENTS) break;
      // The document may belong to another file type's server: close it on the client that opened it.
      closeDocument(held);
    }
    return { client, text };
  };

  const symbolIndex: ToolRunner = async (call) => {
    const args = call.args;
    const requested = typeof args.path === "string" && args.path.length > 0 ? args.path : undefined;
    if (requested === undefined) throw new Error(toolReply(TOOL_PROMPTS.symbolPath, select));
    const symbol = typeof args.symbol === "string" && args.symbol.trim().length > 0 ? args.symbol.trim() : undefined;
    if (symbol !== undefined && symbol.length > MAX_SYMBOL_CHARS) {
      throw new Error(fillPrompt(toolReply(TOOL_PROMPTS.symbolName, select), { limit: MAX_SYMBOL_CHARS }));
    }
    const realRoot = await realpath(path.resolve(input.rootPath)).catch(() => {
      throw new Error(toolReply(TOOL_PROMPTS.symbolNoFile, select));
    });
    if (isProtectedWorkspacePath(requested)) throw new Error(toolReply(TOOL_PROMPTS.symbolOutside, select));
    const absolute = await insideRoot(realRoot, path.resolve(input.rootPath, requested), select);
    const callSignal = call.signal;
    const collect = call.afterDispatch;
    const notice = collect ? installStartNotice() : undefined;
    // Translate the actual outcome before handing either an immediate or deferred result
    // to the SDK. A transport diagnostic or configuration value is never a tool instruction.
    const result = withDocument(absolute, () => symbolsFor(absolute, realRoot, requested, symbol, args, callSignal, notice?.notify)).catch(error => {
      call.signal?.throwIfAborted();
      if (closed) throw new Error(toolReply(TOOL_PROMPTS.symbolClosed, select), { cause: error });
      if (error instanceof ActionError) {
        if (error.code === "actions.input_invalid") throw new ActionError(error.code, toolReply(TOOL_PROMPTS.symbolInvalidPage, select), { text_key: "common.error.invalid", cause: error });
        throw error;
      }
      if (error instanceof CheckCauseError && error.check_cause === "no-server") {
        throw new Error(noSymbolServer(absolute, select), { cause: error });
      }
      const missing = error instanceof CheckCauseError && error.check_cause === "missing";
      throw new Error(toolReply(missing ? TOOL_PROMPTS.symbolMissing : TOOL_PROMPTS.symbolFailed, select), { cause: error });
    });
    if (!collect || !notice) return result;
    // Once npm has been dispatched, the round owns the child. The SDK can collect the lookup after the
    // dispatch receipt closes, with the same caller/round cancellation as a locally installed server.
    const immediate = await Promise.race([result, notice.started]);
    if (immediate !== undefined) return immediate;
    collect(() => result);
    return "";
  };

  const symbolsFor = async (absolute: string, realRoot: string, requested: string, symbol: string | undefined, page: SymbolPageInput, callSignal?: AbortSignal, onInstallStarted?: () => void) => {
    callSignal?.throwIfAborted();
    const { client, text } = await open(absolute, callSignal, onInstallStarted);
    const reqOpts = callSignal ? { signal: callSignal } : undefined;
    if (symbol === undefined) {
      const symbols = await client.request<readonly unknown[]>("textDocument/documentSymbol", { textDocument: { uri: fileUri(absolute) } }, reqOpts);
      return symbolPage(symbols ?? [], realRoot, requested, page, select);
    }
    const position = findSymbolPosition(text, symbol);
    if (position === undefined) return locationPage(null, null, realRoot, requested, symbol, page, select);
    const definitions = await client.request<readonly LocationLike[] | LocationLike | null>("textDocument/definition", {
      textDocument: { uri: fileUri(absolute) }, position,
    }, reqOpts);
    const references = await client.request<readonly LocationLike[] | null>("textDocument/references", {
      textDocument: { uri: fileUri(absolute) }, position, context: { includeDeclaration: false },
    }, reqOpts);
    return locationPage(definitions, references, realRoot, requested, symbol, page, select);
  };

  return {
    symbolIndex,
    readiness: () => codeIntelligenceReadiness({ servers: input.servers, rootPath: input.rootPath, findProgram: input.findProgram,
      ...(input.tools === undefined ? {} : { tools: { root: input.tools.root, ...(input.tools.registry === undefined ? {} : { registry: input.tools.registry }) } }) }),
    checkWrite: async ({ path: requested, before, after }) => {
      const absolute = await insideRootForWrite(input.rootPath, requested);
      return withDocument(absolute, () => checkProposedWrite({ clientFor, closeDocument }, { absolute, before, after }));
    },
    async close() {
      closed = true;
      lifetime.abort(new Error("this round has ended; code intelligence is closed"));
      await Promise.all([...clients.values(), ...spawning.values()].map((client) => client.close().catch(() => undefined)));
      await Promise.allSettled([...starting.values(), ...fileOperations.values()]);
      await Promise.all([...clients.values(), ...spawning.values()].map((client) => client.close().catch(() => undefined)));
      clients.clear();
      spawning.clear();
      texts.clear();
      openWith.clear();
    },
  };
}

function findSymbolPosition(text: string, symbol: string): { readonly line: number; readonly character: number } | undefined {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[^\\w$])${escaped}(?=[^\\w$]|$)`);
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index]!);
    if (match !== null) {
      return { line: index, character: match.index + match[1]!.length };
    }
  }
  return undefined;
}
