import { boardGoal, goalOf, measuredFromHere } from "./prologue-goal.js";
import type { Runtime } from "@prologue/sdk";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import type { PrologueRuntimePort } from "./prologue.js";
import { PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";
import { type ConversationBoards, ENDED_CELL } from "./prologue-conversation-board.js";
import type { PrologueEffects } from "./prologue-effects.js";
import { queuedForLater } from "./prologue-execution-reminders.js";
import type { createPrologueMcpLibrary } from "./prologue-mcp.js";
import { originalInputIdByKey, readOriginalInput, resolveOriginalInput, sessionNotifier } from "./prologue-model-switch.js";
import { answersTo, type RoundNetwork } from "./prologue-network.js";
import type { RoundState } from "./prologue-node-kit.js";
import { forgetKept } from "./prologue-pictures.js";
import { acknowledgeWrites, checkHandoffWrite, type createPrologueRecovery, handoffWrites, parentsFirst, purgeConversations, queuedInput, readHandoffWrite } from "./prologue-recovery.js";
import { sameSessionOwner, SESSION_INDEX_SCHEMA, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";
import { sessionSearchPort } from "./prologue-session-search.js";
import { sayStopping } from "./prologue-common.js";
import { stageSupplement } from "./prologue-subagents.js";
import { heldByWrite, unsettledBelow } from "./prologue-unknown-writes.js";
import type { createWorkGraphs } from "./prologue-work-graphs.js";

/** Narrow slice of `PortDeps` required by session creation, lifecycle, teardown, and status reads. */
export interface SessionsPortDeps {
  readonly runtime: Runtime;
  readonly effects: PrologueEffects;
  readonly state: RoundState;
  readonly index: SessionIndexStore;
  readonly network: RoundNetwork;
  readonly mcpLibrary: ReturnType<typeof createPrologueMcpLibrary>;
  readonly conversationBoards: ConversationBoards;
  readonly workGraphs: ReturnType<typeof createWorkGraphs>;
  readonly recovery: ReturnType<typeof createPrologueRecovery>;
  readonly folderChecks: import("./prologue-checks.js").RoundChecks | undefined;
  readonly looks: Pick<import("./prologue-second-look.js").LookDesk, "stop">;
  readonly surfaces: () => Pick<import("./prologue-surfaces.js").PrologueSurfaces, "over"> | undefined;
}

const SETTLED_WAIT_CODES: ReadonlySet<string> = new Set([
  "TASKBOARD_CONFLICT", "TASKBOARD_CONTINUATION_CONFLICT", "TASKBOARD_NOT_FOUND", "TASKBOARD_STALE_GENERATION",
]);

const overWith = async (deps: SessionsPortDeps, { owner, conversation, ref }: SessionIndex) => { await deps.surfaces()?.over(owner.project_id, conversation ?? ref.id); };

/** The conversations another AI looked over this one's work in. Each began with a record on a round of it, so without one there is none to look for. */
async function looksAt({ index }: Pick<SessionsPortDeps, "index">, one: SessionIndex): Promise<SessionIndex[]> {
  if (!one.attempts.some(attempt => attempt.second_look)) return [];
  return (await index.listOf([one.owner])).found.flatMap(found => "index" in found && found.index.looks_over === one.ref.id ? [found.index] : []);
}

async function openIndexedSession(deps: SessionsPortDeps, ref: AgentSessionRef) {
  if (ref.runtime_id !== PROLOGUE_RUNTIME_ID) throw agentErrors.session_unknown("Execution session belongs to another runtime", { key: "common.error.invalid" });
  const index = await deps.index.read(ref.session_id);
  const session = index && await deps.runtime.sessions.open(index.ref);
  if (!index?.owner || !session || !["active", "archived"].includes(session.state)) throw agentErrors.session_unknown("Execution session missing or permanently closed", { key: "workbench.prologue.error.session-ended" });
  return { index, session };
}

async function carriedHandoffEffects(deps: SessionsPortDeps, ref: AgentSessionRef, owner: SessionIndex["owner"]) {
  const { index } = await openIndexedSession(deps, ref);
  if (!sameSessionOwner(index.owner, owner)) throw agentErrors.history_scope("Handoff belongs to another owner", { key: "common.error.forbidden" });
  return index.handoff_effects ?? [];
}

async function readSessionView(deps: SessionsPortDeps, ref: AgentSessionRef) {
  const { index, session } = await openIndexedSession(deps, ref);
  if (session.state !== "active" && session.state !== "archived") throw agentErrors.session_unknown("Execution session permanently closed", { key: "workbench.prologue.error.session-ended" });
  return { owner: { ...index.owner }, view: { session: { ...ref }, state: session.state } };
}

/** What a session is called, where it is a conversation of its own that is still kept. */
async function talkIn({ runtime }: Pick<SessionsPortDeps, "runtime">, index: SessionIndex): Promise<{ title: string; archived?: true } | undefined> {
  // A look at a conversation's work is that one's, as a sub-task's is its conversation's business; a part handed to a role is on the board it was handed out on, and one that went on in a later session is that one.
  if (index.looks_over || index.parent_run || index.continued_by || index.handed_from && !index.handed_from.taken_as) return undefined;
  // One call of the plugin's (`one_call`) is no conversation: what came of it is that call's answer.
  if (index.attempts.length && index.attempts.every(attempt => attempt.frozen.one_call)) return undefined;
  const state = (await runtime.sessions.open(index.ref))?.state;
  return state === "active" || state === "archived" ? { title: index.title, ...(state === "archived" ? { archived: true as const } : {}) } : undefined;
}

/** This session and the earlier sessions it continued from (`Sk..S1`), stopping on any cycle or missing index. */
async function conversationChain(deps: SessionsPortDeps, head: SessionIndex): Promise<SessionIndex[]> {
  const chain: SessionIndex[] = [head], seen = new Set([head.ref.id]);
  let current: SessionIndex | undefined = head;
  while (current?.continues && !seen.has(current.continues)) {
    seen.add(current.continues);
    const prior = await deps.index.read(current.continues);
    if (!prior) break;
    chain.push(prior);
    current = prior;
  }
  return chain;
}

/** Cancel every active wait across the given sessions synchronously (both board-step and session-scoped waits). */
async function cancelSessionWaits(deps: SessionsPortDeps, sessionIds: Iterable<string>) {
  const note = tryUiText("workbench.agent-host.board.closed-cancelled") ?? "This conversation ended and unfinished work was cancelled";
  for (const sessionId of sessionIds) {
    for (const wait of deps.runtime.waits.list({ session: sessionId, states: ["waiting"] })) {
      await deps.runtime.waits.cancel(wait.ref.id, note).catch((error: unknown) => {
        const code = errorCode(error) ?? "";
        if (SETTLED_WAIT_CODES.has(code) && deps.runtime.waits.get(wait.ref.id)?.state !== "waiting") return;
        throw error;
      });
    }
  }
}

/** Stop every live or queued descendant subagent belonging to this conversation chain (`C-09`). */
async function stopConversationSubagents(deps: SessionsPortDeps, chain: readonly SessionIndex[]) {
  const owners = new Set(chain.map(entry => entry.ref.id));
  const childSessions = new Set<string>();
  const cancelled = new Set<string>();
  for (;;) {
    const all = deps.runtime.subagents.list();
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const child of all) {
        if (owners.has(child.parentSession.id) && !owners.has(child.session.id)) {
          owners.add(child.session.id);
          childSessions.add(child.session.id);
          expanded = true;
        }
      }
    }
    const active = all.filter(child => owners.has(child.parentSession.id)
      && !cancelled.has(child.ref.id)
      && (child.state === "running" || child.queued !== undefined));
    if (!active.length) break;
    await cancelSessionWaits(deps, childSessions);
    const isQueued = (child: typeof active[number]) =>
      child.queued !== undefined || deps.state.childSlots.get(child.session.id)?.waiting() === true;
    // Withdraw queued/waiting descendants from admission queues first so releasing an active sibling's slot cannot launch them.
    for (const child of active) {
      if (!isQueued(child)) continue;
      const slot = deps.state.childSlots.get(child.session.id);
      if (slot) {
        deps.state.childSlots.delete(child.session.id);
        slot.release();
      }
    }
    const ordered = [...active].sort((a, b) => Number(isQueued(b)) - Number(isQueued(a)));
    for (const child of ordered) {
      cancelled.add(child.ref.id);
      deps.state.childActionControllers.get(child.session.id)?.abort();
      sayStopping(child.run.id);
      try {
        await deps.runtime.subagents.cancel(child.ref);
      } catch (error) {
        const code = errorCode(error);
        const current = deps.runtime.subagents.get(child.ref);
        if (code === "SUBAGENT_NOT_RUNNING" && (!current || (current.state !== "running" && current.queued === undefined))) continue;
        throw error;
      } finally {
        const slot = deps.state.childSlots.get(child.session.id);
        if (slot) {
          deps.state.childSlots.delete(child.session.id);
          slot.release();
        }
      }
    }
  }
  if (childSessions.size) await cancelSessionWaits(deps, childSessions);
}

/** The round running in the conversation, any surviving child subagents and a look the person asked for stop first; only then are its cells and waits cancelled (the board never stops a run). */
async function endConversationSession(deps: SessionsPortDeps, ref: AgentSessionRef) {
  const { index, session } = await openIndexedSession(deps, ref);
  await deps.looks.stop(ref);
  // A session the conversation went on from holds nothing any more: its board, goal and inputs are the later session's.
  if (index.continued_by) return { cancelled: [] };
  const chain = await conversationChain(deps, index);
  const chainIds = chain.map(entry => entry.ref.id);
  for (const session_id of chainIds) await deps.looks.stop({ session_id });
  const ended = await deps.conversationBoards.end(ref.session_id, async () => {
    for (const entry of chain) {
      const run = deps.state.liveSessions.get(entry.ref.id), active = run ? deps.state.activeRuns.get(run) : undefined;
      if (active?.live()) await active.stop?.();
    }
    await cancelSessionWaits(deps, chainIds);
    await stopConversationSubagents(deps, chain);
    if (session.state !== "active") return;
    // Before the steps go: cut off in between, the goal is still to reach, never reached by the ones already done.
    const held = await session.objective(), board = await deps.conversationBoards.read(ref.session_id), wanted = (await boardGoal(held, board, ref.session_id, deps.index))?.open ?? [];
    if (board.nodes.some(node => wanted.includes(node.id) && !ENDED_CELL.includes(node.state))) await session.setObjective(measuredFromHere(held!));
  });
  await cancelSessionWaits(deps, chainIds);
  // What the person wrote down as done stays theirs: the conversation goes on with it when it is taken up again.
  if (session.state === "active" && !goalOf(await session.objective())?.with_open_steps) await session.closeObjective();
  // It has ended whether or not the person's hooks for that could be read.
  await deps.folderChecks?.conversationEnded(ref.session_id).catch(() => undefined);
  return ended;
}

function sessionsLifecyclePort(deps: SessionsPortDeps): NonNullable<PrologueRuntimePort["sessions"]["lifecycle"]> {
  const read: NonNullable<PrologueRuntimePort["sessions"]["lifecycle"]>["read"] = ref => readSessionView(deps, ref);
  const end = (ref: AgentSessionRef) => endConversationSession(deps, ref);
  /**
   * Every conversation still open ends and loses its board first; then all are purged in one batch, each sub-task
   * without an index of its own along with the conversation that opened it. `owned`: parents first.
   */
  const erase = async (owned: readonly SessionIndex[]) => {
    for (const index of owned) {
      const ref = { runtime_id: PROLOGUE_RUNTIME_ID, session_id: index.ref.id };
      const session = await deps.runtime.sessions.open(index.ref);
      if (!session || session.state === "purged") continue;
      await end(ref);
      if (!index.continued_by) await deps.conversationBoards.remove(index.ref.id);
      await overWith(deps, index);
    }
    for (const id of await purgeConversations(deps, owned)) { deps.state.sessions.delete(id); deps.state.sourceLinks.delete(id); }
  };
  return {
    async handoffWrites(ref) {
      const { index } = await openIndexedSession(deps, ref);
      return handoffWrites(deps.runtime, index.ref.id, index.handoff_effects ?? []);
    },
    async readHandoffWrites(ref, owner) {
      const ids = await carriedHandoffEffects(deps, ref, owner);
      return Promise.all(ids.map(id => readHandoffWrite(deps.runtime, id)));
    },
    async checkHandoffWrite(ref, owner, id) {
      if (!(await carriedHandoffEffects(deps, ref, owner)).includes(id)) throw agentErrors.history_scope("Write outside this handoff", { key: "common.error.forbidden" });
      return checkHandoffWrite(deps.runtime, id);
    },
    async handoff(ref, key, title, writes) {
      const { index, session } = await openIndexedSession(deps, ref);
      // Strip unread platform execution reminders before handoff so none migrate into the successor's queue.
      await queuedForLater(index, session);
      // An archived source can only replay. The SDK verifies the key and returns the original list, including settled writes.
      const { sessionSuccessor: next, checkFirst } = await deps.runtime.handoffSession({ from: index.ref, idempotencyKey: key,
        boards: [], ...(session.state === "active" && writes && { acknowledgeUnknown: await acknowledgeWrites(deps.runtime, writes) }) })
        .catch(error => {
          if (error?.code === "RUNTIME_IDEMPOTENCY_CONFLICT")
            throw new ActionError("actions.conflict", "Session already handed off by another request", { text_key: "workbench.handoff.conflict" });
          throw error;
        });
      const saved = await deps.index.read(next.id);
      if (saved && !sameSessionOwner(index.owner, saved.owner)) throw agentErrors.session_unknown("Session successor owner changed", { key: "common.error.invalid" });
      const ids = checkFirst.map(item => item.effect.id);
      if (!saved) await deps.index.save({ schema: SESSION_INDEX_SCHEMA, ref: next, title, owner: index.owner, attempts: [], handoff_effects: ids, ...(index.heard_answers ? { heard_answers: index.heard_answers } : {}), ...(index.step_pause_mode ? { step_pause_mode: index.step_pause_mode } : {}) });
      deps.state.sessions.set(next.id, next);
      return { runtime_id: PROLOGUE_RUNTIME_ID, session_id: next.id, checkFirst: ids };
    },
    async readOwner(ref) {
      if (ref.runtime_id !== PROLOGUE_RUNTIME_ID || typeof ref.session_id !== "string" || !ref.session_id)
        throw agentErrors.session_unknown("Original session reference belongs to another runtime", { key: "common.error.invalid" });
      const saved = await deps.index.read(ref.session_id);
      if (!saved) return undefined;
      if (!saved.owner) throw agentErrors.session_unknown("Session index has no verifiable owner", { key: "common.error.invalid" });
      return { ...saved.owner };
    },
    observeWrites(refs, options) {
      if (refs.some(ref => ref.runtime_id !== PROLOGUE_RUNTIME_ID || typeof ref.session_id !== "string" || !ref.session_id))
        throw agentErrors.session_unknown("Source session reference belongs to another runtime", { key: "common.error.invalid" });
      return deps.effects.observeSessionWrites([...new Set(refs.map(ref => ref.session_id))], options);
    },
    read,
    async archive(ref) {
      const { index, session } = await openIndexedSession(deps, ref);
      await end(ref);
      if (session.state !== "archived") await session.archive();
      // One asked for since: from here on none begins (`LookDeskDeps.kept`).
      await deps.looks.stop(ref);
      // One that went on in a later session has left it the page.
      if (!index.continued_by) await overWith(deps, index);
      return (await read(ref)).view;
    },
    async unarchive(ref) {
      const { index, session } = await openIndexedSession(deps, ref);
      if (index.continued_by) throw agentErrors.session_busy("Conversation continues in a later session", { key: "workbench.handoff.closed" });
      if (session.state !== "active") await session.restore();
      return (await read(ref)).view;
    },
    end,
    async remove(ref) {
      const { index } = await openIndexedSession(deps, ref), ended = await end(ref);
      // Those of the sessions it went on from are this conversation's as well.
      for (let at: typeof index | undefined = index; at; at = at.continues && !index.continued_by ? await deps.index.read(at.continues) : undefined) for (const one of [at, ...await looksAt(deps, at)]) await forgetKept(deps.runtime, one);
      if (index.continued_by) return ended;
      await deps.network.handDown(ref.session_id, (await deps.conversationBoards.open(ref.session_id)).id);
      await deps.conversationBoards.remove(ref.session_id);
      await overWith(deps, index);
      return ended;
    },
    async erase(ref) {
      if (ref.runtime_id !== PROLOGUE_RUNTIME_ID) throw agentErrors.session_unknown("Session belongs to another runtime", { key: "common.error.invalid" });
      const index = await deps.index.read(ref.session_id);
      if (!index) return;
      if (index.continues || index.continued_by) throw agentErrors.session_busy("Conversation spans several sessions", { key: "workbench.handoff.closed" });
      const its = [index];
      // Its sub-tasks, and what another AI said of its work as it looked that over.
      for (const one of its) {
        for (const id of one.attempts.flatMap(attempt => (attempt.child_openings ?? []).map(({ session }) => session.id))) {
          const child = its.some(known => known.ref.id === id) ? undefined : await deps.index.read(id);
          if (child) its.push(child);
        }
        its.push(...await looksAt(deps, one));
      }
      // As in `remove`: what another plugin took of it goes on, and stays offline where this one was.
      const state = (await deps.runtime.sessions.open(index.ref))?.state;
      if (state && state !== "purged") await deps.network.handDown(ref.session_id, (await deps.conversationBoards.open(ref.session_id)).id);
      await erase(its);
    },
    async removeProject(projectId) {
      await erase(parentsFirst(await deps.index.ownedBy(projectId)));
      await deps.conversationBoards.removeProject(projectId);
      await deps.mcpLibrary.removeProject(projectId);
    },
  };
}

/** Sessions: created with their Host index, restored with their runs, read for their status only. */
export function sessionsPort(deps: SessionsPortDeps): PrologueRuntimePort["sessions"] {
  return {
    lifecycle: sessionsLifecyclePort(deps),
    create: (input, execution) => deps.effects.start(execution, async () => {
      const session = await deps.runtime.sessions.create();
      try { await deps.index.save({ schema: SESSION_INDEX_SCHEMA, ref: session.ref, title: input.title,
        owner: { project_id: input.project_id, plugin_id: input.plugin_id, install_id: input.install_id, actor_id: input.actor_id }, attempts: [],
        ...(input.role_id === undefined && input.directory === undefined ? {} : { next: { after: null, ...(input.role_id === undefined ? {} : { role_id: input.role_id }), ...(input.directory === undefined ? {} : { directory: input.directory }) } }),
        ...(input.session_item === undefined ? {} : { item_id: input.session_item }), ...(input.done_when === undefined ? {} : { done_when: input.done_when }), ...(input.asked_in === undefined ? {} : { branch_of: answersTo(deps.index, deps.conversationBoards.conversationOf, input.asked_in).flat() }), ...(input.looks_over === undefined ? {} : { looks_over: input.looks_over }), ...(deps.network.startsOffline(input.project_id) ? { network_off: true as const } : {}) }); }
      catch (error) {
        try {
          // Only this unpublished Session is eligible: a durable owner index is the Session acceptance point.
          if (!await deps.index.read(session.ref.id)) await deps.effects.detach(async () => session.purge(await session.previewPurge()));
        } catch (cleanup) { throw new AggregateError([error, cleanup], "Session rejected and cleanup incomplete"); }
        throw error;
      }
      deps.state.sessions.set(session.ref.id, session.ref);
      return session;
    }),
    restore: id => deps.recovery.restore(id),
    stageSupplement: (id, identity, facts, check) => stageSupplement(deps.index, id, identity, facts, check),
    originalInput: (id, input) => resolveOriginalInput(deps.index, id, input),
    readOriginalInput: ref => readOriginalInput(deps.index, ref),
    notify: sessionNotifier(deps.runtime, deps.index, deps.effects),
    async inputIdByKey(sessionId, key) {
      const index = await deps.index.read(sessionId), session = index && await deps.runtime.sessions.open(index.ref);
      return index && session ? originalInputIdByKey(index, session, key) : undefined;
    },
    async locateInput(sessionId, inputId) {
      const index = await deps.index.read(sessionId);
      if (!index) return undefined;
      const session = await deps.runtime.sessions.open(index.ref);
      const found = await session?.locateInput(inputId);
      if (!found) return undefined;
      if (found.state === "queued") return { state: "queued", input: queuedInput(index, found.input) };
      return found.state === "withdrawn" ? { state: "withdrawn" }
        : { state: "run", run: { session_id: sessionId, run_id: found.run.id } };
    },
    queued: id => deps.recovery.queued(id),
    unsettledWrite: id => heldByWrite(deps.runtime, deps.index, id),
    unsettledBelow: id => unsettledBelow(deps.runtime, { index: deps.index, handedOut: deps.workGraphs.port }, id),
    async listOf(...owners) {
      const { found, damaged } = await deps.index.listOf(owners);
      return { damaged, sessions: await Promise.all(found.map(async one => {
        const { id: session_id, owner, changed_at } = one;
        if ("unreadable" in one) return [{ owner, session_id, changed_at, unreadable: one.unreadable }];
        try {
          const talk = await talkIn(deps, one.index);
          return talk ? [{ ...talk, owner, session_id, changed_at }] : [];
        } catch (unreadable) { return [{ owner, session_id, changed_at, unreadable }]; }
      })).then(rows => rows.flat()) };
    },
    async listed(session_id) {
      const index = await deps.index.read(session_id), talk = index && await talkIn(deps, index);
      if (!talk) return undefined;
      const sessions = new Set([session_id]), left = [index];
      let whole = true;
      for (let at = left.pop(); at; at = left.pop()) for (const id of [at.continues, at.forked_from?.session]) {
        if (id === undefined || sessions.has(id)) continue;
        sessions.add(id);
        const before = await deps.index.read(id).catch(() => { whole = false; return undefined; });
        if (before) left.push(before);
      }
      return { ...talk, owner: { ...index.owner }, session_id, sessions: whole ? [...sessions] : null };
    },
    async conversationOf(session_id) {
      const index = await deps.index.read(session_id);
      if (!index) return undefined;
      let latest = index;
      for (const seen = new Set([session_id]); latest.continued_by && !seen.has(latest.continued_by);) {
        seen.add(latest.continued_by);
        const next = await deps.index.read(latest.continued_by);
        if (!next) break;
        latest = next;
      }
      return { conversation: index.conversation ?? index.ref.id, session_id: latest.ref.id, title: latest.title, owner: { ...index.owner } };
    },
    search: sessionSearchPort(deps),
    async readStatus(id) {
      const saved = await deps.recovery.restore(id, true);
      return saved ? { owner: saved.owner, recovery: saved.recovery, latest: saved.runs.at(-1), planned: saved.planned, goes_on_runs: saved.goes_on_runs, forked_from: saved.forked_from } : undefined;
    },
  };
}
