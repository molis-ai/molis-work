import { textArgs, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { Dispatches, type DispatchConversation, type DispatchScene, type AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isTerminalAgentPhase, type AgentActionReviewControl, type AgentDelivery, type AgentDelegatedAcceptance, type AgentDelegation, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, pinProvider, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantCharacterRef, AssistantMaterial, AssistantSubtaskBinding, AssistantWork, AssistantWorkState, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryConversation } from "@molis-ai/molis-work-contracts/services/memory";
import { ACCEPTANCE_PROVIDER_ID, acceptanceActions as acceptanceContract, type AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { NoticeContent } from "../notifications/person-notices.js";
import { ASSISTANT_DELEGATED_ROLE_ID } from "./assistant-agent.js";
import { assistantErrors, delegationError, handoffBlocked, savedFailure, whenThere } from "./assistant-errors.js";
import type { DelegationEvent, HandBackEvent } from "./assistant-inputs.js";
import { acceptanceSubjectOf, eventBehind } from "./assistant-line-actions.js";
import { asHanded } from "./assistant-handed.js";
import { identity } from "./assistant-relations.js";
import { RUNTIME, roleKey, workPartition, workReference } from "./assistant-service-shared.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { takeBackAssistantWork, type BoundExecutor } from "./assistant-work-control.js";
import { assistantEndControl, assistantWorkPermission, holdAssistantWorkLifetime, stopOriginalRun } from "./assistant-work-permissions.js";

/**
 * The Assistant as a scene of the platform's hand-outs (agent-host `dispatch/`): its conversations are its works, and a part it hands out is a
 * work of its own. What is only the Assistant's stays here: requirements and their acceptance, the event a part is done for, titles and
 * origin labels, notices, and the person taking a part back.
 */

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

const failures = repeatingFailure("assistant", "delegation_failed");

const TAKEN_BACK_NOTE = "The user withdrew this subtask back into this work: it has stopped, and outputs already produced are kept.";

/** A work as the platform's hand-outs see a conversation. */
export const conversationOf = (work: StoredWork): DispatchConversation => ({
  id: work.work_id, title: work.title, session_id: work.session_id, space: workPartition(work),
  ...(work.taskboard_id ? { board: work.taskboard_id } : {}), ...(work.delegated_by ? { handed_on: work.delegated_by.taskboard_id } : {}),
  ...(work.archived ? { gone: "archived" as const } : work.executor.kind !== "assistant" ? { gone: "elsewhere" as const } : {}),
  ...(work.delegated_by?.taken_back_at ? { taken_back: true as const } : {}), ...(work.continuation_hold ? { held: work.continuation_hold } : {}),
  role: work.character ? { id: roleKey(work.character.ref)!, character_id: work.character.character_id } : null });

/** A work goes on by itself after a round that finished, or one whose reply the person stopped: its assignments and their way back stand. */
const mayGoOn = (work: StoredWork, latest: AgentRunView | null) => latest !== null && (latest.phase === "completed"
  || work.stopped_reply === latest.ref.run_id && (latest.phase === "cancelled" || latest.phase === "stopped"));

/** What the hand-outs need from the Assistant service: its store and the round starts, state reads and checks it already has. */
export interface DelegationPorts {
  authority: import("./assistant-service-shared.js").AssistantServicePorts["authority"];
  store: AssistantStore;
  actorId: string;
  host(): Promise<AgentHost>;
  characters?(project: LocalHostProjectReference): Promise<CharacterRoleCatalog | null>;
  stateOf(host: AgentHost, work: StoredWork, inspectActual?: boolean): Promise<AssistantWorkState>;
  latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  /** What one round of the work replied in its own words, if it gave a reply. */
  replyOf(work: StoredWork, attempt: string): Promise<{ run_id: string; phase: string; text?: string } | undefined>;
  chooseCharacter(work: StoredWork, choice: AssistantCharacterRef, assertCurrent: () => void): Promise<StoredWork>;
  /** 无痕 of the work that hands out. */
  conversation(work: StoredWork): MemoryConversation | undefined;
  /** The events the work line shows to this work, read with the work's own authority; absent or refused, a sub-task cannot be hung on an event. */
  lineEvents?(work: StoredWork): Promise<ReadonlyArray<{ kind: string; id: string }>>;
  /** Requirements and acceptance for a work's own object, called as that work. Absent (or undefined for this work): sub-tasks carry no item-by-item requirements. */
  acceptance?(work: StoredWork, signal?: AbortSignal): Promise<WorkAcceptancePort | undefined>;
  prepare(work: StoredWork, current: () => void): Promise<StoredWork>;
  /** Start (or add to) a round of a part this work hands out. `request` makes the start happen once. */
  dispatch(work: StoredWork, event: Extract<DelegationEvent, { source: "delegation" }>, materials: AssistantMaterial[], request: string, stillCurrent: () => boolean): Promise<unknown>;
  answer: import("./assistant-outcomes.js").AssistantOutcomes["answer"];
  /** Tell the person, once per key. */
  notify(work: StoredWork, text: NoticeContent["text"], key: string): void;
  subtaskReports?: { read: import("./assistant-work-subtasks.js").AssistantSubtaskReports["read"]; kick(workId: string): void; attach(): void };
  sdkSubtasks: { readonly pending: import("./assistant-work-subtasks.js").AssistantSdkSubtasks["pending"] } & Pick<import("./assistant-work-subtasks.js").AssistantSdkSubtasks, "returnGuard" | "questions" | "inform" | "command">;
}

function assistantScene(ports: DelegationPorts): DispatchScene {
  const { store, actorId } = ports, workOf = (id: string) => whenThere(() => store.get(actorId, id));
  const work = (of: Pick<DispatchConversation, "id">) => store.get(actorId, of.id);
  return {
    slots: store.dispatchSlots(actorId), host: ports.host,
    failures: { worked: id => failures.worked(id), failed: (id, error) => { failures.failed(id, error); if (workOf(id)) store.workChanged(id); } },
    conversation: id => { const found = workOf(id); return found ? conversationOf(found) : undefined; },
    parentOf: part => { const parent = part.handed_on && store.list(actorId, { archived: "any", root_taskboard_id: part.handed_on, limit: 1 })[0]; return parent ? conversationOf(parent) : undefined; },
    async permission(of, accepting) {
      const owner = (await ports.host()).workDelegations?.(RUNTIME), subject = assistantWorkPermission(work(of))?.subject;
      if (!owner || !subject) throw assistantErrors.stale("Delegated assignment changed", { key: "workbench.assistant-board.stale" });
      if (accepting) await owner.ensureWork(subject, { assertCurrent: accepting, beforeEffect: accepting });
      const grant = await owner.permission(subject);
      return { version: grant.version, assertCurrent: () => grant.assertCurrent(), stoppedByPerson: () => grant.stoppedByPerson(),
        assertSettled: () => store.permissionTransitions.assertWorkPermissionTransitionFree(of.id) };
    },
    async holdParent(of, round) {
      const host = await ports.host(), original = work(of), assertLifetime = await holdAssistantWorkLifetime(host, original), control = assistantEndControl(store, original);
      const subject = assistantWorkPermission(original)?.subject, issuer = subject && original.session_id ? await host.workDelegations?.(RUNTIME)?.permission(subject) : undefined;
      return () => {
        // The work can outlive the issuing round and start another in the same session.
        round?.throwIfAborted(); issuer?.assertCurrent();
        store.permissionTransitions.assertWorkPermissionTransitionFree(of.id); assertLifetime?.(); control.assertCurrent();
        const now = work(of);
        if (now.archived || now.executor.kind !== "assistant" || now.session_id !== of.session_id) throw delegationError("state", "delegateEnded", "Original work ended or transferred", { key: "workbench.agent-host.error.handout-ended" });
      };
    },
    roles: async parent => await ports.characters?.(workReference(work(parent))) ?? null,
    limits: () => { const { materialsPerSend, followUps } = store.preferences.budgets(actorId); return { materials: materialsPerSend, followUps }; },
    async open(from, input, assertCurrent, signal) {
      const parent = work(from), origin = parent.character ? { character_id: parent.character.character_id, title: parent.character.title } : undefined;
      // Which event it is done for is its owner's record (the `serves` relation): only an event the line shows to this work's project.
      if (input.for_event) {
        const wanted = input.for_event;
        if (!ports.lineEvents) throw delegationError("unsupported", "delegateEvents", "Work timeline unavailable", { key: "workbench.assistant.error.timeline-unavailable" });
        const events = await ports.lineEvents(parent);
        assertCurrent();
        if (!events.some(event => event.kind === wanted.kind && event.id === wanted.id)) throw delegationError("not_found", "delegateEventMissing", "Timeline event not found or inaccessible", { key: "workbench.assistant.error.event-missing" });
      }
      // The acceptance owner records each requirement on the sub-task in its partition.
      const listed = (input.requirements ?? []).map((item, index) => ({ id: `r${index + 1}`, statement: item.statement, ...(item.expected ? { expected: item.expected } : {}), requires_person: item.requires_person === true }));
      const child = store.create({ actor_id: actorId, title: input.title, scope: parent.scope.project_id, ...(parent.scope_title ? { scope_title: parent.scope_title } : {}),
        origin: { surface: "assistant", title: `${origin ? `${origin.title} · ` : ""}${readWorkbenchText("workbench.assistant.delegation-origin", undefined, textArgs({ title: parent.title }))}` }, project_ref: workReference(parent),
        delegated_by: { taskboard_id: from.board!, node_id: input.node_id, title: parent.title, acceptance: input.acceptance, ...(listed.length ? { requirements: listed.length } : {}), ...(origin ? { origin_character: origin } : {}) },
        // Done for the event the round named; else, unless it is registered as an event of its own, for the event this work is (or is done for).
        ...(input.for_event ? { serves: [{ kind: input.for_event.kind, id: input.for_event.id }] } : input.track ? {} : { serves: eventBehind(parent) }),
        ...(input.track ? { line_event: true as const } : {}), handed_for: asHanded(store, parent, true).handed_for,
        // What is handed out of a conversation kept out of memory is kept out of it too.
        conversation: ports.conversation(parent) });
      try {
        // Decision 107 (3C #22, resolving work-line/spec.md:639): subtasks dispatched from a Character conversation belong to
        // the project/partition work line with only a Character origin label; only an explicit `role` assigns one.
        const assigned = input.as ? await ports.chooseCharacter(child, input.as.ref, assertCurrent) : child;
        // Written as the sub-task itself, before its first round: what it is measured against stands before it starts.
        if (listed.length) await hangRequirements(ports, child, listed, assertCurrent, signal);
        const instruction_run = store.rounds(parent.work_id).reverse().find(round => !round.written_by)?.run_id;
        return { part: conversationOf(assigned), ...(instruction_run ? { instruction_run } : {}), ...(listed.length ? { scene: { requirements: listed } } : {}) };
      } catch (error) { assertCurrent(); store.discard(actorId, child.work_id); throw error; }
    },
    discard: part => store.discard(actorId, part.id),
    async session(part, current) {
      const opened = conversationOf(await ports.prepare(work(part), current)), { character } = work(part);
      // Whose part its session is, as with any plugin's: its network follows the conversation that handed it out.
      await (await ports.host()).adapter(RUNTIME).collaboration!.boards!.handouts.adopt(opened.session_id!, { board: part.handed_on!, role_id: ASSISTANT_DELEGATED_ROLE_ID, as: part.role && character ? { ...part.role, title: character.title } : null });
      current();
      return opened;
    },
    start: (part, { brief, acceptance, materials, scene }, request, check) => {
      const child = work(part);
      // The texts a part is handed go whole: the part's round splits a long one into parts.
      return ports.dispatch(child, { source: "delegation", brief, ...(acceptance === undefined ? {} : { acceptance, requirements: scene?.requirements as readonly ListedRequirement[] | undefined ?? [] }) },
        materials.map(({ title, text }, index) => ({ material_id: `delegated-${index + 1}`, kind: "text", title, text, explicit: true, source: { surface: "assistant", title: child.delegated_by!.title } })),
        request, () => { check(); return true; });
    },
    startOf(part, request, run) {
      const receipt = store.requests.read(actorId, request);
      if (receipt.state === "not-sent") return "none";
      return run && store.requests.workOf(actorId, request) === part.id && store.rounds(part.id).some(round => round.run_id === run)
        && (receipt.state !== "sent" || receipt.result.run_id === run) ? "this" : "other";
    },
    async stop(part, assertCurrent) {
      const child = work(part), host = await ports.host(), latest = await ports.latestRun(host, child);
      if (!latest || isTerminalAgentPhase(latest.phase)) return;
      await stopOriginalRun(host.adapter(RUNTIME), latest.ref, assistantEndControl(store, child, { assertCurrent, beforeEffect: async () => assertCurrent() }));
      // The stopped child loses its pending approvals even if the parent stopped during settlement.
      host.reviews.cancelPending(latest.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-review.child-stopped" });
      assertCurrent();
    },
    hold: part => { store.update(actorId, part.id, null, { continuation_hold: "stopped" }); },
    blocked: (part, error, key) => ports.notify(work(part), handoffBlocked(part.title, savedFailure(error)), key),
    state: async (part, inspect) => ports.stateOf(await ports.host(), work(part), inspect),
    reply: (part, attempt) => ports.replyOf(work(part), attempt),
    async facts(part) {
      const child = work(part), platform_record = await readStanding(ports, child);
      const objects = store.relations.forWork(identity(child)).filter(row => row.relation === "result").map(row => ({ kind: row.object.kind, id: row.object.id, revision: row.object.revision }));
      return { shown: { ...(objects.length ? { results: objects } : {}), ...(platform_record ? { requirements: platform_record } : {}) },
        for_result: { objects: objects.map(({ kind, id }) => ({ kind, id })), platform_record } };
    },
    watch: (ids, changed) => store.onChange(id => { if (ids.includes(id)) changed(id); }),
    // Data already entrusted to this part, and the original instruction. A model may choose a passage, but cannot introduce a new source,
    // an approval, or a reference to another project.
    words: (parent, handout) => [
      ...store.rounds(parent.id).flatMap(round => !round.written_by && round.run_id === handout.instruction_run ? [{ key: "instruction/" + round.run_id, text: round.text }] : []),
      ...store.rounds(handout.part_id).flatMap(round => round.written_by !== "assistant" ? [] : [{ key: "brief/" + round.run_id, text: round.text },
        ...round.materials.flatMap(item => item.kind === "text" && item.text ? [{ key: "material/" + round.run_id + "/" + item.material_id, text: item.text }] : [])])],
    answer: async (part, run, answer, assertBeforeStart, from) => { await ports.answer(part.id, { run_id: run.run_id, ...answer }, { assertBeforeStart }, undefined, from); },
    latestRun: of => store.rounds(of.id, 1).at(-1)?.run_id,
    authority: part => ports.authority(work(part)),
    ...(ports.subtaskReports ? { readReport: (parent, ...range) => ports.subtaskReports!.read(work(parent), ...range) } : {}),
    callBack: (parent, run, id, input, assertCurrent) => ports.sdkSubtasks.command(parent.id, run.run_id, id, input, { beforeEffect: async () => assertCurrent(), assertCurrent }),
    helpers: { returned: (parent, returns) => ports.sdkSubtasks.returnGuard(work(parent), returns), questions: parent => ports.sdkSubtasks.questions(work(parent)),
      inform: (parent, ...input) => ports.sdkSubtasks.inform(work(parent), ...input), queued: () => ports.sdkSubtasks.pending() },
  };
}

/** The Assistant's works as they hand parts out, and what only the Assistant adds to it: how a page shows them, requirements, and taking back. */
export class AssistantDelegations {
  readonly dispatches: Dispatches;
  get slots() { return this.dispatches.scene.slots; }

  constructor(private readonly ports: DelegationPorts) {
    this.dispatches = new Dispatches(assistantScene(ports), (of, latest) => mayGoOn(ports.store.get(ports.actorId, of.id), latest));
  }

  /** The delegation tools of a round of `parent`; none for one that arranges a space, or was itself handed out. */
  of(parent: StoredWork): AgentDelegation | undefined { return parent.arrangement ? undefined : this.dispatches.tools(conversationOf(parent)); }

  /** The delivery report of a round of `work` (`deliveryOf`); none for a work that was handed no requirements. */
  delivery(work: StoredWork): AgentDelivery | undefined { return deliveryOf(this.ports, work); }

  /** The work that delegated `work` (the one whose graph its step is on), if it still exists. */
  parentOf(work: StoredWork): StoredWork | undefined {
    const parent = this.dispatches.scene.parentOf(conversationOf(work));
    return parent && this.ports.store.get(this.ports.actorId, parent.id);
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
    return (await this.dispatches.parts(conversationOf(work))).flatMap(({ part, steps, state, follow_ups }) => {
      const child = this.ports.store.get(this.ports.actorId, part.id);
      return child.archived ? [] : [{ work_id: part.id, title: part.title, state: state as AssistantWorkState, follow_ups, created_at: child.created_at,
        ...(steps.length ? { steps: steps.map(step => ({ task_id: step.node_id, session_id: step.session_id! })) } : {}), ...(part.taken_back ? { taken_back: true } : {}),
        ...(child.serves?.length ? { serves: child.serves.map(one => ({ ...one })) } : {}), ...(child.line_event ? { line_event: true as const } : {}) }];
    });
  }

  /** Whether an accepted part still waits for its turn to start, as the page shows it. */
  async waitsForTurn(work: StoredWork): Promise<boolean> { return Boolean(work.delegated_by && (await this.dispatches.handout(conversationOf(work)))?.pending); }

  /**
   * The person takes a sub-task back into the work that delegated it: it stops if still running (what it made stays
   * with it), no more follow-ups go to it, and the delegating work's next round finishes that part itself. On the graph
   * the person ends what of the part is not done (its round can no longer report on it); nothing is handed to the
   * delegating work's session, whose rounds stand on its own root (§6.0k).
   */
  async takeBack(binding: AssistantSubtaskBinding, executor: BoundExecutor, caller?: AgentActionReviewControl) {
    const { ports } = this;
    await takeBackAssistantWork(binding, { ...ports, executor, endOpen: (work, control) => this.dispatches.endOpen(conversationOf(work), TAKEN_BACK_NOTE, ports.actorId, control) }, caller);
    await this.dispatches.forget(conversationOf(ports.store.get(ports.actorId, binding.work_id)));
  }

  /** The person closed an interrupted round of a part: what of it was not done ends as theirs, and its delegating work may go on. */
  closed(work: StoredWork): Promise<void> { return this.dispatches.endOpen(conversationOf(work), "The user closed the interrupted round after reviewing it", this.ports.actorId); }

  hold(work: StoredWork, control: AgentActionReviewControl): Promise<void> { return this.dispatches.hold(conversationOf(work), control); }

  async roundEnded(work: StoredWork): Promise<void> {
    if (work.delegated_by) this.ports.subtaskReports?.kick(work.work_id);
    await this.dispatches.returns.roundEnded(conversationOf(work));
  }

  /** What goes back to `parent` now that its wait for its parts is over: what its next round opens with, and the check that it still holds. */
  async handedBack(parent: StoredWork, latest: AgentRunView | null): Promise<{ event: HandBackEvent; assertCurrent(): void } | undefined> {
    const back = await this.dispatches.returns.handedBack(conversationOf(parent), latest);
    return back && { event: { source: "handback", results: back.results, pending: back.pending }, assertCurrent: back.assertCurrent };
  }

  /** The Host started: works whose parts all came back while it was away go on now. */
  async attach(signal?: AbortSignal): Promise<void> {
    await this.dispatches.returns.attach(this.ports.store.list(this.ports.actorId).filter(work => !work.delegated_by && work.taskboard_id).map(conversationOf), signal);
    if (!signal?.aborted && !this.dispatches.returns.over) this.ports.subtaskReports?.attach();
  }

  close(): void { this.dispatches.close(); }
}

/**
 * Open and persist a root work's own task graph (`graphs.open`) idempotently: reuses an existing `taskboard_id`
 * without overwriting it, and retries CAS conflicts caused by unrelated concurrent updates (e.g. auto-titling or draft saves).
 */
export async function ensureRootWorkGraph(
  graphs: AgentConversationBoardPort | undefined,
  store: Pick<AssistantStore, "get" | "update">,
  actorId: string,
  work: StoredWork,
  assertCurrent: () => void,
): Promise<StoredWork> {
  if (work.delegated_by) return work;
  const current = store.get(actorId, work.work_id);
  if (current.delegated_by || current.taskboard_id || !current.session_id) return current;
  const sessionId = current.session_id;
  if (!graphs) throw delegationError("unsupported", "delegateBoard", "No task graph for delegation", { key: "common.error.invalid" });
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

/** Acceptance's actions, pinned to their owner: a same-named plugin action never takes a delegated delivery (batch 113 W1-f). */
const acceptanceActions = pinProvider(acceptanceContract, ACCEPTANCE_PROVIDER_ID);

/**
 * What a delegated work delivers against the requirements it was handed (specs/proactive-assistant §7.3.1, PWA-144–147): where
 * they stand as the platform recorded it, the delivery report of a round, and the lines a hand-back says about them. The works
 * and their graph are `assistant-delegation.ts`'s; the facts are `modules/acceptance`'s, reached as the work itself.
 */

/** The acceptance actions, called as one work: its own authority and, once it has one, its own session (so what it cites is looked up as its own). */
export interface WorkAcceptancePort { invoke<I, O>(action: ActionDefinition<I, O>, input: I): Promise<O> }

/** What reading and recording a delivery needs from the Assistant service (a part of delegation's own ports). */
export type DeliveryPorts = Pick<DelegationPorts, "store" | "actorId" | "host" | "latestRun" | "acceptance">;

/** Where the requirements stand, in the shape a delegating round reads: the platform's findings, item by item. */
const standing = (view: AcceptanceView): AgentDelegatedAcceptance => ({ version: view.version, counts: { ...view.counts },
  items: view.requirements.map(item => ({ id: item.id, statement: item.statement, reported: item.check !== null || item.hands_on !== null, verified: item.verified, gap: item.gap, person: item.person,
    ...(item.person === "returned" && item.decision?.note ? { returned_because: item.decision.note } : {}) })) });

/** One requirement a sub-task is handed, with the id it is reported against. */
export interface ListedRequirement { id: string; statement: string; expected?: string; requires_person: boolean }

/** Written as the sub-task itself, before its first round: what it is measured against stands before it starts. */
export async function hangRequirements(ports: DeliveryPorts, child: StoredWork, listed: readonly ListedRequirement[], assertCurrent: () => void, signal?: AbortSignal): Promise<void> {
  const port = await ports.acceptance?.(child, signal);
  if (!port) throw delegationError("scope", "delegateRequirements", "Requirements service unavailable for delegation", { key: "workbench.assistant.error.requirements-unavailable" });
  assertCurrent();
  await port.invoke(acceptanceActions.set, { subject: acceptanceSubjectOf(child), requirements: [...listed] });
}

/** Where the work's requirements stand, read as the work itself; undefined when it was handed none, or the read is refused. */
export async function readStanding(ports: DeliveryPorts, work: StoredWork): Promise<AgentDelegatedAcceptance | undefined> {
  if (!work.delegated_by?.requirements || !ports.acceptance) return undefined;
  try {
    const port = await ports.acceptance(work);
    return port ? standing((await port.invoke(acceptanceActions.read, { subjects: [acceptanceSubjectOf(work)] })).views[0]!) : undefined;
  } catch (error) { if (error instanceof ActionError) return undefined; throw error; }
}

/**
 * The delivery report of a round of `work`: only a delegated work that was handed requirements has one. Each report is one more
 * delivered version of the work's own object, made in the round that reports it, and one check per requirement it names, all
 * written as the work itself; nothing here decides what counts as verified (`modules/acceptance` weighs what is cited).
 */
export function deliveryOf(ports: DeliveryPorts, work: StoredWork): AgentDelivery | undefined {
  if (!work.delegated_by?.requirements || !ports.acceptance) return undefined;
  return { report: async (input, signal) => {
    const now = ports.store.get(ports.actorId, work.work_id), port = await ports.acceptance!(now, signal);
    if (!port) throw delegationError("scope", "deliveryUnavailable", "Delivery service unavailable", { key: "workbench.assistant.error.delivery-unavailable" });
    const subject = acceptanceSubjectOf(now), before = (await port.invoke(acceptanceActions.read, { subjects: [subject] })).views[0]!;
    const ids = new Set(before.requirements.map(item => item.id));
    const unknown = [...input.checks.map(check => check.requirement_id), ...(input.touched ?? [])].find(id => !ids.has(id));
    if (unknown !== undefined) throw delegationError("invalid", "deliveryRequirement", "Delivery names an unknown requirement", { key: "workbench.assistant.error.requirement-missing", args: { item: unknown, items: listArg([...ids]) } });
    if (before.round && !input.touched) throw delegationError("invalid", "deliveryTouched", "Follow-up delivery lacks changed requirements", { key: "workbench.assistant.error.delivery-changes" });
    // A requirement this round did not touch keeps what was found and decided on the version it stands on: a check of it against
    // the new version would only read as out of date.
    const touched = before.round ? new Set(input.touched) : ids, checks = input.checks.filter(check => touched.has(check.requirement_id));
    if (!checks.length) throw delegationError("invalid", "deliveryChecks", "Delivery checks do not cover changed requirements", { key: "workbench.assistant.error.delivery-checks" });
    const latest = await ports.latestRun(await ports.host(), now), version = `v${before.round + 1}`;
    const made = ports.store.relations.forWork(identity(now)).filter(row => row.relation === "result").map(row => `${row.object.kind} ${row.object.id}${row.object.revision ? `@${row.object.revision}` : ""}`);
    await port.invoke(acceptanceActions.deliver, { subject, version, summary: [input.summary, made.length ? `产出的对象：${made.join(", ")}` : ""].filter(Boolean).join("\n"),
      ...(before.round ? { touches: [...touched] } : {}), ...(latest ? { made_in: { run_id: latest.ref.run_id } } : {}) });
    const view = await port.invoke(acceptanceActions.report, { subject, reports: checks.map(check => {
      const evidence = [...(check.artifacts ?? []).map(one => ({ kind: "artifact_version" as const, version_uuid: one.version_uuid })),
        ...(latest ? (check.command_call_ids ?? []).map(call_id => ({ kind: "command_receipt" as const, run_id: latest.ref.run_id, call_id })) : [])];
      return { requirement_id: check.requirement_id, verdict: check.verdict, kind: check.hands_on ? "hands_on" as const : "engineering" as const, checked: { version }, method: check.method, observed: check.observed,
        ...(evidence.length ? { evidence } : {}) };
    }) });
    return [standing(view), checks.length];
  } };
}
