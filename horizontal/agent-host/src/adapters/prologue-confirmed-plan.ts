import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { fillPrompt, composePrompt } from "@molis-ai/molis-work-service-prompts";
import { CONFIRMED_PLAN, PLAN_OPEN, PLAN_SNAPSHOT, PLAN_UPDATE } from "../run-prompts.js";
import { createPrologueError, type DynamicTool, type ExactRef, type Runtime } from "@prologue/sdk";
import type {
  AgentEstimateSource,
  AgentExecutionPlan,
  AgentRunRef,
  AgentStepBoard,
  AgentStepOwner,
  AgentStoryPoints,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { subtaskTitle } from "./prologue-board-view.js";
import { neverStood } from "./prologue-board-nodes.js";
import { planPrefix } from "./prologue-session-index.js";
import { agentErrors } from "../errors.js";
import { STEP_PROGRESS_TOOL } from "../tool-catalog.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import {
  applyUnknownCommandOutcomes,
  computeWeightedStepBoardProgress,
  mergeStepFacts,
  type ReportChange,
  type StepMessage,
  type StepFact,
  type StepFactLog,
} from "./prologue-plan-progress.js";

export { applyUnknownCommandOutcomes, mergeStepFacts, type StepFact, type StepFactLog };

type SdkBoard = ReturnType<Runtime["boards"]["get"]>;
type TaskNode = SdkBoard["nodes"][number];
type Assignee = TaskNode["assignee"];
type Report = TaskNode["reports"][number];
type ReportAuthor = NonNullable<AgentStepBoard["nodes"][number]["reports"][number]["by"]>;

/** Confirmed plan cells on a conversation's board (`plan-<revision>.<step>`), projected back to plan step ids for callers. */
export interface PlanPlace {
  readonly ref: ExactRef<"task-board">;
  readonly revision: number;
  readonly prefix: string;
  readonly plan: AgentExecutionPlan;
}

/** A round's plan as it stands: where it is, what the person and the AI recorded about its steps, and the steps whose outcome is unknown. */
export interface OpenPlan {
  readonly run: AgentRunRef;
  readonly place: PlanPlace;
  readonly facts: StepFactLog | undefined;
  readonly unknown: ReadonlySet<string>;
}

interface PrologueStepBinding {
  plan_revision?: number;
  frozen: { execution_plan?: AgentExecutionPlan };
  session?: ExactRef<"session">;
  step_facts?: StepFactLog;
}

const ENDED = ["succeeded", "failed", "cancelled"];
export const fullId = (place: PlanPlace, id: string) => `${place.prefix}.${id}`;
const localId = (place: PlanPlace, id: string) => id.startsWith(`${place.prefix}.`) ? id.slice(place.prefix.length + 1) : undefined;

export function placeOf(attempt: PrologueStepBinding | undefined, board: ExactRef<"task-board">): PlanPlace | undefined {
  if (attempt?.plan_revision === undefined || !attempt.frozen.execution_plan) return undefined;
  return { ref: board, revision: attempt.plan_revision, prefix: planPrefix(attempt.plan_revision), plan: attempt.frozen.execution_plan };
}

const RERUN_LOCAL_RE = /^rerun--(.+)--(\d+)$/;
function parseRerunLocal(local: string | undefined): { stepKey: string; seq: number } | undefined {
  if (!local) return undefined;
  const match = RERUN_LOCAL_RE.exec(local);
  return match ? { stepKey: match[1]!, seq: Number(match[2]!) } : undefined;
}
export function canonicalLocalId(place: PlanPlace, id: string): string | undefined {
  const local = localId(place, id);
  return parseRerunLocal(local)?.stepKey ?? local;
}
function isBasePlanLocal(local: string | undefined, place: PlanPlace): local is string {
  return local !== undefined && (place.plan.steps.some(step => step.id === local) || local.startsWith("user-"));
}
function planStep(node: TaskNode, place: PlanPlace): boolean {
  return isBasePlanLocal(canonicalLocalId(place, node.id), place);
}
export function stepChain(board: SdkBoard, place: PlanPlace, stepKey: string): TaskNode[] {
  const orig = board.nodes.find(node => node.id === fullId(place, stepKey));
  const reruns = board.nodes
    .flatMap(node => { const parsed = parseRerunLocal(localId(place, node.id)); return parsed?.stepKey === stepKey ? [{ node, seq: parsed.seq }] : []; })
    .sort((a, b) => a.seq - b.seq)
    .map(item => item.node);
  return orig ? [orig, ...reruns] : reruns;
}
export function activePlanNodes(board: SdkBoard, place: PlanPlace): TaskNode[] {
  return board.nodes
    .filter(node => isBasePlanLocal(localId(place, node.id), place) && !neverStood(board, node))
    .map(node => stepChain(board, place, localId(place, node.id)!).at(-1)!);
}
const planNodes = (board: SdkBoard, place: PlanPlace) => board.nodes.filter(node => planStep(node, place));

export function finished(
  board: SdkBoard,
  place: PlanPlace,
  stepFacts?: StepFactLog,
  unknownStepIds?: ReadonlySet<string>,
): boolean {
  const nodes = activePlanNodes(board, place);
  const byParent = new Map<string, TaskNode[]>();
  for (const node of nodes) {
    const pKey = node.parent ? canonicalLocalId(place, node.parent) : undefined;
    if (pKey) {
      const list = byParent.get(pKey) ?? [];
      list.push(node);
      byParent.set(pKey, list);
    }
  }
  const nodeDone = (node: TaskNode): boolean => {
    const stepKey = canonicalLocalId(place, node.id)!;
    if (unknownStepIds?.has(stepKey)) return false;
    const chain = stepChain(board, place, stepKey);
    const metrics = parseNodeMetrics(chain, place, stepFacts);
    if (metrics.unknown_outcome) return false;
    if (node.state === "succeeded" || node.state === "cancelled" || (node.state === "failed" && metrics.skipped)) return true;
    const children = byParent.get(stepKey);
    return Boolean(children?.length) && chain.every(item => item.reports.length === 0) && children!.every(nodeDone);
  };
  return nodes.every(nodeDone);
}

function planVersion(board: SdkBoard, place: PlanPlace, stepFacts?: StepFactLog): number {
  const boardMax = planNodes(board, place).reduce((max, node) => Math.max(max, node.changedAt ?? board.version), 0);
  return boardMax + Object.values(stepFacts ?? {}).reduce((sum, facts) => sum + facts.length, 0);
}

export function stepTitle(node: TaskNode, place: PlanPlace): string {
  return place.plan.steps.find(step => step.id === canonicalLocalId(place, node.id))?.title ?? node.title;
}

function executionOrder(board: SdkBoard, place: PlanPlace): TaskNode[] {
  const rank = (id: string) => {
    const canonical = canonicalLocalId(place, id);
    const index = place.plan.steps.findIndex(step => step.id === canonical);
    const baseFull = canonical ? fullId(place, canonical) : id;
    return index < 0 ? place.plan.steps.length + board.nodes.findIndex(node => node.id === baseFull) : index;
  };
  const active = activePlanNodes(board, place);
  const activeByCanonical = new Map(active.map(node => [canonicalLocalId(place, node.id)!, node.id]));
  const pending = new Map(active.map(node => [node.id, node])), ordered: TaskNode[] = [];
  while (pending.size) {
    const key = (node: TaskNode) => (node.state === "cancelled" ? 1_000_000 : 0) + rank(node.id);
    const depsReady = (node: TaskNode) => node.dependsOn.every(dep => {
      const depKey = canonicalLocalId(place, dep);
      if (!depKey || depKey === canonicalLocalId(place, node.id)) return true;
      return !pending.has(activeByCanonical.get(depKey) ?? dep);
    });
    const next = [...pending.values()].filter(depsReady).sort((a, b) => key(a) - key(b))[0]
      ?? [...pending.values()].sort((a, b) => key(a) - key(b))[0]!;
    ordered.push(next); pending.delete(next.id);
  }
  return ordered;
}

// Fixed English labels keep `AgentStepBoard` (and immutable saved reports that freeze it) locale-independent; UI reads `kind`.
const userLabel = () => "User";
const sessionLabel = () => "This session";

function ownerOf(runtime: Runtime, assignee: Assignee, session: string): AgentStepOwner {
  if (!assignee) return { kind: "none", label: "Unclaimed" };
  if (assignee.kind === "human") return { kind: "person", label: userLabel(), actor_id: assignee.id };
  if (assignee.kind === "session") {
    if (assignee.id === session) return { kind: "session", label: sessionLabel() };
    const child = runtime.subagents.list().find(one => one.session.id === assignee.id);
    if (child) {
      const childTitle = subtaskTitle(child);
      return {
        kind: "subtask",
        label: `Task "${childTitle}"`,
        title: childTitle,
        subagent_id: child.ref.id,
      };
    }
    return { kind: "other", label: "Another session" };
  }
  return { kind: "other", label: "Another role" };
}

function modelOwnerLabel(owner: AgentStepOwner): string {
  const base = owner.kind === "none" ? "unclaimed"
    : owner.kind === "person" ? "user"
    : owner.kind === "session" ? "this session"
    : owner.kind === "subtask" ? `subtask "${owner.title ?? owner.subagent_id ?? ""}"`
    : "another session";
  return owner.expired ? `${base} (claim expired)` : base;
}

const CLAIM_EXPIRES_MS = 2 * 60 * 60 * 1000;

function claimOf(runtime: Runtime, node: TaskNode, session: string, alive?: (session: string) => boolean, nowMs = Date.now()): AgentStepOwner {
  const owner = ownerOf(runtime, node.assignee, session);
  if (!alive || node.assignee?.kind !== "session" || !["session", "other"].includes(owner.kind) || ENDED.includes(node.state)) return owner;
  const last = node.reports.at(-1)?.atMs;
  if (last === undefined || alive(node.assignee.id) || nowMs - last < CLAIM_EXPIRES_MS) return owner;
  const hours = Math.floor((nowMs - last) / 3_600_000);
  return {
    ...owner,
    label: `${owner.label} (claim expired, no activity for ${hours} hours)`,
    expired: true,
  };
}

/** The Host hands a step to its own holder to stop a continuation. No one changed hands. */
function sameHolder(report: Report): boolean {
  const move = report.handover;
  return !!move && move.from?.kind === move.to?.kind && move.from?.id === move.to?.id;
}

function reportBy(runtime: Runtime, report: Report, session: string): ReportAuthor | undefined {
  if (report.handover && !sameHolder(report)) return { kind: "handover", label: "Reassigned" };
  if (report.human) return { kind: "person", label: userLabel() };
  if (!report.session) return undefined;
  const { kind, label, title: authorTitle } = ownerOf(runtime, report.session, session);
  return { kind: kind === "session" || kind === "subtask" ? kind : "other", label, ...(authorTitle ? { title: authorTitle } : {}) };
}

/** Preserve the locale-independent note, alongside the parties and reason that the page displays. */
function reportWords(runtime: Runtime, report: Report, session: string, change?: StepMessage["change"]): { note: string; change?: ReportChange } {
  if (!report.handover) return { note: report.note, ...(change ? { change } : {}) };
  if (sameHolder(report)) return report.human ? { note: report.note } : { note: report.note, change: { kind: "followup" } };
  const from = ownerOf(runtime, report.handover.from, session), to = ownerOf(runtime, report.handover.to, session);
  const party = ({ kind, title }: AgentStepOwner) => ({ kind, ...(title ? { title } : {}) });
  const handover = { kind: "handover" as const, from: party(from), to: party(to) };
  const note = (why: string) => `${from.label} → ${to.label} (${why})`;
  if (report.human) return { note: note(report.note), change: { ...handover, cause: to.kind === "person" ? "taken" : "given-back" } };
  // R8 third-party format fallback: the SDK gives no structured reason for a subagent's handover.
  if (/^taken on by subagent /.test(report.note)) return { note: note("handed off to delegated task"), change: { ...handover, cause: "delegated" } };
  if (/ended \((\w+)\) without finishing/.test(report.note)) return { note: note("returned unfinished when delegated task ended"), change: { ...handover, cause: "returned" } };
  return { note: note(report.note), change: { ...handover, cause: "other", note: report.note } };
}

/** The SDK retains the most recent reports. Match backwards within each cell, actor and instant, so a
 * single amendment's final note and any intermediate reports are distinct even when older items have left. */
function reportChanges(log: StepFactLog | undefined) {
  const key = (cell: string, actor: string, at: number) => JSON.stringify([cell, actor, at]);
  const messages = new Map<string, StepMessage[]>();
  for (const facts of Object.values(log ?? {})) for (const fact of facts) for (const message of fact.messages ?? []) {
    const id = key(message.cell, message.actor, message.at_ms);
    const group = messages.get(id) ?? [];
    group.push(message);
    messages.set(id, group);
  }
  for (const group of messages.values()) group.sort((a, b) => a.version - b.version);
  return (chain: readonly TaskNode[]) => {
    const changes = new Map<Report, StepMessage["change"]>();
    for (const cell of chain) for (let at = cell.reports.length - 1; at >= 0; at--) {
      const report = cell.reports[at]!;
      if (!report.human || report.handover) continue;
      const message = messages.get(key(cell.id, report.human.id, report.atMs))?.pop();
      if (message) changes.set(report, message.change);
    }
    return changes;
  };
}

function modelReportNote(runtime: Runtime, report: Report, session: string): string {
  if (!report.handover) return report.note;
  const label = (one: Assignee) => modelOwnerLabel(ownerOf(runtime, one, session));
  return `${label(report.handover.from)} -> ${label(report.handover.to)} (${report.note})`;
}

/** Deterministic, collision-resistant fence boundary bound to the complete serialized payload (`S-13` / KV-cache stability). */
function deterministicBoundary(prefix: string, data: unknown): string {
  return `${prefix}_${sha256Json(data)}`;
}

/** One step formatted for English model-facing plan context. */
function stepLine(runtime: Runtime, node: TaskNode, place: PlanPlace, session: string, alive?: (session: string) => boolean, unknownStepIds?: ReadonlySet<string>): string {
  const last = node.reports.at(-1), owner = claimOf(runtime, node, session, alive);
  const by = last && reportBy(runtime, last, session)?.kind;
  const latest = last ? `; latest${by ? ` (${by})` : ""}: ${modelReportNote(runtime, last, session)}` : "";
  const canonical = canonicalLocalId(place, node.id);
  const unknown = Boolean(canonical && unknownStepIds?.has(canonical));
  const stateText = unknown ? "needs-reconciliation (unknown command outcome)" : node.state;
  return `- ${node.id} "${stepTitle(node, place)}" [${stateText}], owner: ${modelOwnerLabel(owner)}${latest}`;
}

/** English round-start plan snapshot injected in dynamic round context (supersedes earlier conversation text). */
function summary(runtime: Runtime, board: SdkBoard, place: PlanPlace, session: string, alive?: (session: string) => boolean, unknownStepIds?: ReadonlySet<string>): string {
  const nodes = executionOrder(board, place);
  const open = nodes.filter(node => !node.assignee && (!ENDED.includes(node.state) || Boolean(unknownStepIds?.has(canonicalLocalId(place, node.id) ?? ""))));
  const payload = {
    source: "plan", steps: nodes.map(node => stepLine(runtime, node, place, session, alive, unknownStepIds)),
    unclaimed: open.map(node => node.id),
  };
  return composePrompt(fillPrompt(PLAN_SNAPSHOT.body, { version: board.version }), fencedMaterials(payload, deterministicBoundary("PLAN", payload)));
}

interface ParsedNodeMetrics {
  parent_id?: string;
  story_points?: AgentStoryPoints | null;
  estimate_source?: AgentEstimateSource;
  estimate_reason?: string;
  progress?: number;
  progress_basis?: string;
  skipped?: true;
  scope_removed?: true;
  unknown_outcome?: true;
}

type Decision = Extract<StepFact, { kind: "confirm-done" | "rerun" }>;
const isDecision = (fact: StepFact): fact is Decision => fact.kind === "confirm-done" || fact.kind === "rerun";
/** Every fact a report of the person's carries as its `decision`: a reconcile, or letting a blocked step go on. */
type Decided = Extract<StepFact, { kind: "confirm-done" | "rerun" | "unblock" }>;
const isDecided = (fact: StepFact): fact is Decided => isDecision(fact) || fact.kind === "unblock";

/** A rerun decided on a step that had succeeded, whose new cell is not on the board yet: the old success does not count. */
function isUnreplacedPreRerunSuccess(chain: readonly TaskNode[], decision: Decision | undefined): boolean {
  if (decision?.kind !== "rerun" || chain.length !== 1) return false;
  const activeNode = chain[0]!;
  return activeNode.state === "succeeded" && !activeNode.reports.some(report => report.atMs > decision.at_ms);
}

function parseNodeMetrics(
  chain: readonly TaskNode[],
  place: PlanPlace,
  stepFacts?: StepFactLog,
  unknownStepIds?: ReadonlySet<string>,
): ParsedNodeMetrics {
  const origNode = chain[0]!, activeNode = chain.at(-1)!;
  const local = canonicalLocalId(place, origNode.id);
  const facts = (local && stepFacts?.[local]) || [];
  const confirmed = local ? place.plan.steps.find(step => step.id === local) : undefined;
  const parentLocal = origNode.parent ? canonicalLocalId(place, origNode.parent) : undefined;
  const parentId = confirmed?.parent_id ?? parentLocal;
  let storyPoints: AgentStoryPoints | null | undefined = confirmed?.story_points;
  let estimateSource: AgentEstimateSource | undefined = confirmed?.estimate_source ?? (confirmed?.story_points != null ? "agent" : undefined);
  let estimateReason: string | undefined = confirmed?.estimate_reason;
  for (const fact of facts) {
    if (fact.kind !== "estimate") continue;
    storyPoints = fact.story_points;
    estimateSource = fact.source ?? "human";
    estimateReason = fact.reason;
  }

  // Facts are oldest first. A rerun clears the previous attempt's progress and basis.
  const latest = facts.filter(fact => fact.kind === "progress" || fact.kind === "rerun").at(-1);
  const reportedProgress = latest?.kind === "progress" ? Math.min(0.99, Math.max(0, latest.progress)) : undefined;
  const progressBasis = latest?.kind === "progress" ? latest.basis : undefined;

  const decision = facts.filter(isDecision).at(-1);
  let unknownOutcome = isUnreplacedPreRerunSuccess(chain, decision);
  if (local && unknownStepIds?.has(local)) unknownOutcome = true;
  if (activeNode.state === "needs-reconciliation") unknownOutcome = true;
  const effectiveProgress = activeNode.state === "succeeded" && !unknownOutcome ? 1 : reportedProgress;
  return {
    ...(parentId ? { parent_id: parentId } : {}),
    ...(storyPoints !== undefined ? { story_points: storyPoints } : {}),
    ...(estimateSource ? { estimate_source: estimateSource } : {}),
    ...(estimateReason ? { estimate_reason: estimateReason } : {}),
    ...(effectiveProgress !== undefined ? { progress: effectiveProgress } : {}),
    ...(progressBasis ? { progress_basis: progressBasis } : {}),
    ...(facts.some(fact => fact.kind === "skip") ? { skipped: true as const } : {}),
    ...(facts.some(fact => fact.kind === "remove-scope") ? { scope_removed: true as const } : {}),
    ...(unknownOutcome ? { unknown_outcome: true as const } : {}),
  };
}

/** The reconcile words a person's decision shows as in the step's reports (for reading only; `decision` carries the meaning). */
const decisionNote = (decision: Decision) => (decision.kind === "confirm-done" ? "User confirmed complete" : "User chose to rerun") + (decision.note && `: ${decision.note}`);

/** Projects a confirmed plan on the conversation board to the caller-facing `AgentStepBoard`. */
export function shape(
  runtime: Runtime,
  board: SdkBoard,
  place: PlanPlace,
  session: string,
  alive?: (session: string) => boolean,
  stepFacts?: StepFactLog,
  unknownStepIds?: ReadonlySet<string>,
): AgentStepBoard {
  const missing = place.plan.steps.find(step => !board.nodes.some(node => node.id === fullId(place, step.id)));
  if (missing) throw new Error("Stored step graph does not match the confirmed plan");
  const changesFor = reportChanges(stepFacts);
  const shapedNodes = executionOrder(board, place).map(activeNode => {
    const id = canonicalLocalId(place, activeNode.id) ?? activeNode.id;
    const chain = stepChain(board, place, id);
    const metrics = parseNodeMetrics(chain, place, stepFacts, unknownStepIds);
    const stepLog = stepFacts?.[id] ?? [];
    const inserted = stepLog.find(fact => fact.kind === "insert")?.insertion;
    const facts = stepLog.filter(isDecided);
    const chainReports = chain.flatMap(entry => entry.reports);
    const changes = changesFor(chain);
    // A decision that wrote a report marks the last report the person made at that moment (any first steps come before it).
    const decided = new Map<number, Decided["kind"]>();
    for (const one of facts) {
      if (!one.reported) continue;
      let at = chainReports.length - 1;
      while (at >= 0 && !(chainReports[at]!.human && chainReports[at]!.atMs === one.at_ms)) at--;
      if (at >= 0) decided.set(at, one.kind);
    }
    const reports = [
      ...chainReports.map((report, at) => {
        const by = reportBy(runtime, report, session), decision = decided.get(at);
        return {
          ...reportWords(runtime, report, session, changes.get(report)),
          at_ms: report.atMs,
          ...(by ? { by } : {}),
          ...(report.handover && !sameHolder(report) ? { handover: true as const } : {}),
          ...(decision ? { decision } : {}),
        };
      }),
      // A decision that changed nothing on the board (confirming a step already done) still shows, and still counts.
      ...facts.filter(isDecision).filter(one => !one.reported).map(one => ({
        note: decisionNote(one), at_ms: one.at_ms, by: { kind: "person" as const, label: userLabel() }, decision: one.kind,
        change: { kind: one.kind === "confirm-done" ? "confirmed" as const : "rerun" as const, ...(one.note ? { note: one.note } : {}) },
      })),
    ].sort((a, b) => a.at_ms - b.at_ms);
    return {
      id,
      state: activeNode.state,
      reports,
      owner: claimOf(runtime, activeNode, session, alive),
      title: stepTitle(activeNode, place),
      depends_on: [...new Set(activeNode.dependsOn.flatMap(dep => { const c = canonicalLocalId(place, dep); return c && c !== id ? [c] : []; }))],
      ...(inserted ? { inserted } : {}),
      ...metrics,
    };
  });
  return {
    taskboard_id: board.ref.id,
    plan: place.revision,
    version: planVersion(board, place, stepFacts),
    terminal: finished(board, place, stepFacts, unknownStepIds),
    progress_summary: computeWeightedStepBoardProgress(shapedNodes),
    nodes: shapedNodes,
  };
}

/**
 * Projects confirmed plans onto conversation boards. The person changes their steps as any step of the board (prologue-board-changes.ts).
 * Model-facing instructions, snapshots, and steering notices are English single-source text aligned with `TASKBOARD_PROMPT`.
 */
export function createConfirmedPlanBoards(
  runtime: Runtime,
  boards: ConversationBoards,
  original: (run: AgentRunRef) => Promise<PrologueStepBinding | undefined>,
  recordFact: (run: AgentRunRef, entry: () => { stepId: string; fact: StepFact }) => Promise<void>,
  steer?: (run: AgentRunRef, text: string) => Promise<boolean>,
  alive?: (session: string) => boolean,
  project?: (place: PlanPlace, session: string) => Promise<AgentStepBoard | undefined>,
) {
  const unknownIds = (plan: AgentStepBoard | undefined) => new Set(plan?.nodes.filter(node => node.unknown_outcome).map(node => node.id));
  const placeFor = async (run: AgentRunRef, attempt: PrologueStepBinding | undefined) =>
    attempt?.plan_revision === undefined ? undefined : placeOf(attempt, await boards.open(run.session_id));
  const following = new Map<string, { place: PlanPlace; run: AgentRunRef; nodes: Set<string>; timer?: ReturnType<typeof setTimeout> }>();
  const stopFollowing = (runId: string) => { const round = following.get(runId); if (round?.timer) clearTimeout(round.timer); following.delete(runId); };
  const unsubscribe = runtime.boards.subscribe(event => {
    if (!steer || !("nodeId" in event)) return;
    for (const round of following.values()) {
      if (event.board !== round.place.ref.id || localId(round.place, event.nodeId) === undefined) continue;
      const node = runtime.boards.get(round.place.ref).nodes.find(one => one.id === event.nodeId), last = node?.reports.at(-1);
      if (!node || !last || last.human || !last.handover && last.session?.id === round.run.session_id) continue;
      round.nodes.add(node.id);
      round.timer ??= setTimeout(() => {
        round.timer = undefined;
        const board = runtime.boards.get(round.place.ref);
        const lines = [...round.nodes].flatMap(id => { const found = board.nodes.find(one => one.id === id); return found ? [stepLine(runtime, found, round.place, round.run.session_id, alive)] : []; });
        round.nodes.clear();
        if (!lines.length) return;
        const payload = { source: "plan", changes: lines };
        void steer(round.run, composePrompt(fillPrompt(PLAN_UPDATE.body, { version: board.version }),
          fencedMaterials(payload, deterministicBoundary("PLAN", payload))))
          .then(live => { if (!live) stopFollowing(round.run.run_id); }, () => undefined);
      }, 1500);
    }
  });
  return {
    async admit(plan: AgentExecutionPlan, owner: ExactRef<"session">, revision: number): Promise<PlanPlace> {
      const ref = await boards.open(owner.id), place: PlanPlace = { ref, revision, prefix: planPrefix(revision), plan };
      if (!plan.steps.length || runtime.boards.get(ref).nodes.some(node => node.id === fullId(place, plan.steps[0]!.id))) return place;
      const byId = new Map(plan.steps.map(step => [step.id, step]));
      const lastChild = new Map<string, string>();
      const nodes = plan.steps.map((step, index) => {
        let dependencies = step.depends_on;
        if (step.parent_id) {
          const sibling = lastChild.get(step.parent_id);
          dependencies ??= sibling ? [sibling] : byId.get(step.parent_id)?.depends_on ?? [];
          lastChild.set(step.parent_id, step.id);
        }
        dependencies ??= index ? [plan.steps[index - 1]!.id] : [];
        return { id: fullId(place, step.id), title: step.title,
          ...(step.parent_id ? { parent: fullId(place, step.parent_id) } : {}),
          dependsOn: dependencies.map(id => fullId(place, id)), onFailure: "block-for-human" as const, assignee: owner };
      });
      try { await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes }); }
      catch {
        if (runtime.boards.get(ref).nodes.some(node => node.id === nodes[0]!.id)) return place;
        throw agentErrors.plan_not_admitted("Could not add the plan to the task board", { key: "workbench.agent-host.error.plan-not-added" });
      }
      return place;
    },
    follow(place: PlanPlace, run: AgentRunRef) {
      stopFollowing(run.run_id);
      following.set(run.run_id, { place, run, nodes: new Set() });
    },
    unfollow: stopFollowing,
    progressTool(place: PlanPlace, session: string, assertCurrent: () => void, select?: SelectPrompt): DynamicTool {
      return {
        registration: {
          name: STEP_PROGRESS_TOOL, description: TOOL_PROMPTS.progress.body,
          parameters: { type: "object", additionalProperties: false, required: ["step_id", "percent", "basis"], properties: {
            step_id: { type: "string", description: TOOL_PROMPTS.progressStep.body },
            percent: { type: "integer", minimum: 0, maximum: 100 },
            basis: { type: "string", minLength: 1, pattern: "\\S", description: TOOL_PROMPTS.progressBasis.body },
          } },
          effectKind: "external_send", timeoutMs: runtime.tools.limits.maxTimeoutMs,
        },
        run: async ({ args: { step_id, percent, basis }, origin, signal }) => {
          if (typeof step_id !== "string" || typeof percent !== "number" || !Number.isInteger(percent) || percent < 0 || percent > 100 || typeof basis !== "string" || !basis.trim())
            throw createPrologueError("TOOL_ARGUMENTS_INVALID", toolReply(TOOL_PROMPTS.progressInvalid, select));
          if (origin?.session !== session || !origin.run) throw createPrologueError("TASKBOARD_NOT_BOUND", toolReply(TOOL_PROMPTS.progressSession, select));
          const runId = origin.run;
          await recordFact({ session_id: session, run_id: runId }, () => {
            // Check the SDK's live holding inside the queued write: assignment to this session alone is insufficient.
            signal?.throwIfAborted();
            assertCurrent();
            const node = activePlanNodes(runtime.boards.get(place.ref), place).find(node => node.id === step_id || canonicalLocalId(place, node.id) === step_id);
            if (!node) throw createPrologueError("TASKBOARD_NOT_FOUND", toolReply(TOOL_PROMPTS.progressMissing, select));
            const held = runtime.boards.attemptOf({ kind: "run", id: runId, revision: 1 });
            if (held?.board.id !== place.ref.id || held.node !== node.id || node.generation !== held.generation || ENDED.includes(node.state)
              || !node.attempts.some(attempt => attempt.id === held.attempt && attempt.state === "running"))
              throw createPrologueError("TASKBOARD_NOT_BOUND", toolReply(TOOL_PROMPTS.progressUnheld, select));
            return { stepId: canonicalLocalId(place, node.id)!, fact: { kind: "progress", at_ms: Date.now(), progress: percent / 100, basis } };
          });
          return toolReply(TOOL_PROMPTS.progressReceipt, select);
        },
      };
    },
    async digest(place: PlanPlace, session: string) {
      const unknown = unknownIds(await project?.(place, session));
      return summary(runtime, runtime.boards.get(place.ref), place, session, alive, unknown);
    },
    async standing(place: PlanPlace, session: string) {
      let board: SdkBoard;
      try { board = runtime.boards.get(place.ref); } catch { return ""; }
      const plan = await project?.(place, session);
      if (plan?.terminal ?? finished(board, place)) return "";
      return composePrompt(PLAN_OPEN.body, summary(runtime, board, place, session, alive, unknownIds(plan)));
    },
    async resume(run: AgentRunRef): Promise<PlanPlace> {
      const attempt = await original(run), place = await placeFor(run, attempt);
      if (!place) throw agentErrors.plan_step_refused("No plan to resume for this round", { key: "workbench.agent-host.error.plan-missing" });
      const unknown = unknownIds(await project?.(place, run.session_id));
      if (finished(runtime.boards.get(place.ref), place, attempt?.step_facts, unknown)) throw agentErrors.plan_step_refused("Cannot resume a finished plan", { key: "workbench.agent-host.error.plan-ended" });
      return place;
    },
    /** English plan-fact framing paired with `TASKBOARD_PROMPT`; dynamic state arrives in the opening snapshot. */
    instructions(place: PlanPlace) {
      return fillPrompt(CONFIRMED_PLAN.body, { board: place.ref.id, prefix: place.prefix, progress: STEP_PROGRESS_TOOL });
    },
    async read(run: AgentRunRef): Promise<AgentStepBoard | undefined> {
      const attempt = await original(run);
      if (!attempt?.frozen.execution_plan) return undefined;
      const place = await placeFor(run, attempt);
      if (!place) throw agentErrors.plan_step_refused("No readable board for the confirmed plan", { key: "workbench.agent-host.error.plan-missing" });
      const unknown = unknownIds(await project?.(place, run.session_id));
      return shape(runtime, runtime.boards.get(place.ref), place, run.session_id, alive, attempt.step_facts, unknown);
    },
    /** A round's plan with what was recorded about its steps, for the person's change of one of them; none for a round that ran no plan. */
    async open(run: AgentRunRef): Promise<OpenPlan | undefined> {
      const attempt = await original(run), place = await placeFor(run, attempt);
      return place && { run, place, facts: attempt?.step_facts, unknown: unknownIds(await project?.(place, run.session_id)) };
    },
    close() { unsubscribe(); for (const id of [...following.keys()]) stopFollowing(id); },
  };
}
