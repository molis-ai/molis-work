import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_SESSION_FILE_MAX_BYTES, sessionsErrors as errors, type ExternalSessionEntry } from "@molis-ai/molis-work-contracts/services/sessions";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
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
  unreadAttachmentNote,
  walkFilesUnderRoot,
  type JsonlLineRecord,
  type JsonlReadStop,
  type ParsedTranscriptResult,
  type RecordOf,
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
  recordOf?: RecordOf;
  /** Whether a turn is over (`readLineNews`), for a tool that writes that down. */
  overOf?: (record: Record<string, unknown>) => boolean | null;
  parseLines?: (lines: readonly JsonlLineRecord[], stopped: JsonlReadStop | null, subagent: boolean, alone?: boolean) => ParsedTranscriptResult;
}

export function createJsonlAdapter<TCheck extends { candidate: boolean; stem: string }>(spec: JsonlAdapterSpec<TCheck>) {
  const parse = spec.parseLines ?? ((lines, stopped, subagent, alone) => parseMessageJsonlLines(lines, stopped, subagent, alone, spec.recordOf));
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
            subagent, scanBytes: spec.scanBytes, recordOf: spec.recordOf, parentOf: (read, lines) => spec.parentFor ? spec.parentFor(check, read, lines) : read.forkedFrom,
          });
          if (spec.skipIfStopped && stopped) { skippedCount++; continue; }
          if (meta.validJsonCount === 0 || (spec.skipSidechainOnly && meta.sidechainOnly) || !meta.hasSessionContent) {
            const unsupported = !meta.hasSessionContent && meta.unsupportedVersionCount > 0;
            if (unsupported) unsupportedVersionFiles++;
            // A file that was read and holds no session hides none. One that could not be read may.
            if (unsupported || meta.validJsonCount === 0) skippedCount++;
            continue;
          }
          const nativeId = spec.nativeIdFor
            ? spec.nativeIdFor(check, meta)
            : (meta.sessionId && isValidNativeId(meta.sessionId) ? meta.sessionId : check.stem);
          if (!nativeId || !isValidNativeId(nativeId)) { skippedCount++; continue; }
          sessions.push({
            native_id: nativeId,
            title: meta.title,
            ...(meta.ownTitle === null ? { unnamed: true as const } : {}),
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
      const { overOf } = spec;
      return readLineNews(context.ports.files, context.root!, matched.relative, from, signal, line => {
        // Each line by itself: one that cannot be read keeps none of the others.
        const { entries } = parse([line], null, false, true);
        if (!entries.length) return [];
        const message_id = spec.messageIdOf?.(JSON.parse(line.line) as Record<string, unknown>) ?? null;
        return entries.map(({ position, role, at }) => ({ position, role, at, message_id }));
      }, overOf && (({ line }) => {
        let record: unknown;
        try { record = JSON.parse(line); } catch { return null; }
        return isRecord(record) ? overOf(record) : null;
      }));
    },
  } satisfies ExternalSessionSourceAdapter;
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

/** Both builds of the Qoder CLI, which keep the same files in a folder each. */
export const qoderAdapter = createJsonlAdapter({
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
  parseLines: parsePiJsonlLines,
});

/** Current versions append to `<project>/chats/session-….jsonl` (a subagent's in `chats/<session>/`); older ones left one `.json` per session. */
function isGeminiSessionJson(relative: string, fileName: string): { candidate: boolean; stem: string } {
  if (fileName.endsWith(".jsonl")) return { candidate: relative.split("/")[1] === "chats", stem: fileName.slice(0, -".jsonl".length) };
  if (!fileName.endsWith(".json") || fileName === "logs.json" || fileName === "settings.json" || fileName === "projects.json") {
    return { candidate: false, stem: "" };
  }
  return { candidate: true, stem: fileName.slice(0, -".json".length) };
}

/** Gemini CLI's journal, played back by its own rules: a message written again replaces the one before, and `$patch`, `$set` and `$rewindTo` change what is there. */
function replayGeminiJournal(text: string): Record<string, unknown> {
  let about: Record<string, unknown> = {}, messages = new Map<string, Record<string, unknown>>(), unread = 0;
  const put = (value: unknown) => { for (const one of Array.isArray(value) ? value : [value]) if (isRecord(one) && typeof one.id === "string") messages.set(one.id, one); };
  const patch = (change: Record<string, unknown>) => {
    const there = typeof change.id === "string" ? messages.get(change.id) : undefined;
    if (!there) return;
    const results = new Map((Array.isArray(change.toolCalls) ? change.toolCalls : []).filter(isRecord).map(call => [call.id, call]));
    messages.set(change.id as string, { ...there, ...(change.content === undefined ? {} : { content: change.content }),
      ...(Array.isArray(there.toolCalls) ? { toolCalls: there.toolCalls.map(call => (isRecord(call) && results.has(call.id) ? { ...call, ...results.get(call.id) } : call)) } : {}) });
  };
  for (const line of text.split("\n")) {
    let record: unknown;
    try { record = JSON.parse(line); } catch { continue; }
    if (!isRecord(record)) continue;
    if (typeof record.$rewindTo === "string") {
      const kept = [...messages], at = kept.findIndex(([id]) => id === record.$rewindTo);
      messages = new Map(at < 0 ? [] : kept.slice(0, at));
    } else if (isRecord(record.$patch)) {
      const { $patch: change } = record, removed = new Set(Array.isArray(change.removeIds) ? change.removeIds : []), order = Array.isArray(change.orderIds) ? change.orderIds : [];
      patch(change);
      if (Array.isArray(change.updates)) change.updates.filter(isRecord).forEach(patch);
      const left = [...messages].filter(([id]) => !removed.has(id)), moved = new Set(order);
      messages = new Map([...left.filter(([id]) => !moved.has(id)), ...order.flatMap(id => left.filter(([one]) => one === id))]);
    } else if (typeof record.id === "string" && "type" in record) put(record);
    else {
      const more = isRecord(record.$set) ? record.$set : record;
      if (!isRecord(record.$set) && typeof more.sessionId !== "string") { unread++; continue; }
      about = { ...about, ...more };
      if (Array.isArray(more.messages)) { messages.clear(); put(more.messages); }
    }
  }
  // Lines and none of them known: another format.
  if (unread && about.sessionId === undefined) return {};
  const said = [...messages.values()], times = [about.lastUpdated, ...said.map(({ timestamp }) => timestamp)].filter((time): time is string => typeof time === "string").sort();
  return { ...about, lastUpdated: times.at(-1), messages: said };
}

/** Gemini CLI starts every session with a message of its own as the person's, and hooks add more. Its own page leaves out the same two (decision 90: third-party text without a code; only at the start). */
const isGeminiSetup = (message: Record<string, unknown>) => (message.type === "user" || message.type === "human")
  && /^\s*<(?:session_context|hook_context)>/u.test(extractFirstUserText(message.displayContent ?? message.content, false) ?? "");

async function readGeminiRecord(files: SessionsPorts["files"], root: string, relative: string, signal: AbortSignal): Promise<unknown> {
  const { text, truncated } = await readWholeTextBounded(await files.open(root, relative, signal), signal);
  if (truncated) throw sessionFileTooLarge();
  const record: unknown = relative.endsWith(".jsonl") ? replayGeminiJournal(text) : JSON.parse(text);
  return isRecord(record) && Array.isArray(record.messages) ? { ...record, messages: record.messages.filter(isRecord).filter(message => !isGeminiSetup(message)) } : record;
}

/** The session files of a pass. One taken up again by a current version is there twice, and the older copy no longer grows. */
function geminiFiles<Item extends { relative: string; entry: { name: string } }>(files: readonly Item[]): Array<Item & { check: { candidate: boolean; stem: string } }> {
  const there = new Set(files.map(file => file.relative));
  return files.map(item => ({ ...item, check: isGeminiSessionJson(item.relative, item.entry.name) })).filter(({ check, relative }) => check.candidate && !there.has(`${relative}l`));
}

/** The folder a project's sessions belong to, which only a file beside them names. */
async function geminiProject(files: SessionsPorts["files"], root: string, relative: string, signal: AbortSignal): Promise<string | null> {
  const marker = `${relative.split("/", 1)[0]}/.project_root`;
  if (!await files.stat(root, marker, signal)) return null;
  return (await readWholeTextBounded(await files.open(root, marker, signal), signal, 64 * 1024)).text.trim() || null;
}

const isSizeRefusal = (error: unknown) => error instanceof ActionError && error.code === "sessions.file_too_large";

function parseGeminiMessages(rawObj: Record<string, unknown>): ParsedTranscriptResult {
  const rawMessages = Array.isArray(rawObj.messages) ? rawObj.messages : [];
  const entries: ExternalSessionEntry[] = [], sourceBytes: number[] = [], entrySegments: Array<readonly string[] | undefined> = [];
  // A step's result is with its call, and once more in the message that goes back to the model.
  const steps = new Set(rawMessages.filter(isRecord).flatMap(({ toolCalls }) => (Array.isArray(toolCalls) ? toolCalls.filter(isRecord).map(({ id }) => id) : [])));
  for (let msgIdx = 0; msgIdx < rawMessages.length; msgIdx++) {
    const msg = rawMessages[msgIdx];
    if (!isRecord(msg)) continue;
    // A rewind takes messages away, so where one stands is not what names it.
    const name = isValidNativeId(msg.id) ? msg.id : msgIdx;
    const at = normalizeIsoTimestamp(msg.timestamp ?? msg.createdAt ?? msg.time);
    const rawType = typeof msg.type === "string" ? msg.type : typeof msg.role === "string" ? msg.role : "gemini";
    const role: ExternalSessionEntry["role"] = rawType === "user" || rawType === "human" ? "you" : rawType === "info" || rawType === "system" || rawType === "error" || rawType === "warning" ? "note" : "tool";
    // What was typed, where the message carries more than that (the text of a file named with @).
    const content = msg.displayContent ?? msg.content;
    let partIdx = 0;
    const push = (entry: Omit<ExternalSessionEntry, "position" | "truncated">, rawByteLen: number, segments?: readonly string[]) => {
      entries.push(makeEntry({ ...entry, position: `msg:${name}:${partIdx++}` }));
      sourceBytes.push(rawByteLen);
      entrySegments.push(segments);
    };
    // Explicitly skip `msg.thoughts` so hidden reasoning never enters transcripts.
    if (typeof content === "string" && content.trim()) {
      push({ role, at, text: content }, Buffer.byteLength(content, "utf8"));
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (!isRecord(part) || (isRecord(part.functionResponse) && part.functionResponse.id !== undefined && steps.has(part.functionResponse.id)) || ("thought" in part && part.thought === true)) continue;
        if (typeof part.text === "string" && part.text.trim()) push({ role, at, text: part.text }, Buffer.byteLength(part.text, "utf8"));
        else if ("inlineData" in part || "fileData" in part) { const note = unreadAttachmentNote(); push({ role: "note", at, text: note }, Buffer.byteLength(note, "utf8")); }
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
    const candidates = geminiFiles(walked.files);
    const batch = candidates.slice(previous.offset, previous.offset + DISCOVERY_BATCH_SIZE);
    let skippedCount = previous.offset === 0 ? walked.skipped : 0, unsupportedVersionFiles = 0, fileGrewPastLimit = false;
    const sessions: AdapterDiscoveryBatch["sessions"] = [];

    for (const item of batch) {
      signal.throwIfAborted();
      const { stem } = item.check;
      if (item.entry.size > EXTERNAL_SESSION_FILE_MAX_BYTES) { skippedCount++; continue; }
      try {
        const session = await recordSession(context, item.relative, `${item.entry.size}:${item.entry.mtime_ms}`, async () => {
          let parsed: unknown;
          try { parsed = await readGeminiRecord(context.ports.files, root, item.relative, signal); }
          catch (error) { if (error instanceof SyntaxError) return "unsupported"; throw error; }
          if (!isRecord(parsed) || !Array.isArray(parsed.messages)) return "unsupported";
          const rawId = typeof parsed.sessionId === "string" ? parsed.sessionId : stem;
          // Opened and never spoken to.
          if (!isValidNativeId(rawId) || !parsed.messages.length) return "none";
          let firstUserTitle: string | null = null;
          for (const m of parsed.messages) {
            if (!isRecord(m)) continue;
            const mType = typeof m.type === "string" ? m.type : m.role;
            if (mType === "user" || mType === "human") {
              firstUserTitle = extractFirstUserText(m.displayContent ?? m.content, false);
              if (firstUserTitle) break;
            }
          }
          const cwd = typeof parsed.cwd === "string" && parsed.cwd.trim() ? parsed.cwd.trim()
            : typeof parsed.workingDirectory === "string" && parsed.workingDirectory.trim() ? parsed.workingDirectory.trim() : await geminiProject(context.ports.files, root, item.relative, signal);
          const nested = item.relative.split("/"), owner = parsed.kind !== "subagent" ? null
            : isRecord(parsed.subagentMetadata) && isValidNativeId(parsed.subagentMetadata.parentSessionId) ? parsed.subagentMetadata.parentSessionId : nested.length === 4 && isValidNativeId(nested[2]) ? nested[2] : null;
          return {
            native_id: rawId, title: normalizeTitle(parsed.summary ?? parsed.title) ?? firstUserTitle, directory: cwd,
            last_activity_at: normalizeIsoTimestamp(parsed.lastUpdated ?? parsed.updatedAt ?? parsed.startTime, item.entry.mtime_ms) ?? new Date(0).toISOString(),
            activity: "unknown", ...(owner ? { forked_from_native_id: owner, subagent: true as const, return_target: null } : { return_target: buildCliResumeTarget(context.tool, rawId) }),
          };
        });
        if (typeof session !== "string") sessions.push(session);
        // One that says itself it holds no session hides none.
        else if (session === "unsupported") { skippedCount++; unsupportedVersionFiles++; }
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
  const candidates = geminiFiles((await walkFilesUnderRoot(context.ports, context.root, signal, 4)).files);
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
