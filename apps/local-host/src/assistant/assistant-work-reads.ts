import { isMaterialExcerpt, roundMaterialId, type ReadMaterial, methodKey, type MethodHandoff, type ReadRoleMaterial } from "./assistant-external-sessions.js";
import { assistantWords, reportedTask, scheduledMessage, assistantErrors, whenThere, assistantFailureWords } from "./assistant-errors.js";
import { readWorkbenchRef, readWorkbenchText, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { pageEventText, type AssistantServicePorts, characterSelectionView, conversationOf, ownerOf, pendingAssistantControl, keptFromAi, readWorkSubject, type RelatedInput, RUNTIME, sessionProblem, sessionRef, storedCharacter, whereNow, workPartition } from "./assistant-service-shared.js";
import { textArgs, t as uiText, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type AssistantMemoryChange, type AssistantMethodSelection, type AssistantMethod, type AssistantPendingReview, type AssistantRound, type AssistantWork, type AssistantWorkState, type AssistantWorkView, type AssistantRelatedWork, type AssistantWorkObject, type AssistantDiagnostics, type AssistantRoundDiagnostics, type AssistantActivity, type AssistantChanges, type AssistantRoundResult, type AssistantUnsettledChange, assistantChildActivity } from "@molis-ai/molis-work-contracts/services/assistant";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry, SkillPick, SkillBodyReadResult, SkillReadRefusal } from "@molis-ai/molis-work-contracts/services/skills";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { materialUse, mayHaveRead, mayHaveReadLater } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { assistantCitedMaterials } from "@molis-ai/molis-work-app-workbench";
import { pickScopedRole, pluginTitleOf, type ScopedRole } from "../plugin-local-tools-service.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantContinuations } from "./assistant-continuations.js";
import { standingThere, takenState, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { type AgentMaterialUse, type AgentRunPhase, type AgentRunView, type AgentSessionView, isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, type ActionChangeText, type ActionSubjectContext, type ActionView, type WorkExecutorNews, type WorkExecutorSession } from "@molis-ai/molis-work-contracts/platform/actions";
import { describeReview, projectAssistantReview, projectUnsettledWrite, stateOf, spokenTurns, roundDiagnostics, stopInWords, presentActivity } from "./assistant-present.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { identity } from "./assistant-relations.js";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { finishCursorPage, pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { AssistantStore, StoredRound, StoredRoundResult, StoredWork } from "./assistant-store.js";
import type { PersonActions } from "./assistant-executor.js";
import { queuedInputs, readAssistantInputs } from "./assistant-inputs.js";
import type { AssistantDispatch } from "./assistant-dispatch.js";
import type { CapabilityStepReader } from "../action-words.js";
import type { AssistantMaterialAccess } from "./assistant-attachments.js";
import { assistantWorkEnding, assistantSessionLifecycleProblem } from "./assistant-work-permissions.js";
import { handoffChecks } from "./assistant-handoff.js";
import { cardView } from "./assistant-view-html.js";
import type { AssistantSdkSubtasks } from "./assistant-sdk-subtasks.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import { TO_CONTROL } from "../work-executor.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import type { AssistantUsageStats } from "./assistant-usage-ledger.js";
import type { AssistantOffers } from "./assistant-offers.js";
import type { AssistantNotices } from "./assistant-notices.js";

/** A role a Plugin running in the scope offers, as a work lists it: by the Plugin's id and the role's id. */
const roleMethod = ({ role }: ScopedRole): Extract<AssistantMethod, { kind: "role" }> => ({ kind: "role", plugin_id: role.owner_id, role_id: role.role_id,
  plugin_title: pluginTitleOf(role), name: role.name, summary: role.purpose });

/** Captured while assembling the snapshot. Only the authorised projection may leave the Host. */
export interface AssistantRunSource {
  run: AgentRunView;
  project(view: AgentRunView): AssistantRound;
}

export type AssistantWorkReadsLinks = Pick<AssistantDispatch, "executorOf" | "startingAt"> & Pick<AssistantMaterialAccess, "holdsImage"> & { continuations: Pick<AssistantContinuations, "state">; delegations: Pick<AssistantDelegations, "dispatches" | "shown" | "waitsForTurn"> };

/** R8, §7 C2: initial display size only. Earlier rounds and the remaining objects have continuation cursors. */
const WORK_VIEW_PAGE = 30;

/**
 * Reading a work: its rounds in the Assistant's session and the executor's, its state, the objects it relates to as
 * their owners have them now, the methods its scope offers, and diagnostics. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantWorkReads {
  constructor(private readonly store: Pick<AssistantStore, "get" | "objectTitle" | "approvalTitle" | "rememberObjectTitle" | "relations" | "rounds" | "actedIn" | "roundsSince" | "unsettled">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly link: AssistantWorkReadsLinks) {}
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
  async matchesConversation(work: StoredWork, query: string, dispatcher: Pick<AssistantDispatch, "carried">, check: () => void) {
    const matches = (text: string) => text.toLocaleLowerCase().includes(query);
    const spoken = (turns: AssistantRound["turns"]) =>
      turns.some(turn => (turn.kind === "user" || turn.kind === "assistant") && matches(turn.text));
    if (matches(work.title)) return true;
    if (work.session_id) {
      const stored = this.store.rounds(work.work_id).filter(round => round.executor !== "plugin");
      if (stored.some(round => matches(openingText(round)))) return true;
      const adapter = (await this.ports.host()).adapter(RUNTIME);
      for (let end = stored.length; end > 0; end -= WORK_VIEW_PAGE) {
        check();
        const page = stored.slice(Math.max(0, end - WORK_VIEW_PAGE), end);
        const { views } = await readAssistantInputs(adapter, sessionRef(work), page.map(round => round.run_id));
        if (page.some(round => spoken(spokenTurns(views.get(round.run_id)?.turns ?? [], openingText(round))))) return true;
      }
    }
    check();
    const carried = await dispatcher.carried(work);
    if (!carried) return false;
    check();
    return (await this.executorPart(work, carried)).rounds.some(round => matches(round.text) || spoken(round.turns));
  }

  /** The rounds run in the executor's session the work carries, read through the executor's own actions. */
  async executorPart(work: StoredWork, carried: { plugin_id: string; session_id: string }): Promise<{ rounds: AssistantRound[]; reviews: AssistantPendingReview[]; unsettled_writes?: AssistantWorkView["unsettled_writes"]; recovery: boolean; starting: boolean; unreadable?: boolean;
    mode?: string; queued_inputs?: AssistantWorkView["queued_inputs"]; problem?: { message: string; action?: string } }> {
    let read: WorkExecutorSession;
    try { read = await (await this.link.executorOf(work, carried.plugin_id, undefined, TO_CONTROL)).read(carried.session_id, 6); }
    catch { return { rounds: [], reviews: [], recovery: false, starting: false, unreadable: true, problem: { message: readWorkbenchText("workbench.assistant.error.executor-session") } }; }
    const stored = new Map(this.store.rounds(work.work_id).map(round => [round.run_id, round]));
    const boundary = this.link.startingAt(work.work_id, carried.session_id, read.runs);
    const visible = read.runs.filter((run, index) => index < boundary || stored.has(run.ref.run_id));
    const rounds = unreadStill(visible.map((run): AssistantRound => {
      const own = stored.get(run.ref.run_id);
      // A round opened elsewhere, or a start whose reply was lost, can still have
      // an original in the executor's session. An unbound task is no such receipt.
      // One that goes on by itself has those of the round it goes on from, which are shown there. A plugin need not say how a round was started.
      const { frozen }: Partial<Pick<AgentRunView, "frozen">> = run, original = frozen?.continued_from ? undefined : run.original_input;
      const view = projectRoundView(this.link, {
        ...(own ?? { run_id: run.ref.run_id, executor: "plugin", text: original?.text ?? "", materials: [], context: null, started_at: run.started_at }),
        // A brief another AI handed over is none of the person's words, whoever keeps the round.
        ...(original?.written_by === "host" ? { written_by: "host" } : {}),
      }, run, undefined);
      // Only the executor can re-ask its own question. Keep it in the step history after the run ends.
      return { ...view, executor: "plugin" as const, awaiting_input: isTerminalAgentPhase(run.phase) ? [] : view.awaiting_input };
    }), new Map(visible.map(run => [run.ref.run_id, run])));
    const host = await this.ports.host();
    const waiting = new Set(rounds.filter(round => round.phase === "awaiting-review").map(round => round.run_id));
    const reviews = read.runtime_session_id ? (await readPendingReviews(this.store, this.actorId, host, { ...work, session_id: read.runtime_session_id })).filter(review => review.run_id !== null && waiting.has(review.run_id)) : [];
    const session = read.runtime_session_id ? await host.adapter(RUNTIME).readSession({ runtime_id: RUNTIME, session_id: read.runtime_session_id }).catch(() => null) : null, unsettled = await readUnsettledWrites(host, work, session);
    return { rounds, reviews, ...(unsettled.length ? { unsettled_writes: unsettled } : {}), starting: visible.length !== read.runs.length, recovery: Boolean(read.recovery) || waitsForWord(session, session?.latest_run?.phase), ...(read.mode ? { mode: read.mode } : {}), ...queuedInputs(read),
      ...(read.recovery ? { problem: { message: readWorkbenchText("workbench.assistant.error.executor-check"), action: uiText.text("workbench.assistant-work-reads.check-executor-s-page") } } : {}) };
  }

  /**
   * The objects a work relates to, read again from their owners. Nothing is copied: the owner says what it is now,
   * and the work compares that with the revision it recorded — which is how an edit the person made by hand shows up.
   */
  async workObjects(work: StoredWork, capture?: Map<AssistantWorkObject, ActionSubjectContext>): Promise<AssistantWorkObject[]> {
    const page = await this.workObjectPage(work, undefined, capture);
    return [...page.items];
  }

  /** The objects these rounds made or were given that `read` does not have. */
  roundObjects(work: StoredWork, rounds: readonly AssistantRound[], read: readonly AssistantWorkObject[] = []): Promise<AssistantWorkObject[]> {
    return readRoundObjects(this.store, this.ports, this.actorId, work, rounds, read);
  }

  workObjectPage(work: StoredWork, request?: PageRequest, capture?: Map<AssistantWorkObject, ActionSubjectContext>): Promise<Page<AssistantWorkObject>> {
    return readWorkObjectPage(this.store, this.ports, this.actorId, work, request, capture);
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
    for (const view of await actions.discover()) {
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
      const read = await (await this.link.executorOf(work, undefined, undefined, TO_CONTROL)).read(work.executor.session_id, 1);
      return read.runs.at(-1);
    }
    const round = this.store.rounds(workId, 1).at(-1);
    if (work.session_id && round) return (await this.ports.host()).adapter(RUNTIME).read({ session_id: work.session_id, run_id: round.run_id });
  }

  async latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null> {
    if (!work.session_id) return null;
    return (await host.adapter(RUNTIME).readSession(sessionRef(work))).latest_run;
  }

  /** What there is to tell the person of the latest round of a plugin-carried work and is the Assistant's to tell, as the plugin last answered with its state. */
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
        const read = await (await this.link.executorOf(work, undefined, undefined, TO_CONTROL)).read(work.executor.session_id, 1);
        this.stateReads.worked(work.work_id);
        this.news.set(work.work_id, read.for_caller);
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

  async stateSafely(work: StoredWork, inspectActual = false): Promise<AssistantWorkState> {
    try { return await this.stateFor(await this.ports.host(), work, inspectActual); } catch (error) { return work.session_id ? this.unreadable(work, error) : "idle"; }
  }

  /**
   * A plugin-carried work whose executor is no longer in the project (removed, switched off, or its grant taken back): its state is
   * unread because nobody is left who could still be running a round, not because a read failed for now. What it is asked to do next
   * goes ahead and is refused as the executor being unavailable (S-51, S-62); it can still be taken back.
   */
  async executorGone(work: StoredWork): Promise<boolean> {
    if (work.executor.kind !== "plugin") return false;
    try {
      await this.link.executorOf(work);
      return false;
    } catch (error) { return error instanceof ActionError && error.code === "assistant.executor_unavailable"; }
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

type WorkReadsStore = Pick<AssistantStore, "get" | "objectTitle" | "approvalTitle" | "rememberObjectTitle" | "relations" | "rounds" | "actedIn" | "roundsSince" | "unsettled">;

async function readAssistantPart(
  store: WorkReadsStore,
  ports: AssistantServicePorts,
  actorId: string,
  link: AssistantWorkReadsLinks,
  work: StoredWork,
  readMethods: (project: LocalHostProjectReference) => Promise<AssistantMethod[]>,
  before?: string,
  capture?: (source: AssistantRunSource) => void,
): Promise<{ sourceViews: AgentRunView[]; rounds: AssistantRound[]; earlier_rounds?: string; withdrawn_reviews?: AssistantWorkView["withdrawn_reviews"]; unsettled_writes?: AssistantWorkView["unsettled_writes"]; reviews: AssistantPendingReview[]; recovery: boolean; problem?: { message: string; action?: string };
  memory: Map<string, import("@molis-ai/molis-work-contracts/services/agent-host").AgentMemoryRecallFact>;
  queued_inputs?: AssistantWorkView["queued_inputs"] }> {
  const host = await ports.host();
  const adapter = host.adapter(RUNTIME);
  const stored = store.rounds(work.work_id).filter(round => round.executor !== "plugin");
  const end = before === undefined ? stored.length : stored.findIndex(round => round.run_id === before);
  if (end < 0) throw assistantErrors.not_found("Turn not found in work", { key: "workbench.assistant.error.round-missing" });
  const start = Math.max(0, end - WORK_VIEW_PAGE);
  const page = stored.slice(start, end);
  const { session, views } = await readAssistantInputs(adapter, sessionRef(work), page.map(round => round.run_id));
  const recovery = session?.recovery;
  const hasMethods = page.some(round => round.materials.some(item => item.method) || views.get(round.run_id)?.skill_reads?.length);
  const [stepWords, methods] = await Promise.all([ports.stepWords?.(work),
    hasMethods ? readMethods(work.project_ref).catch(() => [] as AssistantMethod[]) : []]);
  const labels = new Map<string, string | undefined>();
  for (const method of methods) {
    const key = methodKey(method);
    labels.set(key, labels.has(key) ? undefined : method.kind === "skill" ? method.skill.name : method.name);
  }
  const late = store.unsettled(actorId, work.work_id);
  const rounds = unreadStill(page.map((round): AssistantRound => ({ ...projectRoundView(link, round, views.get(round.run_id), stepWords, labels, late), executor: "assistant" as const })), views, end < stored.length);
  const last = page.at(-1), current = last && views.get(last.run_id);
  if (last && current) capture?.({ run: current, project: view => projectRoundView(link, last, view, stepWords, labels, late) });
  const earlier = start > 0 ? { earlier_rounds: stored[start]!.run_id } : {};
  const waiting = new Set(rounds.filter(round => round.phase === "awaiting-review").map(round => round.run_id));
  const memory = new Map([...views].filter(([, view]) => view.memory_recalled).map(([runId, view]) => [runId, view.memory_recalled!]));
  const withdrawn: NonNullable<AssistantWorkView["withdrawn_reviews"]> = work.archived || rounds.at(-1)?.phase === "stopped" ? host.reviews.list(ownerOf(work), "rejected").flatMap(request => {
    if (request.run?.session_id !== work.session_id) return [];
    const receipt = host.reviews.receipt(request.review_id);
    return receipt?.source?.kind === "person" && receipt.source.handoff && !receipt.delivery_error
      ? [{ review_id: request.review_id, version: request.reference.version, run_id: request.run?.run_id ?? null,
        summary: describeReview(request.document).summary }] : [];
  }) : [];
  const unsettled = await readUnsettledWrites(host, work, session);
  return { rounds, ...earlier, ...(withdrawn.length ? { withdrawn_reviews: withdrawn } : {}), ...(unsettled.length ? { unsettled_writes: unsettled } : {}), sourceViews: [...views.values()], reviews: [...(await readPendingReviews(store, actorId, host, work)).filter(review => review.run_id !== null && waiting.has(review.run_id))], recovery: Boolean(recovery) || waitsForWord(session, session?.latest_run?.phase), memory,
    ...queuedInputs(session),
    ...sessionProblem(recovery, rounds, session) };
}

async function readWorkObjectPage(
  store: WorkReadsStore,
  ports: AssistantServicePorts,
  actorId: string,
  work: StoredWork,
  request?: PageRequest,
  capture?: Map<AssistantWorkObject, ActionSubjectContext>,
): Promise<Page<AssistantWorkObject>> {
  const all = store.relations.forWork(identity(work));
  const sessions = new Set(all.filter(row => row.relation === "session").map(row => JSON.stringify([row.object.kind, row.object.id])));
  const relations = all.filter(row => row.relation !== "origin" || !sessions.has(JSON.stringify([row.object.kind, row.object.id])));
  const cursor = pageCursor(["text", "text", "text"], actorId, ["assistant.objects", work.work_id]);
  const after = cursor.decode(request?.cursor);
  const start = after ? relations.findIndex(row => row.relation === after[0] && row.object.kind === after[1] && row.object.id === after[2]) + 1 : 0;
  if (after && !start) throw new ActionError("actions.input_invalid", "Invalid work page cursor", { text_key: "common.error.invalid" });
  const size = pageSize(request?.page_size, request ? WORK_VIEW_PAGE : Math.max(1, relations.length));
  const page = finishCursorPage(relations.slice(start, start + size + 1), size, row => cursor.encode(row.relation, row.object.kind, row.object.id));
  return page.items.length ? { items: await readObjects(store, ports, actorId, work, page.items, capture), next_cursor: page.next_cursor } : { items: [], next_cursor: null };
}

type WorkRelations = readonly ReturnType<AssistantStore["relations"]["forWork"]>[number][];

/** What the rounds in view made or were given, beyond the page of objects already read: a row under an answer opens its object however many the work has. */
async function readRoundObjects(store: WorkReadsStore, ports: AssistantServicePorts, actorId: string, work: StoredWork, rounds: readonly AssistantRound[], read: readonly AssistantWorkObject[]): Promise<AssistantWorkObject[]> {
  const key = (relation: string, { kind, id }: { kind: string; id: string }) => JSON.stringify([relation, kind, id]);
  const wanted = new Set(rounds.flatMap(round => [...(round.made ?? []).map(item => key("result", item.subject)), ...round.materials.flatMap(item => item.object ? [key("material", item.object)] : [])]));
  for (const object of read) wanted.delete(key(object.relation, object.subject));
  const missing = wanted.size ? store.relations.forWork(identity(work)).filter(row => wanted.has(key(row.relation, row.object))) : [];
  return missing.length ? readObjects(store, ports, actorId, work, missing) : [];
}

/** Each relation read again from its owner, as the person. */
async function readObjects(store: WorkReadsStore, ports: AssistantServicePorts, actorId: string, work: StoredWork, relations: WorkRelations, capture?: Map<AssistantWorkObject, ActionSubjectContext>): Promise<AssistantWorkObject[]> {
  const named = new Map<string, string>();
  for (const round of store.rounds(work.work_id)) {
    const object = round.context?.object;
    if (object?.title) named.set(JSON.stringify([object.kind, object.id]), object.title);
  }
  const nameOf = (object: { kind: string; id: string }) => named.get(JSON.stringify([object.kind, object.id])) || store.objectTitle(actorId, workPartition(work), object) || object.id;
  let actions: PersonActions | null = null;
  let views: readonly ActionView[] = [];
  try {
    actions = await ports.scopeActions?.(work) ?? null;
    views = actions ? await actions.discover() : [];
  } catch {
    actions = null;
  }
  return Promise.all(relations.map(async (relation): Promise<AssistantWorkObject> => {
    const base = { relation: relation.relation, subject: { kind: relation.object.kind, id: relation.object.id }, recorded_revision: relation.object.revision, recorded_at: relation.recorded_at };
    // Only a handover asks for the text (`capture`), and it is for the model that takes the work over.
    const result = actions && await readWorkSubject(workPartition(work), actions, views, relation.object.kind, relation.object.id, capture ? { work_id: work.work_id } : "person")
      .catch((error: unknown) => { if (keptFromAi(error)) return null; throw error; });
    if (result && typeof result !== "string") {
      const { context } = result;
      const changed = relation.object.revision !== null && context.revision !== relation.object.revision;
      if (context.title) store.rememberObjectTitle(actorId, workPartition(work), relation.object, context.title);
      const item: AssistantWorkObject = { ...base, title: context.title || nameOf(relation.object), current_revision: context.revision, state: changed ? "changed" as const : "current" as const,
        ...(context.open ? { open: context.open } : {}) };
      capture?.set(item, context);
      return item;
    }
    if (result === "missing" || result === "moved") {
      const moved = await whereNow(work, actions, relation.object);
      if (moved) return { ...base, title: moved.title, current_revision: null, state: "moved" as const, moved_to: moved.to };
      return { ...base, title: nameOf(relation.object), current_revision: null, state: result };
    }
    return { ...base, title: nameOf(relation.object), current_revision: null, state: "unavailable" as const };
  }));
}

/** No round runs, and a write nobody knows the outcome of still waits for the person's word on it. */
const waitsForWord = (read: Pick<AgentSessionView, "unsettled_write"> | null | undefined, latest: string | null | undefined): boolean => Boolean(read?.unsettled_write && latest && isTerminalAgentPhase(latest));

/** The writes nobody knows the outcome of that hold this conversation, its tree's own and of what works for it (`AssistantWorkView.unsettled_writes`), as their cards had them. */
async function readUnsettledWrites(host: AgentHost, work: StoredWork, session: AgentSessionView | null | undefined): Promise<NonNullable<AssistantWorkView["unsettled_writes"]>> {
  const holding = session ? [...session.unsettled_write ? [session.session.session_id] : [], ...session.unsettled_below ? await host.unsettledBelow(session.session.session_id) : []] : [];
  if (!holding.length) return [];
  await host.reviews.refresh(ownerOf(work)).catch(() => undefined);
  return host.reviews.list(ownerOf(work), "approved").flatMap(request => {
    const receipt = host.reviews.receipt(request.review_id);
    return receipt?.effect_uncertain && receipt.holds_session && holding.includes(receipt.holds_session)
      ? [projectUnsettledWrite(request)] : [];
  });
}

async function readPendingReviews(store: WorkReadsStore, actorId: string, host: AgentHost, work: StoredWork): Promise<AssistantPendingReview[]> {
  const pending = host.reviews.list(ownerOf(work), "pending").filter(review => review.run?.session_id === work.session_id);
  if (!pending.length) return [];
  const titles = new Map<string, { kind: string; title?: string } | null>();
  const remember = (object: { id: string; kind: string }, title?: string | null) => {
    const previous = titles.get(object.id);
    if (previous === null || previous && previous.kind !== object.kind) titles.set(object.id, null);
    else titles.set(object.id, { kind: object.kind, title: title || previous?.title });
  };
  const partition = workPartition(work);
  for (const { object } of store.relations.forWork(identity(work))) {
    remember(object, store.objectTitle(actorId, partition, object));
  }
  for (const round of store.rounds(work.work_id)) {
    const object = round.context?.object;
    if (object) remember(object, object.title);
  }
  const titleOf = (value: string) => {
    const local = titles.get(value);
    if (local === null) return null;
    if (!local && !(/^[\w.:-]{8,200}$/.test(value) && /\d/.test(value))) return null;
    return store.approvalTitle(actorId, partition, value, local);
  };
  const rows = await host.reviews.readMany(pending.map(review => review.review_id));
  return rows.flatMap(row => {
    if (row.receipt?.status !== "pending") return [];
    const { keep, ...once } = row.decisions, lasts = !work.reply_target && !work.archived;
    const review = projectAssistantReview(row.request, titleOf, lasts ? row.decisions : once);
    if (lasts && !keep && once.approve.available && host.reviews.canProposeDelegation(row.request.review_id)) review.permission_available = true;
    return [review];
  });
}

/** An entry without the Host's own references: only that its edits can be read back, and in how many places they were. */
function madeView({ maybe_new: _kept, views, ...item }: StoredRoundResult): AssistantRoundResult {
  if (item.change !== "updated" || !views?.length) return item;
  const told = views.length === item.call_ids.length && views.every(view => view.places !== undefined);
  return { ...item, changed: told ? { places: views.reduce((sum, view) => sum + view.places!, 0) } : {} };
}

/** What a round's edits did to one object: each read from its owner as the person, and edits that follow on from one another shown as one. */
export async function readRoundChanges(actions: PersonActions, made: Pick<StoredRoundResult, "views">): Promise<AssistantChanges> {
  const changes: AssistantChanges["changes"] = [];
  let gone: unknown;
  for (const { reference, input } of made.views ?? []) {
    let read: ActionChangeText;
    // One taken back, or too old to be kept, is not there any more. The round's other edits are still shown.
    try { read = await actions.invoke(reference, input) as ActionChangeText; } catch (error) { if ((error as { kind?: unknown } | null)?.kind !== "not_found") throw error; gone = error; continue; }
    for (const change of read.changes) {
      const last = changes.at(-1);
      if (last && last.after === change.before) Object.assign(last, { name: change.name, after: change.after }); else changes.push({ ...change });
    }
  }
  if (gone && !changes.length) throw gone;
  return { changes: changes.filter(change => change.before !== change.after) };
}

/** What an owner answered after the round had stopped waiting stands on the step that asked. A call id the round used twice names neither. */
function withLateAnswers(activity: AssistantActivity[], run_id: string, late: readonly Pick<AssistantUnsettledChange, "step" | "state">[]): AssistantActivity[] {
  const mine = late.filter(change => change.step?.run_id === run_id);
  return mine.length ? activity.map(item => {
    const change = mine.find(one => one.step!.call_id === item.call_id);
    return change && item.state === "unknown" && !item.said_at && activity.filter(other => other.call_id === item.call_id).length === 1 ? { ...item, settled: change.state } : item;
  }) : activity;
}

/**
 * What became of each material of a round that is over, by its frozen start (how each was given), its steps (which were opened) and its replies
 * (which are cited). One the start does not list came with a later message, or is a role or a method: nothing follows it, so nothing is said.
 */
function materialUses(round: StoredRound, view: AgentRunView | undefined): (material: ReadMaterial, index: number) => AgentMaterialUse | undefined {
  const frozen = view?.frozen;
  if (!frozen || !isTerminalAgentPhase(view.phase) || !round.materials.length) return () => undefined;
  const texts = new Map(frozen.text_materials.map(item => [item.material_id, item])), images = new Set(frozen.image_materials?.map(item => item.material_id));
  const opened = new Set(view.activity.flatMap(item => item.state === "completed" && item.read_material_id ? [item.read_material_id] : []));
  const cited = assistantCitedMaterials(view.turns.flatMap(turn => turn.kind === "assistant" ? [turn.text] : []), round.materials.map(item => item.citation));
  return (material, index) => {
    if (material.method) return undefined;
    if (images.has(material.material_id)) return "given";
    const id = roundMaterialId("material", material.material_id), given = texts.get(id), { object } = material;
    // A thing named with nothing of it read for the round gave the AI its name alone.
    if (!given || object && !material.text) return undefined;
    // The reader itself took only the beginning of the file: all the AI was given is that beginning.
    const delivery = given.delivery ?? "full";
    return materialUse({ delivery: delivery === "full" && isMaterialExcerpt(material) ? "clipped" : delivery, cited: cited.has(index), opened: opened.has(id),
      unsure: mayHaveRead({ ...(object ? { subject: object } : {}), file: Boolean(material.file_attachment) }, view.activity) });
  };
}

/**
 * "Never opened" and "only its beginning" stand for the conversation, not for the one round a material came with: a later round reads an
 * attachment again (`earlierAttachments`), is given the same thing once more, or reads it through its owner. Where one may have, the earlier
 * place says nothing. `more`: there are later rounds that were not read here, so nothing is known of them.
 */
function unreadStill(rounds: readonly AssistantRound[], views: ReadonlyMap<string, Pick<AgentRunView, "activity">>, more = false): AssistantRound[] {
  type Given = AssistantRound["materials"][number];
  const same = (one: Given, other: Given) => one.file_attachment ? one.file_attachment.subject.id === other.file_attachment?.subject.id
    : one.object !== undefined && one.object.kind === other.object?.kind && one.object.id === other.object.id;
  const readLater = (material: Given, later: readonly AssistantRound[]) => mayHaveReadLater({ ...(material.object ? { subject: material.object } : {}), file: Boolean(material.file_attachment) },
    later.map(({ run_id, materials }) => ({ again: materials.some(other => same(material, other)), steps: views.get(run_id)?.activity ?? [] })));
  return rounds.map((round, at) => ({ ...round, materials: round.materials.map(material => {
    if (material.use !== "unopened" && material.use !== "clipped" || !more && !readLater(material, rounds.slice(at + 1))) return material;
    const { use: _use, ...rest } = material;
    return rest;
  }) }));
}

function projectRoundView(
  link: Pick<AssistantWorkReadsLinks, "holdsImage">,
  round: StoredRound,
  view: AgentRunView | undefined,
  stepWords: CapabilityStepReader | undefined,
  labels?: ReadonlyMap<string, string | undefined>,
  late: readonly Pick<AssistantUnsettledChange, "step" | "state">[] = [],
): AssistantRound {
  const character = storedCharacter(round.character);
  const text = openingText(round);
  const turns = spokenTurns(view?.turns ?? [], text), activity = view?.activity ?? [];
  const useOf = materialUses(round, view);
  return { run_id: round.run_id, ...(round.submission_id ? { submission_id: round.submission_id } : {}), ...(round.folder ? { folder: round.folder } : {}), text, context: round.context, started_at: round.started_at, ...(character ? { character } : {}), ...(round.written_by === "host" || round.written_by === "assistant" ? { written_by: "host" as const } : {}),
    ...(round.opening?.kind === "subtask-update" ? { trigger: round.opening.kind } : {}),
    materials: round.materials.map((material: ReadMaterial, index) => {
      const { text: _text, reading: _reading, ...rest } = material;
      const use = useOf(material, index);
      if (use) rest.use = use;
      if (isMaterialExcerpt(material)) rest.truncated = true;
      if (rest.kind === "image" && rest.image && !link.holdsImage(rest.image)) return { ...rest, expired: true };
      const name = rest.method && labels?.get(methodKey(rest.method));
      return rest.method && name ? { ...rest, title: name, method: { ...rest.method, name } } : rest;
    }),
    phase: view?.phase ?? "unknown", turns, activity: withLateAnswers(presentActivity(stepWords?.(activity) ?? activity, view ? isTerminalOrReconcilingAgentPhase(view.phase) : false, round.materials), round.run_id, late),
    ...(view?.pictures ? { pictures: view.pictures } : {}), ...(round.made?.length ? { made: round.made.map(madeView) } : {}), awaiting_input: view?.awaiting_input ?? [],
    ...(view?.usage ? { usage: view.usage } : {}), ...roundModel(view), ...(view?.stop_reason ? { stop_reason: stopInWords(view, view.frozen?.budget?.max_turns) } : {}),
    ...(view?.stop_reason_code ? { stop_reason_code: view.stop_reason_code } : {}), ...(view?.stop_category === "no-progress" ? { stuck: true as const } : {}),
    ...(view?.retry_wait ? { retry_wait: { ...view.retry_wait } } : {}), ended_at: view?.ended_at ?? null,
    ...(view && round.executor !== "plugin" ? { skills: roundSkillPicks(round, view).map(item => ({
      ...item, name: labels?.get(methodKey({ kind: "skill", ref: item.ref })) ?? item.name,
    })) } : {}) };
}

/**
 * The Skills one round used (SKL-11): those the person named for it (its materials, as stored), then those the round read of its own
 * choice. A method that was only offered is not a pick. A named one is listed once, as named.
 */
export function roundSkillPicks(round: Pick<StoredRound, "materials">, view: Pick<AgentRunView, "skill_reads">): SkillPick[] {
  const picks = new Map<string, SkillPick>(round.materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill"
    ? [[skillSelectionKey(item.method.ref), { ref: item.method.ref, name: (item.method as { name?: string }).name ?? item.title, picked: "named" as const }] as const] : []));
  for (const read of view.skill_reads ?? []) {
    const key = skillSelectionKey(read.ref);
    if (!picks.has(key)) picks.set(key, { ...read, picked: "auto" });
  }
  return [...picks.values()];
}

/** Render a historical opening in the viewer's locale without changing the stored task or re-reading a caption. */
function openingText(round: StoredRound): string {
  const event = round.opening;
  switch (event?.kind) {
    case "page": return pageEventText(event.event);
    case "scheduled": return readWorkbenchRef(scheduledMessage({ label: event.label, text: round.text }));
    case "report": return event.tasks.map(task => [readWorkbenchRef(reportedTask(task)), task.detail].filter(Boolean).join("\n")).join("\n");
    case "handback": return event.results.map(from => readWorkbenchRef(assistantWords("workbench.assistant-notice.result", { from, title: event.title }))).join("\n");
    case "folder-answer": return "";
    case "parked-answer": return readWorkbenchText("workbench.assistant-parked-answer.resume");
    case "subtask-update": return readWorkbenchText("workbench.assistant-notice.subtask-update");
    case "reask": return readWorkbenchText("workbench.agent-question-card.ask-again");
    default: return round.text;
  }
}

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

/** The fields `T` may leave out. */
type OptionalOf<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? K : never }[keyof T];

/**
 * A work as the person sees it: the `AssistantWork` contract's fields, each taken by name from what is stored. Whatever
 * else a stored body holds (the host's own bookkeeping, or a key an older version wrote) never reaches the view.
 * Both halves name every field the contract has, so a field the contract gains and this leaves out does not compile.
 */
export function workView(work: StoredWork, state: AssistantWorkState, delegated_by: AssistantWork["delegated_by"]): AssistantWork {
  let origin = work.origin;
  if (origin && work.report) origin = { ...origin, title: readWorkbenchText("workbench.assistant-notice.report-origin") };
  else if (origin && work.delegated_by) {
    const { origin_character, title } = work.delegated_by;
    const source = readWorkbenchText("workbench.assistant.delegation-origin", undefined, textArgs({ title }));
    origin = { ...origin, title: origin_character ? `${origin_character.title} · ${source}` : source };
  }
  const view: AssistantWork = {
    work_id: work.work_id, executor: work.executor, revision: work.revision, title: work.title, scope: work.scope, origin, state,
    session_id: work.session_id, draft: work.draft, draft_revision: work.draft_revision, created_at: work.created_at, updated_at: work.updated_at, archived: work.archived,
  };
  const optional: { [K in OptionalOf<AssistantWork>]-?: AssistantWork[K] | undefined } = {
    pending_control: pendingAssistantControl(work, state),
    held_drafts: work.held_drafts, reply_target: work.reply_target, scope_title: work.scope_title, delegated_by, terminal_hidden: work.terminal_hidden,
    character: undefined, character_selection_required: undefined, ...characterSelectionView(work.character, work.executor),
    work_item_id: work.work_item_id, serves: work.serves, line_event: work.line_event, arrangement: work.arrangement,
  };
  // An optional field is in the view only when the work has it.
  for (const key of Object.keys(optional) as Array<keyof typeof optional>) if (optional[key] !== undefined) Object.assign(view, { [key]: optional[key] });
  return view;
}

/** The model a round really ran on, from the run's own frozen start and switch (specs/visual-ui-experience VUX-11); none without a run. */
export function roundModel(run: AgentRunView | undefined): Pick<AssistantRound, "model"> {
  if (!run?.frozen?.model_id) return {};
  const { model_id, model_context } = run.frozen, now = run.model_switch?.now;
  return { model: { model_id, ...(now && now !== model_id ? { now } : {}), ...(model_context ? { window_tokens: model_context.window_tokens } : {}) } };
}

type WorkViewLinks = {
  reads: Pick<AssistantWorkReads, "named" | "assistantPart" | "executorPart" | "publicWork" | "stateShown" | "roundObjects" | "workObjectPage">;
  dispatcher: Pick<AssistantDispatch, "carried" | "settleUnsent" | "asksEachStep">;
  continuations: Pick<AssistantContinuations, "state">;
  delegations: Pick<AssistantDelegations, "parts" | "dispatches">;
  sdkSubtasks: Pick<AssistantSdkSubtasks, "list">;
  followUps: Pick<AssistantFollowUps<StoredWork>, "shown">;
  jobs: Pick<AssistantJobs, "views">;
  memory: Pick<AssistantMemoryBridge, "memoryCandidates" | "memoryTrail" | "remembering">;
  usage: Pick<AssistantUsageStats, "forWork">;
  offers: Pick<AssistantOffers, "sweep">;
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
    // One work, whoever ran each round: the Assistant's own session, and the executor's session it carries or handed to.
    const assistant = work.session_id ? await link.reads.assistantPart(work, undefined, stream?.capture) : null;
    const carried = await link.dispatcher.carried(work).catch(() => null);
    const plugin = carried ? await link.reads.executorPart(work, carried) : null;
    // History spans handovers. Only the current executor receives a withdrawal.
    const queue = (work.executor.kind === "plugin" ? plugin : assistant)?.queued_inputs;
    const rounds = link.dispatcher.settleUnsent(work, [...(assistant?.rounds ?? []), ...(plugin?.rounds ?? [])].sort((a, b) => a.started_at.localeCompare(b.started_at)));
    const latest = rounds.at(-1);
    const problem = await assistantSessionLifecycleProblem(ports, work) ?? assistant?.problem ?? plugin?.problem;
    const phase = plugin?.starting ? "starting" : latest && latest.phase !== "unknown" ? latest.phase : latest ? null : undefined;
    const state = plugin?.unreadable && work.executor.kind === "plugin" ? "unreadable"
      : await link.continuations.state(work, stateOf(phase, Boolean(assistant?.recovery || plugin?.recovery)));
    const shown: StoredWork = work.executor.kind === "plugin" && plugin?.mode ? { ...work, executor: { ...work.executor, mode: plugin.mode } } : work;
    // Its task board: the sub-tasks it handed out, each as its own work.
    const delegated = (await link.delegations.parts(work)).map(part => {
      const { executor, character } = store.get(actorId, part.work_id), by = executor.kind === "plugin" ? { title: executor.title, plugin: true as const } : character && { title: character.title };
      return by ? { ...part, by } : part;
    });
    const sdk_subtasks = work.session_id ? await readChildList(link.sdkSubtasks, work.work_id) : undefined;
    const mayAsk = sdk_subtasks && "children" in sdk_subtasks && sdk_subtasks.children.some(child =>
      !child.queued && (child.state === "running" || child.state === "reconcile-required"));
    if (latest?.phase === "completed" && (mayAsk || state === "waiting-input" || delegated.some(child => child.state === "waiting-input" || child.state === "needs-check"))) {
      const questions = await link.delegations.dispatches.returns.questions(conversationOf(work));
      if (questions.length) latest.awaiting_input = [...latest.awaiting_input, ...questions];
    }
    if (sdk_subtasks && "children" in sdk_subtasks) {
      for (const round of rounds) round.activity = assistantChildActivity(round, sdk_subtasks.children);
    }
    const scheduled = link.followUps.shown(work.work_id);
    const unsettled = store.unsettled(actorId, work.work_id, true).map(({ action: _action, failure, ...view }) =>
      failure ? { ...view, detail: readWorkbenchRef(failure) } : view);
    const jobs = await link.jobs.views(work);
    const undoable = store.undos(actorId, work.work_id).map(({ work_id: _work, action: _action, reference, input: _input, told: _told, failure, ...view }) =>
      ({ ...view, capability_id: reference.capability_id, ...(failure ? { detail: readWorkbenchRef(failure) } : {}) }));
    const memory_candidates = await link.memory.memoryCandidates(work.work_id).catch(() => null);
    const { changes: memory_changes } = await link.memory.memoryTrail(work, rounds, assistant?.memory ?? new Map()).catch(() => ({ changes: [] as AssistantMemoryChange[] }));
    const usage = work.executor.kind === "plugin" ? null : await link.usage.forWork(work).catch(() => null);
    const sweepFailed = await swept;
    if (sweepFailed) throw sweepFailed.error;
    const page = stream?.objects ? { items: stream.objects.objects, next_cursor: stream.objects.objects_next_cursor } : await link.reads.workObjectPage(work, {});
    const objects = { items: [...page.items, ...await link.reads.roundObjects(work, rounds, page.items)], next_cursor: page.next_cursor };
    // Use the same lifetime receipt as archive, including after a reload or a grant in another window.
    // An unreadable receipt cannot prove the ending, so keep the work view readable (needs-check).
    const owner = !work.archived && work.executor.kind === "assistant" && !work.reply_target && !work.delegated_by?.taken_back_at
      ? (work.session_id ? await ports.host() : await ports.hostForDraftPermissions?.()) : undefined;
    const ending = owner && assistantWorkEnding(owner, work), grant = await ending?.read().catch(() => null);
    // Archived after a stop, it still says that the person stopped it, and no longer goes on by a word of theirs.
    const closed = grant?.lifecycle === "ended" && (grant.ended_reason === "archived" || grant.ended_reason === "stopped" && !work.delegated_by && !await ending!.mayResume().catch(() => true));
    const terminal = ports.terminals?.view(work), remembering = link.memory.remembering(work), ask_each_step = await link.dispatcher.asksEachStep(work);
    return { ...(terminal ? { terminal } : {}), ...(ask_each_step === undefined ? {} : { ask_each_step }), ...(remembering ? { remembering } : {}), ...(closed ? { archived_permission_ended: true } : {}),
      ...(assistant?.withdrawn_reviews ? { withdrawn_reviews: assistant.withdrawn_reviews } : {}),
      ...(assistant?.unsettled_writes || plugin?.unsettled_writes ? { unsettled_writes: [...assistant?.unsettled_writes ?? [], ...plugin?.unsettled_writes ?? []] } : {}),
      ...(shown.handoff ? { handoff: shown.handoff.facts,
        ...(shown.handoff.checks.length ? { handoff_checks: await handoffChecks(shown, await ports.host()) } : {}),
        ...(shown.handoff.facts.some(item => item.kind === "approval") ? { handoff_source: shown.handoff.source } : {}) } : {}), work: link.reads.publicWork(shown, await link.reads.stateShown(work, state)), ...(sdk_subtasks ? { sdk_subtasks } : {}), rounds, ...(assistant?.earlier_rounds ? { earlier_rounds: assistant.earlier_rounds } : {}), reviews: [...(assistant?.reviews ?? []), ...(plugin?.reviews ?? [])],
      cards: store.cards(work.work_id).map(card => cardView(card)), objects: [...objects.items], ...(objects.next_cursor ? { objects_next_cursor: objects.next_cursor } : {}), ...(delegated.length ? { delegated } : {}),
      ...(scheduled.length ? { scheduled } : {}), ...(unsettled.length ? { unsettled } : {}), ...(jobs.length ? { jobs } : {}), ...(undoable.length ? { undoable } : {}), ...(memory_candidates === null || memory_candidates.length ? { memory_candidates } : {}), ...(memory_changes.length ? { memory_changes } : {}),
      ...(usage?.rounds ? { usage } : {}), ...(problem ? { problem } : {}),
      ...(queue ? { queued_inputs: queue } : {}) };
  }

export const readChildList = (source: Pick<AssistantSdkSubtasks, "list">, workId: string) =>
  source.list(workId).then(children => ({ children }), error => ({ error: assistantFailureWords(error) }));
