import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { listArg, lookLeft, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText, repeatingFailure } from "@molis-ai/molis-work-host-base";
import { Dispatches, eachRound, followUps, namesRole, openPart, replyIn, stopThere, theirOwn, workHanded, worksFor, type AgentHost, type DispatchConversation, type DispatchPlace, type DispatchRole, type DispatchScene, type DispatchTakers, type OutsideParts } from "@molis-ai/molis-work-service-agent-host";
import type { AgentCollaborationWait, AgentConversationBoardPort, AgentHandout } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentRoundOver, isTerminalAgentPhase, stoppedByPerson, type AgentActionReviewControl, type AgentDelivery, type AgentDelegatedAcceptance, type AgentDelegatedReview, type AgentDelegation, type AgentHandoutInput, type AgentHandoutOriginal, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, asksNobody, piecesOnce, pinProvider, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ASSISTANT_PLUGIN_ID, type AssistantNamed, type AssistantCharacterRef, type AssistantMaterial, type AssistantPartInLine, type AssistantPartLook, type AssistantPartLookWord, type AssistantRound, type AssistantSubtaskBinding, type AssistantWork, type AssistantWorkState, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { ACCEPTANCE_PROVIDER_ID, acceptanceActions as acceptanceContract, type AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { NoticeContent } from "@molis-ai/molis-work-service-notifications";
import { ASSISTANT_DELEGATED_ROLE_ID, REVIEWED_RESULT_PROMPT_ID } from "./assistant-agent.js";
import { assistantErrors, delegationError, handoffBlocked, savedFailure, whenThere } from "./assistant-errors.js";
import type { DelegationEvent, HandBackEvent } from "./assistant-inputs.js";
import { acceptanceSubjectOf, eventBehind } from "./assistant-line-actions.js";
import { carriedIn } from "./assistant-executor.js";
import { afterItsRound, isExternalSessionMaterial, type ReadMaterial } from "./assistant-external-sessions.js";
import { answersPlugin, asHanded, roundsBehind, upTo } from "./assistant-hosted.js";
import { PART_ENDED } from "./handed-conversation.js";
import { identity } from "./assistant-relations.js";
import { conversationOf, conversationWork, ownerOf, roleKey, RUNTIME, sessionRef, workReference } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { takeBackAssistantWork, type BoundExecutor } from "./assistant-work-control.js";
import { assistantEndControl, assistantAgentWork, holdAssistantWorkLifetime, stopOriginalRun } from "./assistant-work-lifetimes.js";

/**
 * The Assistant as a scene of the platform's hand-outs (agent-host `dispatch/`): its conversations are its works, and a part it hands out is a
 * work of its own. What is only the Assistant's stays here: requirements and their acceptance, the event a part is done for, titles and
 * origin labels, notices, and the person taking a part back.
 */

const failures = repeatingFailure("assistant", "delegation_failed");

const TAKEN_BACK_NOTE = "The user withdrew this subtask back into this work: it has stopped, and outputs already produced are kept.";

/** What the hand-outs need from the Assistant service: its store and the round starts, state reads and checks it already has. */
export interface DelegationPorts {
  authority: import("./assistant-service-shared.js").AssistantServicePorts["authority"];
  store: AssistantStore;
  actorId: string;
  host(): Promise<AgentHost>;
  characters?(project: LocalHostProjectReference): Promise<CharacterRoleCatalog | null>;
  takers?: DispatchTakers;
  outside?: OutsideParts;
  /** What the person knows a plugin as. */
  pluginTitle?(plugin_id: string): string | undefined;
  /** Follow a round of a part in another plugin as one of the Assistant's own is. */
  watch(work: StoredWork, run: AgentRunRef): void;
  stateOf(host: AgentHost, work: StoredWork, inspectActual?: boolean): Promise<AssistantWorkState>;
  latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  /** What one round of the work replied in its own words, if it gave a reply. */
  replyOf(work: StoredWork, attempt: string): Promise<{ run_id: string; over: boolean; text?: string } | undefined>;
  chooseCharacter(work: StoredWork, choice: AssistantCharacterRef, assertCurrent: () => void): Promise<StoredWork>;
  /** The events the work line shows to this work, read with the work's own authority; absent or refused, a sub-task cannot be hung on an event. */
  lineEvents?(work: StoredWork): Promise<ReadonlyArray<{ kind: string; id: string }>>;
  /** Requirements and acceptance for a work's own object, called as that work. Absent (or undefined for this work): sub-tasks carry no item-by-item requirements. */
  acceptance?(work: StoredWork, signal?: AbortSignal): Promise<WorkAcceptancePort | undefined>;
  prepare(work: StoredWork, current: () => void): Promise<StoredWork>;
  /** Start a round of a part this work hands out, or add the person's words to `run`, the one it is at work in. `request` makes it happen once. */
  dispatch(work: StoredWork, event: Extract<DelegationEvent, { source: "delegation" | "correction" }>, materials: AssistantMaterial[], request: string, stillCurrent: () => boolean, run?: string): Promise<unknown>;
  answer: import("./assistant-outcomes.js").AssistantOutcomes["answer"];
  givenText: import("./assistant-round-materials.js").AssistantRoundMaterials["givenText"];
  /** Tell the person, once per key. */
  notify(work: StoredWork, text: NoticeContent["text"], key: string): void;
  subtaskReports?: { read: import("./assistant-work-subtasks.js").AssistantSubtaskReports["read"]; kick(workId: string): void; attach(): void };
  sdkSubtasks: { readonly pending: import("./assistant-sdk-subtasks.js").AssistantSdkSubtasks["pending"] } & Pick<import("./assistant-sdk-subtasks.js").AssistantSdkSubtasks, "returnGuard" | "questions" | "inform" | "command">;
}

/** One thing the person attached in that conversation, as it is now; none once they took it back, or keep it from the AI. */
async function givenAt({ store, actorId, givenText }: Pick<DelegationPorts, "store" | "actorId" | "givenText">, from: string, at: string): Promise<(AssistantMaterial & { text: string }) | undefined> {
  const [run_id, key, material_id] = JSON.parse(at) as [string, string | null, string], round = store.round(from, run_id);
  const kept = (key === null ? round?.materials : round?.added?.find(one => one.key === key)?.materials)?.find(one => one.material_id === material_id);
  const text = kept && await givenText(store.get(actorId, from), kept);
  return text ? { ...kept, text } : undefined;
}

function assistantScene(ports: DelegationPorts, { hear, stopping, ended }: { hear(part: DispatchConversation): void; readonly stopping: Set<string>; ended(part: DispatchConversation): Promise<void> }): DispatchScene {
  const { store, actorId, takers, outside } = ports, workOf = (id: string) => whenThere(() => store.get(actorId, id));
  const work = (of: Pick<DispatchConversation, "id">) => store.get(actorId, of.id);
  /** A round is recorded a moment after the runtime took it. */
  const recorded = (id: string, run: string) => new Promise<void>(resolve => {
    const done = () => { off(); clearTimeout(timer); resolve(); }, look = () => { if (store.round(id, run)) done(); };
    const off = store.onChange(changed => { if (changed === id) look(); }), timer = setTimeout(done, 10_000);
    look();
  });
  const above = ({ handed_on }: Pick<DispatchConversation, "handed_on">) => handed_on ? store.list(actorId, { archived: "any", root_taskboard_id: handed_on, limit: 1 })[0] : undefined;
  // What a part in another plugin has done is in the runtime's own record, whoever started it: read in the tick a check asks it in.
  let boards: AgentConversationBoardPort | undefined;
  const host = async () => { const now = await ports.host(); boards = now.adapter(RUNTIME).collaboration?.boards; return now; };
  return {
    plugin_id: ASSISTANT_PLUGIN_ID, ...(takers ? { takers } : {}), ...(outside ? { outside } : {}),
    outsideMoved: session => { const of = store.ofSession(actorId, session); if (of) store.workChanged(of.work_id); },
    slots: store.dispatchSlots(actorId), host,
    failures: { worked: id => failures.worked(id), failed: (id, error) => { failures.failed(id, error); if (workOf(id)) store.workChanged(id); } },
    conversation: id => { const found = workOf(id); return found ? conversationOf(found) : undefined; },
    parentOf: part => { const parent = above(part); return parent && conversationOf(parent); },
    async permission(of, accepting) {
      const lifetimes = (await ports.host()).workLifetimes?.(RUNTIME), subject = assistantAgentWork(work(of))?.subject;
      if (!lifetimes || !subject) throw assistantErrors.stale("Delegated assignment changed", { key: "workbench.assistant-board.stale" });
      if (accepting) await lifetimes.ensure(subject, { assertCurrent: accepting, beforeEffect: accepting });
      const held = await lifetimes.capture(subject);
      return { version: held.version, assertCurrent: () => held.assertCurrent(), stoppedByPerson: () => held.stoppedByPerson(),
        assertSettled: () => store.permissionTransitions.assertWorkPermissionTransitionFree(of.id) };
    },
    async holdParent(of, round) {
      const host = await ports.host(), original = work(of), assertLifetime = await holdAssistantWorkLifetime(host, original), control = assistantEndControl(store, original);
      const subject = assistantAgentWork(original)?.subject, issuer = subject && original.session_id ? await host.workLifetimes?.(RUNTIME)?.capture(subject) : undefined;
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
      // The acceptance owner records each requirement on the sub-task in its partition. One that is done in another plugin cannot report against
      // them (the platform's delivery report is the Assistant's rounds'), so they are what counts as done there.
      const { there } = input, listed = (there ? [] : input.requirements ?? []).map((item, index) => ({ id: `r${index + 1}`, statement: item.statement, ...(item.expected ? { expected: item.expected } : {}), requires_person: item.requires_person === true }));
      const child = store.create({ actor_id: actorId, title: input.title, scope: parent.scope.project_id, ...(parent.scope_title ? { scope_title: parent.scope_title } : {}),
        origin: { surface: "assistant", title: parent.title }, project_ref: workReference(parent),
        delegated_by: { taskboard_id: from.board!, node_id: input.node_id, title: parent.title, acceptance: input.acceptance, ...(listed.length ? { requirements: listed.length } : {}), ...(there && input.as ? { taken: { plugin_id: there.plugin_id, role: { id: roleKey(input.as.ref)!, character_id: input.as.character_id } } } : {}), ...(origin ? { origin_character: origin } : {}) },
        ...(there ? { executor: { kind: "plugin" as const, plugin_id: there.plugin_id, title: there.title, session_id: null } } : {}),
        // Done for the event the round named; else, unless it is registered as an event of its own, for the event this work is (or is done for).
        ...(input.for_event ? { serves: [{ kind: input.for_event.kind, id: input.for_event.id }] } : input.track ? {} : { serves: eventBehind(parent) }),
        ...(input.track ? { line_event: true as const } : {}), handed_by: answersPlugin(store, parent), opened_by: parent.opened_by, opened_with: parent.opened_with, handed_for: piecesOnce([...asHanded(store, parent, { host: true }).handed_for ?? [], conversationWork(parent)]) });
      try {
        // Decision 107 (3C #22, resolving work-line/spec.md:639): subtasks dispatched from a Character conversation belong to
        // the project/partition work line with only a Character origin label; only an explicit `role` assigns one.
        const assigned = there && input.as ? await handedThere(child, from, input, input.as, there, assertCurrent)
          : input.as ? await ports.chooseCharacter(child, input.as.ref, assertCurrent) : child;
        // Written as the sub-task itself, before its first round: what it is measured against stands before it starts.
        if (listed.length) await hangRequirements(ports, child, listed, assertCurrent, signal);
        const instruction_run = store.rounds(parent.work_id, 1)[0]?.run_id;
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
    async original(parent, to, begins) {
      if (!parent.session_id) return undefined;
      const ref = { runtime_id: RUNTIME, session_id: parent.session_id }, adapter = (await host()).adapter(RUNTIME), current = (await adapter.readSession(ref)).latest_run?.ref.run_id;
      // Its first tool can run before the round is recorded: the one before it is not what this is for.
      if (current !== undefined) await recorded(parent.id, current);
      const kept = store.rounds(parent.id), rounds = current === undefined || kept.at(-1)?.run_id === current ? kept : [];
      type Given = Required<AgentHandoutOriginal>;
      const said: Array<Given["said"][number]> = [], materials: Array<Given["materials"][number]> = [], skills = new Map<string, Given["skills"][number]>(), left_out: string[] = [];
      const brought = async (input_id: string, text: string, run_id: string, given: readonly ReadMaterial[], key?: string) => {
        said.push({ input_id, text });
        for (const material of given) {
          const { title, method } = material;
          if (method?.kind === "skill") skills.set(JSON.stringify(method.ref), { input_id, title: method.name ?? title, ref: method.ref });
          if (!material.explicit || method) continue;
          const { handed_over } = material as ReadMaterial, at = JSON.stringify([run_id, key ?? null, material.material_id]);
          // What a session they handed over says goes to the plugin they chose for it and to no other, and is not kept here. While this round holds it, it could reach another in the Assistant's words.
          if (handed_over && to !== undefined && to === handed_over.plugin_id) {
            if (await ports.givenText(work(parent), material) === undefined) left_out.push(title); else materials.push({ input_id, title, at });
            continue;
          }
          if (handed_over && to !== undefined && run_id === current) throw delegationError("scope", "delegateSession", "Only the plugin the person chose for the session may be given it", { key: "workbench.agent-host.error.handout-session" });
          // What the Host read of their terminal, and an external session, are the Assistant's alone (S-assistant-terminal); what was lent to an earlier round is over with it.
          const goes = material.kind !== "image" && !material.terminal && !isExternalSessionMaterial(material) && (run_id === current || !afterItsRound(material, () => ({})).this_round_only);
          const words = goes ? await ports.givenText(work(parent), material) : undefined;
          if (words) materials.push({ input_id, title, text: words, at });
          else if (!material.terminal) left_out.push(title);
        }
      };
      const seen = (run_id: string) => adapter.read({ session_id: parent.session_id!, run_id }).catch(() => null);
      for (const round of roundsBehind(rounds)) {
        const view = await seen(round.run_id), opened = view?.original_input?.written_by === "person" ? view.original_input.text : round.text;
        if (!round.written_by && opened.trim()) await brought(view?.original_input?.ref.input_id ?? round.run_id, opened, round.run_id, round.materials);
        for (const { steer, text } of view?.turns ?? []) {
          const added = steer && steer.state !== "withdrawn" ? personalInputText(text, steer) : undefined;
          // Words that waited for this round were sent to the one before it.
          const sent = added && steer!.key ? rounds.flatMap(({ run_id, added: all = [] }) => all.filter(one => one.key === steer!.key).map(one => ({ run_id, ...one })))[0] : undefined;
          if (added) await brought(steer!.id, added, sent?.run_id ?? round.run_id, sent?.materials ?? [], sent?.key);
        }
      }
      // A session they handed over for this plugin was meant for it from the first: it still goes along as a part there begins, until one has begun with it.
      const [first] = rounds, begun = (id: string) => store.delegatedBy(actorId, work(parent), "any").some(({ work_id }) => store.rounds(work_id).some(round => (round.materials as readonly ReadMaterial[]).some(({ handed_over }) => handed_over?.handoff_id === id)));
      if (begins && to !== undefined && said.length && first && !roundsBehind(rounds).includes(first)) for (const material of first.materials as readonly ReadMaterial[]) {
        if (material.handed_over?.plugin_id !== to || begun(material.handed_over.handoff_id)) continue;
        if (await ports.givenText(work(parent), material) === undefined) left_out.push(material.title); else materials.push({ input_id: (await seen(first.run_id))?.original_input?.ref.input_id ?? first.run_id, title: material.title, at: JSON.stringify([first.run_id, null, material.material_id]) });
      }
      return said.length ? { said, ...(materials.length ? { materials } : {}), ...(skills.size ? { skills: [...skills.values()] } : {}), ...(left_out.length ? { left_out } : {}) } : undefined;
    },
    async stands(parent, { materials = [], left_out = [], ...rest }) {
      const texts = await Promise.all(materials.map(one => givenText(parent.id, one.at))), here = materials.filter((_, at) => texts[at] !== undefined), gone = materials.flatMap((one, at) => texts[at] === undefined ? [one.title] : []);
      return { ...rest, ...(here.length ? { materials: here } : {}), ...(left_out.length || gone.length ? { left_out: [...left_out, ...gone] } : {}) };
    },
    async tell(part, original, { run_id }, request, check) {
      await ports.dispatch(work(part), { source: "correction", person_said: original.said.map(({ text }) => text) }, await givenTo(part, original), request, () => { check(); return true; }, run_id);
    },
    start: async (part, { original, brief, acceptance, materials, scene }, request, check) => {
      const child = work(part), given = await givenTo(part, original), parent = above(part), alone = part.taken && boards && parent && asksNobody(await workHanded(boards, conversationOf(parent), part));
      if (part.taken) hear(part);
      // The texts a part is handed go whole: the part's round splits a long one into parts.
      return ports.dispatch(child, { source: "delegation", ...(original ? { person_said: original.said.map(({ text }) => text) } : {}), brief, ...(acceptance === undefined ? {} : { acceptance, requirements: scene?.requirements as readonly ListedRequirement[] | undefined ?? [] }), ...(alone ? { asks_nobody: true as const } : {}) },
        [...given, ...(original?.skills ?? []).map(({ title, ref }, index) => ({ material_id: `named-${index + 1}`, kind: "method" as const, title, explicit: true, method: { kind: "skill" as const, ref, name: title } })),
          ...materials.map(({ title, text }, index) => ({ material_id: `delegated-${index + 1}`, kind: "text" as const, title, text, explicit: false, source: { surface: "assistant", title: child.delegated_by!.title } }))],
        request, () => { check(); return true; });
    },
    startOf(part, request, run) {
      const receipt = store.requests.read(actorId, request);
      if (receipt.state === "not-sent") return "none";
      return run && store.requests.workOf(actorId, request) === part.id && store.round(part.id, run)
        && (receipt.state !== "sent" || receipt.result.run_id === run) ? "this" : "other";
    },
    async stop(part, assertCurrent) {
      const child = work(part), agents = await host(), adapter = agents.adapter(RUNTIME);
      if (part.taken) {
        const mark = ({ run_id }: { readonly run_id: string }) => { stopping.add(run_id); return () => { stopping.delete(run_id); }; };
        if (await stopThere(adapter, { takers: takers!, actor_id: undefined }, part, { beforeEffect: async () => assertCurrent(), assertCurrent }, "part", mark) === "wait") await ended(part);
        return;
      }
      const latest = part.session_id ? (await adapter.readSession({ runtime_id: RUNTIME, session_id: part.session_id })).latest_run : null;
      if (!latest || agentRoundOver(latest)) return;
      await stopOriginalRun(adapter, latest.ref, assistantEndControl(store, child, { assertCurrent, beforeEffect: async () => assertCurrent() }));
      // The stopped child loses its pending approvals even if the parent stopped during settlement.
      agents.reviews.cancelPending(latest.ref.run_id, { code: "actions.cancelled", text_key: "workbench.assistant-review.child-stopped" });
      assertCurrent();
    },
    hold: part => { store.update(actorId, part.id, null, { continuation_hold: "stopped" }); },
    blocked: (part, error, key) => ports.notify(work(part), handoffBlocked(part.title, savedFailure(error)), key),
    state: async (part, inspect) => ports.stateOf(await ports.host(), work(part), inspect),
    reply: async (part, attempt) => part.taken ? replyIn((await host()).adapter(RUNTIME), { session_id: part.session_id!, run_id: attempt }) : ports.replyOf(work(part), attempt),
    async facts(part) {
      const child = work(part), platform_record = await readStanding(ports, child), review = await looked(part);
      const objects = store.relations.forWork(identity(child)).filter(row => row.relation === "result").map(row => ({ kind: row.object.kind, id: row.object.id, revision: row.object.revision }));
      return { shown: { ...(objects.length ? { results: objects } : {}), ...(platform_record ? { requirements: platform_record } : {}) },
        for_result: { objects: objects.map(({ kind, id }) => ({ kind, id })), platform_record }, ...(review ? { review, review_prompt_id: REVIEWED_RESULT_PROMPT_ID } : {}) };
    },
    watch: (ids, changed) => store.onChange(id => { if (ids.includes(id)) changed(id); }),
    // Data already entrusted to this part, and the original instruction. A model may choose a passage, but cannot introduce a new source,
    // an approval, or a reference to another project.
    words: (parent, handout) => [
      // The person's own that the round which handed it out went by.
      ...upTo(store.rounds(parent.id), handout.instruction_run).filter(round => !round.written_by).slice(-1).map(round => ({ key: "instruction/" + round.run_id, text: round.text })),
      ...store.rounds(handout.part_id).flatMap(round => round.written_by !== "assistant" ? [] : [{ key: "brief/" + round.run_id, text: round.text },
        ...round.materials.flatMap(item => item.kind === "text" && item.text ? [{ key: "material/" + round.run_id + "/" + item.material_id, text: item.text }] : [])])],
    answer: async (part, run, answer, assertBeforeStart, from) => { await ports.answer(part.id, { run_id: run.run_id, ...answer }, { assertBeforeStart }, undefined, from); },
    latestRun,
    authority: async part => part.taken ? { assertBeforeDispatch: (await takers!.standing(part.space, part.taken.plugin_id)).assertCurrent } : ports.authority(work(part)),
    ...(ports.subtaskReports ? { readReport: (parent, ...range) => ports.subtaskReports!.read(work(parent), ...range) } : {}),
    callBack: (parent, run, id, input, assertCurrent) => ports.sdkSubtasks.command(parent.id, run.run_id, id, input, { beforeEffect: async () => assertCurrent(), assertCurrent }),
    helpers: { returned: (parent, returns) => ports.sdkSubtasks.returnGuard(work(parent), returns), questions: parent => ports.sdkSubtasks.questions(work(parent)),
      inform: (parent, ...input) => ports.sdkSubtasks.inform(work(parent), ...input), queued: () => ports.sdkSubtasks.pending() },
  };
  function latestRun(of: DispatchConversation): string | undefined { return of.taken ? boards?.handouts.session(of.session_id!)?.rounds.at(-1)?.run_id : store.rounds(of.id, 1).at(-1)?.run_id; }
  /** That the person is shown what another AI found in it, and how much; and what nobody could establish, which is for the answer to say. The findings themselves are in no AI's hands but the one that is to put them right. */
  async function looked(part: DispatchConversation): Promise<AgentDelegatedReview | undefined> {
    const run_id = latestRun(part), look = part.session_id && run_id ? await (await host()).adapter(RUNTIME).secondLook?.({ session_id: part.session_id, run_id }, true).catch(() => undefined) : undefined;
    return shownLook(look) ? { left: lookLeft(look).length, files: look!.files.length, unverified: look!.unverified } : undefined;
  }
  function givenText(from: string, at: string) { return givenAt(ports, from, at); }
  /** What the person gave goes as it was given, with what it is of, so that it can be taken back there too. Taken back while the part waited, it is not sent. */
  async function givenTo(part: DispatchConversation, original: AgentHandoutOriginal | undefined): Promise<AssistantMaterial[]> {
    const from = above(part);
    return Promise.all((original?.materials ?? []).map(async ({ at }, index): Promise<AssistantMaterial> => {
      const given = from && await givenText(from.work_id, at);
      if (!given) throw assistantErrors.not_found("What the person attached is no longer there", { key: "workbench.assistant-source.unavailable" });
      return { ...given, material_id: `given-${index + 1}` };
    }));
  }
  /** The part's conversation in the plugin that takes it: a session of that plugin's this work is carried by. */
  async function handedThere(child: StoredWork, from: DispatchConversation, given: AgentHandoutInput, as: DispatchRole, there: DispatchPlace, assertCurrent: () => void): Promise<StoredWork> {
    const standing = await takers!.standing(from.space, there.plugin_id), { session_id, runtime_session_id } = await openPart({ host, takers: takers! }, from, given, as, there, assertCurrent);
    return carriedIn(store, actorId, child, standing, { session_id, runtime_session_id });
  }
}

/** What is shown where a part came back: a review the person had asked for, whatever it came to, and of another look what is still left. */
const shownLook = (look: AgentSecondLook | undefined) => look !== undefined && (look.review !== undefined || lookLeft(look).length > 0);

/** The Assistant's works as they hand parts out, and what only the Assistant adds to it: how a page shows them, requirements, and taking back. */
export class AssistantDelegations {
  readonly dispatches: Dispatches;
  get slots() { return this.dispatches.scene.slots; }

  /** Parts in another plugin whose rounds are heard as they start there. */
  readonly #heard = new Map<string, () => void>();
  /** Rounds of those the Assistant itself is stopping: any other that is stopped, the person stopped. */
  readonly #stopping = new Set<string>();

  constructor(private readonly ports: DelegationPorts) {
    this.dispatches = new Dispatches(assistantScene(ports, { hear: part => { void this.#hear(part); }, stopping: this.#stopping, ended: part => this.#ended(part) }));
  }

  /** Each round of a part in another plugin, also those that plugin goes on with by itself, is followed like one of the Assistant's own. */
  async #hear(part: DispatchConversation): Promise<void> {
    const { id } = part, { takers } = this.ports;
    if (this.#heard.has(id) || !part.session_id || !part.handed_on || !takers) return;
    this.#heard.set(id, () => {});
    try {
      const adapter = (await this.ports.host()).adapter(RUNTIME), boards = adapter.collaboration?.boards;
      if (!boards || !this.#heard.has(id)) return;
      this.#heard.set(id, eachRound({ adapter, boards }, part, run => { const work = whenThere(() => this.ports.store.get(this.ports.actorId, id)); if (work) this.ports.watch(work, run); }, error => failures.failed(id, error)));
    } catch (error) { this.#heard.delete(id); failures.failed(id, error); }
  }

  /** One of the Assistant's own whose round was not over as the Host went down is heard until it is, be that because the person closes what was broken off. */
  async #stillOpen(work: StoredWork): Promise<void> {
    if (!work.session_id) return;
    const adapter = (await this.ports.host()).adapter(RUNTIME), phase = (await adapter.readSessionStatus?.(sessionRef(work)))?.status.latest_phase;
    if (!phase || isTerminalAgentPhase(phase)) return;
    const { latest_run } = await adapter.readSession(sessionRef(work));
    if (latest_run) this.ports.watch(work, latest_run.ref);
  }

  /**
   * A part's round is in this phase now. One in another plugin that was stopped ends its step here, as the runtime does for the Assistant's own;
   * where the person stopped it, here or there, it stays stopped until they go on with it, and what handed it out is told so. One that was cut off is
   * no stop of theirs. Their own business there is not the part's (`theirOwn`).
   */
  phase(work: StoredWork, round: Pick<AgentRunView, "ref" | "phase" | "stop_reason_code">): void {
    const { ref: { run_id: run }, phase } = round;
    this.slots.phase(work.work_id, run, phase);
    if (phase === "awaiting-input") this.dispatches.returns.asked(conversationOf(work));
    const part = conversationOf(work);
    if (phase !== "stopped" && phase !== "cancelled" || !part.taken) return;
    const mine = this.#stopping.delete(run);
    if (!mine && !stoppedByPerson(round)) return;
    void (mine ? this.#ended(part) : this.#stoppedThere(work, part.session_id!, run)).catch(error => failures.failed(work.work_id, error));
  }
  async #stoppedThere(work: StoredWork, session: string, run: string): Promise<void> {
    const { boards } = (await this.ports.host()).adapter(RUNTIME).collaboration!;
    await boards!.handouts.load(session);
    if (!theirOwn(boards!, session, run)) await this.stopped(work);
  }

  /** `person`: they stopped it, not the Assistant. */
  #ended(part: DispatchConversation, person?: string): Promise<void> { return this.dispatches.endOpen(part, "This subtask was stopped", person); }

  /** The person stopped a part in another plugin, whether a round of it was under way or it only waited there. */
  async stopped(work: StoredWork): Promise<void> {
    const part = conversationOf(work);
    if (!part.taken) return;
    if (part.held !== "stopped") this.ports.store.update(this.ports.actorId, work.work_id, null, { continuation_hold: "stopped" }, false);
    await this.#ended(part, this.ports.actorId);
  }

  /** The delegation tools of a round of `parent`; none for one that was itself handed out. */
  of(parent: StoredWork): AgentDelegation | undefined { return this.dispatches.tools(conversationOf(parent)); }

  /** The delivery report of a round of `work` (`deliveryOf`); none for a work that was handed no requirements. */
  delivery(work: StoredWork): AgentDelivery | undefined { return deliveryOf(this.ports, work); }

  /** Whom a scheduled turn of this work is to hand work to is looked up; what comes back asks the person once that turn is set, and names those they may be asked about again (`permitAhead`). */
  letAhead(workId: string, asked: { title: string; brief: string; folder?: string }, wanted: readonly string[], signal?: AbortSignal, sending?: { readonly workspace_id: string | null }): Promise<() => Promise<string[]>> {
    return this.dispatches.ahead(conversationOf(this.ports.store.get(this.ports.actorId, workId)), asked, wanted, signal, sending);
  }

  /** What a text that a hand-over card only names says now (`AgentToolReviewField.reads`). */
  given(work: StoredWork, at: string): Promise<(AssistantMaterial & { text: string }) | undefined> { return givenAt(this.ports, work.work_id, at); }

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

  /** The sub-tasks `work` handed out, as its board lists them, those another tool on this computer does among them. */
  async parts(work: StoredWork): Promise<NonNullable<AssistantWorkView["delegated"]>> {
    const tools = await this.#inTools(work);
    return [...await this.#worksOf(work), ...tools.map(({ handout: { part_id, title, outside: { tool, title: name, session_key, since } }, steps, state, problem }) => ({ work_id: part_id, title, state: state as AssistantWorkState, follow_ups: followUps(steps), created_at: since,
      steps: steps.map(({ node_id, session_id }) => ({ task_id: node_id, session_id: session_id! })), by: { title: name, tool: { entry_id: tool, ...(session_key ? { session_key } : {}), ...(problem ? { problem } : {}), ...this.#behind(work, part_id) } } }))];
  }
  /** Who is at work where a tool is to begin. This work's own reply is over in a moment, and nobody has to be told of that. */
  #behind({ session_id }: StoredWork, part_id: string): { behind?: string } {
    const round = this.slots.behindRound(part_id), other = this.slots.behind(part_id);
    const title = round ? round.session_id === session_id ? undefined : this.ports.pluginTitle?.(round.plugin_id) ?? undefined : other === undefined ? undefined : whenThere(() => this.ports.store.get(this.ports.actorId, other))?.title;
    return title ? { behind: title } : {};
  }

  /** The person ends one that another tool does, or takes back one that has not begun. */
  async stopTool({ session_id }: StoredWork, part_id: string, control: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">): Promise<void> {
    if (session_id) await this.ports.outside?.stop({ session_id }, part_id, control, this.ports.actorId);
  }
  /** Whether that session is one a tool made for a part of this work. */
  async inTool(work: StoredWork, session_key: string): Promise<boolean> {
    return (await this.#inTools(work)).some(({ handout }) => handout.outside.session_key === session_key);
  }
  /** Whether another tool has a part of this work that is not over. */
  async toolsAt({ session_id, taskboard_id }: StoredWork): Promise<boolean> { return Boolean(session_id && taskboard_id && (await this.ports.outside?.open(session_id))?.length); }
  /** What other tools have of this work; nothing for one that has no task board to hand out from. */
  async #inTools({ session_id, taskboard_id }: StoredWork) { return session_id && taskboard_id ? await this.ports.outside?.parts(session_id) ?? [] : []; }
  async #worksOf(work: StoredWork): Promise<NonNullable<AssistantWorkView["delegated"]>> {
    return (await this.dispatches.parts(conversationOf(work))).flatMap(({ part, steps, state, follow_ups }) => {
      // One that could not start is discarded, and may be gone since its record was read.
      const child = whenThere(() => this.ports.store.get(this.ports.actorId, part.id));
      return !child || child.archived ? [] : [{ work_id: part.id, title: part.title, state: state as AssistantWorkState, follow_ups, created_at: child.created_at,
        ...(steps.length ? { steps: steps.map(step => ({ task_id: step.node_id, session_id: step.session_id! })) } : {}), ...(part.taken_back ? { taken_back: true } : {}),
        ...(child.serves?.length ? { serves: child.serves.map(one => ({ ...one })) } : {}), ...(child.line_event ? { line_event: true as const } : {}) }];
    });
  }

  /**
   * What another AI found in the parts of `work`, each with the one of `rounds` its result came back to, as the record of what each round was told says. Of a result
   * that came back to another round, or to none yet, nothing is said here, and its record is not read.
   */
  async looks(work: StoredWork, rounds: readonly Pick<AssistantRound, "run_id">[]): Promise<AssistantPartLook[]> {
    const adapter = (await this.ports.host()).adapter(RUNTIME), { secondLook } = adapter;
    if (!secondLook || !work.session_id || !rounds.length) return [];
    const of = conversationOf(work), parts = await this.dispatches.parts(of), told = parts.length ? adapter.collaboration?.boards?.handouts.told(work.session_id) ?? [] : [], shown = new Set(rounds.map(one => one.run_id));
    // What the latest round read by itself is on the record only as the next begins.
    const latest = parts.length ? await this.dispatches.returns.latest(of) : null, itself = latest?.activity.flatMap(step => step.read_delegated_runs ?? []) ?? [];
    const cameTo = (ended: string) => told.flatMap(one => one.read?.delivered.includes(ended) ? [one.read.run_id] : one.delivered.includes(ended) && one.run_id ? [one.run_id] : [])[0] ?? (itself.includes(ended) ? latest!.ref.run_id : undefined);
    const found = await Promise.all(parts.flatMap(({ part, steps }) => part.taken_back || !part.session_id ? [] : steps.flatMap(({ attempt_run }) => {
      const run_id = attempt_run && cameTo(attempt_run);
      return !run_id || !shown.has(run_id) ? [] : [(async (): Promise<AssistantPartLook[]> => {
        const look = await secondLook({ session_id: part.session_id!, run_id: attempt_run! }, true).catch(() => undefined), by = part.taken && this.ports.pluginTitle?.(part.taken.plugin_id);
        return shownLook(look) ? [{ run_id, work_id: part.id, ...(by ? { by: { id: `plugin:${part.taken!.plugin_id}`, title: by } } : {}), look: look! }] : [];
      })()];
    })));
    return found.flat();
  }
  /** The person leaves one of these findings as it is, or takes it up again. */
  async settleLook(work: StoredWork, { part_id, finding, waived }: AssistantPartLookWord): Promise<void> {
    const part = (await this.dispatches.parts(conversationOf(work))).find(one => one.part.id === part_id && !one.part.taken_back)?.part, run_id = part && this.dispatches.scene.latestRun(part);
    if (!part?.session_id || !run_id || typeof finding !== "string" || typeof waived !== "boolean") throw assistantErrors.not_found("No such finding", { key: "common.error.invalid" });
    await (await this.ports.host()).adapter(RUNTIME).settleFinding?.({ session_id: part.session_id, run_id }, finding, waived);
  }

  /** What `work` handed out, each as it stands now. `works_for`: the round it is at work for, if not for the person. */
  async handedOut(work: StoredWork) {
    return Promise.all((await this.dispatches.parts(conversationOf(work))).map(async one => ({ ...one, works_for: (await this.#worksFor(one))?.run_id })));
  }

  /** Whom the person named with their last words and nothing was given to since: neither handed out nor called back in the round those opened, or in one the Host went on with. */
  async notHanded(work: StoredWork): Promise<AssistantNamed[]> {
    const rounds = this.ports.store.rounds(work.work_id), last = rounds.filter(round => !round.written_by).at(-1);
    if (!last) return [];
    const after = rounds.slice(rounds.indexOf(last)), named = [...new Map([last.hand_to ?? [], ...after.flatMap(({ added = [] }) => added.map(one => one.hand_to ?? []))].flat().map(one => [one.id, one])).values()];
    if (!named.length) return [];
    const since = new Set(after.map(round => round.run_id)), given = [...await this.dispatches.parts(conversationOf(work)), ...await this.#inTools(work)].flatMap(({ handout: { role, instruction_run, called_by, calls = [] } }) =>
      [instruction_run, called_by?.run_id, ...calls.map(call => call.run_id)].some(run => run !== undefined && since.has(run)) ? [role] : []);
    return named.filter(({ id }) => !given.some(role => namesRole(id, role)));
  }

  /** What this part waits for the person on: their yes, by the session that asks for it, or their answer, by the round that asks. */
  async waiting(work_id: string): Promise<{ approval_in: string } | { run: AgentRunView } | undefined> {
    const { scene, returns } = this.dispatches, part = scene.conversation(work_id), waits = part && await returns.waitsOnPerson(part);
    return waits && "approval" in waits ? { approval_in: part!.session_id! } : waits;
  }

  /** Whether a part of `work` stands still for the person: for an answer that is theirs to give, or for their yes, also to something a sub-task of the part is about to do. */
  async partsAsk(work: StoredWork): Promise<boolean> {
    if (!work.session_id) return false;
    const [view] = await (await this.ports.host()).adapter(RUNTIME).collaboration?.read(ownerOf(work), work.session_id) ?? [];
    return view?.asks_approval === true || (await this.dispatches.returns.waiting(conversationOf(work))).length > 0;
  }

  /** Whether a part that one of these rounds of `work` handed out, or last called back, has not ended yet. */
  async underWay(work: StoredWork, rounds: readonly string[]): Promise<boolean> {
    return (await this.handedOut(work)).some(({ works_for, state }) => works_for !== undefined && rounds.includes(works_for) && !PART_ENDED.includes(state));
  }

  /** The round of `work` that the part done in this session is at work for, now or as of its round `run`. */
  async worksFor(work: StoredWork, session: string, run?: string): Promise<AgentRunRef | undefined> {
    const { handouts } = await this.#boards(), parent = conversationOf(work);
    if (!parent.session_id) return undefined;
    await handouts.load(parent.session_id);
    const found = handouts.of(parent.session_id).flatMap(handout => { const part = this.dispatches.scene.conversation(handout.part_id); return part?.session_id === session ? [{ part, handout }] : []; })[0];
    return found && this.#worksFor(found, run);
  }

  /** Who spoke in a part the Assistant does itself, its own rounds say; in one another plugin does, the runtime. */
  async #worksFor({ part, handout }: { readonly part: DispatchConversation; readonly handout: AgentHandout }, run?: string): Promise<AgentRunRef | undefined> {
    if (part.taken_back || part.archived) return undefined;
    if (!part.taken) return worksFor(this.ports.store.rounds(part.id).map(({ run_id, text, written_by }) => ({ run_id, ...(written_by === "host" ? {} : { given: { text, person: !written_by } }) })), handout, run);
    const { handouts } = await this.#boards();
    await handouts.load(part.session_id!);
    return worksFor(handouts.session(part.session_id!)?.rounds, handout, run);
  }
  async #boards(): Promise<AgentConversationBoardPort> {
    const boards = (await this.ports.host()).adapter(RUNTIME).collaboration?.boards;
    if (!boards) throw delegationError("unsupported", "delegateBoard", "No task graph for delegation", { key: "common.error.invalid" });
    return boards;
  }

  /** Whether an accepted part still waits for its turn to start, as the page shows it. */
  async waitsForTurn(work: StoredWork): Promise<boolean> { return Boolean(work.delegated_by && (await this.dispatches.handout(conversationOf(work)))?.pending); }

  /** What such a part will begin with and what it waits for; none for one that does not wait. */
  async inLine(work: StoredWork): Promise<AssistantPartInLine | undefined> {
    const pending = work.delegated_by && (await this.dispatches.handout(conversationOf(work)))?.pending;
    if (!pending) return undefined;
    const ahead = this.slots.behind(work.work_id), title = ahead === undefined ? undefined : whenThere(() => this.ports.store.get(this.ports.actorId, ahead))?.title;
    return { ...(pending.original ? { person_said: pending.original.said.map(({ text }) => text) } : {}), brief: pending.brief, ...(ahead === undefined ? {} : { behind: title ? { title } : {} }) };
  }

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

  hold(work: StoredWork, control: AgentActionReviewControl): Promise<void> { return this.dispatches.hold(conversationOf(work), control, this.ports.actorId); }

  async roundEnded(work: StoredWork): Promise<void> {
    if (work.delegated_by) this.ports.subtaskReports?.kick(work.work_id);
    await this.dispatches.returns.roundEnded(conversationOf(work));
  }

  /** What goes back to `parent` now that its wait for its parts is over: what its next round opens with, and the check that it still holds. */
  async handedBack(parent: StoredWork, latest: AgentRunView | null): Promise<{ event: HandBackEvent; assertCurrent(): void } | undefined> {
    const back = await this.dispatches.returns.handedBack(conversationOf(parent), latest);
    return back && { event: { source: "handback", results: back.results, pending: back.pending }, assertCurrent: back.assertCurrent };
  }
  nothingBack(parent: StoredWork, wait: AgentCollaborationWait) { return this.dispatches.returns.nothingBack(conversationOf(parent), wait); }

  /** The Host started: works whose parts all came back while it was away go on now. */
  async attach(signal?: AbortSignal): Promise<void> {
    const works = this.ports.store.list(this.ports.actorId);
    for (const work of works) {
      const part = conversationOf(work);
      if (part.archived || part.taken_back) continue;
      if (part.taken) void this.#hear(part);
      else if (part.handed_on) void this.#stillOpen(work).catch(error => failures.failed(work.work_id, error));
    }
    await this.dispatches.returns.attach(works.filter(work => !work.delegated_by && work.taskboard_id).map(conversationOf), signal);
    if (!signal?.aborted && !this.dispatches.returns.over) this.ports.subtaskReports?.attach();
  }

  close(): void {
    this.dispatches.close();
    for (const off of this.#heard.values()) off();
    this.#heard.clear();
  }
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
    await port.invoke(acceptanceActions.deliver, { subject, version,
      summary: [input.summary, made.length ? readWorkbenchText("workbench.assistant.delivery-produced", undefined, textArgs({ items: listArg(made) })) : ""].filter(Boolean).join("\n"),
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
