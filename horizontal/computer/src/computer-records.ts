import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertVersionedFileWritable, readVersionedFile, type VersionedFile } from "@molis-ai/molis-work-storage";
import { hostLog, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { computerErrors } from "./computer-policy.js";

/**
 * One record per round that used the computer (specs/computer-use goal §5–6): the goal, the steps in time order with
 * each step's redacted screenshot and receipt, the result and what was left undone.
 */
const SCREENSHOT_RETENTION_DAYS = 30;
const COMPUTER_RECORD_VERSION = 1;
export const COMPUTER_RECORD_KIND = "computer_record";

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

const unfinishedSteps = (record: ComputerRecord): number[] =>
  record.steps.flatMap((step, index) => step.kind === "refused" || step.kind === "failed" || step.kind === "declined" ? [index] : []);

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

  finish(id: string, input: { readonly outcome: "completed" | "failed" | "stopped"; readonly unfinished: readonly number[]; readonly ended_at?: string }): ComputerRecord | null {
    const record = this.get(id);
    if (!record || record.ended_at) return record;
    return this.save({ ...record, ended_at: input.ended_at ?? new Date().toISOString(), outcome: input.outcome,
      unfinished: [...input.unfinished] });
  }

  /** Ends the record of a round that is over; the steps that were refused, failed or declined are what it left undone. */
  settle(id: string, outcome: "completed" | "failed" | "stopped"): void {
    const record = this.get(id);
    if (record) this.finish(id, { outcome, unfinished: unfinishedSteps(record) });
  }

  /**
   * The records a process that went away left open end as stopped, at the last step they have, so their pictures are kept the same time
   * as any other's. Only the Host that is starting calls this: no round can hold the computer yet.
   */
  endInterrupted(): void {
    for (const record of this.list()) {
      if (!record.ended_at) this.finish(record.id, { outcome: "stopped", unfinished: unfinishedSteps(record), ended_at: record.steps.at(-1)?.at ?? record.started_at });
    }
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
