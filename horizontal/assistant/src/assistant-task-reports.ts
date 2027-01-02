import { ASSISTANT_REPORT_ROLE_ID } from "./assistant-agent.js";
import { hostLog, outsideCaller } from "@molis-ai/molis-work-host-base";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { askingNobody, BACKGROUND_TASK_DONE_STATES, exactBoundActionView, type ActionReference, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONVERSATIONS_PROVIDER_ID, conversationActions, type ConversationSearchResult } from "@molis-ai/molis-work-contracts/services/conversations";
import { elsewhereActions, type ElsewhereReadResult } from "@molis-ai/molis-work-contracts/services/project-line";
import { OVERVIEW_PROVIDER_ID, overviewReadAction, type OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { StateRingState } from "@molis-ai/molis-work-contracts/platform/ui";
import { type BackgroundTaskRow, type BackgroundTasksReadResult, MAINLINE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/mainline";
import type { AgentActionClient, AgentChosenTaker, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionReaches, followedJobKey, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { readsInside } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assistantErrors, reportedTask } from "./assistant-errors.js";
import { workPartition } from "./assistant-service-shared.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { BindRoundReport } from "./assistant-inputs.js";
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
   * refusal or a previously started round required only notices), `later` (the round could not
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
const BUSY_REPORT_CODES = new Set(["assistant.state", "assistant.busy", "agent.session_busy", "assistant.runtime_busy"]);

const NOTICE_ONLY_REPORT_CODES = new Set([
  "agent.model_not_configured",
  "actions.model_required",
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
      // The notification inherits the writer's async context, even after its plugin call has ended.
      // The Host reads the table and reports in its own language and session, including retries.
      if (this.#queue.size) outsideCaller(() => this.#look());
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
        const reconcile = !this.#lastAt.has(projectId) || this.#pending.has(projectId);
        this.#lastAt.set(projectId, Date.now());
        try {
          await this.#lookAt(projectId, reconcile);
          this.#clearRetry(projectId);
          this.#failures.delete(projectId);
        } catch (error) {
          const failures = (this.#failures.get(projectId) ?? 0) + 1;
          if (failures === 1) hostLog.warn("assistant", "task_reports_failed", error, { project_id: projectId });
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

  async #lookAt(projectId: string, reconcile: boolean): Promise<void> {
    const table = await this.ports.table(projectId);
    // What ended in one read goes in one report: the same end of the same task is reported once,
    // by this process, then by the notice the report raises for it (across restarts).
    const ended = table.tasks.flatMap(row => {
      const end = row.reports_to === "assistant" ? reportedEnd(row) : null;
      const key = JSON.stringify([projectId, row.id, end, row.updated_at]);
      return end && !this.#told.has(key) ? [{ row, end, key }] : [];
    });
    if (this.#closed) return;
    if (!ended.length) {
      // On the first read after restart (or a failed batch) a provider may already have retired its row.
      // Go through the same open-project gate. An empty batch only reconciles receipts and cannot start a run.
      if (reconcile && await this.ports.report({ project_id: projectId, tasks: [] }) === "later") this.#lastAt.delete(projectId);
      this.#pending.delete(projectId);
      return;
    }
    const answer = await this.ports.report({ project_id: projectId, tasks: ended.map(({ row, end }) => ({ row, end })) });
    if (answer === "later") {
      this.#pending.add(projectId);
      return;
    }
    for (const { key } of ended) this.#told.add(key);
    this.#pending.delete(projectId);
  }
}

export interface ReportFact {
  title: string;
  outcome: EndedTask["end"];
  /** Stable action identity for the runtime. The origin's display title only belongs in the viewer's caption. */
  source: BackgroundTaskRow["source"];
  origin: string;
  detail?: string;
}

/** Enough to complete the receipts after a stop, including when the next read no longer contains the same tasks. */
export type ReportNotice = Pick<ReportFact, "title" | "origin" | "outcome" | "detail"> & { key: string };

interface ReportRoundPorts {
  store: Pick<AssistantStore, "notices" | "pendingReports" | "get" | "addRound" | "update">;
  actorId: string;
  /** A new conversation the system opens for the person in the project, titled by what ended. */
  open(project: LocalHostProjectReference, title: string, pending: ReportNotice[]): Promise<StoredWork>;
  /** The runtime may have accepted the first round just before the Host stopped. */
  firstRun(work: StoredWork): Promise<AgentRunView | null>;
  /** Start the round that only reports, as the Host (`report_only`). */
  start(work: StoredWork, text: string, facts: ReportFact[]): Promise<unknown>;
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

  #finish(work: StoredWork, tasks: ReportNotice[]): void {
    const { actorId, store } = this.ports;
    for (const { key, ...task } of tasks) {
      store.notices.raise(task.outcome === "failed" ? "stuck" : "done", workPartition(work), { work_id: work.work_id, text: reportedTask(task) }, key);
    }
    store.update(actorId, work.work_id, null, { report: {} }, false);
  }

  /** Reconcile an accepted round before deciding what is still news. Never replay it, retitle it or steer it. */
  async #reconcile(projectId: string): Promise<{ waiting: StoredWork | null; noticed: boolean }> {
    const { actorId, store } = this.ports;
    let waiting: StoredWork | null = null;
    let noticed = false;
    for (const { work, first } of store.pendingReports(actorId, projectId)) {
      const pending = work.report?.pending;
      if (!pending) throw assistantErrors.state("Report task record missing", { key: "common.error.conflict" });
      if (first === "report") {
        this.#finish(work, pending);
        noticed = true;
        continue;
      }
      const run = work.session_id ? await this.ports.firstRun(work) : null;
      if (store.get(actorId, work.work_id).revision !== work.revision) throw assistantErrors.conflict("Report conversation revision changed", { key: "workbench.assistant.error.conversation-changed" });
      if (run?.frozen.role_id === ASSISTANT_REPORT_ROLE_ID && pending.length) {
        const tasks = pending.map(({ title, outcome, origin, detail }) => ({ title, outcome, origin, detail }));
        store.addRound(work.work_id, { run_id: run.ref.run_id, written_by: "host", report_only: true, started_at: run.started_at,
          text: tasks.map(task => task.title).join("\n"), opening: { kind: "report", tasks }, materials: [], context: null }, "restore-first");
        this.#finish(work, pending);
        noticed = true;
      } else if (run || first || work.archived || work.executor.kind !== "assistant") {
        store.update(actorId, work.work_id, work.revision, { report: {} }, false);
      } else {
        waiting ??= work;
      }
    }
    return { waiting, noticed };
  }

  async report(report: TaskReport, project: LocalHostProjectReference): Promise<"reported" | "noticed" | "later" | "none"> {
    if (report.project_id !== project.project_id) throw assistantErrors.scope("Report and task project mismatch", { key: "common.error.forbidden" });
    const keyOf = ({ row, end }: EndedTask) => `task-report-${createHash("sha256").update(JSON.stringify([report.project_id, row.id, end, row.updated_at])).digest("base64url").slice(0, 32)}`;
    const { waiting, noticed } = await this.#reconcile(report.project_id);
    const unseen = report.tasks.map(task => ({ ...task, key: keyOf(task) }))
      .filter(task => !this.ports.store.notices.told(report.project_id, task.key));
    if (!unseen.length) return noticed ? "noticed" : "none";
    // A job a conversation started and follows returns to it (assistant-jobs.ts): its provider may not know who started it.
    const followed = await this.ports.followed(report.project_id);
    const news = unseen.filter(task => !followed.has(AssistantReportRounds.followedKey(task.row.source.provider_id, task.row.subject.id)));
    if (!news.length) return noticed ? "noticed" : "none";
    // The conversation is the report's own, titled by what this batch reports. Like any conversation whose first round did not start,
    // one opened for an earlier try (busy, refused, or the Host stopped before it began) stays as it was and the next try goes on in
    // it, under what it reports now: nothing is deleted, and at most one such conversation waits in a project.
    const pending = news.map(({ key, row, end }) => ({
      key, title: row.title, outcome: end, origin: row.origin.title, ...(row.step ? { detail: row.step.text } : {}),
    }));
    const title = pending[0]!.title;
    const { store, actorId } = this.ports;
    // Avoid a self-triggering store change when a busy round retries with the same batch.
    const work = !waiting ? await this.ports.open(project, title, pending)
      : isDeepStrictEqual(waiting.report?.pending, pending) ? waiting
      : store.update(actorId, waiting.work_id, waiting.revision, { ...(waiting.renamed ? {} : { title }), report: { pending } }, false);
    try {
      const facts = news.map(({ row, end }) => ({ title: row.title, outcome: end, source: row.source, origin: row.origin.title, detail: row.step?.text }));
      await this.ports.start(work, facts.map(task => task.title).join("\n"), facts);
    } catch (error) {
      const code = String((error as { code?: unknown } | undefined)?.code ?? "");
      // The round could not start yet: the report waits for the next change.
      if (BUSY_REPORT_CODES.has(code)) return "later";
      // Permanent refusals (no model, unavailable character/executor) cannot start a round: still tell the person once.
      // Any other error is transient: propagate so neither the notice nor #told silently swallows the report.
      if (!NOTICE_ONLY_REPORT_CODES.has(code)) throw error;
      for (const { row, end, key } of news) {
        store.notices.raise(end === "failed" ? "stuck" : "done", report.project_id, { 
          ...(row.open?.id ? { open: { surface: row.open.surface, id: row.open.id, title: row.open.title, project_id: report.project_id } } : {}),
          text: reportedTask({ title: row.title, outcome: end, origin: row.origin.title }),
        }, key);
      }
      store.update(actorId, work.work_id, null, { report: { pending: [] } }, false);
      return "noticed";
    }
    this.#finish(work, pending);
    return "reported";
  }
}

/** What these projects have in an answer that the personal space gets from several: their overviews, their lines of matters and the conversations held in them. */
function withoutProjects({ capability_id, provider_id }: ActionReference, answer: unknown, left_out: (projectId: string) => boolean): unknown {
  const from = (one: { capability_id: string }, provider: string) => capability_id === one.capability_id && provider_id === provider;
  if (from(overviewReadAction, OVERVIEW_PROVIDER_ID)) {
    const read = answer as OverviewReadResult, stays = ({ partition_id }: { partition_id: string }) => !left_out(partition_id);
    return { ...read, items: read.items.filter(stays), ...(read.spaces ? { spaces: read.spaces.filter(stays) } : {}) };
  }
  const stays = ({ project_id }: { project_id: string }) => !left_out(project_id);
  if (from(elsewhereActions.read, MAINLINE_PROVIDER_ID)) { const read = answer as ElsewhereReadResult; return { ...read, projects: read.projects.filter(stays) }; }
  if (from(conversationActions.search, CONVERSATIONS_PROVIDER_ID)) { const read = answer as ConversationSearchResult; return { ...read, conversations: read.conversations.filter(stays) }; }
  return answer;
}

/** Display origin only. The Host record, never a surface passed in by a page, identifies a report. */
export const REPORT_SURFACE = "assistant-report";

/**
 * The authority of a round that only reports (a task no conversation started ended): it may read what its round may read, and
 * nothing else — no command, no sub-task, no proposal, no delivery, no memory written. The words the round is given say so too;
 * what holds it is this, not the words. `report`: the one command a plugin whose time came takes the result with (S-task-grant-subjects),
 * a tool of its own beside these reads; a call of it through them is refused as any other command is. `chosen`: whom the person chose beforehand for what
 * has to be changed: the round may hand work on to that one, and to nobody else (S-agent-handover). A round has one of the two at most.
 * `inside`: a look the Assistant takes by itself. It reads what is here and asks nobody outside (decision 141): a search of the web, of a connected mailbox or of an
 * outside MCP server only reads as well, and what it is asked with goes out all the same. `also`: what of outside it may read all the same, unless that costs extra.
 * `left_out`: the projects it is not to look at by itself: what the personal space reads of several projects at once comes without them.
 */
export function reportOnlyAuthority(authority: AgentStartAuthority, { report, chosen, inside, also, left_out }: { readonly report?: BindRoundReport | undefined; readonly chosen?: AgentChosenTaker | undefined; readonly inside?: boolean | undefined; readonly also?: ((view: ActionView) => boolean) | undefined; readonly left_out?: ((projectId: string) => boolean) | undefined } = {}): AgentStartAuthority {
  const actions = authority.actions;
  if (!actions) return authority;
  // What goes from here to the plugin they chose asks nobody either, and neither does what comes of it there.
  return { ...authority, ...(chosen ? { pieces_of_work: askingNobody(authority.pieces_of_work) } : {}), actions: async (...args: Parameters<NonNullable<AgentStartAuthority["actions"]>>) => {
    const all = await actions(...args), session = args[1]?.session;
    const may = async (view: ActionView) => inside ? readsInside(view) && (also?.(view) || !await actionReaches(all, view)) : view.operation === "query";
    const reads = async () => { const views = await all.discover(), kept = await Promise.all(views.map(may)); return views.filter((_, at) => kept[at]); };
    const readOne = async (action: ActionReference) => {
      const view = await exactBoundActionView(all, action);
      return view && await may(view) ? view : undefined;
    };
    const readable = async (action: ExactActionReference) => {
      if (!(await readOne(action))) throw assistantErrors.action_revoked("Report-only turn denied a write or delegation", { key: "workbench.assistant.error.report-only" });
    };
    const client: AgentActionClient = {
      discover: reads,
      discoverOne: readOne,
      ...(all.reader ? { reader: all.reader } : {}),
      direct: () => false,
      check: async (action, input) => { await readable(action); await all.check?.(action, input); },
      invoke: async (action, ...args) => {
        await readable(action);
        const answer = await all.invoke(action, ...args);
        return left_out ? withoutProjects(action, answer, left_out) : answer;
      },
      ...(all.budgetSkills ? { budgetSkills: all.budgetSkills.bind(all) } : {}),
      ...(chosen && !report && all.delegate?.chosen ? { delegate: all.delegate.chosen(chosen) } : {}),
      ...(report && session ? { bindRoundReport: () => report(session) } : {}),
    };
    return client;
  } };
}
