import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { AdapterDiscoveryBatch, AdapterSourceContext, ExternalSessionSourceAdapter } from "../ports.js";
import { createJsonlAdapter } from "./jsonl-adapters.js";
import {
  DISCOVERY_BATCH_SIZE, NEWER_FORMAT, buildCliResumeTarget, discoveryCursor, isValidNativeId, nextDiscoveryCursor, normalizeIsoTimestamp, normalizeTitle,
  passFiles, readWholeTextBounded, recordSession, type RecordOf,
} from "./shared.js";

// Each tool's own line of its record, as real installs of the version in the register write it, put in the shape the shared parsers read.

const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const message = (at: unknown, role: "user" | "assistant" | "system", content: unknown, more: Record<string, unknown> = {}) => ({ ...more, type: role, timestamp: at, message: { role, content } });
const NOT_READ = { type: "file" } as const;
/** What a call was given, for a tool that keeps it as the text the model wrote. */
const givenIn = (text: unknown): unknown => { if (typeof text !== "string") return text; try { return JSON.parse(text); } catch { return text; } };
/** A file straight in a folder of its own for the session, or the session's own file. */
const stemOf = (fileName: string, end: string) => (fileName.endsWith(end) ? fileName.slice(0, -end.length) : "");

/** Qwen Code: a record per message, its content in the model API's parts. What the program itself adds as the user's is marked. */
const qwenRecord: RecordOf = record => {
  const { type, subtype, timestamp } = record, payload = isRecord(record.systemPayload) ? record.systemPayload : {};
  if (type === "system") return subtype === "custom_title" ? { type: "summary", summary: payload.customTitle } : null;
  if (type !== "user" && type !== "assistant" && type !== "tool_result") return record;
  const parts = records(isRecord(record.message) ? record.message.parts : null);
  const about = { sessionId: record.sessionId, cwd: record.cwd, isSidechain: record.isSidechain, ...(isRecord(record.forkedFrom) ? { forkedFrom: record.forkedFrom.sessionId } : {}) };
  if (type === "user") {
    if (subtype !== undefined && subtype !== "mid_turn_user_message" || record.provenance !== undefined && record.provenance !== "real_user") return null;
    // Where the message carries more than was typed (a hook's words, a turn that was running), the typed words are kept beside it.
    if (typeof payload.displayText === "string") return message(timestamp, "user", [{ type: "text", text: payload.displayText }], about);
    // Files named with @ follow the typed words, after a part of their own that says so and nothing else (decision 90: third-party text without a code; matched whole).
    const files = parts.findIndex(part => part.text === "\n--- Content from referenced files ---");
    return message(timestamp, "user", [...parts.slice(0, files < 0 ? undefined : files).map(part => ("text" in part ? { type: "text", text: part.text } : NOT_READ)), ...(files < 0 ? [] : [NOT_READ])], about);
  }
  if (type === "assistant") {
    return message(timestamp, "assistant", parts.flatMap((part): Record<string, unknown>[] => part.thought === true ? [] : isRecord(part.functionCall)
      ? [{ type: "tool_use", id: part.functionCall.id, name: part.functionCall.name, input: part.functionCall.args }] : "text" in part ? [{ type: "text", text: part.text }] : [NOT_READ]), about);
  }
  const failed = isRecord(record.toolCallResult) && record.toolCallResult.status === "error";
  return message(timestamp, "user", parts.flatMap(({ functionResponse: call }) => {
    if (!isRecord(call)) return [];
    const said = isRecord(call.response) ? call.response.output ?? call.response.error : undefined;
    return [{ type: "tool_result", tool_use_id: call.id, is_error: failed, content: typeof said === "string" ? said : "" }];
  }), about);
};

/** `<project>/chats/<session>.jsonl`, and what a subagent of it did in `<project>/subagents/<session>/agent-<id>.jsonl`. */
const qwenFile = (relative: string, fileName: string): { candidate: boolean; stem: string; parent?: string } => {
  const parts = relative.split("/"), stem = stemOf(fileName, ".jsonl");
  if (parts.length === 3 && parts[1] === "chats") return { candidate: stem !== "", stem };
  return parts.length === 4 && parts[1] === "subagents" && stem.startsWith("agent-") && isValidNativeId(parts[2]) ? { candidate: true, stem, parent: parts[2] } : { candidate: false, stem: "" };
};

export const qwenCodeAdapter = createJsonlAdapter({
  name: "Qwen Code", maxDepth: 3, classify: qwenFile, recordOf: qwenRecord, requireValidStem: true,
  isSubagent: check => check.parent !== undefined,
  parentFor: (check, meta) => check.parent ?? meta.forkedFrom,
  nativeIdFor: check => check.stem,
  allowMetadataFallback: () => false,
});

/** What CodeBuddy writes down besides the conversation. A line of any other type is of a format not known here. */
const CODEBUDDY_KEEPS: ReadonlySet<unknown> = new Set(["file-history-snapshot", "session-meta", "reasoning", "summary", "system"]);

/** CodeBuddy Code: an item per line, as the responses API has them. */
const codebuddyRecord: RecordOf = record => {
  const { type, timestamp } = record, about = { sessionId: record.sessionId, cwd: record.cwd }, how = isRecord(record.providerData) ? record.providerData : {};
  if (type === "message" && (record.role === "user" || record.role === "assistant")) {
    // Put in by the program itself, for the model or for a summary of what came before.
    if (how.isMeta === true || how.isCompactInternal === true || how.agent === "compact") return null;
    return message(timestamp, record.role, typeof record.content === "string" ? record.content
      : records(record.content).flatMap((part): Record<string, unknown>[] => {
        if (part.type !== "input_text" && part.type !== "output_text") return [NOT_READ];
        // A file named with @ is read in as parts before the typed words (decision 90: third-party text without a code; the tag with its own attribute, at the start).
        return typeof part.text === "string" && part.text.trimStart().startsWith("<system-reminder data-role=") ? [] : [{ type: "text", text: part.text }];
      }), about);
  }
  if (type === "function_call") return message(timestamp, "assistant", [{ type: "tool_use", id: record.callId, name: record.name, input: givenIn(record.arguments) }], about);
  if (type === "function_call_result") {
    const said = isRecord(record.output) ? record.output.text : record.output;
    return message(timestamp, "user", [{ type: "tool_result", tool_use_id: record.callId, is_error: record.status !== "completed", content: typeof said === "string" ? said : "" }], about);
  }
  if (type === "ai-title" || type === "topic") return { type: "summary", summary: record.aiTitle ?? record.topic };
  return CODEBUDDY_KEEPS.has(type) ? null : { type };
};

export const codebuddyAdapter = createJsonlAdapter({
  name: "CodeBuddy Code", maxDepth: 1, recordOf: codebuddyRecord, requireValidStem: true,
  classify: (relative, fileName) => ({ candidate: relative.split("/").length === 2 && fileName.endsWith(".jsonl"), stem: stemOf(fileName, ".jsonl") }),
  nativeIdFor: check => check.stem,
  allowMetadataFallback: () => false,
});

/** Copilot CLI: an event per line, what happened in its `data`. A subagent's events are in the same file under its `agentId`, and what a checkpoint repeats is marked. */
const copilotRecord: RecordOf = ({ type, data: raw, timestamp, agentId, checkpoint }) => {
  const data = isRecord(raw) ? raw : {};
  if (agentId !== undefined || checkpoint === true) return null;
  switch (type) {
    // Where it was started. On its own it is a session nobody has spoken to.
    case "session.start": return typeof data.version === "number" && data.version > 1 ? NEWER_FORMAT
      : { type: "progress", sessionId: data.sessionId, cwd: isRecord(data.context) ? data.context.cwd : undefined, timestamp };
    // `source` names what sent a message in the person's place: a skill, another agent.
    case "user.message": return data.source !== undefined && data.source !== "user" || data.isAutopilotContinuation === true ? null : message(timestamp, "user", [{ type: "text", text: data.content }, ...records(data.attachments).map(() => NOT_READ)]);
    case "assistant.message": return message(timestamp, "assistant", [{ type: "text", text: data.content },
      ...records(data.toolRequests).map(call => ({ type: "tool_use", id: call.toolCallId, name: call.name, input: call.arguments }))]);
    case "tool.execution_complete": return message(timestamp, "user", [{ type: "tool_result", tool_use_id: data.toolCallId, is_error: data.success === false,
      content: isRecord(data.result) ? data.result.content : isRecord(data.error) ? data.error.message : "" }]);
    default: return typeof type === "string" && type.includes(".") ? null : { type };
  }
};

export const copilotCliAdapter = createJsonlAdapter({
  name: "Copilot CLI", maxDepth: 1, recordOf: copilotRecord,
  // `<session>/events.jsonl`: the folder is the session.
  classify: (relative, fileName) => { const [folder, , more] = relative.split("/"); return { candidate: more === undefined && fileName === "events.jsonl", stem: folder! }; },
  requireValidStem: true,
  nativeIdFor: check => check.stem,
  allowMetadataFallback: () => false,
});

/** Kimi Code: a journal of the agent's loop. The person's words are at the start of a turn, or are added to one under way. */
const kimiRecord: RecordOf = record => {
  const { type, time } = record;
  if (type === "metadata") return Number.parseInt(String(record.min_protocol_version ?? record.protocol_version), 10) > 1 ? NEWER_FORMAT : null;
  if (type === "turn.prompt" || type === "turn.steer") {
    return isRecord(record.origin) && record.origin.kind === "user" ? message(time, "user", records(record.input).map(part => (part.type === "text" ? part : NOT_READ))) : null;
  }
  const event = type === "context.append_loop_event" && isRecord(record.event) ? record.event : null;
  if (event?.type === "content.part" && isRecord(event.part) && event.part.type === "text") return message(time, "assistant", [event.part]);
  if (event?.type === "tool.call") return message(time, "assistant", [{ type: "tool_use", id: event.toolCallId, name: event.name, input: event.args }]);
  if (event?.type === "tool.result" && isRecord(event.result)) {
    const { output, isError } = event.result;
    return message(time, "user", [{ type: "tool_result", tool_use_id: event.toolCallId, is_error: isError === true, content: output }]);
  }
  return typeof type === "string" ? null : record;
};

/** `<workspace>/<session>/agents/main/wire.jsonl`. */
const kimiFile = (relative: string) => { const parts = relative.split("/"); return { candidate: parts.length === 5 && relative.endsWith("/agents/main/wire.jsonl"), stem: parts[1] ?? "" }; };

const kimiRecords = createJsonlAdapter({
  name: "Kimi Code", maxDepth: 4, recordOf: kimiRecord, classify: kimiFile, allowMetadataFallback: () => false,
  overOf: ({ type }) => (type === "turn.ended" ? true : type === "turn.prompt" ? false : null),
});

/** A session's title and folder are in the `state.json` beside its journal, not in the journal. */
async function kimiState(context: AdapterSourceContext & { root: string }, relative: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
  const { text, truncated } = await readWholeTextBounded(await context.ports.files.open(context.root, relative, signal), signal);
  if (truncated) return null;
  const state: unknown = JSON.parse(text);
  return isRecord(state) ? state : null;
}

export const kimiCodeAdapter: ExternalSessionSourceAdapter = {
  ...kimiRecords,
  async discoverPage(context, cursor, signal, alreadyRead): Promise<AdapterDiscoveryBatch> {
    if (!context.root) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    const at = { ...context, root: context.root }, previous = discoveryCursor(cursor, alreadyRead);
    const walked = await passFiles(at, previous.offset === 0, 4, signal), files = new Map(walked.files.map(file => [file.relative, file.entry]));
    // A subagent at work is the session at work: the newest of its agents' journals says when something last happened. The files come newest first.
    const newest = new Map<string, number>();
    for (const { relative, entry } of walked.files) {
      const [workspace, session, agents] = relative.split("/"), key = `${workspace}/${session}`;
      if (agents === "agents" && entry.name === "wire.jsonl" && !newest.has(key)) newest.set(key, entry.mtime_ms);
    }
    const candidates = walked.files.flatMap(({ relative, entry }) => {
      const [workspace, session, name, more] = relative.split("/"), written = newest.get(`${workspace}/${session}`);
      if (name !== "state.json" || more !== undefined || written === undefined || !files.has(`${workspace}/${session}/agents/main/wire.jsonl`)) return [];
      return [{ relative, session: session!, written, stamp: `${entry.size}:${entry.mtime_ms}:${written}` }];
    });
    const batch = candidates.slice(previous.offset, previous.offset + DISCOVERY_BATCH_SIZE), sessions: AdapterDiscoveryBatch["sessions"] = [];
    let skipped = previous.offset === 0 ? walked.skipped : 0, unsupported = 0;
    for (const { relative, session: id, written, stamp } of batch) {
      signal.throwIfAborted();
      try {
        const found = await recordSession(context, relative, stamp, async () => {
          const state = await kimiState(at, relative, signal);
          if (!state || !isValidNativeId(id)) return "none";
          if (typeof state.cwd !== "string") return "unsupported";
          // Opened and never spoken to.
          if (!state.lastPrompt && !state.title) return "none";
          return {
            native_id: id, title: normalizeTitle(state.title ?? state.lastPrompt), directory: state.cwd, activity: "unknown",
            last_activity_at: normalizeIsoTimestamp(undefined, written) ?? new Date(0).toISOString(),
            forked_from_native_id: isValidNativeId(state.forkedFrom) ? state.forkedFrom : null, return_target: buildCliResumeTarget(context.tool, id),
          };
        });
        if (typeof found !== "string") sessions.push(found);
        if (found !== "unsupported") continue;
        unsupported++;
      } catch (error) { if (signal.aborted) throw error; }
      skipped++;
    }
    return {
      sessions, skipped_count: skipped, total: candidates.length,
      next_cursor: nextDiscoveryCursor(previous, batch.length, candidates.length, sessions.length, unsupported, "Kimi Code"),
    };
  },
};
