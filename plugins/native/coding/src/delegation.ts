import { type AgentCapabilitySupport, type AgentCheckpoint, type AgentSubagentState, type AgentSubagentView, type AgentSessionMessage, agentHostCapabilities as agent, type AgentRunPhase, type AgentRunRef, type AgentSessionRef, type AgentSubagentConversation } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginActionClient, PluginStartContext, PluginJobControl, PluginKeptJob } from "@molis-ai/molis-work-contracts/platform/plugin";
import { materialArtifact, type CodingMaterial } from "./materials.js";
import { type CodingSessionRecord, tellSessionChanged } from "./store.js";
import type { CodingExecution } from "./routes.js";
import { codingActions, type CodingBeforeWrite } from "./route-entry.js";
import { asAttachment, isDelegation } from "./delegation-view.js";
import { codingData } from "./model-data.js";
import { codingText } from "./words.js";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/**
 * Subagents and checkpoints, as the user sees them.
 *
 * One separation runs through both: **the Runtime owns what happened, this
 * Plugin owns what the user made of it.** A child run that finished is the
 * Runtime's fact; whether its result is good enough is the user's, and it is
 * stored here. Folding the two together would let a completed run read as an
 * accepted one.
 */

/** The user's verdict on a child run's result. Absent means not judged yet. */
export type ChildAcceptance = "accepted" | "needs-work";

export interface SubagentRow {
  subagent_id: string;
  role_id: string;
  task: string;
  /** What the Runtime reports. Never derived from the user's verdict. */
  state: AgentSubagentState;
  result: string | null;
  workspace_path: string | null;
  /** The user's verdict, or undefined when they have not judged it. */
  acceptance?: ChildAcceptance;
  acceptance_notes?: string;
  /** Only a child that is still running can be cancelled. */
  can_cancel: boolean;
}

export interface CodingSubagentsView {
  available: boolean;
  unavailable_reason?: string;
  rows: SubagentRow[];
  /** Children that finished but nobody has judged yet. */
  awaiting_acceptance: number;
}

export interface SubagentsProjectionInput {
  support: AgentCapabilitySupport;
  children: readonly AgentSubagentView[];
  /** The user's stored verdicts, keyed by subagent id. */
  verdicts: Readonly<Record<string, { status: ChildAcceptance; notes: string }>>;
}

export function projectSubagents(input: SubagentsProjectionInput): CodingSubagentsView {
  if (input.support === "unsupported") {
    return {
      available: false,
      unavailable_reason: "这个运行时不支持子代理",
      rows: [],
      awaiting_acceptance: 0,
    };
  }
  const rows: SubagentRow[] = input.children.map((child) => {
    const verdict = input.verdicts[child.subagent_id];
    return {
      subagent_id: child.subagent_id,
      role_id: child.role_id,
      task: child.task,
      state: child.state,
      result: child.result,
      workspace_path: child.workspace_path,
      ...(verdict === undefined
        ? {}
        : { acceptance: verdict.status, acceptance_notes: verdict.notes }),
      can_cancel: child.state === "running",
    };
  });
  return {
    available: true,
    rows,
    // Completed is not accepted. A child that finished still needs a person to
    // say whether the work is good, and this count is what surfaces that.
    awaiting_acceptance: rows.filter((row) =>
      row.state === "completed" && row.acceptance === undefined).length,
  };
}

export type CheckpointsPhase = "unavailable" | "ready" | "empty";

export interface CheckpointRow extends AgentCheckpoint {
  /** True once this checkpoint has been restored in this session. */
  restored: boolean;
}

export interface CodingCheckpointsView {
  phase: CheckpointsPhase;
  unavailable_reason?: string;
  items: CheckpointRow[];
  /**
   * Whether a rewind may be started right now.
   *
   * False while a run is in flight: rewinding underneath a running agent would
   * change the ground it is standing on.
   */
  can_rewind: boolean;
  /** Why rewind is blocked, when it is. */
  blocked_reason?: string;
}

export interface CheckpointsProjectionInput {
  support: AgentCapabilitySupport;
  items: readonly AgentCheckpoint[];
  restored: readonly string[];
  run_in_flight: boolean;
}

export function projectCheckpoints(input: CheckpointsProjectionInput): CodingCheckpointsView {
  if (input.support === "unsupported") {
    return {
      phase: "unavailable",
      unavailable_reason: "这个运行时不支持检查点",
      items: [],
      can_rewind: false,
    };
  }
  const restored = new Set(input.restored);
  const items: CheckpointRow[] = input.items.map((item) => ({
    ...item,
    restored: restored.has(item.checkpoint_id),
  }));
  return {
    phase: items.length === 0 ? "empty" : "ready",
    items,
    can_rewind: items.length > 0 && !input.run_in_flight,
    ...(input.run_in_flight
      ? { blocked_reason: "这一轮还在跑，跑完才能回退" }
      : items.length === 0
        ? { blocked_reason: "还没有检查点" }
        : {}),
  };
}

// Merged from delegation-dispatch.ts
/** A known pre-dispatch failure may put the draft away; an uncertain dispatch keeps its original target and outbox. */
export async function dispatchCodingDelegation(context: PluginStartContext, execution: CodingExecution,
  record: CodingSessionRecord, input: { mine: string; task: string; title: string; untitled?: boolean; materials: CodingMaterial[]; hops: number; ttlMs: number },
  beforeWrite: CodingBeforeWrite, runtimeSession: (target: CodingSessionRecord) => Promise<string>,
  view: (letter: AgentSessionMessage, observed: AgentSessionMessage[], execution: CodingExecution) => unknown) {
  const { mine, task, title, materials, hops } = input;
  const projectId = context.project_id!, actions = codingActions(context, beforeWrite);
  await beforeWrite(); beforeWrite.assert_current();
  const at = new Date().toISOString();
  // The work happens in the Runtime of the session that asks (PG-054): the letter goes between two sessions of that one Runtime.
  // The title stays as given (or the untitled marker, which its first round names like any session's); that it was made for a
  // delegation is a fact of its own, drawn beside the title where it is shown (`sessionTitleText`, session-title.ts).
  let target = await execution.sessions.create(beforeWrite, { project_id: projectId, session_id: crypto.randomUUID(), title, untitled: input.untitled, delegated: true, runtime_id: record.runtime_id, at });
  let sent: AgentSessionMessage | undefined, dispatchStarted = false;
  try {
    await execution.sessions.inputs.write(beforeWrite,target.session_id,0,{draft:task});
    if (materials.length) {
      await beforeWrite(); beforeWrite.assert_current();
      context.services!.storage!.set(`materials:${target.session_id}`, JSON.stringify(materials));
    }
    // The work happens where the asking session works, with its model, unless the receiving person changes them.
    const configuration = execution.sessions.configuration(record.session_id);
    if (configuration !== null) await execution.sessions.saveConfiguration(beforeWrite, target.session_id, configuration);
    const theirs = await runtimeSession(target);
    await beforeWrite(); beforeWrite.assert_current();
    target = execution.sessions.get(projectId, target.session_id);
    dispatchStarted = true;
    sent = await actions.invoke(agent.sendPeopleMessage, [record.runtime_id, { from_session: mine, to_session: theirs, kind: "request", body: JSON.stringify({ title, task }),
      // The letter carries the fixed versions among them; live pieces travel only as the new session's materials.
      attachments: materials.flatMap(material => { const fixed = materialArtifact(material); return fixed ? [asAttachment(fixed)] : []; }), ttl_ms: input.ttlMs, hops }]);
    // The session made for it holds it as its draft: it has arrived.
    await beforeWrite(); beforeWrite.assert_current();
    const delivered = await actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, sent.message_id, "deliver", {}]);
    await beforeWrite(); beforeWrite.assert_current();
    return { delegation: view(delivered, [], execution), session: execution.sessions.get(projectId, target.session_id) };
  } catch (error) {
    if (!dispatchStarted) { await beforeWrite(); beforeWrite.assert_current(); await execution.sessions.archive(beforeWrite, projectId, target.session_id, new Date().toISOString()); throw error; }
    // Dispatch may already have flushed. Observe that same target and letter; never make another to compensate.
    await beforeWrite(); beforeWrite.assert_current();
    const observed = await actions.invoke(agent.readMessages, [record.runtime_id, mine]).catch(() => [] as AgentSessionMessage[]);
    await beforeWrite(); beforeWrite.assert_current();
    sent = observed.find(letter => isDelegation(letter) && letter.from_session === mine && letter.to_session === target.runtime_session_id) ?? sent;
    return { session: target, delegation: sent ? view(sent, observed, execution) : null, delivery_unconfirmed: !sent || sent.state === "queued" };
  }
}

/** A session made for a delegation starts on it with its first round: that is its acceptance. */
export const startDelegation = async (record: CodingSessionRecord, actions: PluginActionClient, runtimeSession: string) => {
  const letters = await actions.invoke(agent.readMessages, [record.runtime_id, runtimeSession]);
  const incoming = letters.filter(letter => isDelegation(letter) && letter.to_session === runtimeSession).at(-1);
  if (!incoming || !["delivered", "accepted"].includes(incoming.state) || (incoming.history ?? []).some(entry => entry.event === "started")) return;
  if (incoming.state === "delivered") await actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, incoming.message_id, "accept", { note: codingText("coding.delegation.accepted-on-start") }]);
  await actions.invoke(agent.actOnPeopleMessage, [record.runtime_id, incoming.message_id, "record", { event: "started" }]);
};

// Merged from retry-subagent.ts
/** A live parent gets only the Host's verified assignment. The historical opening remains display-only. */
type RetryChild = Pick<AgentSubagentView, "subagent_id" | "role_id" | "continuation_task" | "error"> & { state: string };
export function codingRetryRequest(child: RetryChild): MaterialText {
  return codingData("retry_subagent", {
    subagent_id: child.subagent_id, role_id: child.role_id, state: child.state, error: child.error,
    task: child.continuation_task?.status === "available" ? child.continuation_task.text : null,
  });
}

// Merged from subtask-follow.ts
interface Wanted { readonly sessionId: string; readonly session: AgentSessionRef; readonly run: AgentRunRef; readonly childId: string }

/** The phases in which a child works on by itself; in any other it has ended or parks until the person acts (C-12). */
const WORKING: ReadonlySet<AgentRunPhase> = new Set(["starting", "running", "compacting"]);
/**
 * How many children are followed at once. Each follower holds one of the installation's Agent Host waits, which a round's own
 * follower and the pages' live reads also need; the rest wait their turn here.
 */
export const SUBTASK_FOLLOWERS = 2;

/**
 * A person set a subagent going again (a retry, more attempts, an answer or a follow-up): until that child settles, each change to it is
 * told to the parent session's pages. The followers run in the activation's `follow` job, kept when the activation starts (the platform
 * keeps a job only from `start()`, a command or a job; the subagent routes are none of these), as the installation (PG-038); they end
 * with the activation. A route only names the child; one follower per child, and one that sees nothing move after the child settled ends.
 */
export function codingSubtaskFollow(context: PluginStartContext) {
  const wanted = new Map<string, Wanted>();
  let job: PluginKeptJob | undefined, nudge: (() => void) | undefined;
  const followOne = async (control: PluginJobControl, { sessionId, session, run, childId }: Wanted) => {
    let since: string | null = null, first: string | null = null;
    while (!control.signal.aborted) {
      const waited: { version: string; view: AgentSubagentConversation } = await context.services!.actions!.invoke(agent.waitSubagentConversation,
        [session, run, childId, since, 25_000], { signal: control.signal, beforeEffect: control.beforeEffect, assert_authority_current: control.assert_authority_current });
      control.signal.throwIfAborted();
      const moved = since !== null && waited.version !== since;
      if (moved) tellSessionChanged(context, sessionId);
      first ??= waited.version;
      // Stopped working since the command (it moved, or a whole wait passed with nothing moving): ended, or parked on a question,
      // a review or a pause that only the person's next command sets going again (which follows it anew).
      if (!WORKING.has(waited.view.phase) && (waited.version !== first || since !== null && !moved)) return;
      since = waited.version;
    }
  };
  const supervise = async (control: PluginJobControl) => {
    const following = new Map<string, Promise<void>>();
    try {
      while (!control.signal.aborted) {
        // A child already followed keeps its request until that follower ends, so one that ends just as the child is set going
        // again is followed anew; past the limit, requests wait for a follower to end.
        for (const [key, child] of wanted) {
          if (following.has(key) || following.size >= SUBTASK_FOLLOWERS) continue;
          wanted.delete(key);
          const task: Promise<void> = followOne(control, child)
            .catch(() => undefined)
            .finally(() => { if (following.get(key) === task) following.delete(key); nudge?.(); });
          following.set(key, task);
        }
        if (control.signal.aborted) break;
        // Idle until a route names a child, or the job stops: the listener goes with the wait it ends.
        await new Promise<void>(resolve => {
          if (control.signal.aborted) { resolve(); return; }
          const done = () => { nudge = undefined; control.signal.removeEventListener("abort", done); resolve(); };
          nudge = done; control.signal.addEventListener("abort", done, { once: true });
        });
      }
    } finally {
      await Promise.allSettled([...following.values()]);
    }
  };
  /** Keeps the `follow` job that holds the followers, when none runs; where the platform refuses it, the next activation start keeps it. */
  const keep = () => {
    if (job || !context.services?.background || !context.services.actions) return;
    try {
      const kept = job = context.services.background.keep("follow", supervise);
      void kept.done.catch(() => undefined).finally(() => { if (job === kept) job = undefined; });
    } catch { /* Not kept from here. */ }
  };
  const follow = (sessionId: string, session: AgentSessionRef, run: AgentRunRef, childId: string) => {
    wanted.set(`${run.run_id}:${childId}`, { sessionId, session, run, childId });
    keep();
    nudge?.();
  };
  return { keep, follow };
}
