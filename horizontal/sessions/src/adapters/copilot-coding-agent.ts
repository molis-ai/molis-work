import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { sessionsErrors as errors, type ExternalSessionActivity, type ExternalSessionEntry } from "@molis-ai/molis-work-contracts/services/sessions";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import {
  sessionSourceFailure,
  type AdapterDiscoveryBatch,
  type AdapterReadOutput,
  type AdapterSourceContext,
  type ExternalSessionSourceAdapter,
} from "../ports.js";
import {
  isValidNativeId,
  makeEntry,
  normalizeIsoTimestamp,
  normalizeTitle,
  paginateAndSearchTranscript,
} from "./shared.js";

// 兜底（决定 90）：GitHub CLI 只给文字不给错误码；结果只决定提示「登录过期」还是「读取失败」。
function isGhPermissionOrLoginFailure(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return lower.includes("auth login")
    || lower.includes("not logged in")
    || lower.includes("authentication")
    || lower.includes("http 401")
    || lower.includes("http 403")
    || lower.includes("resource not accessible")
    || lower.includes("insufficient")
    || lower.includes("missing required scopes")
    || lower.includes("needs the \"repo\" scope")
    || lower.includes("needs the 'repo' scope");
}

function classifyGhFailure(stderr: string): ActionError {
  if (isGhPermissionOrLoginFailure(stderr)) {
    return sessionSourceFailure("login_expired", "GitHub CLI login expired or repository access denied", false);
  }
  return sessionSourceFailure("read_error", "GitHub CLI agent-task command failed", true);
}

function mapCopilotState(raw: unknown): ExternalSessionActivity {
  if (typeof raw !== "string") return "unknown";
  const lower = raw.toLowerCase();
  if (lower === "running" || lower === "in_progress" || lower === "queued" || lower === "pending") return "running";
  if (
    lower === "completed"
    || lower === "succeeded"
    || lower === "success"
    || lower === "failed"
    || lower === "cancelled"
    || lower === "canceled"
    || lower === "stopped"
  ) {
    return "idle";
  }
  return "unknown";
}

function parseCopilotLogEntries(rawLog: string): ExternalSessionEntry[] {
  const entries: ExternalSessionEntry[] = [];
  const buffer = Buffer.from(rawLog, "utf8");
  let offset = 0;

  interface BlockAccumulator {
    startOffset: number;
    role: ExternalSessionEntry["role"];
    at: string | null;
    stepName?: string;
    bodyOffset: number;
  }
  let current: BlockAccumulator | null = null;
  const flush = (end: number) => {
    if (!current) return;
    const text = buffer.toString("utf8", current.bodyOffset, end).trim();
    if (text) {
      entries.push(
        makeEntry({
          position: `byte:${current.startOffset}`,
          role: current.role,
          at: current.at,
          text,
          step: current.role === "tool_step" ? { name: current.stepName ?? "step", status: "ok" } : undefined,
        }),
      );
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

    // Optional leading ISO timestamp like `2026-11-10T01:02:03Z ...`
    const tsMatch = /^(\d{4}-\d{2}-\d{2}T[0-9:.+-]+Z?)\s+/u.exec(line);
    const ts = tsMatch ? normalizeIsoTimestamp(tsMatch[1]) : null;
    const body = tsMatch ? line.slice(tsMatch[0].length) : line;

    // Third-party log envelope. Leave the content bytes between envelopes intact, including blank lines and CRLF.
    const userMatch = /^(?:\[user\]|user:|prompt:)/iu.exec(body);
    const toolMatch = /^(?:\[tool(?::([^\]]+))?\]|tool(?:\(([^)]+)\))?:)/iu.exec(body);
    const assistantMatch = /^(?:\[assistant\]|\[agent\]|assistant:|copilot:)/iu.exec(body);
    const begin = (role: ExternalSessionEntry["role"], prefixLength: number, stepName?: string) => {
      flush(lineOffset);
      const spanStart = rawLine.length - body.length + prefixLength;
      current = { startOffset: lineOffset, at: ts, role, stepName, bodyOffset: lineOffset + Buffer.byteLength(rawLine.slice(0, spanStart)) };
    };

    if (userMatch) {
      begin("you", userMatch[0].length);
    } else if (toolMatch) {
      const stepName = (toolMatch[1] ?? toolMatch[2] ?? "tool").trim() || "tool";
      begin("tool_step", toolMatch[0].length, stepName);
    } else if (assistantMatch) {
      begin("tool", assistantMatch[0].length);
    } else if (!current && body) {
      begin("tool", 0);
    }
  }
  flush(buffer.length);
  return entries;
}

export const copilotCodingAgentAdapter: ExternalSessionSourceAdapter = {

  async discoverPage(context: AdapterSourceContext, cursor: string | null, signal: AbortSignal): Promise<AdapterDiscoveryBatch> {
    if (cursor !== null) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    if (!context.connection_id) {
      throw sessionSourceFailure("connection_removed", "Missing GitHub CLI connection", false);
    }
    const discoverSpec = context.tool.sessions.discover;
    if (discoverSpec.via !== "command") {
      throw sessionSourceFailure("version_mismatch", "Unexpected discover spec for copilot-coding-agent", false);
    }

    const result = await context.ports.connections.command(context.connection_id, context.entry_id, discoverSpec.argv, signal);
    if (result.exit_code !== 0) {
      throw classifyGhFailure(result.stderr);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout || "[]");
    } catch {
      throw sessionSourceFailure("parse_error", "Invalid JSON from gh agent-task list", false);
    }
    if (!Array.isArray(parsed)) {
      throw sessionSourceFailure("parse_error", "Expected JSON array from gh agent-task list", false);
    }

    const sessions = [];
    let skippedCount = 0;

    for (const item of parsed) {
      if (!isRecord(item)) {
        skippedCount++;
        continue;
      }
      const rawId = typeof item.id === "string" || typeof item.id === "number" ? String(item.id) : "";
      if (!isValidNativeId(rawId)) {
        skippedCount++;
        continue;
      }
      const updatedAt = normalizeIsoTimestamp(item.updatedAt ?? item.completedAt ?? item.createdAt);
      if (!updatedAt) {
        skippedCount++;
        continue;
      }
      const repoLabel = typeof item.repository === "string"
        ? item.repository
        : isRecord(item.repository) && typeof item.repository.nameWithOwner === "string"
          ? item.repository.nameWithOwner
          : null;
      const baseTitle = normalizeTitle(item.name ?? item.pullRequestTitle);
      const title = baseTitle ?? (repoLabel ? normalizeTitle(`${repoLabel} #${rawId}`) : null);
      const prUrl = typeof item.pullRequestUrl === "string" && /^https:\/\//iu.test(item.pullRequestUrl.trim())
        ? item.pullRequestUrl.trim()
        : null;

      sessions.push({
        native_id: rawId,
        title,
        directory: null,
        last_activity_at: updatedAt,
        activity: mapCopilotState(item.state),
        return_target: prUrl ? { kind: "url" as const, label: prUrl } : null,
      });
    }

    return {
      sessions,
      skipped_count: skippedCount,
      next_cursor: null,
      total: parsed.length,
    };
  },

  async readHistory(context, nativeId, input, signal): Promise<AdapterReadOutput> {
    if (!isValidNativeId(nativeId)) {
      throw errors.not_found("Invalid native session ID", { key: "common.error.not-found" });
    }
    if (!context.connection_id) {
      throw errors.needs_login("Cloud session source has no account connection", { key: "workbench.sessions.error.login-required" });
    }
    const readSpec = context.tool.sessions.read;
    if (readSpec.via !== "command") {
      throw errors.source_unsupported("Source does not support reading session history", { key: "workbench.sessions.error.history-unsupported" });
    }
    const argv = readSpec.argv.map(part => (part === "{session_id}" ? nativeId : part));
    const result = await context.ports.connections.command(context.connection_id, context.entry_id, argv, signal);

    if (result.exit_code !== 0) {
      const lower = result.stderr.toLowerCase();
      // Decision 90 fallback: GitHub CLI stderr has no structured error code for this read. Only selects the refusal shown.
      if (lower.includes("not found") || lower.includes("could not find") || lower.includes("http 404")) {
        throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
      }
      if (isGhPermissionOrLoginFailure(result.stderr)) {
        throw sessionSourceFailure("login_expired", "GitHub CLI login expired or repository access denied", false);
      }
      throw errors.read_failed("Failed to read the Copilot coding task log", { key: "workbench.sessions.read-failed" });
    }

    const entries = parseCopilotLogEntries(result.stdout);
    return paginateAndSearchTranscript(
      {
        entries,
        activity: "unknown",
        partial_stop: null,
      },
      input,
    );
  },
};
