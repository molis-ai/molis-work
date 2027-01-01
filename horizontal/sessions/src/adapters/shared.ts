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
import { isRecord, redactSecrets, compareCodeUnits, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { readSessionSourceFailure, sessionSourceFailure, type AdapterHistoryInput, type AdapterNews, type AdapterReadOutput, type AdapterSourceContext, type AddedEntry, type DiscoveredSessionCandidate, type SessionDirectoryEntry, type SessionsPorts } from "../ports.js";

export const unreadAttachmentNote = (): string => tryUiText("workbench.sessions.attachment-unread") ?? "[Attachment not read]";

export const DISCOVERY_BATCH_SIZE = 50;
export const DISCOVERY_SCAN_BYTES = 2 * 1024 * 1024;
const FILE_DISCOVERY_CURSOR = /^(0|[1-9]\d*):(0|[1-9]\d*)$/u;
const MAX_FOUR_DIGIT_YEAR_MS = 253_402_300_799_999;
const LOCATED_MAX = 256;
const locatedFiles = new Map<string, string>();

export function isValidDiscoveryCursor(cursor: string): boolean {
  const match = FILE_DISCOVERY_CURSOR.exec(cursor);
  return Boolean(match && Number.isSafeInteger(Number(match[1])) && Number.isSafeInteger(Number(match[2])));
}

export function discoveryCursor(cursor: string | null, alreadyRead: number): { offset: number; seenSessions: number; seenUnsupported: number } {
  const match = cursor ? FILE_DISCOVERY_CURSOR.exec(cursor) : null;
  if (!match) return { offset: 0, seenSessions: 0, seenUnsupported: 0 };
  const offset = Number(match[1]);
  const seenUnsupported = Number(match[2]);
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(seenUnsupported)) return { offset: 0, seenSessions: 0, seenUnsupported: 0 };
  return { offset, seenSessions: Math.max(0, alreadyRead), seenUnsupported };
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

function msToIsoIfInRange(ms: number): string | null {
  return Number.isFinite(ms) && ms >= 0 && ms <= MAX_FOUR_DIGIT_YEAR_MS ? new Date(ms).toISOString() : null;
}

export function normalizeIsoTimestamp(value: unknown, fallbackMs?: number): string | null {
  if (typeof value === "string" && value.trim()) {
    const iso = msToIsoIfInRange(Date.parse(value));
    if (iso !== null) return iso;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value >= 1e17 ? value / 1e6 : value >= 1e14 ? value / 1e3 : value < 1e11 ? value * 1e3 : value;
    const iso = msToIsoIfInRange(ms);
    if (iso !== null) return iso;
  }
  return fallbackMs !== undefined && Number.isFinite(fallbackMs) && fallbackMs > 0 ? msToIsoIfInRange(fallbackMs) : null;
}

/** A session's title as the tool wrote it (often the person's first message): kept whole, only the outer blank trimmed (decision 91). */
export function normalizeTitle(value: unknown): string | null {
  // C-02: secrets become placeholders in the index's copy; the original stays in the tool's own files.
  return typeof value === "string" ? redactSecrets(value).trim() || null : null;
}

export function buildCliResumeTarget(tool: ExternalToolEntry, nativeId: string): { kind: "command"; label: string } | null {
  const resume = tool.sessions.resume;
  const command = tool.terminal?.command ?? tool.detect?.commands[0];
  if (!command || resume.via !== "command") return null;
  return { kind: "command", label: [command, ...resume.argv.map(arg => (arg === "{session_id}" ? nativeId : arg))].join(" ") };
}

function truncateEntryText(raw: string, maxBytes = EXTERNAL_SESSION_ENTRY_MAX_BYTES): { text: string; truncated: boolean } {
  if (Buffer.byteLength(raw, "utf8") <= maxBytes) return { text: raw, truncated: false };
  let candidate = cutHead(raw, maxBytes);
  while (Buffer.byteLength(candidate, "utf8") > maxBytes && candidate.length > 0) {
    const step = Math.max(1, Math.floor((Buffer.byteLength(candidate, "utf8") - maxBytes) / 3));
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
    position: input.position, role: input.role, at: input.at, text: input.text,
    truncated: Boolean(input.truncated), ...(input.step ? { step: input.step } : {}),
  };
}

function literalRanges(text: string, query: string): Array<[number, number]> {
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

/** Splits `text` into consecutive parts of at most `maxBytes` UTF-8 bytes each, on code-point boundaries, leaving nothing out. */
function splitByBytes(text: string, maxBytes: number): string[] {
  const parts: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let index = 0; index < text.length;) {
    const code = text.codePointAt(index)!;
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

interface PageItem { entry: ExternalSessionEntry; source: number; start: number }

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
      items.push({ entry: { ...entry, position: `${entry.position}#${index}`, text, part: { of: entry.position, index, count: parts.length } }, source, start });
      start += text.length;
    });
  });
  return items;
}

function isJsonEnvelope(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;
  const first = trimmed[0], last = trimmed[trimmed.length - 1];
  if (!((first === "{" && last === "}") || (first === "[" && last === "]"))) return false;
  try { JSON.parse(trimmed); return true; } catch { return false; }
}

function redactEntryText(text: string): string {
  if (isJsonEnvelope(text)) return redactSecrets(text);
  if (text.includes("\n")) {
    let changed = false;
    const redactedLines = text.split("\n").map(line => {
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
  return !segments || segments.length === 0 ? redactEntryText(text) : redactSecrets(segments.map(redactEntryText).join("\n"));
}

function walkByteWindow(entries: readonly ExternalSessionEntry[], startIdx: number, step: 1 | -1, limit: number, enforceBytes: boolean): number {
  let bytes = 0, count = 0, idx = startIdx;
  while (idx >= 0 && idx < entries.length && count < limit) {
    const entryBytes = Buffer.byteLength(entries[idx]!.text, "utf8");
    if (enforceBytes && count > 0 && bytes + entryBytes > EXTERNAL_SESSION_PAGE_MAX_BYTES) break;
    bytes += entryBytes;
    count++;
    idx += step;
  }
  return idx;
}

function selectTranscriptWindow(
  allEntries: readonly ExternalSessionEntry[],
  input: AdapterHistoryInput,
  limit: number,
  resolveIndex: (pos: string, edge?: "first" | "last") => number,
): { startIndex: number; endIndexExclusive: number } {
  if (input.whole) return { startIndex: 0, endIndexExclusive: allEntries.length };
  if (!input.from) {
    return { startIndex: walkByteWindow(allEntries, allEntries.length - 1, -1, limit, !input.opening) + 1, endIndexExclusive: allEntries.length };
  }
  if ("before" in input.from) {
    const endIndexExclusive = resolveIndex(input.from.before, "first");
    return { startIndex: Math.max(0, walkByteWindow(allEntries, endIndexExclusive - 1, -1, limit, true) + 1), endIndexExclusive };
  }
  if ("after" in input.from) {
    const startIndex = resolveIndex(input.from.after, "last") + 1;
    return { startIndex, endIndexExclusive: walkByteWindow(allEntries, startIndex, 1, limit, true) };
  }
  const center = resolveIndex(input.from.around, "first");
  let startIndex = Math.max(0, center - Math.floor((limit - 1) / 2));
  const initialEnd = Math.min(allEntries.length, startIndex + limit);
  let bytes = 0, trimmedEnd = startIndex;
  while (trimmedEnd < initialEnd) {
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
  return { startIndex, endIndexExclusive: Math.max(center + 1, trimmedEnd) };
}

function searchTranscriptEntries(
  wholeEntries: readonly ExternalSessionEntry[],
  items: readonly PageItem[],
  itemsOf: ReadonlyArray<{ first: number; last: number }>,
  baseIndices: readonly number[],
  parsed: ParsedTranscriptResult,
  input: AdapterHistoryInput,
  resolveIndex: (pos: string, edge?: "first" | "last") => number,
): { matches: AdapterReadOutput["matches"]; search: NonNullable<AdapterReadOutput["search"]> } {
  const matches: AdapterReadOutput["matches"] = [];
  let scanStart = 0, readUpTo = 0;
  if (input.from && "after" in input.from) {
    const afterIdx = resolveIndex(input.from.after, "last");
    const after = items[afterIdx]!, next = items[afterIdx + 1];
    if (next && next.source === after.source) {
      scanStart = after.source;
      readUpTo = next.start;
    } else {
      scanStart = after.source + 1;
    }
  }
  let scannedBytes = 0, scannedAll = true, nextSearchCursor: string | null = null;
  for (let i = scanStart; i < wholeEntries.length; i++) {
    const item = wholeEntries[i]!;
    const rawBytes = parsed.entry_source_bytes?.[baseIndices[i]!] ?? Buffer.byteLength(item.text, "utf8");
    if (i > scanStart && scannedBytes + rawBytes > EXTERNAL_SESSION_SCAN_MAX_BYTES) {
      scannedAll = false;
      nextSearchCursor = items[itemsOf[i - 1]!.last]!.entry.position;
      break;
    }
    scannedBytes += rawBytes;
    const found = literalRanges(item.text, input.query!).filter(([from]) => i !== scanStart || from >= readUpTo);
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
  return { matches, search: { scanned_all: scannedAll && !parsed.source_byte_limit_reached, next_cursor: nextSearchCursor } };
}

export function paginateAndSearchTranscript(parsed: ParsedTranscriptResult, input: AdapterHistoryInput): AdapterReadOutput {
  const limit = Math.min(Math.max(1, input.limit ?? EXTERNAL_SESSION_HISTORY_DEFAULT), EXTERNAL_SESSION_HISTORY_MAX);
  const baseIndices: number[] = [];
  for (let i = 0; i < parsed.entries.length; i++) {
    if (input.opening && parsed.entries[i]!.role !== "you") continue;
    baseIndices.push(i);
    if (input.opening && baseIndices.length >= limit) break;
  }
  if (parsed.source_byte_limit_reached && (baseIndices.length === 0 || (input.opening && baseIndices.length < limit))) throw sessionFileTooLarge();
  const forOthers = input.reader === "other";
  // C-02: run full JSON-aware secret redaction on the complete entry BEFORE enforcing the 64 KiB bound or splitting into parts.
  const wholeEntries = baseIndices.map(sourceIdx => {
    const entry = parsed.entries[sourceIdx]!;
    const text = forOthers ? redactEntryForOther(entry.text, parsed.entry_segments?.[sourceIdx]) : entry.text;
    const cut = entry.role === "you" ? { text, truncated: false } : truncateEntryText(text);
    return { ...entry, text: cut.text, truncated: Boolean(entry.truncated || cut.truncated) };
  });
  if (wholeEntries.length === 0) {
    if (parsed.partial_stop?.code === "sessions.version_unreadable") {
      throw errors.version_unreadable("Unsupported session transcript format", { key: "workbench.sessions.reason-version-mismatch" });
    }
    if (parsed.partial_stop) throw errors.read_failed("External tool returned no session content", { key: "workbench.sessions.read-failed" });
    throw errors.read_failed("No readable session entries", { key: "workbench.sessions.error.no-records" });
  }

  const items = pageItems(wholeEntries, !forOthers);
  const allEntries = items.map(item => item.entry);
  const indexByPosition = new Map(allEntries.map((item, idx) => [item.position, idx]));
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

  const { startIndex, endIndexExclusive } = selectTranscriptWindow(allEntries, input, limit, resolveIndex);
  const pageEntries = allEntries.slice(startIndex, endIndexExclusive);
  const found = input.query !== undefined
    ? searchTranscriptEntries(wholeEntries, items, itemsOf, baseIndices, parsed, input, resolveIndex)
    : { matches: [], search: null };
  const stopped = parsed.partial_stop;
  return {
    entries: pageEntries,
    older_cursor: startIndex > 0 && pageEntries.length > 0 ? pageEntries[0]!.position : null,
    newer_cursor: endIndexExclusive < allEntries.length && pageEntries.length > 0 ? pageEntries[pageEntries.length - 1]!.position : null,
    matches: found.matches,
    search: found.search,
    read_state: stopped ? "partial" : "complete",
    stopped,
    activity: parsed.activity,
  };
}

/** `open`: the file ends in it, so it may still be being written. */
export interface JsonlLineRecord { offset: number; byteLength: number; line: string; open?: true }
export interface JsonlReadStop { code: string; retryable: boolean; byte_limit?: true }

async function readStreamChunksBounded(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes: number,
  catchReadErrors: boolean,
): Promise<{ buffer: Buffer; truncated: boolean; stopped: JsonlReadStop | null }> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0, truncated = false, stopped: JsonlReadStop | null = null;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (totalBytes + value.byteLength > maxBytes) {
        const allowed = maxBytes - totalBytes;
        if (allowed > 0) chunks.push(Buffer.from(value.subarray(0, allowed)));
        truncated = true;
        stopped = { code: "sessions.file_too_large", retryable: false, byte_limit: true };
        break;
      }
      chunks.push(Buffer.from(value));
      totalBytes += value.byteLength;
    }
  } catch (error) {
    if (!catchReadErrors || signal.aborted) throw error;
    stopped = { code: "sessions.read_failed", retryable: readSessionSourceFailure(error)?.retryable ?? true };
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }
  return { buffer: Buffer.concat(chunks), truncated, stopped };
}

/** The lines that end in `buffer`, whose first byte is the file's `base`, and where what is left of it begins. */
function completeLines(buffer: Buffer, base: number): { lines: JsonlLineRecord[]; end: number } {
  const lines: JsonlLineRecord[] = [];
  let lineStart = 0;
  for (let i = buffer.indexOf(0x0a); i >= 0; i = buffer.indexOf(0x0a, lineStart)) {
    const end = i > lineStart && buffer[i - 1] === 0x0d ? i - 1 : i;
    lines.push({ offset: base + lineStart, byteLength: i - lineStart + 1, line: buffer.subarray(lineStart, end).toString("utf8") });
    lineStart = i + 1;
  }
  return { lines, end: lineStart };
}

/** Streams a UTF-8 file up to `maxBytes`, yielding each line with its exact starting byte offset (SRB-10). */
export async function readJsonlLines(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes = EXTERNAL_SESSION_FILE_MAX_BYTES,
): Promise<{ lines: JsonlLineRecord[]; stopped: JsonlReadStop | null }> {
  const { buffer, stopped } = await readStreamChunksBounded(stream, signal, maxBytes, true);
  const { lines, end: lineStart } = completeLines(buffer, 0);
  // A line crossing the byte limit is incomplete. Only complete entries may reach history.
  if (lineStart < buffer.length && !stopped?.byte_limit) {
    const end = buffer[buffer.length - 1] === 0x0d ? buffer.length - 1 : buffer.length;
    lines.push({ offset: lineStart, byteLength: buffer.length - lineStart, line: buffer.subarray(lineStart, end).toString("utf8"), open: true });
  }
  return { lines, stopped };
}

/** Where reading a file that only grows stopped: its last whole line, by where it is and what it says. */
interface LineMark { at: number; hash: string }
const markOf = (lines: readonly JsonlLineRecord[]): LineMark | null => {
  const last = lines.at(-1);
  return last ? { at: last.offset, hash: sha256Json(last.line) } : null;
};

/** Whole lines from the byte `start` on. One being written has no end yet and is left for the next read. */
async function linesFrom(files: SessionsPorts["files"], root: string, relative: string, start: number, signal: AbortSignal): Promise<JsonlLineRecord[]> {
  const { buffer } = await readStreamChunksBounded(await files.open(root, relative, signal, start), signal, EXTERNAL_SESSION_FILE_MAX_BYTES, false);
  return completeLines(buffer, start).lines;
}

/** The newest whole lines in the last `bytes` of a file. */
async function lastLines(files: SessionsPorts["files"], root: string, relative: string, size: number, bytes: number, signal: AbortSignal): Promise<JsonlLineRecord[]> {
  const start = Math.max(0, size - bytes), lines = await linesFrom(files, root, relative, start, signal);
  // The first one began before `start`.
  return start ? lines.slice(1) : lines;
}

/** The lines after `mark`; null when the line it marks is no longer there. Only a file that was rewritten is read whole. */
async function linesAfter(files: SessionsPorts["files"], root: string, relative: string, mark: LineMark, signal: AbortSignal): Promise<JsonlLineRecord[] | null> {
  const grown = await linesFrom(files, root, relative, mark.at, signal);
  if (grown.length && sha256Json(grown[0]!.line) === mark.hash) return grown.slice(1);
  const all = await linesFrom(files, root, relative, 0, signal), found = all.map(({ line }) => sha256Json(line)).lastIndexOf(mark.hash);
  return found < 0 ? null : all.slice(found + 1);
}

const NEWS_TAIL_BYTES = 1024 * 1024;

/**
 * `readNews` of a file that grows by whole lines. `entriesOf` tells what one line says. `overOf`, for a tool that writes down when a turn
 * begins and ends: `false` and `true` at those lines, `null` at any other. The last of them holds until the next. A turn that has begun and
 * not ended may also have been cut off, which nobody writes down: that is `null`, and its silence decides.
 */
export async function readLineNews(
  files: SessionsPorts["files"], root: string, relative: string, from: { cursor: string } | { since: string }, signal: AbortSignal,
  entriesOf: (line: JsonlLineRecord) => AddedEntry[], overOf?: (line: JsonlLineRecord) => boolean | null,
): Promise<AdapterNews> {
  const known = "cursor" in from ? JSON.parse(from.cursor) as LineMark & { over?: boolean | null } | null : null;
  let lines = known ? await linesAfter(files, root, relative, known, signal) : null, lost = false;
  if (!lines) {
    const stat = await files.stat(root, relative, signal), size = stat?.size ?? 0;
    // Nothing was written since: only where it ends has to be known.
    const still = "since" in from && (stat?.mtime_ms ?? 0) <= Date.parse(from.since);
    lines = await lastLines(files, root, relative, size, still ? NEWS_TAIL_BYTES : EXTERNAL_SESSION_FILE_MAX_BYTES, signal);
    if (still && !lines.length) lines = await lastLines(files, root, relative, size, EXTERNAL_SESSION_FILE_MAX_BYTES, signal);
    lost = known !== null;
  }
  const since = "since" in from ? from.since : "", mark = markOf(lines) ?? known;
  const over = overOf ? lines.reduce<boolean | null>((last, line) => overOf(line) ?? last, lost ? null : known?.over ?? null) : null;
  return {
    cursor: mark ? JSON.stringify({ at: mark.at, hash: mark.hash, ...(over === null ? {} : { over }) }) : null, lost, over: over || null,
    added: lost ? [] : lines.flatMap(entriesOf).filter(({ at }) => !since || at !== null && at > since),
  };
}

/** `readNews` of a record that can only be read whole: what comes after the last entry known, as long as it still begins the same. */
export function newsOfWhole(entries: readonly ExternalSessionEntry[], from: { cursor: string } | { since: string }): AdapterNews {
  const known = "cursor" in from ? JSON.parse(from.cursor) as { first: string; last: string } | null : null;
  const first = entries[0] && sha256Json(entries[0].text), index = known ? entries.findIndex(({ position }) => position === known.last) : -1;
  const lost = known !== null && (first !== known.first || index < 0), since = "since" in from ? from.since : "";
  return {
    cursor: first ? JSON.stringify({ first, last: entries.at(-1)!.position }) : null, lost, over: null,
    added: lost ? [] : entries.slice(index + 1).filter(({ at }) => !since || at !== null && at > since).map(({ position, role, at }) => ({ position, role, at, message_id: null })),
  };
}

/** What a pass over a source found in its files, so the next one opens only those that changed. */
export interface SeenFiles {
  readonly byPath: Map<string, { size: number; mtime_ms: number; mark: LineMark | null; meta: JsonlMetadata; parent: string | null; stopped: JsonlReadStop | null }>;
  /** For records that can only be read whole: the session found in one, by the stamp the record had. */
  readonly whole: Map<string, { stamp: string; session: DiscoveredSessionCandidate | NoSession }>;
  /** Those the pass under way came by; the others are gone. */
  readonly met: Set<string>;
  /** The files of the pass under way, which goes over them page by page. */
  walked: Awaited<ReturnType<typeof walkFilesUnderRoot>> | null;
  /** The sessions some process has open, asked once a pass. */
  open?: Promise<ReadonlyMap<string, boolean> | null>;
}

/** Why a record holds no session: it says so itself, or its version cannot be read. */
export type NoSession = "none" | "unsupported";

/** The session a record holds, read again only when its stamp has changed. */
export async function recordSession(context: AdapterSourceContext, key: string, stamp: string, read: () => Promise<DiscoveredSessionCandidate | NoSession>): Promise<DiscoveredSessionCandidate | NoSession> {
  const { files } = context, known = files?.whole.get(key), same = known?.stamp === stamp;
  files?.met.add(key);
  const session = same ? known.session : await read();
  if (!same) files?.whole.set(key, { stamp, session });
  return typeof session === "string" ? session : { ...session, same };
}

/** The files of a pass: walked once, when it begins. */
export async function passFiles(context: AdapterSourceContext & { root: string }, first: boolean, maxDepth: number, signal: AbortSignal) {
  const { files } = context;
  if (files && !first && files.walked) return files.walked;
  const walked = await walkFilesUnderRoot(context.ports, context.root, signal, maxDepth);
  if (files) {
    files.walked = walked;
    const there = new Set(walked.files.map(file => file.relative));
    for (const relative of files.byPath.keys()) if (!there.has(relative)) files.byPath.delete(relative);
  }
  return walked;
}

/** What a session file says of its session. Of one read before only the lines since are read; `same` when it has not changed at all. */
export async function fileMetadata(
  context: AdapterSourceContext & { root: string }, item: { relative: string; entry: SessionDirectoryEntry }, signal: AbortSignal,
  options: { subagent: boolean; scanBytes?: number; recordOf?: RecordOf; parentOf(meta: JsonlMetadata, lines: readonly JsonlLineRecord[]): string | null },
): Promise<{ meta: JsonlMetadata; parent: string | null; same: boolean; stopped: JsonlReadStop | null }> {
  const { relative, entry: { size, mtime_ms } } = item, { files } = context.ports, seen = context.files?.byPath.get(relative);
  if (seen && seen.size === size && seen.mtime_ms === mtime_ms) return { meta: seen.meta, parent: seen.parent, same: true, stopped: seen.stopped };
  const grown = seen?.mark ? await linesAfter(files, context.root, relative, seen.mark, signal) : null;
  if (seen && grown) {
    const meta = extractJsonlMetadata(grown, mtime_ms, options.subagent, seen.meta, options.recordOf);
    context.files!.byPath.set(relative, { ...seen, size, mtime_ms, mark: markOf(grown) ?? seen.mark, meta });
    return { meta, parent: seen.parent, same: false, stopped: seen.stopped };
  }
  const { lines, stopped } = await readJsonlLines(await files.open(context.root, relative, signal), signal, options.scanBytes);
  const read = extractJsonlMetadata(lines, mtime_ms, options.subagent, undefined, options.recordOf);
  // Read in part, it says when it began; when it was last written is the file's own time.
  const meta = stopped?.byte_limit ? { ...read, lastActivityAt: normalizeIsoTimestamp(undefined, mtime_ms) ?? read.lastActivityAt } : read;
  const parent = options.parentOf(meta, lines);
  if (!stopped || stopped.byte_limit) {
    // A line still being written is read again with the ones after it.
    const mark = markOf(stopped ? await lastLines(files, context.root, relative, size, NEWS_TAIL_BYTES, signal) : lines.filter(line => !line.open));
    context.files?.byPath.set(relative, { size, mtime_ms, mark, meta, parent, stopped });
  }
  return { meta, parent, same: false, stopped };
}

export async function readWholeTextBounded(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes = EXTERNAL_SESSION_FILE_MAX_BYTES,
): Promise<{ text: string; truncated: boolean }> {
  const { buffer, truncated } = await readStreamChunksBounded(stream, signal, maxBytes, false);
  return { text: buffer.toString("utf8"), truncated };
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
      if (signal.aborted || rel === "") throw error;
      skipped++;
      return;
    }
    for (const item of entries) {
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      if (item.kind === "file") files.push({ relative: childRel, entry: item });
      else if (item.kind === "directory") await walk(childRel, depth + 1);
    }
  };
  await walk("", 0);
  files.sort((a, b) => b.entry.mtime_ms - a.entry.mtime_ms || compareCodeUnits(a.relative, b.relative));
  return { files, skipped };
}

async function locateJsonlSessionFile<TCheck extends { candidate: boolean; stem: string }>(
  ports: SessionsPorts,
  root: string,
  files: readonly { relative: string; entry: SessionDirectoryEntry }[],
  nativeId: string,
  classify: (relative: string, fileName: string) => TCheck,
  signal: AbortSignal,
  options?: { allowMetadataFallback?: (check: TCheck) => boolean; scanBytes?: number },
): Promise<{ relative: string; check: TCheck } | null> {
  const candidates: Array<{ item: { relative: string; entry: SessionDirectoryEntry }; check: TCheck }> = [];
  for (const item of files) {
    const check = classify(item.relative, item.entry.name);
    if (!check.candidate) continue;
    if (check.stem === nativeId) return { relative: item.relative, check };
    candidates.push({ item, check });
  }
  const scanBytes = options?.scanBytes ?? DISCOVERY_SCAN_BYTES;
  for (const { item, check } of candidates) {
    signal.throwIfAborted();
    if (options?.allowMetadataFallback && !options.allowMetadataFallback(check)) continue;
    try {
      const stream = await ports.files.open(root, item.relative, signal);
      const { lines } = await readJsonlLines(stream, signal, scanBytes);
      if (extractJsonlMetadata(lines, item.entry.mtime_ms).sessionId === nativeId) return { relative: item.relative, check };
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  return null;
}

/** A session's JSONL file under `root`: checks the last-seen path first, then walks `maxDepth` deep. */
export async function findJsonlSessionFile<TCheck extends { candidate: boolean; stem: string }>(
  ports: SessionsPorts,
  root: string,
  nativeId: string,
  classify: (relative: string, fileName: string) => TCheck,
  signal: AbortSignal,
  maxDepth: number,
  options?: { allowMetadataFallback?: (check: TCheck) => boolean; scanBytes?: number },
): Promise<{ relative: string; check: TCheck } | null> {
  const key = `${root}\0${nativeId}`;
  const remembered = locatedFiles.get(key);
  if (remembered !== undefined) {
    locatedFiles.delete(key);
    const stat = await ports.files.stat(root, remembered, signal);
    if (stat) {
      const entry: SessionDirectoryEntry = { name: remembered.slice(remembered.lastIndexOf("/") + 1), kind: "file", size: stat.size, mtime_ms: stat.mtime_ms };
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

/**
 * One line of a tool's own record in the shape the parsers here read (a Claude Code message). `null`: a line that says nothing of the
 * conversation. A line of a format newer than the one known comes back as `NEWER_FORMAT`.
 */
export type RecordOf = (record: Record<string, unknown>) => Record<string, unknown> | null;
export const NEWER_FORMAT = { schemaVersion: 2 } as const;

type JsonlRecordKind = "housekeeping" | "sidechain" | "session_header" | "message" | "unsupported_version" | "unknown_type" | "other";
const HOUSEKEEPING_TYPES = new Set(["summary", "file-history-snapshot", "queue-operation", "progress", "custom-title", "pr-link", "last-prompt"]);
const KNOWN_MESSAGE_TYPES = new Set(["user", "human", "assistant", "model", "tool", "system"]);

function classifyJsonlRecord(obj: Record<string, unknown>, subagent = false): JsonlRecordKind {
  const schemaVer = typeof obj.schemaVersion === "number" ? obj.schemaVersion : typeof obj.schema_version === "number" ? obj.schema_version : undefined;
  if (schemaVer !== undefined && schemaVer > 1) return "unsupported_version";
  if (obj.isSidechain === true && !subagent) return "sidechain";
  const type = typeof obj.type === "string" ? obj.type : undefined;
  if (type && HOUSEKEEPING_TYPES.has(type)) return "housekeeping";
  if (type === "session") return "session_header";
  if (isRecord(obj.message) || typeof obj.role === "string" || (type !== undefined && KNOWN_MESSAGE_TYPES.has(type))) return "message";
  return type !== undefined ? "unknown_type" : "other";
}

/** What Claude Code writes as a message of the person's when they stop it. It marks the record in no other way (decision 90: third-party text without a structured code); matched whole, so the same words inside a message stay the person's. */
const INTERRUPTIONS: ReadonlySet<string> = new Set(["[Request interrupted by user]", "[Request interrupted by user for tool use]"]);

export interface TranscriptAccumulator {
  entries: ExternalSessionEntry[];
  sourceBytes: number[];
  entrySegments: Array<readonly string[] | undefined>;
  toolUseIndex: Map<string, number>;
  recordPush(record: JsonlLineRecord): (entry: Omit<ExternalSessionEntry, "position" | "truncated">) => number;
  pairToolResult(toolUseId: string | undefined, toolName: string, isError: boolean, content: unknown, at: string | null, push: (entry: Omit<ExternalSessionEntry, "position" | "truncated">) => number): void;
  appendBlocks(content: readonly unknown[], rawRole: string | undefined, at: string | null, push: (entry: Omit<ExternalSessionEntry, "position" | "truncated">) => number, withToolResult: boolean): void;
}

/** `alone`: the lines are what came since the last read. A tool's result without its step belongs to one read before: it is no entry of its own, and moves no other's position. */
export function createTranscriptAccumulator(alone = false): TranscriptAccumulator {
  const entries: ExternalSessionEntry[] = [];
  const sourceBytes: number[] = [];
  const entrySegments: Array<readonly string[] | undefined> = [];
  const toolUseIndex = new Map<string, number>();

  const recordPush = (record: JsonlLineRecord) => {
    let part = 0;
    return (entry: Omit<ExternalSessionEntry, "position" | "truncated">) => {
      entries.push(makeEntry({ ...entry, position: `byte:${record.offset}:${part++}` }));
      sourceBytes.push(record.byteLength);
      entrySegments.push(undefined);
      return entries.length - 1;
    };
  };

  const pairToolResult: TranscriptAccumulator["pairToolResult"] = (toolUseId, toolName, isError, content, at, push) => {
    const resultParts = typeof content === "string"
      ? (content ? [content] : [])
      : Array.isArray(content)
        ? content.filter(isRecord).map(c => (typeof c.text === "string" ? c.text : "")).filter(Boolean)
        : [];
    const resultText = resultParts.join("\n");
    if (toolUseId && toolUseIndex.has(toolUseId)) {
      const prevIdx = toolUseIndex.get(toolUseId)!;
      const prev = entries[prevIdx]!;
      if (resultParts.length > 0) entrySegments[prevIdx] = [...(entrySegments[prevIdx] ?? [prev.text]), ...resultParts];
      entries[prevIdx] = { ...prev, text: resultText ? `${prev.text}\n${resultText}` : prev.text, step: { name: prev.step?.name ?? toolName, status: isError ? "failed" : "ok" } };
    } else if (!alone) {
      const idx = push({ role: "tool_step", at, text: resultText || "(tool result)", step: { name: toolName, status: isError ? "failed" : "ok" } });
      if (resultParts.length > 1) entrySegments[idx] = resultParts;
    }
  };

  const appendBlocks: TranscriptAccumulator["appendBlocks"] = (content, rawRole, at, push, withToolResult) => {
    for (const block of content) {
      if (!isRecord(block)) continue;
      const bType = typeof block.type === "string" ? block.type : "";
      if (bType === "thinking" || bType === "redacted_thinking" || bType === "reasoning") continue;
      if (bType === "image" || bType === "document" || bType === "audio" || bType === "file") {
        push({ role: "note", at, text: unreadAttachmentNote() });
      } else if (bType === "text" && typeof block.text === "string" && block.text.trim()) {
        const said = rawRole === "user" || rawRole === "human";
        push({ role: said && INTERRUPTIONS.has(block.text) ? "note" : said ? "you" : "tool", at, text: block.text });
      } else if (bType === "tool_use" || bType === "toolCall") {
        const name = typeof block.name === "string" ? block.name : "tool";
        const summary = block.input !== undefined ? JSON.stringify(block.input) : block.arguments !== undefined ? JSON.stringify(block.arguments) : name;
        const idx = push({ role: "tool_step", at, text: summary, step: { name, status: "unknown" } });
        if (typeof block.id === "string") toolUseIndex.set(block.id, idx);
      } else if (withToolResult && bType === "tool_result") {
        pairToolResult(typeof block.tool_use_id === "string" ? block.tool_use_id : undefined, "tool", block.is_error === true, block.content, at, push);
      }
    }
  };

  return { entries, sourceBytes, entrySegments, toolUseIndex, recordPush, pairToolResult, appendBlocks };
}

export function finalizeTranscript(
  acc: TranscriptAccumulator,
  partialStop: ParsedTranscriptResult["partial_stop"],
  initialStopped: JsonlReadStop | null,
  unreadable: boolean,
): ParsedTranscriptResult {
  if (acc.entries.length === 0 && unreadable) {
    return {
      source_byte_limit_reached: initialStopped?.byte_limit, entries: [], activity: "unknown",
      partial_stop: { code: "sessions.version_unreadable", at: null, retryable: false },
    };
  }
  const stop = partialStop ?? (initialStopped && acc.entries.length > 0
    ? { code: initialStopped.code, at: acc.entries[acc.entries.length - 1]!.position, retryable: initialStopped.retryable }
    : null);
  return {
    entries: acc.entries, activity: "unknown", source_byte_limit_reached: initialStopped?.byte_limit,
    partial_stop: stop, entry_source_bytes: acc.sourceBytes, entry_segments: acc.entrySegments,
  };
}

/** Shared parser for JSONL message-style local session logs: Claude Code, Qoder and MiniMax Code as they are, others through `recordOf`. */
export function parseMessageJsonlLines(lines: readonly JsonlLineRecord[], initialStopped: JsonlReadStop | null, subagent = false, alone = false, recordOf?: RecordOf): ParsedTranscriptResult {
  const acc = createTranscriptAccumulator(alone);
  let partialStop: ParsedTranscriptResult["partial_stop"] = null;
  let nonEmptyLines = 0, parseErrors = 0, unsupportedRecords = 0, lastNonEmptyIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.line.trim()) { lastNonEmptyIdx = i; break; }
  }
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const record = lines[lineIdx]!, trimmed = record.line.trim();
    if (!trimmed) continue;
    nonEmptyLines++;
    let obj: unknown;
    try { obj = JSON.parse(trimmed); } catch {
      parseErrors++;
      if (acc.entries.length > 0) {
        const trailingAppend = lineIdx === lastNonEmptyIdx;
        partialStop = { code: trailingAppend ? "sessions.read_failed" : "sessions.version_unreadable", at: acc.entries[acc.entries.length - 1]!.position, retryable: trailingAppend };
        break;
      }
      continue;
    }
    if (isRecord(obj) && recordOf) obj = recordOf(obj);
    if (!isRecord(obj)) continue;
    const kind = classifyJsonlRecord(obj, subagent);
    if (kind === "housekeeping" || kind === "sidechain") continue;
    if (kind === "unknown_type") { unsupportedRecords++; continue; }
    if (kind === "unsupported_version") {
      unsupportedRecords++;
      if (acc.entries.length > 0) {
        partialStop = { code: "sessions.version_unreadable", at: acc.entries[acc.entries.length - 1]!.position, retryable: false };
        break;
      }
      continue;
    }
    const at = normalizeIsoTimestamp(obj.timestamp ?? obj.created_at ?? obj.time);
    const type = typeof obj.type === "string" ? obj.type : undefined;
    const msg = isRecord(obj.message) ? obj.message : obj;
    const rawRole = typeof msg.role === "string" ? msg.role : type;
    const content = msg.content;
    const push = acc.recordPush(record);
    if (typeof content === "string") {
      if ((rawRole === "user" || rawRole === "human") && content.trim()) push({ role: "you", at, text: content });
      else if ((rawRole === "assistant" || rawRole === "model") && content.trim()) push({ role: "tool", at, text: content });
      else if (rawRole === "tool") {
        push({
          role: "tool_step", at, text: content,
          step: { name: typeof msg.name === "string" ? msg.name : typeof obj.tool_name === "string" ? obj.tool_name : "tool", status: msg.is_error === true || obj.is_error === true ? "failed" : "ok" },
        });
      } else if ((rawRole === "system" || type === "system") && content.trim()) push({ role: "note", at, text: content });
    } else if (Array.isArray(content)) {
      acc.appendBlocks(content, rawRole, at, push, true);
    }
  }
  return finalizeTranscript(acc, partialStop, initialStopped, nonEmptyLines > 0 && (parseErrors === nonEmptyLines || unsupportedRecords > 0));
}

export function extractFirstUserText(content: unknown, requireTextType: boolean): string | null {
  if (typeof content === "string") return normalizeTitle(content);
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (isRecord(block) && (!requireTextType || block.type === "text") && typeof block.text === "string") {
      const text = normalizeTitle(block.text);
      if (text) return text;
    }
  }
  return null;
}

export type JsonlMetadata = ReturnType<typeof extractJsonlMetadata>;
interface MetadataSoFar {
  sessionId: string | null; ownTitle: string | null; firstUserText: string | null; cwd: string | null; lastActivityAt: string; forkedFrom: string | null;
  validJsonCount: number; hasSessionContent: boolean; sidechainCount: number; unsupportedVersionCount: number;
}

/** What the lines say of their session, going on from what the lines `before` them said. */
export function extractJsonlMetadata(lines: readonly JsonlLineRecord[], fallbackMtimeMs: number, subagent = false, before?: MetadataSoFar, recordOf?: RecordOf) {
  let sessionId = before?.sessionId ?? null, title = before?.ownTitle ?? null, firstUserText = before?.firstUserText ?? null;
  let cwd = before?.cwd ?? null, lastActivityAt = before?.lastActivityAt ?? null, forkedFrom = before?.forkedFrom ?? null;
  let validJsonCount = before?.validJsonCount ?? 0, hasSessionContent = before?.hasSessionContent ?? false;
  let sidechainCount = before?.sidechainCount ?? 0, unsupportedVersionCount = before?.unsupportedVersionCount ?? 0;
  for (const record of lines) {
    const trimmed = record.line.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!isRecord(obj)) continue;
    validJsonCount++;
    if (recordOf) obj = recordOf(obj);
    if (!isRecord(obj)) continue;
    const kind = classifyJsonlRecord(obj, subagent);
    if (kind === "sidechain") { sidechainCount++; continue; }
    if (kind === "unsupported_version" || kind === "unknown_type") { unsupportedVersionCount++; continue; }
    if (kind === "session_header" || kind === "message") hasSessionContent = true;
    const candidateId: unknown = !sessionId ? (obj.sessionId ?? obj.session_id ?? (obj.type === "session" ? obj.id : undefined)) : undefined;
    if (typeof candidateId === "string") sessionId = candidateId;
    const candidateCwd: unknown = !cwd ? (obj.cwd ?? obj.work_dir ?? obj.workingDirectory ?? obj.directory) : undefined;
    if (typeof candidateCwd === "string" && candidateCwd.trim()) cwd = candidateCwd.trim();
    const parent: unknown = !forkedFrom ? (obj.parentSession ?? obj.forkedFrom ?? obj.forked_from) : undefined;
    if (typeof parent === "string" && isValidNativeId(parent)) forkedFrom = parent;
    if (obj.type === "summary" && typeof obj.summary === "string") title = normalizeTitle(obj.summary) ?? title;
    if (typeof obj.title === "string" && !title) title = normalizeTitle(obj.title);
    const ts = normalizeIsoTimestamp(obj.timestamp ?? obj.created_at ?? obj.updated_at ?? obj.time);
    if (ts && (!lastActivityAt || ts > lastActivityAt)) lastActivityAt = ts;
    if (!firstUserText) {
      const msg = isRecord(obj.message) ? obj.message : obj;
      const role = typeof msg.role === "string" ? msg.role : obj.type;
      if (role === "user" || role === "human") firstUserText = extractFirstUserText(msg.content, true);
    }
  }
  return {
    sessionId, title: title ?? firstUserText, ownTitle: title, firstUserText, cwd,
    lastActivityAt: lastActivityAt ?? normalizeIsoTimestamp(undefined, fallbackMtimeMs) ?? new Date(0).toISOString(),
    forkedFrom, validJsonCount, hasSessionContent,
    sidechainCount, sidechainOnly: !hasSessionContent && sidechainCount > 0, unsupportedVersionCount,
  };
}
