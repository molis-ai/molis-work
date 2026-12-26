import type { ChildProcessByStdio } from "node:child_process";
import { constants, existsSync, lstatSync, promises as fs, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { Readable, type Writable } from "node:stream";
import {
  EXTERNAL_SESSION_NATIVE_ID_PATTERN, EXTERNAL_TOOLS,
  type ExternalToolEntry, type ExternalToolPath,
} from "@molis-ai/molis-work-contracts/platform/external-tools";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import {
  sessionsErrors,
  type ExternalSessionActivity, type ExternalSessionEntry,
} from "@molis-ai/molis-work-contracts/services/sessions";
import {
  readSessionSourceFailure, sessionSourceFailure,
  type CodexThreadListResponse, type CodexThreadReadResponse, type SessionDirectoryEntry,
  type SessionPortFailureKind, type SessionsPorts,
} from "../ports.js";
import { endProgram, startProgram } from "@molis-ai/molis-work-host-base";

// ---- Session source failure mapping ----

const sourceWords = {
  tool_missing: "workbench.sessions.reason-tool-missing",
  version_mismatch: "workbench.sessions.reason-version-mismatch",
  timed_out: "workbench.sessions.reason-timed-out",
  read_error: "workbench.sessions.reason-read-error",
  parse_error: "workbench.sessions.reason-parse-error",
  login_expired: "workbench.sessions.reason-login-expired",
  connection_removed: "workbench.sessions.reason-connection-removed",
  account_changed: "workbench.sessions.reason-account-changed",
} as const satisfies Record<SessionPortFailureKind, string>;

/** Sessions owns the code, retry policy and failure details. The local reader supplies its explanation. */
export function sourceFailure(kind: SessionPortFailureKind, diagnostic: string, retryable: boolean, text_key: string = sourceWords[kind]) {
  return Object.assign(sessionSourceFailure(kind, diagnostic, retryable), { text_key });
}

// ---- Contained file roots port (S-sessions-read-roots) ----

function isInsideRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + path.sep);
}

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
      if (!isInsideRoot(realBase, resolved)) return { root: "", exists: false, valid: false };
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
    if (allowMissing && (error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw sourceFailure("read_error", "External tool directory missing or unreadable", false);
  }

  const lexical = relative ? path.resolve(realRoot, relative) : realRoot;
  if (!isInsideRoot(realRoot, lexical)) {
    throw sourceFailure("read_error", "Session path outside declared root", false);
  }

  let lstat;
  try {
    lstat = await fs.lstat(lexical);
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw sourceFailure("read_error", "Session record missing or unreadable", false);
  }

  if (lstat.isSymbolicLink()) {
    let realTarget: string;
    try {
      realTarget = await fs.realpath(lexical);
    } catch {
      throw sourceFailure("read_error", "Invalid session symlink target", false);
    }
    if (!isInsideRoot(realRoot, realTarget)) {
      throw sourceFailure("read_error", "Session symlink outside declared root", false);
    }
    return { realRoot, realTarget };
  }

  let realTarget: string;
  try {
    realTarget = await fs.realpath(lexical);
  } catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw sourceFailure("read_error", "Cannot resolve session path", false);
  }
  if (!isInsideRoot(realRoot, realTarget)) {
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
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
        throw sourceFailure("read_error", "Cannot enumerate external sessions", false);
      }
      const result: SessionDirectoryEntry[] = [];
      for (const dirent of entries) {
        signal.throwIfAborted();
        let childReal: string;
        try {
          childReal = await fs.realpath(path.join(resolved.realTarget, dirent.name));
        } catch {
          continue;
        }
        if (!isInsideRoot(resolved.realRoot, childReal)) continue;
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
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw sourceFailure("read_error", "Cannot stat session file", false);
      }
    },
    async open(root: string, relative: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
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
      return Readable.toWeb(handle.createReadStream({ signal })) as ReadableStream<Uint8Array>;
    },
  };
}

// ---- Codex app-server RPC port ----

const COMMAND_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const UNREAD_ATTACHMENT_NOTE = "[附件未读取]";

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

async function callCodexAppServer<T>(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  productVersion: string,
  method: "thread/list" | "thread/read",
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const child = startProgram<ChildProcessByStdio<Writable, Readable, null>>(binary, ["app-server"], { stdio: ["pipe", "pipe", "ignore"], cwd, env });
    let settled = false, buffer = "", totalBytes = 0;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      void endProgram(child);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true; cleanup(); rejectPromise(err);
    };
    const succeed = (val: T) => {
      if (settled) return;
      settled = true; cleanup(); resolvePromise(val);
    };
    const writeLine = (payload: Record<string, unknown>) => {
      if (settled) return;
      if (child.stdin.destroyed || !child.stdin.writable) { fail(sourceFailure("read_error", "Codex input stream not writable", true)); return; }
      try { child.stdin.write(`${JSON.stringify(payload)}\n`); }
      catch { fail(sourceFailure("read_error", "Codex request write failed", true)); }
    };

    const onAbort = () => fail(signal.reason instanceof Error ? signal.reason : new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });

    child.on("error", () => fail(sourceFailure("read_error", "Could not start Codex app-server", true)));
    child.stdin.on("error", () => fail(sourceFailure("read_error", "Codex input stream interrupted", true)));
    child.stdout.on("error", () => fail(sourceFailure("read_error", "Codex output stream interrupted", true)));

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled) return;
      totalBytes += Buffer.byteLength(chunk, "utf8");
      if (totalBytes > COMMAND_MAX_BUFFER_BYTES) {
        fail(method === "thread/read" ? sessionsErrors.material_too_large("Codex thread exceeds the protocol buffer", { key: "workbench.sessions.error.thread-too-large" })
          : sourceFailure("read_error", "Codex response exceeds buffer limit", false));
        return;
      }
      buffer += chunk;
      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx >= 0) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        newlineIdx = buffer.indexOf("\n");
        if (!line) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(line); }
        catch { fail(sourceFailure("parse_error", "Invalid JSON from Codex app-server", false)); return; }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          fail(sourceFailure("parse_error", "Expected an object from Codex app-server", false));
          return;
        }
        const msg = parsed as Record<string, unknown>;
        if (msg.id === 1) {
          if (msg.error) { fail(sourceFailure("version_mismatch", "Codex initialization failed", false)); return; }
          writeLine({ jsonrpc: "2.0", method: "initialized", params: {} });
          writeLine({ jsonrpc: "2.0", id: 2, method, params });
        } else if (msg.id === 2) {
          if (msg.error) { fail(sourceFailure("read_error", "Codex read failed", false)); return; }
          succeed(msg.result as T);
          return;
        }
      }
    });

    child.on("close", () => { if (!settled) fail(sourceFailure("read_error", "Codex exited before replying", true)); });
    writeLine({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "molis-work", version: productVersion } } });
  });
}

function parseCodexThreadItems(turns: readonly unknown[]): ExternalSessionEntry[] {
  const entries: ExternalSessionEntry[] = [];
  let seq = 0;
  for (let tIdx = 0; tIdx < turns.length; tIdx++) {
    const turn = turns[tIdx];
    if (!turn || typeof turn !== "object") continue;
    const items = Array.isArray((turn as Record<string, unknown>).items) ? ((turn as Record<string, unknown>).items as unknown[]) : [];
    for (let iIdx = 0; iIdx < items.length; iIdx++) {
      const item = items[iIdx];
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const type = typeof rec.type === "string" ? rec.type : "";
      if (type === "reasoning" || type === "thinking") continue;
      const position = `turn:${tIdx}:item:${iIdx}:seq:${seq++}`;
      if (type === "userMessage" || type === "user_message") {
        const content = Array.isArray(rec.content) ? rec.content : [];
        const parts: string[] = [];
        for (const part of content) {
          if (!part || typeof part !== "object") continue;
          const p = part as Record<string, unknown>;
          if (p.type === "text" && typeof p.text === "string") parts.push(p.text);
          else if (p.type === "image" || p.type === "localImage" || p.type === "file") parts.push(UNREAD_ATTACHMENT_NOTE);
        }
        const joined = parts.length > 0 ? parts.join("\n") : (typeof rec.text === "string" ? rec.text : "");
        if (!joined) continue;
        entries.push({ position, role: "you", at: null, text: joined, truncated: false });
      } else if (type === "agentMessage" || type === "assistant_message") {
        const textVal = typeof rec.text === "string" ? rec.text : "";
        if (!textVal) continue;
        entries.push({ position, role: "tool", at: null, text: textVal, truncated: false });
      } else if (type === "commandExecution" || type === "mcpToolCall" || type === "fileChange") {
        const label = typeof rec.command === "string" ? rec.command : typeof rec.tool === "string" ? rec.tool : type;
        const out = typeof rec.aggregatedOutput === "string" ? rec.aggregatedOutput : typeof rec.output === "string" ? rec.output : "";
        const stepText = out ? `${label}\n${out}` : label;
        const rawStatus = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
        const stepStatus: "ok" | "failed" | "unknown" =
          rawStatus === "completed" || rawStatus === "ok" || rawStatus === "succeeded" ? "ok"
            : rawStatus === "failed" || rawStatus === "error" || rawStatus === "declined" ? "failed" : "unknown";
        entries.push({ position, role: "tool_step", at: null, text: stepText, truncated: false, step: { name: codexStepName(rec) ?? type, status: stepStatus } });
      }
    }
  }
  return entries;
}

export function createCodexProtocolsPort(params: {
  homeRoot: string;
  sourceEnv: NodeJS.ProcessEnv;
  productVersion: string;
  resolveBinary: (tool: ExternalToolEntry, env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<{ binary: string; env: NodeJS.ProcessEnv }>;
}): SessionsPorts["protocols"] {
  const { homeRoot, sourceEnv, productVersion, resolveBinary } = params;
  const codexTool = EXTERNAL_TOOLS.find(item => item.id === "codex");

  const readThread = async (root: string, nativeId: string, signal: AbortSignal): Promise<{ thread: Record<string, unknown>; turns: unknown[] }> => {
    if (!EXTERNAL_SESSION_NATIVE_ID_PATTERN.test(nativeId) || nativeId.startsWith("-")) {
      throw sessionsErrors.not_allowed("Invalid Codex thread ID", { key: "common.error.forbidden" });
    }
    if (!codexTool) throw sessionsErrors.source_unsupported("Missing Codex tool registration", { key: "common.error.unavailable" });
    const { binary, env } = await resolveBinary(codexTool, root ? { ...sourceEnv, CODEX_HOME: root } : sourceEnv, signal);
    const raw = await callCodexAppServer<Record<string, unknown>>(
      binary, env, homeRoot, productVersion, "thread/read", { threadId: nativeId, includeTurns: true }, signal,
    );
    const thread = raw?.thread && typeof raw.thread === "object" ? (raw.thread as Record<string, unknown>) : raw;
    const turns = Array.isArray(thread?.turns) ? thread.turns : [];
    return { thread, turns };
  };

  return {
    async codexThreadList(root: string, cursor: string | null, signal: AbortSignal): Promise<CodexThreadListResponse> {
      if (!codexTool) throw sessionsErrors.source_unsupported("Missing Codex tool registration", { key: "common.error.unavailable" });
      const { binary, env } = await resolveBinary(codexTool, root ? { ...sourceEnv, CODEX_HOME: root } : sourceEnv, signal);
      const raw = await callCodexAppServer<Record<string, unknown>>(
        binary, env, homeRoot, productVersion, "thread/list", { limit: 50, ...(cursor ? { cursor } : {}) }, signal,
      );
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
        const titleRaw = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim()
          : typeof rec.preview === "string" && rec.preview.trim() ? rec.preview.trim()
            : typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : null;
        threads.push({
          id, title: titleRaw, cwd: typeof rec.cwd === "string" ? rec.cwd : null,
          updated_at: updatedAt, activity: mapCodexStatus(rec.status), parent_thread_id: parentId,
        });
      }
      const nextCursor = typeof raw?.nextCursor === "string" && raw.nextCursor ? raw.nextCursor
        : typeof raw?.next_cursor === "string" && raw.next_cursor ? raw.next_cursor : null;
      return { threads, next_cursor: nextCursor };
    },
    async codexThreadRead(root: string, nativeId: string, signal: AbortSignal): Promise<CodexThreadReadResponse> {
      const { thread, turns } = await readThread(root, nativeId, signal);
      return { activity: mapCodexStatus(thread?.status), entries: parseCodexThreadItems(turns) };
    },
    async codexThreadMessageIds(root: string, nativeId: string, signal: AbortSignal): Promise<ReadonlySet<string>> {
      const ids = new Set<string>();
      for (const turn of (await readThread(root, nativeId, signal)).turns) {
        for (const item of isRecord(turn) && Array.isArray(turn.items) ? turn.items : []) {
          if (isRecord(item) && item.type === "userMessage" && typeof item.clientId === "string") ids.add(item.clientId);
        }
      }
      return ids;
    },
  };
}
