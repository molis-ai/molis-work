import { assistantWords } from "./assistant-saved-text.js";
import { createHash } from "node:crypto";
import { ActionError, actionDotPathValue, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationBoardPort, AgentBoardCell } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionClient, AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantBackgroundJob } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { assistantEndControl, inAssistantWorkEffect } from "./assistant-work-permissions.js";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import type { AssistantStore, StoredCard, StoredWork } from "./assistant-store.js";
import { hostLog } from "../host-log.js";

const RUNTIME = "prologue";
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
  readonly #following = new Map<string, Promise<{ node_id: string }>>();
  constructor(private readonly ports: JobPorts) {}

  /** Where a work's jobs hang: its own graph, or for a part, its delegating work's (a part has no graph of its own). */
  static graphOf(work: StoredWork): string | undefined { return work.delegated_by?.taskboard_id ?? work.taskboard_id; }

  /**
   * Follow the job `output` names, when the action declares one: the same job is followed once, whoever reports it.
   * Before the graph opens, keep the job's identity on the work so an early completion is not reported twice.
   */
  async follow(given: StoredWork, view: ActionView, output: unknown): Promise<{ taskboard_id: string; node_id: string } | null> {
    const declared = view.action.background_job, jobId = declared ? actionDotPathValue(output, declared.id) : undefined;
    if (!declared || typeof jobId !== "string" && typeof jobId !== "number") return null;
    // The work as stored now: a new work's graph is opened after its first round's authority captured it.
    const work = whenThere(() => this.ports.store.get(this.ports.actorId, given.work_id));
    if (!work) return null;
    const action = { capability_id: declared.status.capability_id, provider_id: view.provider.provider_id };
    const tag = followedJobKey(action.provider_id, String(jobId));
    const taskboard_id = AssistantJobs.graphOf(work);
    if (!taskboard_id) {
      this.#recordFollowedKey(work.work_id, tag);
      return null;
    }
    const key = `${work.work_id}.${tag}`;
    let following = this.#following.get(key);
    if (!following) {
      following = this.#graphs().then(graphs => graphs.follow({ taskboard_id, key, job_id: String(jobId), title: `${view.provider.title} · ${view.action.title}`, every: JOB_LOOKS,
        ...(declared.deadline_ms === undefined ? {} : { deadline_ms: declared.deadline_ms }),
        query: { action, input: setPath({}, declared.input, jobId), path: declared.state.split("."), done: [...declared.done], failed: [...declared.failed] } }));
      this.#following.set(key, following);
      void following.finally(() => this.#following.delete(key)).catch(() => undefined);
    }
    return { taskboard_id, node_id: (await following).node_id };
  }

  #recordFollowedKey(workId: string, tag: string): void {
    const settingKey = `followed-jobs:${workId}`;
    const existing = this.#storedFollowedKeys(workId);
    if (existing.includes(tag)) return;
    this.ports.store.setSetting(this.ports.actorId, settingKey, JSON.stringify([...existing, tag]));
  }

  #storedFollowedKeys(workId: string): string[] {
    const raw = this.ports.store.setting(this.ports.actorId, `followed-jobs:${workId}`);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch {
      return [];
    }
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
    if (!graph || !boards || typeof nodeId !== "string" || !nodeId.startsWith(`job.${work.work_id}.`)) throw assistantErrors.invalid("这项工作没有跟进这个任务");
    const step = (await boards.read(graph)).find(one => one.node_id === nodeId);
    if (!step?.job) throw assistantErrors.invalid("这项工作没有跟进这个任务");
    if (!step.job.ended) await inAssistantWorkEffect(adapter, assistantEndControl(this.ports.store, work, caller),
      () => boards.end({ taskboard_id: graph, node_id: nodeId, actor_id: this.ports.actorId, note: "用户停止跟进这个后台任务" }));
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
   * Exact `(provider_id, job_id)` keys this work follows (before the graph opened or recorded on it),
   * for report deduplication: skips cards storage and propagates graph read failures so unreadable graphs are retried.
   */
  async followedJobKeys(work: StoredWork): Promise<string[]> {
    const keys = new Set<string>(this.#storedFollowedKeys(work.work_id));
    const graph = AssistantJobs.graphOf(work);
    if (!graph) return [...keys];
    // After registration settles, the graph says which jobs this work actually follows.
    if (this.#following.size) {
      const pending = [...this.#following].filter(([key]) => key.startsWith(`${work.work_id}.`));
      await Promise.allSettled(pending.map(([, registration]) => registration));
    }
    const prefix = `job.${work.work_id}.`;
    for (const step of await this.#steps(graph)) {
      if (step.node_id.startsWith(prefix)) keys.add(step.node_id.slice(prefix.length));
    }
    return [...keys];
  }

  /** Delivery is part of the started round. A failed graph read leaves every unseen ending eligible. */
  async material(work: StoredWork, delivered: string[] = []): Promise<string | undefined> {
    const seen = new Set(this.ports.store.rounds(work.work_id).flatMap(round => round.delivered_jobs ?? []));
    const graph = AssistantJobs.graphOf(work);
    if (!graph) return undefined;
    const told = (await this.#steps(graph)).filter(step => step.node_id.startsWith(`job.${work.work_id}.`)
      && (!step.job.ended || !seen.has(step.node_id)));
    if (!told.length) return undefined;
    for (const step of told) if (step.job.ended) delivered.push(step.node_id);
    return JSON.stringify(told.map(({ job }) => ({ action: job.action, job_id: job.job_id, state: job.ended ?? "running" })));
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
    this.#listening ??= graphs.onJobEnded(ended => void this.#ended(ended).catch((error: unknown) => hostLog.warn("assistant", "job_end_unsettled", error)));
  }

  close(): void { this.#listening?.(); this.#listening = null; }

  async #ended(at: { taskboard_id: string; node_id: string }): Promise<void> {
    if (this.#listening === null) return;
    const work = this.#follower(at.taskboard_id, at.node_id), told = `job:${at.taskboard_id}:${at.node_id}`;
    // Heard again at every start: one already told, with no card still waiting on it, needs nothing read.
    if (!work || this.ports.store.noticeReceipts.has(this.ports.actorId, told) && !this.ports.store.cards(work.work_id).some(card => card.status === "running" && card.job_step?.node_id === at.node_id)) return;
    const step = (await this.#steps(at.taskboard_id)).find(node => node.node_id === at.node_id);
    if (this.#listening === null || !step?.job.ended) return;
    if (step.ended_by_person) {
      this.#settleCards(work.work_id, step);
      return;
    }
    const text = assistantWords(JOB_KEYS[step.job.ended], { title: step.title });
    this.ports.store.raiseNotice(this.ports.actorId, { kind: step.job.ended === "done" ? "result" : "failed", work_id: work.work_id, work_title: work.title, text }, told);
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
    const graphs = (await this.ports.host()).adapter(RUNTIME).collaboration?.boards;
    if (!graphs) throw assistantErrors.unsupported("当前运行时没有工作的任务图，不能跟进后台任务");
    return graphs;
  }
}
