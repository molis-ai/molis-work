import { createHash } from "node:crypto";
import { appendFileSync, closeSync, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import { currentCallId, markCallRecorded, refusalExpected, type CallContext, type CallDescription, type CallOutcome, type CallWords } from "@molis-ai/molis-work-kernel";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { resolveHomeDirectory, withFileLock } from "@molis-ai/molis-work-storage";

/** A Home reached through a link still has the same transport identity. */
export const actionGatewayHomeId = (home: string) => createHash("sha256").update(resolveHomeDirectory(home)).digest("hex");

/** What a forwarding process may ask the gateway for; each has its own checks and its own body size (`action-gateway-http.ts`). */
export const ACTION_GATEWAY_OPERATIONS = ["discover", "discoverOne", "invoke", "home.snapshot", "management.invoke", "plugin.install",
  "context.describe", "context.tool", "context.restore", "context.alias", "account.connect"] as const;
export type ActionGatewayOperation = typeof ACTION_GATEWAY_OPERATIONS[number];
/**
 * The header that names the operation, so the Host knows which checks and which size limit apply before it reads any of the body.
 * The body names the same operation (`operation`); a body for another operation is refused.
 */
export const ACTION_GATEWAY_OPERATION_HEADER = "x-molis-work-operation";

/**
 * One finished call as the diagnostic log keeps it: what was called, for whom, how it ended, and the number of the operation it was part of.
 * Inputs and results are never kept. A row is not business data: it is written for the person who needs to find out what happened.
 */
export interface ActionCallRecord {
  at: string;
  /** The number of the operation (a request, a tool call, a round); a person is shown the first eight characters. */
  call_id: string;
  /** `unknown`: no action of the caller's project has the id it asked for. */
  operation: "command" | "query" | "unknown";
  capability_id: string;
  provider_id: string;
  provider_title: string;
  title: string;
  /** The keys `title` and `provider_title` were read from: a page shows the record in its reader's language (`localizeCallRecords`). */
  words?: CallWords;
  actor_id: string;
  audience: string;
  project_id: string | null;
  ok: boolean;
  code?: string;
  /** S-12 developer diagnostic only for a command that ran and failed. Pages use the code, never this line. */
  message?: string;
  /** Turned away before its handler began (shown as 「未执行」): nothing was done, and the row only says who asked for what, that it ended so, and the error code. */
  refused?: true;
  /** The plugin (Manifest `plugin_id`) whose running action made this call through its action directory (`actions:delegate`); `actor_id` stays the original caller. */
  delegated_by?: string;
  /** Fields the input carried that the action does not declare, dropped before its handler (batch 113 W1-b): names only, for whoever wrote the call. */
  undeclared_fields?: string[];
  /** Where a command's result did not fit its `output_schema`; the result was handed over as it is (decision 70). Paths and constraints, never values. */
  output_mismatch?: string[];
  /** Identical consecutive outcomes (a page polling the same command) are one entry: how many, and the latest time. */
  count?: number;
  last_at?: string;
  /** For an entry of several operations: all their distinct IDs, so any of them can be looked up. `call_id` is the latest. */
  call_ids?: string[];
  /** For an entry of refusals to unknown ids: all their distinct IDs. */
  capability_ids?: string[];
}

const RELATIVE_PATH = "logs/action-calls.jsonl";
/** A prefix shorter than this would match nearly every operation. The settings page that looks a number up says so by the same count. */
export const MIN_CALL_ID_PREFIX = 6;
const COALESCE_MS = 10 * 60_000;
const OPERATIONS: readonly string[] = ["command", "query", "unknown"];

/** A client asking for ids that do not exist is one entry whatever it asked for; any other repeat needs the same call. */
const unknownId = (row: ActionCallRecord) => row.refused === true && row.code === "actions.missing";
const sameCall = (a: ActionCallRecord, b: ActionCallRecord) => a.actor_id === b.actor_id && a.audience === b.audience && a.project_id === b.project_id
  && a.ok === b.ok && a.code === b.code && a.refused === b.refused && a.delegated_by === b.delegated_by
  && (unknownId(a) && unknownId(b) || a.capability_id === b.capability_id && a.provider_id === b.provider_id && a.operation === b.operation);
/**
 * What the log keeps of the text a failed command gave (the only row that keeps one; a refused call and a failed read keep their code alone).
 * A contract failure lists the fields that did not fit (`/客户 type`), and for a record keyed by what a person typed those names are the input's
 * or the result's, which is never kept: only that the contract was not met stays. This holds for every message with these codes, whoever wrote it.
 */
const reasonOf = (outcome: Extract<CallOutcome, { ok: false }>): string =>
  outcome.code?.startsWith("actions.input_invalid") ? "Action input failed validation"
    : outcome.code?.startsWith("actions.output_invalid") ? "Action output failed validation" : redactSecrets(outcome.message);
/** Which kind of row a call leaves, if any: every command, a read that failed or had an output mismatch, or a call to an unknown id. */
function recordedOperation(operation: string, outcome: CallOutcome): ActionCallRecord["operation"] | undefined {
  if (operation === "command") return "command";
  if (outcome.ok && !outcome.output_mismatch?.length) return undefined;
  return operation === "query" ? "query" : "unknown";
}

function parseRow(line: string): ActionCallRecord | undefined {
  let row: Partial<ActionCallRecord> | undefined;
  // A line that is not JSON is a torn write from a crash mid-append: not a row of this log.
  try { row = JSON.parse(line) as Partial<ActionCallRecord>; } catch { return undefined; }
  // Diagnostics need an addressable call ID; redact any stored message before serving diagnostics (C-02).
  if (typeof row?.call_id !== "string" || !row.call_id || !OPERATIONS.includes(row.operation ?? "") || typeof row.capability_id !== "string" || typeof row.at !== "string") {
    return undefined;
  }
  const record = row as ActionCallRecord;
  return typeof record.message === "string" ? { ...record, message: redactSecrets(record.message) } : record;
}

/** Read newest first without buffering the history. Each block is decoded only at complete line boundaries. */
function* newestRows(file: string): Generator<ActionCallRecord> {
  let fd: number;
  try { fd = openSync(file, "r"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    let end = stat.size;
    let parts: Buffer[] = [];
    while (end > 0) {
      const length = Math.min(end, stat.blksize);
      end -= length;
      const block = Buffer.allocUnsafe(length);
      const read = readSync(fd, block, 0, length, end);
      let right = read;
      for (let i = read - 1; i >= 0; i--) {
        if (block[i] !== 0x0a) continue;
        parts.push(block.subarray(i + 1, right));
        const row = parseRow(Buffer.concat(parts.reverse()).toString("utf8"));
        if (row) yield row;
        parts = [];
        right = i;
      }
      parts.push(block.subarray(0, right));
    }
    const first = parseRow(Buffer.concat(parts.reverse()).toString("utf8"));
    if (first) yield first;
  } finally { closeSync(fd); }
}

/** Keep each append independent across processes. Consecutive repetitions fold when displayed or looked up. */
function* groupedRows(file: string): Generator<ActionCallRecord> {
  let latest: ActionCallRecord | undefined, earliest: ActionCallRecord | undefined;
  const calls = new Set<string>(), capabilities = new Set<string>();
  let count = 0;
  const group = () => count === 1 ? latest! : { ...(unknownId(latest!) ? latest! : earliest!), call_id: latest!.call_id, at: earliest!.at, last_at: latest!.at, count,
    call_ids: [...calls].reverse(), ...(unknownId(latest!) ? { capability_ids: [...capabilities].reverse() } : {}) };
  for (const row of newestRows(file)) {
    if (earliest && (!sameCall(earliest, row) || Date.parse(earliest.at) - Date.parse(row.at) >= COALESCE_MS)) {
      yield group();
      latest = undefined; count = 0; calls.clear(); capabilities.clear();
    }
    latest ??= row;
    earliest = row;
    count++;
    calls.add(row.call_id);
    if (unknownId(row)) capabilities.add(row.capability_id);
  }
  if (latest) yield group();
}

/**
 * A local history of calls, kept in the Home next to other local records: every command, and a read only when it failed.
 * A call turned away before its handler began (`refused`) leaves a row too, marked as not run: a person who is told "no" will look for why.
 * That row is a diagnostic, not a business record. It names who asked, for what, how it ended and the error code, and keeps no content: not the
 * input, not a result, not what the provider said. A failed read is kept the same way. Only a command that ran and failed keeps a line of
 * what went wrong, as it did before. So the rule that a cancelled, revoked or disabled call writes no business record is not touched by it.
 */
export class ActionCallLog {
  private readonly file: string;
  constructor(homeDirectory: string) { this.file = path.join(homeDirectory, RELATIVE_PATH); }

  record(caller: CallContext, action: CallDescription, outcome: CallOutcome): void {
    const operation = recordedOperation(action.operation, outcome);
    // A refusal that a page was looking for (an optional area its project does not have) is its answer, not something a person will look up.
    if (!operation || !outcome.ok && outcome.refused && refusalExpected(outcome.code)) return;
    const row: ActionCallRecord = { at: new Date().toISOString(), call_id: caller.call_id, operation, capability_id: action.capability_id, provider_id: action.provider_id ?? "",
      provider_title: action.provider_title, title: action.title, ...(action.words ? { words: action.words } : {}), actor_id: caller.actor_id, audience: caller.audience ?? "user", project_id: caller.project_id ?? null,
      ok: outcome.ok, ...(outcome.ok ? {} : { ...(outcome.code ? { code: outcome.code } : {}), ...(outcome.refused ? { refused: true as const } : {}),
        ...(operation === "command" && !outcome.refused ? { message: reasonOf(outcome) } : {}) }),
      ...(caller.delegated_by ? { delegated_by: caller.delegated_by } : {}),
      ...(outcome.undeclared_fields?.length ? { undeclared_fields: [...outcome.undeclared_fields] } : {}),
      ...(outcome.output_mismatch?.length ? { output_mismatch: [...outcome.output_mismatch] } : {}) };
    // Looking at the end and appending are one step across processes: while another writer's row is only partly visible, its end looks like a crash's.
    withFileLock(`${this.file}.lock.sqlite`, () => {
      const fd = openSync(this.file, "a+");
      try {
        const end = fstatSync(fd).size, last = Buffer.alloc(1);
        // A crash can leave an unterminated line. Keep the next complete append on its own JSONL line.
        const separator = end && readSync(fd, last, 0, 1, end - 1) && last[0] !== 0x0a ? "\n" : "";
        appendFileSync(fd, separator + JSON.stringify(row) + "\n", "utf8");
      } finally { closeSync(fd); }
    });
    // Only now that the row is in the file may the operation that is waiting for its answer show its number to a person.
    if (currentCallId() === caller.call_id) markCallRecorded();
  }

  /** Newest first, for one project or for Home (null). */
  list(projectId: string | null, limit = Infinity): ActionCallRecord[] {
    return this.matching(limit, row => row.project_id === projectId);
  }

  /** The rows of the operation that has this number (or whose number starts with it, from six characters), in any project; newest first. */
  find(prefix: string, limit = Infinity): ActionCallRecord[] {
    const wanted = prefix.trim().toLowerCase();
    if (wanted.length < MIN_CALL_ID_PREFIX) return [];
    return this.matching(limit, row => (row.call_ids ?? [row.call_id]).some(id => id.toLowerCase().startsWith(wanted)));
  }

  /** The newest rows of every project, for a page that asks "what went wrong lately". */
  recent(limit = Infinity, { failedOnly = false }: { failedOnly?: boolean } = {}): ActionCallRecord[] {
    return this.matching(limit, row => !failedOnly || !row.ok);
  }

  private matching(limit: number, matches: (row: ActionCallRecord) => boolean): ActionCallRecord[] {
    const rows: ActionCallRecord[] = [];
    if (limit > 0) for (const row of groupedRows(this.file)) {
      if (matches(row)) rows.push(row);
      if (rows.length >= limit) break;
    }
    return rows;
  }
}
