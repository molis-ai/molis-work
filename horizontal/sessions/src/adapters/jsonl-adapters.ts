import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_SESSION_FILE_MAX_BYTES, sessionsErrors as errors, type ExternalSessionEntry } from "@molis-ai/molis-work-contracts/services/sessions";
import { isRecord, compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type { AdapterDiscoveryBatch, AdapterNews, AdapterReadOutput, AdapterSourceContext, ExternalSessionSourceAdapter, SessionsPorts } from "../ports.js";
import {
  DISCOVERY_BATCH_SIZE,
  DISCOVERY_SCAN_BYTES,
  buildCliResumeTarget,
  createTranscriptAccumulator,
  discoveryCursor,
  extractFirstUserText,
  extractJsonlMetadata,
  fileMetadata,
  finalizeTranscript,
  findJsonlSessionFile,
  isValidNativeId,
  makeEntry,
  newsOfWhole,
  nextDiscoveryCursor,
  normalizeIsoTimestamp,
  normalizeTitle,
  paginateAndSearchTranscript,
  parseMessageJsonlLines,
  passFiles,
  readJsonlLines,
  readLineNews,
  readWholeTextBounded,
  recordSession,
  sessionFileTooLarge,
  walkFilesUnderRoot,
  type JsonlLineRecord,
  type JsonlReadStop,
  type ParsedTranscriptResult,
} from "./shared.js";

interface JsonlAdapterSpec<TCheck extends { candidate: boolean; stem: string }> {
  name: string;
  maxDepth: number;
  scanBytes?: number;
  classify(relative: string, fileName: string): TCheck;
  skipIfStopped?: boolean;
  skipSidechainOnly?: boolean;
  requireValidStem?: boolean;
  isSubagent?: (check: TCheck) => boolean;
  parentFor?: (check: TCheck, meta: ReturnType<typeof extractJsonlMetadata>, lines: readonly JsonlLineRecord[]) => string | null;
  nativeIdFor?: (check: TCheck, meta: ReturnType<typeof extractJsonlMetadata>) => string | null;
  allowMetadataFallback?: (check: TCheck) => boolean;
  historyScanBytes?: number;
  /** The id of the message a record is, where Molis can send one and the tool keeps the id it gave. */
  messageIdOf?: (record: Record<string, unknown>) => string | null;
  parseLines?: (lines: readonly JsonlLineRecord[], stopped: JsonlReadStop | null, subagent: boolean, alone?: boolean) => ParsedTranscriptResult;
}

function createJsonlAdapter<TCheck extends { candidate: boolean; stem: string }>(spec: JsonlAdapterSpec<TCheck>): ExternalSessionSourceAdapter {
  const parse = spec.parseLines ?? parseMessageJsonlLines;
  return {
    async discoverPage(context, cursor, signal, alreadyRead): Promise<AdapterDiscoveryBatch> {
      if (!context.root) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
      const previous = discoveryCursor(cursor, alreadyRead), at = { ...context, root: context.root };
      const walked = await passFiles(at, previous.offset === 0, spec.maxDepth, signal);
      const candidates = walked.files.filter(item => spec.classify(item.relative, item.entry.name).candidate);
      const batch = candidates.slice(previous.offset, previous.offset + DISCOVERY_BATCH_SIZE);
      let skippedCount = previous.offset === 0 ? walked.skipped : 0;
      let unsupportedVersionFiles = 0;
      const sessions: AdapterDiscoveryBatch["sessions"] = [];

      for (const item of batch) {
        signal.throwIfAborted();
        const check = spec.classify(item.relative, item.entry.name);
        if (spec.requireValidStem && !isValidNativeId(check.stem)) { skippedCount++; continue; }
        const subagent = spec.isSubagent?.(check) ?? false;
        try {
          const { meta, parent, same, stopped } = await fileMetadata(at, item, signal, {
            subagent, scanBytes: spec.scanBytes, parentOf: (read, lines) => spec.parentFor ? spec.parentFor(check, read, lines) : read.forkedFrom,
          });
          if (spec.skipIfStopped && stopped) { skippedCount++; continue; }
          if (meta.validJsonCount === 0 || (spec.skipSidechainOnly && meta.sidechainOnly) || !meta.hasSessionContent) {
            if (!meta.hasSessionContent && meta.unsupportedVersionCount > 0) unsupportedVersionFiles++;
            skippedCount++;
            continue;
          }
          const nativeId = spec.nativeIdFor
            ? spec.nativeIdFor(check, meta)
            : (meta.sessionId && isValidNativeId(meta.sessionId) ? meta.sessionId : check.stem);
          if (!nativeId || !isValidNativeId(nativeId)) { skippedCount++; continue; }
          sessions.push({
            native_id: nativeId,
            title: meta.title,
            directory: meta.cwd,
            last_activity_at: meta.lastActivityAt,
            activity: "unknown",
            forked_from_native_id: parent,
            same,
            ...(subagent ? { subagent: true as const } : {}),
            return_target: subagent ? null : buildCliResumeTarget(context.tool, nativeId),
          });
        } catch (error) {
          if (signal.aborted) throw error;
          skippedCount++;
        }
      }
      return {
        sessions, skipped_count: skippedCount,
        next_cursor: nextDiscoveryCursor(previous, batch.length, candidates.length, sessions.length, unsupportedVersionFiles, spec.name),
        total: candidates.length,
      };
    },

    async readHistory(context, nativeId, input, signal): Promise<AdapterReadOutput> {
      if (!context.root || !isValidNativeId(nativeId)) {
        throw errors.not_found("Missing session root or invalid native session ID", { key: "common.error.not-found" });
      }
      const matched = await findJsonlSessionFile(context.ports, context.root, nativeId, spec.classify, signal, spec.maxDepth, {
        allowMetadataFallback: spec.allowMetadataFallback,
        scanBytes: spec.historyScanBytes,
      });
      if (!matched) throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
      signal.throwIfAborted();
      const stream = await context.ports.files.open(context.root, matched.relative, signal);
      const { lines, stopped } = await readJsonlLines(stream, signal);
      return paginateAndSearchTranscript(parse(lines, stopped, spec.isSubagent?.(matched.check) ?? false), input);
    },

    async readNews(context, nativeId, from, signal): Promise<AdapterNews> {
      const matched = context.root && isValidNativeId(nativeId) ? await findJsonlSessionFile(context.ports, context.root, nativeId, spec.classify, signal, spec.maxDepth, {
        allowMetadataFallback: spec.allowMetadataFallback, scanBytes: spec.historyScanBytes,
      }) : null;
      if (!matched) throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
      const news = await readLineNews(context.ports.files, context.root!, matched.relative, from, signal, line => {
        // Each line by itself: one that cannot be read keeps none of the others.
        const { entries } = parse([line], null, false, true);
        if (!entries.length) return [];
        const message_id = spec.messageIdOf?.(JSON.parse(line.line) as Record<string, unknown>) ?? null;
        return entries.map(({ position, role, at }) => ({ position, role, at, message_id }));
      });
      return { ...news, over: null };
    },
  };
}

/** A session file, or a subagent's trajectory beside its session (`<project>/<session>/subagents/agent-<id>.jsonl`). */
function isClaudeSessionJsonl(relative: string, fileName: string): { candidate: boolean; stem: string; parent?: string } {
  if (!fileName.endsWith(".jsonl")) return { candidate: false, stem: "" };
  const stem = fileName.slice(0, -".jsonl".length);
  const parts = relative.split("/");
  if (parts.length === 4 && parts[2] === "subagents" && fileName.startsWith("agent-")) {
    return isValidNativeId(parts[1]) ? { candidate: true, stem, parent: parts[1] } : { candidate: false, stem: "" };
  }
  if (relative.includes("/subagents/") || fileName.startsWith("agent-")) return { candidate: false, stem: "" };
  return { candidate: true, stem };
}

const claudeSessions = createJsonlAdapter({
  name: "Claude Code",
  maxDepth: 3,
  classify: isClaudeSessionJsonl,
  skipIfStopped: true,
  skipSidechainOnly: true,
  requireValidStem: true,
  isSubagent: check => check.parent !== undefined,
  parentFor: (check, meta) => check.parent ?? meta.forkedFrom,
  nativeIdFor: (check, meta) => (check.parent ? check.stem : meta.sessionId && isValidNativeId(meta.sessionId) ? meta.sessionId : check.stem),
  allowMetadataFallback: check => check.parent === undefined,
  messageIdOf: record => record.type === "user" && typeof record.uuid === "string" ? record.uuid : null,
});

/** The sessions some process has open right now, by id: `true` while it works or waits for an answer. `null` when this version cannot list them. */
async function openClaudeSessions(context: AdapterSourceContext, signal: AbortSignal): Promise<ReadonlyMap<string, boolean> | null> {
  const route = context.tool.sessions.running;
  if (route.via !== "command") return null;
  try {
    const result = await context.ports.commands.run(context.entry_id, route.argv, signal);
    const listed: unknown = result.exit_code === 0 ? JSON.parse(result.stdout) : null;
    if (!Array.isArray(listed)) return null;
    return new Map(listed.flatMap(item => isRecord(item) && typeof item.sessionId === "string" ? [[item.sessionId, item.status !== "idle"] as const] : []));
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

export const claudeCodeAdapter: ExternalSessionSourceAdapter = {
  ...claudeSessions,
  async discoverPage(context, cursor, signal, alreadyRead) {
    const page = await claudeSessions.discoverPage(context, cursor, signal, alreadyRead);
    const open = page.sessions.length ? await (context.files ? context.files.open ??= openClaudeSessions(context, signal) : openClaudeSessions(context, signal)) : null;
    return open ? { ...page, sessions: page.sessions.map(item => ({ ...item, activity: open.get(item.native_id) ? "running" as const : "idle" as const })) } : page;
  },
  async openElsewhere(context, nativeId, signal) {
    return (await openClaudeSessions(context, signal))?.has(nativeId) ?? null;
  },
  async hasMessage(context, nativeId, messageId, signal) {
    if (!context.root || !isValidNativeId(nativeId)) return false;
    const matched = await findJsonlSessionFile(context.ports, context.root, nativeId, isClaudeSessionJsonl, signal, 3, { allowMetadataFallback: check => check.parent === undefined });
    if (!matched) return false;
    const { lines } = await readJsonlLines(await context.ports.files.open(context.root, matched.relative, signal), signal);
    return lines.some(({ line }) => {
      if (!line.includes(messageId)) return false;
      const record: unknown = JSON.parse(line);
      return isRecord(record) && record.type === "user" && record.uuid === messageId;
    });
  },
};

// Decision 90, C-02/C-03: exact credential filenames veto reads during discovery and history lookup.
const MINIMAX_CREDENTIAL_FILES = new Set(["auth.jsonl", "auth-token.jsonl", "credential.jsonl", "credentials.jsonl", "token.jsonl", "tokens.jsonl"]);

export const minimaxCodeAdapter = createJsonlAdapter({
  name: "MiniMax Code",
  maxDepth: 4,
  scanBytes: DISCOVERY_SCAN_BYTES,
  requireValidStem: true,
  classify: (_relative, fileName) =>
    !fileName.endsWith(".jsonl") || MINIMAX_CREDENTIAL_FILES.has(fileName.toLowerCase())
      ? { candidate: false, stem: "" }
      : { candidate: true, stem: fileName.slice(0, -".jsonl".length) },
});

export const qoderCnAdapter = createJsonlAdapter({
  name: "Qoder",
  maxDepth: 4,
  scanBytes: DISCOVERY_SCAN_BYTES,
  requireValidStem: true,
  classify: (relative, fileName) =>
    !fileName.endsWith(".jsonl") || relative.includes("/subagents/") || fileName.startsWith("agent-")
      ? { candidate: false, stem: "" }
      : { candidate: true, stem: fileName.slice(0, -".jsonl".length) },
});

function extractPiNativeIdFromStem(stem: string): string {
  const underscoreIdx = stem.indexOf("_");
  if (underscoreIdx > 0) {
    const after = stem.slice(underscoreIdx + 1);
    if (isValidNativeId(after)) return after;
  }
  return stem;
}

function extractPiForkParent(rawParent: unknown): string | null {
  if (typeof rawParent !== "string" || !rawParent.trim()) return null;
  if (isValidNativeId(rawParent)) return rawParent;
  const base = rawParent.split(/[\\/]/u).pop() ?? "";
  if (!base.endsWith(".jsonl")) return null;
  const candidate = extractPiNativeIdFromStem(base.slice(0, -".jsonl".length));
  return isValidNativeId(candidate) ? candidate : null;
}

function parsePiJsonlLines(lines: readonly JsonlLineRecord[], initialStopped: JsonlReadStop | null, _subagent = false, alone = false): ParsedTranscriptResult {
  const acc = createTranscriptAccumulator(alone);
  let partialStop: ParsedTranscriptResult["partial_stop"] = null;
  let nonEmptyLines = 0, parseErrors = 0;
  for (const record of lines) {
    const trimmed = record.line.trim();
    if (!trimmed) continue;
    nonEmptyLines++;
    let obj: unknown;
    try { obj = JSON.parse(trimmed); } catch {
      parseErrors++;
      if (acc.entries.length > 0) {
        partialStop = { code: "sessions.version_unreadable", at: acc.entries[acc.entries.length - 1]!.position, retryable: false };
        break;
      }
      continue;
    }
    if (!isRecord(obj) || obj.type === "session" || obj.type === "model_change" || obj.type === "thinking_level_change") continue;
    const at = normalizeIsoTimestamp(obj.timestamp ?? obj.created_at);
    const msg = isRecord(obj.message) ? obj.message : obj;
    const role = typeof msg.role === "string" ? msg.role : typeof obj.type === "string" ? obj.type : "";
    const push = acc.recordPush(record);
    if (role === "toolResult") {
      acc.pairToolResult(
        typeof msg.toolCallId === "string" ? msg.toolCallId : undefined,
        typeof msg.toolName === "string" ? msg.toolName : "tool",
        msg.isError === true, msg.content, at, push,
      );
      continue;
    }
    if (typeof msg.content === "string" && msg.content.trim()) {
      push({ role: role === "user" ? "you" : role === "system" ? "note" : "tool", at, text: msg.content });
    } else if (Array.isArray(msg.content)) {
      acc.appendBlocks(msg.content, role, at, push, false);
    }
  }
  return finalizeTranscript(acc, partialStop, initialStopped, nonEmptyLines > 0 && parseErrors === nonEmptyLines);
}

export const piAgentAdapter = createJsonlAdapter({
  name: "Pi Agent",
  maxDepth: 4,
  scanBytes: DISCOVERY_SCAN_BYTES,
  historyScanBytes: 32 * 1024,
  classify: (_relative, fileName) =>
    fileName.endsWith(".jsonl") ? { candidate: true, stem: extractPiNativeIdFromStem(fileName.slice(0, -".jsonl".length)) } : { candidate: false, stem: "" },
  parentFor: (_check, meta, lines) => {
    if (meta.forkedFrom || lines.length === 0) return meta.forkedFrom;
    try {
      const first = JSON.parse(lines[0]!.line) as unknown;
      return isRecord(first) ? extractPiForkParent(first.parentSession) : null;
    } catch {
      return null;
    }
  },
  parseLines: (lines, stopped) => parsePiJsonlLines(lines, stopped),
});

interface KimiSessionFiles { dir: string; context: string | null; wire: string | null; metadata: string | null; state: string | null; mtime: number; stamp: string }

function collectKimiSessions(files: readonly { relative: string; entry: { name: string; size: number; mtime_ms: number } }[]): KimiSessionFiles[] {
  const byDir = new Map<string, KimiSessionFiles>();
  for (const item of files) {
    const name = item.entry.name;
    if (name !== "context.jsonl" && name !== "wire.jsonl" && name !== "metadata.json" && name !== "state.json") continue;
    const parts = item.relative.split("/");
    if (parts.length < 2) continue;
    const dir = parts.slice(0, -1).join("/");
    const record = byDir.get(dir) ?? { dir, context: null, wire: null, metadata: null, state: null, mtime: 0, stamp: "" };
    if (name === "context.jsonl") record.context = item.relative;
    else if (name === "wire.jsonl") record.wire = item.relative;
    else if (name === "metadata.json") record.metadata = item.relative;
    else record.state = item.relative;
    record.mtime = Math.max(record.mtime, item.entry.mtime_ms);
    record.stamp += `${name}:${item.entry.size}:${item.entry.mtime_ms};`;
    byDir.set(dir, record);
  }
  return [...byDir.values()].filter(r => r.context !== null || r.wire !== null).sort((a, b) => b.mtime - a.mtime || compareCodeUnits(a.dir, b.dir));
}

const kimiNativeIdFromDir = (dir: string) => dir.split("/").pop() ?? "";

async function readKimiMetadata(context: AdapterSourceContext, relative: string | null, signal: AbortSignal) {
  let raw: Record<string, unknown> | null = null;
  if (relative && context.root && await context.ports.files.stat(context.root, relative, signal)) {
    try {
      const stream = await context.ports.files.open(context.root, relative, signal);
      const parsed = JSON.parse((await readWholeTextBounded(stream, signal, 64 * 1024)).text) as unknown;
      if (isRecord(parsed)) raw = parsed;
    } catch { /* ignore unreadable sidecar */ }
  }
  if (!raw) return { sessionId: null, title: null, directory: null, updatedAt: null, forkedFrom: null };
  const rawId = raw.session_id ?? raw.sessionId ?? raw.id;
  const rawParent = raw.parentSession ?? raw.forkedFrom ?? raw.forked_from;
  const rawDir = raw.work_dir ?? raw.workdir ?? raw.cwd ?? raw.workingDirectory;
  return {
    sessionId: typeof rawId === "string" && isValidNativeId(rawId) ? rawId : null,
    title: normalizeTitle(raw.title ?? raw.name),
    directory: typeof rawDir === "string" && rawDir.trim() ? rawDir.trim() : null,
    updatedAt: normalizeIsoTimestamp(raw.updated_at ?? raw.last_updated),
    forkedFrom: typeof rawParent === "string" && isValidNativeId(rawParent) ? rawParent : null,
  };
}

async function readKimiTranscript(context: AdapterSourceContext, relative: string, signal: AbortSignal, discovery: boolean, fallbackMtimeMs = 0) {
  if (!context.root) throw errors.not_found("Missing session root", { key: "common.error.not-found" });
  const { lines, stopped } = await readJsonlLines(await context.ports.files.open(context.root, relative, signal), signal, discovery ? DISCOVERY_SCAN_BYTES : undefined);
  return { meta: extractJsonlMetadata(lines, fallbackMtimeMs), parsed: discovery ? null : parseMessageJsonlLines(lines, stopped) };
}

export const kimiCodeAdapter: ExternalSessionSourceAdapter = {
  async discoverPage(context, cursor, signal, alreadyRead): Promise<AdapterDiscoveryBatch> {
    if (!context.root) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    const previous = discoveryCursor(cursor, alreadyRead);
    const walked = await passFiles({ ...context, root: context.root }, previous.offset === 0, 4, signal);
    const candidates = collectKimiSessions(walked.files);
    const batch = candidates.slice(previous.offset, previous.offset + DISCOVERY_BATCH_SIZE);
    let skippedCount = previous.offset === 0 ? walked.skipped : 0, unsupportedVersionFiles = 0;
    const sessions: AdapterDiscoveryBatch["sessions"] = [];

    for (const candidate of batch) {
      signal.throwIfAborted();
      const stem = kimiNativeIdFromDir(candidate.dir);
      try {
        const session = await recordSession(context, candidate.dir, candidate.stamp, async () => {
          const metadata = await readKimiMetadata(context, candidate.state ?? candidate.metadata, signal);
          let parsed = await readKimiTranscript(context, candidate.context ?? candidate.wire!, signal, true, candidate.mtime);
          if (!parsed.meta.hasSessionContent && candidate.wire && candidate.context) {
            const wire = await readKimiTranscript(context, candidate.wire, signal, true, candidate.mtime);
            if (wire.meta.hasSessionContent) parsed = wire;
          }
          if (!parsed.meta.hasSessionContent) {
            return parsed.meta.unsupportedVersionCount > 0 ? "unsupported" : "none";
          }
          const nativeId = metadata.sessionId ?? (parsed.meta.sessionId && isValidNativeId(parsed.meta.sessionId) ? parsed.meta.sessionId : null) ?? (isValidNativeId(stem) ? stem : null);
          if (!nativeId) return "none";
          const lastActivity = metadata.updatedAt && metadata.updatedAt > parsed.meta.lastActivityAt ? metadata.updatedAt : parsed.meta.lastActivityAt;
          return {
            native_id: nativeId, title: metadata.title ?? parsed.meta.title, directory: metadata.directory ?? parsed.meta.cwd,
            last_activity_at: lastActivity, activity: "unknown", forked_from_native_id: metadata.forkedFrom ?? parsed.meta.forkedFrom,
            return_target: buildCliResumeTarget(context.tool, nativeId),
          };
        });
        if (typeof session !== "string") sessions.push(session);
        else { skippedCount++; if (session === "unsupported") unsupportedVersionFiles++; }
      } catch (error) {
        if (signal.aborted) throw error;
        skippedCount++;
      }
    }
    return {
      sessions, skipped_count: skippedCount,
      next_cursor: nextDiscoveryCursor(previous, batch.length, candidates.length, sessions.length, unsupportedVersionFiles, "Kimi Code"),
      total: candidates.length,
    };
  },

  async readHistory(context, nativeId, input, signal): Promise<AdapterReadOutput> {
    return paginateAndSearchTranscript(await kimiTranscript(context, nativeId, signal), input);
  },
  async readNews(context, nativeId, from, signal) {
    return newsOfWhole((await kimiTranscript(context, nativeId, signal)).entries, from);
  },
};

async function kimiTranscript(context: AdapterSourceContext, nativeId: string, signal: AbortSignal): Promise<ParsedTranscriptResult> {
  if (!context.root || !isValidNativeId(nativeId)) throw errors.not_found("Missing session root or invalid native session ID", { key: "common.error.not-found" });
  const candidates = collectKimiSessions((await walkFilesUnderRoot(context.ports, context.root, signal, 4)).files);
  let matched: KimiSessionFiles | null = null;
  for (const candidate of candidates) {
    if (kimiNativeIdFromDir(candidate.dir) === nativeId
      || (await readKimiMetadata(context, candidate.state ?? candidate.metadata, signal)).sessionId === nativeId
      || (await readKimiTranscript(context, candidate.context ?? candidate.wire!, signal, true)).meta.sessionId === nativeId) {
      matched = candidate;
      break;
    }
  }
  if (!matched) throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
  signal.throwIfAborted();
  let transcript = (await readKimiTranscript(context, matched.context ?? matched.wire!, signal, false)).parsed!;
  if (transcript.entries.length === 0 && matched.wire && matched.context) {
    const wire = (await readKimiTranscript(context, matched.wire, signal, false)).parsed!;
    if (wire.entries.length > 0) transcript = wire;
  }
  return transcript;
}

function isGeminiSessionJson(_relative: string, fileName: string): { candidate: boolean; stem: string } {
  if (!fileName.endsWith(".json") || fileName === "logs.json" || fileName === "settings.json" || fileName === "projects.json") {
    return { candidate: false, stem: "" };
  }
  return { candidate: true, stem: fileName.slice(0, -".json".length) };
}

async function readGeminiRecord(files: SessionsPorts["files"], root: string, relative: string, signal: AbortSignal): Promise<unknown> {
  const { text, truncated } = await readWholeTextBounded(await files.open(root, relative, signal), signal);
  if (truncated) throw sessionFileTooLarge();
  return JSON.parse(text) as unknown;
}

const isSizeRefusal = (error: unknown) => error instanceof ActionError && error.code === "sessions.file_too_large";

function parseGeminiMessages(rawObj: Record<string, unknown>): ParsedTranscriptResult {
  const rawMessages = Array.isArray(rawObj.messages) ? rawObj.messages : [];
  const entries: ExternalSessionEntry[] = [], sourceBytes: number[] = [], entrySegments: Array<readonly string[] | undefined> = [];
  for (let msgIdx = 0; msgIdx < rawMessages.length; msgIdx++) {
    const msg = rawMessages[msgIdx];
    if (!isRecord(msg)) continue;
    const at = normalizeIsoTimestamp(msg.timestamp ?? msg.createdAt ?? msg.time);
    const rawType = typeof msg.type === "string" ? msg.type : typeof msg.role === "string" ? msg.role : "gemini";
    const role: ExternalSessionEntry["role"] = rawType === "user" || rawType === "human" ? "you" : rawType === "info" || rawType === "system" || rawType === "error" ? "note" : "tool";
    let partIdx = 0;
    const push = (entry: Omit<ExternalSessionEntry, "position" | "truncated">, rawByteLen: number, segments?: readonly string[]) => {
      entries.push(makeEntry({ ...entry, position: `msg:${msgIdx}:${partIdx++}` }));
      sourceBytes.push(rawByteLen);
      entrySegments.push(segments);
    };
    // Explicitly skip `msg.thoughts` so hidden reasoning never enters transcripts.
    if (typeof msg.content === "string" && msg.content.trim()) {
      push({ role, at, text: msg.content }, Buffer.byteLength(msg.content, "utf8"));
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (!isRecord(part) || ("thought" in part && part.thought === true)) continue;
        if (typeof part.text === "string" && part.text.trim()) push({ role, at, text: part.text }, Buffer.byteLength(part.text, "utf8"));
        else if ("inlineData" in part || "fileData" in part) push({ role: "note", at, text: "[附件未读取]" }, 16);
        else if (isRecord(part.functionCall)) {
          const fnName = typeof part.functionCall.name === "string" ? part.functionCall.name : "tool";
          const argsText = part.functionCall.args !== undefined ? JSON.stringify(part.functionCall.args) : fnName;
          push({ role: "tool_step", at, text: argsText, step: { name: fnName, status: "unknown" } }, Buffer.byteLength(argsText, "utf8"));
        } else if (isRecord(part.functionResponse)) {
          const fnName = typeof part.functionResponse.name === "string" ? part.functionResponse.name : "tool";
          const respText = part.functionResponse.response !== undefined ? JSON.stringify(part.functionResponse.response) : "(response)";
          push({ role: "tool_step", at, text: respText, step: { name: fnName, status: "ok" } }, Buffer.byteLength(respText, "utf8"));
        }
      }
    }
    if (Array.isArray(msg.toolCalls)) {
      for (const call of msg.toolCalls) {
        if (!isRecord(call)) continue;
        const name = typeof call.name === "string" ? call.name : "tool";
        const statusRaw = typeof call.status === "string" ? call.status : "";
        const status = statusRaw === "error" || statusRaw === "failed" || statusRaw === "cancelled" ? "failed"
          : statusRaw === "success" || statusRaw === "ok" || statusRaw === "completed" ? "ok" : "unknown";
        const argsStr = call.args !== undefined ? JSON.stringify(call.args) : "";
        const resStr = typeof call.resultDisplay === "string" ? call.resultDisplay
          : typeof call.result === "string" ? call.result : call.result !== undefined ? JSON.stringify(call.result) : "";
        const segments = [argsStr, resStr].filter(Boolean);
        const combined = segments.join("\n") || name;
        push({ role: "tool_step", at, text: combined, step: { name, status } }, Buffer.byteLength(combined, "utf8"), segments.length > 1 ? segments : undefined);
      }
    }
  }
  return { entries, activity: "unknown", partial_stop: null, entry_source_bytes: sourceBytes, entry_segments: entrySegments };
}

export const geminiCliAdapter: ExternalSessionSourceAdapter = {
  async discoverPage(context, cursor, signal, alreadyRead): Promise<AdapterDiscoveryBatch> {
    if (!context.root) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    const previous = discoveryCursor(cursor, alreadyRead), root = context.root;
    const walked = await passFiles({ ...context, root }, previous.offset === 0, 4, signal);
    const candidates = walked.files.filter(item => isGeminiSessionJson(item.relative, item.entry.name).candidate);
    const batch = candidates.slice(previous.offset, previous.offset + DISCOVERY_BATCH_SIZE);
    let skippedCount = previous.offset === 0 ? walked.skipped : 0, unsupportedVersionFiles = 0, fileGrewPastLimit = false;
    const sessions: AdapterDiscoveryBatch["sessions"] = [];

    for (const item of batch) {
      signal.throwIfAborted();
      const { stem } = isGeminiSessionJson(item.relative, item.entry.name);
      if (item.entry.size > EXTERNAL_SESSION_FILE_MAX_BYTES) { skippedCount++; continue; }
      try {
        const session = await recordSession(context, item.relative, `${item.entry.size}:${item.entry.mtime_ms}`, async () => {
          let parsed: unknown;
          try { parsed = await readGeminiRecord(context.ports.files, root, item.relative, signal); }
          catch (error) { if (error instanceof SyntaxError) return "unsupported"; throw error; }
          if (!isRecord(parsed) || !Array.isArray(parsed.messages)) return "unsupported";
          const rawId = typeof parsed.sessionId === "string" ? parsed.sessionId : stem;
          if (!isValidNativeId(rawId)) return "none";
          let firstUserTitle: string | null = null;
          for (const m of parsed.messages) {
            if (!isRecord(m)) continue;
            const mType = typeof m.type === "string" ? m.type : m.role;
            if (mType === "user" || mType === "human") {
              firstUserTitle = extractFirstUserText(m.content, false);
              if (firstUserTitle) break;
            }
          }
          const cwd = typeof parsed.cwd === "string" && parsed.cwd.trim() ? parsed.cwd.trim()
            : typeof parsed.workingDirectory === "string" && parsed.workingDirectory.trim() ? parsed.workingDirectory.trim() : null;
          return {
            native_id: rawId, title: normalizeTitle(parsed.summary ?? parsed.title) ?? firstUserTitle, directory: cwd,
            last_activity_at: normalizeIsoTimestamp(parsed.lastUpdated ?? parsed.updatedAt ?? parsed.startTime, item.entry.mtime_ms) ?? new Date(0).toISOString(),
            activity: "unknown", return_target: buildCliResumeTarget(context.tool, rawId),
          };
        });
        if (typeof session !== "string") sessions.push(session);
        else { skippedCount++; if (session === "unsupported") unsupportedVersionFiles++; }
      } catch (error) {
        if (signal.aborted) throw error;
        if (isSizeRefusal(error)) fileGrewPastLimit = true;
        skippedCount++;
      }
    }
    if (previous.offset + batch.length >= candidates.length && !previous.seenSessions && !sessions.length
      && (fileGrewPastLimit || candidates.some(item => item.entry.size > EXTERNAL_SESSION_FILE_MAX_BYTES))) throw sessionFileTooLarge();
    return {
      sessions, skipped_count: skippedCount,
      next_cursor: nextDiscoveryCursor(previous, batch.length, candidates.length, sessions.length, unsupportedVersionFiles, "Gemini CLI"),
      total: candidates.length,
    };
  },

  async readHistory(context, nativeId, input, signal): Promise<AdapterReadOutput> {
    return paginateAndSearchTranscript(await geminiTranscript(context, nativeId, signal), input);
  },
  async readNews(context, nativeId, from, signal) {
    return newsOfWhole((await geminiTranscript(context, nativeId, signal)).entries, from);
  },
};

async function geminiTranscript(context: AdapterSourceContext, nativeId: string, signal: AbortSignal): Promise<ParsedTranscriptResult> {
  if (!context.root || !isValidNativeId(nativeId)) throw errors.not_found("Missing session root or invalid native session ID", { key: "common.error.not-found" });
  const candidates = (await walkFilesUnderRoot(context.ports, context.root, signal, 4)).files
    .map(item => ({ ...item, check: isGeminiSessionJson(item.relative, item.entry.name) })).filter(item => item.check.candidate);
  let matched = candidates.find(item => item.check.stem === nativeId), skippedForSize = false;
  if (!matched) {
    for (const item of candidates) {
      if (item.entry.size > EXTERNAL_SESSION_FILE_MAX_BYTES) { skippedForSize = true; continue; }
      try {
        const obj = await readGeminiRecord(context.ports.files, context.root, item.relative, signal);
        if (isRecord(obj) && obj.sessionId === nativeId) { matched = item; break; }
      } catch (error) {
        if (signal.aborted) throw error;
        if (isSizeRefusal(error)) skippedForSize = true;
      }
    }
  }
  if (!matched) {
    if (skippedForSize) throw sessionFileTooLarge();
    throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
  }
  if (matched.entry.size > EXTERNAL_SESSION_FILE_MAX_BYTES) throw sessionFileTooLarge();
  signal.throwIfAborted();
  let obj: unknown;
  try { obj = await readGeminiRecord(context.ports.files, context.root, matched.relative, signal); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    obj = null;
  }
  return isRecord(obj) && Array.isArray(obj.messages)
    ? parseGeminiMessages(obj)
    : { entries: [], activity: "unknown", partial_stop: { code: "sessions.version_unreadable", at: null, retryable: false } };
}
