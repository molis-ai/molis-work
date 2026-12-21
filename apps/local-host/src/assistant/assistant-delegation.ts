import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { delegatedQuestion, supplyFacts } from "./assistant-delegation-questions.js";
import { assignmentAuthority, DelegationStarts, delegationRequest, WAITS_FOR_PARTS } from "./assistant-delegation-start.js";
import type { DelegationEvent } from "./assistant-inputs.js";
import { workReference } from "./assistant-service-shared.js";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { roleKey } from "./assistant-characters.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "../ui-error-words.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentReportRange } from "@molis-ai/molis-work-contracts/services/agent-host";
import { partSteps } from "./assistant-subtask-binding.js";
import { takeBackAssistantWork, type BoundExecutor } from "./assistant-work-control.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantErrors, delegationError, whenThere } from "./assistant-errors.js";
import { eventBehind } from "./assistant-line-actions.js";
import { delegatedReply, deliveryOf, handback, hangRequirements, readStanding, type DeliveryPorts, type WorkAcceptancePort } from "./assistant-delegated-delivery.js";
export type { WorkAcceptancePort } from "./assistant-delegated-delivery.js";
import { createHash, randomUUID } from "node:crypto";
import type { AgentConversationBoardPort, AgentBoardCell, AgentConversationReady } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isTerminalAgentPhase, planTextMaterial, type AgentActionReviewControl, type AgentDelegatedWork, type AgentDelegation, type AgentDelivery, type AgentRunView, type AgentRuntimeAdapter, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { assistantStateUnknown, assistantWaitsOnPerson } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantCharacter, AssistantCharacterRef, AssistantMaterial, AssistantSavedText, AssistantSubtaskBinding, AssistantWork, AssistantWorkState, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { handoffBlocked, roundLimit, savedFailure } from "./assistant-saved-text.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { identity } from "./assistant-relations.js";
import { assistantEndControl, holdAssistantWorkLifetime, inAssistantWorkEffect, stopOriginalRun } from "./assistant-work-permissions.js";
import { repeatingFailure } from "../host-log.js";
import type { AssistantStepGate } from "./assistant-step-gate.js";

const continueFailures = repeatingFailure("assistant", "hand_back_round_failed");

/**
 * How many rounds in a row a work went on in by itself since the person last wrote: the Host wrote each. A round that only reported
 * (`report_only`) neither counts nor ends the run, so reports never use up, or start again, what the work may do alone.
 */
export function roundsOnItsOwn(rounds: readonly Pick<StoredRound, "written_by" | "report_only">[]): number {
  let count = 0;
  for (let i = rounds.length - 1; i >= 0; i--) {
    const round = rounds[i]!;
    if (round.report_only) continue;
    if (round.written_by !== "host") break;
    count++;
  }
  return count;
}
const RUNTIME = "prologue";
const ENDED: readonly string[] = ["succeeded", "failed", "cancelled"];
/** A part with a step not yet ended still has something to do, or waits on the person: its delegating work waits for it. */
const open = (steps: readonly AgentBoardCell[]) => steps.filter(step => !ENDED.includes(step.state));
const followUps = (steps: readonly AgentBoardCell[]) => steps.filter(step => /\.f\d+$/.test(step.node_id)).length;
const TAKEN_BACK_NOTE = "The user withdrew this subtask back into this work: it has stopped, and outputs already produced are kept.";

/** The latest-ended step of a part's steps. */
const lastEnded = (steps: readonly AgentBoardCell[]) => steps.filter(step => step.ended_at).sort((a, b) => a.ended_at!.localeCompare(b.ended_at!)).at(-1);

/** What delegation needs from the Assistant service: its store and the round starts, state reads and checks it already has. */
export interface DelegationPorts {
  authority: import("./assistant-service-shared.js").AssistantServicePorts["authority"];
  sdkReturn?: import("./assistant-sdk-subtasks.js").AssistantSdkSubtasks["returnGuard"];
  sdkQuestions?(work: StoredWork): ReturnType<import("./assistant-sdk-subtasks.js").AssistantSdkSubtasks["questions"]>;
  sdkInform?: import("./assistant-sdk-subtasks.js").AssistantSdkSubtasks["inform"];
  sdkQueues?(): Promise<Array<{ accepted: number; recover(): void }>>;
  answer?: import("./assistant-outcomes.js").AssistantOutcomes["answer"];
  prepare(work: StoredWork, current: () => void): Promise<StoredWork>;
  /** 「每步先问我」 (PWA-156): whether the hand-back may start now, or waits for the person's yes. */
  stepGate?: Pick<AssistantStepGate, "pass">;
  store: AssistantStore;
  actorId: string;
  host(): Promise<AgentHost>;
  characters?(project: LocalHostProjectReference): Promise<CharacterRoleCatalog | null>;
  stateOf(host: AgentHost, work: StoredWork, inspectActual?: boolean): Promise<AssistantWorkState>;
  latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  /** The work's latest reply in its own words, if it gave one. */
  lastReply: DeliveryPorts["lastReply"];
  chooseCharacter(work: StoredWork, choice: AssistantCharacterRef, assertCurrent: () => void): Promise<StoredWork>;
  /** The events the work line shows to this work, read with the work's own authority; absent or refused, a sub-task cannot be hung on an event. */
  lineEvents?(work: StoredWork): Promise<ReadonlyArray<{ kind: string; id: string }>>;
  /** Requirements and acceptance for a work's own object, called as that work. Absent (or undefined for this work): sub-tasks carry no item-by-item requirements. */
  acceptance?(work: StoredWork, signal?: AbortSignal): Promise<WorkAcceptancePort | undefined>;
  /** Start (or add to) a round of this work; `host` marks words the Host wrote. `request` makes the start happen once. */
  dispatch(work: StoredWork, event: DelegationEvent, materials: AssistantMaterial[], writtenBy: "assistant" | "host", request?: string, stillCurrent?: () => boolean): Promise<unknown>;
  read(workId: string): Promise<AssistantWorkView>;
  /** Tell the person, once per key. */
  notify(work: StoredWork, text: AssistantSavedText, key: string): void;
  subtaskReports?: { read: import("./assistant-subtask-reports.js").AssistantSubtaskReports["read"]; kick(workId: string): void; attach(): void };
}

/**
 * Match one exact role ID in the current catalog. A display title never authorizes a substitution.
 */
function delegationRole(catalog: CharacterRoleCatalog | null, wanted: string, assigned?: AssistantCharacter): AssistantCharacter {
  const all = catalog ? [...catalog.members.map(item => ({ ref: { kind: "project" as const, member_id: item.role.current.member_id }, title: item.title, available: item.availability.available, character_id: item.role.current.original.character_id })),
    ...(catalog.in_project ? [] : catalog.originals.map(item => ({ ref: item.ref, title: item.title, available: item.availability.available, character_id: item.ref.character_id })))] : [];
  const matches = all.filter(item => roleKey(item.ref) === wanted);
  if (assigned && catalog && (!matches.length || matches.length === 1 && (!matches[0]!.available || matches[0]!.character_id !== assigned.character_id))) {
    throw assistantErrors.stale("Assigned role changed", { key: "workbench.assistant-board.stale" });
  }
  if (matches.length !== 1) {
    throw delegationError(matches.length ? "invalid" : "not_found", "delegateRoleMissing", "Invalid delegation role selection", { key: "workbench.assistant.error.choose-role" });
  }
  const found = matches[0]!;
  if (!found.available) throw delegationError("character_unavailable", "delegateRoleUnavailable", "Delegated role unavailable", { key: "workbench.assistant.error.delegated-role", args: { title: found.title } });
  return { ref: found.ref, title: found.title, character_id: found.character_id };
}

/**
 * A work hands independent parts to works of its own and gets their results back (specs/prologue-adoption §4.6, item 14).
 * Each work has its own task graph (§6.0k): its rounds stand on the root, each part it hands out is a step under it held
 * by the part's session, and each follow-up a step beside it named after the part (an ended step takes nothing under it).
 * A part's step ends with the round that stands on it;
 * whether a part still has something to do, how often it was followed up, and which work asked, are read from the graph.
 *
 * Hand-back (§6.0n, specs/work-line/contract-design.md §9): each time the work hands a step out, its root waits on every
 * step under it not yet ended. Each time one of them ends (the others may still be under way), the SDK hands the result
 * to the work's round still running, or the root's continuation may go on: the work then goes on by itself in one round
 * the Host writes ("子任务交回"), started under the continuation's request
 * key like any other round (its current authority and reviews). It does not go on when the person
 * stopped it (the continuation is held for them), when its round failed or stopped, or when the only news is a sub-task
 * someone stopped; its next round takes the continuation up instead. A start that is refused tells the person why and
 * is not tried again by itself until the Host starts again. A part's result reaches the work as a material of the first
 * round that starts after the part ended.
 */
export class AssistantDelegations {
  /** Hand-back rounds being prepared, by work: the person's stop withdraws one. */
  readonly #continuing = new Map<string, { withdrawn: boolean; recheck: boolean }>();
  /** Continuations whose automatic start failed here: given back, they stay for the person's round (or the next Host). */
  readonly #refused = new Set<string>();
  #listening?: (() => void) | null;
  readonly starts: DelegationStarts;
  get capacity() { return this.starts.capacity; }

  async childSlot(work: StoredWork, session: string, assertCurrent: () => void) {
    const grant = await assignmentAuthority(await this.ports.host(), work);
    const reservation = createHash("sha256").update(JSON.stringify([work.work_id, work.session_id, session, grant.version])).digest("hex");
    return this.capacity.slot(session, reservation, () => {
      assertCurrent();
      grant.assertCurrent();
      const current = this.ports.store.get(this.ports.actorId, work.work_id);
      if (current.archived || current.session_id !== work.session_id || current.executor.kind !== "assistant"
        || current.continuation_hold === "stopped" || current.delegated_by?.taken_back_at) {
        throw assistantErrors.stale("Child assignment withdrawn", { key: "workbench.assistant-board.stale" });
      }
    }, work.work_id);
  }
  constructor(private readonly ports: DelegationPorts) {
    this.starts = new DelegationStarts({ ...ports, verifyRole: async work => {
      const key = roleKey(work.character?.ref);
      if (!key) return;
      const catalog = await ports.characters?.(workReference(work));
      delegationRole(catalog ?? null, key, work.character);
    }, parent: work => this.parentOf(work), hold: (host, parent) => this.#holdParent(host, parent), graphs: host => this.#graphs(host) });
  }

  /** The delegation tools of a round of `parent`; none for a work that was itself delegated (one level deep). */
  of(parent: StoredWork): AgentDelegation | undefined {
    if (parent.delegated_by) return undefined;
    const { store, actorId } = this.ports;
    // Its graph is opened just before its first round, after these tools were given to it.
    const graphOf = () => store.get(actorId, parent.work_id).taskboard_id ?? "";
    const own = (workId: string) => {
      const work = whenThere(() => store.get(actorId, workId));
      if (!work) throw delegationError("not_found", "delegateScope", "Delegated work not found", { key: "workbench.assistant.error.delegation-missing" });
      if (!work.delegated_by || work.delegated_by.taskboard_id !== graphOf()) throw delegationError("scope", "delegateScope", "Subtask belongs to another work", { key: "workbench.assistant.error.subtask-scope" });
      return work;
    };
    const view = async (work: StoredWork, nodes: readonly AgentBoardCell[], host?: AgentHost): Promise<AgentDelegatedWork> => {
      const state = await this.ports.stateOf(host ?? await this.ports.host(), work);
      const question = state === "waiting-input" || state === "needs-check" ? await delegatedQuestion(this.ports, host ?? await this.ports.host(), parent, work) : undefined;
      const steps = partSteps(nodes, work), active = open(steps)[0], step = active ?? lastEnded(steps);
      // The run may settle during this read. The text and receipt must describe the same attempt.
      const reply = await delegatedReply(this.ports, work, step?.attempt_run);
      const results = store.relations.forWork(identity(work)).filter(row => row.relation === "result").map(row => ({ kind: row.object.kind, id: row.object.id, revision: row.object.revision }));
      const requirements = await readStanding(this.ports, work);
      return { work_id: work.work_id, title: work.title, state: !active && step && !reply ? "needs-check" : state,
        ...(reply && isTerminalAgentPhase(reply.phase) ? { result_run_id: reply.run_id } : {}),
        ...(question ? { information: question.information } : {}), ...(reply?.text ? { reply: reply.text } : {}),
        ...(results.length ? { results } : {}), follow_ups: followUps(steps), ...(requirements ? { requirements } : {}),
        ...(work.delegated_by?.taken_back_at ? { taken_back: true, note: TAKEN_BACK_NOTE } : {}) };
    };
    return {
      start: async (input, signal) => {
        // As many texts as one Send carries: more is said, never dropped.
        const { materialsPerSend: most } = store.preferences.budgets(actorId);
        if ((input.materials?.length ?? 0) > most) throw delegationError("limit", "delegateMaterials", "Too many delegated materials", { key: "workbench.assistant.error.delegation-materials", args: { limit: most } }, most);
        const partition = workReference(parent);
        const host = await this.ports.host(), assertCurrent = await this.#holdParent(host, parent, signal);
        const graphs = await this.#graphs(host), taskboard_id = graphOf();
        // A professional role, when asked for: exactly one the person can choose here now — never a stand-in.
        const role = input.character ? delegationRole(this.ports.characters ? await this.ports.characters(partition) : null, input.character) : undefined;
        await graphs.read(taskboard_id);
        assertCurrent();
        // Which event it is done for is its owner's record (the `serves` relation): only an event the line shows to this work's project.
        if (input.for_event) {
          const wanted = input.for_event;
          if (!this.ports.lineEvents) throw delegationError("unsupported", "delegateEvents", "Work timeline unavailable", { key: "workbench.assistant.error.timeline-unavailable" });
          const events = await this.ports.lineEvents(parent);
          assertCurrent();
          if (!events.some(event => event.kind === wanted.kind && event.id === wanted.id)) throw delegationError("not_found", "delegateEventMissing", "Timeline event not found or inaccessible", { key: "workbench.assistant.error.event-missing" });
        }
        // The acceptance owner records each requirement on the sub-task in its partition.
        const listed = (input.requirements ?? []).map((item, index) => ({ id: `r${index + 1}`, statement: item.statement, ...(item.expected ? { expected: item.expected } : {}), requires_person: item.requires_person === true }));
        const node_id = `p-${randomUUID().slice(0, 12)}`;
        const originCharacter = parent.character ? { character_id: parent.character.character_id, title: parent.character.title } : undefined;
        const child = store.create({ actor_id: actorId, title: input.title, scope: parent.scope.project_id, ...(parent.scope_title ? { scope_title: parent.scope_title } : {}),
          origin: { surface: "assistant", title: `${originCharacter ? `${originCharacter.title} · ` : ""}${readWorkbenchText("workbench.assistant.delegation-origin", undefined, textArgs({ title: parent.title }))}` }, project_ref: partition,
          delegated_by: { taskboard_id, node_id, instruction_run: store.rounds(parent.work_id).reverse().find(round => !round.written_by)?.run_id, title: parent.title, acceptance: input.acceptance, ...(listed.length ? { requirements: listed.length } : {}),
            ...(originCharacter ? { origin_character: originCharacter } : {}) },
          // Done for the event the round named; else, unless it is registered as an event of its own, for the event this work is (or is done for).
          ...(input.for_event ? { serves: [{ kind: input.for_event.kind, id: input.for_event.id }] } : input.track ? {} : { serves: eventBehind(parent) }),
          ...(input.track ? { line_event: true as const } : {}) });
        // The texts a part is handed go whole: the part's round splits a long one into parts.
        const materials: AssistantMaterial[] = (input.materials ?? []).map((material, index) => ({ material_id: `delegated-${index + 1}`, kind: "text",
          title: material.title, text: material.text, explicit: true, source: { surface: "assistant", title: parent.title } }));
        try {
          // Decision 107 (3C #22, resolving work-line/spec.md:639): subtasks dispatched from a Character conversation belong to
          // the project/partition work line with only a Character origin label; only an explicit `input.character` assigns a role.
          const carrier = role?.ref;
          const assigned = carrier ? await this.ports.chooseCharacter(child, carrier, assertCurrent) : child;
          // What being delegated means is the delegated role's own layer; the message is only this part's brief and its bar.
          // Written as the sub-task itself, before its first round: what it is measured against stands before it starts.
          if (listed.length) await hangRequirements(this.ports, child, listed, assertCurrent, signal);
          assertCurrent();
          await this.starts.assign(host, graphs, parent, assigned, node_id, { source: "delegation", brief: input.brief, acceptance: input.acceptance, requirements: listed }, materials, assertCurrent);
        } catch (error) {
          // A part that never started leaves no step behind on the graph.
          if (store.requests.read(actorId, delegationRequest(node_id)).state !== "not-sent") throw error;
          assertCurrent();
          if (store.get(actorId, child.work_id).delegated_by?.parent_version) {
            const check = await this.starts.guard(host, parent, child, assertCurrent);
            const step = (await graphs.read(taskboard_id)).find(node => node.node_id === node_id);
            if (step?.attempted) throw error;
            if (step?.state === "ready") await inAssistantWorkEffect(host.adapter(RUNTIME), { assertCurrent: check, beforeEffect: async () => check() },
              () => graphs.end({ taskboard_id, node_id, note: "Subtask failed to start", if_ready: true }));
            check();
          }
          assertCurrent();
          store.discard(actorId, child.work_id); throw error;
        }
        return view(store.get(actorId, child.work_id), await graphs.read(taskboard_id), host);
      },
      ...(this.ports.subtaskReports ? { readReport: (range: AgentReportRange, signal?: AbortSignal) =>
        this.ports.subtaskReports!.read(parent, range, signal) } : {}),
      // Waiting for a result must never hold the very caller that can unblock the child.
      status: async (input, signal) => {
        const host = await this.ports.host(), graphs = await this.#graphs(host), taskboard_id = graphOf();
        const works = () => store.delegatedBy(actorId, { taskboard_id }).filter(work => !input.work_ids || input.work_ids.includes(work.work_id));
        const wait = Math.min(50_000, input.wait_ms ?? 0);
        if (wait > 0 && !signal?.aborted) await new Promise<void>(resolve => {
          const selected = works(), ids = new Set(selected.map(work => work.work_id));
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer); offBoard(); offWork(); signal?.removeEventListener("abort", finish); resolve();
          };
          const inspect = async (work: StoredWork) => {
            // A person's in-flight supplement holds auto-continuation, not the active child.
            const state = await this.ports.stateOf(host, work, true);
            if (state === "queued" || state === "paused" || assistantWaitsOnPerson(state) || assistantStateUnknown(state)) finish();
          };
          const look = async (snapshot?: readonly AgentBoardCell[]) => {
            const nodes = snapshot ?? await graphs.read(taskboard_id);
            // Yield to the same hand-back as an idle parent, even if another selected child is still working.
            if (!selected.length || nodes.some(node => !node.parent && node.continuation?.state === "eligible")
              || selected.some(work => !open(partSteps(nodes, work)).length)) finish();
          };
          const offBoard = graphs.watch(taskboard_id, nodes => { void look(nodes).catch(finish); });
          const offWork = store.onChange(id => {
            if (!ids.has(id)) return;
            const work = whenThere(() => store.get(actorId, id));
            if (work) void inspect(work).catch(finish);
            else finish();
          });
          const timer = setTimeout(finish, wait);
          signal?.addEventListener("abort", finish, { once: true });
          void look().catch(finish);
          for (const work of selected) void inspect(work).catch(finish);
        });
        const nodes = await graphs.read(taskboard_id);
        return Promise.all(works().map(work => view(work, nodes, host)));
      },
      inform: async (workId, pending, facts, signal) => {
        const host = await this.ports.host();
        const assertParent = await this.#holdParent(host, parent, signal);
        if (this.ports.sdkInform && !whenThere(() => store.get(actorId, workId))) {
          return this.ports.sdkInform(parent, workId, pending, facts, assertParent);
        }
        const child = own(workId);
        return supplyFacts(this.ports, host, parent, child, pending, facts, await this.starts.guard(host, parent, child, assertParent));
      },
      follow_up: async (workId, text, signal) => {
        const child = own(workId), { taskboard_id, node_id } = child.delegated_by!;
        const host = await this.ports.host(), assertParent = await this.#holdParent(host, parent, signal), graphs = await this.#graphs(host);
        if (child.delegated_by?.taken_back_at) throw delegationError("invalid", "delegateTakenBack", "Subtask already taken back", { key: "workbench.assistant.error.taken-back" });
        if (child.archived) throw delegationError("invalid", "delegateArchived", "Subtask archived", { key: "workbench.assistant.error.subtask-archived" });
        const assertLifetime = await holdAssistantWorkLifetime(host, child);
        const assertCurrent = () => {
          assertParent(); assertLifetime?.(); store.permissionTransitions.assertWorkPermissionTransitionFree(child.work_id);
          if (own(workId).delegated_by?.taken_back_at) throw delegationError("state", "delegateTakenBack", "Subtask already taken back", { key: "workbench.assistant.error.taken-back" });
        };
        const steps = partSteps(await graphs.read(taskboard_id), child);
        if (open(steps).length || !child.session_id) throw delegationError("state", "delegateRunning", "Subtask still running", { key: "workbench.assistant.error.subtask-running" });
        const followUpLimit = store.preferences.budgets(actorId).followUps;
        if (followUps(steps) >= followUpLimit) throw delegationError("limit", "delegateFollowUps", "Delegation follow-up limit reached", { key: "workbench.assistant.error.delegation-limit", args: { limit: followUpLimit } }, followUpLimit);
        // A follow-up is a step of its own beside the part, named after it: an ended step is never reopened. The work waits for it too.
        const step = steps.length ? { taskboard_id, node_id: `${node_id}.f${followUps(steps) + 1}`, session_id: child.session_id, title: `Follow-up: ${cutHead(text.split("\n")[0]!, 60)}` }
          : { taskboard_id, node_id, session_id: child.session_id, title: child.title };
        await inAssistantWorkEffect(host.adapter(RUNTIME), { assertCurrent, beforeEffect: async () => assertCurrent() }, () => graphs.add({ ...step, wait_reason: WAITS_FOR_PARTS }));
        try { assertCurrent(); await this.starts.assign(host, graphs, parent, child, step.node_id, { source: "delegation", brief: text }, [], assertCurrent); }
        catch (error) {
          if (store.requests.read(actorId, delegationRequest(step.node_id)).state === "not-sent") {
            const check = await this.starts.guard(host, parent, child, assertCurrent);
            await inAssistantWorkEffect(host.adapter(RUNTIME), { assertCurrent: check, beforeEffect: async () => check() },
              () => graphs.end({ taskboard_id, node_id: step.node_id, note: "Follow-up failed to start", if_ready: true }));
          }
          throw error;
        }
        return view(store.get(actorId, child.work_id), await graphs.read(taskboard_id));
      },
      stop: async (workId, signal) => {
        const child = own(workId);
        const host = await this.ports.host();
        const assertCurrent = await this.#holdParent(host, parent, signal);
        if (child.pending_delegation) await this.starts.withdraw(child, assistantEndControl(store, child, { assertCurrent, beforeEffect: async () => assertCurrent() }));
        const latest = await this.ports.latestRun(host, child);
        if (latest && !isTerminalAgentPhase(latest.phase)) {
          const control = assistantEndControl(store, child, { assertCurrent, beforeEffect: async () => assertCurrent() });
          await stopOriginalRun(host.adapter(RUNTIME), latest.ref, control);
          // The stopped child loses its pending approvals even if the parent stopped during settlement.
          host.reviews.cancelPending(latest.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-review.child-stopped" });
          assertCurrent();
        }
        return view(store.get(actorId, child.work_id), await (await this.#graphs(host)).read(child.delegated_by!.taskboard_id), host);
      },
    };
  }

  /** The delivery report of a round of `work` (`assistant-delivery.ts`); none for a work that was handed no requirements. */
  delivery(work: StoredWork): AgentDelivery | undefined { return deliveryOf(this.ports, work); }

  /**
   * Start a round of `work` where it stands (`placeOn`). A step added for this round is ended again when the round does
   * not start (a later send replaced it, its Character or model was refused): left open, the part would stay "still
   * working" for its delegating work. Another round of the same session may have found the step open meanwhile and gone
   * on with it; a step a round has started on is that round's, so only one still ready is ended (`if_ready`: the graph
   * checks and ends it in one step).
   */
  async startPlaced<T>(work: StoredWork, adapter: AgentRuntimeAdapter, control: AgentActionReviewControl, start: (work: StoredWork) => Promise<T>): Promise<T> {
    const placed = await inAssistantWorkEffect(adapter, control, () => placeOn(async () => {
      const graphs = await this.#graphs(); this.#listen(graphs); return graphs;
    }, this.ports, work, control.assertCurrent));
    try { return await start(placed.work); } catch (error) {
      const added = placed.added;
      if (added) await this.#graphs().then(graphs => inAssistantWorkEffect(adapter, control,
        () => graphs.end({ ...added, note: "Round did not start", if_ready: true }))).catch(() => undefined);
      throw error;
    }
  }

  /** The work that delegated `work` (the one whose graph its step is on), if it still exists. */
  parentOf(work: StoredWork): StoredWork | undefined {
    const graph = work.delegated_by?.taskboard_id;
    return graph ? this.ports.store.list(this.ports.actorId, { archived: "any", root_taskboard_id: graph, limit: 1 })[0] : undefined;
  }

  /** A delegated work's `delegated_by` as it is shown: which work asked, found from its graph. */
  shown(work: StoredWork): AssistantWork["delegated_by"] {
    const parent = this.parentOf(work);
    if (!work.delegated_by || !parent) return undefined;
    const { title, acceptance, taken_back_at, origin_character } = work.delegated_by;
    return { work_id: parent.work_id, title, acceptance, ...(taken_back_at !== undefined ? { taken_back_at } : {}),
      ...(origin_character ? { origin_character } : {}) };
  }

  /** The sub-tasks `work` handed out, as its board lists them. */
  async parts(work: StoredWork): Promise<NonNullable<AssistantWorkView["delegated"]>> {
    const children = this.ports.store.delegatedBy(this.ports.actorId, work);
    if (!children.length) return [];
    const host = await this.ports.host(), nodes = await (await this.#graphs(host)).read(work.taskboard_id!);
    return Promise.all(children.map(async child => {
      const parts = partSteps(nodes, child);
      const steps = parts.flatMap(node => node.session_id && node.session_id === child.session_id
        ? [{ task_id: node.node_id, session_id: node.session_id }] : []);
      return { work_id: child.work_id, title: child.title, state: await this.ports.stateOf(host, child), follow_ups: followUps(parts), created_at: child.created_at,
        ...(steps.length ? { steps } : {}), ...(child.delegated_by?.taken_back_at ? { taken_back: true } : {}),
        ...(child.serves?.length ? { serves: child.serves.map(one => ({ ...one })) } : {}), ...(child.line_event ? { line_event: true as const } : {}) };
    }));
  }

  /** The person ends what of a part is not done: its round can no longer report on it (the generation moved on). */
  async #endOpen(work: StoredWork, note: string, control?: AgentActionReviewControl): Promise<void> {
    const host = await this.ports.host(), graphs = await this.#graphs(host), { taskboard_id } = work.delegated_by!;
    const steps = open(partSteps(await graphs.read(taskboard_id), work));
    if (steps.some(step => step.session_id !== work.session_id)) throw assistantErrors.stale("The original step has been reassigned", { key: "workbench.assistant-board.stale" });
    for (const step of steps) {
      const end = () => graphs.end({ taskboard_id, node_id: step.node_id, note, actor_id: this.ports.actorId });
      if (control) await inAssistantWorkEffect(host.adapter(RUNTIME), control, end);
      else await end();
    }
  }

  async #holdParent(host: AgentHost, parent: StoredWork, roundSignal?: AbortSignal): Promise<() => void> {
    const { store, actorId } = this.ports, original = store.get(actorId, parent.work_id);
    const assertLifetime = await holdAssistantWorkLifetime(host, original), control = assistantEndControl(store, original);
    const issuer = host.workDelegations?.(RUNTIME) && original.session_id ? await assignmentAuthority(host, original) : undefined;
    return () => {
      // The work can outlive the issuing round and start another in the same session.
      roundSignal?.throwIfAborted(); issuer?.assertCurrent();
      store.permissionTransitions.assertWorkPermissionTransitionFree(parent.work_id); assertLifetime?.(); control.assertCurrent();
      const current = store.get(actorId, parent.work_id);
      if (current.archived || current.executor.kind !== "assistant" || current.session_id !== parent.session_id) throw delegationError("state", "delegateEnded", "Original work ended or transferred", { key: "workbench.assistant.error.work-ended" });
    };
  }

  async #graphs(host?: AgentHost): Promise<AgentConversationBoardPort> {
    const graphs = (host ?? await this.ports.host()).adapter(RUNTIME).collaboration?.boards;
    if (!graphs) throw delegationError("unsupported", "delegateBoard", "No task graph for delegation", { key: "common.error.invalid" });
    return graphs;
  }

  /**
   * The person takes a sub-task back into the work that delegated it: it stops if still running (what it made stays
   * with it), no more follow-ups go to it, and the delegating work's next round finishes that part itself. On the graph
   * the person ends what of the part is not done (its round can no longer report on it); nothing is handed to the
   * delegating work's session, whose rounds stand on its own root (§6.0k).
   */
  takeBack(binding: AssistantSubtaskBinding, executor: BoundExecutor, caller?: AgentActionReviewControl) {
    return takeBackAssistantWork(binding, { ...this.ports, executor, endOpen: (work, control) => this.#endOpen(work, TAKEN_BACK_NOTE, control) }, caller).then(() => this.capacity.forget(binding.work_id));
  }

  /** The person closed an interrupted round of a part: what of it was not done ends as theirs, and its delegating work may go on. */
  async closed(work: StoredWork): Promise<void> {
    const parent = this.parentOf(work);
    if (!parent) return;
    await this.#endOpen(work, "The user closed the interrupted round after reviewing it");
  }

  /** The person stopped `work`: what its sub-tasks hand back waits for the person's next round; it does not go on by itself. */
  async hold(work: StoredWork, control: AgentActionReviewControl): Promise<void> {
    control.assertCurrent();
    if (work.pending_delegation) await this.starts.withdraw(work, control);
    const preparing = this.#continuing.get(work.work_id);
    if (preparing) preparing.withdrawn = true;
    if (work.taskboard_id && !work.delegated_by) {
      const taskboard_id = work.taskboard_id, host = await this.ports.host(), graphs = await this.#graphs(host);
      await inAssistantWorkEffect(host.adapter(RUNTIME), control, () => graphs.hold({ taskboard_id, note: "The user stopped this work; delegated subtask results await the user's next round" }));
    }
  }

  /**
   * A round of the work ended: a part that came back while it ran, and that the round did not take up itself, goes on now.
   * The graph says once more which roots may go on; only this work's is acted on.
   */
  async roundEnded(work: StoredWork): Promise<void> {
    if (work.delegated_by) {
      this.ports.subtaskReports?.kick(work.work_id);
      // A person may have answered before the parent took up the question's continuation.
      const parent = this.parentOf(work);
      if (parent) await this.roundEnded(parent);
      return;
    }
    if (!work.taskboard_id) return;
    const graphs = await this.#graphs();
    graphs.onReady(ready => { if (ready.taskboard_id === work.taskboard_id) void this.#continued(ready); }, work.taskboard_id)();
  }

  /** A hand-back round of the work is being prepared: a stop may withdraw it. */
  isHandingBack(parentId: string): boolean { return this.#continuing.has(parentId); }

  /** What its sub-tasks handed back since its latest round began, as a material of the round that starts now. */
  async material(work: StoredWork, checks: Array<() => void>, delivered: string[]): Promise<AgentTextMaterial[]> {
    if (work.delegated_by || !work.taskboard_id) return [];
    const host = await this.ports.host(), back = await this.#back(host, work, true);
    const native = await this.ports.sdkQuestions?.(work) ?? [];
    if (!back.length && !native.length) return [];
    for (const item of native) checks.push(item.checkMaterial);
    const returned = await Promise.all(back.map(({ child, state, question, step }) => question
      ? { result: { work_id: child.work_id, title: child.title, state, information: question.information } }
      : state === "stopped" ? { read: step.attempt_run, result: { title: child.title, state } } : handback(this.ports, child, state, step.attempt_run)));
    const results = [...returned, ...native].map(item => item.result);
    for (const item of back) {
      item.check(); checks.push(item.check);
    }
    // A needs-check placeholder is not a receipt for a sibling that settled while this round was opening.
    for (const item of returned) if ("read" in item && item.read) delivered.push(item.read);
    return [planTextMaterial({ material_id: "handed-back", title: "Delegation results", text: JSON.stringify({ source: "delegate", results }) })];
  }

  /** A missing fact is still the same Pending. Show its card here only after the parent had a turn to answer. */
  async questions(parent: StoredWork, since: string) {
    if (parent.archived || parent.delegated_by || !parent.taskboard_id || parent.executor.kind !== "assistant" || parent.continuation_hold || parent.step_gate) return [];
    const back = await this.#back(await this.ports.host(), parent, true);
    const native = await this.ports.sdkQuestions?.(parent) ?? [];
    const cards = native.filter(item => item.asked <= since).map(item => ({ ...item.pending,
      delegated_from: { work_id: parent.work_id, run_id: item.child.run_id } }));
    return [...cards, ...back.flatMap(({ child, question }) => question && question.asked <= since
      ? [{ ...question.pending, delegated_from: { work_id: child.work_id, run_id: question.run.ref.run_id } }] : [])];
  }

  async asksParent(work: StoredWork) {
    const parent = this.parentOf(work);
    return Boolean(parent && !parent.archived && await delegatedQuestion(this.ports, await this.ports.host(), parent, work));
  }

  /** The Host started: works whose parts all came back while it was away go on now (the SDK kept their continuations). */
  async attach(signal?: AbortSignal): Promise<void> {
    const graphs = await this.#graphs();
    if (signal?.aborted || this.#listening === null) return;
    // Before subscribing, recheck any cross-session hand-back interrupted between Run and board commits.
    const { store, actorId } = this.ports;
    await graphs.reconcileDelegations?.(async (board, owner, step, run) => {
      const parent = store.list(actorId, { root_taskboard_id: board, limit: 1 })[0];
      if (!parent || parent.session_id !== owner || parent.delegated_by || parent.archived) return;
      const child = store.delegatedBy(actorId, parent).find(work => work.session_id === run.session_id && partSteps([step], work).length);
      if (!child || child.continuation_hold || child.delegated_by?.taken_back_at) return;
      const caller = await this.ports.authority(child);
      return this.starts.guard(await this.ports.host(), parent, child, () => {
        signal?.throwIfAborted();
        requireSynchronous(caller.assertBeforeDispatch?.(), "Final authority check must be synchronous");
        if (store.rounds(child.work_id).at(-1)?.run_id !== run.run_id || store.get(actorId, child.work_id).continuation_hold)
          throw assistantErrors.stale("Original attempt changed", { key: "workbench.assistant-board.stale" });
      });
    });
    if (signal?.aborted || this.capacity.closed) return;
    this.#listen(graphs);
    const pending = this.ports.store.pendingDelegations(this.ports.actorId)
      .map(work => ({ accepted: Date.parse(work.pending_delegation!.accepted_at), recover: () => this.starts.recover(work) }));
    const native = await this.ports.sdkQueues?.().catch(error => { continueFailures.failed("recovery", error); return []; });
    for (const item of [...pending, ...native ?? []].sort((a, b) => a.accepted - b.accepted)) {
      if (signal?.aborted || this.capacity.closed) return;
      await item.recover();
    }
    this.ports.subtaskReports?.attach();
    for (const work of this.ports.store.list(this.ports.actorId)) {
      if (!work.delegated_by || work.pending_delegation || work.delegated_by.taken_back_at || !work.session_id || work.continuation_hold) continue;
      const observed = this.ports.store.observed.of(this.ports.actorId, work.work_id);
      if (!observed || !["completed", "failed", "stopped"].includes(observed)) this.asked(work);
    }
  }

  close(): void {
    this.capacity.detach(this.starts);
    this.#listening?.(); this.#listening = null;
    for (const preparing of this.#continuing.values()) preparing.withdrawn = true;
  }

  /** A hand-back round that could not start leaves the work waiting: said once per work graph until one of its rounds starts again. */
  #continued(ready: AgentConversationReady): Promise<void> {
    return this.#continue(ready).then(() => continueFailures.worked(ready.taskboard_id), (error: unknown) => continueFailures.failed(ready.taskboard_id, error));
  }

  #listen(graphs: AgentConversationBoardPort): void {
    // A delegation already starting when the service closed can reach this outside attach().
    if (this.#listening === null) return;
    this.#listening ??= graphs.onReady(ready => void this.#continued(ready));
  }

  /** Ask the existing board wait to continue early. Re-reading it never creates another continuation. */
  asked(work: StoredWork): void {
    void this.#asked(work).catch(error => { if (!this.capacity.closed) continueFailures.failed(work.work_id, error); });
  }

  async #asked(work: StoredWork) {
    const parent = this.parentOf(work);
    if (!parent || parent.archived || parent.continuation_hold || !parent.taskboard_id || this.capacity.closed) return;
    const host = await this.ports.host(), graphs = await this.#graphs(host);
    const question = await delegatedQuestion(this.ports, host, parent, work);
    if (!question || this.capacity.closed) return;
    const since = this.ports.store.rounds(parent.work_id).at(-1)?.started_at;
    if (!since || question.asked <= since) return;
    if (!graphs.question) return;
    const step = open(partSteps(await graphs.read(parent.taskboard_id), work)).find(step => step.session_id === work.session_id);
    if (step && !this.capacity.closed) {
      const check = await this.starts.guard(host, parent, work);
      await inAssistantWorkEffect(host.adapter(RUNTIME), { assertCurrent: check, beforeEffect: async () => check() },
        () => graphs.question!(parent.taskboard_id!, step.node_id, check));
    }
  }

  /** Completed parts and unanswered factual questions on the original steps. New turns also see outstanding questions. */
  async #back(host: AgentHost, parent: StoredWork, outstanding = false, latest?: AgentRunView) {
    const last = this.ports.store.rounds(parent.work_id).at(-1);
    const since = last?.started_at;
    if (!since) return [];
    const children = this.ports.store.delegatedBy(this.ports.actorId, parent).filter(child => !child.delegated_by?.taken_back_at);
    if (!children.length) return [];
    const nodes = await (await this.#graphs(host)).read(parent.taskboard_id!);
    const original = latest ?? await this.ports.latestRun(host, parent);
    // A child may have finished after started_at but before the parent captured its materials.
    const read = new Set(last.delivered_delegations);
    if (original?.phase === "completed" && original.ref.run_id === last.run_id)
      for (const entry of original.activity) for (const run of entry.read_delegated_runs ?? []) read.add(run);
    const items = await Promise.all(children.map(async child => {
      const steps = partSteps(nodes, child), active = open(steps), step = active[0] ?? lastEnded(steps);
      // A new step the person opened in the child is material for a later turn, never an automatic wake.
      if (!step || (!outstanding && step.node_id.startsWith(child.delegated_by!.node_id + ".r"))) return;
      // On restart the SDK hands an unfinished step back to its owner. Only the original, settled run may report.
      if (step.session_id !== child.session_id && (active.length || step.session_id !== parent.session_id || step.parent !== "work"
        || !step.attempt_run || step.settled_session !== child.session_id || step.ended_by_person
        || this.ports.store.rounds(child.work_id).at(-1)?.run_id !== step.attempt_run)) return;
      const question = active.length && !child.pending_delegation ? await delegatedQuestion(this.ports, host, parent, child) : undefined;
      if (active.length ? !question || (!outstanding && question.asked <= since) : !step.ended_at || step.ended_at <= since) return;
      if (step.attempt_run && read.has(step.attempt_run)) return;
      // A person's next turn may see that their assignment was stopped. No payload or renewed execution right crosses that boundary.
      if (step.state === "cancelled") {
        if (!outstanding || child.archived || child.continuation_hold !== "stopped") return;
        const check = () => {
          const current = this.ports.store.get(this.ports.actorId, child.work_id);
          if (current.archived || current.continuation_hold !== "stopped" || current.delegated_by?.taken_back_at
            || current.delegated_by?.taskboard_id !== parent.taskboard_id || current.session_id !== child.session_id) {
            throw assistantErrors.stale("Stopped assignment changed", { key: "workbench.assistant-board.stale" });
          }
        };
        return { child, step, question: undefined, state: "stopped" as const, check };
      }
      try {
        const check = await this.starts.guard(host, parent, child);
        const state = await this.ports.stateOf(host, child);
        check();
        return { child, step, question, state, check };
      } catch (error) {
        // A withdrawn assignment contributes nothing. Other authorized results can still be delivered.
        if (error instanceof ActionError && ["assistant.stale", "agent.delegation_ended", "agent.delegation_changed"].includes(error.code)) return;
        throw error;
      }
    }));
    return items.filter((item): item is NonNullable<typeof item> => Boolean(item));
  }

  /** Its parts are all back and its root may go on: the work goes on by itself in one round the Host writes, when it should. */
  async #continue(ready: AgentConversationReady): Promise<void> {
    if (this.#listening === null) return;
    const { store, actorId } = this.ports;
    const parent = store.list(actorId, { archived: "any", root_taskboard_id: ready.taskboard_id, limit: 1 })[0];
    if (!parent || parent.archived || parent.executor.kind === "plugin" || this.#refused.has(ready.request_key)) return;
    const current = this.#continuing.get(parent.work_id);
    if (current) { current.recheck = true; return; }
    const preparing = { withdrawn: false, recheck: false };
    this.#continuing.set(parent.work_id, preparing);
    try {
      const host = await this.ports.host(), latest = await this.ports.latestRun(host, parent);
      if (preparing.withdrawn) return;
      // Stopping the foreground reply leaves the original assignments and their return path intact.
      const replyStopped = latest && parent.stopped_reply === latest.ref.run_id && (latest.phase === "cancelled" || latest.phase === "stopped");
      if (!latest || parent.continuation_hold || (latest.phase !== "completed" && !replyStopped)) return;
      const back = await this.#back(host, parent, false, latest);
      // A cleanly parked native question can own this app wait after restart, even while a Work
      // sibling is still running. It must pass the same Pending, scope and original grant checks.
      const native = ready.native && await this.ports.sdkReturn?.(parent, ready.native);
      const parked = !back.length && !native ? (await this.ports.sdkQuestions?.(parent) ?? [])
        .filter(item => item.pending.parked && item.asked > latest.started_at) : [];
      if (!back.length && !native && !parked.length) return;
      const stillCurrent = () => {
        if (this.#listening === null || preparing.withdrawn || (native && !native())) return false;
        for (const item of back) item.check();
        for (const item of parked) item.checkMaterial();
        const current = whenThere(() => store.get(actorId, parent.work_id)); // A store that cannot be read is thrown: the hand-back says so.
        return current !== null && !current.archived && current.session_id === parent.session_id && store.rounds(parent.work_id).at(-1)?.run_id === latest.ref.run_id;
      };
      if (!stillCurrent()) return;
      // A sibling can finish after the materials snapshot but before the SDK re-arms the remaining
      // steps. The same board wake may then carry a new return after this parent run, never two for it.
      const key = "hand-back-" + createHash("sha256").update(JSON.stringify([ready.request_key, latest.ref.run_id])).digest("hex");
      // So many rounds in a row that no person wrote: the work stops here and says so; the person's next word starts the count again.
      const auto = roundsOnItsOwn(store.rounds(parent.work_id));
      const { autoRounds } = store.preferences.budgets(actorId);
      if (auto >= autoRounds) {
        this.#refused.add(ready.request_key);
        this.ports.notify(parent, handoffBlocked(parent.title, roundLimit(autoRounds)), key);
        return;
      }
      // Recovery can still be reading a parked question when the person approves its step.
      // The same continuation is already claimed here, so read that decision at the gate.
      if (this.ports.stepGate && !this.ports.stepGate.pass(store.get(actorId, parent.work_id), "hand-back", key, latest.ref.run_id)) return;
      const nodes = await (await this.#graphs(host)).read(parent.taskboard_id!);
      if (this.#listening === null) return;
      const under = store.delegatedBy(actorId, parent).filter(child => !child.delegated_by?.taken_back_at && open(partSteps(nodes, child)).length).length;
      const results = back.filter(item => !item.question).map(item => item.child.title);
      try {
        await this.ports.dispatch(parent, { source: "handback", results, pending: under }, [], "host", key, stillCurrent);
      } catch (error) {
        if (!stillCurrent()) return;
        this.#refused.add(ready.request_key);
        this.ports.notify(parent, handoffBlocked(parent.title, savedFailure(error)), key);
      }
    } finally {
      this.#continuing.delete(parent.work_id);
      // Several notifications can arrive while a start is still returning its receipt. Re-read the
      // current board once, without replaying an obsolete signal or starting a parallel parent.
      if (preparing.recheck && !preparing.withdrawn && this.#listening !== null) await this.roundEnded(parent);
    }
  }
}

/**
 * Open and persist a root work's own task graph (`graphs.open`) idempotently: reuses an existing `taskboard_id`
 * without overwriting it, and retries CAS conflicts caused by unrelated concurrent updates (e.g. auto-titling or draft saves).
 */
export async function ensureRootWorkGraph(
  graphsOf: () => Promise<AgentConversationBoardPort>,
  store: Pick<AssistantStore, "get" | "update">,
  actorId: string,
  work: StoredWork,
  assertCurrent: () => void,
): Promise<StoredWork> {
  if (work.delegated_by) return work;
  const current = store.get(actorId, work.work_id);
  if (current.delegated_by || current.taskboard_id || !current.session_id) return current;
  const sessionId = current.session_id;
  const graphs = await graphsOf();
  const { taskboard_id } = await graphs.open({ session_id: sessionId, title: current.title });
  for (let attempt = 0; attempt < 5; attempt++) {
    assertCurrent();
    const latest = store.get(actorId, work.work_id);
    if (latest.delegated_by || latest.taskboard_id) return latest;
    if (latest.session_id !== sessionId) throw assistantErrors.state("Work or session changed", { key: "workbench.assistant.error.work-changed" });
    try {
      return store.update(actorId, work.work_id, latest.revision, { taskboard_id }, false);
    } catch (error) {
      if (!(error instanceof ActionError && error.code === "assistant.conflict")) throw error;
    }
  }
  throw assistantErrors.conflict("Concurrent changes prevented saving the task graph", { key: "workbench.assistant.error.save-conflict" });
}

/** Where a round of `work` stands: its graph (from its first round on), or for a part, the step it stands on, if added for it. */
async function placeOn(graphsOf: () => Promise<AgentConversationBoardPort>, ports: DelegationPorts, work: StoredWork, assertCurrent: () => void): Promise<{ work: StoredWork; added?: { taskboard_id: string; node_id: string } }> {
  if (!work.session_id) return { work };
  if (!work.delegated_by) {
    return { work: work.taskboard_id ? work : await ensureRootWorkGraph(graphsOf, ports.store, ports.actorId, work, assertCurrent) };
  }
  const graphs = await graphsOf();
  const { taskboard_id, node_id } = work.delegated_by, steps = partSteps(await graphs.read(taskboard_id), work);
  if (open(steps).some(step => step.session_id === work.session_id)) return { work };
  // Its first round stands on the step it was handed out as, which its delegating work waits for (armed before the part
  // starts, so it cannot have ended first); one the person starts later, on a step beside it named after it (its result reaches the
  // delegating work as material of its next round, which does not wait for it).
  const added = steps.length ? { taskboard_id, node_id: `${node_id}.r${steps.filter(step => /\.r\d+$/.test(step.node_id)).length + 1}`, session_id: work.session_id, title: "用户接着做" }
    : { taskboard_id, node_id, session_id: work.session_id, title: work.title, wait_reason: WAITS_FOR_PARTS };
  await graphs.add(added);
  return { work, added: { taskboard_id, node_id: added.node_id } };
}
