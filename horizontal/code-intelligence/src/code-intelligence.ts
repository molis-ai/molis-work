/**
 * Code intelligence for one folder: answers a symbol's definition and references, and checks a proposed write, by asking a
 * language server the person configured, starting it on demand per file type and closing it when its owner does. Downloads are off
 * by default; with the person's `downloads: "allow"` and an explicit registry, a missing server is fetched into the isolated tools
 * root (Q5). Without either, the file type is refused and the lookup reports itself unavailable.
 */

import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentWriteChecks } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { untilAborted } from "@molis-ai/molis-work-plugin-sdk/execution";
import {
  CheckCauseError, abortReason, checkLandedFiles, checkProposedWrite, fileUri, startLanguageServer,
  type ErrorTally, type LandedText, type LanguageServerSpec, type LspClient, type ServerCapabilities,
} from "./lsp-client.js";
import {
  EXACT_VERSION, PACKAGE_NAME, codeIntelligenceReadiness, ensureTool, installStartNotice,
  type FindProgram, type ToolInstallSpec,
} from "./tool-fetcher.js";

/** The sentences a lookup answers the model with. The caller owns their text (its registered prompts) and is told of each one used. */
export type SymbolWord = "path" | "outside" | "noFile" | "size" | "noServer" | "missing" | "failed" | "closed"
  | "list" | "locations" | "none" | "external" | "unknown" | "invalidPage";

/** Says one sentence, with the limit it names when it names one. */
export type SaySymbol = (word: SymbolWord, values?: { readonly limit: number }) => string;

/** Keep the file type as data. The path and the Host's configuration diagnostics stay out of the refusal. */
export function noSymbolServer(file: unknown, say: SaySymbol): string {
  const extension = typeof file === "string" ? path.extname(file) : "";
  return `${say("noServer")} ${JSON.stringify({ extension: extension || null })}`;
}

/** Whether a path, relative to the folder, is one nothing here may read or hand to a server. */
export type ProtectedPath = (relativePath: string) => boolean;

/** One lookup, as the round's tool layer hands it over. */
export interface SymbolCall {
  readonly args: Readonly<Record<string, unknown>>;
  /** The caller's own cancellation. */
  readonly signal?: AbortSignal;
  /** Collects a result that outlives the call's dispatch receipt (a server being downloaded). Absent: the call waits for it. */
  readonly afterDispatch?: (collect: () => Promise<string>) => void;
}

/**
 * What the server finds in one file as it is on disk, without the errors it had before this round changed any: `diagnostics` tells of the first,
 * `standing` counts them all. `again`: this round has not written it, and was only asked to look at it once more.
 */
export interface LandedFile { readonly path: string; readonly diagnostics: AgentWriteChecks["diagnostics"]; readonly standing: ErrorTally; readonly again?: true }
/** By file, the errors the work before this round brought about and left standing. */
export type LeftErrors = ReadonlyMap<string, ErrorTally>;

export interface CodeIntelligence {
  /** The `coding.symbol-index` executor; the official coding pack's `coding.find-symbol` calls it. */
  symbolIndex(call: SymbolCall): Promise<string>;
  /** Format and check a proposed write before it is reviewed (A4-2); `path` is inside this round's directory, the file may be new. */
  checkWrite(input: { readonly path: string; readonly before: string | undefined; readonly after: string }): ReturnType<typeof checkProposedWrite>;
  /**
   * The files this round has written, looked at together once they are on disk: while they were being written, one could not know of the others
   * (115-7). `again`: files of the work before it to be looked at with them, for what is changed here may mend or break those too; one whose server
   * does not run is not looked at. A file that is gone, or is none of the folder's any more, is in no answer. Undefined: another write began meanwhile, so this says nothing any more.
   */
  checkLanded(left?: LeftErrors, again?: readonly string[]): Promise<readonly LandedFile[] | undefined>;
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

const MAX_TEXT_CHARS = 2_000_000;
// A round reads a bounded number of files: handing the model an unbounded cache would hold whole trees in memory.
const MAX_OPEN_DOCUMENTS = 64;
const NONE: ErrorTally = new Map();
/** How long a look at written files waits for the lookups it stopped for. */
const LOOKUP_WAIT_MS = 15_000;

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
  return input.servers.map((entry, index) => {
    const server = entry as Partial<LanguageServerSpec>;
    const where = `language-servers.json servers[${index}]`;
    if (typeof server.command !== "string" || server.command.length === 0 || server.command.includes("\u0000")) throw new Error(`${where}.command must be a non-empty program`);
    const extensions = server.extensions;
    if (!Array.isArray(extensions) || extensions.length === 0 ||
      extensions.some((one) => typeof one !== "string" || !/^\.[A-Za-z0-9]+$/.test(one))) {
      throw new Error(`${where}.extensions must list at least one extension such as ".ts"`);
    }
    if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((one) => typeof one !== "string"))) throw new Error(`${where}.args must be strings`);
    if (server.languageId !== undefined && (typeof server.languageId !== "string" || server.languageId.length === 0)) throw new Error(`${where}.languageId must be a non-empty string`);
    const install = (server as { readonly install?: unknown }).install;
    if (install !== undefined) {
      const one = install as Partial<ToolInstallSpec>;
      if (typeof one.package !== "string" || !PACKAGE_NAME.test(one.package)) throw new Error(`${where}.install.package must be a package name`);
      if (typeof one.version !== "string" || !EXACT_VERSION.test(one.version)) throw new Error(`${where}.install.version must be an exact version`);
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
async function insideRoot(root: string, candidate: string, say: SaySymbol, protectedPath: ProtectedPath): Promise<string> {
  if (protectedPath(path.relative(root, candidate))) throw new Error(say("outside"));
  const real = await realpath(candidate).catch(() => {
    throw new Error(say("noFile"));
  });
  const relative = path.relative(root, real);
  if (!isRelativeInside(relative) || protectedPath(relative)) throw new Error(say("outside"));
  return real;
}

/** Like `insideRoot`, for a file that may not exist yet: its directory must, inside the root. */
async function insideRootForWrite(rootPath: string, requested: string, protectedPath: ProtectedPath): Promise<string> {
  const outside = () => new Error(`"${requested}" is outside this round's directory`);
  if (protectedPath(requested)) throw outside();
  const root = await realpath(path.resolve(rootPath));
  const candidate = path.resolve(rootPath, requested);
  const parent = await realpath(path.dirname(candidate)).catch(() => { throw new Error(`"${requested}" is in no directory of this round`); });
  const absolute = path.join(parent, path.basename(candidate));
  const relative = path.relative(root, absolute);
  if (!isRelativeInside(relative) || protectedPath(relative)) throw outside();
  const existing = await lstat(absolute).catch(() => undefined);
  if (existing?.isSymbolicLink()) {
    const realTarget = await realpath(absolute).catch(() => undefined);
    const realRelative = realTarget ? path.relative(root, realTarget) : undefined;
    if (!realTarget || !realRelative || !isRelativeInside(realRelative) || protectedPath(realRelative)) throw outside();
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
  return untilAborted(work, signal, { mapReason: () => abortReason(signal) });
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
    ...(initializationOptions === undefined ? {} : { initializationOptions }),
  });
  return started?.capabilities ?? {};
}

/** Translate lookup outcomes before returning either an immediate or deferred result to the SDK. */
function translateSymbolError(error: unknown, absolute: string, signal: AbortSignal | undefined, closed: boolean, say: SaySymbol): never {
  signal?.throwIfAborted();
  if (closed) throw new Error(say("closed"), { cause: error });
  if (error instanceof ActionError) {
    if (error.code === "actions.input_invalid") throw new ActionError(error.code, say("invalidPage"), { text_key: "common.error.invalid", cause: error });
    throw error;
  }
  if (error instanceof CheckCauseError && error.check_cause === "no-server") {
    throw new Error(noSymbolServer(absolute, say), { cause: error });
  }
  const missing = error instanceof CheckCauseError && error.check_cause === "missing";
  throw new Error(say(missing ? "missing" : "failed"), { cause: error });
}

/** Open or update a document on its server and evict the least-recently-used entries past `MAX_OPEN_DOCUMENTS`. */
function syncDocument(
  client: LspClient,
  absolute: string,
  text: string,
  languageId: string,
  texts: Map<string, string>,
  openWith: Map<string, LspClient>,
  closeDocument: (file: string) => void,
): void {
  // A restarted server has never seen the document, even when its text did not change while it was down.
  const previous = texts.get(absolute);
  if (previous === undefined || openWith.get(absolute) !== client) {
    client.openDocument({ path: absolute, text, languageId });
    openWith.set(absolute, client);
  } else if (previous !== text) {
    client.changeDocument({ path: absolute, text });
  }
  texts.delete(absolute);
  texts.set(absolute, text);
  for (const held of texts.keys()) {
    if (texts.size <= MAX_OPEN_DOCUMENTS) break;
    // The document may belong to another file type's server: close it on the client that opened it.
    closeDocument(held);
  }
}

async function querySymbols(
  client: LspClient,
  text: string,
  absolute: string,
  realRoot: string,
  requested: string,
  symbol: string | undefined,
  page: PageRequest,
  say: SaySymbol,
  signal?: AbortSignal,
): Promise<string> {
  const reqOpts = signal ? { signal } : undefined;
  if (symbol === undefined) {
    const symbols = await client.request<readonly unknown[]>("textDocument/documentSymbol", { textDocument: { uri: fileUri(absolute) } }, reqOpts);
    return symbolPage(symbols ?? [], realRoot, requested, page, say);
  }
  const position = findSymbolPosition(text, symbol);
  if (position === undefined) return locationPage(null, null, realRoot, requested, symbol, page, say);
  const definitions = await client.request<readonly LocationLike[] | LocationLike | null>("textDocument/definition", {
    textDocument: { uri: fileUri(absolute) }, position,
  }, reqOpts);
  const references = await client.request<readonly LocationLike[] | null>("textDocument/references", {
    textDocument: { uri: fileUri(absolute) }, position, context: { includeDeclaration: false },
  }, reqOpts);
  return locationPage(definitions, references, realRoot, requested, symbol, page, say);
}

interface LocationLike {
  readonly uri?: unknown;
  readonly targetUri?: unknown;
  readonly range?: { readonly start?: { readonly line?: unknown; readonly character?: unknown } };
  readonly targetRange?: { readonly start?: { readonly line?: unknown; readonly character?: unknown } };
  readonly targetSelectionRange?: { readonly start?: { readonly line?: unknown; readonly character?: unknown } };
}

/** Re-query the server for a continuation. If its answer changed, an old position must not silently skip entries. */
function pageOf<T>(rows: readonly T[], root: string, query: string[], input: PageRequest) {
  const size = pageSize(input.page_size, 50);
  const revision = createHash("sha256").update(JSON.stringify(rows)).digest("base64url");
  const cursor = pageCursor(["integer"], root, ["code-intelligence.symbols", ...query, revision]);
  const start = cursor.decode(input.cursor)?.[0] ?? 0;
  const end = Math.min(rows.length, start + size);
  return { rows: rows.slice(start, end), remaining: rows.length - end, next_cursor: end < rows.length ? cursor.encode(end) : null };
}

function describePage(title: string, page: Page<string> & { remaining: number }): string {
  return JSON.stringify({ title, ...page, text: [title, ...page.items].join("\n") });
}

function symbolPage(symbols: readonly unknown[], root: string, file: string, input: PageRequest, say: SaySymbol): string {
  const names = symbols.flatMap(symbol => {
    const one = symbol as { readonly name?: unknown; readonly range?: LocationLike["range"] } | null;
    if (typeof one?.name !== "string") return [];
    const line = one.range?.start?.line;
    return [typeof line === "number" ? `${one.name}:${line + 1}` : one.name];
  });
  const { rows, remaining, next_cursor } = pageOf(names, root, [file], input);
  return describePage(`${say("list")} · ${file}`, { items: rows, remaining, next_cursor });
}

async function locationPage(definitions: readonly LocationLike[] | LocationLike | null, references: readonly LocationLike[] | null,
  root: string, file: string, symbol: string, input: PageRequest, say: SaySymbol): Promise<string> {
  const defs: readonly LocationLike[] = Array.isArray(definitions) ? definitions : definitions ? [definitions as LocationLike] : [];
  const entries = [...defs.map(location => ({ kind: "definition", location })), ...(references ?? []).map(location => ({ kind: "references", location }))];
  const { rows, remaining, next_cursor } = pageOf(entries, root, [file, symbol], input);
  const lines = await Promise.all(rows.map(async row => `${row.kind}: ${await describeLocation(row.location, root, say)}`));
  const description = say(entries.length ? "locations" : "none");
  return describePage(`${description} · ${symbol} · ${file}`, { items: lines, remaining, next_cursor });
}

async function describeLocation(one: LocationLike, realRoot: string, say: SaySymbol): Promise<string> {
  const uri = typeof one.uri === "string" ? one.uri : typeof one.targetUri === "string" ? one.targetUri : "";
  const range = one.range ?? one.targetSelectionRange ?? one.targetRange;
  const line = typeof range?.start?.line === "number" ? range.start.line + 1 : undefined;
  const character = typeof range?.start?.character === "number" ? range.start.character + 1 : undefined;
  const suffix = line === undefined ? "" : `:${line}${character === undefined ? "" : `:${character}`}`;
  if (!uri.startsWith("file://")) return `${uri || say("unknown")}${suffix}`;
  let decoded: string;
  try { decoded = fileURLToPath(uri); } catch {
    try { decoded = decodeURIComponent(uri.slice("file://".length)); } catch { decoded = uri.slice("file://".length); }
  }
  if (!decoded || !path.isAbsolute(decoded)) return `${decoded || say("unknown")}${suffix}`;
  const resolved = await realpath(decoded).catch(() => path.resolve(decoded));
  const rel = path.relative(realRoot, resolved);
  if (isRelativeInside(rel)) return `${rel.split(path.sep).join("/")}${suffix}`;
  return `${path.basename(decoded)}${suffix} (${say("external")})`;
}

/**
 * One round's code intelligence: servers start on first use and are closed together. `servers` is what the person's
 * configuration lists; `rootPath` is this round's directory.
 */
export function createCodeIntelligence(input: {
  /** The words a lookup answers with: the caller's registered prompts. */
  readonly say: SaySymbol;
  /** The caller's floor (C-03): a path no language server may be shown, asked of the path as written and of where it really is. */
  readonly protectedPath: ProtectedPath;
  readonly servers: readonly LanguageServerSpec[];
  readonly rootPath: string;
  readonly timeoutMs?: number;
  /** Q5: where a not-yet-installed server is fetched to, and whether the person allows it. */
  readonly tools?: { readonly root: string; readonly allow: () => boolean | Promise<boolean>; readonly registry?: string };
  /** Finds a server's program, and npm for a download, on this machine; the Host's `resolveLocalExecutable`. */
  readonly findProgram: FindProgram;
}): CodeIntelligence {
  const { say } = input;
  const clients = new Map<string, LspClient>();
  const starting = new Map<string, Promise<LspClient>>();
  const spawning = new Set<LspClient>();
  const texts = new Map<string, string>();
  const openWith = new Map<string, LspClient>();
  const fileOperations = new Map<string, Promise<unknown>>();
  const abilities = new WeakMap<LspClient, ServerCapabilities>();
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
  const withDocuments = async <T>(files: readonly string[], operation: () => Promise<T>): Promise<T> => {
    const current = Promise.allSettled(files.map(file => fileOperations.get(file))).then(operation);
    for (const file of files) fileOperations.set(file, current);
    try { return await current; }
    finally { for (const file of files) if (fileOperations.get(file) === current) fileOperations.delete(file); }
  };
  const withDocument = <T>(file: string, operation: () => Promise<T>) => withDocuments([file], operation);

  type Written = Omit<LandedText, "text" | "server"> & { readonly path: string; readonly server: Awaited<ReturnType<typeof clientFor>> };
  /** Each file this round has written, the newest last: as the call named it, and what a look needs to know of it. */
  const written = new Map<string, Written>();
  /** The same of the files of the work before it that it has looked at again, as they were when it first did. */
  const revisited = new Map<string, Written>();
  /** Of files this round wrote by another way to them, the name the work before it had them by: what was left in one is under that. */
  const renamed = new Map<string, string>();
  /** The look under way and when it has let go of its files; how many looks and writes there have been, for one before the newest says nothing any more. */
  let landing: AbortController | undefined, landed: Promise<unknown> = Promise.resolve(), looks = 0, writes = 0;
  const lookups = new Set<Promise<unknown>>();
  /** A lookup goes by the files as they are. A look at written files shows the server older ones too, so it stops for a lookup and begins again after it. */
  const lookup = <T>(work: () => Promise<T>): Promise<T> => {
    landing?.abort();
    const current: Promise<T> = landed.then(work).finally(() => lookups.delete(current));
    lookups.add(current);
    return current;
  };

  const clientFor = async (file: string, callSignal?: AbortSignal, onInstallStarted?: () => void) => {
    if (closed) throw new Error("this round has ended; code intelligence is closed");
    const found = serverFor(input.servers, file);
    if (found === undefined) {
      throw new CheckCauseError("no-server", `no language server is configured for ${path.extname(file) || "this file"}; symbol lookup reports itself unavailable`);
    }
    const installSignal = callSignal ? AbortSignal.any([lifetime.signal, callSignal]) : lifetime.signal;
    const resolved = await resolveSpec(found.spec, input.tools, input.findProgram, installSignal, onInstallStarted);
    callSignal?.throwIfAborted();
    const key = `${resolved.command}\u0000${(resolved.args ?? []).join("\u0000")}`;
    const ensured = ensureClient(key, resolved, found.spec);
    const client = callSignal ? await waitWithSignal(ensured, callSignal) : await ensured;
    return { key, client, languageId: found.languageId, name: path.basename(resolved.command), capabilities: abilities.get(client) ?? {} };
  };

  const open = async (absolute: string, callSignal?: AbortSignal, onInstallStarted?: () => void) => {
    // The server (or its absence) is decided first: a file type nobody configured gets the honest message, not a broken call.
    const { client, languageId } = await clientFor(absolute, callSignal, onInstallStarted);
    const text = await readFile(absolute, "utf8");
    if (text.length > MAX_TEXT_CHARS) throw new ActionError("actions.input_too_large",
      say("size", { limit: MAX_TEXT_CHARS }), { text_key: "common.error.too-large" });
    syncDocument(client, absolute, text, languageId, texts, openWith, closeDocument);
    return { client, text };
  };

  const symbolIndex = async (call: SymbolCall): Promise<string> => {
    const requested = typeof call.args.path === "string" && call.args.path.length > 0 ? call.args.path : undefined;
    if (requested === undefined) throw new Error(say("path"));
    const symbol = typeof call.args.symbol === "string" && call.args.symbol.trim().length > 0 ? call.args.symbol.trim() : undefined;
    const realRoot = await realpath(path.resolve(input.rootPath)).catch(() => { throw new Error(say("noFile")); });
    if (input.protectedPath(requested)) throw new Error(say("outside"));
    const absolute = await insideRoot(realRoot, path.resolve(input.rootPath, requested), say, input.protectedPath);
    const notice = call.afterDispatch ? installStartNotice() : undefined;
    const result = lookup(() => withDocument(absolute, async () => {
      call.signal?.throwIfAborted();
      const { client, text } = await open(absolute, call.signal, notice?.notify);
      return querySymbols(client, text, absolute, realRoot, requested, symbol, call.args, say, call.signal);
    })).catch(error => translateSymbolError(error, absolute, call.signal, closed, say));
    if (!call.afterDispatch || !notice) return result;
    // Once npm has been dispatched, the round owns the child. The SDK can collect the lookup after the
    // dispatch receipt closes, with the same caller/round cancellation as a locally installed server.
    const immediate = await Promise.race([result, notice.started]);
    if (immediate !== undefined) return immediate;
    call.afterDispatch(() => result);
    return "";
  };

  /** Undefined: there is no such file. Null: there is, but it cannot be read, or is too long to be looked at. */
  const textOf = (file: string): Promise<string | null | undefined> => readFile(file, "utf8").then(text => text.length > MAX_TEXT_CHARS ? null : text, (error: NodeJS.ErrnoException) => error.code === "ENOENT" || error.code === "ENOTDIR" ? undefined : null);
  /** One look at the files this round has written, all of them held meanwhile. */
  const lookAtWritten = async (signal: AbortSignal, before?: LeftErrors, again: readonly string[] = []): Promise<readonly LandedFile[]> => {
    const unread: string[] = [], earlier: Written[] = [];
    for (const name of again) {
      const absolute = await insideRootForWrite(input.rootPath, name, input.protectedPath).catch(() => undefined);
      if (!absolute) continue;
      const mine = written.get(absolute);
      if (mine) { if (mine.path !== name) renamed.set(absolute, name); continue; }
      // By a server the round's own files already have: a look starts none.
      const spec = serverFor(input.servers, absolute), beside = spec && [...written.values()].find(one => serverFor(input.servers, one.absolute)?.spec === spec.spec);
      let one = revisited.get(absolute);
      if (!one) {
        const text = await textOf(absolute);
        if (text === undefined) continue;
        if (beside && text !== null) revisited.set(absolute, one = { absolute, path: name, server: { ...beside.server, languageId: spec.languageId }, before: text });
      }
      if (one) earlier.push(one); else unread.push(name);
    }
    signal.throwIfAborted();
    // A server is not handed more than a round may hold open.
    const all = [...earlier, ...written.values()], known = all.slice(-MAX_OPEN_DOCUMENTS), left = all.slice(0, -MAX_OPEN_DOCUMENTS), only = (one: Written) => earlier.includes(one) ? { again: true as const } : {};
    return withDocuments(known.map(one => one.absolute), async () => {
      // What lookups left open is as it was then, and a command may have changed it since.
      for (const file of [...texts.keys()]) closeDocument(file);
      const files = await Promise.all(known.map(async one => {
        // Asked again: a command may have put a link in its place, or taken it away.
        const there = await insideRootForWrite(input.rootPath, one.path, input.protectedPath).catch(() => undefined);
        const text = there === one.absolute ? await textOf(there) : undefined;
        // By the same program as it runs now: the next write may have started it again. A look starts none.
        const client = clients.get(one.server.key), server = client?.alive ? { ...one.server, client, capabilities: abilities.get(client) ?? {} } : undefined;
        return { one, gone: text === undefined, landed: { ...one, text: text ?? undefined, server, left: before?.get(one.path) ?? before?.get(renamed.get(one.absolute) ?? "") } as LandedText };
      }));
      signal.throwIfAborted();
      try {
        const found = await checkLandedFiles(files.map(({ landed }) => landed), { closeDocument, signal });
        return [...unread.map((name): LandedFile => ({ path: name, diagnostics: { state: "unchecked", cause: "incomplete", reason: "no language server runs for this file, or it cannot be read" }, standing: NONE, again: true })),
          ...left.map((one): LandedFile => ({ path: one.path, diagnostics: { state: "unchecked", cause: "incomplete", reason: "more files were written than are looked at together" }, standing: NONE, ...only(one) })),
          ...files.flatMap(({ one, gone }, at): LandedFile[] => gone ? [] : [{ path: one.path, ...found[at]!, ...only(one) }])];
      } finally {
        // What a file had before the round does not change: it is asked for once, even by a look that is cut short.
        for (const { one, landed } of files) { if (landed.had) one.had = landed.had; if (landed.missed) one.missed = true; }
      }
    });
  };

  return {
    symbolIndex,
    readiness: () => codeIntelligenceReadiness({ servers: input.servers, rootPath: input.rootPath, findProgram: input.findProgram,
      ...(input.tools === undefined ? {} : { tools: { root: input.tools.root, ...(input.tools.registry === undefined ? {} : { registry: input.tools.registry }) } }) }),
    checkWrite: async ({ path: requested, before, after }) => {
      // The next write waits for no look at the ones before it: they are looked at again together with it.
      writes += 1;
      landing?.abort();
      const absolute = await insideRootForWrite(input.rootPath, requested, input.protectedPath);
      let server: Awaited<ReturnType<typeof clientFor>> | undefined;
      const checked = await withDocument(absolute, () => checkProposedWrite({ clientFor: async file => server = await clientFor(file), closeDocument }, { absolute, before, after }));
      const first = written.get(absolute) ?? revisited.get(absolute), at = server ?? first?.server;
      written.delete(absolute);
      if (at) written.set(absolute, { absolute, path: path.posix.normalize(requested), server: at, before: first ? first.before : before, ...(first?.had ? { had: first.had } : {}), ...(first?.missed ? { missed: true } : {}) });
      return checked;
    },
    async checkLanded(left, again) {
      landing?.abort();
      const from = writes, turn = ++looks, over = () => lifetime.signal.aborted || writes !== from || looks !== turn;
      for (;;) {
        // A lookup that goes on for long is no reason to keep a round from ending.
        for (const until = performance.now() + LOOKUP_WAIT_MS; lookups.size && !over() && performance.now() < until;) await Promise.race([Promise.allSettled(lookups), new Promise(resolve => setTimeout(resolve, LOOKUP_WAIT_MS).unref())]);
        if (lookups.size || over()) return undefined;
        const mine = landing = new AbortController(), signal = AbortSignal.any([lifetime.signal, mine.signal]);
        const current = lookAtWritten(signal, left, again);
        landed = current.catch(() => undefined);
        try { return await current; }
        catch (error) { if (!signal.aborted) throw error; if (over()) return undefined; }
        finally { if (landing === mine) landing = undefined; }
      }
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
      written.clear();
      revisited.clear();
      renamed.clear();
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
