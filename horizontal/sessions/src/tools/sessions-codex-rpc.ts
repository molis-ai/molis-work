import type { ChildProcessByStdio } from "node:child_process";
import { constants, existsSync, lstatSync, promises as fs, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import {
  EXTERNAL_SESSION_NATIVE_ID_PATTERN, EXTERNAL_TOOLS,
  type ExternalToolEntry, type ExternalToolPath,
} from "@molis-ai/molis-work-contracts/platform/external-tools";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  EXTERNAL_SESSION_FILE_MAX_BYTES, sessionsErrors,
  type ExternalSessionActivity,
} from "@molis-ai/molis-work-contracts/services/sessions";
import {
  readSessionSourceFailure, sessionSourceFailure, sourceFailureWords,
  type CodexThreadEntry, type CodexThreadListResponse, type CodexThreadReadResponse, type SessionDirectoryEntry,
  type SessionPortFailureKind, type SessionsPorts,
} from "../ports.js";
import { isPathWithin } from "@molis-ai/molis-work-storage";
import { endProgram, startProgram } from "@molis-ai/molis-work-host-base";

// ---- Session source failure mapping ----

/** Sessions owns the code, retry policy and failure details. The local reader supplies its explanation. */
export function sourceFailure(kind: SessionPortFailureKind, diagnostic: string, retryable: boolean,
  text_key: string = kind === "read_error" ? "workbench.sessions.reason-read-error" : sourceFailureWords[kind]) {
  return Object.assign(sessionSourceFailure(kind, diagnostic, retryable), { text_key });
}

// ---- Contained file roots port (S-sessions-read-roots) ----

function resolveExistingOrLexical(target: string, mustStayUnderBase: string | null): { root: string; exists: boolean; valid: boolean } {
  try {
    if (!existsSync(target)) {
      try {
        if (lstatSync(target).isSymbolicLink()) return { root: "", exists: false, valid: false };
      } catch { /* Not present at all. */ }
      return { root: target, exists: false, valid: true };
    }
    const lst = lstatSync(target);
    if (lst.isSymbolicLink() && mustStayUnderBase !== null) return { root: "", exists: false, valid: false };
    const st = statSync(target);
    if (!st.isDirectory()) return { root: target, exists: false, valid: true };
    const resolved = realpathSync.native(target);
    if (mustStayUnderBase !== null && existsSync(mustStayUnderBase)) {
      const realBase = realpathSync.native(mustStayUnderBase);
      if (!isPathWithin(realBase, resolved)) return { root: "", exists: false, valid: false };
    }
    return { root: resolved, exists: true, valid: true };
  } catch {
    return { root: target, exists: false, valid: true };
  }
}

export function safeResolveEnvRoot(spec: ExternalToolPath, homeRoot: string, env: NodeJS.ProcessEnv): { root: string; exists: boolean; valid: boolean } {
  if (spec.segments.some(seg => seg.includes("\0"))) return { root: "", exists: false, valid: false };
  const override = spec.env === undefined ? undefined : env[spec.env]?.trim();
  if (override && !override.includes("\0") && path.isAbsolute(override)) {
    return resolveExistingOrLexical(path.resolve(override), null);
  }
  const rawXdg = env.XDG_CONFIG_HOME?.trim();
  const configHome = rawXdg && !rawXdg.includes("\0") && path.isAbsolute(rawXdg)
    ? path.resolve(rawXdg)
    : path.join(homeRoot, ".config");
  const base = spec.base === "home" ? homeRoot : configHome;
  return resolveExistingOrLexical(path.join(base, ...spec.segments), base);
}

function validateRelativeInput(root: string, relative: string): void {
  if (!root || root.includes("\0") || relative.includes("\0")) {
    throw sourceFailure("read_error", "Invalid external session path", false);
  }
  if (relative === "") return;
  if (path.isAbsolute(relative) || /^[A-Za-z]:/u.test(relative)) {
    throw sourceFailure("read_error", "Absolute external session path", false);
  }
  if (relative.split(/[\\/]+/u).includes("..")) {
    throw sourceFailure("read_error", "Session path outside declared root", false);
  }
}

export async function resolveContainedTarget(root: string, relative: string, allowMissing: boolean): Promise<{ realRoot: string; realTarget: string } | null> {
  validateRelativeInput(root, relative);
  let realRoot: string;
  try {
    realRoot = await fs.realpath(root);
  } catch (error) {
    if (allowMissing && errorCode(error) === "ENOENT") return null;
    throw sourceFailure("read_error", "External tool directory missing or unreadable", false);
  }

  const lexical = relative ? path.resolve(realRoot, relative) : realRoot;
  if (!isPathWithin(realRoot, lexical)) {
    throw sourceFailure("read_error", "Session path outside declared root", false);
  }

  let lstat;
  try {
    lstat = await fs.lstat(lexical);
  } catch (error) {
    if (allowMissing && errorCode(error) === "ENOENT") return null;
    throw sourceFailure("read_error", "Session record missing or unreadable", false);
  }

  if (lstat.isSymbolicLink()) {
    let realTarget: string;
    try {
      realTarget = await fs.realpath(lexical);
    } catch {
      throw sourceFailure("read_error", "Invalid session symlink target", false);
    }
    if (!isPathWithin(realRoot, realTarget)) {
      throw sourceFailure("read_error", "Session symlink outside declared root", false);
    }
    return { realRoot, realTarget };
  }

  let realTarget: string;
  try {
    realTarget = await fs.realpath(lexical);
  } catch (error) {
    if (allowMissing && errorCode(error) === "ENOENT") return null;
    throw sourceFailure("read_error", "Cannot resolve session path", false);
  }
  if (!isPathWithin(realRoot, realTarget)) {
    throw sourceFailure("read_error", "Session path outside declared root", false);
  }
  return { realRoot, realTarget };
}

/** S-sessions-read-roots: opens and lists files strictly inside declared `EXTERNAL_TOOLS` local roots. */
export function createSessionFilesPort(homeRoot: string, sourceEnv: NodeJS.ProcessEnv): SessionsPorts["files"] {
  return {
    resolveRoot(spec: ExternalToolPath): { root: string; exists: boolean } {
      const resolved = safeResolveEnvRoot(spec, homeRoot, sourceEnv);
      return { root: resolved.root, exists: resolved.exists };
    },
    async list(root: string, relative: string, signal: AbortSignal): Promise<readonly SessionDirectoryEntry[]> {
      signal.throwIfAborted();
      const resolved = await resolveContainedTarget(root, relative, true);
      if (!resolved) return [];
      let entries;
      try {
        entries = await fs.readdir(resolved.realTarget, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === "ENOENT") return [];
        throw sourceFailure("read_error", "Cannot enumerate external sessions", false);
      }
      const result: SessionDirectoryEntry[] = [];
      for (const dirent of entries) {
        signal.throwIfAborted();
        // Only a link can lead out of the folder it is in.
        let childReal = path.join(resolved.realTarget, dirent.name);
        if (dirent.isSymbolicLink()) {
          try { childReal = await fs.realpath(childReal); } catch { continue; }
          if (!isPathWithin(resolved.realRoot, childReal)) continue;
        }
        try {
          const st = await fs.stat(childReal);
          if (st.isFile()) result.push({ name: dirent.name, kind: "file", size: st.size, mtime_ms: st.mtimeMs });
          else if (st.isDirectory()) result.push({ name: dirent.name, kind: "directory", size: st.size, mtime_ms: st.mtimeMs });
        } catch { /* Vanished concurrently. */ }
      }
      result.sort((a, b) => compareCodeUnits(a.name, b.name));
      return result;
    },
    async stat(root: string, relative: string, signal: AbortSignal): Promise<{ size: number; mtime_ms: number } | null> {
      signal.throwIfAborted();
      const resolved = await resolveContainedTarget(root, relative, true);
      if (!resolved) return null;
      try {
        const st = await fs.stat(resolved.realTarget);
        if (!st.isFile() && !st.isDirectory()) return null;
        return { size: st.size, mtime_ms: st.mtimeMs };
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw sourceFailure("read_error", "Cannot stat session file", false);
      }
    },
    async open(root: string, relative: string, signal: AbortSignal, start = 0): Promise<ReadableStream<Uint8Array>> {
      signal.throwIfAborted();
      const resolved = await resolveContainedTarget(root, relative, false);
      if (!resolved) throw sourceFailure("read_error", "Session record missing", false);
      let lst;
      try {
        lst = lstatSync(resolved.realTarget);
      } catch {
        throw sourceFailure("read_error", "Cannot open session record", false);
      }
      if (!lst.isFile() || lst.isSymbolicLink()) {
        throw sourceFailure("read_error", "Session record is not a regular file", false);
      }
      let handle: fs.FileHandle;
      try {
        handle = await fs.open(resolved.realTarget, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      } catch {
        throw sourceFailure("read_error", "Cannot safely open session record", false);
      }
      try {
        const fst = await handle.stat();
        if (!fst.isFile() || fst.dev !== lst.dev || fst.ino !== lst.ino) {
          await handle.close();
          throw sourceFailure("read_error", "Opened session file identity mismatch", false);
        }
      } catch (error) {
        if (readSessionSourceFailure(error)) throw error;
        await handle.close().catch(() => {});
        throw sourceFailure("read_error", "Session file verification failed", false);
      }
      return Readable.toWeb(handle.createReadStream({ signal, start })) as ReadableStream<Uint8Array>;
    },
  };
}

// ---- Codex app-server RPC port ----

const COMMAND_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
/** Every page of the list starts the program again, which costs more than what is on it. */
const THREADS_PER_PAGE = 100;
const TURNS_PER_PAGE = 20;
const unreadAttachmentNote = (): string => tryUiText("workbench.sessions.attachment-unread") ?? "[Attachment not read]";

/** What a step of Codex's is called on the page: its protocol's own names (`commandExecution`) are for programs. Null for an item that is no step. */
export function codexStepName(item: Record<string, unknown>): string | null {
  switch (item.type) {
    case "commandExecution": return "Shell";
    case "fileChange": return "Edit";
    case "webSearch": return "Web search";
    case "mcpToolCall": return typeof item.tool === "string" && item.tool ? item.tool : "MCP";
    default: return null;
  }
}

function mapCodexStatus(status: unknown): ExternalSessionActivity {
  if (typeof status === "string") {
    const lower = status.toLowerCase();
    if (lower === "running" || lower === "active" || lower === "inprogress" || lower === "in_progress"
      || lower === "waiting" || lower === "waiting_input" || lower === "needs_approval") return "running";
    // `notLoaded` stays unknown: this app-server has not opened the thread, and says the same of one another process is running.
    if (lower === "idle" || lower === "completed" || lower === "ended") return "idle";
  }
  if (status && typeof status === "object") {
    const type = (status as { type?: unknown }).type;
    if (typeof type === "string") return mapCodexStatus(type);
  }
  return "unknown";
}

const TOO_LARGE = () => sessionsErrors.material_too_large("Codex thread exceeds the protocol buffer", { key: "workbench.sessions.error.thread-too-large" });

/** One `codex app-server` for the requests of one read. It answers one at a time; `end` takes it away however the read went. */
class CodexReader {
  private child: ChildProcessByStdio<Writable, Readable, null> | null = null;
  private waiting: { id: number; resolve(result: unknown): void; reject(error: unknown): void } | null = null;
  private buffer: Buffer[] = [];
  private held = 0;
  private lastId = 0;

  constructor(private readonly binary: string, private readonly env: NodeJS.ProcessEnv, private readonly cwd: string, private readonly productVersion: string) {}

  async read(method: "thread/list" | "thread/turns/list", params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.child) {
      this.lastId = 0;
      this.start();
      await this.ask("initialize", { clientInfo: { name: "molis-work", version: this.productVersion } });
      this.write({ jsonrpc: "2.0", method: "initialized", params: {} });
    }
    const result = await this.ask(method, params);
    return isRecord(result) ? result : {};
  }

  private ask(method: string, params: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.lastId;
      this.waiting = { id, resolve, reject };
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private write(message: Record<string, unknown>): void {
    if (!this.child?.stdin.writable) { this.end(sourceFailure("read_error", "Codex input stream not writable", true)); return; }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private start(): void {
    const child = startProgram<ChildProcessByStdio<Writable, Readable, null>>(this.binary, ["app-server"], { stdio: ["pipe", "pipe", "ignore"], cwd: this.cwd, env: this.env });
    this.child = child;
    const broken = (diagnostic: string) => () => { if (this.child === child) this.end(sourceFailure("read_error", diagnostic, true)); };
    child.on("error", broken("Could not start Codex app-server"));
    child.stdin.on("error", broken("Codex input stream interrupted"));
    child.stdout.on("error", broken("Codex output stream interrupted"));
    child.on("close", broken("Codex exited before replying"));
    child.stdout.on("data", (chunk: Buffer) => { if (this.child === child) this.take(chunk); });
  }

  private take(chunk: Buffer): void {
    for (let rest = chunk; rest.length;) {
      const at = rest.indexOf(0x0a), part = at < 0 ? rest : rest.subarray(0, at);
      this.held += part.length;
      if (this.held > COMMAND_MAX_BUFFER_BYTES) { this.end(TOO_LARGE()); return; }
      this.buffer.push(part);
      if (at < 0) return;
      const line = Buffer.concat(this.buffer, this.held).toString("utf8").trim();
      this.buffer = [];
      this.held = 0;
      if (line && !this.hear(line)) return;
      rest = rest.subarray(at + 1);
    }
  }

  private hear(line: string): boolean {
    let message: unknown;
    try { message = JSON.parse(line); } catch { message = null; }
    if (!isRecord(message)) { this.end(sourceFailure("parse_error", "Expected an object from Codex app-server", false)); return false; }
    const { waiting } = this;
    if (!waiting || message.id !== waiting.id) return true;
    this.waiting = null;
    if (!message.error) { waiting.resolve(message.result); return true; }
    // JSON-RPC's own code for a method the program does not have: this Codex is older than the reads made here.
    const unknown = isRecord(message.error) && message.error.code === -32601;
    waiting.reject(unknown || waiting.id === 1 ? sourceFailure("version_mismatch", "This Codex cannot be read from here", false) : sourceFailure("read_error", "Codex read failed", false));
    return true;
  }

  end(reason: unknown): void {
    const { child, waiting } = this;
    this.child = this.waiting = null;
    this.buffer = [];
    this.held = 0;
    waiting?.reject(reason);
    if (child) void endProgram(child);
  }
}

/** Where an item is, in the words of the thread itself: neither changes as the thread goes on. */
const itemPosition = (turn: Record<string, unknown>, item: Record<string, unknown>) => `${String(turn.id)}:${String(item.id)}`;

function parseCodexTurn(turn: Record<string, unknown>): CodexThreadEntry[] {
  const entries: CodexThreadEntry[] = [];
  for (const rec of Array.isArray(turn.items) ? turn.items.filter(isRecord) : []) {
    const type = typeof rec.type === "string" ? rec.type : "";
    if (type === "reasoning" || type === "thinking") continue;
    const position = itemPosition(turn, rec), at = isoOf(rec.startedAtMs) ?? isoOf(turn.startedAt);
    if (type === "userMessage" || type === "user_message") {
      const content = Array.isArray(rec.content) ? rec.content : [];
      const parts: string[] = [];
      for (const part of content) {
        if (!isRecord(part)) continue;
        if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
        else if (part.type === "image" || part.type === "localImage" || part.type === "file") parts.push(unreadAttachmentNote());
      }
      const joined = parts.length > 0 ? parts.join("\n") : (typeof rec.text === "string" ? rec.text : "");
      if (joined) entries.push({ position, role: "you", at, text: joined, truncated: false, ...(typeof rec.clientId === "string" ? { message_id: rec.clientId } : {}) });
    } else if (type === "agentMessage" || type === "assistant_message") {
      if (typeof rec.text === "string" && rec.text) entries.push({ position, role: "tool", at, text: rec.text, truncated: false });
    } else if (type === "commandExecution" || type === "mcpToolCall" || type === "fileChange") {
      const label = typeof rec.command === "string" ? rec.command : typeof rec.tool === "string" ? rec.tool : type;
      const out = typeof rec.aggregatedOutput === "string" ? rec.aggregatedOutput : typeof rec.output === "string" ? rec.output : "";
      const stepText = out ? `${label}\n${out}` : label;
      const rawStatus = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
      const stepStatus: "ok" | "failed" | "unknown" =
        rawStatus === "completed" || rawStatus === "ok" || rawStatus === "succeeded" ? "ok"
          : rawStatus === "failed" || rawStatus === "error" || rawStatus === "declined" ? "failed" : "unknown";
      entries.push({ position, role: "tool_step", at, text: stepText, truncated: false, step: { name: codexStepName(rec) ?? type, status: stepStatus } });
    }
  }
  return entries;
}

/** Codex writes a time in seconds or milliseconds. */
const isoOf = (value: unknown): string | null => typeof value === "number" && value > 0 ? new Date(value * (value < 10_000_000_000 ? 1000 : 1)).toISOString() : null;

export function createCodexProtocolsPort(params: {
  homeRoot: string;
  sourceEnv: NodeJS.ProcessEnv;
  productVersion: string;
  resolveBinary: (tool: ExternalToolEntry, env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<{ binary: string; env: NodeJS.ProcessEnv }>;
}): SessionsPorts["protocols"] {
  const { homeRoot, sourceEnv, productVersion, resolveBinary } = params;
  const codexTool = EXTERNAL_TOOLS.find(item => item.id === "codex");

  const reading = async <T>(root: string, signal: AbortSignal, work: (reader: CodexReader) => Promise<T>): Promise<T> => {
    if (!codexTool) throw sessionsErrors.source_unsupported("Missing Codex tool registration", { key: "common.error.unavailable" });
    const { binary, env } = await resolveBinary(codexTool, root ? { ...sourceEnv, CODEX_HOME: root } : sourceEnv, signal);
    signal.throwIfAborted();
    const reader = new CodexReader(binary, env, homeRoot, productVersion), giveUp = () => reader.end(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
    signal.addEventListener("abort", giveUp, { once: true });
    try { return await work(reader); }
    finally { signal.removeEventListener("abort", giveUp); reader.end(new Error("Read")); }
  };

  return {
    async codexThreadList(root: string, cursor: string | null, signal: AbortSignal): Promise<CodexThreadListResponse> {
      const raw = await reading(root, signal, reader => reader.read("thread/list", { limit: THREADS_PER_PAGE, ...(cursor ? { cursor } : {}) }));
      const list = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.threads) ? raw.threads : [];
      const threads: CodexThreadListResponse["threads"] = [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id : null;
        if (!id || !EXTERNAL_SESSION_NATIVE_ID_PATTERN.test(id)) continue;
        const updatedRaw = rec.updatedAt ?? rec.updated_at ?? rec.createdAt ?? rec.created_at;
        const updatedAt = typeof updatedRaw === "number"
          ? new Date(updatedRaw * (updatedRaw < 10_000_000_000 ? 1000 : 1)).toISOString()
          : typeof updatedRaw === "string" && !Number.isNaN(Date.parse(updatedRaw))
            ? new Date(updatedRaw).toISOString()
            : new Date(0).toISOString();
        const sourceObj = rec.source && typeof rec.source === "object" ? (rec.source as Record<string, unknown>) : null;
        const subAgent = sourceObj?.subAgent && typeof sourceObj.subAgent === "object" ? (sourceObj.subAgent as Record<string, unknown>) : null;
        const threadSpawn = subAgent?.threadSpawn && typeof subAgent.threadSpawn === "object" ? (subAgent.threadSpawn as Record<string, unknown>) : null;
        const parentId = typeof threadSpawn?.parentThreadId === "string"
          ? threadSpawn.parentThreadId
          : typeof rec.parent_thread_id === "string" ? rec.parent_thread_id : null;
        const said = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
        const name = said(rec.name), preview = name ? null : said(rec.preview);
        threads.push({
          id, title: name ?? preview ?? said(rec.title), ...(preview ? { unnamed: true as const } : {}), cwd: typeof rec.cwd === "string" ? rec.cwd : null,
          updated_at: updatedAt, activity: mapCodexStatus(rec.status), parent_thread_id: parentId,
        });
      }
      const nextCursor = typeof raw?.nextCursor === "string" && raw.nextCursor ? raw.nextCursor
        : typeof raw?.next_cursor === "string" && raw.next_cursor ? raw.next_cursor : null;
      return { threads, next_cursor: nextCursor };
    },
    async codexThreadRead(root: string, nativeId: string, signal: AbortSignal, from?: { position: string } | { since: string }): Promise<CodexThreadReadResponse> {
      if (!EXTERNAL_SESSION_NATIVE_ID_PATTERN.test(nativeId) || nativeId.startsWith("-")) {
        throw sessionsErrors.not_allowed("Invalid Codex thread ID", { key: "common.error.forbidden" });
      }
      const isFrom = (turn: Record<string, unknown>) => from !== undefined
        && ("position" in from ? from.position.startsWith(`${String(turn.id)}:`) : (isoOf(turn.startedAt) ?? "") < from.since);
      const turns: Array<Record<string, unknown>> = [];
      let cursor: string | null = null, limit = TURNS_PER_PAGE, bytes = 0, reached: CodexThreadReadResponse["reached"] = "start";
      // Newest first, so what is left out of a thread too long to read whole is its beginning.
      await reading(root, signal, async reader => {
        for (;;) {
          let page: Record<string, unknown>;
          try {
            page = await reader.read("thread/turns/list", { threadId: nativeId, itemsView: "full", sortDirection: "desc", limit, ...(cursor ? { cursor } : {}) });
          } catch (error) {
            // Turns this long are asked for one at a time; one that is too long by itself is refused.
            if (limit === 1 || !(error instanceof ActionError) || error.code !== "sessions.material_too_large") throw error;
            limit = 1;
            continue;
          }
          const data = Array.isArray(page.data) ? page.data.filter(isRecord) : [];
          bytes += Buffer.byteLength(JSON.stringify(data));
          turns.push(...data);
          cursor = typeof page.nextCursor === "string" && page.nextCursor && data.length ? page.nextCursor : null;
          if (data.some(isFrom)) { reached = "from"; break; }
          if (!cursor) break;
          if (bytes > EXTERNAL_SESSION_FILE_MAX_BYTES) { reached = "limit"; break; }
        }
      });
      const [last] = turns;
      return {
        // A turn under way in another process looks like one that was cut off: neither has an end.
        activity: !last ? "unknown" : last.status === "inProgress" ? "running" : typeof last.completedAt === "number" ? "idle" : "unknown",
        entries: turns.reverse().flatMap(parseCodexTurn), reached,
      };
    },
  };
}
