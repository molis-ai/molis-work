import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { BACKGROUND_TASK_DONE_STATES, exactBoundActionView, type ActionReference, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { StateRingState } from "@molis-ai/molis-work-contracts/platform/ui";
import type { BackgroundTaskRow, BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { createHash } from "node:crypto";
import { assistantErrors } from "./assistant-errors.js";
import { followedJobKey } from "./assistant-jobs.js";
import { assistantWords } from "./assistant-saved-text.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/**
 * Tasks no conversation started report to the scope's Assistant once they end (specs/work-line contract-design §9; user decision
 * 2026-11-15): a provider marks such a row `reports_to: "assistant"`. When a project's table shows it ended — done or failed — the
 * system opens a new conversation in that project for the person, and the Assistant runs one round in it that only reports and
 * advises (user decision 2026-12-01, specs/slimming-and-unified-permissions §5.9 item 31: there is no main conversation). Nothing
 * here is polled: the table is read again only where something changed (the project's journal, its plugins' libraries), and a
 * round that could not start yet is looked at again when the Assistant's own store changes.
 */

/** The states a report is for: what ended well, and what ended without being done. */
const DONE = BACKGROUND_TASK_DONE_STATES;
const FAILED: ReadonlySet<StateRingState> = new Set(["failed"]);
export const reportedEnd = (row: Pick<BackgroundTaskRow, "state">): "done" | "failed" | null => DONE.has(row.state) ? "done" : FAILED.has(row.state) ? "failed" : null;

/** One task a report tells of: its row and how it ended. */
export interface EndedTask { row: BackgroundTaskRow; end: "done" | "failed" }
/** What one report answers: the tasks of one project that one read of its table found ended and not yet told. */
export interface TaskReport { project_id: string; tasks: readonly EndedTask[] }

interface ReportPorts {
  /** The project's table, read as the person (the same read the task panel makes). */
  table(projectId: string): Promise<BackgroundTasksReadResult>;
  /** Which project changed (`null`: the Assistant's own store). */
  changes(listener: (projectId: string | null) => void): () => void;
  /**
   * Report the ended tasks one read found in a project, together: `reported` (one round started), `noticed` (permanent
   * refusal prevented starting a round, so the person was told once of each by notice), `later` (the round could not
   * start yet: all of them wait for the next change), `none` (each reported before — once only per task, across restarts).
   */
  report(report: TaskReport): Promise<"reported" | "noticed" | "later" | "none">;
  /** Optional minimum spacing between reads of one project's table (defaults to LOOK_MS). */
  lookMs?: number;
  /** Optional base backoff delay for transient failure retries (defaults to lookMs / LOOK_MS). */
  retryDelayMs?: number;
}

/** R8, §7 C7: existing spacing for table reads and retry backoff. It never limits the number of attempts. */
const LOOK_MS = 1000;
/** R8, §7 C2/C7: one report page. Every remaining task stays pending for the following round. */
const REPORT_BATCH_LIMIT = 20;
const BUSY_REPORT_CODES = new Set(["assistant.state", "assistant.busy", "agent.session_busy", "assistant.runtime_busy"]);
const NOTICE_ONLY_REPORT_CODES = new Set([
  "agent.model_not_configured",
  "assistant.model_missing",
  "assistant.character_unavailable",
  "assistant.executor_unavailable",
  "assistant.unsupported",
]);

export class AssistantTaskReports {
  readonly #told = new Set<string>();
  readonly #pending = new Set<string>();
  readonly #queue = new Set<string>();
  readonly #lastAt = new Map<string, number>();
  readonly #failures = new Map<string, number>();
  readonly #retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  #off: (() => void) | undefined;
  #looking: Promise<void> | undefined;
  #waitCancel: (() => void) | undefined;
  #closed = false;
  constructor(private readonly ports: ReportPorts) {}

  start(): void {
    if (this.#off || this.#closed) return;
    this.#off = this.ports.changes(projectId => {
      // The Assistant's own store changed (a round ended, a work moved): what waited for an idle conversation is looked at again.
      if (projectId === null) {
        for (const waiting of this.#pending) {
          this.#clearRetry(waiting);
          this.#queue.add(waiting);
        }
      } else {
        this.#clearRetry(projectId);
        this.#failures.delete(projectId);
        this.#queue.add(projectId);
      }
      if (this.#queue.size) this.#look();
    });
  }
  close(): void {
    this.#closed = true;
    this.#off?.();
    this.#off = undefined;
    this.#waitCancel?.();
    for (const timer of this.#retryTimers.values()) clearTimeout(timer);
    this.#retryTimers.clear();
    this.#queue.clear();
    this.#pending.clear();
    this.#failures.clear();
  }
  /** Settled once what was asked to be looked at has been (for tests and for the Host's own shutdown). */
  async idle(): Promise<void> { while (this.#looking) await this.#looking; }

  #clearRetry(projectId: string): void {
    const timer = this.#retryTimers.get(projectId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#retryTimers.delete(projectId);
    }
  }

  #scheduleRetry(projectId: string, failures: number): void {
    this.#clearRetry(projectId);
    const baseMs = this.ports.retryDelayMs ?? this.ports.lookMs ?? LOOK_MS;
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, baseMs * failures));
    const timer = setTimeout(() => {
      this.#retryTimers.delete(projectId);
      if (this.#closed) return;
      this.#queue.add(projectId);
      this.#look();
    }, delay);
    timer.unref?.();
    this.#retryTimers.set(projectId, timer);
  }

  #look(): void {
    if (this.#looking || this.#closed) return;
    this.#looking = (async () => {
      const lookMs = this.ports.lookMs ?? LOOK_MS;
      while (this.#queue.size && !this.#closed) {
        const projectId = this.#queue.values().next().value!;
        this.#queue.delete(projectId);
        // A project that keeps writing is read at most once a second: what changed meanwhile is in the next read.
        const wait = (this.#lastAt.get(projectId) ?? -Infinity) + lookMs - Date.now();
        if (wait > 0) {
          await new Promise<void>(resolve => {
            const done = () => {
              this.#waitCancel = undefined;
              resolve();
            };
            const timer = setTimeout(done, wait);
            timer.unref?.();
            this.#waitCancel = () => {
              clearTimeout(timer);
              done();
            };
          });
        }
        if (this.#closed) return;
        this.#lastAt.set(projectId, Date.now());
        try {
          await this.#lookAt(projectId);
          this.#clearRetry(projectId);
          this.#failures.delete(projectId);
        } catch {
          const failures = (this.#failures.get(projectId) ?? 0) + 1;
          this.#failures.set(projectId, failures);
          if (!this.#closed) {
            this.#pending.add(projectId);
            this.#scheduleRetry(projectId, failures);
          }
        }
      }
    })().finally(() => {
      this.#looking = undefined;
      if (this.#queue.size && !this.#closed) this.#look();
    });
  }

  async #lookAt(projectId: string): Promise<void> {
    const table = await this.ports.table(projectId);
    // What ended in one read goes in one report (bounded per batch): the same end of the same task is reported once,
    // by this process, then by the notice the report raises for it (across restarts).
    const ended = table.tasks.flatMap(row => {
      const end = row.reports_to === "assistant" ? reportedEnd(row) : null;
      const key = JSON.stringify([projectId, row.id, end, row.updated_at]);
      return end && !this.#told.has(key) ? [{ row, end, key }] : [];
    });
    if (!ended.length || this.#closed) {
      this.#pending.delete(projectId);
      return;
    }
    const batch = ended.slice(0, REPORT_BATCH_LIMIT);
    const answer = await this.ports.report({ project_id: projectId, tasks: batch.map(({ row, end }) => ({ row, end })) });
    if (answer === "later") {
      this.#pending.add(projectId);
      return;
    }
    for (const { key } of batch) this.#told.add(key);
    if (ended.length > batch.length) {
      if (answer === "none" || answer === "noticed") {
        this.#pending.delete(projectId);
        this.#queue.add(projectId);
      } else {
        this.#pending.add(projectId);
      }
    } else {
      this.#pending.delete(projectId);
    }
  }
}

interface ReportRoundPorts {
  store: Pick<AssistantStore, "noticeReceipts" | "raiseNotice" | "unstartedFrom" | "update">;
  actorId: string;
  /** A new conversation the system opens for the person in the project, titled by what ended. */
  open(project: LocalHostProjectReference, title: string): Promise<StoredWork>;
  /** Start the round that only reports, as the Host (`report_only`). */
  start(work: StoredWork, text: string): Promise<unknown>;
  /** The jobs this person's works in the project follow: a row about one is that conversation's news. Read once per report. */
  followed(projectId: string): Promise<ReadonlySet<string>>;
}

/**
 * Tasks no conversation started have ended and report to the Assistant (`reports_to: "assistant"`): the person is told once of each (a
 * notice per task, kept across restarts by its key, opening the report), and the system opens one new conversation in the project
 * whose one round only reports and advises (`reportOnlyAuthority`, the read-only report role), for all that one read of the project
 * found ended. A job some conversation started and follows is that conversation's news, not reported here.
 */
export class AssistantReportRounds {
  /** Exact `(provider_id, job_id)` ownership key used by `followed` deduplication. */
  static followedKey(providerId: string, jobId: string): string {
    return followedJobKey(providerId, jobId);
  }

  constructor(private readonly ports: ReportRoundPorts) {}

  async report(report: TaskReport, project: LocalHostProjectReference): Promise<"reported" | "noticed" | "later" | "none"> {
    const keyOf = ({ row, end }: EndedTask) => `task-report-${createHash("sha256").update(JSON.stringify([report.project_id, row.id, end, row.updated_at])).digest("base64url").slice(0, 32)}`;
    const unseen = report.tasks.map(task => ({ ...task, key: keyOf(task) }))
      .filter(task => !this.ports.store.noticeReceipts.has(this.ports.actorId, task.key));
    if (!unseen.length) return "none";
    // A job a conversation started and follows returns to it (assistant-jobs.ts), matched by exact `(provider_id, job_id)`.
    const followed = await this.ports.followed(report.project_id);
    const news = unseen.filter(task => !followed.has(AssistantReportRounds.followedKey(task.row.source.provider_id, task.row.subject.id))).slice(0, REPORT_BATCH_LIMIT);
    if (!news.length) return "none";
    // The conversation is the report's own, titled by what this batch reports. Like any conversation whose first round did not start,
    // one opened for an earlier try (busy, refused, or the Host stopped before it began) stays as it was and the next try goes on in
    // it, under what it reports now: nothing is deleted, and at most one such conversation waits in a project.
    const title = clipReportField(news[0]!.row.title, 120);
    const waiting = this.ports.store.unstartedFrom(this.ports.actorId, REPORT_SURFACE, report.project_id);
    const work = !waiting ? await this.ports.open(project, title)
      : waiting.title === title ? waiting : this.ports.store.update(this.ports.actorId, waiting.work_id, null, { title }, false);
    let startedRound = false;
    try {
      await this.ports.start(work, reportWords(news));
      startedRound = true;
    } catch (error) {
      const code = String((error as { code?: unknown } | undefined)?.code ?? "");
      // The round could not start yet: the report waits for the next change.
      if (BUSY_REPORT_CODES.has(code)) return "later";
      // Permanent refusals (no model, unavailable character/executor) cannot start a round: still tell the person once.
      // Any other error is transient: propagate so neither noticeReceipts nor #told silently swallows the report.
      if (!NOTICE_ONLY_REPORT_CODES.has(code)) throw error;
    }
    for (const { row, end, key } of news) {
      this.ports.store.raiseNotice(this.ports.actorId, {
        kind: end === "failed" ? "failed" : "completed",
        // Reported: the notice opens the conversation. Told by notice only: there is no conversation; it opens the task's own place.
        ...(startedRound ? { work_id: work.work_id, work_title: work.title }
          : { work_title: row.title, ...(row.open?.id ? { open: { surface: row.open.surface, id: row.open.id, title: row.open.title, project_id: report.project_id } } : {}) }),
        text: assistantWords(end === "done" ? "workbench.assistant-notice.task-report-done" : "workbench.assistant-notice.task-report-failed", { title: row.title, from: row.origin.title }),
      }, key);
    }
    return startedRound ? "reported" : "noticed";
  }
}

/** Where a conversation the system opened for a report comes from (its `origin`): how one left unstarted by a stop is found again. */
export const REPORT_SURFACE = "assistant-report";

function clipReportField(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`;
}

/** What the report's round is told: the one task as it always was, or each of several on a line of its own. */
function reportWords(tasks: readonly EndedTask[]): string {
  const ended = ({ row, end }: EndedTask) =>
    `「${clipReportField(row.title, 200)}」${end === "failed" ? "没有办成" : "已经办完"}${row.step ? `：${clipReportField(row.step.text, 300)}` : ""}`;
  if (tasks.length === 1) {
    const task = tasks[0]!;
    return `（Molis 转告）后台任务${ended(task)}。这项任务由「${clipReportField(task.row.origin.title, 100)}」发起，没有对话在跟进它，所以系统为你新开了这段对话来汇报。请用一两句话向用户汇报结果，需要时给出建议；这一轮只汇报，不接着做、不派新任务、不做任何改动。`;
  }
  const lines = tasks.map(task => `- ${ended(task)}（由「${clipReportField(task.row.origin.title, 100)}」发起）`).join("\n");
  return `（Molis 转告）这个项目有 ${tasks.length} 项后台任务同时结束了：\n${lines}\n没有对话在跟进这些任务，所以系统为你新开了这段对话来汇报。请在一次回复里向用户逐项简要汇报结果，需要时给出建议；这一轮只汇报，不接着做、不派新任务、不做任何改动。`;
}

/**
 * The authority of a round that only reports (a task no conversation started ended): it may read what its round may read, and
 * nothing else — no command, no sub-task, no proposal, no delivery, no memory written. The words the round is given say so too;
 * what holds it is this, not the words.
 */
export function reportOnlyAuthority(authority: AgentStartAuthority): AgentStartAuthority {
  const actions = authority.actions;
  if (!actions) return authority;
  return { ...authority, actions: async (...args: Parameters<NonNullable<AgentStartAuthority["actions"]>>) => {
    const all = await actions(...args);
    const reads = async () => (await all.discover()).filter(view => view.operation === "query");
    const readOne = async (action: ActionReference) => {
      const view = await exactBoundActionView(all, action);
      return view?.operation === "query" ? view : undefined;
    };
    const readable = async (action: ExactActionReference) => {
      if (!(await readOne(action))) throw assistantErrors.action_revoked("这一轮只汇报：只能读取，不做操作、不派新任务");
    };
    const client: AgentActionClient = {
      discover: reads,
      discoverOne: readOne,
      ...(all.reader ? { reader: all.reader } : {}),
      direct: () => false,
      check: async (action, input) => { await readable(action); await all.check?.(action, input); },
      invoke: async (action, input, signal, memorySelection) => { await readable(action); return all.invoke(action, input, signal, memorySelection); },
      ...(all.budgetSkills ? { budgetSkills: all.budgetSkills.bind(all) } : {}),
    };
    return client;
  } };
}
