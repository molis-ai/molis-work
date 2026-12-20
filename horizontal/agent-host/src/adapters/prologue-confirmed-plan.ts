import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { createHash } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { fillPrompt, composePrompt } from "@molis-ai/molis-work-service-prompts";
import { CONFIRMED_PLAN, PLAN_OPEN, PLAN_SNAPSHOT, PLAN_UPDATE } from "../coordination-prompts.js";
import { createPrologueError, type DynamicTool, type ExactRef, type Runtime } from "@prologue/sdk";
import type {
  AgentEstimateSource,
  AgentExecutionPlan,
  AgentRunRef,
  AgentStepAmendment,
  AgentStepBoard,
  AgentStepOwner,
  AgentStoryPoints,
  AgentTurnView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentInputRef } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { AgentCollaborationPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { subtaskTitle } from "./prologue-board-view.js";
import { agentErrors } from "../errors.js";
import { isValidStoryPoints, STEP_PROGRESS_TOOL } from "../execution-plan.js";
import { checkOrigin } from "../input-origin.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import {
  applyUnknownCommandOutcomes,
  computeWeightedStepBoardProgress,
  mergeStepFacts,
  type StepFact,
  type StepFactLog,
} from "./prologue-plan-progress.js";

export { applyUnknownCommandOutcomes, computeWeightedStepBoardProgress, mergeStepFacts, type StepFact, type StepFactLog };

type SdkBoard = ReturnType<Runtime["boards"]["get"]>;
type TaskNode = SdkBoard["nodes"][number];
type Assignee = TaskNode["assignee"];
type Report = TaskNode["reports"][number];
type ReportAuthor = NonNullable<AgentStepBoard["nodes"][number]["reports"][number]["by"]>;

/** The round's inputs as its record has them right now. */
export type RoundLedger = () => readonly AgentTurnView[];

/** Collaboration port as the runtime passes it to the adapter, carrying the round's input ledger for origin verification. */
export type PlanCollaborationPort = Omit<AgentCollaborationPort, "revise"> & {
  revise(run: AgentRunRef, amendment: AgentStepAmendment, actorId: string, ledger: RoundLedger): Promise<AgentStepBoard>;
};

/** Confirmed plan cells on a conversation's board (`plan-<revision>.<step>`), projected back to plan step ids for callers. */
export interface PlanPlace {
  readonly ref: ExactRef<"task-board">;
  readonly revision: number;
  readonly prefix: string;
  readonly plan: AgentExecutionPlan;
}

export interface PrologueStepBinding {
  plan_revision?: number;
  frozen: { execution_plan?: AgentExecutionPlan };
  session?: ExactRef<"session">;
  step_facts?: StepFactLog;
}

export const planPrefix = (revision: number) => `plan-${revision}`;
const ENDED = ["succeeded", "failed", "cancelled"];
const fullId = (place: PlanPlace, id: string) => `${place.prefix}.${id}`;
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
function canonicalLocalId(place: PlanPlace, id: string): string | undefined {
  const local = localId(place, id);
  return parseRerunLocal(local)?.stepKey ?? local;
}
function isBasePlanLocal(local: string | undefined, place: PlanPlace): local is string {
  return local !== undefined && (place.plan.steps.some(step => step.id === local) || local.startsWith("user-"));
}
function planStep(node: TaskNode, place: PlanPlace): boolean {
  return isBasePlanLocal(canonicalLocalId(place, node.id), place);
}
function stepChain(board: SdkBoard, place: PlanPlace, stepKey: string): TaskNode[] {
  const orig = board.nodes.find(node => node.id === fullId(place, stepKey));
  const reruns = board.nodes
    .flatMap(node => { const parsed = parseRerunLocal(localId(place, node.id)); return parsed?.stepKey === stepKey ? [{ node, seq: parsed.seq }] : []; })
    .sort((a, b) => a.seq - b.seq)
    .map(item => item.node);
  return orig ? [orig, ...reruns] : reruns;
}
function activePlanNodes(board: SdkBoard, place: PlanPlace): TaskNode[] {
  return board.nodes
    .filter(node => isBasePlanLocal(localId(place, node.id), place))
    .map(node => stepChain(board, place, localId(place, node.id)!).at(-1)!);
}
const planNodes = (board: SdkBoard, place: PlanPlace) => board.nodes.filter(node => planStep(node, place));

function finished(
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

function title(node: TaskNode, place: PlanPlace): string {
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

function same(a: Assignee, b: Assignee): boolean {
  return a === undefined || b === undefined ? a === b : a.kind === b.kind && a.id === b.id;
}

const userLabel = () => tryUiText("workbench.agent-host.plan.owner-user") ?? "User";
const sessionLabel = () => tryUiText("workbench.agent-host.plan.owner-session") ?? "This session";

function ownerOf(runtime: Runtime, assignee: Assignee, session: string): AgentStepOwner {
  if (!assignee) return { kind: "none", label: tryUiText("workbench.agent-host.plan.owner-none") ?? "Unclaimed" };
  if (assignee.kind === "human") return { kind: "person", label: userLabel(), actor_id: assignee.id };
  if (assignee.kind === "session") {
    if (assignee.id === session) return { kind: "session", label: sessionLabel() };
    const child = runtime.subagents.list().find(one => one.session.id === assignee.id);
    if (child) {
      const childTitle = subtaskTitle(child);
      return {
        kind: "subtask",
        label: tryUiText("workbench.agent-host.plan.owner-subtask", { title: childTitle }) ?? `Task "${childTitle}"`,
        title: childTitle,
        subagent_id: child.ref.id,
      };
    }
    return { kind: "other", label: tryUiText("workbench.agent-host.plan.owner-other-session") ?? "Another session" };
  }
  return { kind: "other", label: tryUiText("workbench.agent-host.plan.owner-other-role") ?? "Another role" };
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
    label: tryUiText("workbench.agent-host.plan.owner-expired", { owner: owner.label, hours }) ?? `${owner.label} (claim expired, no activity for ${hours} hours)`,
    expired: true,
  };
}

function reportBy(runtime: Runtime, report: Report, session: string): ReportAuthor | undefined {
  if (report.handover) return { kind: "handover", label: tryUiText("workbench.agent-host.plan.by-handover") ?? "Reassigned" };
  if (report.human) return { kind: "person", label: userLabel() };
  if (!report.session) return undefined;
  const { kind, label, title: authorTitle } = ownerOf(runtime, report.session, session);
  return { kind: kind === "session" || kind === "subtask" ? kind : "other", label, ...(authorTitle ? { title: authorTitle } : {}) };
}

function reportNote(runtime: Runtime, report: Report, session: string): string {
  if (!report.handover) return report.note;
  const from = ownerOf(runtime, report.handover.from, session).label;
  const to = ownerOf(runtime, report.handover.to, session).label;
  // R8 third-party format fallback: Prologue supplies an unstructured handover note. Translate known SDK labels for display only.
  const why = /^taken on by subagent /.test(report.note)
    ? tryUiText("workbench.agent-host.plan.handover-to-subtask") ?? "handed off to delegated task"
    : /ended \((\w+)\) without finishing/.test(report.note)
      ? tryUiText("workbench.agent-host.plan.handover-returned") ?? "returned unfinished when delegated task ended"
      : report.note;
  return tryUiText("workbench.agent-host.plan.handover-note", { from, to, why }) ?? `${from} → ${to} (${why})`;
}

/** English handover note for model-facing plan snapshots (Dec 74). */
function reportNoteForModel(runtime: Runtime, report: Report, session: string): string {
  if (!report.handover) return report.note;
  const from = modelOwnerLabel(ownerOf(runtime, report.handover.from, session));
  const to = modelOwnerLabel(ownerOf(runtime, report.handover.to, session));
  const why = /^taken on by subagent /.test(report.note)
    ? "handed off to subtask"
    : /ended \((\w+)\) without finishing/.test(report.note)
      ? "returned when subtask ended unfinished"
      : report.note;
  return `${from} -> ${to} (${why})`;
}

function modelReportNote(runtime: Runtime, report: Report, session: string): string {
  if (!report.handover) return report.note;
  const label = (one: Assignee) => modelOwnerLabel(ownerOf(runtime, one, session));
  return `${label(report.handover.from)} -> ${label(report.handover.to)} (${report.note})`;
}

/** Deterministic, collision-resistant fence boundary bound to the complete serialized payload (`S-13` / KV-cache stability). */
function deterministicBoundary(prefix: string, data: unknown): string {
  return `${prefix}_${createHash("sha256").update(JSON.stringify(data)).digest("hex")}`;
}

/** One step formatted for English model-facing plan context. */
function stepLine(runtime: Runtime, node: TaskNode, place: PlanPlace, session: string, alive?: (session: string) => boolean, unknownStepIds?: ReadonlySet<string>): string {
  const last = node.reports.at(-1), owner = claimOf(runtime, node, session, alive);
  const by = last && reportBy(runtime, last, session)?.kind;
  const latest = last ? `; latest${by ? ` (${by})` : ""}: ${modelReportNote(runtime, last, session)}` : "";
  const canonical = canonicalLocalId(place, node.id);
  const unknown = Boolean(canonical && unknownStepIds?.has(canonical));
  const stateText = unknown ? "needs-reconciliation (unknown command outcome)" : node.state;
  return `- ${node.id} "${title(node, place)}" [${stateText}], owner: ${modelOwnerLabel(owner)}${latest}`;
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
    estimateSource = "human";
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
const decisionNote = (decision: Decision) => decision.kind === "confirm-done"
  ? tryUiText("workbench.agent-host.plan.user-confirmed", { note: decision.note }) ?? `User confirmed complete: ${decision.note}`
  : tryUiText("workbench.agent-host.plan.user-rerun", { note: decision.note }) ?? `User chose to rerun: ${decision.note}`;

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
  const shapedNodes = executionOrder(board, place).map(activeNode => {
    const id = canonicalLocalId(place, activeNode.id) ?? activeNode.id;
    const chain = stepChain(board, place, id);
    const origNode = chain[0] ?? activeNode;
    const metrics = parseNodeMetrics(chain, place, stepFacts, unknownStepIds);
    const stepLog = stepFacts?.[id] ?? [];
    const inserted = stepLog.find(fact => fact.kind === "insert")?.insertion;
    const facts = stepLog.filter(isDecided);
    const chainReports = chain.flatMap(entry => entry.reports);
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
          note: reportNote(runtime, report, session),
          at_ms: report.atMs,
          ...(by ? { by } : {}),
          ...(report.handover ? { handover: true as const } : {}),
          ...(report.inputs?.length ? { inputs: inputRefs(report.inputs) } : {}),
          ...(decision ? { decision } : {}),
        };
      }),
      // A decision that changed nothing on the board (confirming a step already done) still shows, and still counts.
      ...facts.filter(isDecision).filter(one => !one.reported).map(one => ({
        note: decisionNote(one), at_ms: one.at_ms, by: { kind: "person" as const, label: userLabel() }, decision: one.kind,
      })),
    ].sort((a, b) => a.at_ms - b.at_ms);
    return {
      id,
      state: activeNode.state,
      reports,
      owner: claimOf(runtime, activeNode, session, alive),
      title: title(activeNode, place),
      depends_on: [...new Set(activeNode.dependsOn.flatMap(dep => { const c = canonicalLocalId(place, dep); return c && c !== id ? [c] : []; }))],
      ...(inserted ? { inserted } : {}),
      ...(origNode.origins?.length ? { origins: inputRefs(origNode.origins) } : {}),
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

function inputRefs(refs: readonly { session: string; input: string }[]): AgentInputRef[] {
  return refs.map(ref => ({ session_id: ref.session, input_id: ref.input }));
}

type ReportStep = (nodeId: string, note: string, to?: TaskNode["state"], atMs?: number) => Promise<void>;

async function reconcileAmendedStep(options: {
  runtime: Runtime;
  place: PlanPlace;
  target: TaskNode;
  action: "confirm-done" | "rerun";
  note: string;
  facts: readonly StepFact[];
  person: { kind: "human"; id: string };
  roundSession?: ExactRef<"session">;
  dependents: (id: string) => string[];
  exactNode: (id: string) => TaskNode;
  replaced: (deps: readonly string[], from: string, to: readonly string[]) => string[];
  report: ReportStep;
  rewire: (nodeId: string, dependsOn: string[]) => Promise<void>;
  setBoard: (next: SdkBoard) => void;
}): Promise<StepFact> {
  const { runtime, place, target, action, note, facts, person, roundSession, dependents, exactNode, replaced, report, rewire, setBoard } = options;
  const ref = place.ref;
  const stepKey = canonicalLocalId(place, target.id) ?? target.id;
  // Every report of this decision is made at one moment; the last of them is the one that records it.
  const nowMs = Math.max(Date.now(), (facts.at(-1)?.at_ms ?? 0) + 1);
  if (action === "confirm-done") {
    if (target.state === "cancelled" || target.state === "not-started") {
      throw agentErrors.plan_step_refused("Cannot confirm an unstarted or skipped step", { key: "workbench.agent-host.error.step-not-executed" });
    }
    if (target.state === "failed") {
      setBoard(await runtime.boards.retry({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: target.id, note: tryUiText("workbench.agent-host.plan.user-checking-start") ?? "User started reviewing", atMs: nowMs, human: person }));
    } else if (target.state === "needs-reconciliation" || target.state === "blocked" || target.state === "waiting") {
      await report(target.id, tryUiText("workbench.agent-host.plan.user-checking-start") ?? "User started reviewing", "ready", nowMs);
    }
    if (exactNode(target.id).state === "ready") await report(target.id, tryUiText("workbench.agent-host.plan.user-checking") ?? "User reviewing", "running", nowMs);
    const reported = exactNode(target.id).state === "running";
    if (reported) await report(target.id, tryUiText("workbench.agent-host.plan.user-confirmed", { note }) ?? `User confirmed complete: ${note}`, "succeeded", nowMs);
    return { kind: "confirm-done", at_ms: nowMs, note, reported };
  }
  if (target.state === "cancelled") throw agentErrors.plan_step_refused("Cannot directly rerun a skipped step", { key: "workbench.agent-host.error.step-skipped" });
  const rerunNote = tryUiText("workbench.agent-host.plan.user-rerun", { note }) ?? `User chose to rerun: ${note}`;
  if (target.state === "succeeded") {
    const seq = stepChain(runtime.boards.get(ref), place, stepKey).length;
    const rerunId = fullId(place, `rerun--${stepKey}--${seq}`);
    const after = dependents(target.id);
    const holder = target.assignee?.kind === "human" ? target.assignee : (roundSession ?? target.assignee);
    setBoard(await runtime.boards.add({
      ref,
      expectedVersion: runtime.boards.get(ref).version,
      nodes: [{
        id: rerunId,
        title: title(target, place),
        ...(target.parent ? { parent: target.parent } : {}),
        dependsOn: [target.id],
        onFailure: "block-for-human",
        ...(holder ? { assignee: holder } : {}),
      }],
    }));
    await report(rerunId, rerunNote, undefined, nowMs);
    for (const nextId of after) await rewire(nextId, replaced(exactNode(nextId).dependsOn, target.id, [rerunId]));
  } else if (target.state === "failed") {
    setBoard(await runtime.boards.retry({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: target.id, note: rerunNote, atMs: nowMs, human: person }));
  } else if (target.state === "running") {
    await report(target.id, tryUiText("workbench.agent-host.plan.marked-rerun") ?? "Marked for rerun", "needs-reconciliation", nowMs);
    await report(target.id, rerunNote, "ready", nowMs);
  } else if (target.state === "needs-reconciliation" || target.state === "blocked" || target.state === "waiting") {
    await report(target.id, rerunNote, "ready", nowMs);
  } else {
    await report(target.id, rerunNote, undefined, nowMs);
  }
  return { kind: "rerun", at_ms: nowMs, note, reported: true };
}

async function removeStepFromScope(options: {
  runtime: Runtime;
  ref: ExactRef<"task-board">;
  target: TaskNode;
  reason: string;
  person: { kind: "human"; id: string };
  dependents: (id: string) => string[];
  node: (id: string) => TaskNode;
  replaced: (deps: readonly string[], from: string, to: readonly string[]) => string[];
  report: ReportStep;
  rewire: (nodeId: string, dependsOn: string[]) => Promise<void>;
  setBoard: (next: SdkBoard) => void;
}): Promise<void> {
  const { runtime, ref, target, reason, person, dependents, node, replaced, report, rewire, setBoard } = options;
  if (["running", "succeeded", "cancelled"].includes(target.state)) {
    throw target.state === "running"
      ? agentErrors.plan_step_refused("Cannot remove a running step", { key: "workbench.agent-host.error.step-running" })
      : agentErrors.plan_step_refused("Cannot remove a finished step", { key: "workbench.agent-host.error.step-ended" });
  }
  const after = dependents(target.id);
  if (target.state === "failed") {
    setBoard(await runtime.boards.retry({
      ref,
      expectedVersion: runtime.boards.get(ref).version,
      nodeId: target.id,
      note: reason
        ? tryUiText("workbench.agent-host.plan.removed-failed-reason", { reason }) ?? `User removed failed step from this turn's scope: ${reason}`
        : tryUiText("workbench.agent-host.plan.removed-failed") ?? "User removed failed step from this turn's scope",
      atMs: Date.now(),
      human: person,
    }));
  }
<<<<<<< HEAD
  await report(target.id, `User removed from scope${reason}`, "cancelled");
=======
  await report(target.id, reason
    ? tryUiText("workbench.agent-host.plan.removed-reason", { reason }) ?? `User removed from this turn's scope: ${reason}`
    : tryUiText("workbench.agent-host.plan.removed") ?? "User removed from this turn's scope", "cancelled");
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
  for (const id of after) await rewire(id, replaced(node(id).dependsOn, target.id, target.dependsOn));
}

async function amendPlan(
  runtime: Runtime,
  place: PlanPlace,
  amendment: AgentStepAmendment,
  actor: string,
  roundSession: ExactRef<"session"> | undefined,
  ledger: RoundLedger,
  stepFacts: StepFactLog | undefined,
  onStepFact: (stepId: string, fact: StepFact) => Promise<void>,
  unknownStepIds?: ReadonlySet<string>,
): Promise<SdkBoard> {
  const ref = place.ref;
  let board = runtime.boards.get(ref);
  if (amendment.kind !== "reconcile" && finished(board, place, stepFacts, unknownStepIds)) {
    throw agentErrors.plan_step_refused("Cannot edit a finished plan", { key: "workbench.agent-host.error.plan-ended" });
  }
  const text = (value: string | undefined, key: string) => {
    const trimmed = value?.trim();
    if (!trimmed) throw agentErrors.plan_input_invalid("Required step field is empty", { key });
    return trimmed;
  };
  const exactNode = (id: string) => { const found = board.nodes.find(entry => entry.id === id); if (!found || !planStep(found, place)) throw agentErrors.plan_step_unknown("Plan step not found", { key: "workbench.agent-host.error.step-missing" }); return found; };
  const node = (id: string) => {
    const exact = board.nodes.find(entry => entry.id === id);
    if (exact && planStep(exact, place)) return stepChain(board, place, canonicalLocalId(place, exact.id)!).at(-1)!;
    const canonical = isBasePlanLocal(id, place) ? id : canonicalLocalId(place, id);
    const active = canonical ? stepChain(board, place, canonical).at(-1) : undefined;
    if (!active) throw agentErrors.plan_step_unknown("Plan step not found", { key: "workbench.agent-host.error.step-missing" });
    return active;
  };
  const person = { kind: "human" as const, id: actor };
  const report: ReportStep = async (nodeId, note, to, atMs = Date.now()) => {
    board = await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, by: undefined, human: person, override: true, note, atMs, ...(to ? { to } : {}) });
  };
  /** What the person decided, kept by the Host next to the board: metrics are read from these, not from the notes. */
  const record = (nodeId: string, fact: StepFact) => onStepFact(canonicalLocalId(place, nodeId) ?? nodeId, fact);
  const rewire = async (nodeId: string, dependsOn: string[]) => {
    if (JSON.stringify(exactNode(nodeId).dependsOn) === JSON.stringify(dependsOn)) return;
    board = await runtime.boards.rewire({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, dependsOn });
  };
  const dependents = (id: string) => activePlanNodes(board, place).filter(entry => entry.dependsOn.includes(id) && (entry.state === "not-started" || entry.state === "ready")).map(entry => entry.id);
  const replaced = (deps: readonly string[], from: string, to: readonly string[]) => [...new Set(deps.flatMap(dep => dep === from ? to : [dep]))];
  const order = executionOrder(board, place).map(entry => entry.id);
  const target = "node" in amendment ? node(amendment.node) : undefined;
  switch (amendment.kind) {
    case "skip": {
<<<<<<< HEAD
      const reason = amendment.reason?.trim() ? `: ${amendment.reason.trim()}` : "";
=======
      const reason = amendment.reason?.trim() ?? "";
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      if (["running", "succeeded", "cancelled"].includes(target!.state)) throw target!.state === "running"
        ? agentErrors.plan_step_refused("Cannot skip a running step", { key: "workbench.agent-host.error.step-running" })
        : agentErrors.plan_step_refused("Cannot skip a finished step", { key: "workbench.agent-host.error.step-ended" });
      const after = dependents(target!.id);
      if (target!.state === "failed") {
        if (!after[0]) throw agentErrors.plan_step_refused("No dependent step follows the failed step", { key: "workbench.agent-host.error.step-no-next" });
        const at = Date.now();
<<<<<<< HEAD
        await report(after[0], `User bypassed failed step "${title(target!, place)}"${reason}`, undefined, at);
        await record(target!.id, { kind: "skip", at_ms: at });
      } else {
        const at = Date.now();
        await report(target!.id, `User skipped${reason}`, "cancelled", at);
=======
        const stepTitle = title(target!, place);
        await report(after[0], reason
          ? tryUiText("workbench.agent-host.plan.bypassed-failed-reason", { title: stepTitle, reason }) ?? `User chose to bypass failed step "${stepTitle}": ${reason}`
          : tryUiText("workbench.agent-host.plan.bypassed-failed", { title: stepTitle }) ?? `User chose to bypass failed step "${stepTitle}"`, undefined, at);
        await record(target!.id, { kind: "skip", at_ms: at });
      } else {
        const at = Date.now();
        await report(target!.id, reason
          ? tryUiText("workbench.agent-host.plan.user-skipped-reason", { reason }) ?? `User skipped: ${reason}`
          : tryUiText("workbench.agent-host.plan.user-skipped") ?? "User skipped", "cancelled", at);
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
        await record(target!.id, { kind: "skip", at_ms: at });
      }
      for (const id of after) await rewire(id, replaced(node(id).dependsOn, target!.id, target!.dependsOn));
      break;
    }
    case "insert": {
      const anchor = node(amendment.after);
      const heading = text(amendment.title, "workbench.agent-host.error.step-title"), acceptance = text(amendment.acceptance, "workbench.agent-host.error.step-acceptance");
      if (amendment.story_points !== undefined && !isValidStoryPoints(amendment.story_points)) {
        throw agentErrors.plan_input_invalid("Story points must be positive", { key: "workbench.agent-host.error.step-points" });
      }
      const parentNode = amendment.parent_id ? node(amendment.parent_id).id : anchor.parent;
      const id = fullId(place, `user-${activePlanNodes(board, place).filter(entry => canonicalLocalId(place, entry.id)!.startsWith("user-")).length + 1}`), after = dependents(anchor.id);
      const holder = amendment.mine ? person : roundSession;
      if (amendment.origin !== undefined && !roundSession) throw agentErrors.plan_input_invalid("Cannot link step origin without a round session", { key: "workbench.agent-host.error.step-origin" });
      const origins = amendment.origin === undefined ? {} : { origins: [{ session: roundSession!.id, input: amendment.origin }] };
      if (amendment.origin !== undefined) checkOrigin(amendment.origin, ledger());
      const reason = amendment.estimate_reason?.trim() || undefined;
      board = await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes: [{ id, title: heading, ...(parentNode ? { parent: parentNode } : {}), dependsOn: [anchor.id], onFailure: "block-for-human", ...(holder ? { assignee: holder } : {}), ...origins }] });
      const at = Date.now();
      await record(id, { kind: "insert", at_ms: at, insertion: { acceptance, author: { kind: "person", actor_id: person.id } } });
<<<<<<< HEAD
      await report(id, `Acceptance criteria: ${acceptance}`, undefined, at);
=======
      await report(id, tryUiText("workbench.agent-host.plan.acceptance", { acceptance }) ?? `Acceptance criteria: ${acceptance}`, undefined, at);
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      if (amendment.story_points !== undefined) {
        await record(id, { kind: "estimate", at_ms: at, story_points: amendment.story_points, ...(reason ? { reason } : {}) });
      }
      for (const next of after) await rewire(next, replaced(node(next).dependsOn, anchor.id, [id]));
      break;
    }
    case "estimate": {
      if (amendment.story_points !== null && !isValidStoryPoints(amendment.story_points)) {
        throw agentErrors.plan_input_invalid("Story point estimate must be positive or null", { key: "workbench.agent-host.error.step-estimate" });
      }
<<<<<<< HEAD
      const reason = amendment.reason?.trim() ? ` (reason: ${amendment.reason.trim()})` : "";
      const at = Date.now();
      await report(target!.id, amendment.story_points === null ? `User cleared estimate${reason}` : `User re-estimated: ${amendment.story_points} points${reason}`, undefined, at);
      await record(target!.id, { kind: "estimate", at_ms: at, story_points: amendment.story_points, ...(reason ? { reason: amendment.reason!.trim() } : {}) });
=======
      const reason = amendment.reason?.trim() ?? "";
      const at = Date.now();
      const estimateNote = amendment.story_points === null
        ? reason
          ? tryUiText("workbench.agent-host.plan.estimate-cleared-reason", { reason }) ?? `User cleared the estimate (reason: ${reason})`
          : tryUiText("workbench.agent-host.plan.estimate-cleared") ?? "User cleared the estimate"
        : reason
          ? tryUiText("workbench.agent-host.plan.estimate-set-reason", { points: amendment.story_points, reason }) ?? `User updated estimate to ${amendment.story_points} points (reason: ${reason})`
          : tryUiText("workbench.agent-host.plan.estimate-set", { points: amendment.story_points }) ?? `User updated estimate to ${amendment.story_points} points`;
      await report(target!.id, estimateNote, undefined, at);
      await record(target!.id, { kind: "estimate", at_ms: at, story_points: amendment.story_points, ...(reason ? { reason } : {}) });
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      break;
    }
    case "progress": {
      if (typeof amendment.progress !== "number" || !Number.isFinite(amendment.progress) || amendment.progress < 0 || amendment.progress > 1) {
        throw agentErrors.plan_input_invalid("Step progress must be between zero and one", { key: "workbench.agent-host.error.step-progress" });
      }
      if (ENDED.includes(target!.state)) throw agentErrors.plan_step_refused("Cannot update progress on a finished step", { key: "workbench.agent-host.error.step-ended" });
      const basis = text(amendment.basis, "workbench.agent-host.error.step-basis");
      const pct = Math.min(99, Math.max(0, Math.round(amendment.progress * 100)));
      const at = Date.now();
<<<<<<< HEAD
      await report(target!.id, `Progress updated (${pct}%): ${basis}`, undefined, at);
=======
      await report(target!.id, tryUiText("workbench.agent-host.plan.progress-updated", { percent: pct, basis }) ?? `Progress update (${pct}%): ${basis}`, undefined, at);
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      await record(target!.id, { kind: "progress", at_ms: at, progress: Math.min(0.99, pct / 100), basis });
      break;
    }
    case "remove-scope": {
<<<<<<< HEAD
      await removeStepFromScope({ runtime, ref, target: target!, reason: amendment.reason?.trim() ? `: ${amendment.reason.trim()}` : "", person, dependents, node: exactNode, replaced, report, rewire, setBoard: next => { board = next; } });
=======
      await removeStepFromScope({ runtime, ref, target: target!, reason: amendment.reason?.trim() ?? "", person, dependents, node: exactNode, replaced, report, rewire, setBoard: next => { board = next; } });
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      await record(target!.id, { kind: "remove-scope", at_ms: Date.now() });
      break;
    }
    case "reconcile": {
      const facts = stepFacts?.[canonicalLocalId(place, target!.id) ?? target!.id] ?? [];
      await record(target!.id, await reconcileAmendedStep({ runtime, place, target: target!, action: amendment.action, note: text(amendment.note, "workbench.agent-host.error.step-confirmation"), facts, person, roundSession, dependents, exactNode, replaced, report, rewire, setBoard: next => { board = next; } }));
      break;
    }
    case "unblock": {
      if (target!.state !== "blocked") throw agentErrors.plan_step_refused("Step is not blocked", { key: "workbench.agent-host.error.step-not-blocked" });
      const note = text(amendment.note, "workbench.agent-host.error.step-decision"), at = Date.now();
<<<<<<< HEAD
      await report(target!.id, `User decided: ${note}`, "ready", at);
=======
      await report(target!.id, tryUiText("workbench.agent-host.plan.user-decision", { note }) ?? `User decision: ${note}`, "ready", at);
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      await record(target!.id, { kind: "unblock", at_ms: at, note, reported: true });
      break;
    }
    case "move": {
      const at = order.indexOf(target!.id), upper = amendment.direction === "up" ? order[at - 1] : target!.id, lower = amendment.direction === "up" ? target!.id : order[at + 1];
      if (!upper || !lower) throw amendment.direction === "up"
        ? agentErrors.plan_step_refused("Cannot move the first step up", { key: "workbench.agent-host.error.step-first" })
        : agentErrors.plan_step_refused("Cannot move the last step down", { key: "workbench.agent-host.error.step-last" });
      const first = node(upper), second = node(lower);
      if (![first, second].every(entry => entry.state === "not-started" || entry.state === "ready")) throw agentErrors.plan_step_refused("Cannot swap steps that have started", { key: "workbench.agent-host.error.step-started" });
      if (!second.dependsOn.includes(first.id)) throw agentErrors.plan_step_refused("Dependencies prevent swapping these steps", { key: "workbench.agent-host.error.step-dependencies" });
      const tail = dependents(second.id), base = [...first.dependsOn];
      await rewire(second.id, replaced(second.dependsOn, first.id, base));
      await rewire(first.id, [second.id]);
      for (const id of tail) await rewire(id, replaced(node(id).dependsOn, second.id, [first.id]));
<<<<<<< HEAD
      await report(target!.id, `User moved this step ${amendment.direction === "up" ? "earlier" : "later"}, swapping with "${title(amendment.direction === "up" ? first : second, place)}"`);
=======
      const swappedTitle = title(amendment.direction === "up" ? first : second, place);
      await report(target!.id, amendment.direction === "up"
        ? tryUiText("workbench.agent-host.plan.moved-up", { title: swappedTitle }) ?? `User moved this step earlier, swapping with "${swappedTitle}"`
        : tryUiText("workbench.agent-host.plan.moved-down", { title: swappedTitle }) ?? `User moved this step later, swapping with "${swappedTitle}"`);
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      break;
    }
    case "assign": {
      if (ENDED.includes(target!.state)) throw agentErrors.plan_step_refused("Cannot reassign a finished step", { key: "workbench.agent-host.error.step-ended" });
      const to = amendment.to === "me" ? person : roundSession;
      if (!to) throw agentErrors.plan_step_refused("Cannot hand a step back without its session", { key: "workbench.agent-host.error.step-no-session" });
      if (same(target!.assignee, to)) throw amendment.to === "me"
        ? agentErrors.plan_step_refused("Step already assigned to the person", { key: "workbench.agent-host.error.step-mine" })
        : agentErrors.plan_step_refused("Step already assigned to this session", { key: "workbench.agent-host.error.step-owned" });
<<<<<<< HEAD
      board = await runtime.boards.handOver({ ref, nodeId: target!.id, from: target!.assignee, to, note: amendment.to === "me" ? "User reassigned to themselves" : "User handed back to this session", atMs: Date.now(), human: person });
=======
      board = await runtime.boards.handOver({
        ref, nodeId: target!.id, from: target!.assignee, to,
        note: amendment.to === "me"
          ? tryUiText("workbench.agent-host.plan.assigned-to-me") ?? "User reassigned this step to themselves"
          : tryUiText("workbench.agent-host.plan.returned-to-session") ?? "User returned this step to this session",
        atMs: Date.now(), human: person,
      });
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      break;
    }
    case "resolve": {
      const note = text(amendment.note, "workbench.agent-host.error.step-result");
      if (!same(target!.assignee, person)) throw agentErrors.plan_step_refused("Only the step assignee can report its result", { key: "workbench.agent-host.error.step-claim" });
      if (target!.state === "not-started") throw agentErrors.plan_step_refused("Step prerequisites are incomplete", { key: "workbench.agent-host.error.step-waiting" });
      if (ENDED.includes(target!.state)) throw agentErrors.plan_step_refused("Cannot report a result on a finished step", { key: "workbench.agent-host.error.step-ended" });
<<<<<<< HEAD
      if (target!.state === "blocked") await report(target!.id, "User started working", "ready");
      if (node(target!.id).state === "ready") await report(target!.id, "User started working", "running");
      await report(target!.id, `User ${amendment.state === "succeeded" ? "completed" : "marked failed"}: ${note}`, amendment.state);
=======
      if (target!.state === "blocked") await report(target!.id, tryUiText("workbench.agent-host.plan.user-handling") ?? "User started handling", "ready");
      if (node(target!.id).state === "ready") await report(target!.id, tryUiText("workbench.agent-host.plan.user-handling") ?? "User started handling", "running");
      await report(target!.id, amendment.state === "succeeded"
        ? tryUiText("workbench.agent-host.plan.user-completed", { note }) ?? `User completed: ${note}`
        : tryUiText("workbench.agent-host.plan.user-failed", { note }) ?? `User marked failed: ${note}`, amendment.state);
>>>>>>> b5c0c74d9d (fix(i18n,cleanup): audit batch B8 — PR-20..22, PR-38, PR-59, PR-60)
      break;
    }
  }
  return board;
}

/**
 * Projects confirmed plans onto conversation boards and translates human plan amendments to SDK board operations.
 * Model-facing instructions, snapshots, and steering notices are English single-source text aligned with `TASKBOARD_PROMPT`.
 */
export function createConfirmedPlanBoards(
  runtime: Runtime,
  boards: ConversationBoards,
  original: (run: AgentRunRef) => Promise<PrologueStepBinding | undefined>,
  recordFact: (run: AgentRunRef, entry: () => { stepId: string; fact: StepFact }) => Promise<void>,
  steer?: (run: AgentRunRef, text: string) => Promise<boolean>,
  alive?: (session: string) => boolean,
  unknownStepsOf?: (place: PlanPlace, session: string) => Promise<ReadonlySet<string>>,
) {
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
      const unknown = await unknownStepsOf?.(place, session);
      return summary(runtime, runtime.boards.get(place.ref), place, session, alive, unknown);
    },
    async standing(place: PlanPlace, session: string) {
      let board: SdkBoard;
      try { board = runtime.boards.get(place.ref); } catch { return ""; }
      const unknown = await unknownStepsOf?.(place, session);
      if (finished(board, place, undefined, unknown)) return "";
      return composePrompt(PLAN_OPEN.body, summary(runtime, board, place, session, alive, unknown));
    },
    async resume(run: AgentRunRef): Promise<PlanPlace> {
      const attempt = await original(run), place = await placeFor(run, attempt);
      if (!place) throw agentErrors.plan_step_refused("No plan to resume for this round", { key: "workbench.agent-host.error.plan-missing" });
      const unknown = await unknownStepsOf?.(place, run.session_id);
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
      const unknown = await unknownStepsOf?.(place, run.session_id);
      return shape(runtime, runtime.boards.get(place.ref), place, run.session_id, alive, attempt.step_facts, unknown);
    },
    async amend(run: AgentRunRef, amendment: AgentStepAmendment, actor: string, ledger: RoundLedger): Promise<AgentStepBoard> {
      const attempt = await original(run), place = await placeFor(run, attempt);
      if (!place) throw agentErrors.plan_step_refused("Cannot amend a round without a confirmed plan", { key: "workbench.agent-host.error.plan-missing" });
      const unknown = await unknownStepsOf?.(place, run.session_id);
      const board = await amendPlan(
        runtime,
        place,
        amendment,
        actor,
        attempt!.session,
        ledger,
        attempt!.step_facts,
        (stepId, fact) => recordFact(run, () => ({ stepId, fact })),
        unknown,
      );
      const updatedAttempt = await original(run);
      const updatedUnknown = await unknownStepsOf?.(place, run.session_id);
      return shape(runtime, board, place, run.session_id, alive, updatedAttempt?.step_facts ?? attempt!.step_facts, updatedUnknown);
    },
    close() { unsubscribe(); for (const id of [...following.keys()]) stopFollowing(id); },
  };
}
