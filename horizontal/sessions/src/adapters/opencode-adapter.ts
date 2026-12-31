import type { ExternalToolAccess } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { sessionsErrors as errors, type ExternalSessionEntry } from "@molis-ai/molis-work-contracts/services/sessions";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { sessionSourceFailure, type AdapterDiscoveryBatch, type AdapterSourceContext, type ExternalSessionSourceAdapter } from "../ports.js";
import { buildCliResumeTarget, isValidNativeId, makeEntry, newsOfWhole, normalizeIsoTimestamp, normalizeTitle, paginateAndSearchTranscript, type ParsedTranscriptResult } from "./shared.js";

const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const recordAt = (value: unknown, key: string): Record<string, unknown> => (isRecord(value) && isRecord(value[key]) ? value[key] : {});

/** What the route's command says, in the words of the version that is installed. */
async function ask(context: AdapterSourceContext, route: ExternalToolAccess, signal: AbortSignal, nativeId = ""): Promise<{ said: unknown; missing: boolean }> {
  if (route.via !== "command") throw sessionSourceFailure("version_mismatch", "Unexpected route for OpenCode", false);
  const { commands } = context.ports, before = route.older?.before.split(".").map(Number), now = before && (await commands.version(context.entry_id, signal)).split(".").map(Number);
  const older = before && now && (now[0]! - before[0]! || now[1]! - before[1]!) < 0;
  const result = await commands.run(context.entry_id, (older ? route.older! : route).argv.map(part => (part === "{session_id}" ? nativeId : part)), signal);
  if (result.exit_code !== 0) {
    // Decision 90 fallback: OpenCode gives no code for this. It only selects the refusal shown.
    if (/session not found/iu.test(result.stderr)) return { said: null, missing: true };
    throw sessionSourceFailure("read_error", "OpenCode command failed", true);
  }
  try { return { said: JSON.parse(result.stdout), missing: false }; } catch { throw sessionSourceFailure("parse_error", "Invalid JSON from OpenCode", false); }
}

type Said = Omit<ExternalSessionEntry, "position" | "truncated" | "at"> & { segments?: string[] };
const words = (role: "you" | "tool", text: unknown): Said[] => (typeof text === "string" && text.trim() ? [{ role, text }] : []);
const NOT_READ: Said = { role: "note", text: "[附件未读取]" };
/** A tool's step: what it was given and what came of it, one after the other. */
const step = (name: unknown, status: unknown, given: unknown, output: string): Said => {
  const segments = [JSON.stringify(given ?? {}), output].filter(Boolean);
  return { role: "tool_step", text: segments.join("\n"), segments, step: { name: typeof name === "string" ? name : "tool", status: status === "completed" ? "ok" : status === "error" ? "failed" : "unknown" } };
};

/** One message as 2.x exports it. */
function said(message: Record<string, unknown>): Said[] {
  switch (message.type) {
    case "user": return [...words("you", message.text), ...records(message.files).map(() => NOT_READ)];
    case "shell": return [step("shell", message.status, { command: message.command }, typeof message.output === "string" ? message.output : "")];
    case "assistant": return records(message.content).flatMap(part => {
      if (part.type !== "tool") return part.type === "text" ? words("tool", part.text) : [];
      const state = recordAt(part, "state"), error = recordAt(state, "error").message;
      return [step(part.name, state.status, state.input, typeof error === "string" ? error : records(state.content).map(({ text }) => (typeof text === "string" ? text : "")).filter(Boolean).join("\n"))];
    });
    default: return [];
  }
}

/** The same as 1.x exports it: a message's `info`, and its parts beside it. */
function saidBefore(message: Record<string, unknown>): Said[] {
  const person = recordAt(message, "info").role === "user";
  return records(message.parts).flatMap(part => {
    // Added by the program to what the person wrote.
    if (part.synthetic === true) return [];
    if (part.type === "text") return words(person ? "you" : "tool", part.text);
    if (part.type === "file") return [NOT_READ];
    if (part.type !== "tool") return [];
    const state = recordAt(part, "state");
    return [step(part.tool, state.status, state.input, typeof state.output === "string" ? state.output : typeof state.error === "string" ? state.error : "")];
  });
}

/** The conversation, and `over` once its last turn is. Without that it is under way, or was cut off, or the version writes nothing of it: nobody can tell. */
async function transcript(context: AdapterSourceContext, nativeId: string, signal: AbortSignal): Promise<ParsedTranscriptResult & { over: true | null }> {
  if (!isValidNativeId(nativeId)) throw errors.not_found("Invalid native session ID", { key: "common.error.not-found" });
  const { said: exported, missing } = await ask(context, context.tool.sessions.read, signal, nativeId);
  if (missing) throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
  if (!isRecord(exported) || !Array.isArray(exported.messages)) throw errors.version_unreadable("Unsupported OpenCode export", { key: "workbench.sessions.reason-version-mismatch" });
  const entries: ExternalSessionEntry[] = [], entry_segments: Array<readonly string[] | undefined> = [];
  let over: true | null = null;
  for (const message of records(exported.messages)) {
    const info = isRecord(message.info) ? message.info : message, at = normalizeIsoTimestamp(recordAt(info, "time").created);
    (isRecord(message.info) ? saidBefore(message) : said(message)).forEach(({ segments, ...entry }, part) => {
      entries.push(makeEntry({ ...entry, position: `${String(info.id)}:${part}`, at }));
      entry_segments.push(segments);
    });
    if (message.type === "idle" || message.type === "user") over = message.type === "idle" || null;
  }
  return { entries, entry_segments, activity: over ? "idle" : "unknown", partial_stop: null, over };
}

/** OpenCode keeps every project's sessions in one store of its own, which it is asked for: nothing of the store is opened here. */
export const opencodeAdapter: ExternalSessionSourceAdapter = {
  async discoverPage(context, cursor, signal): Promise<AdapterDiscoveryBatch> {
    if (cursor !== null) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    const { said: listed } = await ask(context, context.tool.sessions.discover, signal), rows = isRecord(listed) ? listed.data : listed;
    if (!Array.isArray(rows)) throw sessionSourceFailure("parse_error", "Unexpected session list from OpenCode", false);
    const sessions = records(rows).flatMap((row): AdapterDiscoveryBatch["sessions"] => {
      const time = recordAt(row, "time"), updated = normalizeIsoTimestamp(time.updated ?? row.time_updated), parent = row.parentID ?? row.parent_id, directory = recordAt(row, "location").directory ?? row.directory;
      if (!isValidNativeId(row.id) || !updated) return [];
      const subagent = isValidNativeId(parent);
      return [{
        native_id: row.id, title: normalizeTitle(row.title), directory: typeof directory === "string" ? directory : null, last_activity_at: updated,
        // A turn that was cut off never says so: only an end after the last start is certain.
        activity: typeof time.idle === "number" && time.idle >= (typeof time.busy === "number" ? time.busy : 0) ? "idle" : "unknown",
        forked_from_native_id: subagent ? parent : null, ...(subagent ? { subagent: true as const } : {}), return_target: subagent ? null : buildCliResumeTarget(context.tool, row.id),
      }];
    });
    return { sessions, skipped_count: rows.length - sessions.length, next_cursor: null, total: rows.length };
  },
  async readHistory(context, nativeId, input, signal) {
    return paginateAndSearchTranscript(await transcript(context, nativeId, signal), input);
  },
  async readNews(context, nativeId, from, signal) {
    const { entries, over } = await transcript(context, nativeId, signal);
    return { ...newsOfWhole(entries, from), over };
  },
};
