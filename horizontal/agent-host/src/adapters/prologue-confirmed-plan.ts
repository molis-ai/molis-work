import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { fillPrompt, composePrompt } from "@molis-ai/molis-work-service-prompts";
import { CONFIRMED_PLAN, PLAN_OPEN, PLAN_SNAPSHOT, PLAN_UPDATE } from "../run-prompts.js";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type {
  AgentExecutionPlan,
  AgentRunRef,
  AgentStepBoard,
  AgentStepOwner,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { subtaskTitle } from "./prologue-board-view.js";
import { neverStood } from "./prologue-board-nodes.js";
import { planPrefix } from "./prologue-session-index.js";
import { agentErrors } from "../errors.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import {
  applyUnknownCommandOutcomes,
  mergeStepFacts,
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
  return activePlanNodes(board, place).every(node => {
    const stepKey = canonicalLocalId(place, node.id)!;
    const standing = stepStanding(stepChain(board, place, stepKey), place, stepFacts, unknownStepIds);
    return !standing.unknown_outcome && (node.state === "succeeded" || node.state === "cancelled" || node.state === "failed" && Boolean(standing.skipped));
  });
}

function planVersion(board: SdkBoard, place: PlanPlace, stepFacts?: StepFactLog): number {
  const boardMax = planNodes(board, place).reduce((max, node) => Math.max(max, node.changedAt ?? board.version), 0);
  return boardMax + Object.values(stepFacts ?? {}).reduce((sum, facts) => sum + facts.length, 0);
}

export function stepTitle(node: TaskNode, place: PlanPlace): string {
  return place.plan.steps.find(step => step.id === canonicalLocalId(place, node.id))?.title ?? node.title;
}

/** The step this one took the place of when the person changed its words. */
function replacedBy(board: SdkBoard, place: PlanPlace, id: string): string | undefined {
  const from = board.nodes.find(node => node.id === fullId(place, id))?.from, before = from?.board === place.ref.id ? canonicalLocalId(place, from.node) : undefined;
  return before === id ? undefined : before;
}

function executionOrder(board: SdkBoard, place: PlanPlace): TaskNode[] {
  const rank = (id: string) => {
    const canonical = canonicalLocalId(place, id);
    // In other words, a step keeps its place.
    let first = canonical;
    for (let before = first && replacedBy(board, place, first); before; before = replacedBy(board, place, before)) first = before;
    const index = place.plan.steps.findIndex(step => step.id === first);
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

function reportBy(runtime: Runtime, report: Report, session: string): ReportAuthor | undefined {
  if (report.handover) return { kind: "handover", label: "Reassigned" };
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

/** What the person's changes and the round's commands left of a step, beside its state on the board. */
type StepStanding = Pick<AgentStepBoard["nodes"][number], "skipped" | "scope_removed" | "unknown_outcome">;

type Decision = Extract<StepFact, { kind: "confirm-done" | "rerun" }>;
const isDecision = (fact: StepFact): fact is Decision => fact.kind === "confirm-done" || fact.kind === "rerun";
/** Every fact a report of the person's carries as its `decision`: a reconcile, or letting a blocked step go on. */
type Decided = Extract<StepFact, { kind: "confirm-done" | "rerun" | "unblock" | "resolve" }>;
const isDecided = (fact: StepFact): fact is Decided => isDecision(fact) || fact.kind === "unblock" || fact.kind === "resolve";

/** A rerun decided on a step that had succeeded, whose new cell is not on the board yet: the old success does not count. */
function isUnreplacedPreRerunSuccess(chain: readonly TaskNode[], decision: Decision | undefined): boolean {
  if (decision?.kind !== "rerun" || chain.length !== 1) return false;
  const activeNode = chain[0]!;
  return activeNode.state === "succeeded" && !activeNode.reports.some(report => report.atMs > decision.at_ms);
}

function stepStanding(chain: readonly TaskNode[], place: PlanPlace, stepFacts?: StepFactLog, unknownStepIds?: ReadonlySet<string>): StepStanding {
  const activeNode = chain.at(-1)!, local = canonicalLocalId(place, chain[0]!.id);
  const facts = (local && stepFacts?.[local]) || [];
  const unknownOutcome = isUnreplacedPreRerunSuccess(chain, facts.filter(isDecision).at(-1))
    || Boolean(local && unknownStepIds?.has(local)) || activeNode.state === "needs-reconciliation";
  return {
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
  const nodes = executionOrder(board, place).map(activeNode => {
    const id = canonicalLocalId(place, activeNode.id) ?? activeNode.id;
    const chain = stepChain(board, place, id);
    const stepLog = stepFacts?.[id] ?? [];
    const inserted = stepLog.find(fact => fact.kind === "insert")?.insertion, replaces = replacedBy(board, place, id);
    const facts = stepLog.filter(isDecided);
    const chainReports = chain.flatMap(entry => entry.reports);
    // A decision that wrote a report marks the last report the person made at that moment (any first steps come before it).
    const decided = new Map<number, Decided>();
    for (const one of facts) {
      if (!one.reported) continue;
      let at = chainReports.length - 1;
      while (at >= 0 && !(chainReports[at]!.human && chainReports[at]!.atMs === one.at_ms)) at--;
      if (at >= 0) decided.set(at, one);
    }
    const reports = [
      ...chainReports.map((report, at) => {
        const by = reportBy(runtime, report, session), decision = decided.get(at);
        return {
          note: reportNote(runtime, report, session),
          at_ms: report.atMs,
          ...(by ? { by } : {}),
          ...(report.handover ? { handover: true as const } : {}),
          ...(decision && decision.kind !== "resolve" ? { decision: decision.kind } : {}),
          ...(decision?.note ? { words: decision.note } : {}),
        };
      }),
      // A decision that changed nothing on the board (confirming a step already done) still shows, and still counts.
      ...facts.filter(isDecision).filter(one => !one.reported).map(one => ({
        note: decisionNote(one), at_ms: one.at_ms, by: { kind: "person" as const, label: userLabel() }, decision: one.kind, ...(one.note ? { words: one.note } : {}),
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
      ...(replaces ? { replaces } : {}),
      ...(place.plan.steps.some(step => step.id === id && step.held_by) ? { held_by: "person" as const } : {}),
      ...stepStanding(chain, place, stepFacts, unknownStepIds),
    };
  });
  return {
    taskboard_id: board.ref.id,
    plan: place.revision,
    version: planVersion(board, place, stepFacts),
    terminal: finished(board, place, stepFacts, unknownStepIds),
    nodes,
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
    async admit(plan: AgentExecutionPlan, owner: ExactRef<"session">, revision: number, actor: string): Promise<PlanPlace> {
      const ref = await boards.open(owner.id), place: PlanPlace = { ref, revision, prefix: planPrefix(revision), plan };
      if (!plan.steps.length || runtime.boards.get(ref).nodes.some(node => node.id === fullId(place, plan.steps[0]!.id))) return place;
      const nodes = plan.steps.map((step, index) => ({
        id: fullId(place, step.id), title: step.title,
        dependsOn: (step.depends_on ?? (index ? [plan.steps[index - 1]!.id] : [])).map(id => fullId(place, id)),
        onFailure: "block-for-human" as const, assignee: step.held_by === "person" ? { kind: "human" as const, id: actor } : owner,
      }));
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
      return fillPrompt(CONFIRMED_PLAN.body, { board: place.ref.id, prefix: place.prefix });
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
