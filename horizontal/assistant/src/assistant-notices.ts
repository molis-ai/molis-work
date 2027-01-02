import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import type { ChangeWaits } from "./assistant-change-waits.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assistantAsksPerson, assistantCanStop, assistantRoundOpen, assistantStateResumes, assistantStateUnknown, assistantWaitsOnPerson, type AssistantSavedText, type AssistantWorkState, type AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { callerTells } from "@molis-ai/molis-work-service-agent-host";
import { stillHosted } from "./assistant-hosted.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import { whenThere, assistantWords, savedFailure, type SavedFailure } from "./assistant-errors.js";
import { conversationOf, workPartition } from "./assistant-service-shared.js";
import { identity, type WorkIdentity } from "./assistant-relations.js";
import { memoryLearningSources } from "./assistant-inputs.js";
import type { AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import { NEWS, type StoredNotice } from "@molis-ai/molis-work-service-notifications";
import { actionSubjectKey as subjectKey, findSubjectReader, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type ActionSubjectContext, type ActionView, type WorkEventCollection, type WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PersonActions } from "./assistant-executor.js";
import type { ScheduledWorks } from "./assistant-scheduled.js";

const SUBTASK_RESULT = "workbench.assistant-notice.subtask-result";
/** Whether it waits for the person until they have done something about it. */
export const newsWaits = (news: WorkExecutorNews | null): boolean => news !== null && NEWS[news.what][0] === "confirm";

export type AssistantNoticesLinks = { scheduled: Pick<ScheduledWorks, "lost"> } & Pick<AssistantWorkReads, "assistantPart" | "news" | "phases" | "rewinding" | "stateSafely" | "workObjects"> & { changeWaits: Pick<ChangeWaits, "attach">; continuations: Pick<AssistantContinuations, "attach" | "pending" | "fromParts" | "waiting" | "personsWaits">; followUps: Pick<AssistantFollowUps<StoredWork>, "pending" | "attach">; jobs: Pick<AssistantJobs, "attach">; delegations: Pick<AssistantDelegations, "attach" | "dispatches">; /** The round of a look it took by itself is over. */ lookOver(work: StoredWork, state: AssistantWorkState): void };

/** One thing a work waits for that the person has to bring about, as a notice of it is named: apart from what its rounds ask (`<work>:<round>:…`). */
const waitKey = (work: Pick<StoredWork, "work_id">, wait: string): string => `${work.work_id}/wait:${wait}`;

/**
 * What a conversation has to tell the person: its change of state, new material elsewhere (one look at a time), and the timed work the Host attaches to when it starts. Only its ports reach the Host; the
 * other collaborators come through `link`.
 */
export class AssistantNotices {
  readonly #learnedBeforeWait = new Map<string, string>();
  constructor(private readonly store: Pick<AssistantStore, "changeWaits" | "preferences" | "hasWorkGraph" | "get" | "list" | "observed" | "notices" | "relations" | "rounds" | "setSetting" | "setting">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly link: AssistantNoticesLinks, private readonly lifetime: AbortSignal) {}

  /** Original child executions identify news; reading or restarting must not raise it again. */
  subtaskResult(parent: StoredWork, title: string, key: string): void {
    this.store.notices.raise("done", workPartition(parent), { work_id: parent.work_id, text: assistantWords(SUBTASK_RESULT, { title }) }, key);
  }

  /**
   * A change of a work's state is what raises a notice — failed, waiting on the person, done — once per round and kind.
   * The first time a work is seen nothing is raised, so a restart never replays old news; a decision that is no longer
   * awaited stops asking, and the next one the round comes to asks again. Notices never start anything.
   */
  notice(work: StoredWork, state: AssistantWorkState): void {
    // A state that could not be read says nothing happened: no notice is raised or settled, and the last seen state stays.
    if (assistantStateUnknown(state)) return;
    // A look the Assistant took by itself is told of nowhere and teaches it nothing: what it found is in the list of suggestions.
    if (work.look) { if (!assistantRoundOpen(state)) this.link.lookOver(work, state); return; }
    if (work.executor.kind === "plugin") { this.#carried(work, state); return; }
    const before = this.store.observed.of(this.actorId, work.work_id);
    if ((state === "running" || state === "waiting" || state === "waiting-input") && before !== null) this.#learnBeforeWait(work);
    // Of two such waits one may be over with the state as it was.
    this.#answeredWaits(work);
    if (before === state) return;
    this.store.observed.set(this.actorId, work.work_id, state);
    if (before === null) return;
    const rounds = this.store.rounds(work.work_id);
    // What it asked before is answered, or asked anew below. What waits in the approval queue is told, and over, from there.
    // What a wait left for them to bring about is told and over by itself (`#askedByWaits`): it stands while they talk of something else.
    this.store.notices.over("confirm", `${work.work_id}:`, state === "needs-check" ? this.#heldKey(work) : undefined);
    // Nothing is left to wait for because that was called off: no round ended.
    if (state === "completed" && before !== "running" && this.#callingOff.has(work.work_id) && this.#callingOff.get(work.work_id) === rounds.at(-1)?.run_id) return;
    if (state === "running") this.#goesOn(work);
    // One round may ask more than once: each time it comes to ask is told.
    const round = rounds.at(-1)?.run_id ?? "none", asks = assistantAsksPerson(state) ? `:${this.now().toISOString()}` : "";
    const still = () => this.store.observed.of(this.actorId, work.work_id) === state && this.store.rounds(work.work_id).at(-1)?.run_id === round;
    // How its last reply ended, where the state speaks of what the work still waits for: told once, as it would be without a wait. That they stopped it themselves, or what became of what was broken off, is no news to them.
    const phase = this.link.phases.get(work.work_id), ended = phase === "completed" ? "done" : phase === "failed" && before !== "needs-check" ? "unfinished" : phase && ["failed", "stopped", "cancelled"].includes(phase) ? null : undefined;
    const tellEnd = () => { if (ended) this.#tell(work, ended, `${work.work_id}:${round}:${phase}`); };
    const raise = (what: WorkExecutorNews["what"]) => { this.#tell(work, what, `${work.work_id}:${round}:${state}${asks}`); };
    // A delegated work reports to the work that asked for it; only what the person must do reaches them directly: decide, or look at what was broken off.
    if (work.delegated_by && !assistantWaitsOnPerson(state)) return;
    if (work.delegated_by && state === "waiting-input") {
      this.#unlessParentAnswers(work, still, () => raise("asks"));
      return;
    }
    // To be checked for a round before the latest, which only looked and ended as any other: the person knows of that one.
    if (state === "needs-check" && this.link.phases.get(work.work_id) === "completed") { if (!work.delegated_by) raise("done"); }
    // It goes on only once they have looked: a round cut off, a write nobody knows the end of, or a step that could not begin by itself. Files being put back is no such thing.
    else if (state === "needs-check") { if (!this.link.rewinding.has(work.work_id) && !this.store.notices.stands("confirm", this.#heldKey(work))) this.#tell(work, "held", this.#heldKey(work)); }
    // What they said became of what was broken off, or that they closed it, is no news to them.
    else if (state === "failed" && before !== "needs-check") raise("unfinished");
    // An approval, the question before a next step included, is told from the platform's queue (`notifications/platform-notices.ts`).
    else if (state === "waiting-input" && ended === undefined) raise("asks");
    // No round asks: something the work waits for is theirs to bring about, or a helper of it asks.
    else if (state === "waiting-input") this.#askedByWaits(work, round, still, () => raise("asks"), tellEnd);
    else if (state === "completed" && assistantCanStop(before)) this.#unlessPartsAreOut(work, rounds.map(one => one.run_id), still, () => raise("done"));
    // What still waits here was asked for before: what the person said since then is answered.
    else if (state === "waiting" && ended === "unfinished") tellEnd();
    else if (state === "waiting" && ended) this.#unlessItWaits(work, round, still, tellEnd);
    // What the person said in this work may hold a standing wish worth keeping: the platform memory decides (a sub-task's
    // words are the delegating work's, not the person's, so it never learns from those).
    if (state === "completed" && before !== "completed" && !work.delegated_by && round !== "none") void this.#learn(work, round);
  }

  /** The latest round of each work something is being called off for. */
  readonly #callingOff = new Map<string, string | undefined>();
  /** Something it waited for is given up by the platform. That nothing is left to wait for then is no work done: only `text` is told, where there is one, until they have seen it or the work goes on. */
  async calledOff(work: StoredWork, end: () => Promise<boolean>, text?: Extract<AssistantSavedText, { readonly key: string }>): Promise<void> {
    const id = work.work_id;
    this.#callingOff.set(id, this.store.rounds(id, 1).at(-1)?.run_id);
    try {
      if (!await end()) return;
      if (text) this.store.notices.raise("stuck", workPartition(work), { work_id: id, text }, `${id}:called-off:${this.now().toISOString()}`);
      this.notice(work, await this.link.stateSafely(work));
    } finally { this.#callingOff.delete(id); }
  }

  /** They have to see to that account for what it waits for, which stands: told once, until they have seen it, the work goes on or that is over (no `text`). */
  cutOff(work: StoredWork, connection_id: string, text: Extract<AssistantSavedText, { readonly key: string }> | undefined): void {
    const key = `${waitKey(work, `account:${connection_id}`)}:`;
    if (text) this.store.notices.raise("stuck", workPartition(work), { work_id: work.work_id, text }, `${key}${this.now().toISOString()}`);
    else this.store.notices.over("stuck", key);
  }

  /** It could not go on by itself: told with why, in place of the plain word that it waits for them. */
  held(work: StoredWork, text: AssistantSavedText): void {
    this.store.notices.raise("confirm", workPartition(work), { work_id: work.work_id, text: "original" in text ? { literal: text.original } : text }, this.#heldKey(work));
  }
  #heldKey(work: StoredWork): string { return `${work.work_id}:${this.store.rounds(work.work_id).at(-1)?.run_id ?? "none"}:needs-check`; }

  /** What was last looked at of each plugin-carried work: its state, and the news of it that is the Assistant's to tell. */
  readonly #looked = new Map<string, string>();

  /**
   * A part another plugin took: of its session's latest round, what the Assistant said it tells when it handed it over
   * (`AgentHost.newsForCaller`), so each is told once and by one of the two: nothing of a round the person started on its page, and no
   * end while the round only waits to go on.
   */
  #carried(work: StoredWork, state: AssistantWorkState): void {
    const id = work.work_id, news = this.link.news.get(id) ?? null, look = `${state} ${news?.key ?? ""}`;
    if (this.#looked.get(id) === look) return;
    this.#looked.set(id, look);
    const before = this.store.observed.of(this.actorId, id);
    if (before !== state) this.store.observed.set(this.actorId, id, state);
    // What it asked before is answered, unless it is what it asks now: after a restart that still waits, also while its record cannot be read yet.
    const waits = state !== "running" && newsWaits(news);
    if (state !== "needs-check" || news) this.store.notices.over("confirm", `${id}:`, waits ? `${id}:${news!.key}` : undefined);
    // Another round began, whether it was seen to run or had already stopped for the person.
    if (before !== state && assistantRoundOpen(state) && (state === "running" || !assistantRoundOpen(before))) this.#goesOn(work);
    if (state === "running" || !news) return;
    const tell = () => this.#tell(work, news.what, `${id}:${news.key}`);
    if (waits) this.#unlessParentAnswers(work, () => this.link.news.get(id)?.key === news.key, tell); else if (state === "needs-check") tell();
  }

  /** Once another round starts, the last one's end is old news; what a job, a sub-task or a plugin handed back stays until the person sees it. */
  #goesOn(work: StoredWork): void {
    this.store.notices.settle({ work_id: work.work_id, kinds: ["stuck"] }, "over");
    this.store.notices.over("done", `${work.work_id}:`, `${work.work_id}:result:`);
    if (work.told_as) this.store.notices.all.close({ owner_id: work.told_as.plugin_id, partition_id: workPartition(work), key_prefix: `work:${work.work_id}:` }, "over");
  }

  /** Whether it was told now: an end is told once, also when the work has another title since. */
  #tell(work: StoredWork, what: WorkExecutorNews["what"], once: string): boolean {
    // What the plugin that had this done tells of it itself, until the person goes on here.
    if (work.caller_tells && callerTells({ what }, work.caller_tells) && stillHosted(this.store, work.work_id)) return false;
    // The plugin whose time opened this conversation is who tells how that ended, also where the Host went on from what was handed on.
    // Nothing is kept of what a plugin had written meanwhile when it was turned off or what it reads by was taken back.
    const { notices } = this.store, [kind, words] = NEWS[what === "done" && work.hands_in && this.link.scheduled.lost(work) ? "unfinished" : what], partition = workPartition(work), notice = { work_id: work.work_id, text: assistantWords(words, { title: work.title }) };
    if (kind === "confirm") return notices.raise(kind, partition, notice, once);
    const asked = work.told_as && stillHosted(this.store, work.work_id) ? work.told_as : undefined;
    if (!asked) return !notices.told(partition, once) && notices.raise(kind, partition, notice, once);
    return !notices.all.told(asked.plugin_id, partition, `work:${once}`) && notices.say({ ...asked, partition_id: partition }, asked[kind], asked.open ? { text: notice.text, open: { surface: asked.plugin_id, ...asked.open, project_id: partition } } : notice, `work:${once}`).outcome !== "same";
  }

  /** Not knowing whether the delegating work can answer is no reason to keep the question from the person. */
  #unlessParentAnswers(work: StoredWork, still: () => boolean, tell: () => void): void {
    void this.link.delegations.dispatches.returns.asksParent(conversationOf(work)).catch(() => false).then(handled => { if (!handled && !this.lifetime.aborted && still()) tell(); }).catch(() => undefined);
  }

  /** While something it handed out is still to come back it goes on from that, and is not done. Not knowing is no reason to say nothing. */
  #unlessPartsAreOut(work: StoredWork, rounds: readonly string[], still: () => boolean, tell: () => void): void {
    void this.link.continuations.fromParts(work, rounds).catch(() => null).then(out => { if (!out && !this.lifetime.aborted && still()) tell(); }).catch(() => undefined);
  }

  /** A round that ended to wait for something is not done; that another one here still waits says nothing of it. Not knowing is taken for waiting. */
  #unlessItWaits(work: StoredWork, round: string, still: () => boolean, tell: () => void): void {
    void this.link.continuations.waiting(work).then(rounds => { if (!rounds.includes(round) && !this.lifetime.aborted && still()) tell(); }).catch(() => undefined);
  }

  /** What the work waits for that is theirs to bring about is told once for each such wait, whichever round left it. `asks`: it is none of these, a helper asks. */
  #askedByWaits(work: StoredWork, round: string, still: () => boolean, asks: () => void, replied: () => void): void {
    void Promise.all([this.link.continuations.personsWaits(work), this.link.continuations.waiting(work)]).then(([waits, rounds]) => {
      if (this.lifetime.aborted || !still()) return;
      if (!waits.length) return asks();
      for (const wait of waits) this.#tell(work, "asks", waitKey(work, wait));
      if (!rounds.includes(round)) replied();
    }, () => { if (!this.lifetime.aborted && still()) asks(); }).catch(() => undefined);
  }

  /** What was told of a wait is over once it is: they brought it about, or it was given up. */
  #answeredWaits(work: StoredWork): void {
    const told = this.store.notices.standing("confirm", waitKey(work, ""));
    if (told.length) void this.link.continuations.personsWaits(work).then(waits => {
      if (!this.lifetime.aborted) for (const key of told) if (!waits.some(wait => key === waitKey(work, wait))) this.store.notices.over("confirm", key);
    }).catch(() => undefined);
  }

  /** A round that ended to wait is over, and learned as any other, though the work goes on: what comes after the wait is a round of its own. */
  #learnBeforeWait(work: StoredWork): void {
    if (work.delegated_by || this.link.phases.get(work.work_id) !== "completed") return;
    const run_id = this.store.rounds(work.work_id, 1)[0]?.run_id;
    if (!run_id || this.#learnedBeforeWait.get(work.work_id) === run_id) return;
    this.#learnedBeforeWait.set(work.work_id, run_id);
    // A round only just begun is seen here beside the end of the one before it: it is asked about again.
    void this.#learn(work, run_id).then(over => { if (!over && this.#learnedBeforeWait.get(work.work_id) === run_id) this.#learnedBeforeWait.delete(work.work_id); });
  }

  /** Hands over what the person said in a completed round; false when it is not over. */
  async #learn(work: StoredWork, run_id: string): Promise<boolean> {
    const views = await this.link.assistantPart(work).then(part => part.sourceViews, () => []);
    if (!views.some(view => view.ref.run_id === run_id && view.phase === "completed")) return false;
    this.ports.learnFromRound?.({ work, run_id, ...memoryLearningSources(views, run_id) });
    return true;
  }

  /**
   * New items elsewhere that matter to a live work: they share a Goal with it (read from the items' owners, never
   * guessed). Items the Assistant produced itself, items already seen and works that are idle for a week are left
   * out; nothing here starts a round, so a notice cannot feed itself. Looks from where it last stopped.
   */
  async scanNewMaterial(projects?: ReadonlySet<string>): Promise<number> {
    // One look at a time: a look still running (a slow owner) is not joined by another.
    if (this.#scanning) return 0;
    this.#scanning = true;
    const started_at = this.now().toISOString();
    this.scanLooks = [];
    this.store.setSetting(this.actorId, "material_scan", JSON.stringify({ started_at }));
    try {
      const raised = await scanNewMaterialOnce({ store: this.store, identity, actorId: this.actorId, now: this.now(), scopeActions: this.ports.scopeActions?.bind(this.ports), looks: this.scanLooks, projects });
      this.store.setSetting(this.actorId, "material_scan", JSON.stringify({ started_at, finished_at: this.now().toISOString(), raised, projects: this.scanLooks }));
      return raised;
    } catch (error) {
      this.store.setSetting(this.actorId, "material_scan", JSON.stringify({ started_at, finished_at: this.now().toISOString(), error: savedFailure(error) }));
      throw error;
    } finally { this.#scanning = false; }
  }

  #scanning = false;
  /** A work with handled notices that cannot be read, by the work: written when it starts failing. */
  #unreadableWorks = repeatingFailure("assistant", "notice_work_unreadable");

  /** What the last look saw in each project, kept with its record (for diagnostics). */
  private scanLooks: ScanLook[] = [];

  /** Only the runtime can check a saved work graph for jobs that still need follow-up, regardless of its age. */
  hasTimedWork(): boolean {
    return this.link.continuations.pending() || this.link.followUps.pending() || this.store.changeWaits.all().length > 0 || this.store.hasWorkGraph(this.actorId);
  }

  /**
   * Become the runner for timed rounds, make sure each standing one is queued again, and hear the background jobs that
   * end. Called when the Host starts.
   */
  async attachSchedule(server?: AbortSignal): Promise<boolean> {
    const signal = server ? AbortSignal.any([server, this.lifetime]) : this.lifetime;
    if (signal.aborted) return false;
    this.link.continuations.attach();
    // Jobs that ended while the Host was away are told now; the runtime looks again at those still followed.
    await this.link.jobs.attach(signal).catch(() => undefined);
    if (signal.aborted) return false;
    signal.addEventListener("abort", this.link.followUps.attach(), { once: true });
    signal.addEventListener("abort", this.link.changeWaits.attach(), { once: true });
    // Works whose sub-tasks all came back while the Host was away go on now.
    await this.link.delegations.attach(signal).catch(() => undefined);
    // What was going on when the Host stopped is looked at once: one that now waits for the person says so with no page open.
    for (const work of this.store.list(this.actorId, { limit: -1 })) {
      if (signal.aborted) return false;
      if (assistantStateResumes(this.store.observed.of(this.actorId, work.work_id))) this.notice(work, await this.link.stateSafely(work));
    }
    return !signal.aborted;
  }

  /**
   * A “做完了” or “交回结果” notice about a result the person has since changed or removed in its plugin is no longer
   * news: they already acted on it. Only works with such open notices are read.
   */
  async settleHandledNotices(): Promise<number> {
    const open = this.store.notices.all.current().filter(({ work_id, state, content: { text } }) => work_id !== undefined && state === "new"
      // Acting on a parent's earlier artifact does not read a child's later execution result.
      && !("key" in text && text.owner === "workbench" && text.key === SUBTASK_RESULT));
    let settled = 0;
    /** Whether it says the work is done, under the platform's kind or the one of the plugin whose time it was. */
    const isDone = ({ owner_id, channel_id }: StoredNotice, work: StoredWork) => channel_id === (owner_id === work.told_as?.plugin_id ? work.told_as.done.channel_id : "done");
    for (const workId of new Set(open.map(notice => notice.work_id!))) {
      // A work that is gone leaves its notices as they are; one that cannot be read is written once and passed over, so the others still settle.
      let work: StoredWork | null;
      try { work = whenThere(() => this.store.get(this.actorId, workId)); this.#unreadableWorks.worked(workId); }
      catch (error) { this.#unreadableWorks.failed(workId, error, { work_id: workId }); continue; }
      const said = work ? open.filter(notice => notice.work_id === workId && isDone(notice, work)) : [];
      if (!work || !said.length) continue;
      const objects = await this.link.workObjects(work).catch(() => [] as AssistantWorkObject[]);
      if (!objects.some(object => object.relation === "result" && (object.state === "changed" || object.state === "missing"))) continue;
      for (const notice of said) settled += this.store.notices.settle({ notice_id: notice.notification_id }, "seen");
    }
    return settled;
  }
}

/** A source of new items that fails every look, by project and capability: written when it starts failing, and again only once it has answered since. */
const materialSourceFailures = repeatingFailure("assistant", "material_source_failed");

/** One project in a look for new material: how far the look got there. */
export interface ScanLook { project_id: string; works: number; capabilities?: number; sources?: number; goals?: number; events?: number; problem?: SavedFailure }

/**
 * What one look needs: the parts of the person's store it reads and writes, how a work is named in its relations, their own
 * actions in a work's scope, and where to record how far it got in each project.
 */
interface ScanEnvironment {
  store: Pick<AssistantStore, "preferences" | "setting" | "setSetting" | "list" | "notices" | "relations">;
  identity: (work: StoredWork) => WorkIdentity;
  actorId: string;
  now: Date;
  scopeActions?: (work: StoredWork) => Promise<PersonActions>;
  looks: ScanLook[];
  projects?: ReadonlySet<string>;
}

/**
 * One look for new items elsewhere that share what a live work is about (a Goal, any plugin's object others attach to; read from the
 * items' owners, never guessed):
 * the notices it raises, counted. The first look only learns what is already there.
 */
export async function scanNewMaterialOnce(env: ScanEnvironment): Promise<number> {
  const { store, actorId, scopeActions, looks, identity } = env;
  const now = env.now;
  // Items are dated by their source, so one may turn up after its date: what matters is whether it was seen before.
  // The first look only learns what is already there. The source window is independent of notice expiry.
  const known = store.setting(actorId, "material_seen");
  const seen = new Set<string>(known ? JSON.parse(known) as string[] : []), firstLook = known === null;
  const from = store.preferences.lookbackStart(actorId, now);
  // Every recently active work (A7: no count of its own). A longer look can also reach works active further back.
  const workSince = Math.min(now.getTime() - 7 * 24 * 3_600_000, from.getTime());
  const works = store.list(actorId).filter(work => !work.archived && !work.delegated_by && !work.look && Date.parse(work.updated_at) >= workSince);
  const byProject = new Map<string, StoredWork[]>();
  for (const work of works) byProject.set(work.scope.project_id, [...byProject.get(work.scope.project_id) ?? [], work]);
  let raised = 0;
  for (const [projectId, group] of byProject) {
    if (!firstLook && env.projects && !env.projects.has(projectId)) continue;
    let actions: PersonActions | null = null;
    const looked: ScanLook = { project_id: projectId, works: group.length };
    looks.push(looked);
    try { actions = await scopeActions?.(group[0]!) ?? null; } catch (error) { actions = null; looked.problem = savedFailure(error); }
    if (!actions) continue;
    const views = await actions.discover().catch((error: unknown) => { looked.problem = savedFailure(error); return [] as ActionView[]; });
    const providers = views.filter(view => view.action.input_type === WORK_EVENTS_INPUT_TYPE && view.action.output_type === WORK_EVENTS_OUTPUT_TYPE && view.availability.available);
    looked.capabilities = views.length; looked.sources = providers.length;
    const read = async (subject: { kind: string; id: string }): Promise<ActionSubjectContext | null> => {
      const lookup = findSubjectReader(views, subject.kind);
      if (lookup.found !== "one" && lookup.found !== "ambiguous") return null;
      const candidates = lookup.found === "one" ? [lookup.view] : lookup.views;
      const matched: ActionSubjectContext[] = [];
      for (const reader of candidates) {
        try {
          const item = await actions!.invoke(actionReferenceOf(reader), { subject_id: subject.id }) as ActionSubjectContext;
          if (item.subject.kind === subject.kind && item.subject.id === subject.id) matched.push(item);
        } catch {
          // Try remaining candidate readers when multiple plugins share a subject kind.
        }
      }
      return matched.length === 1 ? matched[0]! : null;
    };
    // What each live work is about: the objects other objects attach to (a Goal: any kind an owner declares as the other end of a
    // relation placement keeps, `placement_relation`) among the objects it relates to, and the ones their owners attach them to.
    const targets = new Set(views.flatMap(({ action }) => action.placement_relation?.role === "list" && action.placement_relation.target ? [action.placement_relation.target.kind] : []));
    const aboutOf = (subject: { kind: string; id: string }, context: ActionSubjectContext | null) =>
      [...(targets.has(subject.kind) ? [subjectKey(subject)] : []), ...(context?.attached_to ?? []).map(subjectKey)];
    const goals = new Map<string, Set<string>>();
    for (const work of group) {
      const ids = new Set<string>();
      for (const relation of store.relations.forWork(identity(work))) {
        for (const key of aboutOf(relation.object, targets.has(relation.object.kind) ? null : await read(relation.object))) ids.add(key);
      }
      if (ids.size) goals.set(work.work_id, ids);
    }
    looked.goals = [...goals.values()].reduce((sum, ids) => sum + ids.size, 0);
    if (!goals.size && !firstLook) continue;
    looked.events = 0;
    const window = { from: from.toISOString(), to: new Date(now.getTime() + 1).toISOString(), now: now.toISOString() };
    for (const provider of providers) {
      let collection: WorkEventCollection;
      try { collection = await actions.invoke(actionReferenceOf(provider), window) as WorkEventCollection; }
      catch (error) { materialSourceFailures.failed(`${projectId}:${provider.capability_id}`, error, { project_id: projectId, capability_id: provider.capability_id }); continue; }
      materialSourceFailures.worked(`${projectId}:${provider.capability_id}`);
      // New items (occurred) and newly open attention items (active); standing status lines (today) are not material.
      for (const event of collection.events.filter(item => item.placement === "occurred" || item.placement === "active")) {
        looked.events = (looked.events ?? 0) + 1;
        const key = `${projectId}:${provider.capability_id}:${event.event_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (firstLook) continue;
        // What the Assistant made itself is not news to the work that made it.
        if (store.relations.forObject(projectId, event.subject).some(row => row.relation === "result")) continue;
        const eventGoals = aboutOf(event.subject, targets.has(event.subject.kind) ? null : await read(event.subject));
        for (const [workId, ids] of goals) {
          const shared = eventGoals.find(goal => ids.has(goal));
          if (!shared) continue;
          const work = group.find(item => item.work_id === workId)!;
          const [kind, id] = JSON.parse(shared) as [string, string];
          const goal = (await read({ kind, id }))?.title, words = { source: collection.source.title, item: event.title };
          // One notice for the work, however many items arrived since the person last saw it: the newest one, and how many more.
          const key = `material:${work.work_id}`, count = store.notices.all.current().find(notice => notice.key === key && notice.state === "new")?.content.count ?? 0;
          const more = { ...words, ...(count ? { count } : {}) };
          store.notices.raise("related", projectId, { work_id: work.work_id, count: count + 1,
            text: goal ? assistantWords(count ? "workbench.assistant-notice.material-more" : "workbench.assistant-notice.material", { ...more, goal })
              : assistantWords(count ? "workbench.assistant-notice.material-untitled-more" : "workbench.assistant-notice.material-untitled", more) }, key);
          raised += 1;
        }
      }
    }
  }
  store.setSetting(actorId, "material_seen", JSON.stringify([...seen]));
  return raised;
}
