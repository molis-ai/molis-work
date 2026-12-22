import { readWorkbenchRef, repeatingFailure } from "@molis-ai/molis-work-host-base";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import type { AgentScheduleCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { assistantAsksPerson, assistantRoundOpen, assistantStateUnknown, type AssistantNotice, type AssistantNoticeKind, type AssistantRule, type AssistantWorkState, type AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredNotice, StoredWork } from "./assistant-store.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import { assistantErrors, whenThere, assistantWords, savedFailure, type SavedFailure } from "./assistant-errors.js";
import { identity, type WorkIdentity } from "./assistant-relations.js";
import { memoryLearningSources } from "./assistant-inputs.js";
import { RUNTIME, type AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import { LOOKBACK_DEFAULT, lookbackHours } from "./assistant-setting-records.js";
import { findSubjectReader, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type ActionSubjectContext, type ActionView, type WorkEventCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PersonActions } from "./assistant-executor.js";

const SUBTASK_RESULT = "workbench.assistant-notice.subtask-result";

/** The rule that holds a notice of this kind on this surface now, if any. Rules apply exactly as written. */
export function holdingRule(rules: readonly AssistantRule[], kind: AssistantNoticeKind, surface: string | null): AssistantRule | undefined {
  return rules.find(rule => !rule.except.includes(kind) && (rule.kind === "pause" || !rule.surfaces.length || (surface !== null && rule.surfaces.includes(surface))));
}

export type AssistantNoticesLinks = Pick<AssistantWorkReads, "assistantPart" | "workObjects"> & { continuations: Pick<AssistantContinuations, "attach" | "pending">; followUps: Pick<AssistantFollowUps<StoredWork>, "pending" | "attach">; jobs: Pick<AssistantJobs, "attach">; delegations: Pick<AssistantDelegations, "attach" | "asksParent"> };

/**
 * Notices and what raises them: a work's change of state, new material elsewhere (one look at a time), the person's
 * rules that hold a notice, and the timed work the Host attaches to when it starts. Only its ports reach the Host; the
 * other collaborators come through `link`.
 */
export class AssistantNotices {
  constructor(private readonly store: Pick<AssistantStore, "hasWorkGraph" | "get" | "list" | "observed" | "openNotices" | "raiseNotice" | "relations" | "rounds" | "rules" | "setSetting" | "setting" | "settleNotices">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly link: AssistantNoticesLinks, private readonly lifetime: AbortSignal) {}

  /** Original child executions identify news; reading or restarting must not raise it again. */
  subtaskResult(parent: StoredWork, title: string, key: string): void {
    this.store.raiseNotice(this.actorId, { kind: "result", work_id: parent.work_id, work_title: parent.title,
      text: assistantWords(SUBTASK_RESULT, { title }) }, key);
  }

  /**
   * A change of a work's state is what raises a notice — failed, waiting on the person, done — once per round and kind.
   * The first time a work is seen nothing is raised, so a restart never replays old news; a decision that is no longer
   * awaited stops asking. Notices never start anything.
   */
  notice(work: StoredWork, state: AssistantWorkState): void {
    // A state that could not be read says nothing happened: no notice is raised or settled, and the last seen state stays.
    if (assistantStateUnknown(state)) return;
    const before = this.store.observed.of(this.actorId, work.work_id);
    if (before === state) return;
    this.store.observed.set(this.actorId, work.work_id, state);
    if (before === null) return;
    if (!assistantAsksPerson(state)) this.store.settleNotices(this.actorId, { work_id: work.work_id, kinds: ["needs-decision"] }, "resolved");
    if (state === "running") this.store.settleNotices(this.actorId, { work_id: work.work_id, kinds: ["failed", "completed"] }, "resolved");
    const round = this.store.rounds(work.work_id).at(-1)?.run_id ?? "none";
    const raise = (kind: AssistantNoticeKind, key: `workbench.assistant-notice.${string}`) =>
      this.store.raiseNotice(this.actorId, { kind, work_id: work.work_id, work_title: work.title, text: assistantWords(key, { title: work.title }) }, `${work.work_id}:${round}:${kind}:${state}`);
    // A delegated work reports to the work that asked for it; only what the person must decide reaches them directly.
    if (work.delegated_by && !assistantAsksPerson(state)) return;
    if (work.delegated_by && state === "waiting-input") {
      // Not knowing whether the delegating work can answer is no reason to keep the question from the person.
      void this.link.delegations.asksParent(work).catch(() => false).then(handled => {
        if (!handled && !this.lifetime.aborted && this.store.observed.of(this.actorId, work.work_id) === state
          && this.store.rounds(work.work_id).at(-1)?.run_id === round) raise("needs-decision", "workbench.assistant-notice.waiting-input");
      }).catch(() => undefined);
      return;
    }
    if (state === "failed") raise("failed", "workbench.assistant-notice.failed");
    else if (state === "waiting-review") raise("needs-decision", "workbench.assistant-notice.waiting-review");
    else if (state === "waiting-input") raise("needs-decision", "workbench.assistant-notice.waiting-input");
    else if (state === "completed" && assistantRoundOpen(before)) raise("completed", "workbench.assistant-notice.completed");
    // What the person said in this work may hold a standing wish worth keeping: the platform memory decides (a sub-task's
    // words are the delegating work's, not the person's, so it never learns from those).
    if (state === "completed" && before !== "completed" && !work.delegated_by && round !== "none")
      void this.link.assistantPart(work).then(part => part.sourceViews, () => []).then(views => this.ports.learnFromRound?.({ work, run_id: round, ...memoryLearningSources(views) }));
  }

  /** Open notices, each saying whether one of the person's rules holds it here and now (on this surface). */
  notices(surface: string | null): AssistantNotice[] {
    const now = this.now();
    const rules = this.store.rules(this.actorId).filter(rule => rule.enabled && (!rule.until || new Date(rule.until) > now));
    const stale = now.getTime() - NOTICE_TTL_MS;
    const shownMaterial = new Map<string, number>();
    const open = this.store.openNotices(this.actorId);
    return open.flatMap(notice => {
      // What waited too long is no longer news: it goes quietly instead of arriving in a burst.
      if (Date.parse(notice.created_at) < stale) { this.store.settleNotices(this.actorId, { notice_id: notice.notice_id }, "resolved"); return []; }
      // New material for one work is one notice, however many items arrived (newest first).
      if (notice.kind === "material" && notice.work_id) {
        if (shownMaterial.has(notice.work_id)) return [];
        shownMaterial.set(notice.work_id, 1);
      }
      const { state: _state, text, ...rest } = notice;
      const stored = { ...rest, text: noticeText(text) };
      const source = notice.reminder_source;
      const name = source && this.ports.reminderSourceName?.(source.plugin_id, source.install_id);
      const view = name && name !== stored.work_title && "key" in stored.text
        ? { ...stored, work_title: name, text: { ...stored.text, args: stored.text.args?.map(arg =>
          arg.name === "source" && arg.kind === "text" ? { ...arg, text: name } : arg) } }
        : stored;
      const count = notice.kind === "material" ? open.filter(item => item.kind === "material" && item.work_id === notice.work_id && Date.parse(item.created_at) >= stale).length : 1;
      const shown = count > 1 ? { ...view, additional_count: count - 1 } : view;
      const rule = holdingRule(rules, notice.kind, surface);
      return [rule ? { ...shown, held: { rule_id: rule.rule_id, kind: rule.kind, ...(rule.label ? { label: rule.label } : {}) } } : shown];
    });
  }

  settleNotices(target: { notice_id?: string; work_id?: string }, state: "seen" | "dismissed"): number {
    // Reminders belong to no work: they are settled one by one, never as "every notice of work ''".
    if (!target.notice_id && !target.work_id) return 0;
    // The merged new-material notice stands for all of that work's: settling it settles them together.
    const material = target.notice_id ? this.store.openNotices(this.actorId).find(item => item.notice_id === target.notice_id && item.kind === "material") : undefined;
    if (material) return this.store.openNotices(this.actorId).filter(item => item.kind === "material" && item.work_id === material.work_id)
      .reduce((sum, item) => sum + this.store.settleNotices(this.actorId, { notice_id: item.notice_id }, state), 0);
    return this.store.settleNotices(this.actorId, target, state);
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
    return this.link.continuations.pending() || this.link.followUps.pending() || this.store.hasWorkGraph(this.actorId);
  }

  /**
   * Become the runner for timed rounds, make sure each standing one is queued again, and hear the background jobs that
   * end. Called when the Host starts.
   */
  async attachSchedule(server?: AbortSignal): Promise<boolean> {
    const signal = server ? AbortSignal.any([server, this.lifetime]) : this.lifetime;
    if (signal.aborted) return false;
    this.link.continuations.attach();
    const schedule = await this.schedule().catch(() => null);
    if (!schedule || signal.aborted) return false;
    // Jobs that ended while the Host was away are told now; the runtime looks again at those still followed.
    await this.link.jobs.attach(signal).catch(() => undefined);
    if (signal.aborted) return false;
    await this.link.followUps.attach(schedule);
    if (signal.aborted) return false;
    // Works whose sub-tasks all came back while the Host was away go on now.
    await this.link.delegations.attach(signal).catch(() => undefined);
    return !signal.aborted;
  }

  async schedule(): Promise<AgentScheduleCapability> {
    const schedule = (await this.ports.host()).adapter(RUNTIME).schedule;
    if (!schedule) throw assistantErrors.unsupported("Follow-up scheduler missing", { key: "common.error.invalid" });
    return schedule;
  }

  /**
   * A “做完了” or “交回结果” notice about a result the person has since changed or removed in its plugin is no longer
   * news: they already acted on it. Only works with such open notices are read.
   */
  async settleHandledNotices(): Promise<number> {
    const open = this.store.openNotices(this.actorId).filter(notice => (notice.kind === "completed" || notice.kind === "result")
      // Acting on a parent's earlier artifact does not read a child's later execution result.
      && !("key" in notice.text && notice.text.owner === "workbench" && notice.text.key === SUBTASK_RESULT));
    let settled = 0;
    for (const workId of new Set(open.flatMap(notice => notice.work_id ? [notice.work_id] : []))) {
      // A work that is gone leaves its notices as they are; one that cannot be read is written once and passed over, so the others still settle.
      let work: StoredWork | null;
      try { work = whenThere(() => this.store.get(this.actorId, workId)); this.#unreadableWorks.worked(workId); }
      catch (error) { this.#unreadableWorks.failed(workId, error, { work_id: workId }); continue; }
      if (!work) continue;
      const objects = await this.link.workObjects(work).catch(() => [] as AssistantWorkObject[]);
      if (!objects.some(object => object.relation === "result" && (object.state === "changed" || object.state === "missing"))) continue;
      for (const notice of open.filter(item => item.work_id === workId)) settled += this.store.settleNotices(this.actorId, { notice_id: notice.notice_id }, "seen");
    }
    return settled;
  }
}

function noticeText(text: StoredNotice["text"]): AssistantNotice["text"] {
  if (!("key" in text) || !text.failure) return text;
  const { failure, ...label } = text;
  return { label, original: readWorkbenchRef(failure) };
}

/** Notices older than this are no longer news: resolved quietly rather than shown late. */
export const NOTICE_TTL_MS = 48 * 60 * 60 * 1000;

/** A source of new items that fails every look, by project and capability: written when it starts failing, and again only once it has answered since. */
const materialSourceFailures = repeatingFailure("assistant", "material_source_failed");

/** One project in a look for new material: how far the look got there. */
export interface ScanLook { project_id: string; works: number; capabilities?: number; sources?: number; goals?: number; events?: number; problem?: SavedFailure }

/**
 * What one look needs: the parts of the person's store it reads and writes, how a work is named in its relations, their own
 * actions in a work's scope, and where to record how far it got in each project.
 */
interface ScanEnvironment {
  store: Pick<AssistantStore, "setting" | "setSetting" | "list" | "raiseNotice" | "relations">;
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
  const savedRange = store.setting(actorId, "lookback");
  const hours = lookbackHours(savedRange === null ? LOOKBACK_DEFAULT : JSON.parse(savedRange));
  const from = new Date(now.getTime() - hours * 3_600_000);
  // Every recently active work (A7: no count of its own). A longer look can also reach works active further back.
  const workSince = Math.min(now.getTime() - 7 * 24 * 3_600_000, from.getTime());
  const works = store.list(actorId).filter(work => !work.archived && !work.delegated_by && Date.parse(work.updated_at) >= workSince);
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
          const item = await actions!.invoke({ capability_id: reader.capability_id, provider_id: reader.provider.provider_id }, { subject_id: subject.id }) as ActionSubjectContext;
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
    const subjectKey = (subject: { kind: string; id: string }) => JSON.stringify([subject.kind, subject.id]);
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
      try { collection = await actions.invoke({ capability_id: provider.capability_id, provider_id: provider.provider.provider_id }, window) as WorkEventCollection; }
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
          const stored = store.raiseNotice(actorId, { kind: "material", work_id: work.work_id, work_title: work.title,
            text: goal ? assistantWords("workbench.assistant-notice.material", { ...words, goal })
              : assistantWords("workbench.assistant-notice.material-untitled", words) }, `material:${work.work_id}:${event.event_id}`);
          if (stored) raised += 1;
        }
      }
    }
  }
  store.setSetting(actorId, "material_seen", JSON.stringify([...seen]));
  return raised;
}
