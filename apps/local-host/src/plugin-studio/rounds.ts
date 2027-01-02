import { isExactAction, actionReferenceOf, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { characterIdOf, type CharacterChoiceRef, type CharacterRoleCatalog, type PluginCharacterRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { type ActionCallContext, ActionError, type ActionReference, type ExactActionReference, errorCode, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { waitingRounds } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { roleDisplayKeys } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentActionClient, type AgentFrozenCharacter, type AgentRunControl, type AgentSessionOwner, type AgentSessionRef, agentRoundOver, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentAnswerControl } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { assertActionInput, currentCallId, newCallId } from "@molis-ai/molis-work-kernel";
import {
  builderManifest, PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_MEMBER_AGENT, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROMPTS, PLUGIN_STUDIO_PROVIDER_ID, PLUGIN_STUDIO_ROLE_ID, PLUGIN_STUDIO_STANDARDS,
  STUDIO_LEAD, STUDIO_MEMBERS, type StudioAgentPort, type StudioCall, type StudioDraftWork, studioDraftInstallId, studioErrors, studioMember, type StudioMember, type StudioRound, type StudioSandboxRef,
  type StudioSpeaker, studioStandardsText,
} from "@molis-ai/molis-work-plugin-studio";
import { type AgentHost, type AgentRoundCalls, type AgentStartAuthority, type DispatchConversation, type DispatchSlots, goOn, mayGoOnAlone, PluginDispatches, PROLOGUE_RUNTIME_ID, roundDoneKey, sessionSubagentExecution, withParts } from "@molis-ai/molis-work-service-agent-host";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import { endRounds } from "@molis-ai/molis-work-service-assistant";
import { readConversationAttachment } from "@molis-ai/molis-work-service-materials";
import { systemSkillPacks } from "../agent-definitions/host-methods.js";
import { homePrompts } from "../agent-definitions/instructions.js";
import { type AgentContinuationStarts, roundRoleSkills } from "../agent-continuation-starts.js";
import type { HostActionClient } from "../local-host-project-line.js";
import { tellPart } from "../notifications/person-notices.js";
import { modelRoundLocale, replyLanguage } from "../product-home.js";
import { platformSurfaceText } from "../ui-text-provider.js";
import { studioAttachmentOwner } from "./attachments.js";
import { isWebLocale } from "../web-locale.js";

/** What the Studio's rounds need of the Host they run in. */
export interface PluginStudioAgentPorts {
  readonly homeDirectory: string;
  readonly agentHost: AgentHost;
  /** Starts the Agent runtime when it has not started yet. */
  ready(): Promise<void>;
  homeActionClient(): HostActionClient;
  lifecycle(): string;
  /** The Home's one budget of what runs at once, and the person's limits on what a part is handed. */
  readonly hands: { slots(): DispatchSlots; limits(): { materials: number; followUps: number } };
  readonly continuations: Pick<AgentContinuationStarts, "serve">;
  /** Brings up again the helpers of an owner that waited for their turn (`plugin-subagent-recovery.ts`). `authorize`: for the round of that session. */
  recoverHelpers(owner: AgentSessionOwner & { readonly signal: AbortSignal; assertActive(): void }, authorize: (session_id: string) => Promise<AgentStartAuthority>): void;
  /** A member's part is over: what its conversation kept running (its sandbox) goes. */
  memberOver(sandbox: StudioSandboxRef): Promise<void>;
}

/** One draft whose team may work now: bound by a message or by going on with it, never by starting the Home (S-studio-sandbox-contained). */
interface Bound {
  readonly draft: StudioDraftWork;
  readonly owner: AgentSessionOwner;
  /** Aborted first when the draft is deleted: from then on nothing of its team may do anything. */
  readonly revoked: AbortController;
  /** Aborted last: its hand-outs and continuations are served no more. */
  readonly over: AbortController;
  dispatches?: PluginDispatches;
  session_id: string | null;
  /** The language of the person's latest message, which the team answers in. */
  locale: string | null;
  /** The latest message itself: what the team works on now is for it. */
  said: string | null;
  /** What the Studio does once that work is done. */
  finished?: (() => void) | undefined;
  /** The end of the last round before it, by the key it is told by, and what was to be done then: that end can be told once the next work has begun. */
  earlier?: { readonly key: string; readonly finished: (() => void) | undefined } | undefined;
  /** The latest round a message of the person's began. */
  theirs?: string;
  /** While above zero nobody of the team may do anything: the draft's folder is being swapped (`whileStill`). */
  still: number;
  /** Members whose end is being waited for, by their conversation. */
  readonly watched: Map<string, () => void>;
}

/** A round of a draft: whose it is, what opened it, and whether it may change the requirement list. */
interface Opened { readonly member?: { readonly role: StudioMember; readonly session_id: string }; readonly words?: string; readonly mayEditRequirements?: boolean; readonly person?: boolean; readonly request_id?: string; readonly call?: StudioCall }

const failing = repeatingFailure("plugin-studio", "dispatch_failed"), clearing = repeatingFailure("plugin-studio", "member_sandbox_not_cleared");
/** What the Studio's conversations belong to: a platform Agent of the personal space. */
const STUDIO = { project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: PLUGIN_STUDIO_AGENT_OWNER };
const closed = () => new ActionError("actions.host_closed", "Studio agent host closed", { text_key: "common.error.unavailable" });
const gone = (build_uuid: string) => studioErrors.draft_missing("The draft was deleted", { key: "workbench.plugin-studio.error.draft-missing" }, { build_uuid });
const refOf = ({ role_id }: StudioMember): PluginCharacterRef => ({ kind: "plugin", plugin_id: PLUGIN_STUDIO_AGENT_OWNER, role_id });
const memberOf = (part: Pick<DispatchConversation, "role">): StudioMember | undefined => STUDIO_MEMBERS.find(member => characterIdOf(refOf(member)) === part.role?.character_id);
const OVER: ReadonlySet<string> = new Set(["completed", "failed", "stopped", "cancelled"]);
const SKILL_READS: ReadonlySet<string> = new Set([skillCatalogActions.readBodies, skillCatalogActions.readResource].map(action => action.capability_id));

const REQUIRED_STUDIO_HANDBOOK_SKILLS: readonly string[] = [...new Set([
  ...STUDIO_LEAD.skills,
  ...STUDIO_MEMBERS.flatMap(member => member.skills),
])];

/** The development handbook comes with the unique system skill pack that supplies every Studio role chapter. */
let found: ReadonlyMap<string, SkillRef> | undefined;
function chapters(names: readonly string[]): SkillRef[] {
  if (!found) {
    const matches = systemSkillPacks().filter(({ manifest }) => {
      const ids = new Set((manifest.methods ?? []).map(({ skill_id }) => skill_id));
      return REQUIRED_STUDIO_HANDBOOK_SKILLS.every(skill => ids.has(skill));
    });
    if (matches.length !== 1) {
      throw new Error(
        matches.length === 0
          ? "Missing Studio handbook system skill pack"
          : `Ambiguous Studio handbook system skill packs (${matches.length} matched)`,
      );
    }
    const pack = matches[0]!;
    found = new Map((pack.manifest.methods ?? []).map(({ skill_id }) => [skill_id, { source: { kind: "plugin" as const, plugin_id: pack.manifest.plugin_uuid }, skill_id }] as const));
  }
  return names.map(name => {
    const ref = found!.get(name);
    if (!ref) throw new Error(`Missing Studio handbook chapter skill: ${name}`);
    return ref;
  });
}

export const studioHandbookChapters = chapters;

/** A member's name as the person reads it: the Studio's own words. */
function memberTitle({ role_id, name }: StudioMember, locale: string | null): string {
  const reader = platformSurfaceText(builderManifest);
  if (!reader) return name;
  const key = roleDisplayKeys(reader.textOwner.prefix, role_id).name;
  const said = (locale ? reader.pack(locale)?.messages[key] : undefined) ?? reader.pack(reader.default)?.messages[key];
  return typeof said === "string" ? said : name;
}

/**
 * The Studio's conversations on the Home's Agent Host. The platform's own hand-outs, waits and continuations carry them; what is the
 * Studio's is who the members are, that each draft stands alone, and that nothing of a draft runs until the person comes back to it.
 */
export class PluginStudioRounds implements StudioAgentPort {
  readonly #bound = new Map<string, Bound>();
  /** The round a Studio action is being called in, for as long as the call runs. A session somebody names says nothing. */
  readonly #speaking = new AsyncLocalStorage<StudioSpeaker | undefined>();

  constructor(private readonly ports: PluginStudioAgentPorts) {}

  async send(round: StudioRound) {
    await this.ports.ready();
    const bound = this.#bind(round.draft, round.session_id);
    bound.locale = round.locale;
    // Said while a round of theirs is on, it goes to that round, which takes it up after the step it is at. A round the team went on with by
    // itself may not touch the requirements, and files come only with a start: that round ends, and the message begins the next.
    const { on: running, latest } = round.session_id ? await this.#roundsOf(round.session_id) : {}, on = round.person ? running : undefined;
    if (on && on.run_id === bound.theirs && !round.files.length) { if (await this.#tell(on, round)) { bound.said = round.task; bound.finished = round.finished; return on; } }
    else if (on) {
      round.signal?.throwIfAborted();
      await round.beforeEffect?.();
      await this.#endRound(on);
    }
    const authority = this.#authority(bound, { words: round.task, mayEditRequirements: true, person: round.person, ...(round.request_id ? { request_id: round.request_id } : {}), call: round });
    const session = await this.#session(bound, authority);
    const said = authority.original_input && { input_id: authority.original_input.input_id, text: round.task, written_by: "person" as const, occurred_at: authority.original_input.occurred_at };
    const { ref } = await this.ports.agentHost.start(PROLOGUE_RUNTIME_ID, { ...this.#request(bound, session, round.task), ...filesOf(round.files), ...(said ? { original_input: said } : {}) }, authority);
    bound.said = round.task;
    bound.theirs = ref.run_id;
    // What is to happen at the end goes by who asked for the work last, from here on: a message that starts nothing leaves it as it was.
    bound.earlier = latest === undefined ? undefined : { key: roundDoneKey(latest), finished: bound.finished };
    bound.finished = round.finished;
    return { session_id: session.session_id, run_id: ref.run_id };
  }

  async resume(draft: StudioDraftWork, session_id: string, call: StudioCall) {
    await this.ports.ready();
    const adapter = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID), session = { runtime_id: PROLOGUE_RUNTIME_ID, session_id };
    const existing = this.#bound.get(draft.build_uuid);
    const assertLive = () => { if (existing) this.#assertActive(existing); else if (this.ports.lifecycle() !== "running") throw closed(); };
    assertLive();
    const handouts = adapter.collaboration?.boards?.handouts;
    await handouts?.load(session_id);
    // Recover cleanly interrupted sandbox turns (no unknown operations, no parked question) before binding dispatches so a hard-killed draft never deadlocks.
    let view = await adapter.readSession(session);
    if (view.recovery && await this.#recoverInterrupted(adapter, session, call, assertLive)) view = await adapter.readSession(session);
    for (const { part_id } of handouts?.of(session_id) ?? []) {
      const part = { runtime_id: PROLOGUE_RUNTIME_ID, session_id: part_id };
      const partView = await adapter.readSession(part).catch(() => null);
      if (partView?.recovery) await this.#recoverInterrupted(adapter, part, call, assertLive);
    }
    const bound = this.#bind(draft, session_id);
    bound.locale = call.locale;
    if (call.finished) bound.finished = call.finished;
    const { latest_run: last, recovery } = view;
    // One still under way, or one that finished, goes on by itself as far as anything of it is left; an outcome nobody knows is the person's to check.
    if (recovery || !last || !isTerminalAgentPhase(last.phase) || last.phase === "completed") return { session_id, run_id: null };
    // It works on the message that opened it: the round that was cut off may have been one the team went on with, so resuming never unlocks requirements.save.
    const words = handouts?.session(session_id)?.rounds.filter(({ given }) => given).at(-1)?.given?.text ?? last.original_input?.text;
    if (!words) return { session_id, run_id: null };
    bound.said ??= words;
    bound.finished = call.finished;
    const { ref } = await this.ports.agentHost.start(PROLOGUE_RUNTIME_ID, { ...this.#request(bound, session, words), continued_from: last.ref, resume: "from-stop" },
      this.#authority(bound, { words, mayEditRequirements: false, call }));
    return { session_id, run_id: ref.run_id };
  }

  /** Closes interrupted runs in a Studio sandbox session that have no blockers, no parked question and no unknown operations. */
  async #recoverInterrupted(adapter: ReturnType<AgentHost["adapter"]>, session: AgentSessionRef, call: StudioCall, assertLive: () => void): Promise<boolean> {
    if (!adapter.recovery) return false;
    let recovered = false;
    const seen = new Set<string>();
    for (;;) {
      call.signal?.throwIfAborted();
      assertLive();
      const report = await adapter.recovery.inspect(session);
      if (report.blockers.length) return recovered;
      const next = report.runs.find(run => !seen.has(run.run_id) && !run.live && run.can_close && !run.can_answer
        && !run.blockers.length && !run.operations.some(op => op.outcome === "unknown"));
      if (!next) return recovered;
      seen.add(next.run_id);
      call.signal?.throwIfAborted();
      await call.beforeEffect?.();
      assertLive();
      await adapter.recovery.close(session, next.run_id, next.version);
      recovered = true;
    }
  }

  async read(session_id: string) {
    await this.ports.ready();
    return this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID).readSession({ runtime_id: PROLOGUE_RUNTIME_ID, session_id });
  }

  /** The latest round of a conversation, and `on` while it is not over. */
  async #roundsOf(session_id: string): Promise<{ readonly latest?: string; readonly on?: { session_id: string; run_id: string } }> {
    const { latest_run, recovery } = await this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID).readSession({ runtime_id: PROLOGUE_RUNTIME_ID, session_id });
    if (!latest_run) return {};
    const { run_id } = latest_run.ref;
    return { latest: run_id, ...(!recovery && !agentRoundOver(latest_run) ? { on: { session_id, run_id } } : {}) };
  }

  /** Stops a round and waits until it is over. */
  async #endRound(run: { session_id: string; run_id: string }): Promise<void> {
    const adapter = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID);
    const over = new Promise<void>(resolve => {
      const stop = adapter.observe(run, view => { if (agentRoundOver(view)) { queueMicrotask(() => stop()); resolve(); } });
    });
    await adapter.control(run, { kind: "stop" });
    await over;
  }

  /** False when the round ended before it could take the words: they begin the next one then. */
  async #tell(run: { session_id: string; run_id: string }, { task, request_id, beforeEffect, signal }: StudioRound): Promise<boolean> {
    const { inputs } = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID);
    if (!inputs) return false;
    signal?.throwIfAborted();
    await beforeEffect?.();
    try { await inputs.send(run, { text: task, require_running: true, ...(request_id ? { key: request_id } : {}) }, () => { signal?.throwIfAborted(); }); return true; }
    catch (error) { if (errorCode(error) === "agent.message_closed") return false; throw error; }
  }

  async round(run: { session_id: string; run_id: string }) {
    await this.ports.ready();
    return this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID).read(run);
  }

  carries(build_uuid: string): boolean { return this.#bound.has(build_uuid); }

  async stoppedBetween(session_id: string) {
    await this.ports.ready();
    const handouts = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID).collaboration?.boards?.handouts;
    await handouts?.load(session_id);
    return handouts?.session(session_id)?.rounds.at(-1)?.given_up !== undefined;
  }

  async waits(build_uuid: string, session_id: string) {
    await this.ports.ready();
    const { agentHost } = this.ports, bound = this.#bound.get(build_uuid);
    const view = (await agentHost.adapter(PROLOGUE_RUNTIME_ID).collaboration?.read(STUDIO.project_id, session_id))?.find(one => one.session_id === session_id);
    // What a member asks that is the person's is known where the parts are handed out; a draft nobody has come back to has none at work.
    return view ? await (bound && agentHost.dispatches(bound.owner))?.seen(view) ?? view : null;
  }

  async stopWork(build_uuid: string, session_id: string, { beforeEffect, signal }: Pick<StudioCall, "beforeEffect" | "signal">, run_id?: string) {
    const { agentHost } = this.ports, bound = this.#bound.get(build_uuid), waiting = waitingRounds(await this.waits(build_uuid, session_id) ?? undefined);
    // The team may have begun another turn since they saw the one they stop.
    const turns = run_id === undefined ? [] : [run_id, (await this.#roundsOf(session_id)).on?.run_id ?? run_id];
    // A step that was handed out waits from then on, so whoever is at work for an earlier turn than the one that is on is among them.
    const rounds = [...new Set([...turns, ...waiting])];
    signal?.throwIfAborted();
    await beforeEffect?.();
    if (!rounds.length) return;
    // What they stopped is not done, however far it came.
    if (bound) bound.finished = undefined;
    // Its members with it: ending its own turn or its wait alone would leave them at work, and nobody would see it.
    await endRounds(agentHost.adapter(PROLOGUE_RUNTIME_ID), { project_id: STUDIO.project_id, session_id, actor_id: LOCAL_PERSON_ACTOR_ID }, rounds.map(run_id => ({ runtime_id: PROLOGUE_RUNTIME_ID, session_id, run_id })), bound && agentHost.dispatches(bound.owner));
  }

  async answerMember(draft: StudioDraftWork, session_id: string, subagent_id: string, answer: AgentAnswerControl, call: StudioCall) {
    const asked = (await this.waits(draft.build_uuid, session_id))?.asks?.find(one => one.subagent_id === subagent_id && one.question.pending_id === answer.pending_id);
    if (!asked) return false;
    const { agentHost } = this.ports, adapter = agentHost.adapter(PROLOGUE_RUNTIME_ID), bound = this.#bind(draft, session_id), handedOut = agentHost.dispatches(bound.owner);
    const parts = handedOut && withParts(adapter.subagents, adapter, handedOut);
    if (!parts?.command) return false;
    const authority = this.#authority(bound, { call });
    const [session, parent] = await Promise.all([adapter.readSession({ runtime_id: PROLOGUE_RUNTIME_ID, session_id: asked.parent_run.session_id }), adapter.read(asked.parent_run)]);
    const { pending_revision = asked.question.pending_revision, ...said } = answer;
    if (pending_revision === undefined) return false;
    const result = await parts.command(asked.parent_run, subagent_id, { ...said, pending_revision, request_id: call.call_id ?? newCallId(), child_run: asked.child_run },
      { actor_id: LOCAL_PERSON_ACTOR_ID, by_person: true, execution: sessionSubagentExecution(agentHost, authority, session, parent) });
    return result.state !== "not-applied";
  }

  async takeUp(draft: StudioDraftWork, { session_id, run_id }: { session_id: string; run_id: string }, pending_id: string, call: StudioCall) {
    await this.ports.ready();
    const bound = this.#bind(draft, session_id), scene = this.ports.agentHost.dispatches(bound.owner);
    // The Home was closed while it asked, and what was to be done at the end of this work went with it.
    if (call.finished) bound.finished = call.finished;
    if (!scene) throw studioErrors.agent_unavailable("Runtime keeps no answers", { key: "common.error.unavailable" });
    await scene.takeUp(await scene.own(session_id), run_id, pending_id, this.#authority(bound, { call }));
  }

  async control(run: { session_id: string; run_id: string }, control: AgentRunControl, call: Pick<StudioCall, "beforeEffect" | "signal"> = {}) {
    await this.ports.ready();
    const adapter = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID);
    // The same guards as the Agent Host's own run control (`agent.run.control`): the caller's check right before the runtime acts, and a
    // model switch only on a runtime that can make it under the original call's authority.
    if (control.kind === "switch-model" && !adapter.withEffect) throw studioErrors.agent_unavailable("Runtime cannot switch models under the original call authority", { key: "workbench.agent-host.error.switch-unavailable" });
    call.signal?.throwIfAborted();
    await call.beforeEffect?.();
    if (this.ports.lifecycle() !== "running") throw closed();
    if (control.kind === "switch-model" && call.beforeEffect) {
      await adapter.withEffect!({ beforeEffect: call.beforeEffect, assert_current: () => { call.signal?.throwIfAborted(); } }, () => adapter.control(run, control));
    } else {
      try { await adapter.control(run, control); }
      catch (error) {
        // An interrupted round left after a crash or parked across a restart has no live execution to stop: close it through recovery when safe.
        if ((control.kind !== "stop" && control.kind !== "cancel") || !adapter.recovery) throw error;
        const session = { runtime_id: PROLOGUE_RUNTIME_ID, session_id: run.session_id };
        const report = await adapter.recovery.inspect(session).catch(() => undefined);
        const cut = report && !report.blockers.length
          ? report.runs.find(entry => entry.run_id === run.run_id && !entry.live && entry.can_close && !entry.blockers.length && !entry.operations.some(op => op.outcome === "unknown"))
          : undefined;
        if (!cut) throw error;
        call.signal?.throwIfAborted();
        await call.beforeEffect?.();
        if (this.ports.lifecycle() !== "running") throw closed();
        await adapter.recovery.close(session, run.run_id, cut.version);
      }
    }
  }

  speaker(): StudioSpeaker | undefined { return this.#speaking.getStore(); }

  async setGoal(session_id: string, description: string): Promise<void> {
    const { conversation } = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID);
    if (!conversation) throw studioErrors.agent_unavailable("Runtime keeps no conversation goals", { key: "common.error.unavailable" });
    await conversation.setGoal({ runtime_id: PROLOGUE_RUNTIME_ID, session_id }, { description }, PLUGIN_STUDIO_AGENT.conversation!.done);
  }

  lastSaid(buildUuid: string): string | null { return this.#bound.get(buildUuid)?.said ?? null; }

  async whileStill<T>(buildUuid: string, sessionId: string | null, work: () => Promise<T>): Promise<T> {
    const bound = this.#bound.get(buildUuid), session = sessionId ?? bound?.session_id;
    // Unbound, nothing of the draft runs by itself (`resume`).
    if (!bound || !session) return work();
    bound.still++;
    try {
      const adapter = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID), handouts = adapter.collaboration?.boards?.handouts;
      await handouts?.load(session);
      // From here on none of them starts another round or passes another check; what is under way is stopped and waited for.
      await Promise.all([session, ...(handouts?.of(session) ?? []).map(({ part_id }) => part_id)].map(async session_id => {
        const { latest_run } = await adapter.readSession({ runtime_id: PROLOGUE_RUNTIME_ID, session_id });
        if (latest_run && !agentRoundOver(latest_run)) await this.#endRound(latest_run.ref);
      }));
      bound.said = null;
      return await work();
    } finally { bound.still--; }
  }

  async end(buildUuid: string, sessionId: string | null): Promise<void> {
    const bound = this.#bound.get(buildUuid), session = sessionId ?? bound?.session_id;
    const told: string[] = session ? [session] : [];
    bound?.revoked.abort();
    this.#bound.delete(buildUuid);
    for (const off of bound?.watched.values() ?? []) off();
    try {
      if (!session) return;
      await this.ports.ready();
      const adapter = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID), handouts = adapter.collaboration?.boards?.handouts;
      // Archiving ends a conversation first: its round stops and its unfinished work is cancelled. The one that hands work out goes first,
      // so what is read after it is all there is.
      const away = async (session_id: string) => {
        const ref = { runtime_id: PROLOGUE_RUNTIME_ID, session_id };
        if (adapter.sessionLifecycle) { await adapter.sessionLifecycle.archive(ref); return; }
        const { latest_run } = await adapter.readSession(ref);
        if (latest_run) await adapter.control(latest_run.ref, { kind: "cancel" }).catch(() => undefined);
      };
      await away(session);
      await handouts?.load(session);
      for (const { part_id } of handouts?.of(session) ?? []) { told.push(part_id); await away(part_id).catch(error => { failing.failed(part_id, error); }); }
    } finally {
      bound?.over.abort();
      // Nobody is asked anything about a draft that is gone.
      for (const id of told) tellPart(this.ports.homeDirectory, STUDIO, { ...(id === session ? { id } : {}), title: "" }, { id, title: "" }, null);
    }
  }

  /** A draft's folder is still one its team works in: what a command, a helper or a wait of theirs that goes on is held to (`hostConditionChecks`). */
  holdFolder(directory: string) {
    const bound = [...this.#bound.values()].find(({ draft }) => draft.directory === directory);
    if (!bound) return undefined;
    const assertCurrent = () => {
      this.#assertActive(bound);
      if (realpathSync.native(directory) !== directory) throw gone(bound.draft.build_uuid);
    };
    try { assertCurrent(); } catch { return undefined; }
    return { identity: bound.owner.install_id, assertCurrent, beforeEffect: async () => { assertCurrent(); } };
  }

  /** Asked inside the Home's transactions as well, so it reads no table: deleting a draft ends its work first (`end`). */
  #assertActive({ draft, revoked, still }: Pick<Bound, "draft" | "revoked" | "still">): void {
    if (this.ports.lifecycle() !== "running") throw closed();
    if (revoked.signal.aborted) throw gone(draft.build_uuid);
    if (still > 0) throw new ActionError("actions.cancelled", "The draft is being put back to an earlier build", { text_key: "common.error.cancelled" });
  }

  /** From here on what the draft's team has waiting goes on by itself. Asked again, it is the same one. */
  #bind(draft: StudioDraftWork, session_id: string | null): Bound {
    const known = this.#bound.get(draft.build_uuid);
    if (known) { known.session_id ??= session_id; return known; }
    const { agentHost, hands, continuations, homeDirectory } = this.ports;
    const owner = { ...STUDIO, install_id: studioDraftInstallId(draft.build_uuid), actor_id: LOCAL_PERSON_ACTOR_ID };
    const bound: Bound = { draft, owner, revoked: new AbortController(), over: new AbortController(), session_id, locale: null, said: null, still: 0, watched: new Map() };
    this.#bound.set(draft.build_uuid, bound);
    // A runtime that keeps no task graph has nothing to hand out on: the creation assistant works alone there.
    if (!agentHost.adapter(PROLOGUE_RUNTIME_ID).collaboration?.boards) return bound;
    const assertActive = () => { this.#assertActive(bound); };
    const dispatches = bound.dispatches = new PluginDispatches(agentHost, { owner, slots: hands.slots(), limits: () => hands.limits(), decides: true, members: true, failures: failing, assertActive, assertMayStart: assertActive,
      authorize: async part => this.#authority(bound, part ? this.#asMember(bound, part) : {}),
      chosenFor: part => { const role = memberOf(part); return role && preferencesOf(draft, role.role_id); },
      onward: (_round, start) => start(),
      // Of the draft's own conversation the person is told what waits for their word; how a turn of it ended its page shows.
      changed: () => {}, passed: () => {}, tell: (of, part, news) => {
        if (of.id === part.id && news?.what === "done") (news.key === bound.earlier?.key ? bound.earlier.finished : bound.finished)?.();
        tellPart(homeDirectory, owner, of, part, of.id !== part.id || news?.what === "held" ? news : null);
      } }, bound.over.signal);
    agentHost.bindDispatches(owner, dispatches, bound.over.signal);
    const withdraw = continuations.serve(owner, async request => mayGoOnAlone(request, PLUGIN_STUDIO_AGENT)
      ?? await dispatches.goOn(request) ?? goOn(agentHost, request, owner, this.#authority(bound, {})));
    bound.over.signal.addEventListener("abort", withdraw, { once: true });
    // Helpers that were still waiting for their turn when the Home closed come up again with the draft, each under the round that called it.
    this.ports.recoverHelpers({ ...owner, signal: bound.over.signal, assertActive }, async session => {
      const part = await dispatches.carries(session) ? dispatches.dispatches.scene.conversation(session) : undefined;
      return this.#authority(bound, part ? this.#asMember(bound, part) : {});
    });
    return bound;
  }

  async #session(bound: Bound, authority: AgentStartAuthority): Promise<AgentSessionRef> {
    if (bound.session_id) return { runtime_id: PROLOGUE_RUNTIME_ID, session_id: bound.session_id };
    const session = await this.ports.agentHost.createSession(PROLOGUE_RUNTIME_ID, { ...bound.owner, title: bound.draft.title, role_id: PLUGIN_STUDIO_ROLE_ID }, authority);
    bound.session_id = session.session_id;
    return session;
  }

  #request({ draft, owner }: Bound, session: AgentSessionRef, task: string) {
    return { ...owner, session, role_id: PLUGIN_STUDIO_ROLE_ID, directory: { canonical_path: draft.directory, realpath_verified: true }, task, session_title: draft.title, session_item: draft.build_uuid,
      action_gateway: true as const, ...preferencesOf(draft, PLUGIN_STUDIO_ROLE_ID) };
  }

  /** A round of a member's part, whose sandbox goes once that part is over. */
  #asMember(bound: Bound, part: DispatchConversation): Opened {
    const role = memberOf(part), boards = this.ports.agentHost.adapter(PROLOGUE_RUNTIME_ID).collaboration?.boards;
    if (!role) return {};
    if (part.handed_on && boards && bound.dispatches && !bound.watched.has(part.id)) {
      const scene = bound.dispatches.dispatches.scene;
      const look = async () => {
        if (!OVER.has(await scene.state(scene.conversation(part.id) ?? part)) || !bound.watched.has(part.id)) return;
        await this.ports.memberOver({ build_uuid: bound.draft.build_uuid, conversation: part.id });
        off();
        clearing.worked(part.id);
      };
      const looked = () => { void look().catch(error => { clearing.failed(part.id, error); }); };
      const stop = boards.watch(part.handed_on, looked), off = () => { stop(); bound.watched.delete(part.id); };
      bound.watched.set(part.id, off);
    }
    return { member: { role, session_id: part.id } };
  }

  #authority(bound: Bound, opened: Opened): AgentStartAuthority {
    const { homeDirectory, hands } = this.ports, { draft, owner, revoked } = bound, { call } = opened, role = opened.member?.role;
    const said = call?.locale ?? bound.locale, locale = said && isWebLocale(said) ? said : modelRoundLocale(homeDirectory), call_id = call?.call_id ?? currentCallId() ?? newCallId();
    const assertCurrent = () => { call?.signal?.throwIfAborted(); this.#assertActive(bound); };
    const skills = chapters((role ?? STUDIO_LEAD).skills), prompts = homePrompts(homeDirectory);
    const snapshot = (ref: CharacterChoiceRef): AgentFrozenCharacter => {
      const member = ref.kind === "plugin" && ref.plugin_id === PLUGIN_STUDIO_AGENT_OWNER ? studioMember(ref.role_id) : undefined;
      if (!member) throw studioErrors.agent_unavailable("Not a member of the Studio", { key: "common.error.character-removed" });
      const declared = PLUGIN_STUDIO_PROMPTS.find(prompt => prompt.prompt_id === member.prompt_id)!;
      return { ref: refOf(member), title: memberTitle(member, locale), character_id: characterIdOf(refOf(member)), project_id: owner.project_id, owner_actor_id: owner.actor_id, saved_at: new Date().toISOString(),
        instructions: prompts.inForce(PLUGIN_STUDIO_AGENT_OWNER, declared.prompt_id, declared).body, host_tools: [...member.host_tools], skills: chapters(member.skills) };
    };
    return {
      call_id, reply_language: replyLanguage(locale), manifest: role ? PLUGIN_STUDIO_MEMBER_AGENT : { ...PLUGIN_STUDIO_AGENT, roles: PLUGIN_STUDIO_AGENT.roles.map(one => one.role_id === PLUGIN_STUDIO_ROLE_ID ? { ...one, skills } : one) }, prompts: PLUGIN_STUDIO_PROMPTS,
      base_settings: { declaration: PLUGIN_STUDIO_STANDARDS, body: studioStandardsText(draft.settings(role?.role_id ?? PLUGIN_STUDIO_ROLE_ID)) },
      authorizedDirectories: [draft.directory],
      // The draft's folder is its team's to write in: what they write there is not asked about one file at a time.
      directories: { revision: draft.build_uuid, default: { workspace_id: draft.build_uuid, canonical_path: draft.directory },
        folders: [{ workspace_id: draft.build_uuid, canonical_path: draft.directory, access: "read_write" }], instructions_trusted: false },
      // The pictures a round brings are the draft's own attachments, read by the platform.
      attachmentImage: async ref => (await readConversationAttachment(homeDirectory, studioAttachmentOwner(draft.build_uuid), ref, { as: "image" })).image!,
      startedBy: opened.person ? "person" : "job", revocationSignal: revoked.signal,
      ...(opened.person && opened.words !== undefined ? { original_input: { input_id: opened.request_id ?? call_id, text: opened.words, written_by: "person", occurred_at: new Date().toISOString(), install_id: owner.install_id } } : {}),
      sessionInstallation: { generation: "platform", childSlot: async (session, subject, grant) => {
        const reservation = sha256Json([subject, session, grant.version]);
        return hands.slots().slot(session, reservation, () => { this.#assertActive(bound); grant.assertCurrent(); }, null);
      } },
      // The original call's checks, run again right before the round is handed to the runtime: a cancelled or revoked send starts nothing.
      beforeStart: async () => { assertCurrent(); await call?.beforeEffect?.(); assertCurrent(); },
      assertBeforeStart: assertCurrent,
      assertBeforeDispatch: () => { this.#assertActive(bound); },
      // Its own actions are all it works with; the person's plugins and roles are no part of a draft.
      space: () => ({ in_use: [], can_be_added: [] }),
      roles: (): CharacterRoleCatalog => ({ in_project: false, originals: [], members: [], defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" },
        plugin_roles: STUDIO_MEMBERS.map(member => ({ ref: refOf(member), title: memberTitle(member, locale), purpose: member.purpose, plugin_title: builderManifest.name, state: "active", availability: { available: true }, host_tools: [...member.host_tools] })) }),
      resolveCharacter: snapshot, readCharacter: ref => snapshot(ref as CharacterChoiceRef),
      roleSkills: roundRoleSkills({ client: this.ports.homeActionClient(), plugin: { ...this.#context(call_id, locale), permissions: [SKILLS_READ_PERMISSION] }, named: [], consumer: "agent" }),
      actions: async (runtimeId, round = {}) => {
        const { member } = opened, mayEditRequirements = opened.mayEditRequirements === true && !member && opened.words !== undefined;
        const speaker = bound.session_id === null ? undefined
          : { build_uuid: draft.build_uuid, session_id: bound.session_id, member: member ? { role_id: member.role.role_id, session_id: member.session_id } : null,
            words: mayEditRequirements ? opened.words! : null, theirs: opened.person === true, mayEditRequirements };
        return this.#actions(bound, speaker, (role ?? STUDIO_LEAD).actions, skills, this.#context(call_id, locale, runtimeId, round.session), round);
      },
    };
  }

  #context(call_id: string, locale: string, runtimeId = PROLOGUE_RUNTIME_ID, session?: AgentSessionRef): ActionCallContext {
    return { actor_id: `agent:${runtimeId}`, call_id, project_id: null, audience: "agent", principal: { kind: "system" }, permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale,
      ...(session ? { runtime_session_id: session.session_id, audit_actor_id: `agent:${runtimeId}:${session.session_id}` } : {}) };
  }

  /**
   * What a round may call: the Studio's actions its role names, each on this draft alone, and the development Skills the role works by. None
   * is asked about: they reach the draft, its build and its sandbox, and nothing else of the person's (S-studio-sandbox-contained).
   */
  #actions(bound: Bound, speaker: StudioSpeaker | undefined, named: readonly string[], skills: readonly SkillRef[], context: ActionCallContext, { validate, skillRound }: AgentRoundCalls): AgentActionClient {
    const client = this.ports.homeActionClient(), { build_uuid } = bound.draft, { done, materials_action } = PLUGIN_STUDIO_AGENT.conversation!;
    let auto_chars: number | undefined;
    const studio = (reference: ActionReference) => reference.provider_id === PLUGIN_STUDIO_PROVIDER_ID && named.includes(reference.capability_id);
    const skill = (reference: ActionReference) => reference.provider_id === SKILLS_PROVIDER_ID && SKILL_READS.has(reference.capability_id);
    // The Agent Host's own look at what the round could take up by itself. The round is told its role's chapters and is offered no list.
    const lists = (reference: ActionReference) => reference.provider_id === SKILLS_PROVIDER_ID && reference.capability_id === skillCatalogActions.list.capability_id;
    const chapter = ({ source, skill_id }: SkillRef) => skills.some(one => one.skill_id === skill_id && one.source.plugin_id === source.plugin_id);
    // What the Agent Host asks for the round itself names the plugin as provider; the Studio's actions are offered by the platform's one for it.
    const own = (reference: ActionReference) => reference.provider_id === PLUGIN_STUDIO_AGENT_OWNER && (reference.capability_id === done?.done_action || reference.capability_id === materials_action);
    const calling = (reference: ActionReference, signal?: AbortSignal): ActionCallContext => ({ ...context, ...(signal ? { signal } : {}),
      ...(skill(reference) || lists(reference) ? { permissions: [...PLUGIN_STUDIO_PERMISSIONS, SKILLS_READ_PERMISSION], skill_round: { ...structuredClone(skillRound ?? { consumer: "agent", named: [] }), assembled: structuredClone([...skills]), ...(auto_chars === undefined ? {} : { auto_chars }) } } : {}) });
    const current = async () => { await validate?.(); this.#assertActive(bound); };
    const discoverOne = async (reference: ActionReference) => {
      await current();
      if (!studio(reference) && !skill(reference)) return undefined;
      return client.discoverOne ? client.discoverOne(calling(reference), reference) : (await client.discover(calling(reference))).find(view => isExactAction(view, reference));
    };
    const permitted = async (reference: ActionReference, input: unknown) => {
      if (!studio(reference) && !skill(reference) && !lists(reference) && !own(reference)) throw new ActionError("actions.missing", "Action not available to this Studio round", { kind: "not_found", text_key: "common.error.not-found" });
      // Its shape first: a call that names no draft at all is shown what the action takes, not told that its draft is missing.
      const view = await discoverOne(reference);
      if (view) assertActionInput(view.action.input_schema, input);
      if (studio(reference) && (input as { build_uuid?: unknown } | null | undefined)?.build_uuid !== build_uuid) {
        throw new ActionError("plugin_builder.draft_missing", "Studio round cannot access another draft", { kind: "not_found", text_key: "workbench.plugin-studio.error.round-draft" });
      }
      if (skill(reference)) {
        const { refs, ref } = input as { refs?: readonly SkillRef[]; ref?: SkillRef };
        if (![...refs ?? [], ...ref ? [ref] : []].every(chapter)) throw new ActionError("actions.forbidden", "A Studio round reads the Skills of its own role and no other", { kind: "forbidden", text_key: "common.error.forbidden" });
      }
      await current();
    };
    return {
      budgetSkills: chars => { auto_chars = chars; },
      discover: async () => { await current(); return (await client.discover(calling({ capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID }))).filter(view => studio(actionReferenceOf(view)) || skill(actionReferenceOf(view))); },
      discoverOne,
      check: permitted,
      direct: view => studio(actionReferenceOf(view)),
      // A draft is its team's to work in, and its page has nothing to confirm on: a member that asked for a confirmation would wait for good.
      confirms: false,
      invoke: async (reference: ExactActionReference, input, signal) => {
        await permitted(reference, input);
        const call = () => client.invoke(calling(reference, signal), own(reference) ? { ...reference, provider_id: PLUGIN_STUDIO_PROVIDER_ID } : reference, input);
        const answer = await this.#speaking.run(speaker, call);
        return lists(reference) ? { ...answer as object, skills: (answer as { skills: readonly { ref: SkillRef }[] }).skills.filter(({ ref }) => chapter(ref)) } : answer;
      },
    };
  }
}

/**
 * A document goes along as its words, whole while there is room in one call and else for the round to read as it needs; a picture goes as
 * itself, and a model that takes none is refused where the round starts.
 */
const filesOf = (files: StudioRound["files"]) => {
  let room = AGENT_TEXT_MATERIAL_CHARS;
  const words = files.flatMap(({ attachment: { ref, title }, text }) => {
    if (text === undefined) return [];
    const fits = text.length <= room;
    if (fits) room -= text.length;
    return [{ material_id: ref.subject.id, title, text, ...(fits ? {} : { read_by_range: true as const }) }];
  });
  const pictures = files.filter(({ attachment }) => attachment.kind === "image").map(({ attachment: { ref, title, media_type } }) => ({ material_id: ref.subject.id, title, attachment: ref, media_type }));
  return { ...(words.length ? { text_materials: words } : {}), ...(pictures.length ? { image_materials: pictures } : {}) };
};

/** The model, effort and turns the person chose for a role in Advanced Settings; what they left open is as the round that hands out works. */
function preferencesOf(draft: StudioDraftWork, role_id: string) {
  const { model, reasoning_effort, max_turns } = draft.settings(role_id).agent;
  return { ...(max_turns ? { budget: { max_turns } } : {}), ...(model ? { model_selection: { ...model } } : {}), ...(reasoning_effort ? { reasoning_effort } : {}) };
}

/** The Studio's rounds in each running Host, once its Agent service is up. */
const studioRounds = new WeakMap<object, PluginStudioRounds>();
export function registerPluginStudioRounds(host: object, rounds: PluginStudioRounds): () => void {
  studioRounds.set(host, rounds);
  return () => { if (studioRounds.get(host) === rounds) studioRounds.delete(host); };
}
export const pluginStudioRoundsFor = (host: object): PluginStudioRounds | undefined => studioRounds.get(host);
