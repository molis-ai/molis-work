import {
  EXTERNAL_SESSION_ENTRY_MAX_BYTES,
  EXTERNAL_SESSION_FILE_MAX_BYTES,
  EXTERNAL_SESSION_HISTORY_DEFAULT,
  EXTERNAL_SESSION_HISTORY_MAX,
  EXTERNAL_SESSION_PAGE_MAX_BYTES,
  EXTERNAL_SESSION_SCAN_MAX_BYTES,
  sessionsErrors as errors,
  type ExternalSessionActivity,
  type ExternalSessionEntry,
} from "@molis-ai/molis-work-contracts/services/sessions";
import { EXTERNAL_SESSION_NATIVE_ID_PATTERN, type ExternalToolEntry } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { isRecord, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { readSessionSourceFailure, sessionSourceFailure, type AdapterHistoryInput, type AdapterReadOutput, type SessionDirectoryEntry, type SessionsPorts } from "../ports.js";

const FILE_DISCOVERY_CURSOR = /^(0|[1-9]\d*):(0|[1-9]\d*)$/u;

export function isValidDiscoveryCursor(cursor: string): boolean {
  const match = FILE_DISCOVERY_CURSOR.exec(cursor);
  if (!match) return false;
  return Number.isSafeInteger(Number(match[1])) && Number.isSafeInteger(Number(match[2]));
}

export function discoveryCursor(cursor: string | null, alreadyRead: number): { offset: number; seenSessions: number; seenUnsupported: number } {
  if (!cursor) {
    return { offset: 0, seenSessions: 0, seenUnsupported: 0 };
  }
  const match = FILE_DISCOVERY_CURSOR.exec(cursor);
  if (!match) {
    return { offset: 0, seenSessions: 0, seenUnsupported: 0 };
  }
  const offset = Number(match[1]);
  const seenUnsupported = Number(match[2]);
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(seenUnsupported)) {
    return { offset: 0, seenSessions: 0, seenUnsupported: 0 };
  }
  return {
    offset,
    seenSessions: Math.max(0, alreadyRead),
    seenUnsupported,
  };
}

/** Carry the offset and unsupported count across persisted pages; `alreadyRead` (`progress_read`) is the sole source of read sessions. */
export function nextDiscoveryCursor(
  previous: ReturnType<typeof discoveryCursor>,
  pageSize: number,
  total: number,
  sessions: number,
  unsupported: number,
  source: string,
): string | null {
  const nextOffset = previous.offset + pageSize;
  const totalSessions = previous.seenSessions + sessions;
  const totalUnsupported = previous.seenUnsupported + unsupported;
  if (nextOffset < total) return `${nextOffset}:${totalUnsupported}`;
  if (!totalSessions && totalUnsupported) {
    throw sessionSourceFailure("version_mismatch", "No supported session format found during discovery", false,
      { key: "workbench.sessions.error.tool-format-unsupported", args: { tool: source } });
  }
  return null;
}

export function isValidNativeId(value: string): boolean;
export function isValidNativeId(value: unknown): value is string;
export function isValidNativeId(value: unknown): boolean {
  return typeof value === "string" && EXTERNAL_SESSION_NATIVE_ID_PATTERN.test(value);
}

const MAX_FOUR_DIGIT_YEAR_MS = 253_402_300_799_999;

function msToIsoIfInRange(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_FOUR_DIGIT_YEAR_MS) return null;
  return new Date(ms).toISOString();
}

export function normalizeIsoTimestamp(value: unknown, fallbackMs?: number): string | null {
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    const iso = msToIsoIfInRange(parsed);
    if (iso !== null) return iso;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value >= 1e17
      ? value / 1e6
      : value >= 1e14
        ? value / 1e3
        : value < 1e11
          ? value * 1e3
          : value;
    const iso = msToIsoIfInRange(ms);
    if (iso !== null) return iso;
  }
  if (fallbackMs !== undefined && Number.isFinite(fallbackMs) && fallbackMs > 0) {
    return msToIsoIfInRange(fallbackMs);
  }
  return null;
}

/** A session's title as the tool wrote it (often the person's first message): kept whole, only the outer blank trimmed (decision 91). */
export function normalizeTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // C-02: secrets become placeholders in the index's copy; the original stays in the tool's own files.
  return redactSecrets(value).trim() || null;
}

export function buildCliResumeTarget(tool: ExternalToolEntry, nativeId: string): { kind: "command"; label: string } | null {
  const resume = tool.sessions.resume;
  const command = tool.terminal?.command ?? tool.detect?.commands[0];
  if (!command || resume.via !== "command") return null;
  const parts = [command, ...resume.argv.map(arg => (arg === "{session_id}" ? nativeId : arg))];
  return { kind: "command", label: parts.join(" ") };
}

export function truncateEntryText(raw: string, maxBytes = EXTERNAL_SESSION_ENTRY_MAX_BYTES): { text: string; truncated: boolean } {
  const byteLength = Buffer.byteLength(raw, "utf8");
  if (byteLength <= maxBytes) return { text: raw, truncated: false };
  // Approximate UTF-16 bound first, then tighten until UTF-8 byte length fits cleanly on code-point boundary.
  let candidate = cutHead(raw, maxBytes);
  while (Buffer.byteLength(candidate, "utf8") > maxBytes && candidate.length > 0) {
    const excess = Buffer.byteLength(candidate, "utf8") - maxBytes;
    const step = Math.max(1, Math.floor(excess / 3));
    candidate = cutHead(candidate, Math.max(0, candidate.length - step));
  }
  return { text: candidate, truncated: true };
}

export function makeEntry(input: {
  position: string;
  role: ExternalSessionEntry["role"];
  at: string | null;
  text: string;
  truncated?: boolean;
  step?: ExternalSessionEntry["step"];
}): ExternalSessionEntry {
  // Keep full entry text until `paginateAndSearchTranscript` so C-02 redaction always runs on complete JSON/tokens before any 64 KiB bound.
  return {
    position: input.position,
    role: input.role,
    at: input.at,
    text: input.text,
    truncated: Boolean(input.truncated),
    ...(input.step ? { step: input.step } : {}),
  };
}

export function literalRanges(text: string, query: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  if (!query) return ranges;
  let index = 0;
  while (index <= text.length - query.length) {
    const found = text.indexOf(query, index);
    if (found < 0) break;
    ranges.push([found, found + query.length]);
    index = found + Math.max(1, query.length);
  }
  return ranges;
}

export interface ParsedTranscriptResult {
  source_byte_limit_reached?: boolean;
  entries: ExternalSessionEntry[];
  activity: ExternalSessionActivity;
  partial_stop: { code: string; at: string | null; retryable: boolean } | null;
  entry_source_bytes?: number[];
  /** Unjoined segments for merged tool_use + tool_result entries so each JSON payload is redacted intact before joining or truncation. */
  entry_segments?: Array<readonly string[] | undefined>;
}

export function sessionFileTooLarge() {
  const limit = EXTERNAL_SESSION_FILE_MAX_BYTES / (1024 * 1024);
  return errors.file_too_large(`External session file exceeds the ${limit} MiB read limit`, { key: "workbench.sessions.file-too-large", args: { limit } },
    { max_bytes: EXTERNAL_SESSION_FILE_MAX_BYTES });
}

/**
 * Splits `text` into consecutive parts of at most `maxBytes` UTF-8 bytes each, on code-point boundaries. Nothing is left out: the parts
 * joined are `text` exactly, so this splits a long entry for reading in turns and never shortens it.
 */
export function splitByBytes(text: string, maxBytes: number): string[] {
  const parts: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let index = 0; index < text.length;) {
    const code = text.codePointAt(index)!;
    // A lone surrogate is written as U+FFFD, three bytes, as `Buffer.byteLength` counts it.
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (index > start && bytes + size > maxBytes) {
      parts.push(text.slice(start, index));
      start = index;
      bytes = 0;
    }
    bytes += size;
    index += code > 0xffff ? 2 : 1;
  }
  parts.push(text.slice(start));
  return parts;
}

/** One entry as a page holds it: `source` is its whole entry's index, `start` where its text begins in that entry's text. */
interface PageItem {
  entry: ExternalSessionEntry;
  source: number;
  start: number;
}

/**
 * The person reads every entry whole. Anyone else reads an entry over `EXTERNAL_SESSION_ENTRY_MAX_BYTES` in parts, each its own
 * position and marked with `part`, so no single block they are handed is over that bound and the page cursors read on through it
 * (S-sessions-untrusted-text, the person's ruling of 2026-12-10).
 */
function pageItems(entries: readonly ExternalSessionEntry[], whole: boolean): PageItem[] {
  if (whole) return entries.map((entry, source) => ({ entry, source, start: 0 }));
  const items: PageItem[] = [];
  entries.forEach((entry, source) => {
    if (Buffer.byteLength(entry.text, "utf8") <= EXTERNAL_SESSION_ENTRY_MAX_BYTES) {
      items.push({ entry, source, start: 0 });
      return;
    }
    const parts = splitByBytes(entry.text, EXTERNAL_SESSION_ENTRY_MAX_BYTES);
    let start = 0;
    parts.forEach((text, index) => {
      items.push({
        entry: { ...entry, position: `${entry.position}#${index}`, text, part: { of: entry.position, index, count: parts.length } },
        source,
        start,
      });
      start += text.length;
    });
  });
  return items;
}

function isJsonEnvelope(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (!((first === "{" && last === "}") || (first === "[" && last === "]"))) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function redactEntryText(text: string): string {
  if (isJsonEnvelope(text)) return redactSecrets(text);
  if (text.includes("\n")) {
    const lines = text.split("\n");
    let changed = false;
    const redactedLines = lines.map(line => {
      if (!isJsonEnvelope(line)) return line;
      const redacted = redactSecrets(line);
      if (redacted !== line) changed = true;
      return redacted;
    });
    if (changed) return redactSecrets(redactedLines.join("\n"));
  }
  return redactSecrets(text);
}

function redactEntryForOther(text: string, segments?: readonly string[]): string {
  if (!segments || segments.length === 0) return redactEntryText(text);
  return redactSecrets(segments.map(redactEntryText).join("\n"));
}

export function paginateAndSearchTranscript(
  parsed: ParsedTranscriptResult,
  input: AdapterHistoryInput,
): AdapterReadOutput {
  const limit = Math.min(Math.max(1, input.limit ?? EXTERNAL_SESSION_HISTORY_DEFAULT), EXTERNAL_SESSION_HISTORY_MAX);
  const baseIndices: number[] = [];
  for (let i = 0; i < parsed.entries.length; i++) {
    if (input.opening && parsed.entries[i]!.role !== "you") continue;
    baseIndices.push(i);
    if (input.opening && baseIndices.length >= limit) break;
  }
  if (parsed.source_byte_limit_reached && (baseIndices.length === 0 || (input.opening && baseIndices.length < limit))) throw sessionFileTooLarge();
  const forOthers = input.reader === "other";
  // C-02: run full JSON-aware secret redaction on the complete entry BEFORE enforcing the 64 KiB bound or splitting into parts,
  // so truncated JSON payloads and boundary-crossing tokens/cookies/JWTs are never exposed.
  const wholeEntries = baseIndices.map(sourceIdx => {
    const entry = parsed.entries[sourceIdx]!;
    const text = forOthers ? redactEntryForOther(entry.text, parsed.entry_segments?.[sourceIdx]) : entry.text;
    const cut = entry.role === "you" ? { text, truncated: false } : truncateEntryText(text);
    return {
      ...entry,
      text: cut.text,
      truncated: Boolean(entry.truncated || cut.truncated),
    };
  });
  if (wholeEntries.length === 0) {
    if (parsed.partial_stop) {
      if (parsed.partial_stop.code === "sessions.version_unreadable") {
        throw errors.version_unreadable("Unsupported session transcript format", { key: "workbench.sessions.reason-version-mismatch" });
      }
      throw errors.read_failed("External tool returned no session content", { key: "workbench.sessions.read-failed" });
    }
    throw errors.read_failed("No readable session entries", { key: "workbench.sessions.error.no-records" });
  }

  const items = pageItems(wholeEntries, !forOthers);
  const allEntries = items.map(item => item.entry);
  const indexByPosition = new Map<string, number>();
  allEntries.forEach((item, idx) => indexByPosition.set(item.position, idx));
  /** Each whole entry's first and last item; a split entry's own position still names it, as `stopped.at` and a search hit do. */
  const itemsOf = wholeEntries.map(() => ({ first: -1, last: -1 }));
  items.forEach((item, idx) => {
    const span = itemsOf[item.source]!;
    if (span.first < 0) span.first = idx;
    span.last = idx;
  });
  const splitByPosition = new Map<string, { first: number; last: number }>();
  wholeEntries.forEach((entry, source) => {
    const span = itemsOf[source]!;
    if (span.first !== span.last) splitByPosition.set(entry.position, span);
  });

  const resolveIndex = (pos: string, edge: "first" | "last" = "first"): number => {
    const idx = indexByPosition.get(pos);
    if (idx !== undefined) return idx;
    const span = splitByPosition.get(pos);
    if (span) return span[edge];
    throw errors.cursor_invalid("Invalid or stale transcript position", { key: "common.error.invalid" });
  };

  let startIndex = 0;
  let endIndexExclusive = allEntries.length;

  if (!input.from) {
    // Newest page: walk backwards from end within `limit` and `EXTERNAL_SESSION_PAGE_MAX_BYTES`.
    let bytes = 0;
    let count = 0;
    let idx = allEntries.length - 1;
    while (idx >= 0 && count < limit) {
      const entryBytes = Buffer.byteLength(allEntries[idx]!.text, "utf8");
      // The opening is already selected above. A history page's byte limit would omit whole person messages here.
      if (!input.opening && count > 0 && bytes + entryBytes > EXTERNAL_SESSION_PAGE_MAX_BYTES) break;
      bytes += entryBytes;
      count++;
      idx--;
    }
    startIndex = idx + 1;
    endIndexExclusive = allEntries.length;
  } else if ("before" in input.from) {
    const target = resolveIndex(input.from.before, "first");
    endIndexExclusive = target;
    let bytes = 0;
    let count = 0;
    let idx = target - 1;
    while (idx >= 0 && count < limit) {
      const entryBytes = Buffer.byteLength(allEntries[idx]!.text, "utf8");
      if (count > 0 && bytes + entryBytes > EXTERNAL_SESSION_PAGE_MAX_BYTES) break;
      bytes += entryBytes;
      count++;
      idx--;
    }
    startIndex = Math.max(0, idx + 1);
  } else if ("after" in input.from) {
    const target = resolveIndex(input.from.after, "last");
    startIndex = target + 1;
    let bytes = 0;
    let count = 0;
    let idx = startIndex;
    while (idx < allEntries.length && count < limit) {
      const entryBytes = Buffer.byteLength(allEntries[idx]!.text, "utf8");
      if (count > 0 && bytes + entryBytes > EXTERNAL_SESSION_PAGE_MAX_BYTES) break;
      bytes += entryBytes;
      count++;
      idx++;
    }
    endIndexExclusive = idx;
  } else if ("around" in input.from) {
    const center = resolveIndex(input.from.around, "first");
    const halfBefore = Math.floor((limit - 1) / 2);
    startIndex = Math.max(0, center - halfBefore);
    endIndexExclusive = Math.min(allEntries.length, startIndex + limit);
    let bytes = 0;
    let trimmedEnd = startIndex;
    while (trimmedEnd < endIndexExclusive) {
      const entryBytes = Buffer.byteLength(allEntries[trimmedEnd]!.text, "utf8");
      if (trimmedEnd > center && bytes + entryBytes > EXTERNAL_SESSION_PAGE_MAX_BYTES) break;
      if (trimmedEnd <= center && bytes + entryBytes > EXTERNAL_SESSION_PAGE_MAX_BYTES && trimmedEnd > startIndex) {
        startIndex++;
        bytes = 0;
        trimmedEnd = startIndex;
        continue;
      }
      bytes += entryBytes;
      trimmedEnd++;
    }
    endIndexExclusive = Math.max(center + 1, trimmedEnd);
  }

  const pageEntries = allEntries.slice(startIndex, endIndexExclusive);
  const olderCursor = startIndex > 0 && pageEntries.length > 0 ? pageEntries[0]!.position : null;
  const newerCursor = endIndexExclusive < allEntries.length && pageEntries.length > 0
    ? pageEntries[pageEntries.length - 1]!.position
    : null;

  let matches: Array<{ position: string; ranges: Array<[number, number]> }> = [];
  let search: { scanned_all: boolean; next_cursor: string | null } | null = null;

  if (input.query !== undefined) {
    // The search reads whole entries, so a hit across two parts is still found; each hit is then given in the parts it falls in.
    let scanStart = 0;
    let readUpTo = 0;
    if (input.from && "after" in input.from) {
      const afterIdx = resolveIndex(input.from.after, "last");
      const after = items[afterIdx]!;
      const next = items[afterIdx + 1];
      if (next && next.source === after.source) {
        scanStart = after.source;
        readUpTo = next.start;
      } else {
        scanStart = after.source + 1;
      }
    }
    let scannedBytes = 0;
    let scannedAll = true;
    let nextSearchCursor: string | null = null;
    for (let i = scanStart; i < wholeEntries.length; i++) {
      const item = wholeEntries[i]!;
      const rawBytes = parsed.entry_source_bytes?.[baseIndices[i]!] ?? Buffer.byteLength(item.text, "utf8");
      if (i > scanStart && scannedBytes + rawBytes > EXTERNAL_SESSION_SCAN_MAX_BYTES) {
        scannedAll = false;
        nextSearchCursor = allEntries[itemsOf[i - 1]!.last]!.position;
        break;
      }
      scannedBytes += rawBytes;
      const found = literalRanges(item.text, input.query).filter(([from]) => i !== scanStart || from >= readUpTo);
      if (found.length === 0) continue;
      const span = itemsOf[i]!;
      if (span.first === span.last) {
        matches.push({ position: item.position, ranges: found });
        continue;
      }
      for (let idx = span.first; idx <= span.last; idx++) {
        const part = items[idx]!;
        const end = part.start + part.entry.text.length;
        const ranges = found
          .filter(([from, to]) => from < end && to > part.start)
          .map(([from, to]): [number, number] => [Math.max(from, part.start) - part.start, Math.min(to, end) - part.start]);
        if (ranges.length > 0) matches.push({ position: part.entry.position, ranges });
      }
    }
    search = { scanned_all: scannedAll && !parsed.source_byte_limit_reached, next_cursor: nextSearchCursor };
  }

  const stopped = parsed.partial_stop;
  return {
    entries: pageEntries,
    older_cursor: olderCursor,
    newer_cursor: newerCursor,
    matches,
    search,
    read_state: stopped ? "partial" : "complete",
    stopped,
    activity: parsed.activity,
  };
}

export interface JsonlLineRecord {
  offset: number;
  byteLength: number;
  line: string;
}

export interface JsonlReadStop { code: string; retryable: boolean; byte_limit?: true }

/**
 * Streams a UTF-8 file up to `maxBytes`, yielding each line with its exact starting byte offset so `position` remains
 * invariant across future appends (SRB-10).
 */
export async function readJsonlLines(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes = EXTERNAL_SESSION_FILE_MAX_BYTES,
): Promise<{ lines: JsonlLineRecord[]; stopped: JsonlReadStop | null }> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let stopped: JsonlReadStop | null = null;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (totalBytes + value.byteLength > maxBytes) {
        const allowed = maxBytes - totalBytes;
        if (allowed > 0) chunks.push(Buffer.from(value.subarray(0, allowed)));
        totalBytes = maxBytes;
        stopped = { code: "sessions.file_too_large", retryable: false, byte_limit: true };
        break;
      }
      chunks.push(Buffer.from(value));
      totalBytes += value.byteLength;
    }
  } catch (error) {
    if (signal.aborted) throw error;
    const retryable = readSessionSourceFailure(error)?.retryable ?? true;
    stopped = { code: "sessions.read_failed", retryable };
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }

  const buffer = Buffer.concat(chunks);
  const lines: JsonlLineRecord[] = [];
  let lineStart = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0x0a) {
      const end = i > lineStart && buffer[i - 1] === 0x0d ? i - 1 : i;
      const line = buffer.subarray(lineStart, end).toString("utf8");
      lines.push({ offset: lineStart, byteLength: i - lineStart + 1, line });
      lineStart = i + 1;
    }
  }
  // A line crossing the byte limit is incomplete. Only complete entries may reach history.
  if (lineStart < buffer.length && !stopped?.byte_limit) {
    const end = buffer[buffer.length - 1] === 0x0d ? buffer.length - 1 : buffer.length;
    const line = buffer.subarray(lineStart, end).toString("utf8");
    lines.push({ offset: lineStart, byteLength: buffer.length - lineStart, line });
  }
  return { lines, stopped };
}

export async function readWholeTextBounded(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes = EXTERNAL_SESSION_FILE_MAX_BYTES,
): Promise<{ text: string; truncated: boolean }> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remain = maxBytes - total;
        if (remain > 0) chunks.push(Buffer.from(value.subarray(0, remain)));
        truncated = true;
        break;
      }
      chunks.push(Buffer.from(value));
      total += value.byteLength;
    }
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated };
}

/** Always reads fresh from disk without retaining unredacted transcripts in a global TTL cache (C-02 / R2). */
export async function withFileTranscriptCache(
  _ports: SessionsPorts,
  _root: string,
  _relative: string,
  signal: AbortSignal,
  load: () => Promise<ParsedTranscriptResult>,
): Promise<ParsedTranscriptResult> {
  signal.throwIfAborted();
  return load();
}

export async function walkFilesUnderRoot(
  ports: SessionsPorts,
  root: string,
  signal: AbortSignal,
  maxDepth = 4,
): Promise<{ files: Array<{ relative: string; entry: SessionDirectoryEntry }>; skipped: number }> {
  const files: Array<{ relative: string; entry: SessionDirectoryEntry }> = [];
  let skipped = 0;
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    signal.throwIfAborted();
    let entries: readonly SessionDirectoryEntry[];
    try {
      entries = await ports.files.list(root, rel, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      if (rel === "") throw error;
      skipped++;
      return;
    }
    for (const item of entries) {
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      if (item.kind === "file") {
        files.push({ relative: childRel, entry: item });
      } else if (item.kind === "directory") {
        await walk(childRel, depth + 1);
      }
    }
  };
  await walk("", 0);
  files.sort((a, b) => b.entry.mtime_ms - a.entry.mtime_ms || (a.relative < b.relative ? -1 : 1));
  return { files, skipped };
}

const METADATA_FALLBACK_SCAN_BYTES = 2 * 1024 * 1024;

export async function locateJsonlSessionFile<TCheck extends { candidate: boolean; stem: string }>(
  ports: SessionsPorts,
  root: string,
  files: readonly { relative: string; entry: SessionDirectoryEntry }[],
  nativeId: string,
  classify: (relative: string, fileName: string) => TCheck,
  signal: AbortSignal,
  options?: {
    allowMetadataFallback?: (check: TCheck) => boolean;
    scanBytes?: number;
  },
): Promise<{ relative: string; check: TCheck } | null> {
  const candidates: Array<{ item: { relative: string; entry: SessionDirectoryEntry }; check: TCheck }> = [];
  for (const item of files) {
    const check = classify(item.relative, item.entry.name);
    if (!check.candidate) continue;
    if (check.stem === nativeId) {
      return { relative: item.relative, check };
    }
    candidates.push({ item, check });
  }
  const scanBytes = options?.scanBytes ?? METADATA_FALLBACK_SCAN_BYTES;
  for (const { item, check } of candidates) {
    signal.throwIfAborted();
    if (options?.allowMetadataFallback && !options.allowMetadataFallback(check)) continue;
    try {
      const stream = await ports.files.open(root, item.relative, signal);
      const { lines } = await readJsonlLines(stream, signal, scanBytes);
      const meta = extractJsonlMetadata(lines, item.entry.mtime_ms);
      if (meta.sessionId === nativeId) {
        return { relative: item.relative, check };
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  return null;
}

/** Where each session's file was last found, by root and session id (B-11): read again only when the file is no longer there or no longer it. */
const LOCATED_MAX = 256;
const locatedFiles = new Map<string, string>();

/**
 * A session's JSONL file under `root`. The file found last time is checked first (one `stat`, then the same check a walk's candidates
 * get); only when it is gone or no longer this session is the root walked again, `maxDepth` deep.
 */
export async function findJsonlSessionFile<TCheck extends { candidate: boolean; stem: string }>(
  ports: SessionsPorts,
  root: string,
  nativeId: string,
  classify: (relative: string, fileName: string) => TCheck,
  signal: AbortSignal,
  maxDepth: number,
  options?: Parameters<typeof locateJsonlSessionFile<TCheck>>[6],
): Promise<{ relative: string; check: TCheck } | null> {
  const key = `${root}\0${nativeId}`;
  const remembered = locatedFiles.get(key);
  if (remembered !== undefined) {
    locatedFiles.delete(key);
    const stat = await ports.files.stat(root, remembered, signal);
    if (stat) {
      const name = remembered.slice(remembered.lastIndexOf("/") + 1);
      const entry: SessionDirectoryEntry = { name, kind: "file", size: stat.size, mtime_ms: stat.mtime_ms };
      const found = await locateJsonlSessionFile(ports, root, [{ relative: remembered, entry }], nativeId, classify, signal, options);
      if (found) {
        locatedFiles.set(key, found.relative);
        return found;
      }
    }
  }
  const walked = await walkFilesUnderRoot(ports, root, signal, maxDepth);
  const found = await locateJsonlSessionFile(ports, root, walked.files, nativeId, classify, signal, options);
  if (found) {
    locatedFiles.set(key, found.relative);
    while (locatedFiles.size > LOCATED_MAX) {
      const oldest = locatedFiles.keys().next().value;
      if (oldest === undefined) break;
      locatedFiles.delete(oldest);
    }
  }
  return found;
}

type JsonlRecordKind =
  | "housekeeping"
  | "sidechain"
  | "session_header"
  | "message"
  | "unsupported_version"
  | "unknown_type"
  | "other";

const HOUSEKEEPING_TYPES = new Set([
  "summary",
  "file-history-snapshot",
  "queue-operation",
  "progress",
  "custom-title",
  "pr-link",
  "last-prompt",
]);
const KNOWN_MESSAGE_TYPES = new Set(["user", "human", "assistant", "model", "tool", "system"]);

/**
 * `subagent`: the file is a subagent's own trajectory, whose records all carry `isSidechain: true`; there they are the
 * content, not a side branch to leave out.
 */
export function classifyJsonlRecord(obj: Record<string, unknown>, subagent = false): JsonlRecordKind {
  const schemaVer = typeof obj.schemaVersion === "number"
    ? obj.schemaVersion
    : typeof obj.schema_version === "number"
      ? obj.schema_version
      : undefined;
  if (schemaVer !== undefined && schemaVer > 1) return "unsupported_version";
  if (obj.isSidechain === true && !subagent) return "sidechain";
  const type = typeof obj.type === "string" ? obj.type : undefined;
  if (type && HOUSEKEEPING_TYPES.has(type)) return "housekeeping";
  if (type === "session") return "session_header";
  if (isRecord(obj.message) || typeof obj.role === "string" || (type !== undefined && KNOWN_MESSAGE_TYPES.has(type))) {
    return "message";
  }
  if (type !== undefined) return "unknown_type";
  return "other";
}

function appendMessageBlocks(
  content: readonly unknown[],
  rawRole: string | undefined,
  at: string | null,
  entries: ExternalSessionEntry[],
  entrySegments: Array<readonly string[] | undefined>,
  toolUseIndex: Map<string, number>,
  push: (entry: Omit<ExternalSessionEntry, "position" | "truncated">) => number,
): void {
  for (const block of content) {
    if (!isRecord(block)) continue;
    const blockType = typeof block.type === "string" ? block.type : "";
    // Never emit hidden reasoning / thinking blocks (contract-design §6.3).
    if (blockType === "thinking" || blockType === "redacted_thinking" || blockType === "reasoning") continue;
    if (blockType === "image" || blockType === "document" || blockType === "audio" || blockType === "file") {
      push({ role: "note", at, text: "[附件未读取]" });
      continue;
    }
    if (blockType === "text" && typeof block.text === "string") {
      if (!block.text.trim()) continue;
      push({ role: rawRole === "user" || rawRole === "human" ? "you" : "tool", at, text: block.text });
      continue;
    }
    if (blockType === "tool_use" || blockType === "toolCall") {
      const name = typeof block.name === "string" ? block.name : "tool";
      const summary = block.input !== undefined ? JSON.stringify(block.input) : block.arguments !== undefined ? JSON.stringify(block.arguments) : name;
      const idx = push({ role: "tool_step", at, text: summary, step: { name, status: "unknown" } });
      const id = typeof block.id === "string" ? block.id : undefined;
      if (id) toolUseIndex.set(id, idx);
      continue;
    }
    if (blockType === "tool_result") {
      const toolUseId = typeof block.tool_use_id === "string" ? block.tool_use_id : undefined;
      const isError = block.is_error === true;
      const resultParts = typeof block.content === "string"
        ? (block.content ? [block.content] : [])
        : Array.isArray(block.content)
          ? block.content.filter(isRecord).map(c => (typeof c.text === "string" ? c.text : "")).filter(Boolean)
          : [];
      const resultText = resultParts.join("\n");
      if (toolUseId && toolUseIndex.has(toolUseId)) {
        const prevIdx = toolUseIndex.get(toolUseId)!;
        const prev = entries[prevIdx]!;
        const combined = resultText ? `${prev.text}\n${resultText}` : prev.text;
        if (resultParts.length > 0) {
          entrySegments[prevIdx] = [...(entrySegments[prevIdx] ?? [prev.text]), ...resultParts];
        }
        entries[prevIdx] = {
          ...prev,
          text: combined,
          step: { name: prev.step?.name ?? "tool", status: isError ? "failed" : "ok" },
        };
      } else {
        const idx = push({
          role: "tool_step",
          at,
          text: resultText || "(tool result)",
          step: { name: "tool", status: isError ? "failed" : "ok" },
        });
        if (resultParts.length > 1) entrySegments[idx] = resultParts;
      }
    }
  }
}

/**
 * Shared parser for JSONL message-style local session logs (Claude Code, Qoder CN, Kimi Code, MiniMax Code).
 * Preserves append-stable byte offsets, omits `thinking` / reasoning / sidechain blocks, turns attachments into `note`, and pairs tool steps.
 */
export function parseMessageJsonlLines(lines: readonly JsonlLineRecord[], initialStopped: JsonlReadStop | null, subagent = false): ParsedTranscriptResult {
  const entries: ExternalSessionEntry[] = [];
  const sourceBytes: number[] = [];
  const entrySegments: Array<readonly string[] | undefined> = [];
  const toolUseIndex = new Map<string, number>();
  let partialStop: { code: string; at: string | null; retryable: boolean } | null = null;
  let nonEmptyLines = 0;
  let parseErrors = 0;
  let unsupportedRecords = 0;

  let lastNonEmptyIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.line.trim()) {
      lastNonEmptyIdx = i;
      break;
    }
  }

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const record = lines[lineIdx]!;
    const trimmed = record.line.trim();
    if (!trimmed) continue;
    nonEmptyLines++;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      parseErrors++;
      if (entries.length > 0) {
        const trailingAppend = lineIdx === lastNonEmptyIdx;
        partialStop = {
          code: trailingAppend ? "sessions.read_failed" : "sessions.version_unreadable",
          at: entries[entries.length - 1]!.position,
          retryable: trailingAppend,
        };
        break;
      }
      continue;
    }
    if (!isRecord(obj)) continue;

    const kind = classifyJsonlRecord(obj, subagent);
    if (kind === "housekeeping" || kind === "sidechain") continue;
    if (kind === "unknown_type") {
      unsupportedRecords++;
      continue;
    }
    if (kind === "unsupported_version") {
      unsupportedRecords++;
      if (entries.length > 0) {
        partialStop = {
          code: "sessions.version_unreadable",
          at: entries[entries.length - 1]!.position,
          retryable: false,
        };
        break;
      }
      continue;
    }

    const at = normalizeIsoTimestamp(obj.timestamp ?? obj.created_at ?? obj.time);
    const type = typeof obj.type === "string" ? obj.type : undefined;
    const msg = isRecord(obj.message) ? obj.message : obj;
    const rawRole = typeof msg.role === "string" ? msg.role : type;
    const content = msg.content;
    let part = 0;
    const push = (entry: Omit<ExternalSessionEntry, "position" | "truncated">) => {
      const built = makeEntry({ ...entry, position: `byte:${record.offset}:${part++}` });
      entries.push(built);
      sourceBytes.push(record.byteLength);
      entrySegments.push(undefined);
      return entries.length - 1;
    };

    if (typeof content === "string") {
      if (rawRole === "user" || rawRole === "human") {
        if (content.trim()) push({ role: "you", at, text: content });
      } else if (rawRole === "assistant" || rawRole === "model") {
        if (content.trim()) push({ role: "tool", at, text: content });
      } else if (rawRole === "tool") {
        const toolName = typeof msg.name === "string" ? msg.name : typeof obj.tool_name === "string" ? obj.tool_name : "tool";
        const isErr = msg.is_error === true || obj.is_error === true;
        push({ role: "tool_step", at, text: content, step: { name: toolName, status: isErr ? "failed" : "ok" } });
      } else if (rawRole === "system" || type === "system") {
        if (content.trim()) push({ role: "note", at, text: content });
      }
      continue;
    }

    if (Array.isArray(content)) {
      appendMessageBlocks(content, rawRole, at, entries, entrySegments, toolUseIndex, push);
    }
  }

  if (entries.length === 0 && nonEmptyLines > 0 && (parseErrors === nonEmptyLines || unsupportedRecords > 0)) {
    return {
      source_byte_limit_reached: initialStopped?.byte_limit,
      entries: [],
      activity: "unknown",
      partial_stop: { code: "sessions.version_unreadable", at: null, retryable: false },
    };
  }

  if (!partialStop && initialStopped && entries.length > 0) {
    partialStop = {
      code: initialStopped.code,
      at: entries[entries.length - 1]!.position,
      retryable: initialStopped.retryable,
    };
  }

  return {
    entries,
    activity: "unknown",
    source_byte_limit_reached: initialStopped?.byte_limit,
    partial_stop: partialStop,
    entry_source_bytes: sourceBytes,
    entry_segments: entrySegments,
  };
}

export function extractJsonlMetadata(lines: readonly JsonlLineRecord[], fallbackMtimeMs: number, subagent = false): {
  sessionId: string | null;
  title: string | null;
  cwd: string | null;
  lastActivityAt: string;
  forkedFrom: string | null;
  validJsonCount: number;
  hasSessionContent: boolean;
  sidechainOnly: boolean;
  unsupportedVersionCount: number;
} {
  let sessionId: string | null = null;
  let title: string | null = null;
  let firstUserText: string | null = null;
  let cwd: string | null = null;
  let lastActivityAt: string | null = null;
  let forkedFrom: string | null = null;
  let validJsonCount = 0;
  let hasSessionContent = false;
  let sidechainCount = 0;
  let unsupportedVersionCount = 0;

  for (const record of lines) {
    const trimmed = record.line.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(obj)) continue;
    validJsonCount++;

    const kind = classifyJsonlRecord(obj, subagent);
    if (kind === "sidechain") {
      sidechainCount++;
      continue;
    }
    if (kind === "unsupported_version" || kind === "unknown_type") {
      unsupportedVersionCount++;
      continue;
    }
    if (kind === "session_header" || kind === "message") {
      hasSessionContent = true;
    }

    if (!sessionId) {
      const candidateId = obj.sessionId ?? obj.session_id ?? (obj.type === "session" ? obj.id : undefined);
      if (typeof candidateId === "string") sessionId = candidateId;
    }
    if (!cwd) {
      const candidateCwd = obj.cwd ?? obj.work_dir ?? obj.workingDirectory ?? obj.directory;
      if (typeof candidateCwd === "string" && candidateCwd.trim()) cwd = candidateCwd.trim();
    }
    if (!forkedFrom) {
      const parent = obj.parentSession ?? obj.forkedFrom ?? obj.forked_from;
      if (typeof parent === "string" && isValidNativeId(parent)) forkedFrom = parent;
    }
    if (obj.type === "summary" && typeof obj.summary === "string") {
      const normalized = normalizeTitle(obj.summary);
      if (normalized) title = normalized;
    }
    if (typeof obj.title === "string" && !title) {
      title = normalizeTitle(obj.title);
    }
    const ts = normalizeIsoTimestamp(obj.timestamp ?? obj.created_at ?? obj.updated_at ?? obj.time);
    if (ts && (!lastActivityAt || ts > lastActivityAt)) lastActivityAt = ts;

    if (!firstUserText) {
      const msg = isRecord(obj.message) ? obj.message : obj;
      const role = typeof msg.role === "string" ? msg.role : obj.type;
      if (role === "user" || role === "human") {
        if (typeof msg.content === "string") {
          firstUserText = normalizeTitle(msg.content);
        } else if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
              const t = normalizeTitle(block.text);
              if (t) { firstUserText = t; break; }
            }
          }
        }
      }
    }
  }

  return {
    sessionId,
    title: title ?? firstUserText,
    cwd,
    lastActivityAt: lastActivityAt ?? normalizeIsoTimestamp(undefined, fallbackMtimeMs) ?? new Date(0).toISOString(),
    forkedFrom,
    validJsonCount,
    hasSessionContent,
    sidechainOnly: !hasSessionContent && sidechainCount > 0,
    unsupportedVersionCount,
  };
}
