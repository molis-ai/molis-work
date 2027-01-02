import type { ChangeWaits } from "./assistant-change-waits.js";
import type { AssistantWaits } from "./assistant-waits.js";
import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentRunPhase, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantChildActivity, type AssistantDelegatedQuestion, type AssistantDiagnostics, type AssistantMemoryChange, type AssistantMethod, type AssistantMethodSelection, type AssistantPendingReview, type AssistantRelatedWork, type AssistantRound, type AssistantRoundDiagnostics, type AssistantWork, type AssistantWorkObject, type AssistantWorkState, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { SkillBodyReadResult, SkillCatalogEntry, SkillReadRefusal } from "@molis-ai/molis-work-contracts/services/skills";
import { hostLog, readWorkbenchRef, readWorkbenchText, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { standingThere, takenState, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { undoView } from "./change-undos.js";
import { type ScopedRole, pluginTitleOf } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { TO_CONTROL } from "./work-executor.js";
import type { AssistantMaterialAccess } from "./assistant-attachments.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { AssistantDispatch } from "./assistant-dispatch.js";
import { assistantErrors, assistantFailureWords, whenThere } from "./assistant-errors.js";
import type { MethodHandoff, ReadRoleMaterial } from "./assistant-external-sessions.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import { handoffChecks } from "./assistant-handoff.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import type { AssistantNotices } from "./assistant-notices.js";
import type { AssistantOffers } from "./assistant-offers.js";
import { roundDiagnostics, stateOf, cardView } from "./assistant-present.js";
import { matchesWorkConversation, readAssistantPart, readExecutorPart, readPendingReviews, readRoundObjects, readWorkObjectPage, waitsForWord, workView, type WorkReadsStore } from "./assistant-round-projection.js";
import type { AssistantSdkSubtasks } from "./assistant-sdk-subtasks.js";
import { carriedBy, conversationOf, RUNTIME, sessionRef, workPartition, type AssistantServicePorts, type RelatedInput, type AssistantHostParts } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { UsageStats } from "./assistant-usage-ledger.js";
import { assistantSessionLifecycleProblem } from "./assistant-work-lifetimes.js";

export { readRoundChanges, readRoundFiles, roundModel, roundSkillPicks, workView } from "./assistant-round-projection.js";

/**
 * The one offered role a Plugin id (its `plugin_uuid`) and role id name in this scope. The same role offered twice, as when the Plugin
 * runs both in the project and in the Home, is one identity found twice and refused; a role of the same id from another Plugin is
 * another role, listed beside it for the person or the Assistant to choose.
 */
function pickScopedRole<T extends ScopedRole>(scoped: readonly T[], pluginId: string, roleId: string, refusals: { gone(): Error; twice(): Error }): T {
  const found = scoped.filter(item => item.role.owner_id === pluginId && item.role.role_id === roleId);
  if (found.length > 1) throw refusals.twice();
  const [only] = found;
  if (!only) throw refusals.gone();
  return only;
}

/** A role a Plugin running in the scope offers, as a work lists it: by the Plugin's id and the role's id. */
const roleMethod = ({ role }: ScopedRole): Extract<AssistantMethod, { kind: "role" }> => ({ kind: "role", plugin_id: role.owner_id, role_id: role.role_id,
  plugin_title: pluginTitleOf(role), name: role.name, summary: role.purpose });

const SKILL_REFUSALS = {
  plugin_disabled: "workbench.assistant.error.skill-plugin",
  resource_invalid: "workbench.assistant.error.skill-files",
  requires_unmet: "workbench.assistant.error.skill-requires",
  connection_missing: "workbench.assistant.error.skill-connection",
  native_only: "workbench.assistant.error.skill-device",
  not_current: "workbench.assistant.error.skill-changed",
  off: "workbench.skill-picks.now-off",
  not_named: "workbench.assistant.error.skill-not-chosen",
  over_limit: "workbench.assistant.error.skill-limit",
} as const satisfies Record<SkillReadRefusal, string>;

/** Captured while assembling the snapshot. Only the authorised projection may leave the Host. */
export interface AssistantRunSource {
  run: AgentRunView;
  project(view: AgentRunView): AssistantRound;
}

export type AssistantWorkReadsLinks = Pick<AssistantDispatch, "executorOf" | "startingAt"> & Pick<AssistantMaterialAccess, "holdsImage"> & Pick<AssistantHostParts, "citedMaterials"> & Pick<ChangeWaits, "arrivals"> & { continuations: Pick<AssistantContinuations, "state" | "onlyWaits">; delegations: Pick<AssistantDelegations, "dispatches" | "shown" | "waitsForTurn"> };

/**
 * Reading a work: its rounds in the Assistant's session and the executor's, its state, the objects it relates to as
 * their owners have them now, the methods its scope offers, and diagnostics. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantWorkReads {
  constructor(private readonly store: WorkReadsStore, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly link: AssistantWorkReadsLinks) {}
  /** A failing state read is logged once per failing spell of each work. */
  private readonly stateReads = repeatingFailure("assistant", "state_unreadable");

  /** Works started before scope titles were kept still show their project's name. */
  async named(work: StoredWork): Promise<StoredWork> {
    if (work.scope_title) return work;
    const title = await this.ports.projectTitle?.(work.scope.project_id).catch(() => null);
    return title ? { ...work, scope_title: title } : work;
  }

  /**
   * The rounds run in the Assistant's own session, a page at a time (the latest page, or the one before the round `before` names):
   * none is dropped, `earlier_rounds` says where the page before this one ends.
   */
  async assistantPart(work: StoredWork, before?: string, capture?: (source: AssistantRunSource) => void) {
    return readAssistantPart(this.store, this.ports, this.actorId, this.link, work,
      project => this.methods(project), before, capture);
  }

  /** Literal search over the person's transcript only. Do not match a prompt, file body, tool trace or draft. */
  matchesConversation(work: StoredWork, query: string, check: () => void) {
    return matchesWorkConversation(this.store, this.ports, work, query, (current, carried) => this.executorPart(current, carried), check);
  }

  /** The rounds run in the executor's session the work carries, read through the executor's own actions. */
  executorPart(work: StoredWork, carried: { plugin_id: string; session_id: string }): Promise<{ rounds: AssistantRound[]; reviews: AssistantPendingReview[]; unsettled_writes?: AssistantWorkView["unsettled_writes"]; recovery: boolean; starting: boolean; unreadable?: boolean;
    queued_inputs?: AssistantWorkView["queued_inputs"]; problem?: { message: string; action?: string } }> {
    return readExecutorPart(this.store, this.ports, this.actorId, this.link, work, carried);
  }

  /** What one session that works for that conversation waits for the person's yes to. */
  async sessionReviews(work: StoredWork, session_id: string): Promise<AssistantPendingReview[]> {
    return readPendingReviews(this.store, this.actorId, await this.ports.host(), { ...work, session_id });
  }

  /**
   * What a sub-task waits for the person's yes on, for the conversation that handed it out. It is decided in the sub-task, and so is a rule for
   * the rest of that work, which is not offered here.
   */
  async partReviews(part: StoredWork, session_id: string): Promise<AssistantPendingReview[]> {
    const reviews = await this.sessionReviews(part, session_id);
    for (const review of reviews) { review.delegated_from = { work_id: part.work_id }; }
    return reviews;
  }

  /** What a tool asks the person in the session it has for a part of this work (S-sessions-control-person): the same card as on that session's page, decided once. */
  async toolReviews(work: StoredWork, part_id: string, session_key: string): Promise<AssistantPendingReview[]> {
    const reviews = await readPendingReviews(this.store, this.actorId, await this.ports.host(), work, ({ operation }) => operation?.kind === "external-session" && operation.session_id === session_key);
    for (const review of reviews) Object.assign(review, { delegated_from: { work_id: part_id }, by_tool: true });
    return reviews;
  }

  /**
   * The objects a work relates to, read again from their owners. Nothing is copied: the owner says what it is now,
   * and the work compares that with the revision it recorded — which is how an edit the person made by hand shows up.
   */
  async workObjects(work: StoredWork): Promise<AssistantWorkObject[]> {
    const page = await this.workObjectPage(work);
    return [...page.items];
  }

  /** The objects these rounds made or were given that `read` does not have. */
  roundObjects(work: StoredWork, rounds: readonly AssistantRound[], read: readonly AssistantWorkObject[] = []): Promise<AssistantWorkObject[]> {
    return readRoundObjects(this.store, this.ports, this.actorId, work, rounds, read);
  }

  workObjectPage(work: StoredWork, request?: PageRequest): Promise<Page<AssistantWorkObject>> {
    return readWorkObjectPage(this.store, this.ports, this.actorId, work, request);
  }

  /**
   * What a work in this scope may follow: the Skills the shared catalog offers the Assistant here and the person turned on, whoever
   * declares them (a package with only content too), and the role material of the Plugins running in this scope. One catalog read
   * and one read of the install records, whatever the count (09 §3.4). Listed is not adopted: a round takes one when the person
   * chooses it or the round reads it, and only for that round.
   */
  async methods(project: LocalHostProjectReference, view?: "model"): Promise<AssistantMethod[]> {
    return (await this.offered(project, view)).methods;
  }

  /**
   * What the scope offers. The catalog is read first: reading it as the person brings the scope's plugins up, so a Plugin's
   * declarations are registered before its roles are listed (after a Host restart too). A role id two Plugins share is two roles,
   * both listed for the person or the Assistant to choose.
   */
  private async offered(project: LocalHostProjectReference, view?: "model"): Promise<{ methods: AssistantMethod[]; roles: ScopedRole[] }> {
    const port = this.ports.methods;
    if (!port) return { methods: [], roles: [] };
    const skills = await port.skills(project, view).catch(() => [] as SkillCatalogEntry[]), roles = await port.roles(project, view);
    return { methods: [...skills.filter(skill => skill.availability.available).map(skill => ({ kind: "skill" as const, skill })), ...roles.map(roleMethod)], roles };
  }

  /**
   * The selected role's material, as a Plugin running in this scope offers it now; client text and effective-revision claims never enter
   * this read. The same Plugin's role found twice (the Plugin runs both in the project and in the Home) is one identity in two places
   * and refused; the person stops one of them.
   */
  async readRole(work: Pick<StoredWork, "project_ref">, selection: Extract<AssistantMethodSelection, { kind: "role" }>): Promise<ReadRoleMaterial> {
    const port = this.ports.methods;
    if (!port) throw assistantErrors.invalid("Selected role is no longer available", { key: "common.error.character-removed" });
    const { roles } = await this.offered(work.project_ref, "model");
    const scoped = pickScopedRole(roles, selection.plugin_id, selection.role_id, { gone: () => assistantErrors.invalid("Selected role is no longer available", { key: "common.error.character-removed" }),
      twice: () => assistantErrors.conflict("Duplicate role installations", { key: "workbench.assistant.error.role-duplicate" }) });
    scoped.assertCurrent();
    const { install_id } = scoped.role;
    const material = port.readRole(install_id, selection.plugin_id, selection.role_id);
    const assertCurrent = () => {
      scoped.assertCurrent();
      const current = port.readRole(install_id, selection.plugin_id, selection.role_id);
      if (current.user_revision !== material.user_revision || current.body !== material.body) throw assistantErrors.invalid("Role material revision changed", { key: "workbench.assistant.error.role-changed" });
    };
    return { ...roleMethod(scoped), body: material.body, effective: material.effective, user_revision: material.user_revision,
      use: material.use, assertCurrent };
  }

  /**
   * The bodies of the Skills the person chose for one round, in one catalog read with them named (§2.3); a refused one refuses the
   * round, never swapped for another Skill. Each is recorded as used once the round accepts it.
   */
  async readSkills(work: StoredWork, refs: readonly SkillSelection[], names: ReadonlyMap<string, string>, categories: Set<string>): Promise<{ skills: Array<Extract<SkillBodyReadResult, { ok: true }>>; handoff: MethodHandoff }> {
    const port = this.ports.methods;
    if (!port) throw assistantErrors.invalid("Skill catalog missing", { key: "common.error.invalid" });
    const results = await port.readSkills(work, refs, categories);
    // SKL-16: every named Skill that cannot be read is said at once, with its own reason; the round does not start on the rest.
    const refused = results.flatMap(result => result.ok ? [] : [{
      name: names.get(skillSelectionKey(result.ref)) ?? result.ref.skill_id, reason: result.reason,
    }]);
    if (refused.length) {
      const skills = refused.map(({ name, reason }) => readWorkbenchText(SKILL_REFUSALS[reason], undefined, textArgs({ name })));
      throw assistantErrors.invalid("Selected skills unavailable", { key: "workbench.assistant.error.skills-unavailable", args: { skills: listArg(skills) } },
        { refused });
    }
    const skills = results.filter(result => result.ok);
    const scope_ref = workPartition(work);
    return { skills, handoff: { assertCurrent: () => {}, accepted: runId => {
      const at = this.now().toISOString();
      for (const skill of skills) port.recordSkillUse({ ref: skill.ref, name: skill.name, scope_ref, caller: "assistant", run_ref: runId, at });
    } } };
  }

  /** A work of this person, as stored (for the Assistant's own actions acting for it); null when it is not theirs. */
  workRecord(workId: string): StoredWork | null {
    return whenThere(() => this.store.get(this.actorId, workId));
  }

  /**
   * Which object kind each surface's tab items are, and the icon each kind declares, as plugins declare their search sources (kind,
   * surface, glyph; M8). The shell names no kind or plugin of its own.
   */
  async surfaceKinds(project_ref: LocalHostProjectReference, signal?: AbortSignal): Promise<{ kinds: Record<string, string>; glyphs: Record<string, string> }> {
    const actions = await this.ports.scopeActions?.({ project_ref }, undefined, signal);
    if (!actions) return { kinds: {}, glyphs: {} };
    const seen = new Map<string, Set<string>>(), glyphs: Record<string, string> = {};
    for (const view of await actions.discover(({ action }) => Boolean(action.search_source?.kinds.length))) {
      for (const item of view.action.search_source?.kinds ?? []) {
        if (item.surface) seen.set(item.surface, (seen.get(item.surface) ?? new Set<string>()).add(item.kind));
        if (item.glyph && !Object.hasOwn(glyphs, item.kind)) glyphs[item.kind] = item.glyph;
      }
    }
    // A surface that lists more than one kind cannot say which one its open tab is.
    return { kinds: Object.fromEntries([...seen].filter(([, kinds]) => kinds.size === 1).map(([surface, kinds]) => [surface, [...kinds][0]!])), glyphs };
  }

  /** The works that relate to an object in a project (or in the person's own scope), for that object's page. */
  async related(projectId: string, subject: RelatedInput, assertCurrent?: () => void): Promise<AssistantRelatedWork[]> {
    const rows = this.store.relations.forObject(projectId, subject);
    const out: AssistantRelatedWork[] = [];
    for (const row of rows) {
      assertCurrent?.();
      const work = whenThere(() => this.store.get(this.actorId, row.work_id));
      if (!work || work.archived || work.scope.project_id !== projectId) continue;
      const acted_in = row.relation === "result" ? this.store.actedIn(row.work_id, subject) : undefined;
      out.push({ work_id: work.work_id, title: work.title, state: await this.stateSafely(work), relation: row.relation, recorded_revision: row.object.revision, updated_at: work.updated_at, ...(acted_in ? { acted_in } : {}), ...(work.title_is_words ? { unnamed: true as const } : {}) });
    }
    return out.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  /** Read the current question and revision before accepting a card draft. */
  async questionRun(workId: string): Promise<AgentRunView | undefined> {
    const work = this.store.get(this.actorId, workId);
    if (work.archived || work.delegated_by?.taken_back_at) return;
    if (work.executor.kind === "plugin") {
      if (!work.executor.session_id) return;
      const read = await (await this.link.executorOf(work, undefined, TO_CONTROL)).read(work.executor.session_id, 1);
      return read.runs.at(-1);
    }
    const round = this.store.rounds(workId, 1).at(-1);
    if (work.session_id && round) return (await this.ports.host()).adapter(RUNTIME).read({ session_id: work.session_id, run_id: round.run_id });
  }

  async latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null> {
    if (!work.session_id) return null;
    return (await host.adapter(RUNTIME).readSession(sessionRef(work))).latest_run;
  }

  /** What there is to tell the person of the latest round of a plugin-carried work and is the Assistant's to tell, as it was when its state was last read. */
  readonly news = new Map<string, WorkExecutorNews | null>();
  /** Works whose files are being put back as they were just now: they read as something to check until that is over. */
  readonly rewinding = new Set<string>();
  /** How the latest round of a conversation of the Assistant's own stood when its state was last read, which can be for what a round before it left. */
  readonly phases = new Map<string, AgentRunPhase | null>();

  async stateFor(host: AgentHost, work: StoredWork, inspectActual = false): Promise<AssistantWorkState> {
    if (work.executor.kind === "plugin") {
      if (!work.executor.session_id) { this.news.delete(work.work_id); return "idle"; }
      try {
        if (work.delegated_by && await this.link.delegations.waitsForTurn(work)) return "queued";
        // What the person has going on there themselves says nothing of the part.
        const own = work.delegated_by?.taken && await this.link.delegations.dispatches.aside(conversationOf(work));
        if (own) { this.news.delete(work.work_id); return own; }
        const read = await (await this.link.executorOf(work, undefined, TO_CONTROL)).read(work.executor.session_id, 1);
        this.stateReads.worked(work.work_id);
        this.news.set(work.work_id, read.runtime_session_id === null ? null : await host.newsForCaller({ runtime_id: RUNTIME, session_id: read.runtime_session_id }));
        const starting = this.link.startingAt(work.work_id, work.executor.session_id, read.runs) < read.runs.length;
        const state = starting ? "running" : takenState(read);
        // The person stopped it while it only waited there: its last round is over, and it is not done.
        return state === "completed" && work.continuation_hold === "stopped" ? "stopped" : state;
      } catch (error) {
        // Its plugin is off: what was done there stands, by the record of the runtime that ran it.
        const { runtime_session_id: held } = work.executor;
        return held ? await standingThere(host.adapter(RUNTIME), workPartition(work), held).then(state => state as AssistantWorkState, () => this.unreadable(work, error)) : this.unreadable(work, error);
      }
    }
    if (!work.session_id) return "idle";
    const adapter = host.adapter(RUNTIME);
    const project = (state: AssistantWorkState) => this.link.continuations.state(work, state, inspectActual);
    try {
      if (adapter.readSessionStatus) {
        const { status } = await adapter.readSessionStatus(sessionRef(work));
        this.stateReads.worked(work.work_id);
        this.rewinding[status.checkpoint_busy && !status.recovery ? "add" : "delete"](work.work_id);
        this.phases.set(work.work_id, status.latest_phase);
        return await project(stateOf(status.latest_phase, status.recovery || status.checkpoint_busy || waitsForWord(status, status.latest_phase)));
      }
      const session = await adapter.readSession(sessionRef(work));
      this.stateReads.worked(work.work_id);
      this.phases.set(work.work_id, session.latest_run?.phase ?? null);
      return await project(stateOf(session.latest_run?.phase, Boolean(session.recovery || session.checkpoint_busy || waitsForWord(session, session.latest_run?.phase))));
    } catch (error) { return this.unreadable(work, error); }
  }

  /** As above, for what may be done beside a wait: one that the person has to bring about holds up no other round, and nothing of it has to be dealt with first. */
  async stateBeside(host: AgentHost, work: StoredWork, inspectActual = false): Promise<AssistantWorkState> {
    const state = await this.stateFor(host, work, inspectActual);
    // However its last reply ended, a round that stopped on a question of its own is another matter.
    return state === "waiting-input" && ["completed", "failed", "stopped", "cancelled"].includes(this.phases.get(work.work_id) ?? "") && await this.link.continuations.onlyWaits(work) ? "waiting" : state;
  }

  async stateSafely(work: StoredWork, inspectActual = false): Promise<AssistantWorkState> {
    try { return await this.stateFor(await this.ports.host(), work, inspectActual); } catch (error) { return work.session_id ? this.unreadable(work, error) : "idle"; }
  }

  /** A read of the run's state that failed: `unreadable`, never a check the person owes; the cause goes to the Host log once per failing spell. */
  private unreadable(work: StoredWork, error: unknown): AssistantWorkState {
    this.stateReads.failed(work.work_id, error, { work_id: work.work_id });
    return "unreadable";
  }

  /**
   * The developer diagnostics page: the runtime's own account of its assembly, and the Assistant's latest rounds of the
   * past week with the exact identities and versions they ran with. A plugin's rounds are traced by the plugin.
   */
  async diagnostics(limit = 15): Promise<AssistantDiagnostics> {
    const host = await this.ports.host();
    const adapter = host.adapter(RUNTIME);
    const since = new Date(this.now().getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const recent = this.store.roundsSince(this.actorId, since).filter(({ round }) => round.executor !== "plugin").slice(0, limit);
    const works = new Map<string, StoredWork>();
    const rounds = await Promise.all(recent.map(async ({ work_id, round }): Promise<AssistantRoundDiagnostics> => {
      const work = works.get(work_id) ?? this.store.get(this.actorId, work_id);
      works.set(work_id, work);
      const view = work.session_id ? await adapter.read({ session_id: work.session_id, run_id: round.run_id }).catch(() => null) : null;
      return roundDiagnostics(work, round, view);
    }));
    return { runtime: adapter.diagnostics?.() ?? null, rounds };
  }

  /** A receipt needs the Work's current state, without reloading a page of unrelated objects. */
  async summary(work: StoredWork): Promise<AssistantWork> {
    return this.publicWork(work, await this.stateShown(work, await this.stateSafely(work)));
  }

  /** As the person is shown it: over, and held for a write of something that works for it, it waits for their word like for one of its own. What may be done with it, and what is told of it, goes by its own state. */
  async stateShown(work: StoredWork, state: AssistantWorkState): Promise<AssistantWorkState> {
    const session = work.executor.kind === "plugin" ? work.executor.runtime_session_id : work.session_id;
    return session && ["completed", "failed", "stopped"].includes(state) && (await (await this.ports.host()).unsettledBelow(session)).length ? "needs-check" : state;
  }

  publicWork(work: StoredWork, state: AssistantWorkState): AssistantWork {
    return workView(work, state, this.link.delegations.shown(work));
  }
}

type WorkViewLinks = {
  reads: Pick<AssistantWorkReads, "named" | "assistantPart" | "executorPart" | "partReviews" | "toolReviews" | "publicWork" | "stateShown" | "roundObjects" | "workObjectPage">;
  dispatcher: Pick<AssistantDispatch, "settleUnsent" | "chosen">;
  continuations: Pick<AssistantContinuations, "state">;
  delegations: Pick<AssistantDelegations, "parts" | "looks" | "dispatches" | "waiting" | "notHanded">;
  sdkSubtasks: Pick<AssistantSdkSubtasks, "list">;
  followUps: Pick<AssistantFollowUps<StoredWork>, "shown">;
  jobs: Pick<AssistantJobs, "views">;
  memory: Pick<AssistantMemoryBridge, "memoryCandidates" | "memoryTrail" | "remembering">;
  usage: Pick<UsageStats, "forWork">;
  offers: Pick<AssistantOffers, "sweep">;
  waits: Pick<AssistantWaits, "view">;
};

export async function listWorkViews(works: readonly StoredWork[], ports: AssistantServicePorts, reads: Pick<AssistantWorkReads, "stateFor" | "stateShown" | "publicWork" | "named">, notices: Pick<AssistantNotices, "notice">): Promise<AssistantWork[]> {
  if (!works.length) return [];
  const host = await ports.host();
  return Promise.all(works.map(async work => {
    const state = await reads.stateFor(host, work);
    notices.notice(work, state);
    return reads.publicWork(await reads.named(work), await reads.stateShown(work, state));
  }));
}

/** A live connection's last authorised object page remains valid through pure
 * display updates. Invalidate on a new round, a completed write or a final receipt. */
export interface WorkSnapshotOptions {
  capture(source: AssistantRunSource): void;
  objects?: Pick<AssistantWorkView, "objects" | "objects_next_cursor">;
}

export async function readWorkView(workId: string, store: AssistantStore, ports: AssistantServicePorts, actorId: string, link: WorkViewLinks, stream?: WorkSnapshotOptions): Promise<AssistantWorkView> {
  const work = await link.reads.named(store.get(actorId, workId));
  // Suggestions whose moment has passed are put away while the rest of the view is read (B-08), and before its cards are listed.
  const swept = link.offers.sweep(work).then(() => null, (error: unknown) => ({ error }));
  // The Assistant's own session, or that of the plugin that took this part.
  const assistant = work.session_id ? await link.reads.assistantPart(work, undefined, stream?.capture) : null;
  const carried = carriedBy(work), plugin = carried && await link.reads.executorPart(work, carried);
  const queue = (plugin ?? assistant)?.queued_inputs;
  const rounds = link.dispatcher.settleUnsent(work, [...(assistant?.rounds ?? []), ...(plugin?.rounds ?? [])].sort((a, b) => a.started_at.localeCompare(b.started_at)));
  const latest = rounds.at(-1);
  const problem = await assistantSessionLifecycleProblem(ports, work) ?? assistant?.problem ?? plugin?.problem;
  const phase = plugin?.starting ? "starting" : latest && latest.phase !== "unknown" ? latest.phase : latest ? null : undefined;
  const state = plugin?.unreadable && work.executor.kind === "plugin" ? "unreadable"
    : await link.continuations.state(work, stateOf(phase, Boolean(assistant?.recovery || plugin?.recovery)));
  // Its task board: the sub-tasks it handed out, each as its own work.
  const delegated = (await link.delegations.parts(work)).map((part): NonNullable<AssistantWorkView["delegated"]>[number] => {
    if (part.by?.tool) return part;
    const { executor, character } = store.get(actorId, part.work_id), by = executor.kind === "plugin" ? { title: ports.pluginTitle?.(executor.plugin_id) ?? executor.title, plugin: true as const } : character && { title: character.title };
    return by ? { ...part, by } : part;
  });
  // One that cannot be read now is not shown, and hides nothing else.
  const looks = delegated.length ? await link.delegations.looks(work, rounds).catch((error: unknown) => { hostLog.warn("assistant", "part_looks_unread", error, { work_id: work.work_id }); return []; }) : [];
  const sdk_subtasks = work.session_id ? await readChildList(link.sdkSubtasks, work.work_id) : undefined;
  const mayAsk = sdk_subtasks && "children" in sdk_subtasks && sdk_subtasks.children.some(child =>
    !child.queued && (child.state === "running" || child.state === "reconcile-required"));
  const asked = latest?.phase === "completed" && (mayAsk || state === "waiting-input" || delegated.some(child => child.state === "waiting-input" || child.state === "needs-check"))
    ? await link.delegations.dispatches.returns.questions(conversationOf(work)) : [];
  // What a sub-task waits for the person on is answered here as well, whatever this conversation is at meanwhile. One that cannot be read now
  // hides nothing else: it stands in the list with the way to open it.
  const waits = await Promise.all(delegated.filter(child => child.state === "waiting-review" || child.state === "waiting-input").map(async ({ work_id, by }): Promise<{ reviews?: AssistantPendingReview[]; questions?: AssistantDelegatedQuestion[] }> => {
    try {
      if (by?.tool) return { reviews: by.tool.session_key ? await link.reads.toolReviews(work, work_id, by.tool.session_key) : [] };
      const waiting = await link.delegations.waiting(work_id);
      if (!waiting) return {};
      if ("approval_in" in waiting) return { reviews: await link.reads.partReviews(store.get(actorId, work_id), waiting.approval_in) };
      const { ref: { run_id }, awaiting_input } = waiting.run;
      return { questions: awaiting_input.flatMap(question => question.answerable === false || asked.some(({ pending_id }) => pending_id === question.pending_id) ? [] : [{ ...question, delegated_from: { work_id, run_id } }]) };
    } catch (error) { hostLog.warn("assistant", "part_waits_unread", error, { work_id }); return {}; }
  }));
  const delegated_reviews = waits.flatMap(({ reviews = [] }) => reviews), delegated_questions = [...asked, ...waits.flatMap(({ questions = [] }) => questions)];
  // At rest, with nothing of it left to come or to answer.
  const not_handed = state === "completed" && !queue?.length && !delegated_questions.length ? await link.delegations.notHanded(work) : [];
  if (sdk_subtasks && "children" in sdk_subtasks) {
    for (const round of rounds) round.activity = assistantChildActivity(round, sdk_subtasks.children);
  }
  const scheduled = link.followUps.shown(work.work_id);
  // What cannot be read now hides nothing else: its state says that it waits.
  const waited = work.session_id && work.executor.kind === "assistant" && !work.reply_target ? await link.waits.view(work).catch((error: unknown) => { hostLog.warn("assistant", "waits_unread", error, { work_id: workId }); return []; }) : [];
  const unsettled = store.unsettled(actorId, work.work_id, true).map(({ action: _action, failure, ...view }) =>
    failure ? { ...view, detail: readWorkbenchRef(failure) } : view);
  const jobs = await link.jobs.views(work);
  const records = store.undos(actorId, work.work_id);
  const titles = assistant ? assistant.undoTitles : records.some(undo => undo.words) ? (await ports.stepWords?.(work))?.titles : undefined;
  const undoable = records.map(undo => undoView(undo, readWorkbenchRef, titles));
  const memory_candidates = await link.memory.memoryCandidates(work.work_id).catch(() => null);
  const { changes: memory_changes } = await link.memory.memoryTrail(work, rounds, assistant?.memory ?? new Map()).catch(() => ({ changes: [] as AssistantMemoryChange[] }));
  const usage = work.executor.kind === "plugin" ? null : await link.usage.forWork(work).catch(() => null);
  const sweepFailed = await swept;
  if (sweepFailed) throw sweepFailed.error;
  const page = stream?.objects ? { items: stream.objects.objects, next_cursor: stream.objects.objects_next_cursor } : await link.reads.workObjectPage(work, {});
  const objects = { items: [...page.items, ...await link.reads.roundObjects(work, rounds, page.items)], next_cursor: page.next_cursor };
  const work_cards = store.workCards(work.work_id);
  const terminal = ports.terminals?.view(work), remembering = link.memory.remembering(work);
  return { ...(terminal ? { terminal } : {}), ...await link.dispatcher.chosen(work), ...(remembering ? { remembering } : {}), 
    ...(assistant?.withdrawn_reviews ? { withdrawn_reviews: assistant.withdrawn_reviews } : {}),
    ...(assistant?.unsettled_writes || plugin?.unsettled_writes ? { unsettled_writes: [...assistant?.unsettled_writes ?? [], ...plugin?.unsettled_writes ?? []] } : {}),
    ...(work.handoff ? { handoff: work.handoff.facts,
      ...(work.handoff.checks.length ? { handoff_checks: await handoffChecks(work, await ports.host()) } : {}),
      ...(work.handoff.facts.some(item => item.kind === "approval") ? { handoff_source: work.handoff.source } : {}) } : {}), work: link.reads.publicWork(work, await link.reads.stateShown(work, state)), ...(sdk_subtasks ? { sdk_subtasks } : {}), rounds, ...(assistant?.earlier_rounds ? { earlier_rounds: assistant.earlier_rounds } : {}), reviews: [...(assistant?.reviews ?? []), ...(plugin?.reviews ?? [])],
    ...(delegated_reviews.length ? { delegated_reviews } : {}), ...(delegated_questions.length ? { delegated_questions } : {}), ...(not_handed.length ? { not_handed } : {}),
    cards: store.cards(work.work_id).map(card => cardView(card)), ...(work_cards.length ? { work_cards } : {}), objects: [...objects.items], ...(objects.next_cursor ? { objects_next_cursor: objects.next_cursor } : {}), ...(delegated.length ? { delegated } : {}), ...(looks.length ? { looks } : {}),
    ...(scheduled.length ? { scheduled } : {}), ...(waited.length ? { waits: waited } : {}), ...(unsettled.length ? { unsettled } : {}), ...(jobs.length ? { jobs } : {}), ...(undoable.length ? { undoable } : {}), ...(memory_candidates === null || memory_candidates.length ? { memory_candidates } : {}), ...(memory_changes.length ? { memory_changes } : {}),
    ...(usage?.rounds ? { usage } : {}), ...(problem ? { problem } : {}),
    ...(queue ? { queued_inputs: queue } : {}) };
}

export const readChildList = (source: Pick<AssistantSdkSubtasks, "list">, workId: string) =>
  source.list(workId).then(children => ({ children }), error => ({ error: assistantFailureWords(error) }));
