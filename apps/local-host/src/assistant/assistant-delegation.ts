import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { roleKey } from "./assistant-characters.js";
import { cutHead, cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { MATERIAL_PART_UNITS } from "./assistant-material-parts.js";
import { broughtText } from "./assistant-send-materials.js";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { takeBackAssistantWork } from "./assistant-work-control.js";
import { numberArg, t, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { readWorkbenchText, sanitizeErrorForNotice } from "../ui-error-words.js";
import { activeLocale, DEFAULT_WEB_LOCALE, pageLocale } from "../web-locale.js";
import { eventBehind } from "./assistant-line-actions.js";
import { deliveryOf, handedBackLines, hangRequirements, readStanding, requirementsBrief, type WorkAcceptancePort } from "./assistant-delegated-delivery.js";
export type { WorkAcceptancePort } from "./assistant-delegated-delivery.js";
import { randomUUID } from "node:crypto";
import type { AgentConversationBoardPort, AgentBoardCell } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isTerminalAgentPhase, type AgentActionReviewControl, type AgentDelegatedWork, type AgentDelegation, type AgentDelivery, type AgentRunView, type AgentRuntimeAdapter, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantCharacter, AssistantCharacterRef, AssistantMaterial, AssistantSavedText, AssistantWork, AssistantWorkState, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantWords } from "./assistant-saved-text.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { identity } from "./assistant-relations.js";
import { assistantEndControl, holdAssistantWorkLifetime, inAssistantWorkEffect, stopOriginalRun } from "./assistant-work-permissions.js";
import { repeatingFailure } from "../host-log.js";
import type { AssistantStepGate } from "./assistant-step-gate.js";

const continueFailures = repeatingFailure("assistant", "hand_back_round_failed");

/**
 * How much one work may hand out: the Assistant's own product rule, defined here and nowhere else. `active` sub-tasks
 * going at once (the SDK's wait takes at most eight), `followUps` follow-ups on each, and `autoRounds` rounds the Host
 * writes in a row before the work stops and reports to the person (specs/work-line/contract-design.md §9, §10). There is
 * no cap on how many a work hands out in all: a conversation stands for as long as the person keeps it, and what it spends
 * is bounded by the usage caps.
 */
export const DELEGATION_LIMITS = { active: 5, followUps: 2, autoRounds: 8 } as const;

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
/** A part's steps on its delegating work's graph: the one it was handed out as, and those named after it (follow-ups, the person's rounds). */
const partSteps = (nodes: readonly AgentBoardCell[], child: StoredWork) => nodes.filter(node => node.node_id === child.delegated_by!.node_id || node.node_id.startsWith(`${child.delegated_by!.node_id}.`));
/** A part with a step not yet ended still has something to do, or waits on the person: its delegating work waits for it. */
const open = (steps: readonly AgentBoardCell[]) => steps.filter(step => !ENDED.includes(step.state));
const followUps = (steps: readonly AgentBoardCell[]) => steps.filter(step => /\.f\d+$/.test(step.node_id)).length;
const TAKEN_BACK_NOTE = "用户把这个子任务收回到这项工作：它已停下，已产出的保留。";
const WAITS_FOR_PARTS = "等交出去的子任务有结果，再接着做这项工作";
/** The latest-ended step of a part's steps. */
const lastEnded = (steps: readonly AgentBoardCell[]) => steps.filter(step => step.ended_at).sort((a, b) => a.ended_at!.localeCompare(b.ended_at!)).at(-1);

/** What delegation needs from the Assistant service: its store and the round starts, state reads and checks it already has. */
interface DelegationPorts {
  /** 「每步先问我」 (PWA-156): whether the hand-back may start now, or waits for the person's yes. */
  stepGate?: Pick<AssistantStepGate, "pass">;
  store: AssistantStore;
  actorId: string;
  host(): Promise<AgentHost>;
  characters?(project: LocalHostProjectReference | null): Promise<CharacterRoleCatalog | null>;
  stateOf(host: AgentHost, work: StoredWork): Promise<AssistantWorkState>;
  latestRun(host: AgentHost, work: StoredWork): Promise<AgentRunView | null>;
  /** The work's latest reply in its own words, if it gave one. */
  lastReply(work: StoredWork): Promise<string | undefined>;
  chooseCharacter(work: StoredWork, choice: AssistantCharacterRef, assertCurrent: () => void): Promise<StoredWork>;
  /** The events the work line shows to this work, read with the work's own authority; absent or refused, a sub-task cannot be hung on an event. */
  lineEvents?(work: StoredWork): Promise<ReadonlyArray<{ kind: string; id: string }>>;
  /** Requirements and acceptance for a work's own object, called as that work. Absent (or undefined for this work): sub-tasks carry no item-by-item requirements. */
  acceptance?(work: StoredWork, signal?: AbortSignal): Promise<WorkAcceptancePort | undefined>;
  /** Start (or add to) a round of this work; `host` marks words the Host wrote. `request` makes the start happen once. */
  dispatch(work: StoredWork, text: string, materials: AssistantMaterial[], writtenBy: "assistant" | "host", request?: string, stillCurrent?: () => boolean): Promise<unknown>;
  read(workId: string): Promise<AssistantWorkView>;
  /** Tell the person, once per key. */
  notify(work: StoredWork, text: AssistantSavedText, key: string): void;
  subtaskReports?: { kick(workId: string): void; attach(): void };
}

/**
 * A professional role, when asked for: exactly one the person can choose here now, by its id (or a title only it has) — never a
 * stand-in, and never a guess between two of the same name.
 */
function delegationRole(catalog: CharacterRoleCatalog | null, wanted: string): AssistantCharacter {
  const all = catalog ? [...catalog.members.map(item => ({ ref: { kind: "project" as const, member_id: item.role.current.member_id }, title: item.title, available: item.availability.available, character_id: item.role.current.original.character_id })),
    ...(catalog.in_project ? [] : catalog.originals.map(item => ({ ref: item.ref, title: item.title, available: item.availability.available, character_id: item.ref.character_id })))] : [];
  const byId = all.filter(item => roleKey(item.ref) === wanted), named = byId.length ? byId : all.filter(item => item.title === wanted);
  if (!named.length) throw assistantErrors.not_found(`没有「${wanted}」这个专业角色（只能用「可委托的专业角色」里列出的）；没有换成别的角色`);
  if (named.length > 1) throw assistantErrors.invalid(`叫「${wanted}」的角色不止一个，请用它的 id：${named.map(item => roleKey(item.ref)).join(t.text("common.list.separator"))}`);
  const found = named[0]!;
  if (!found.available) throw assistantErrors.character_unavailable(`角色「${found.title}」现在不能用（已停用或还没保存成版本）；没有换成别的角色`);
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
 * key like any other round (its current authority, the shared token cap, its reviews). It does not go on when the person
 * stopped it (the continuation is held for them), when its round failed or stopped, or when the only news is a sub-task
 * someone stopped; its next round takes the continuation up instead. A start that is refused tells the person why and
 * is not tried again by itself until the Host starts again. A part's result reaches the work as a material of the first
 * round that starts after the part ended.
 */
export class AssistantDelegations {
  /** Hand-back rounds being prepared, by work: the person's stop withdraws one. */
  readonly #continuing = new Map<string, { withdrawn: boolean }>();
  /** Continuations whose automatic start failed here: given back, they stay for the person's round (or the next Host). */
  readonly #refused = new Set<string>();
  #listening?: () => void;
  constructor(private readonly ports: DelegationPorts) {}

  /** The delegation tools of a round of `parent`; none for a work that was itself delegated (one level deep). */
  of(parent: StoredWork): AgentDelegation | undefined {
    if (parent.delegated_by) return undefined;
    const { store, actorId } = this.ports;
    // Its graph is opened just before its first round, after these tools were given to it.
    const graphOf = () => store.get(actorId, parent.work_id).taskboard_id ?? "";
    const own = (workId: string) => {
      const work = store.get(actorId, workId);
      if (!work.delegated_by || work.delegated_by.taskboard_id !== graphOf()) throw assistantErrors.scope("这不是这项工作委托出去的子任务");
      return work;
    };
    const view = async (work: StoredWork, nodes: readonly AgentBoardCell[], host?: AgentHost): Promise<AgentDelegatedWork> => {
      const state = await this.ports.stateOf(host ?? await this.ports.host(), work);
      const reply = work.session_id ? await this.ports.lastReply(work).catch(() => undefined) : undefined;
      const results = store.relations.forWork(identity(work)).filter(row => row.relation === "result").map(row => ({ kind: row.object.kind, id: row.object.id, revision: row.object.revision }));
      const requirements = await readStanding(this.ports, work);
      return { work_id: work.work_id, title: work.title, state, ...(reply ? { reply: cutWithEllipsis(reply, 1200, { prefixLength: 1200 }) } : {}),
        ...(results.length ? { results } : {}), follow_ups: followUps(partSteps(nodes, work)), ...(requirements ? { requirements } : {}),
        ...(work.delegated_by?.taken_back_at ? { taken_back: true, note: TAKEN_BACK_NOTE } : {}) };
    };
    return {
      start: async (input, signal) => {
        // As many texts as one Send carries: more is said, never dropped.
        const { round_materials: most, round_text_chars: inAll, material_text_chars: one } = CONVERSATION_ATTACHMENT_LIMITS;
        if ((input.materials?.length ?? 0) > most) throw assistantErrors.limit(`一个子任务最多带 ${most} 段文字：这一件没有开始。只带它需要的，或合并成更少的几段再委托`);
        // And as much text in all as one Send carries, counting each text as far as it is brought.
        const carried = (input.materials ?? []).reduce((sum, material) => sum + Math.min(typeof material?.text === "string" ? material.text.length : 0, one), 0);
        if (carried > inAll) throw assistantErrors.limit(`一个子任务带的文字合计最多 ${inAll} 个字符：这一件没有开始。只带它需要的部分再委托`);
        const host = await this.ports.host(), assertCurrent = await this.#holdParent(host, parent, signal);
        const graphs = await this.#graphs(host), taskboard_id = graphOf();
        // A professional role, when asked for: exactly one the person can choose here now — never a stand-in.
        const role = input.character ? delegationRole(this.ports.characters ? await this.ports.characters(parent.project_ref ?? null) : null, input.character) : undefined;
        const nodes = await graphs.read(taskboard_id);
        assertCurrent();
        const children = store.delegatedBy(actorId, { taskboard_id }, "any");
        if (children.filter(child => open(partSteps(nodes, child)).length).length >= DELEGATION_LIMITS.active) throw assistantErrors.limit(`已有 ${DELEGATION_LIMITS.active} 个子任务在办：这一件没有开始。告诉用户它在排队，等其中一个交回后再委托`);
        // Which event it is done for is its owner's record (the `serves` relation): only an event the line shows to this work's project.
        if (input.for_event) {
          const wanted = input.for_event;
          if (!parent.project_ref || !this.ports.lineEvents) throw assistantErrors.scope("个人工作没有事项线，子任务不能挂到事件上");
          const events = await this.ports.lineEvents(parent);
          assertCurrent();
          if (!events.some(event => event.kind === wanted.kind && event.id === wanted.id)) throw assistantErrors.not_found("事项线上没有这个事件（或这项工作读不到它）：子任务没有开始。先读事项线，用它给出的事件对象；不属于任何事件就不要带 for_event");
        }
        // Item-by-item requirements hang on the sub-task's own object, in its project (`modules/acceptance`); a personal work has
        // no such record, so there they are part of the brief and the round is told so.
        const listed = (input.requirements ?? []).slice(0, 20).map((item, index) => ({ id: `r${index + 1}`, statement: item.statement, ...(item.expected ? { expected: item.expected } : {}), requires_person: item.requires_person === true }));
        const hung = listed.length > 0 && Boolean(parent.project_ref && this.ports.acceptance);
        const node_id = `p-${randomUUID().slice(0, 12)}`;
        const child = store.create({ actor_id: actorId, title: cutHead(input.title, 80), scope: parent.scope, ...(parent.scope_title ? { scope_title: parent.scope_title } : {}),
          origin: { surface: "assistant", title: `「${parent.title}」委托` }, ...(parent.project_ref ? { project_ref: parent.project_ref } : {}),
          delegated_by: { taskboard_id, node_id, title: parent.title, acceptance: cutHead(input.acceptance, 2000), ...(hung ? { requirements: listed.length } : {}) },
          // Done for the event the round named; else, unless it is registered as an event of its own, for the event this work is (or is done for).
          ...(input.for_event ? { serves: [{ kind: input.for_event.kind, id: input.for_event.id }] } : input.track || !parent.project_ref ? {} : { serves: eventBehind(parent) }),
          ...(input.track && parent.project_ref ? { line_event: true as const } : {}) });
        // The texts a part is handed keep the rule for brought text: a longer one brings its beginning and its title says so.
        const materials: AssistantMaterial[] = (input.materials ?? []).map((material, index) => ({ material_id: `delegated-${index + 1}`, kind: "text",
          ...broughtText(cutHead(material.title, 200), material.text), explicit: true, source: { surface: "assistant", title: parent.title } }));
        try {
          // A conversation with a Character hands its parts to that Character unless it names another role: the task is done, and
          // reported back, by the one the person is talking to (WLN-40).
          const carrier = role?.ref ?? parent.character?.ref;
          const assigned = carrier ? await this.ports.chooseCharacter(child, carrier, assertCurrent) : child;
          // What being delegated means is the delegated role's own layer; the message is only this part's brief and its bar.
          // Written as the sub-task itself, before its first round: what it is measured against stands before it starts.
          if (hung) await hangRequirements(this.ports, child, listed, assertCurrent, signal);
          assertCurrent();
          await this.ports.dispatch(assigned, [`「${parent.title}」委托的子任务`, input.brief, `验收标准：${input.acceptance}`, requirementsBrief(listed, hung)].filter(Boolean).join("\n\n"), materials, "assistant", undefined, () => { assertCurrent(); return true; });
        } catch (error) {
          // A part that never started leaves no step behind on the graph.
          await graphs.end({ taskboard_id, node_id, note: "子任务没能开始" }).catch(() => undefined);
          store.discard(actorId, child.work_id); throw error;
        }
        const started = await view(store.get(actorId, child.work_id), await graphs.read(taskboard_id), host);
        return listed.length && !hung ? { ...started, note: "这是个人工作，逐项要求没有单独记录，已写进交办说明；结果回来后按它们自己核对" } : started;
      },
      // Waits on the graph's own changes (a part's step ends with its round), not on a timer.
      status: async (input, signal) => {
        const host = await this.ports.host(), graphs = await this.#graphs(host), taskboard_id = graphOf();
        const works = () => store.delegatedBy(actorId, { taskboard_id }).filter(work => !input.work_ids || input.work_ids.includes(work.work_id));
        await new Promise<void>(resolve => {
          const stop = graphs.watch(taskboard_id, () => look());
          const timer = setTimeout(() => finish(), Math.max(0, Math.min(50_000, input.wait_ms ?? 0)));
          const finish = () => { clearTimeout(timer); stop(); signal?.removeEventListener("abort", finish); resolve(); };
          const look = () => void graphs.read(taskboard_id).then(nodes => { if (works().every(work => !open(partSteps(nodes, work)).length)) finish(); }, finish);
          signal?.addEventListener("abort", finish, { once: true });
          if (signal?.aborted) finish(); else look();
        });
        const nodes = await graphs.read(taskboard_id);
        return Promise.all(works().map(work => view(work, nodes, host)));
      },
      follow_up: async (workId, text, signal) => {
        const child = own(workId), { taskboard_id, node_id } = child.delegated_by!;
        const host = await this.ports.host(), assertParent = await this.#holdParent(host, parent, signal), graphs = await this.#graphs(host);
        if (child.delegated_by?.taken_back_at) throw assistantErrors.invalid("用户已把这个子任务收回到这项工作，这部分由你在这里继续，不要再对它追加");
        if (child.archived) throw assistantErrors.invalid("用户已把这个子任务收起，不要再对它追加；还需要它时告诉用户，由用户先恢复它");
        const assertLifetime = await holdAssistantWorkLifetime(host, child);
        const assertCurrent = () => {
          assertParent(); assertLifetime?.(); store.permissionTransitions.assertWorkPermissionTransitionFree(child.work_id);
          if (own(workId).delegated_by?.taken_back_at) throw assistantErrors.state("这项子任务已被收回");
        };
        const steps = partSteps(await graphs.read(taskboard_id), child);
        if (open(steps).length || !child.session_id) throw assistantErrors.state("这个子任务还在做：先用 check-delegated-work 等它交回，再按验收标准追加");
        if (followUps(steps) >= DELEGATION_LIMITS.followUps) throw assistantErrors.limit(`已经追加过 ${DELEGATION_LIMITS.followUps} 次；仍达不到验收时停止它，并把实际情况告诉用户`);
        // A follow-up is a step of its own beside the part, named after it: an ended step is never reopened. The work waits for it too.
        const step = steps.length ? { taskboard_id, node_id: `${node_id}.f${followUps(steps) + 1}`, session_id: child.session_id, title: `追加：${cutHead(text.split("\n")[0]!, 60)}` }
          : { taskboard_id, node_id, session_id: child.session_id, title: child.title };
        await inAssistantWorkEffect(host.adapter(RUNTIME), { assertCurrent, beforeEffect: async () => assertCurrent() }, () => graphs.add({ ...step, wait_reason: WAITS_FOR_PARTS }));
        try { assertCurrent(); await this.ports.dispatch(child, text, [], "assistant", undefined, () => { assertCurrent(); return true; }); }
        catch (error) { await graphs.end({ taskboard_id, node_id: step.node_id, note: "追加没能开始" }).catch(() => undefined); throw error; }
        return view(store.get(actorId, child.work_id), await graphs.read(taskboard_id));
      },
      stop: async (workId, signal) => {
        const child = own(workId);
        const host = await this.ports.host();
        const assertCurrent = await this.#holdParent(host, parent, signal);
        const latest = await this.ports.latestRun(host, child);
        if (latest && !isTerminalAgentPhase(latest.phase)) {
          const control = assistantEndControl(store, child, { assertCurrent, beforeEffect: async () => assertCurrent() });
          await stopOriginalRun(host.adapter(RUNTIME), latest.ref, control);
          // The stopped child loses its pending approvals even if the parent stopped during settlement.
          host.reviews.cancelPending(latest.ref.run_id, "委托它的工作停止了这个子任务");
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
      if (added) await this.#graphs().then(graphs => graphs.end({ ...added, note: "这一轮没有开始", if_ready: true })).catch(() => undefined);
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
    const { title, acceptance, taken_back_at } = work.delegated_by;
    return { work_id: parent.work_id, title, acceptance, ...(taken_back_at !== undefined ? { taken_back_at } : {}) };
  }

  /** The sub-tasks `work` handed out, as its board lists them. */
  async parts(work: StoredWork): Promise<NonNullable<AssistantWorkView["delegated"]>> {
    const children = this.ports.store.delegatedBy(this.ports.actorId, work);
    if (!children.length) return [];
    const host = await this.ports.host(), nodes = await (await this.#graphs(host)).read(work.taskboard_id!);
    return Promise.all(children.map(async child => ({ work_id: child.work_id, title: child.title, state: await this.ports.stateOf(host, child), follow_ups: followUps(partSteps(nodes, child)), created_at: child.created_at,
      ...(child.delegated_by?.taken_back_at ? { taken_back: true } : {}), ...(child.serves?.length ? { serves: child.serves.map(one => ({ ...one })) } : {}), ...(child.line_event ? { line_event: true as const } : {}) })));
  }

  /** The person ends what of a part is not done: its round can no longer report on it (the generation moved on). */
  async #endOpen(work: StoredWork, note: string, control?: AgentActionReviewControl): Promise<void> {
    const host = await this.ports.host(), graphs = await this.#graphs(host), { taskboard_id } = work.delegated_by!;
    for (const step of open(partSteps(await graphs.read(taskboard_id), work))) {
      const end = () => graphs.end({ taskboard_id, node_id: step.node_id, note, actor_id: this.ports.actorId });
      if (control) await inAssistantWorkEffect(host.adapter(RUNTIME), control, end);
      else await end();
    }
  }

  async #holdParent(host: AgentHost, parent: StoredWork, roundSignal?: AbortSignal): Promise<() => void> {
    const { store, actorId } = this.ports, original = store.get(actorId, parent.work_id);
    const assertLifetime = await holdAssistantWorkLifetime(host, original), control = assistantEndControl(store, original);
    return () => {
      // The work can outlive the issuing round and start another in the same session.
      roundSignal?.throwIfAborted();
      store.permissionTransitions.assertWorkPermissionTransitionFree(parent.work_id); assertLifetime?.(); control.assertCurrent();
      const current = store.get(actorId, parent.work_id);
      if (current.archived || current.executor.kind !== "assistant" || current.session_id !== parent.session_id) throw assistantErrors.state("原工作已结束或转交");
    };
  }

  async #graphs(host?: AgentHost): Promise<AgentConversationBoardPort> {
    const graphs = (host ?? await this.ports.host()).adapter(RUNTIME).collaboration?.boards;
    if (!graphs) throw assistantErrors.unsupported("当前运行时没有工作的任务图，不能委派或跟进子任务");
    return graphs;
  }

  /**
   * The person takes a sub-task back into the work that delegated it: it stops if still running (what it made stays
   * with it), no more follow-ups go to it, and the delegating work's next round finishes that part itself. On the graph
   * the person ends what of the part is not done (its round can no longer report on it); nothing is handed to the
   * delegating work's session, whose rounds stand on its own root (§6.0k).
   */
  async takeBack(childId: string, caller?: AgentActionReviewControl): Promise<AssistantWorkView> {
    const child = this.ports.store.get(this.ports.actorId, childId);
    return takeBackAssistantWork(child, this.parentOf(child), { ...this.ports, endOpen: (work, control) => this.#endOpen(work, TAKEN_BACK_NOTE, control) }, caller);
  }

  /** The person closed an interrupted round of a part: what of it was not done ends as theirs, and its delegating work may go on. */
  async closed(work: StoredWork): Promise<void> {
    const parent = this.parentOf(work);
    if (!parent) return;
    await this.#endOpen(work, "用户核对后关闭了中断的一轮");
  }

  /** The person stopped `work`: what its sub-tasks hand back waits for the person's next round; it does not go on by itself. */
  async hold(work: StoredWork, control: AgentActionReviewControl): Promise<void> {
    control.assertCurrent();
    const preparing = this.#continuing.get(work.work_id);
    if (preparing) preparing.withdrawn = true;
    if (work.taskboard_id && !work.delegated_by) {
      const taskboard_id = work.taskboard_id, host = await this.ports.host(), graphs = await this.#graphs(host);
      await inAssistantWorkEffect(host.adapter(RUNTIME), control, () => graphs.hold({ taskboard_id, note: "用户停止了这项工作，子任务交回的结果等用户下一轮再看" }));
    }
  }

  /**
   * A round of the work ended: a part that came back while it ran, and that the round did not take up itself, goes on now.
   * The graph says once more which roots may go on; only this work's is acted on.
   */
  async roundEnded(work: StoredWork): Promise<void> {
    if (work.delegated_by) { this.ports.subtaskReports?.kick(work.work_id); return; }
    if (!work.taskboard_id) return;
    const graphs = await this.#graphs();
    graphs.onReady(ready => { if (ready.taskboard_id === work.taskboard_id) void this.#continued(ready); })();
  }

  /** A hand-back round of the work is being prepared: a stop may withdraw it. */
  isHandingBack(parentId: string): boolean { return this.#continuing.has(parentId); }

  /** What its sub-tasks handed back since its latest round began, as a material of the round that starts now. */
  async material(work: StoredWork): Promise<AgentTextMaterial | undefined> {
    if (work.delegated_by || !work.taskboard_id) return undefined;
    const host = await this.ports.host(), back = await this.#back(host, work);
    if (!back.length) return undefined;
    const lines = await Promise.all(back.map(({ child, state }) => handedBackLines(this.ports, child, state)));
    return { material_id: "handed-back", title: "子任务交回", text: cutHead([
      "下面这些子任务结束了，结果交回给这项工作；它们的答复是子任务自己说的，宿主没有核对过。带逐项要求的，核验与认可以平台的记录为准，没通过的项不要对用户说成完成：",
      ...lines].join("\n"), MATERIAL_PART_UNITS) };
  }

  /** The Host started: works whose parts all came back while it was away go on now (the SDK kept their continuations). */
  async attach(): Promise<void> { this.#listen(await this.#graphs()); this.ports.subtaskReports?.attach(); }

  /** A hand-back round that could not start leaves the work waiting: said once per work graph until one of its rounds starts again. */
  #continued(ready: { taskboard_id: string; request_key: string }): Promise<void> {
    return this.#continue(ready).then(() => continueFailures.worked(ready.taskboard_id), (error: unknown) => continueFailures.failed(ready.taskboard_id, error));
  }

  #listen(graphs: AgentConversationBoardPort): void {
    this.#listening ??= graphs.onReady(ready => void this.#continued(ready));
  }

  /** Parts not taken back that ended since the work's latest round began (none left open), how each ended, and its last step. */
  async #back(host: AgentHost, parent: StoredWork) {
    const since = this.ports.store.rounds(parent.work_id).at(-1)?.started_at;
    const children = since ? this.ports.store.delegatedBy(this.ports.actorId, parent).filter(child => !child.delegated_by?.taken_back_at) : [];
    if (!children.length) return [];
    const nodes = await (await this.#graphs(host)).read(parent.taskboard_id!);
    const back = children.flatMap(child => {
      const steps = partSteps(nodes, child), step = lastEnded(steps);
      return !open(steps).length && step && step.ended_at! > since! ? [{ child, step }] : [];
    });
    return Promise.all(back.map(async item => ({ ...item, state: await this.ports.stateOf(host, item.child) })));
  }

  /** Its parts are all back and its root may go on: the work goes on by itself in one round the Host writes, when it should. */
  async #continue(ready: { taskboard_id: string; request_key: string }): Promise<void> {
    const { store, actorId } = this.ports;
    const parent = store.list(actorId, { archived: "any", root_taskboard_id: ready.taskboard_id, limit: 1 })[0];
    if (!parent || parent.archived || parent.executor.kind === "plugin" || this.#continuing.has(parent.work_id) || this.#refused.has(ready.request_key)) return;
    const preparing = { withdrawn: false };
    this.#continuing.set(parent.work_id, preparing);
    try {
      const host = await this.ports.host(), latest = await this.ports.latestRun(host, parent);
      // Only after a round that ended well, and only for a result a part brought: one someone stopped waits for the person.
      const back = latest?.phase === "completed" ? await this.#back(host, parent) : [];
      if (!latest || !back.some(item => item.step.state !== "cancelled")) return;
      const stillCurrent = () => {
        const current = whenThere(() => store.get(actorId, parent.work_id)); // A store that cannot be read is thrown: the hand-back says so.
        return current !== null && !preparing.withdrawn && !current.archived && current.session_id === parent.session_id && store.rounds(parent.work_id).at(-1)?.run_id === latest.ref.run_id;
      };
      // Started once per continuation: the round's own start is under the continuation's request key (the binding's).
      const key = `hand-back-${ready.request_key.replace(/[^A-Za-z0-9-]/g, "-")}`.slice(0, 80);
      // So many rounds in a row that no person wrote: the work stops here and says so; the person's next word starts the count again.
      const auto = roundsOnItsOwn(store.rounds(parent.work_id));
      if (!stillCurrent()) return;
      if (auto >= DELEGATION_LIMITS.autoRounds) {
        this.#refused.add(ready.request_key);
        const locale = activeLocale() ?? pageLocale() ?? DEFAULT_WEB_LOCALE;
        const count = DELEGATION_LIMITS.autoRounds;
        const original = readWorkbenchText("workbench.assistant-notice.handoff-auto-limit", locale, textArgs({ count: numberArg(count, "decimal") }));
        this.ports.notify(parent, { label: assistantWords("workbench.assistant-notice.handoff-blocked", { title: parent.title }), original }, key);
        return;
      }
      if (this.ports.stepGate && !this.ports.stepGate.pass(parent, "hand-back", ready.request_key, latest.ref.run_id)) return;
      const nodes = await (await this.#graphs(host)).read(parent.taskboard_id!);
      const under = store.delegatedBy(actorId, parent).filter(child => !child.delegated_by?.taken_back_at && open(partSteps(nodes, child)).length).length;
      const names = back.map(item => `「${item.child.title}」`).join("");
      try {
        await this.ports.dispatch(parent, under
          ? `（子任务交回）${names}有结果了，还有 ${under} 个子任务在办。请核对交回的结果，按用户最新的要求判断接下来怎么做，并告诉用户进展；不用等其余的，它们办完会再告诉你。`
          : `（子任务都已交回）请核对${names}的结果，把这项工作接着做完。`, [], "host", key, stillCurrent);
      } catch (error) {
        this.#refused.add(ready.request_key);
        this.ports.notify(parent, { label: assistantWords("workbench.assistant-notice.handoff-blocked", { title: parent.title }), original: sanitizeErrorForNotice(error) }, key);
      }
    } finally { this.#continuing.delete(parent.work_id); }
  }
}

/** Where a round of `work` stands: its graph (from its first round on), or for a part, the step it stands on, if added for it. */
async function placeOn(graphsOf: () => Promise<AgentConversationBoardPort>, ports: DelegationPorts, work: StoredWork, assertCurrent: () => void): Promise<{ work: StoredWork; added?: { taskboard_id: string; node_id: string } }> {
  if (!work.session_id || !work.delegated_by && work.taskboard_id) return { work };
  const graphs = await graphsOf();
  if (!work.delegated_by) {
    const { taskboard_id } = await graphs.open({ session_id: work.session_id, title: work.title });
    assertCurrent();
    return { work: ports.store.update(ports.actorId, work.work_id, null, { taskboard_id }, false) };
  }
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
