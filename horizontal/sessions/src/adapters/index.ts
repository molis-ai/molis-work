import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_TOOLS, type ExternalSessionAdapterName, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { sessionsErrors as errors, type ExternalSessionActivity, type ExternalSessionEntry } from "@molis-ai/molis-work-contracts/services/sessions";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import {
  sessionSourceFailure,
  type AdapterDiscoveryBatch,
  type AdapterNews,
  type AdapterReadOutput,
  type AdapterSourceContext,
  type ExternalSessionSourceAdapter,
  type SessionCommandResult,
} from "../ports.js";
import { claudeCodeAdapter, geminiCliAdapter, kimiCodeAdapter, minimaxCodeAdapter, piAgentAdapter, qoderCnAdapter } from "./jsonl-adapters.js";
import { buildCliResumeTarget, isValidNativeId, makeEntry, newsOfWhole, normalizeIsoTimestamp, normalizeTitle, paginateAndSearchTranscript } from "./shared.js";

function extractItemId(item: Record<string, unknown>): string | null {
  const raw = item.id ?? item.session_id ?? item.sessionId;
  const text = typeof raw === "string" || typeof raw === "number" ? String(raw) : "";
  return isValidNativeId(text) ? text : null;
}

function extractItemsArray(parsed: unknown, errorMessage: string): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (isRecord(parsed)) {
    for (const key of ["sessions", "results", "items", "data"]) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
  }
  throw sessionSourceFailure("parse_error", errorMessage, false);
}

async function runJsonCommand(
  run: () => Promise<SessionCommandResult>,
  failMessage: string,
  parseMessage: string,
  shapeMessage: string,
): Promise<unknown[]> {
  const res = await run();
  if (res.exit_code !== 0) throw sessionSourceFailure("read_error", failMessage, true);
  let parsed: unknown;
  try { parsed = JSON.parse(res.stdout || "[]"); } catch { throw sessionSourceFailure("parse_error", parseMessage, false); }
  return extractItemsArray(parsed, shapeMessage);
}

function parseCommandDiscoveryBatch(
  items: readonly unknown[],
  timestampOf: (item: Record<string, unknown>) => unknown,
  directoryOf: (item: Record<string, unknown>) => unknown,
  titleOf: (item: Record<string, unknown>) => unknown,
  activityOf: (item: Record<string, unknown>) => ExternalSessionActivity,
  returnTargetOf: (id: string) => { kind: "command" | "url"; label: string } | null,
): AdapterDiscoveryBatch {
  const sessions: AdapterDiscoveryBatch["sessions"] = [];
  let skippedCount = 0;
  for (const item of items) {
    if (!isRecord(item)) { skippedCount++; continue; }
    const nativeId = extractItemId(item);
    const updatedAt = nativeId ? normalizeIsoTimestamp(timestampOf(item)) : null;
    if (!nativeId || !updatedAt) { skippedCount++; continue; }
    const rawDir = directoryOf(item);
    sessions.push({
      native_id: nativeId,
      title: normalizeTitle(titleOf(item)),
      directory: typeof rawDir === "string" && rawDir.trim() ? rawDir.trim() : null,
      last_activity_at: updatedAt,
      activity: activityOf(item),
      return_target: returnTargetOf(nativeId),
    });
  }
  return { sessions, skipped_count: skippedCount, next_cursor: null, total: items.length };
}

const codexAdapter: ExternalSessionSourceAdapter = {
  refusesSecondWriter: true,
  async hasMessage(context, nativeId, messageId, signal) {
    if (!context.ports.protocols || !isValidNativeId(nativeId)) return false;
    return (await context.ports.protocols.codexThreadRead(context.root ?? "", nativeId, signal)).entries.some(({ message_id }) => message_id === messageId);
  },
  async discoverPage(context, cursor, signal): Promise<AdapterDiscoveryBatch> {
    if (!context.ports.protocols) throw sessionSourceFailure("tool_missing", "Codex app-server protocol port is not configured");
    const response = await context.ports.protocols.codexThreadList(context.root ?? "", cursor, signal);
    const sessions: AdapterDiscoveryBatch["sessions"] = [];
    let skippedCount = 0;
    for (const thread of response.threads) {
      const updatedAt = isValidNativeId(thread.id) ? normalizeIsoTimestamp(thread.updated_at) : null;
      if (!updatedAt) { skippedCount++; continue; }
      sessions.push({
        native_id: thread.id,
        title: normalizeTitle(thread.title),
        directory: thread.cwd?.trim() ? thread.cwd.trim() : null,
        last_activity_at: updatedAt,
        activity: thread.activity,
        forked_from_native_id: isValidNativeId(thread.parent_thread_id) ? thread.parent_thread_id : null,
        return_target: buildCliResumeTarget(context.tool, thread.id),
      });
    }
    return { sessions, skipped_count: skippedCount, next_cursor: response.next_cursor, total: null };
  },

  async readHistory(context, nativeId, input, signal): Promise<AdapterReadOutput> {
    if (!isValidNativeId(nativeId)) throw errors.not_found("Invalid native session ID", { key: "common.error.not-found" });
    if (!context.ports.protocols) throw errors.read_failed("Codex thread reader is not configured", { key: "common.error.upstream" });
    const response = await context.ports.protocols.codexThreadRead(context.root ?? "", nativeId, signal);
    const partial_stop = response.reached === "limit" ? { code: "sessions.file_too_large", at: null, retryable: false } : null;
    return paginateAndSearchTranscript({ entries: response.entries.map(makeEntry), activity: response.activity, partial_stop }, input);
  },

  async readNews(context, nativeId, from, signal): Promise<AdapterNews> {
    if (!isValidNativeId(nativeId)) throw errors.not_found("Invalid native session ID", { key: "common.error.not-found" });
    if (!context.ports.protocols) throw errors.read_failed("Codex thread reader is not configured", { key: "common.error.upstream" });
    const known = "cursor" in from ? from.cursor : null;
    const { entries, reached, activity } = await context.ports.protocols.codexThreadRead(context.root ?? "", nativeId, signal,
      known ? { position: known } : "since" in from ? from : undefined);
    const index = known ? entries.findIndex(({ position }) => position === known) : -1, lost = Boolean(known) && index < 0;
    return {
      cursor: entries.at(-1)?.position ?? "", lost: lost || reached === "limit", over: activity === "unknown" ? null : activity === "idle",
      added: lost ? [] : entries.slice(index + 1).filter(({ at }) => !("since" in from) || at !== null && at > from.since)
        .map(({ position, role, at, message_id }) => ({ position, role, at, message_id: message_id ?? null })),
    };
  },
};

const droidAdapter: ExternalSessionSourceAdapter = {
  async discoverPage(context, cursor, signal): Promise<AdapterDiscoveryBatch> {
    if (cursor !== null) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    const spec = context.tool.sessions.discover;
    if (spec.via !== "command") throw sessionSourceFailure("version_mismatch", "Unexpected discover spec for droid", false);
    const items = await runJsonCommand(
      () => context.ports.commands.run(context.entry_id, spec.argv, signal),
      "Droid session discovery failed", "Invalid JSON from droid search", "Unexpected JSON shape from droid search",
    );
    return parseCommandDiscoveryBatch(
      items,
      item => item.updated_at ?? item.updatedAt ?? item.last_activity_at ?? item.created_at ?? item.createdAt,
      item => item.cwd ?? item.directory ?? item.working_directory ?? item.project_dir,
      item => item.title ?? item.summary ?? item.name,
      item => (item.status === "running" || item.active === true ? "running" : "unknown"),
      id => buildCliResumeTarget(context.tool, id),
    );
  },

  async searchTool(context, query, limit, signal): Promise<{ native_ids: string[]; skipped_count: number }> {
    const spec = context.tool.sessions.search;
    if (spec.via !== "command") throw sessionSourceFailure("version_mismatch", "Droid search capability not configured", false);
    const argv = spec.argv.map(part => (part === "{query}" ? query.trim() : part));
    const items = await runJsonCommand(
      () => context.ports.commands.run(context.entry_id, argv, signal),
      "Droid session search failed", "Invalid JSON from droid search", "Unexpected JSON shape from droid search",
    );
    const ids: string[] = [];
    let skipped = 0;
    for (const item of items) {
      const nativeId = isRecord(item) ? extractItemId(item) : null;
      if (!nativeId) { skipped++; continue; }
      ids.push(nativeId);
      if (ids.length >= limit) break;
    }
    return { native_ids: ids, skipped_count: skipped };
  },
};

const qwenCodeAdapter: ExternalSessionSourceAdapter = {
  async discoverPage(context, cursor, signal): Promise<AdapterDiscoveryBatch> {
    if (cursor !== null) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    const spec = context.tool.sessions.discover;
    if (spec.via !== "command") throw sessionSourceFailure("version_mismatch", "Unexpected discover spec for qwen-code", false);
    const items = await runJsonCommand(
      () => context.ports.commands.run(context.entry_id, spec.argv, signal),
      "Qwen session listing failed", "Invalid JSON from qwen sessions list", "Expected session list array from qwen",
    );
    return parseCommandDiscoveryBatch(
      items,
      item => item.updated_at ?? item.updatedAt ?? item.timestamp ?? item.created_at ?? item.createdAt,
      item => item.cwd ?? item.directory ?? item.work_dir ?? item.projectPath,
      item => item.title ?? item.summary ?? item.prompt ?? item.name,
      () => "unknown",
      () => null,
    );
  },
};

// 兜底（决定 90）：GitHub CLI 只给文字不给错误码；结果只决定提示「登录过期」还是「读取失败」。
const GH_AUTH_MARKERS = [
  "auth login", "not logged in", "authentication", "http 401", "http 403",
  "resource not accessible", "insufficient", "missing required scopes",
  'needs the "repo" scope', "needs the 'repo' scope",
];

function isGhPermissionOrLoginFailure(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return GH_AUTH_MARKERS.some(marker => lower.includes(marker));
}

function classifyGhFailure(stderr: string): ActionError {
  return isGhPermissionOrLoginFailure(stderr)
    ? sessionSourceFailure("login_expired", "GitHub CLI login expired or repository access denied", false)
    : sessionSourceFailure("read_error", "GitHub CLI agent-task command failed", true);
}

function mapCopilotState(raw: unknown): ExternalSessionActivity {
  if (typeof raw !== "string") return "unknown";
  const lower = raw.toLowerCase();
  if (lower === "running" || lower === "in_progress" || lower === "queued" || lower === "pending") return "running";
  if (["completed", "succeeded", "success", "failed", "cancelled", "canceled", "stopped"].includes(lower)) return "idle";
  return "unknown";
}

function parseCopilotLogEntries(rawLog: string): ExternalSessionEntry[] {
  const entries: ExternalSessionEntry[] = [];
  const buffer = Buffer.from(rawLog, "utf8");
  let offset = 0;
  let current: { startOffset: number; role: ExternalSessionEntry["role"]; at: string | null; stepName?: string; bodyOffset: number } | null = null;
  const flush = (end: number) => {
    if (!current) return;
    const text = buffer.toString("utf8", current.bodyOffset, end).trim();
    if (text) {
      entries.push(makeEntry({
        position: `byte:${current.startOffset}`, role: current.role, at: current.at, text,
        step: current.role === "tool_step" ? { name: current.stepName ?? "step", status: "ok" } : undefined,
      }));
    }
    current = null;
  };
  while (offset < buffer.length) {
    let lineEnd = buffer.indexOf(0x0a, offset);
    if (lineEnd < 0) lineEnd = buffer.length;
    const rawLine = buffer.toString("utf8", offset, lineEnd);
    const lineOffset = offset;
    offset = lineEnd + 1;
    const line = rawLine.trimStart();
    const tsMatch = /^(\d{4}-\d{2}-\d{2}T[0-9:.+-]+Z?)\s+/u.exec(line);
    const ts = tsMatch ? normalizeIsoTimestamp(tsMatch[1]) : null;
    const body = tsMatch ? line.slice(tsMatch[0].length) : line;
    // Third-party log envelope. Leave the content bytes between envelopes intact, including blank lines and CRLF.
    const userMatch = /^(?:\[user\]|user:|prompt:)/iu.exec(body);
    const toolMatch = /^(?:\[tool(?::([^\]]+))?\]|tool(?:\(([^)]+)\))?:)/iu.exec(body);
    const assistantMatch = /^(?:\[assistant\]|\[agent\]|assistant:|copilot:)/iu.exec(body);
    const begin = (role: ExternalSessionEntry["role"], prefixLength: number, stepName?: string) => {
      flush(lineOffset);
      current = { startOffset: lineOffset, at: ts, role, stepName, bodyOffset: lineOffset + Buffer.byteLength(rawLine.slice(0, rawLine.length - body.length + prefixLength)) };
    };
    if (userMatch) begin("you", userMatch[0].length);
    else if (toolMatch) begin("tool_step", toolMatch[0].length, (toolMatch[1] ?? toolMatch[2] ?? "tool").trim() || "tool");
    else if (assistantMatch) begin("tool", assistantMatch[0].length);
    else if (!current && body) begin("tool", 0);
  }
  flush(buffer.length);
  return entries;
}

const copilotCodingAgentAdapter: ExternalSessionSourceAdapter = {
  async discoverPage(context, cursor, signal): Promise<AdapterDiscoveryBatch> {
    if (cursor !== null) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    if (!context.connection_id) throw sessionSourceFailure("connection_removed", "Missing GitHub CLI connection", false);
    const discoverSpec = context.tool.sessions.discover;
    if (discoverSpec.via !== "command") throw sessionSourceFailure("version_mismatch", "Unexpected discover spec for copilot-coding-agent", false);
    const result = await context.ports.connections.command(context.connection_id, context.entry_id, discoverSpec.argv, signal);
    if (result.exit_code !== 0) throw classifyGhFailure(result.stderr);
    let parsed: unknown;
    try { parsed = JSON.parse(result.stdout || "[]"); } catch { throw sessionSourceFailure("parse_error", "Invalid JSON from gh agent-task list", false); }
    if (!Array.isArray(parsed)) throw sessionSourceFailure("parse_error", "Expected JSON array from gh agent-task list", false);

    const sessions: AdapterDiscoveryBatch["sessions"] = [];
    let skippedCount = 0;
    for (const item of parsed) {
      if (!isRecord(item)) { skippedCount++; continue; }
      const rawId = typeof item.id === "string" || typeof item.id === "number" ? String(item.id) : "";
      const updatedAt = isValidNativeId(rawId) ? normalizeIsoTimestamp(item.updatedAt ?? item.completedAt ?? item.createdAt) : null;
      if (!updatedAt) { skippedCount++; continue; }
      const repoLabel = typeof item.repository === "string" ? item.repository
        : isRecord(item.repository) && typeof item.repository.nameWithOwner === "string" ? item.repository.nameWithOwner : null;
      const prUrl = typeof item.pullRequestUrl === "string" && /^https:\/\//iu.test(item.pullRequestUrl.trim()) ? item.pullRequestUrl.trim() : null;
      sessions.push({
        native_id: rawId,
        title: normalizeTitle(item.name ?? item.pullRequestTitle) ?? (repoLabel ? normalizeTitle(`${repoLabel} #${rawId}`) : null),
        directory: null,
        last_activity_at: updatedAt,
        activity: mapCopilotState(item.state),
        return_target: prUrl ? { kind: "url", label: prUrl } : null,
      });
    }
    return { sessions, skipped_count: skippedCount, next_cursor: null, total: parsed.length };
  },

  async readHistory(context, nativeId, input, signal): Promise<AdapterReadOutput> {
    return paginateAndSearchTranscript({ entries: await copilotEntries(context, nativeId, signal), activity: "unknown", partial_stop: null }, input);
  },
  async readNews(context, nativeId, from, signal) {
    return newsOfWhole(await copilotEntries(context, nativeId, signal), from);
  },
};

async function copilotEntries(context: AdapterSourceContext, nativeId: string, signal: AbortSignal): Promise<ExternalSessionEntry[]> {
  if (!isValidNativeId(nativeId)) throw errors.not_found("Invalid native session ID", { key: "common.error.not-found" });
  if (!context.connection_id) throw errors.needs_login("Cloud session source has no account connection", { key: "workbench.sessions.error.login-required" });
  const readSpec = context.tool.sessions.read;
  if (readSpec.via !== "command") throw errors.source_unsupported("Source does not support reading session history", { key: "workbench.sessions.error.history-unsupported" });
  const result = await context.ports.connections.command(context.connection_id, context.entry_id, readSpec.argv.map(part => (part === "{session_id}" ? nativeId : part)), signal);
  if (result.exit_code !== 0) {
    const lower = result.stderr.toLowerCase();
    // Decision 90 fallback: GitHub CLI stderr has no structured error code for this read. Only selects the refusal shown.
    if (lower.includes("not found") || lower.includes("could not find") || lower.includes("http 404")) {
      throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
    }
    if (isGhPermissionOrLoginFailure(result.stderr)) throw sessionSourceFailure("login_expired", "GitHub CLI login expired or repository access denied", false);
    throw errors.read_failed("Failed to read the Copilot coding task log", { key: "workbench.sessions.read-failed" });
  }
  return parseCopilotLogEntries(result.stdout);
}

// R8 catalog data: the implementations of the reader protocols named by the tool register.
const readers = {
  claudeCodeAdapter,
  codexAdapter,
  copilotCodingAgentAdapter,
  droidAdapter,
  geminiCliAdapter,
  kimiCodeAdapter,
  minimaxCodeAdapter,
  piAgentAdapter,
  qoderCnAdapter,
  qwenCodeAdapter,
} satisfies Record<ExternalSessionAdapterName, ExternalSessionSourceAdapter>;

const adapters = new Map<ExternalToolId, ExternalSessionSourceAdapter>();
for (const tool of EXTERNAL_TOOLS) {
  if (tool.session_adapter) adapters.set(tool.id, readers[tool.session_adapter]);
}

export function getSessionAdapter(entryId: ExternalToolId): ExternalSessionSourceAdapter | undefined {
  return adapters.get(entryId);
}

export function hasSessionAdapter(entryId: ExternalToolId): boolean {
  return adapters.has(entryId);
}
