import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  ActionError,
  bindActionHandler,
  defineFileContentAction,
  defineFileEntriesAction,
  fileContentOf,
  type ActionCallContext,
  type ActionDefinition,
  type ActionHandlerBinding,
  type BoundActionClient,
  type FileEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { bindFileEntriesHandler } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, t as uiText, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertVersionedFileWritable, readVersionedFile, type VersionedFile } from "@molis-ai/molis-work-storage";
import { hostLog } from "../host-log.js";
import { writeNativePluginJsonResponse } from "../native-plugin-http.js";
import { readWorkbenchText, resolveActionErrorText } from "../ui-error-words.js";
import { sendLocalWebRefusal } from "../web-http.js";
import { computerErrors } from "./computer-policy.js";

/**
 * One record per round that used the computer (specs/computer-use goal §5–6): the goal, the steps in time order with
 * each step's redacted screenshot and receipt, the result and what was left undone.
 */
const SCREENSHOT_RETENTION_DAYS = 30;
const COMPUTER_RECORD_VERSION = 1;
const COMPUTER_RECORD_KIND = "computer_record";

type ComputerStepKind = "look" | "act" | "asked" | "allowed" | "declined" | "refused" | "failed" | "note";

interface ComputerStep {
  readonly at: string;
  readonly kind: ComputerStepKind;
  readonly app: { readonly bundle_id: string; readonly name: string } | null;
  readonly summary: string;
  readonly failure?: Pick<ActionError, "code" | "text_key" | "text_args">;
  readonly receipt?: { readonly state: string; readonly actions: number; readonly refusal?: string; readonly why?: string };
  readonly shot?: string;
  readonly point?: { readonly x: number; readonly y: number };
}

export const COMPUTER_RECORD_ID = /^[a-z0-9-]{8,80}$/u;

/** `computer/records/<id>/record.json`, one file per round. */
export const COMPUTER_RECORD_FILE: VersionedFile<ComputerRecord> = { version: COMPUTER_RECORD_VERSION, field: "version", parse: value => {
  const { id, steps, started_at, ended_at } = value as Partial<ComputerRecord>;
  if (typeof id !== "string" || !Array.isArray(steps) || typeof started_at !== "string" || (ended_at !== null && typeof ended_at !== "string")) throw new Error("not a record");
  return value as ComputerRecord;
} };

export interface ComputerRecord {
  readonly version: typeof COMPUTER_RECORD_VERSION;
  readonly id: string;
  readonly session_id: string;
  readonly run_id: string | null;
  readonly project_id: string | null;
  readonly goal: string;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly outcome: "completed" | "failed" | "stopped" | null;
  readonly unfinished: readonly number[];
  readonly steps: readonly ComputerStep[];
  readonly shots_removed_at: string | null;
}

export function computerStepFailure(error: unknown): ComputerStep["failure"] {
  return error instanceof ActionError ? { code: error.code, text_key: error.text_key, text_args: error.text_args }
    : { code: "actions.execution_failed", text_key: "common.error.internal" };
}

/** Finish a step's summary in the reader's language, including the unfinished list that points to those same steps. */
export function presentComputerRecord(record: ComputerRecord) {
  const steps = record.steps.map(step => {
    if (!step.failure) return step;
    const reason = resolveActionErrorText(step.failure) ?? readWorkbenchText("common.error.internal");
    const summary = step.summary ? readWorkbenchText("workbench.computer-record.error.step-failure", undefined, textArgs({ step: step.summary, reason })) : reason;
    return { ...step, summary };
  });
  return { ...record, steps, unfinished: record.unfinished.map(index => steps[index]!.summary) };
}

export class ComputerRecords {
  private readonly root: string;

  constructor(homeDirectory: string) {
    const resolved = fs.existsSync(homeDirectory) ? fs.realpathSync(homeDirectory) : homeDirectory;
    this.root = path.join(resolved, "computer", "records");
  }

  private folder(id: string): string {
    if (!COMPUTER_RECORD_ID.test(id)) throw computerErrors.invalid("Invalid computer record id", { key: "common.error.invalid" });
    return path.join(this.root, id);
  }

  private save(record: ComputerRecord): ComputerRecord {
    const folder = this.folder(record.id);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, "record.json");
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(record, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
    return record;
  }

  start(input: { readonly session_id: string; readonly run_id: string | null; readonly project_id: string | null; readonly goal: string }): ComputerRecord {
    return this.save({ version: COMPUTER_RECORD_VERSION, id: randomUUID(), session_id: input.session_id, run_id: input.run_id, project_id: input.project_id,
      goal: input.goal, started_at: new Date().toISOString(), ended_at: null, outcome: null, unfinished: [],
      steps: [], shots_removed_at: null });
  }

  get(id: string): ComputerRecord | null {
    // A record too new or not yet upgraded is not read, so nothing below can write over it.
    try {
      const seen = readVersionedFile(COMPUTER_RECORD_FILE, path.join(this.folder(id), "record.json"));
      if (seen.status === "unreadable") hostLog.warn("host", "computer_record_unreadable", undefined, { id });
      return seen.status === "current" ? seen.value : null;
    } catch { return null; }
  }

  list(filter: { readonly session_id?: string } = {}): readonly ComputerRecord[] {
    let names: string[];
    try { names = fs.readdirSync(this.root); } catch { return []; }
    return names.map(name => this.get(name)).filter((record): record is ComputerRecord => !!record
      && (filter.session_id === undefined || record.session_id === filter.session_id))
      .sort((a, b) => b.started_at.localeCompare(a.started_at));
  }

  /** Adds a step, with its redacted screenshot when there is one. */
  step(id: string, step: Omit<ComputerStep, "at" | "shot">, png?: Uint8Array): ComputerRecord | null {
    const record = this.get(id);
    if (!record || record.ended_at) return record;
    let shot: string | undefined;
    if (png) {
      shot = `${String(record.steps.length + 1).padStart(3, "0")}.png`;
      fs.writeFileSync(path.join(this.folder(id), shot), png, { mode: 0o600 });
    }
    const next: ComputerStep = { ...step, at: new Date().toISOString(), ...(shot ? { shot } : {}) };
    return this.save({ ...record, steps: [...record.steps, next] });
  }

  finish(id: string, input: { readonly outcome: "completed" | "failed" | "stopped"; readonly unfinished: readonly number[] }): ComputerRecord | null {
    const record = this.get(id);
    if (!record || record.ended_at) return record;
    return this.save({ ...record, ended_at: new Date().toISOString(), outcome: input.outcome,
      unfinished: [...input.unfinished] });
  }

  /** The bytes of one screenshot of a record; null when it is gone (deleted, or past the retention period). */
  shot(id: string, name: string): Buffer | null {
    if (!/^\d+\.png$/u.test(name)) return null;
    try { return fs.readFileSync(path.join(this.folder(id), name)); } catch { return null; }
  }

  /** A record too new for this build, not yet upgraded or unreadable is not shown, and not this build's to remove either: refused, kept (§2.6). */
  remove(id: string): boolean {
    const folder = this.folder(id);
    if (!fs.existsSync(folder)) return false;
    assertVersionedFileWritable(COMPUTER_RECORD_FILE, path.join(folder, "record.json"));
    fs.rmSync(folder, { recursive: true, force: true });
    return true;
  }

  /** Removes screenshots of records that ended more than the retention period ago; the steps' words stay. */
  sweep(now = Date.now(), retentionDays = SCREENSHOT_RETENTION_DAYS): number {
    let removed = 0;
    for (const record of this.list()) {
      if (!record.ended_at || record.shots_removed_at) continue;
      if (now - Date.parse(record.ended_at) < retentionDays * 24 * 60 * 60 * 1000) continue;
      for (const step of record.steps) if (step.shot) { fs.rmSync(path.join(this.folder(record.id), step.shot), { force: true }); removed += 1; }
      this.save({ ...record, steps: record.steps.map(({ shot: _shot, ...rest }) => rest), shots_removed_at: new Date(now).toISOString() });
    }
    return removed;
  }
}

// ── File source & unscoped files HTTP route (文件 tab, specs/computer-use §5) ─

/** Kept as a literal so this file does not import the Assistant (that file already imports this one). */
export const COMPUTER_RECORD_SOURCE_ID = "system.assistant.rules|computer.records.entries|1";

/** Records whose `project_id` is exactly the caller's project. No project selected lists only records with none. */
export function recordsOwnedBy(records: readonly ComputerRecord[], projectId: string | null): ComputerRecord[] {
  return records.filter(record => record.project_id === projectId);
}

const recordKinds = [{ kind: COMPUTER_RECORD_KIND, title: "电脑操作记录", surface: "computer" }];

export const computerRecordActions = {
  entries: defineFileEntriesAction("computer.records.entries", recordKinds, "电脑操作记录", [], "home"),
  content: defineFileContentAction("computer.records.content", recordKinds, "电脑操作记录", [], "home"),
} as const;

const STEP_LABEL: Record<string, string> = { look: "workbench.computer-record.look", act: "workbench.computer-record.act", asked: "workbench.computer-record.ask", allowed: "workbench.computer-record.allowed", declined: "workbench.computer-record.declined", refused: "workbench.computer-record.refused", failed: "workbench.computer-record.failed", note: "workbench.computer-record.note" };
const OUTCOME_LABEL: Record<string, string> = { completed: "workbench.computer-record.completed", failed: "workbench.computer-record.failed", stopped: "workbench.computer-record.stopped" };
const date = (iso: string) => dateArg(iso, "datetime");

function titleOf(record: ComputerRecord): string {
  const goal = record.goal.trim();
  return goal ? uiText.text("workbench.computer-record.titled-record", { goal, date: date(record.started_at) })
    : uiText.text("workbench.computer-record.untitled-record", { date: date(record.started_at) });
}

function receiptOf(receipt: NonNullable<ComputerRecord["steps"][number]["receipt"]>): string {
  const args = { state: receipt.state, count: receipt.actions };
  return receipt.refusal ? uiText.text("workbench.computer-record.receipt-refused", { ...args, reason: receipt.refusal })
    : uiText.text("workbench.computer-record.receipt", args);
}

function renderMarkdown(source: ComputerRecord): string {
  const record = presentComputerRecord(source);
  const outcome = uiText.text(record.outcome && OUTCOME_LABEL[record.outcome] ? OUTCOME_LABEL[record.outcome]! : "workbench.computer-record.in-progress");
  const lines = [
    "# " + uiText.text("workbench.computer-record.title"),
    record.goal ? uiText.text("workbench.computer-record.goal", { goal: record.goal }) : "",
    uiText.text("workbench.computer-record.timing", { start: date(record.started_at), end: record.ended_at ? date(record.ended_at) : uiText.text("workbench.computer-record.not-ended"), outcome }),
    record.unfinished.length ? "\n" + uiText.text("workbench.computer-record.unfinished") + "\n" + record.unfinished.map(one => "- " + one).join("\n") : "",
    "\n## " + uiText.text("workbench.computer-record.steps"),
  ];
  for (const [index, step] of record.steps.entries()) {
    const app = step.app ? `［${step.app.name}］` : "";
    const receipt = step.receipt ? " " + receiptOf(step.receipt) : "";
    const shot = step.shot ? " " + uiText.text("workbench.computer-record.screenshot", { shot: step.shot }) : "";
    const label = STEP_LABEL[step.kind] ? uiText.text(STEP_LABEL[step.kind]!) : step.kind;
    lines.push(`${index + 1}. ${uiText.text("workbench.computer-record.step", { at: date(step.at), label, app, summary: step.summary, receipt, shot })}`);
  }
  if (!record.steps.length) lines.push(uiText.text("workbench.computer-record.no-steps"));
  if (record.shots_removed_at) lines.push("\n" + uiText.text("workbench.computer-record.screenshots-expired", { date: date(record.shots_removed_at) }));
  return lines.filter(line => line !== "").join("\n");
}

/** The record file-source's definitions and handlers, to be folded into the Assistant's system provider registration. */
export function computerRecordFileSource(homeDirectory: string): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const records = new ComputerRecords(homeDirectory);
  const file = (record: ComputerRecord) => {
    const title = titleOf(record), text = renderMarkdown(record);
    const revision = createHash("sha256").update(JSON.stringify([title, text])).digest("hex");
    return { title, text, revision };
  };
  const entries = (caller: ActionCallContext): FileEntry[] => recordsOwnedBy(records.list(), caller.project_id).map(record => {
    const { title, text, revision } = file(record);
    return {
      subject: { kind: COMPUTER_RECORD_KIND, id: record.id },
      revision, title, folder: [], media_type: "text/markdown", size: Buffer.byteLength(text),
      updated_at: record.shots_removed_at ?? record.ended_at ?? record.steps.at(-1)?.at ?? record.started_at,
      open: null,
    };
  });
  const handlers: ActionHandlerBinding[] = [
    bindFileEntriesHandler(computerRecordActions.entries, entries),
    bindActionHandler(computerRecordActions.content, async ({ subject }, caller) => {
      const record = records.get(subject.id);
      if (!record || record.project_id !== caller.project_id) throw computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" });
      return fileContentOf({ subject, ...file(record), media_type: "text/markdown" });
    }),
  ];
  return { definitions: Object.values(computerRecordActions), handlers };
}

/** The project list has no project, so the 文件 tab reads computer records that were never filed under one, as the person in their Home. */
export async function handleUnscopedComputerFiles(request: IncomingMessage, response: ServerResponse, url: URL, home: BoundActionClient): Promise<boolean> {
  const route = /^\/api\/side\/files\/(sources|entries|content)$/u.exec(url.pathname)?.[1];
  if (!route) return false;
  const json = (status: number, body: unknown) => writeNativePluginJsonResponse(response, { status, body });
  if (request.method !== "GET") { json(405, { error: "Method not allowed" }); return true; }
  const described = { id: COMPUTER_RECORD_SOURCE_ID, plugin_id: "system.assistant.rules", title: uiText.text("workbench.computer-record.title"), kinds: [{ ...recordKinds[0], title: uiText.text("workbench.computer-record.title") }] };
  try {
    if (route === "sources") { json(200, { sources: [described] }); return true; }
    if (url.searchParams.get("source") !== COMPUTER_RECORD_SOURCE_ID) throw computerErrors.not_found("Computer record source missing", { key: "workbench.computer-record.source-missing" });
    if (route === "entries") {
      const page = await home.invoke(computerRecordActions.entries, { cursor: url.searchParams.get("cursor") || null, limit: 500 });
      json(200, { page });
      return true;
    }
    const kind = url.searchParams.get("kind") ?? "", id = url.searchParams.get("id") ?? "";
    if (kind !== COMPUTER_RECORD_KIND || !id) throw computerErrors.invalid("Invalid computer record reference", { key: "workbench.computer-record.file-required" });
    const content = await home.invoke(computerRecordActions.content, { subject: { kind, id } });
    json(200, { content, via: "content" });
    return true;
  } catch (error) {
    sendLocalWebRefusal(response, error);
    return true;
  }
}
