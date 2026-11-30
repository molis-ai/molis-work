import { fork, type ChildProcess } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginProjectDatabaseErrors, type PluginProjectDatabaseRecord } from "@molis-ai/molis-work-plugin-runtime";
import { type HomePreparationCall, type ReviewedStatementTarget, type StatementCall, type StatementFatal, type StatementMessage, type StatementReply, type StatementRow, type StatementValue, isDatabaseUpgrade, type StatementCommitPermit, type StatementUpgradeDecision } from "./project-statement-protocol.js";
import type { ProjectReviewCommit } from "./project-review-effect.js";

// The process that runs one sandboxed plugin's statements (specs/archive/repository-anti-corruption/slices/sandbox-project-database-limits.md
// §2). Neither SQLite driver the Host has can interrupt a statement that is running, and `Worker.terminate()` cannot stop a native
// call, so a statement of a plugin the Host does not trust runs in a process the Host can kill: past its time, or past its memory,
// its controller kills the whole process with SIGKILL independently of the Host, and the plugin gets a coded error. The next statement starts a fresh process, so nothing of
// the killed one (its connections, an open transaction) is left. SQLite rolls a killed transaction back when the process's locks
// go; a write is never half committed.
//
// One process per plugin installation, started on its first statement, reused, and left after `idleMs` without one. A request
// runs at a time (a transaction holds the write lock from BEGIN to COMMIT); the others wait
// their turn, and the waiting does not count against their time.

export interface StatementLimits {
  /** Start the process and open the library. */
  readonly startMs: number;
  /** One read. */
  readonly readMs: number;
  /** One write statement, and BEGIN. */
  readonly writeMs: number;
  /** BEGIN to COMMIT, whole: the write lock the Host's own writers wait on is held no longer. */
  readonly transactionMs: number;
  /** The process's resident memory, sampled while a request is running. */
  readonly rssMb: number;
  /** V8's old space in the controller and SQL Worker; SQLite's own memory is not in it, `rssMb` bounds that. */
  readonly heapMb: number;
  readonly idleMs: number;
  readonly sampleMs: number;
}

export const DEFAULT_STATEMENT_LIMITS: StatementLimits = Object.freeze({
  startMs: 5_000, readMs: 5_000, writeMs: 2_000, transactionMs: 3_000, rssMb: 256, heapMb: 96, idleMs: 30_000, sampleMs: 50,
});

const WORKER = fileURLToPath(new URL("./project-statement-worker.js", import.meta.url));

type Step = Exclude<StatementCall, { readonly op: "open" } | { readonly op: HomePreparationCall["op"] }>;
type Answered = Extract<StatementReply, { ok: true }>;
type CommitMessage = "review" | "upgrade";
interface Waiting { readonly id: number; settle(reply: StatementReply): void; fail(error: unknown): void; permit?(kind: CommitMessage): void }
type HomePreparationResult = { readonly ok: true } | { readonly ok: false; readonly error: unknown; readonly interrupted: boolean };

/** The steps of one write transaction, between its BEGIN and its COMMIT; the process is held for it. */
export interface StatementTransaction {
  run(sql: string, parameters: readonly StatementValue[]): Promise<number>;
  commit(decision?: ProjectReviewCommit, authorize?: () => void, refused?: () => void): Promise<void>;
}

export class ProjectStatementProcess {
  private readonly limits: StatementLimits;
  private child: ChildProcess | undefined;
  private readonly ended = new WeakMap<ChildProcess, unknown>();
  private readonly exits = new Map<ChildProcess, Promise<void>>();
  private waiting: Waiting | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private next = 1;
  private idle: NodeJS.Timeout | undefined;
  private disposed = false;
  /** The newest process's actual exit (its `close`), for an owner that must not touch the file until it has gone (BL-915). */
  private lastExit: Promise<void> = Promise.resolve();

  constructor(private readonly path: string, private readonly record: PluginProjectDatabaseRecord | null, limits: Partial<StatementLimits> = {}) {
    this.limits = Object.freeze({ ...DEFAULT_STATEMENT_LIMITS, ...limits });
  }

  /** Both scratch validation and real initialization run on the existing SQL Worker, under its independent controller. */
  async prepareHome(request: HomePreparationCall, signal?: AbortSignal, authorize?: () => void): Promise<HomePreparationResult> {
    return await this.exclusive(async () => {
      signal?.throwIfAborted();
      if (Boolean(authorize) !== isDatabaseUpgrade(request)) throw new Error("升级准备须由宿主授权提交");
      authorize?.();
      const child = this.spawn();
      // Preparation must keep its caller alive until the process has actually exited, including after a lost IPC reply.
      child.ref(); child.channel?.ref();
      const { heapMb, rssMb, sampleMs, startMs, transactionMs: executionMs } = this.limits;
      const startDeadline = Date.now() + startMs;
      let replied = false;
      try {
        const reply = await this.exchange(child, { ...request, limits: { heapMb, rssMb, sampleMs }, startDeadline, executionMs }, startDeadline + executionMs, signal, authorize);
        replied = true;
        if (!reply.ok) {
          const coded = reply.preparationError;
          if (coded) throw new ActionError(coded.code, reply.message, { kind: coded.kind, details: coded.details });
          throw new Error(reply.message);
        }
        return { ok: true } as const;
      } catch (error) {
        // This marker is Host control state, never a value accepted from plugin/Worker error JSON.
        return { ok: false, error, interrupted: !replied } as const;
      } finally {
        if (this.child === child) this.kill(undefined);
        await this.exits.get(child);
      }
    });
  }

  /** `beforeSend` is asked once the read has its turn and again once a process it started is up: a call revoked while it waited sends nothing. */
  async get(sql: string, parameters: readonly StatementValue[], limits: { readonly bytes: number }, signal?: AbortSignal, beforeSend?: () => void): Promise<StatementRow | null> {
    return await this.exclusive(async () => (await this.call({ op: "get", sql, parameters, bytes: limits.bytes }, this.limits.readMs, signal, beforeSend)).row ?? null);
  }

  async all(sql: string, parameters: readonly StatementValue[], limits: { readonly rows: number; readonly bytes: number }, signal?: AbortSignal, beforeSend?: () => void): Promise<StatementRow[]> {
    return await this.exclusive(async () => (await this.call({ op: "all", sql, parameters, rows: limits.rows, bytes: limits.bytes }, this.limits.readMs, signal, beforeSend)).rows ?? []);
  }

  /** `body` runs between BEGIN IMMEDIATE and the COMMIT it asks for; any way out of it without that COMMIT rolls the transaction back. */
  async transaction<T>(signal: AbortSignal | undefined, body: (transaction: StatementTransaction) => Promise<T>, beforeBegin: () => void,
    reviewed?: ReviewedStatementTarget): Promise<T> {
    return await this.exclusive(async () => {
      signal?.throwIfAborted();
      const owner = this.child ?? await this.start();
      signal?.throwIfAborted(); beforeBegin();
      const { writeMs, transactionMs } = this.limits;
      const deadline = Date.now() + transactionMs;
      const step = (request: Step, ms: number, authorize?: () => void, refused?: () => void) =>
        this.callOn(owner, request, Math.min(Date.now() + ms, deadline), signal, authorize, refused);
      let open = false;
      try {
        await step({ op: "begin", transactionDeadline: deadline, reviewed }, writeMs);
        open = true;
        return await body({
          run: async (sql, parameters) => (await step({ op: "run", sql, parameters }, writeMs)).changes ?? 0,
          commit: async (decision, authorize, refused) => { await step({ op: "commit", decision }, transactionMs, authorize, refused); open = false; },
        });
      } finally {
        if (open && this.child === owner) {
          try { await this.callOn(owner, { op: "rollback" }, Math.min(Date.now() + writeMs, deadline)); }
          catch { if (this.child === owner) this.kill(undefined); }
        }
      }
    });
  }

  /** Resolves once the newest process has actually exited; after `dispose`, once nothing of this one is left running over the file. */
  exited(): Promise<void> { return this.lastExit; }

  /** Kills the process; calls waiting for their turn are refused. */
  dispose(): void {
    this.disposed = true;
    this.kill(closed());
    clearTimeout(this.idle);
  }

  /** An owner can release its library only when the current child and any already signalled child have actually left. */
  async close(): Promise<void> {
    this.dispose();
    for (const child of this.exits.keys()) { child.ref(); child.channel?.ref(); }
    await Promise.all(this.exits.values());
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    this.queued++;
    clearTimeout(this.idle);
    const result = this.tail.then(() => { if (this.disposed) throw closed(); return job(); });
    this.tail = result.then(() => undefined, () => undefined);
    return result.finally(() => { if (--this.queued === 0 && !this.disposed) this.rest(); });
  }

  /** A standalone read may start a process; transaction steps must use the exact owner captured before BEGIN. */
  private async call(request: Step, ms: number, signal?: AbortSignal, beforeSend?: () => void): Promise<Answered> {
    signal?.throwIfAborted();
    beforeSend?.();
    let child = this.child;
    if (!child) { child = await this.start(); beforeSend?.(); }
    return this.callOn(child, request, Date.now() + ms, signal);
  }

  private async callOn(child: ChildProcess, request: Step, deadline: number, signal?: AbortSignal, authorize?: () => void, refused?: () => void): Promise<Answered> {
    signal?.throwIfAborted();
    if (Date.now() >= deadline) {
      const error = timedOut();
      if (this.child === child) this.kill(error);
      throw error;
    }
    if (this.child !== child) throw this.ended.get(child) ?? pluginProjectDatabaseErrors.process_failed("项目库的语句进程已结束，事务不能继续");
    const reply = await this.exchange(child, request, deadline, signal, authorize);
    if (reply.ok) return reply;
    refused?.();
    if (reply.kind === "refused") throw pluginProjectDatabaseErrors.statement_refused(reply.message);
    if (reply.kind === "too_large") throw pluginProjectDatabaseErrors.result_too_large(reply.message);
    if (reply.kind === "decision_conflict") throw new ActionError("actions.conflict", reply.message);
    if (reply.kind === "decision_expired") throw new ActionError("actions.expired", reply.message);
    throw new Error(reply.message);
  }

  private spawn(): ChildProcess {
    const child = fork(WORKER, [], { execArgv: [`--max-old-space-size=${this.limits.heapMb}`], stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { TMPDIR: tmpdir() }, cwd: tmpdir(), serialization: "json" });
    // An idle child does not keep the Host alive. The closing library explicitly waits for the live children.
    child.unref();
    child.channel?.unref();
    this.child = child;
    const exit = new Promise<void>(resolve => child.once("close", () => { this.exits.delete(child); resolve(); }));
    this.exits.set(child, exit); this.lastExit = exit;
    child.on("message", reply => {
      const message = reply as StatementMessage;
      if (this.child === child && "fatal" in message) { this.kill(fatalError(message)); return; }
      if (!("id" in message)) return;
      const waiting = this.waiting;
      if (this.child !== child || !waiting || message.id !== waiting.id) return;
      if ("ready_to_commit" in message || "prepared" in message) {
        if (!waiting.permit) { this.kill(pluginProjectDatabaseErrors.process_failed("意外的事务提交请求")); return; }
        waiting.permit("prepared" in message ? "upgrade" : "review");
      } else waiting.settle(message);
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      const failed = () => { if (this.child === child) this.kill(pluginProjectDatabaseErrors.process_failed(`项目库的语句进程意外退出（${signal ?? code}）`)); };
      // A child that ends a call itself (its deadline, its memory) says why just before it exits (project-statement-worker.ts `end`), and
      // a Host that was busy meanwhile can see the exit before that message: the call waits for the channel to close, by which time any
      // message the child sent has been read, and only a child that said nothing failed.
      if (this.waiting) child.once("close", failed); else failed();
    });
    child.on("error", error => {
      if (this.child !== child) return;
      this.kill(pluginProjectDatabaseErrors.process_failed(`项目库的语句进程无法运行：${error.message}`));
    });
    return child;
  }

  private async start(): Promise<ChildProcess> {
    const child = this.spawn();
    try {
      const { heapMb, rssMb, sampleMs } = this.limits;
      const reply = await this.exchange(child, { op: "open", path: this.path, record: this.record, limits: { heapMb, rssMb, sampleMs } }, Date.now() + this.limits.startMs);
      if (!reply.ok) throw new Error(reply.message);
    } catch (error) {
      this.kill(undefined);
      throw error;
    }
    return child;
  }

  /** The child enforces the same deadline independently; this timer also bounds a failed controller or IPC. */
  private exchange(child: ChildProcess, request: StatementCall, deadline: number, signal?: AbortSignal, authorize?: () => void): Promise<StatementReply> {
    return new Promise<StatementReply>((resolve, reject) => {
      const id = this.next++;
      const kill = (error: unknown) => { if (this.child === child && this.waiting?.id === id) this.kill(error); };
      const timer = setTimeout(() => kill(timedOut()), Math.max(0, deadline - Date.now()));
      const abort = () => kill(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      signal?.addEventListener("abort", abort, { once: true });
      const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); if (this.waiting?.id === id) this.waiting = undefined; };
      const kind = isDatabaseUpgrade(request) ? "upgrade" : request.op === "commit" && request.decision ? "review" : undefined;
      let permitSent = false;
      this.waiting = { id, settle: reply => { done(); resolve(reply); }, fail: error => { done(); reject(error); },
        ...(authorize && kind ? { permit: AsyncLocalStorage.bind((received: CommitMessage) => {
          if (received !== kind || permitSent) { kill(pluginProjectDatabaseErrors.process_failed("提交许可与当前请求不一致")); return; }
          if (Date.now() >= deadline) { kill(timedOut()); return; }
          try { signal?.throwIfAborted(); authorize(); }
          catch (error) { kill(error); return; }
          permitSent = true;
          // The final check and sending the one-use permit stay in the same Host turn.
          const decision: StatementCommitPermit | StatementUpgradeDecision = kind === "upgrade" ? { id, publishUpgrade: true } : { commit_permit: id };
          child.send(decision, error => { if (error) kill(pluginProjectDatabaseErrors.process_failed("项目提交许可未送达")); });
        }) } : {}) };
      child.send({ ...request, id, deadline }, error => { if (error) kill(pluginProjectDatabaseErrors.process_failed(`项目库的语句进程收不到请求：${error.message}`)); });
    });
  }

  private fail(error: unknown): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.fail(error);
  }

  /** The process ends now, and whoever waits on it gets `error`. */
  private kill(error: unknown): void {
    const child = this.child;
    const reason = error ?? pluginProjectDatabaseErrors.process_failed("项目库的语句进程已终止");
    if (child) this.ended.set(child, reason);
    this.child = undefined;
    child?.kill("SIGKILL");
    if (this.waiting) this.fail(reason);
  }

  private rest(): void {
    this.idle = setTimeout(() => { if (!this.queued) this.kill(undefined); }, this.limits.idleMs);
    this.idle.unref();
  }
}

function closed(): ActionError {
  return new ActionError("actions.plugin_unavailable", "插件数据库已关闭");
}

function timedOut(): ActionError { return pluginProjectDatabaseErrors.statement_timeout("项目库的语句或事务已超过截止时间，已终止"); }
function fatalError(message: StatementFatal): ActionError {
  if (message.fatal === "timeout") return timedOut();
  if (message.fatal === "memory") return pluginProjectDatabaseErrors.statement_memory(message.message);
  return pluginProjectDatabaseErrors.process_failed(message.message);
}
