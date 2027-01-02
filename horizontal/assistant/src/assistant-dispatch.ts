import { randomUUID } from "node:crypto";
import { requireSynchronous, type ActionView, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isTerminalOrReconcilingAgentPhase, type AgentActionStep, type AgentRunView, type AgentStepOutcome } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantContextSnapshot, type AssistantMaterial, type AssistantRound, type AssistantSendResult, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";
import type { AgentHost, AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import { changeIdentity } from "./change-undos.js";
import { WorkExecutor, type ExecutorControl } from "./work-executor.js";
import type { ExecutorHanded } from "./assistant-executor.js";
import { ASSISTANT_DELEGATED_ROLE_ID, ASSISTANT_ROLE_ID, assistantRoleOf } from "./assistant-agent.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantDelegations } from "./assistant-delegation.js";
import { dispatchAssistantRound, dispatchToExecutor } from "./assistant-dispatch-rounds.js";
import { assistantErrors, assistantFailure, savedFailure } from "./assistant-errors.js";
import type { MethodHandoff } from "./assistant-external-sessions.js";
import { asksEach, chosenAt, onlyRead } from "./assistant-hosted.js";
import type { SendIntent } from "./assistant-inputs.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import type { AssistantNotices } from "./assistant-notices.js";
import { doubtfulStep } from "./assistant-present.js";
import type { AssistantRoundMaterials } from "./assistant-round-materials.js";
import { assertSendCurrent, conversationOf, givenWith, ownerOf, RUNTIME, sessionRef, type AssistantServicePorts, type AssistantHostParts } from "./assistant-service-shared.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";

export { reportTurn } from "./assistant-dispatch-rounds.js";

export type AssistantDispatchLinks = Pick<AssistantHostParts, "replyLanguage"> & Pick<AssistantWorkReads, "summary"> & Pick<AssistantRoundMaterials, "roundMaterials"> & Pick<AssistantMemoryBridge, "memoryForRound" | "keepRemembering"> & Pick<AssistantNotices, "notice"> & { continuations: Pick<AssistantContinuations, "waiting" | "heard" | "waits" | "watch" | "withdraw">; delegations: Pick<AssistantDelegations, "dispatches" | "slots" | "parentOf"> };

/**
 * Who runs a work's rounds and how one starts: the Assistant's own round, or, for a part another plugin took, one in that
 * plugin's session, with what was really sent and what a stopped round left running. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantDispatch {
  constructor(private readonly store: Pick<AssistantStore, "addRound" | "preferences" | "get" | "permissionTransitions" | "markTold" | "relations" | "rounds" | "saveUnsettled" | "unsettled" | "update" | "workChanged">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly starting: Map<string, string>, private readonly chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>, private readonly link: AssistantDispatchLinks) {}

  // An executor can expose a run to session.read before run.start tells us its ID.
  // Keep reads live, but don't publish its assembled task as the person's own words.
  private readonly startingRuns = new Set<{ work: string; session: string; previous?: string }>();

  startingAt(work: string, session: string, runs: readonly AgentRunView[]): number {
    let boundary = runs.length;
    for (const call of this.startingRuns) {
      if (call.work !== work || call.session !== session) continue;
      const before = runs.findIndex(run => run.ref.run_id === call.previous);
      boundary = Math.min(boundary, before + 1);
    }
    return boundary;
  }

  /** The plugin that took this part, found again in the project's directory as the person; refused, not replaced, when it is not there. `needs`: what of it is used, all of it unless said. */
  async executorOf(work: Pick<StoredWork, "project_ref" | "executor">, dispatch?: ExecutorHanded & { control?: ExecutorControl }, needs?: Parameters<typeof WorkExecutor.bind>[3]): Promise<WorkExecutor> {
    if (!this.ports.personActions) throw assistantErrors.unsupported("No executor action client", { key: "common.error.invalid" });
    const id = work.executor.kind === "plugin" && work.executor.plugin_id;
    if (!id) throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
    const handed = dispatch?.original || dispatch?.relayed || dispatch?.skills?.length || dispatch?.pageInstruction || dispatch?.roles || dispatch?.tells || dispatch?.pieces_of_work?.length || dispatch?.given || dispatch?.own_words !== undefined
      ? { original: dispatch.original, own_words: dispatch.own_words, relayed: dispatch.relayed, skills: dispatch.skills, pageInstruction: dispatch.pageInstruction, roles: dispatch.roles, tells: dispatch.tells, pieces_of_work: dispatch.pieces_of_work, given: dispatch.given } : undefined;
    return WorkExecutor.bind(await this.ports.personActions(work, dispatch ? "dispatch" : undefined, handed, id), id, dispatch?.control, needs);
  }

  /**
   * 「每步先问我」 and 「完成条件」 of a work, as its conversation has them. One left out: the work has none of it (a plugin's or a comment's
   * work; for the latter a part of another work and an archived one too), or its conversation cannot be read now.
   */
  async chosen(work: StoredWork): Promise<Pick<AssistantWorkView, "ask_each_step" | "done_when">> {
    if (work.executor.kind === "plugin" || work.reply_target) return {};
    const state = work.session_id ? await (await this.ports.host()).adapter(RUNTIME).conversation?.read(sessionRef(work)).catch(() => undefined) : undefined;
    const asks = !work.session_id || work.ask_each_step ? Boolean(work.ask_each_step) : state && state.step_pause_mode === "ask_before_next_step";
    const done_when = work.done_when ?? (work.session_id ? state && (state.goal?.with_open_steps ? state.goal.description : "") : "");
    return { ...(asks === undefined ? {} : { ask_each_step: asks }), ...(done_when === undefined || work.delegated_by || work.archived ? {} : { done_when }) };
  }

  // Per-work serialization for session creation and session-backed flags (`done_when`, `ask_each_step`) so concurrent updates never overwrite live session state with stale pre-session values.
  private readonly flagQueue = new Map<string, Promise<unknown>>();

  private serializedFlags<T>(workId: string, run: () => Promise<T>): Promise<T> {
    const prev = this.flagQueue.get(workId) ?? Promise.resolve();
    const next = prev.then(run);
    const tracked = next.then(() => undefined, () => undefined);
    void tracked.then(() => { if (this.flagQueue.get(workId) === tracked) this.flagQueue.delete(workId); });
    this.flagQueue.set(workId, tracked);
    return next;
  }

  /** What the person wrote as done, kept as they typed it; nothing left of it takes it away. */
  async setDoneWhen(workId: string, doneWhen: unknown): Promise<void> {
    if (typeof doneWhen !== "string") throw assistantErrors.invalid("What counts as done requires text", { key: "common.error.invalid" });
    const description = doneWhen.trim();
    return this.serializedFlags(workId, async () => {
      const work = this.store.get(this.actorId, workId);
      if (work.executor.kind === "plugin" || work.reply_target || work.delegated_by || work.archived) throw assistantErrors.invalid("This work keeps no completion criteria", { key: "common.error.invalid" });
      if (work.session_id) {
        const conversation = (await this.ports.host()).adapter(RUNTIME).conversation!, ref = sessionRef(work);
        if (description) await conversation.setGoal(ref, { description, with_open_steps: true });
        else if ((await conversation.read(ref)).goal?.with_open_steps) await conversation.closeGoal(ref);
      }
      const current = this.store.get(this.actorId, workId);
      this.store.update(this.actorId, workId, null, { done_when: description && !current.session_id ? description : undefined }, false);
    });
  }

  async setAskEachStep(workId: string, on: unknown): Promise<void> {
    if (typeof on !== "boolean") throw assistantErrors.invalid("The step switch requires a boolean", { key: "common.error.invalid" });
    return this.serializedFlags(workId, async () => {
      const work = this.store.get(this.actorId, workId);
      if (work.executor.kind === "plugin" || work.reply_target) throw assistantErrors.invalid("Plugin controls its own steps", { key: "workbench.assistant.error.plugin-steps" });
      if (work.session_id) await (await this.ports.host()).adapter(RUNTIME).conversation!.setStepPause(sessionRef(work), on ? "ask_before_next_step" : "auto");
      const current = this.store.get(this.actorId, workId);
      this.store.update(this.actorId, workId, null, { ask_each_step: on && !current.session_id ? true : undefined }, false);
    });
  }

  /** A part another plugin took: its round starts or continues in that plugin's own session. */
  executorDispatch(work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, intent?: SendIntent, beforeStart?: () => Promise<void>, assertBeforeStart?: () => void, handoff?: MethodHandoff): Promise<AssistantSendResult> {
    return dispatchToExecutor({
      store: this.store, ports: this.ports, actorId: this.actorId, now: this.now,
      startingRuns: this.startingRuns,
      executorOf: (...args) => this.executorOf(...args),
      result: (...args) => this.result(...args),
    }, work, text, materials, context, writtenBy, stillCurrent, intent, beforeStart, assertBeforeStart, handoff);
  }

  /** An accepted delegation needs a session for its board assignment even while all execution slots are busy. */
  async prepareDelegation(work: StoredWork, current: () => void): Promise<StoredWork> {
    const host = await this.ports.host(), authority = await this.ports.authority(work, { source: "host" });
    current();
    return this.openSession(host, work, authority, ASSISTANT_DELEGATED_ROLE_ID, latest => {
      current();
      return !latest.archived && latest.executor.kind === "assistant" && !latest.delegated_by?.taken_back_at && ownerOf(latest) === ownerOf(work);
    });
  }

  private async openSession(host: AgentHost, work: StoredWork, authority: AgentStartAuthority, role: string, stillHeld: (current: StoredWork) => boolean) {
    const session = await host.createSession(RUNTIME, { project_id: ownerOf(work), plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID,
      actor_id: this.actorId, title: work.title, role_id: role }, authority);
    // The session exists once created (the runtime keeps no way to take one back): recording it on the work is a fact that already
    // happened, so a send refused while it was being made leaves a session the next send uses, not one nobody holds. Only while the
    // work is still where and whose it was: a work moved to another project or taken back meanwhile is not
    // given a session made for the old one (the next send would carry it there, and the later checks compare the work with itself).
    // That rare case is refused below and leaves the empty session behind.
    return this.serializedFlags(work.work_id, async () => {
      const current = this.store.get(this.actorId, work.work_id);
      if (!stillHeld(current)) throw assistantErrors.stale("Session owner changed", { key: "workbench.assistant.error.work-changed" });
      if (current.session_id) return current;
      let opened = this.store.update(this.actorId, work.work_id, null, { session_id: session.session_id });
      // Flush any pre-session flags onto the newly created session inside the same serialized turn so a concurrent toggle never races with stale store slots.
      if (opened.ask_each_step) {
        await host.adapter(RUNTIME).conversation!.setStepPause(sessionRef(opened), "ask_before_next_step");
        opened = this.store.update(this.actorId, work.work_id, null, { ask_each_step: undefined }, false);
      }
      const latest = this.store.get(this.actorId, work.work_id);
      if (latest.done_when && !latest.delegated_by && !latest.archived) {
        await host.adapter(RUNTIME).conversation!.setGoal(sessionRef(latest), { description: latest.done_when, with_open_steps: true });
        opened = this.store.update(this.actorId, work.work_id, null, { done_when: undefined }, false);
      }
      return opened;
    });
  }

  async dispatch(work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean, beforeStart?: () => Promise<void>, assertBeforeStart?: () => void, intent?: SendIntent, sourceHandoff?: MethodHandoff): Promise<AssistantSendResult> {
    this.store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
    let accepted = false;
    const handoff: MethodHandoff = { assertCurrent: () => { if (!accepted) sourceHandoff?.assertCurrent(); }, accepted: runId => { if (!accepted) { accepted = true; sourceHandoff?.accepted(runId); } } };
    const replyLocale = intent?.reply_locale ?? this.ports.lastLocale?.();
    if (work.executor.kind === "plugin") {
      const send = () => this.executorDispatch(work, text, materials, context, writtenBy, stillCurrent, intent, beforeStart, assertBeforeStart, handoff);
      // A part another plugin took stands on its step whoever starts its round: what the person says to it themselves gets one of its own.
      const part = conversationOf(work), current = () => { requireSynchronous(assertBeforeStart?.(), "Final authority check must be synchronous"); assertSendCurrent(stillCurrent); };
      const execute = () => this.link.delegations.dispatches.placeRound(part, { beforeEffect: async () => { await beforeStart?.(); current(); }, assertCurrent: current }, send, !writtenBy);
      return replyLocale ? runBackgroundWork(replyLocale, execute) : execute();
    }
    return dispatchAssistantRound({
      store: this.store, ports: this.ports, actorId: this.actorId, now: this.now,
      starting: this.starting, chosenMemory: this.chosenMemory, link: this.link,
      openSession: (...args) => this.openSession(...args),
      setAskEachStep: (...args) => this.setAskEachStep(...args),
      setDoneWhen: (...args) => this.setDoneWhen(...args),
      inFolder: (...args) => this.inFolder(...args),
      result: (...args) => this.result(...args),
    }, work, text, materials, context, writtenBy, stillCurrent, beforeStart, assertBeforeStart, intent, replyLocale, handoff);
  }

  private async result(work: StoredWork, outcome: AssistantSendResult["outcome"], runId: string, current?: () => boolean, draftCurrent?: () => boolean, quiet = false): Promise<AssistantSendResult> {
    // A round that started is seen as running from here: however soon it ends, its end is news (a new work included). A report's is not.
    if (outcome === "started" && !quiet) this.link.notice(work, "running");
    // Only this Send's unchanged draft is consumed; a later saved draft stays while the work moves to the top.
    const active = !current || current(), clear = active && draftCurrent?.();
    const updated = active ? this.store.update(this.actorId, work.work_id, null, clear ? { draft: "" } : {}) : this.store.get(this.actorId, work.work_id);
    if (outcome !== "started") this.store.workChanged(work.work_id);
    return { work: await this.link.summary(updated), outcome, run_id: runId, ...(clear ? { cleared_draft_revision: updated.draft_revision } : {}) };
  }

  /**
   * The folder a round works in when its start named none (user decisions 2026-12-23). What the person says themselves in the workbench works
   * in the default one. What the Host goes on with, by itself or because the person had it asked or done again, stays with the round it goes on
   * with: in the default folder, as the person has it set now, or in the one they chose for it, until they speak again. It is held and checked
   * anew each time; one that cannot be used now is said, never swapped for another, and may be used again by what goes on from there. A plugin
   * page's words take none (S-assistant-round-folder).
   */
  private inFolder(work: StoredWork, intent: SendIntent | undefined, writtenBy: StoredRound["written_by"]): SendIntent | undefined {
    if (intent?.report_only || assistantRoleOf(work) !== ASSISTANT_ROLE_ID || !this.ports.defaultFolder) return intent;
    // What goes on by itself from a time that came is checked in the folder that time looked in, and only read there.
    if (chosenAt(this.store, work, { host: intent?.byHost === true, goes_on_from: intent?.goes_on_from })) {
      const held = this.ports.defaultFolder(ownerOf(work), givenWith(work));
      return { ...intent, ...(held ? { folder: onlyRead(held) } : { no_folder: { default: true } }) };
    }
    const rounds = this.store.rounds(work.work_id), at = intent?.goes_on_run ? rounds.findIndex(round => round.run_id === intent.goes_on_run) : writtenBy === "host" ? rounds.length - 1 : -1;
    const from = rounds[at];
    let held = intent?.folder;
    if (!held) {
      const had = intent?.default_folder || from?.report_only ? undefined : from?.folder ?? from?.no_folder;
      if (!intent?.default_folder && !had) return intent;
      const chosen = had && !had.default && !rounds.slice(at + 1).some(round => !round.written_by) ? had : undefined;
      held = chosen ? this.ports.chosenFolder?.(ownerOf(work), chosen.workspace_id) : this.ports.defaultFolder(ownerOf(work), givenWith(work));
      if (!held) return { ...intent, no_folder: chosen ? { workspace_id: chosen.workspace_id, name: chosen.name } : { default: true } };
    }
    // What a plugin had it do is not in the person's words: until a round there starts with theirs, nothing is changed without them (S-agent-works).
    if (work.handed_by && writtenBy && !rounds.some(round => !round.written_by)) held = asksEach(held);
    // Paths said so far may be in another folder: that of the round done again, or of the last round that had one.
    const { folder } = held, before = [from?.folder, rounds.filter(round => round.folder).at(-1)?.folder].find(one => one && one.workspace_id !== folder.workspace_id);
    return { ...intent, folder: before ? { ...held, folder: { ...folder, before: before.name } } : held };
  }

  /**
   * Which changes this Host really handed to their owners, per work: the runtime reports a step as asked for, not as sent,
   * so a stop that lands in between (the checks before a call take a moment) left “not known” for something that never ran.
   */
  readonly #dispatched = new Map<string, Array<{ capability_id: string; at: number }>>();

  readonly #hostStarted = Date.now();

  noteDispatched(work: StoredWork, view: ActionView): void {
    const list = this.#dispatched.get(work.work_id) ?? [];
    list.push({ capability_id: view.capability_id, at: this.now().getTime() });
    this.#dispatched.set(work.work_id, list.slice(-200));
  }

  settleUnsent(work: StoredWork, rounds: AssistantRound[]): AssistantRound[] {
    const sent = this.#dispatched.get(work.work_id) ?? [];
    return rounds.map(round => {
      const began = Date.parse(round.started_at);
      // Only rounds this Host saw from their start: before that, what was sent is not known here.
      if (round.executor === "plugin" || !Number.isFinite(began) || began < this.#hostStarted || !["stopped", "cancelled", "failed"].includes(round.phase)) return round;
      const activity = round.activity.map(item => item.verb === "change" && item.state === "unknown" && !item.reason && item.capability_id
        && !sent.some(entry => entry.capability_id === item.capability_id && entry.at >= began) ? { ...item, state: "failed" as const, reason: "interrupted" as const } : item);
      return { ...round, activity };
    });
  }

  /** The person checked, and receipts say what became of steps that had ended without a known result: kept with each step, and the next round is told. A step nobody can name by its capability only has its answer shown, and one whose end was seen needs no other word. */
  settleSteps(work: StoredWork, run: AgentRunView, steps: readonly AgentStepOutcome[]): void {
    const kept = this.store.unsettled(this.actorId, work.work_id), ended = isTerminalOrReconcilingAgentPhase(run.phase);
    for (const { call_id, outcome } of steps) {
      const step = { run_id: run.ref.run_id, call_id }, before = kept.find(change => change.step?.run_id === step.run_id && change.step.call_id === call_id);
      const [item, twice] = run.activity.filter(one => one.call_id === call_id);
      if (outcome === "unknown" || before && before.state !== "pending" || twice || !item?.capability || item.provider_id === undefined || !before && !doubtfulStep(item, ended)) continue;
      const known = before ?? { change_id: `chg-${randomUUID()}`, work_id: work.work_id, step, action: { provider_id: item.provider_id, capability_id: item.target },
        title: `${item.capability.provider.title} · ${item.capability.title}`, started_at: item.at ?? this.now().toISOString() };
      this.store.saveUnsettled(this.actorId, { ...known, state: outcome === "not-dispatched" ? "not-run" : outcome, settled_at: this.now().toISOString() });
    }
  }

  /**
   * A change still running at its owner when its round stopped or ran out of time. Nothing is re-sent: the Host waits
   * for the owner's answer and keeps it, so the person sees what really happened and the next round is told.
   */
  trackUnsettled(work: StoredWork, view: Omit<ActionView, "availability">, call: Promise<unknown>, step?: AgentActionStep): void {
    const change = { change_id: `chg-${randomUUID()}`, work_id: work.work_id, ...(step?.run_id ? { step: { run_id: step.run_id, call_id: step.call_id } } : {}), ...changeIdentity(view), started_at: this.now().toISOString(), state: "pending" as const };
    this.store.saveUnsettled(this.actorId, change);
    void call.then(() => ({ state: "completed" as const }), (error: unknown) => {
      // Refused at its own check before any effect (the stop reached it first): it did not happen.
      if (errorCode(error) === "actions.cancelled" || isAbortError(error)) return { state: "not-run" as const };
      return { state: "failed" as const, failure: savedFailure(error), failure_code: assistantFailure(error).code };
    }).then(outcome => {
      try { this.store.saveUnsettled(this.actorId, { ...change, ...outcome, settled_at: this.now().toISOString() }); } catch { /* The store closed with the Host. */ }
    });
  }
}
