import { assistantWords, assistantErrors, whenThere } from "./assistant-errors.js";
import { createHash } from "node:crypto";
import { ActionError, actionDotPathValue, type ActionView, type BackgroundJobStep } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationBoardPort, AgentBoardCell } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionClient, AgentActionReviewControl, AgentBoardTask, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantBackgroundJob } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ASSISTANT_AGENT, assistantRoleOf } from "./assistant-agent.js";
import { ensureRootWorkGraph } from "./assistant-delegation.js";
import { ownerOf, RUNTIME, workPartition } from "./assistant-service-shared.js";
import { assistantEndControl, inAssistantWorkEffect } from "./assistant-work-permissions.js";
import type { AssistantStore, StoredCard, StoredWork } from "./assistant-store.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

/** How often its owner is asked: after 15 s, then twice as long each time, at most every 5 minutes. */
const JOB_LOOKS = { first_ms: 15_000, max_ms: 300_000 };

type JobStep = AgentBoardCell & { job: NonNullable<AgentBoardCell["job"]> };

type Ended = NonNullable<JobStep["job"]["ended"]>;

const JOB_KEYS = {
  done: "workbench.assistant-job.done",
  expired: "workbench.assistant-job.expired",
  failed: "workbench.assistant-job.failed",
  unchecked: "workbench.assistant-job.unchecked",
} as const;

const STATE: Record<Ended, AssistantBackgroundJob["state"]> = { done: "completed", failed: "failed", expired: "unknown", unchecked: "unknown" };

/** Stable 16-hex ownership key binding a followed background job to its exact `(provider_id, job_id)`. */
export function followedJobKey(providerId: string, jobId: string): string {
  return createHash("sha256").update(JSON.stringify([providerId, jobId])).digest("hex").slice(0, 16);
}

/** An object with one value placed at a dot path. */
function setPath(target: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const keys = path.split("."); let node = target;
  keys.slice(0, -1).forEach(key => { node = (node[key] = node[key] && typeof node[key] === "object" ? node[key] : {}) as Record<string, unknown>; });
  node[keys.at(-1)!] = value;
  return target;
}

interface JobPorts {
  store: AssistantStore;
  actorId: string;
  host(): Promise<AgentHost>;
  /** The work's own action client, as its rounds get it: the looks at its jobs call the status query through it. */
  actions(work: StoredWork): Promise<AgentActionClient | undefined>;
}

/**
 * Background work a work's command started (its action declares `background_job`), followed to its end on the work's
 * graph (specs/prologue-adoption §6.0o): one step per job, which the Host's wait on the owner's status query ends the way
 * the job ended. The graph is the only record: the work's view lists its job steps, the person is told once when one
 * ends, a card that started one shows how it ended, and the work's next round hears of every job that ended since its
 * latest round began (the same way as the parts it handed out, §6.0n).
 */
export class AssistantJobs {
  #listening?: (() => void) | null;
  /** Follows under way, by key: the round's report of a change and the card that ran it name the same job at once. */
  readonly #following = new Map<string, Promise<{ taskboard_id: string; node_id: string } | null>>();
  /** Work graph openings under way, by work id: concurrent background jobs on a new card work open one graph together. */
  readonly #opening = new Map<string, Promise<string | null>>();
  constructor(private readonly ports: JobPorts) {}

  /** Where a work's jobs hang: its own graph, or for a part, its delegating work's (a part has no graph of its own). */
  static graphOf(work: StoredWork): string | undefined { return work.delegated_by?.taskboard_id ?? work.taskboard_id; }

  /**
   * Follow the job `output` names, when the action declares one: the same job is followed once, whoever reports it.
   * A live assistant work with no graph yet (e.g. created by an action card before its first round) opens its session
   * and graph on demand through the same canonical entry (`graphs.open`) so the job hangs on the graph and settles the
   * card; any failure, archive, revocation or shutdown leaves nothing claimed so general task reports still deliver it.
   */
  async follow(given: StoredWork, view: ActionView, output: unknown, control?: AgentActionReviewControl): Promise<{ taskboard_id: string; node_id: string } | null> {
    const declared = view.action.background_job, jobId = declared ? actionDotPathValue(output, declared.id) : undefined;
    if (!declared || typeof jobId !== "string" && typeof jobId !== "number") return null;
    if (this.#listening === null) return null;
    control?.assertCurrent();
    // The work as stored now: a new work's graph is opened after its first round's authority captured it.
    const work = whenThere(() => this.ports.store.get(this.ports.actorId, given.work_id));
    if (!work || work.archived || work.delegated_by?.taken_back_at) return null;
    if (!AssistantJobs.graphOf(work) && work.executor.kind !== "assistant") return null;
    const action = { capability_id: declared.status.capability_id, provider_id: view.provider.provider_id };
    const tag = followedJobKey(action.provider_id, String(jobId));
    const key = `${work.work_id}.${tag}`;
    let following = this.#following.get(key);
    if (!following) {
      following = registerJobFollow(this.ports, () => this.#listening === null,
        (w, ctrl) => this.#ensureGraph(w, ctrl), graphs => this.#listen(graphs),
        work, view, declared, action, jobId, key, control);
      this.#following.set(key, following);
      void following.finally(() => {
        if (this.#following.get(key) === following) this.#following.delete(key);
      }).catch(() => undefined);
    }
    return await following;
  }

  async #ensureGraph(work: StoredWork, control?: AgentActionReviewControl): Promise<string | null> {
    if (this.#listening === null) return null;
    const current = whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id));
    if (!current || current.archived || current.delegated_by?.taken_back_at) return null;
    const existing = AssistantJobs.graphOf(current);
    if (existing) return existing;
    if (current.executor.kind !== "assistant") return null;
    let opening = this.#opening.get(work.work_id);
    if (!opening) {
      opening = openJobWorkGraph(this.ports, () => this.#listening === null, current, control);
      this.#opening.set(work.work_id, opening);
      void opening.finally(() => {
        if (this.#opening.get(work.work_id) === opening) this.#opening.delete(work.work_id);
      }).catch(() => undefined);
    }
    return await opening;
  }

  /**
   * A card the person ran started the job on `step`: the card stays running until the job ends, then says how. A job
   * another card already started is that card's; this one just shows what its action returned.
   */
  claimForCard(card: StoredCard, step: { taskboard_id: string; node_id: string }): boolean {
    return !this.ports.store.cards(card.work_id).some(other => other.card_id !== card.card_id && other.job_step?.taskboard_id === step.taskboard_id && other.job_step.node_id === step.node_id);
  }

  /** The card's link to its job, written once the card shows it running; a job that already ended settles the card now. */
  async linkCard(card: StoredCard, step: { taskboard_id: string; node_id: string }): Promise<StoredCard> {
    let linked: StoredCard;
    try { linked = this.ports.store.updateCard(card, card.revision, { job_step: step }); } catch { return card; /* Changed meanwhile: that change decides. */ }
    const ended = (await this.#steps(step.taskboard_id).catch(() => [])).find(node => node.node_id === step.node_id && node.job.ended);
    if (ended) this.#settleCards(linked.work_id, ended);
    return this.ports.store.card(linked.work_id, linked.card_id);
  }

  /** End only this work’s follow-up step. The plugin still owns the underlying job. */
  async stopFollowing(work: StoredWork, nodeId: string, caller?: AgentActionReviewControl): Promise<void> {
    const graph = AssistantJobs.graphOf(work);
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    const boards = adapter.collaboration?.boards;
    if (!graph || !boards || typeof nodeId !== "string" || !nodeId.startsWith(`job.${work.work_id}.`)) throw assistantErrors.invalid("Job not followed by this work", { key: "workbench.assistant.error.job-not-followed" });
    const step = (await boards.read(graph)).find(one => one.node_id === nodeId);
    if (!step?.job) throw assistantErrors.invalid("Job not followed by this work", { key: "workbench.assistant.error.job-not-followed" });
    if (!step.job.ended) await inAssistantWorkEffect(adapter, assistantEndControl(this.ports.store, work, caller),
      () => boards.end({ taskboard_id: graph, node_id: nodeId, actor_id: this.ports.actorId, note: "The user stopped following this background task" }));
  }

  /** The jobs a work follows, as its view lists them. */
  async views(work: StoredWork): Promise<AssistantBackgroundJob[]> {
    const steps = await this.#own(work);
    if (!steps.length) return [];
    const cards = this.ports.store.cards(work.work_id).filter(card => card.job_step);
    return steps.map(step => {
      const card = cards.find(one => one.job_step!.node_id === step.node_id);
      return { job_id: step.job.job_id, node_id: step.node_id, work_id: work.work_id, title: step.title, state: step.job.ended ? STATE[step.job.ended] : "running",
        started_at: step.job.started_at, ...(step.job.ended_at ? { ended_at: step.job.ended_at } : {}), ...(card ? { card_id: card.card_id } : {}) };
    });
  }

  /**
   * Exact `(provider_id, job_id)` keys this work follows on its graph, for report deduplication: waits for any
   * in-flight graph open or registration on this work, skips cards storage, and propagates graph read failures so
   * unreadable graphs are retried.
   */
  async followedJobKeys(work: StoredWork): Promise<string[]> {
    // Wait for any in-flight follow (including on-demand graph creation) before reading the graph's authoritative steps.
    if (this.#following.size) {
      const pending = [...this.#following].filter(([key]) => key.startsWith(`${work.work_id}.`));
      if (pending.length) await Promise.allSettled(pending.map(([, registration]) => registration));
    }
    const graph = AssistantJobs.graphOf(work) ?? AssistantJobs.graphOf(whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id)) ?? work);
    if (!graph) return [];
    const keys = new Set<string>();
    const prefix = `job.${work.work_id}.`;
    for (const step of await this.#steps(graph)) {
      if (step.node_id.startsWith(prefix)) keys.add(step.node_id.slice(prefix.length));
    }
    return [...keys];
  }

  /**
   * The conversation's board with each followed job as its owner reads it to a person now (`job_report`): under its own name, waiting when it waits
   * on the person, and with its parts below it. Asked with this work's own authority each time the board is shown; an owner that says nothing
   * more, or cannot be asked, leaves the job as the board has it.
   */
  async board(work: StoredWork, view: AgentConversationBoardView): Promise<AgentConversationBoardView> {
    if (!view.tasks.some(task => task.job)) return view;
    const client = await this.ports.actions(work).catch(() => undefined);
    if (!client) return view;
    const tasks = await Promise.all(view.tasks.map(async task => task.job ? reportedJob(client, task, task.job).catch(() => [task]) : [task]));
    return { ...view, tasks: tasks.flat() };
  }

  /**
   * What runs now, and what ended since a round was last told: the first holds until the next round says otherwise, the second for good.
   * Delivery is part of the started round. A failed graph read leaves every unseen ending eligible.
   */
  async material(work: StoredWork, delivered: string[] = []): Promise<{ running?: string; ended?: string }> {
    const seen = new Set(this.ports.store.rounds(work.work_id).flatMap(round => round.delivered_jobs ?? []));
    const graph = AssistantJobs.graphOf(work);
    if (!graph) return {};
    const steps = (await this.#steps(graph)).filter(step => step.node_id.startsWith(`job.${work.work_id}.`));
    const running = steps.filter(step => !step.job.ended), ended = steps.filter(step => step.job.ended && !seen.has(step.node_id));
    for (const step of ended) delivered.push(step.node_id);
    const listed = (some: typeof steps) => JSON.stringify(some.map(({ job }) => ({ action: job.action, job_id: job.job_id, state: job.ended ?? "running" })));
    return { ...(running.length ? { running: listed(running) } : {}), ...(ended.length ? { ended: listed(ended) } : {}) };
  }

  /** The authority the looks at the job on `at` are checked against: the work that follows it, as it may call now. */
  async authority(at: { taskboard_id: string; node_id: string }): Promise<{ actions: { client: AgentActionClient } } | undefined> {
    const work = this.#follower(at.taskboard_id, at.node_id);
    const client = work ? await this.ports.actions(work) : undefined;
    return client ? { actions: { client } } : undefined;
  }

  /** The Host started: hear each job that ends (and at once each that ended while it was away), told once. */
  async attach(signal?: AbortSignal): Promise<void> {
    if (this.#listening) return;
    const graphs = await this.#graphs();
    if (signal?.aborted || this.#listening === null) return;
    this.#listen(graphs);
  }

  #listen(graphs: AgentConversationBoardPort): void {
    if (this.#listening === null || typeof graphs.onJobEnded !== "function") return;
    this.#listening ??= graphs.onJobEnded(ended => void this.#ended(ended).catch((error: unknown) => hostLog.warn("assistant", "job_end_unsettled", error)));
  }

  close(): void { this.#listening?.(); this.#listening = null; }

  async #ended(at: { taskboard_id: string; node_id: string }): Promise<void> {
    if (this.#listening === null) return;
    const work = this.#follower(at.taskboard_id, at.node_id), told = `job:${at.taskboard_id}:${at.node_id}`;
    // Heard again at every start: one already told, with no card still waiting on it, needs nothing read.
    if (!work || this.ports.store.notices.told(workPartition(work), told) && !this.ports.store.cards(work.work_id).some(card => card.status === "running" && card.job_step?.node_id === at.node_id)) return;
    const step = (await this.#steps(at.taskboard_id)).find(node => node.node_id === at.node_id);
    if (this.#listening === null || !step?.job.ended) return;
    if (step.ended_by_person) {
      this.#settleCards(work.work_id, step);
      return;
    }
    const text = assistantWords(JOB_KEYS[step.job.ended], { title: step.title });
    this.ports.store.notices.raise(step.job.ended === "done" ? "done" : "stuck", workPartition(work), { work_id: work.work_id, text }, told);
    this.#settleCards(work.work_id, step);
  }

  /** The running cards that started the job on `step` say how it ended, in the notice's own words. */
  #settleCards(workId: string, step: JobStep): void {
    if (!step.job.ended) return;
    const text = assistantWords(step.ended_by_person ? "workbench.assistant-job.stopped" : JOB_KEYS[step.job.ended], { title: step.title });
    for (const card of this.ports.store.cards(workId).filter(one => one.status === "running" && one.job_step?.node_id === step.node_id)) {
      try {
        this.ports.store.updateCard(card, card.revision, step.job.ended === "done" ? { status: "done", outcome: text }
          : step.job.ended === "failed" ? { status: "failed", outcome: text } : { status: "unknown", outcome: text });
      } catch (error) { if (!(error instanceof ActionError && error.code === "assistant.conflict")) hostLog.warn("assistant", "job_card_unsettled", error); } // Changed meanwhile is expected (the notice still says how the job ended); anything else is written.
    }
  }

  /**
   * The work a job step belongs to: the step is `job.<work id>.<hash>`, on the graph that work's jobs hang on. A work
   * not found (or whose jobs hang elsewhere) is really gone; how long ago it last changed does not matter.
   */
  #follower(graphId: string, nodeId: string): StoredWork | undefined {
    const workId = /^job\.(.+)\.[0-9a-f]{16}$/.exec(nodeId)?.[1];
    // An unreadable work is thrown: unknown to the checker, which can look again after storage recovers.
    const work = whenThere(() => this.ports.store.get(this.ports.actorId, workId ?? ""));
    return work && AssistantJobs.graphOf(work) === graphId ? work : undefined;
  }

  async #own(work: StoredWork): Promise<JobStep[]> {
    const graph = AssistantJobs.graphOf(work);
    return graph ? (await this.#steps(graph).catch(() => [])).filter(step => step.node_id.startsWith(`job.${work.work_id}.`)) : [];
  }

  async #steps(graphId: string): Promise<JobStep[]> {
    return (await (await this.#graphs()).read(graphId)).filter((node): node is JobStep => node.job !== undefined);
  }

  async #graphs(): Promise<AgentConversationBoardPort> {
    return requireJobBoards(await this.ports.host());
  }
}

const JOB_STEP_STATES: readonly unknown[] = ["queued", "running", "waiting", "checking", "held", "failed", "skipped", "done"] satisfies BackgroundJobStep["state"][];

/** A job's task and its parts, from what its owner answers. */
async function reportedJob(client: AgentActionClient, task: AgentBoardTask, job: NonNullable<AgentBoardTask["job"]>): Promise<AgentBoardTask[]> {
  const query = client.discoverOne ? await client.discoverOne(job.action)
    : (await client.discover()).find(view => view.capability_id === job.action.capability_id && view.provider.provider_id === job.action.provider_id);
  const report = query?.action.job_report;
  if (!report) return [task];
  const answer = await client.invoke(job.action, job.input), at = (path?: string) => path === undefined ? undefined : actionDotPathValue(answer, path);
  const title = at(report.title), opens = at(report.open?.id), parts = at(report.steps);
  const holder = { kind: "job" as const, plugin_id: job.action.provider_id, ...(report.open && typeof opens === "string" && opens ? { open: { surface: report.open.surface, id: opens } } : {}) };
  const waiting = task.state === "running" && report.waiting?.includes(String(at(report.state)));
  const steps = Array.isArray(parts) ? parts.filter((part): part is BackgroundJobStep => !!part && typeof part === "object"
    && typeof (part as BackgroundJobStep).id === "string" && typeof (part as BackgroundJobStep).title === "string" && JOB_STEP_STATES.includes((part as BackgroundJobStep).state)) : [];
  return [{ ...task, holder, ...(typeof title === "string" && title.trim() ? { title } : {}), ...(waiting ? { state: "waiting" as const } : {}) },
    ...steps.map((step): AgentBoardTask => ({ id: `${task.id}/${step.id}`, generation: task.generation, title: step.title, title_from: "host", state: step.state, parent: task.id, holder }))];
}

function requireJobBoards(host: AgentHost): AgentConversationBoardPort {
  const graphs = host.adapter(RUNTIME).collaboration?.boards;
  if (!graphs) throw assistantErrors.unsupported("No task graph for background jobs", { key: "common.error.invalid" });
  return graphs;
}

function readLiveJobWork(
  ports: JobPorts,
  workId: string,
  isClosed: () => boolean,
  inputHold: ReturnType<AssistantStore["permissionTransitions"]["holdWorkInput"]>,
  control: AgentActionReviewControl | undefined,
  stillOwned: (current: StoredWork) => boolean,
): StoredWork {
  if (isClosed()) throw assistantErrors.cancelled("Assistant job service closed", { key: "common.error.cancelled" });
  inputHold.assertCurrent();
  control?.assertCurrent();
  const current = ports.store.get(ports.actorId, workId);
  if (current.archived || current.delegated_by?.taken_back_at || !stillOwned(current)) {
    throw assistantErrors.state("Work archived, reassigned or detached", { key: "workbench.assistant.error.work-detached" });
  }
  return current;
}

async function registerJobFollow(
  ports: JobPorts,
  isClosed: () => boolean,
  ensureGraph: (work: StoredWork, control?: AgentActionReviewControl) => Promise<string | null>,
  listen: (graphs: AgentConversationBoardPort) => void,
  work: StoredWork,
  view: ActionView,
  declared: NonNullable<ActionView["action"]["background_job"]>,
  action: { capability_id: string; provider_id: string },
  jobId: string | number,
  key: string,
  control?: AgentActionReviewControl,
): Promise<{ taskboard_id: string; node_id: string } | null> {
  const taskboard_id = await ensureGraph(work, control);
  if (!taskboard_id || isClosed()) return null;
  const host = await ports.host();
  if (isClosed()) return null;
  const graphs = requireJobBoards(host);
  const inputHold = ports.store.permissionTransitions.holdWorkInput(work.work_id);
  try {
    const assertCurrent = () => { readLiveJobWork(ports, work.work_id, isClosed, inputHold, control, current => AssistantJobs.graphOf(current) === taskboard_id); };
    const effectControl: AgentActionReviewControl = { beforeEffect: async () => { await control?.beforeEffect(); assertCurrent(); }, assertCurrent };
    await effectControl.beforeEffect();
    effectControl.assertCurrent();
    listen(graphs);
    const { node_id } = await graphs.follow({
      taskboard_id,
      key,
      job_id: String(jobId),
      title: `${view.provider.title} · ${view.action.title}`,
      every: JOB_LOOKS,
      ...(declared.deadline_ms === undefined ? {} : { deadline_ms: declared.deadline_ms }),
      query: { action, input: setPath({}, declared.input, jobId), path: declared.state.split("."), done: [...declared.done], failed: [...declared.failed] },
    });
    return { taskboard_id, node_id };
  } finally {
    inputHold.release();
  }
}

function persistJobSessionOnce(ports: JobPorts, workId: string, readCurrent: () => StoredWork, sessionId: string): StoredWork {
  for (let attempt = 0; attempt < 5; attempt++) {
    const latest = readCurrent();
    if (latest.session_id) return latest;
    try {
      return ports.store.update(ports.actorId, workId, latest.revision, { session_id: sessionId }, false);
    } catch (error) {
      if (!(error instanceof ActionError && error.code === "assistant.conflict")) throw error;
    }
  }
  throw assistantErrors.conflict("Concurrent changes prevented saving the session", { key: "workbench.assistant.error.save-conflict" });
}

async function openJobWorkGraph(ports: JobPorts, isClosed: () => boolean, initial: StoredWork, control?: AgentActionReviewControl): Promise<string | null> {
  if (isClosed()) return null;
  const host = await ports.host();
  if (isClosed()) return null;
  const adapter = host.adapter(RUNTIME);
  const graphs = requireJobBoards(host);
  const inputHold = ports.store.permissionTransitions.holdWorkInput(initial.work_id);
  try {
    const readCurrent = () => readLiveJobWork(ports, initial.work_id, isClosed, inputHold, control,
      current => current.executor.kind === "assistant" && ownerOf(current) === ownerOf(initial));
    const effectControl: AgentActionReviewControl = { beforeEffect: async () => { await control?.beforeEffect(); readCurrent(); }, assertCurrent: () => { readCurrent(); } };
    let current = readCurrent();
    const already = AssistantJobs.graphOf(current);
    if (already) return already;
    if (typeof graphs.open !== "function") {
      throw assistantErrors.unsupported("Cannot open task graph for background jobs", { key: "common.error.invalid" });
    }
    if (!current.session_id) {
      const role = assistantRoleOf(current);
      const sessionInput = {
        project_id: ownerOf(current), plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
        actor_id: ports.actorId, title: current.title, role_id: role,
      };
      const created = typeof host.createSession === "function"
        ? await host.createSession(RUNTIME, sessionInput, {
            manifest: ASSISTANT_AGENT, authorizedDirectories: [],
            beforeStart: effectControl.beforeEffect, assertBeforeStart: effectControl.assertCurrent,
          })
        : typeof adapter.createSession === "function"
          ? await adapter.createSession(sessionInput, {
              beforeStart: effectControl.beforeEffect, assertBeforeStart: effectControl.assertCurrent,
            })
          : (() => { throw assistantErrors.unsupported("Cannot create a session for background jobs", { key: "common.error.invalid" }); })();
      current = persistJobSessionOnce(ports, initial.work_id, readCurrent, created.session_id);
      const openedAlready = AssistantJobs.graphOf(current);
      if (openedAlready) return openedAlready;
    }
    await effectControl.beforeEffect();
    effectControl.assertCurrent();
    const opened = await ensureRootWorkGraph(graphs, ports.store, ports.actorId, current, effectControl.assertCurrent);
    return AssistantJobs.graphOf(opened) ?? null;
  } finally {
    inputHold.release();
  }
}
