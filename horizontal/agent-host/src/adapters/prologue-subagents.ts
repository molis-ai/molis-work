import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AgentAnswerControl, AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { agentErrors } from "../errors.js";
import { canonicalCallerOpening, childGeneration } from "./prologue-session-opening.js";
import type { ChildAttemptOpening, ChildOpeningFact } from "./prologue-session-index.js";
import { isTerminalEventType, type Runtime, type SubagentHandle, type SubagentStartedObserver, type ExactRef, type ModelEvent, type Session } from "@prologue/sdk";
import type {
  AgentFrozenSubagentRole,
  AgentRunRef,
  AgentSubagentAttemptSummary,
  AgentSubagentRetrySource,
  AgentSubagentView,
  AgentStartExecution,
  AgentUsageCoverage,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { applyRunEvent, emptyPrologueStreamState, type PrologueStreamState } from "./prologue-stream.js";
import { subagentConversation } from "./prologue-subagent-conversation.js";
import { originalRunEvents } from "./prologue-original-inputs.js";
import type { PrologueRuntimePort } from "./prologue-ports.js";
import { planPrefix } from "./prologue-confirmed-plan.js";

export const SUBAGENT_DEFAULT_MAX_ATTEMPTS = 2;

export interface PrologueSubagentRoot {
  id: string;
  rootRef: ExactRef<"authorized-root">;
  path: string;
}

interface PrologueSubagentProvenance {
  path: string | null;
  roles: Array<[string, AgentFrozenSubagentRole]>;
  roots?: PrologueSubagentRoot[];
  errors?: Record<string, string>;
  child_openings?: ChildOpeningFact[];
  /** The parent round's plan revision: a child's cell id is shown as the plan's own step id. */
  plan_revision?: number;
  budgets?: Record<string, { max_attempts: number }>;
  person_openings?: Record<string, string>;
  retry_openings?: Record<string, ChildAttemptOpening>;
  nodes?: Record<string, string>;
}

export interface PrologueSubagentHooks {
  unconfirmedQueues?: WeakSet<SubagentHandle>;
  waitingForSlot?(session: string): boolean;
  defaultMaxTurns?: number;
  readQuestion?(parent: AgentRunRef, child: SubagentHandle, id: string, revision: number): Promise<AgentPendingQuestion | null>;
  answerQuestion?(parent: AgentRunRef, child: SubagentHandle, answer: AgentAnswerControl, fromParent?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentParentAnswer): Promise<"delivered" | "queued">;
  extendBudget?(run: AgentRunRef, subagentId: string, addAttempts: number): Promise<void>;
  continueChild?(input: {
    parentRun: AgentRunRef;
    child: SubagentHandle;
    baseTask: string;
    reason?: string;
    source?: AgentSubagentRetrySource;
    reservation?: string;
    actorId: string;
    attemptNumber: number;
    requestKey: string;
    text?: string;
    queued?: string[];
    execution?: AgentStartExecution;
  }): Promise<AgentRunRef>;
}

const sameRoot = (a: ExactRef<"authorized-root">, b: ExactRef<"authorized-root">) => a.id === b.id && a.revision === b.revision;

export interface PrologueSubagentProjection {
  session: Session;
  attempts: { ref: ExactRef<"run">; events: readonly ModelEvent[] }[];
  view: AgentSubagentView;
  personOpenings?: Record<string, string>;
  retryOpenings?: Record<string, ChildAttemptOpening>;
}

/** What a child's own ledger says, before the parent's provenance is laid over it. */
interface ChildLedgerFacts {
  /** `sealed`: the attempt's ledger has the SDK's terminal event, so it takes no more events. */
  attempts: { ref: ExactRef<"run">; sealed: boolean; terminal?: "completed" | "failed" | "cancelled"; usage?: AgentSubagentView["usage"]; stop_reason?: string }[];
  latest: Pick<PrologueStreamState, "activity" | "usage" | "stop_reason" | "error_code" | "stop_category" | "model_failure"> & { result: string | null };
  /** The first attempt's one caller opening; shown as the task only once the parent's provenance proves that generation. */
  opening: string | undefined;
}

async function readChildLedger(runtime: Runtime, child: SubagentHandle) {
  const session = await runtime.sessions.open(child.session);
  if (!session) throw agentErrors.session_unknown("Cannot read original subtask session", { key: "workbench.prologue.error.session-missing" });
  const attempts: PrologueSubagentProjection["attempts"] = [];
  for (const ref of child.attempts?.length ? child.attempts : [child.run]) attempts.push({ ref, events: await originalRunEvents(session, ref) });
  return { session, attempts };
}

function childLedgerFacts(attempts: PrologueSubagentProjection["attempts"]): ChildLedgerFacts {
  let latest = emptyPrologueStreamState();
  const summaries = attempts.map(({ ref, events }) => {
    const stream = emptyPrologueStreamState();
    for (const event of events) applyRunEvent(stream, event, null);
    latest = stream;
    const terminal = [...events].reverse().find(event => event.type === "completed" || event.type === "failed" || event.type === "cancelled")?.type as ChildLedgerFacts["attempts"][number]["terminal"];
    return { ref, sealed: events.some(event => isTerminalEventType(event.type)), ...(terminal ? { terminal } : {}),
      ...(stream.usage ? { usage: stream.usage } : {}), ...(stream.stop_reason ? { stop_reason: stream.stop_reason } : {}) };
  });
  return {
    attempts: summaries,
    latest: { activity: latest.activity, usage: latest.usage, stop_reason: latest.stop_reason, error_code: latest.error_code, stop_category: latest.stop_category,
      model_failure: latest.model_failure,
      result: latest.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text).join("\n\n") || null },
    opening: canonicalCallerOpening(attempts[0]!.events),
  };
}

function childView(
  run: AgentRunRef,
  child: SubagentHandle,
  provenance: PrologueSubagentProvenance,
  roles: ReadonlyMap<string, AgentFrozenSubagentRole>,
  defaultMaxTurns: number,
  { attempts, latest, opening }: ChildLedgerFacts,
  hooks: PrologueSubagentHooks,
): AgentSubagentView {
  const attemptSummaries: AgentSubagentAttemptSummary[] = attempts.filter(({ ref }) => ref.id !== child.unstartedRun).map(({ ref, terminal, usage, stop_reason }, idx, admitted) => {
    // An earlier attempt that left no terminal event did not finish: a retry replaced it.
    const state: AgentSubagentView["state"] = terminal ?? (idx === admitted.length - 1 ? child.state : "failed");
    const retry = idx === 0 ? undefined : provenance.retry_openings?.[ref.id];
    const error = provenance.errors?.[ref.id] ?? stop_reason;
    return { attempt: idx + 1, run_id: ref.id, state, ...(retry?.source ? { source: retry.source } : {}), ...(retry?.reason ? { reason: retry.reason } : {}),
      ...(usage ? { usage: structuredClone(usage) } : {}), ...(error ? { error } : {}) };
  });

  const role = childGrant(roles, child.character);
  if (!role) throw agentErrors.role_not_declared("Original subtask role provenance unavailable", { key: "common.error.invalid" });
  const root = child.workspace && provenance.roots?.find(entry => entry.id === child.workspace!.id && sameRoot(entry.rootRef, child.workspace!.rootRef));
  if (child.workspace && !root || provenance.roots?.length && !root) throw agentErrors.directory_unauthorized("Original subtask directory provenance unavailable", { key: "workbench.prologue.error.subtask-folder" });
  const task = childGeneration(provenance.child_openings ?? [], run.run_id, child.session, attempts[0]!.ref) ? opening : undefined;
  const maxAttempts = Math.max(1, provenance.budgets?.[child.ref.id]?.max_attempts ?? SUBAGENT_DEFAULT_MAX_ATTEMPTS);
  const usedAttempts = attemptSummaries.length;
  const latestRunId = attempts[attempts.length - 1]!.ref.id;
  const latestRetrySource = usedAttempts > 1 ? provenance.retry_openings?.[latestRunId]?.source : undefined;
  const latestRetryReason = usedAttempts > 1 ? provenance.retry_openings?.[latestRunId]?.reason : undefined;
  // A number only when the receipts report input and output in full: an unknown or partial count is never shown as one (PROLOGUE-AI §6).
  const whole = (coverage: AgentUsageCoverage | undefined) => coverage === "reported" || coverage === "estimated";
  const usedTokens = latest.usage && whole(latest.usage.coverage?.input) && whole(latest.usage.coverage?.output)
    ? latest.usage.tokens.input + latest.usage.tokens.output
    : undefined;
  const blocked = !!child.queued && hooks.unconfirmedQueues?.has(child);
  const queued = !blocked && child.state !== "reconcile-required" && (!!child.queued || (child.state === "running" && hooks.waitingForSlot?.(child.session.id)));
  const effectiveState = blocked ? "reconcile-required" : queued ? "running" : child.unstartedRun === child.run.id ? child.state : attemptSummaries.at(-1)?.state ?? child.state;
  const exhausted = usedAttempts >= maxAttempts && effectiveState !== "running" && effectiveState !== "completed";
  const rawNode = provenance.nodes?.[child.session.id];
  const prefix = provenance.plan_revision === undefined ? undefined : `${planPrefix(provenance.plan_revision)}.`;
  const nodeId = rawNode && prefix && rawNode.startsWith(prefix) ? rawNode.slice(prefix.length) : rawNode;

  return {
    continuation_task: task === undefined ? { status: "unavailable" } : { status: "available", text: task },
    subagent_id: child.ref.id,
    parent_run: { ...run },
    child_run: { session_id: child.session.id, run_id: child.run.id },
    ...(nodeId ? { node_id: nodeId } : {}),
    role_id: role.role_id,
    execution: role.execution,
    role_name: role.name,
    task: task ?? "",
    state: effectiveState,
    ...(queued && { queued: true as const }),
    ...(blocked && { queue_unconfirmed: true as const }),
    result: latest.result,
    workspace_path: root?.path ?? provenance.path,
    // Each view gets its own copies: the facts behind it may be shared by every later list.
    activity: structuredClone(latest.activity),
    usage: latest.usage && structuredClone(latest.usage),
    host_tools: [...role.host_tools],
    budget: {
      attempt: usedAttempts,
      max_attempts: maxAttempts,
      max_turns: defaultMaxTurns,
      ...(usedTokens !== undefined ? { used_tokens: usedTokens } : {}),
      ...(exhausted ? { exhausted: true as const } : {}),
      ...(latestRetrySource ? { retry_source: latestRetrySource } : {}),
      ...(latestRetryReason ? { retry_reason: latestRetryReason } : {}),
      ...(attemptSummaries.length > 1 ? { prior_attempts: attemptSummaries.slice(0, -1) } : {}),
    },
    ...(provenance.errors?.[child.run.id] || latest.stop_reason ? { error: provenance.errors?.[child.run.id] ?? latest.stop_reason } : {}),
    ...(latest.error_code ? { error_code: latest.error_code } : {}),
    // A subtask the Host stopped because it could not review or record what it did ended with an outcome nobody has checked.
    ...(provenance.errors?.[child.run.id] ? { stop_category: "outcome-unknown" as const } : latest.stop_category ? { stop_category: latest.stop_category } : {}),
    ...(latest.model_failure ? { model_failure: latest.model_failure } : {}),
  };
}

/** SDK owns parent/child identity and the event ledger. This projects and governs subagent attempts and budgets (BL-051). */
export function createPrologueSubagents(
  runtime: Runtime,
  provenanceOf: (run: AgentRunRef) => Promise<PrologueSubagentProvenance>,
  hooks: PrologueSubagentHooks = {},
): NonNullable<PrologueRuntimePort["subagents"]> {
  const owned = (run: AgentRunRef) => runtime.subagents.list().filter(child => child.parentSession.id === run.session_id && child.parentRun.id === run.run_id);
  const defaultMaxTurns = hooks.defaultMaxTurns ?? DEFAULT_ASSISTANT_BUDGETS.childTurns;

  const childOf = (run: AgentRunRef, id: string) => {
    const child = owned(run).find(one => one.ref.id === id);
    if (!child) throw agentErrors.collaboration_unknown("Subtask does not belong to this run", { key: "common.error.invalid" });
    return child;
  };
  // A child whose every attempt has its terminal event has a final ledger. The SDK hands out a new frozen handle whenever a child
  // changes (a retry, a continuation, a state), so its facts are read once per handle instead of on every list (105-2 ①). The facts
  // stay the SDK's: they live as long as its register keeps the handle and are read again after a restart.
  const settled = new WeakMap<SubagentHandle, ChildLedgerFacts>();
  const remember = (child: SubagentHandle, facts: ChildLedgerFacts) => {
    if (facts.attempts.every(attempt => attempt.sealed)) settled.set(child, facts);
    return facts;
  };
  const project = async (run: AgentRunRef, child: SubagentHandle): Promise<PrologueSubagentProjection> => {
    const provenance = await provenanceOf(run), { session, attempts } = await readChildLedger(runtime, child);
    const view = childView(run, child, provenance, new Map(provenance.roles), defaultMaxTurns, remember(child, childLedgerFacts(attempts)), hooks);
    return { session, attempts, view, personOpenings: provenance.person_openings, retryOpenings: provenance.retry_openings };
  };
  const projectChildren = async (run: AgentRunRef, children: readonly SubagentHandle[]) => {
    const provenance = await provenanceOf(run), roles = new Map(provenance.roles);
    const result: AgentSubagentView[] = [];
    for (const child of children) {
      const facts = settled.get(child) ?? remember(child, childLedgerFacts((await readChildLedger(runtime, child)).attempts));
      result.push(childView(run, child, provenance, roles, defaultMaxTurns, facts, hooks));
    }
    return result;
  };

  return {
    list: run => projectChildren(run, owned(run)),
    async listForRuns(parents, readParent) {
      const key = (sessionId: string, runId: string) => JSON.stringify([sessionId, runId]);
      const groups = new Map(parents.map(parent => [key(parent.session_id, parent.run_id), { parent, children: [] as SubagentHandle[] }]));
      for (const child of runtime.subagents.list()) {
        groups.get(key(child.parentSession.id, child.parentRun.id))?.children.push(child);
      }
      const views: AgentSubagentView[] = [];
      for (const { parent, children } of groups.values()) {
        if (!children.length) continue;
        await readParent(parent);
        views.push(...await projectChildren(parent, children));
      }
      return views;
    },
    sessionOf: (run, id) => childOf(run, id).session.id,
    resultCandidates: parentSessionIds => runtime.subagents.list().flatMap(child => {
      if (child.queued || !parentSessionIds.has(child.parentSession.id)) return [];
      const parent_run = { session_id: child.parentSession.id, run_id: child.parentRun.id };
      const settled = ["completed", "failed", "cancelled"].includes(child.state);
      return (child.attempts ?? [child.run]).filter(attempt => settled || attempt.id !== child.run.id)
        .filter(attempt => attempt.id !== child.unstartedRun)
        .map(attempt => ({ parent_run, subagent_id: child.ref.id, attempt_run_id: attempt.id }));
    }),
    ...subagentConversation(runtime, childOf, project, hooks),
  };
}

/** Install the observer before dispatch, so unknown role references never reach a provider. */
export function verifySubagentStart(runtime: Runtime, roles: ReadonlyMap<string, AgentFrozenSubagentRole>, roots: readonly PrologueSubagentRoot[] = []): (observed: Parameters<SubagentStartedObserver>[0]) => void {
  return ({ parentSession, parentRun, childSession, run, workspace }) => {
    const child = runtime.subagents.list().find(child => child.parentSession.id === parentSession.id && child.parentRun.id === parentRun.id
      && child.session.id === childSession.ref.id && child.run.id === run.ref.id);
    const role = child && childGrant(roles, child.character);
    if (!role) throw agentErrors.role_not_declared("Run does not authorize this subagent role", { key: "common.error.invalid" });
    if (roots.length && (!workspace || !roots.some(root => root.id === workspace.id && sameRoot(root.rootRef, workspace.rootRef)))) throw agentErrors.directory_unauthorized("Run does not authorize this subdirectory", { key: "workbench.prologue.error.subtask-folder" });
  };
}

/** Only omission selects the Host's explicit grant. A named but unknown Character must never select it. */
export function childGrant(roles: ReadonlyMap<string, AgentFrozenSubagentRole>, ref?: ExactRef<"character">) {
  return ref ? roles.get(ref.id) : [...roles.values()].find(role => role.allow_roleless);
}

/**
 * The runs above a subagent's run, nearest first, as the runtime's one register of dispatched children has them; empty for a run
 * nobody dispatched. A child is registered before its first model request (`verifySubagentStart` reads it there), so a request
 * always finds its parents. Bounded, so a malformed register cannot loop.
 */
export function runLineage(runtime: Runtime, runId: string, depth = 8): string[] {
  const lineage: string[] = [], children = runtime.subagents.list();
  for (let at = runId; lineage.length < depth;) {
    const child = children.find(one => one.run.id === at || one.attempts?.some(attempt => attempt.id === at));
    if (!child) break;
    lineage.push(at = child.parentRun.id);
  }
  return lineage;
}
