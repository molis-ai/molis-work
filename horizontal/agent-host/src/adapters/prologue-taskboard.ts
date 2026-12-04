import { SYSTEM_TOOL_NAMES, type ExactRef, type Runtime, type PolicyRule } from "@prologue/sdk";
import type { AgentExecutionPlan, AgentRunRef, AgentStepAmendment, AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import { activeNodeId, amendPlan, finished, fullId, localId, planPrefix, shape, stepLine, summary, type PlanPlace, type ReconciledStepEntry, type ReconciledStepMap, type RoundLedger } from "./prologue-plan-steps.js";
import { MOLIS_ACTION_TOOL_PREFIX, SUGGEST_TOOL_PREFIX } from "./prologue-action-tools.js";
import { AGENT_TOOLS, SURFACE_TOOLS } from "../tool-catalog.js";

/** The runtime tools the Host lets run without asking each time, as the tool set marks them. */
const UNASKED: ReadonlySet<string> = new Set(AGENT_TOOLS.flatMap(tool => tool.unasked && tool.runtime_name ? [tool.runtime_name] : []));

type SdkBoard = ReturnType<Runtime["boards"]["get"]>;

interface PrologueStepBinding {
  /** The revision of the confirmed plan this round admitted or continued; its cells are on the conversation's board. */
  plan_revision?: number;
  frozen: { execution_plan?: AgentExecutionPlan };
  /** The SDK session the round ran in: the steps' first holder. */
  session?: ExactRef<"session">;
  reconciled_steps?: ReconciledStepMap;
}

/** Where a round's confirmed plan is on its conversation's board; none for a round without one. */
export function placeOf(attempt: PrologueStepBinding | undefined, board: ExactRef<"task-board">): PlanPlace | undefined {
  if (attempt?.plan_revision === undefined || !attempt.frozen.execution_plan) return undefined;
  return { ref: board, revision: attempt.plan_revision, prefix: planPrefix(attempt.plan_revision), plan: attempt.frozen.execution_plan };
}

/** Only scoped progress metadata is automatic; all existing external effects still ask. */
export const agentExecutionRules: readonly PolicyRule[] = [
  // Reporting on its own steps and messaging another session of the project need no review each time (the person's
  // decision); reading a background command's output and waiting on it are reads, and so is a step's wait (`board-wait`):
  // it only says what the step waits for and ends the run. Every other system tool asks —
  // starting and stopping a background command among them. The side panel's browser tools are judged by what they do
  // on which site (prologue-surfaces.ts); an ask on the tool itself would outrank a site the person allowed.
  ...SYSTEM_TOOL_NAMES.filter(name => !UNASKED.has(name) && !(SURFACE_TOOLS as readonly string[]).includes(name)).map(name => ({ source: "runtime" as const, effect: "ask" as const, match: { what: "tool" as const, name } })),
  { source: "runtime", effect: "ask", match: { what: "tool", namePrefix: "mcp:" } },
  { source: "runtime", effect: "ask", match: { what: "tool", namePrefix: MOLIS_ACTION_TOOL_PREFIX } },
  // A round's suggestion to the person records a button and runs nothing; clicking it is the person's confirmation (D27).
  { source: "runtime", effect: "allow", match: { what: "tool", namePrefix: SUGGEST_TOOL_PREFIX } },
  // The side panel's browser has its own rules (prologue-surfaces.ts): looking is allowed and each action asks. A blanket
  // ask here would also stop looking, which raises no approval; without those rules a surface action is denied anyway.
  ...(["path", "command", "network"] as const).map(what => ({ source: "runtime" as const, effect: "ask" as const, match: { what } })),
  { source: "runtime", effect: "ask", match: { what: "other", labelPrefix: "" } },
];

/**
 * The SDK owns all board changes; this seam only puts a confirmed plan's steps on the conversation's board as cells, and
 * gives the person's changes to the SDK as board operations. Which boards a round may read or write is the runtime's
 * board rule (prologue-conversation-board.ts `access`).
 *
 * Every step has a holder: the round's session, a subtask it handed the step to, another session it handed it to, or
 * the person. `steer` tells a live round what others changed on its plan (a subtask's report, a step coming back); the
 * round's own reports and a person's changes (told through their own note) are not repeated.
 */
export function createPrologueTaskBoards(runtime: Runtime, boards: ConversationBoards, original: (run: AgentRunRef) => Promise<PrologueStepBinding | undefined>,
  steer?: (run: AgentRunRef, text: string) => Promise<boolean>,
  /** Whether a session has a round running now: a claim held by one that has not, and gone quiet, is marked expired. */
  alive?: (session: string) => boolean,
  /** Persist a human reconciliation decision on a step whose command ended with an unknown outcome (BL-222). */
  onReconcileStep?: (run: AgentRunRef, stepId: string, entry: ReconciledStepEntry) => Promise<void>,
  /** Steps of this plan that currently hold unreconciled unknown command outcomes from ended rounds (BL-222). */
  unknownStepsOf?: (place: PlanPlace, session: string) => Promise<ReadonlySet<string>>) {
  /** A round's plan, on its conversation's board. */
  const placeFor = async (run: AgentRunRef, attempt: PrologueStepBinding | undefined) =>
    attempt?.plan_revision === undefined ? undefined : placeOf(attempt, await boards.open(run.session_id));
  /*
   * Live rounds following their plan. A change someone else made to one of its steps (a subtask's report, a step handed
   * back) is told to the round once things settle for a moment, as one short note.
   */
  const following = new Map<string, { place: PlanPlace; run: AgentRunRef; nodes: Set<string>; timer?: ReturnType<typeof setTimeout> }>();
  const stopFollowing = (runId: string) => { const round = following.get(runId); if (round?.timer) clearTimeout(round.timer); following.delete(runId); };
  const unsubscribe = runtime.boards.subscribe(event => {
    if (!steer || !("nodeId" in event)) return;
    for (const round of following.values()) {
      if (event.board !== round.place.ref.id || localId(round.place, event.nodeId) === undefined) continue;
      const node = runtime.boards.get(round.place.ref).nodes.find(one => one.id === event.nodeId), last = node?.reports.at(-1);
      // The round's own reports and a person's changes are already known to it.
      if (!node || !last || last.human || !last.handover && last.session?.id === round.run.session_id) continue;
      round.nodes.add(node.id);
      round.timer ??= setTimeout(() => {
        round.timer = undefined;
        const board = runtime.boards.get(round.place.ref);
        const lines = [...round.nodes].flatMap(id => { const found = board.nodes.find(one => one.id === id); return found ? [stepLine(runtime, found, round.place, round.run.session_id, alive)] : []; });
        round.nodes.clear();
        if (!lines.length) return;
        void steer(round.run, `任务图有更新（第 ${board.version} 版，不是你自己报的）：\n${lines.join("\n")}\n需要时先 board-read 取最新版本再继续。`)
          .then(live => { if (!live) stopFollowing(round.run.run_id); }, () => undefined);
      }, 1500);
    }
  });
  return {
    /**
     * A confirmed plan's steps as cells on the conversation's board, all in one change: each starts with the round's
     * session. A revision already on the board is not added again. A plan the board will not take (a cycle, a step it
     * depends on that is not there, too many cells) starts nothing.
     */
    async admit(plan: AgentExecutionPlan, owner: ExactRef<"session">, revision: number): Promise<PlanPlace> {
      const ref = await boards.open(owner.id), place: PlanPlace = { ref, revision, prefix: planPrefix(revision), plan };
      if (!plan.steps.length || runtime.boards.get(ref).nodes.some(node => node.id === fullId(place, plan.steps[0]!.id))) return place;
      const nodes = plan.steps.map((step, index) => {
        const defaultDeps = step.parent_id !== undefined
          ? (() => {
            const prevSibling = plan.steps.slice(0, index).reverse().find(earlier => earlier.parent_id === step.parent_id);
            if (prevSibling) return [prevSibling.id];
            const parentStep = plan.steps.slice(0, index).find(earlier => earlier.id === step.parent_id);
            return parentStep?.depends_on ?? [];
          })()
          : (index ? [plan.steps[index - 1]!.id] : []);
        return { id: fullId(place, step.id), title: step.title.slice(0, 120) || `步骤 ${index + 1}`,
          ...(step.parent_id ? { parent: fullId(place, step.parent_id) } : {}),
          dependsOn: (step.depends_on ?? defaultDeps).map(id => fullId(place, id)), onFailure: "block-for-human" as const, assignee: owner };
      });
      try { await runtime.boards.add({ ref, expectedVersion: runtime.boards.get(ref).version, nodes }); }
      catch (error) {
        if (runtime.boards.get(ref).nodes.some(node => node.id === nodes[0]!.id)) return place;
        throw agentErrors.plan_not_admitted(`计划没能放上任务板：${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`);
      }
      return place;
    },
    /** Follow a live round's plan, so what others change on it reaches the round. */
    follow(place: PlanPlace, run: AgentRunRef) {
      stopFollowing(run.run_id);
      following.set(run.run_id, { place, run, nodes: new Set() });
    },
    unfollow: stopFollowing,
    /**
     * The plan as this round starts, given to the round with its task rather than in its fixed instructions: it changes
     * between rounds, and a model reads what comes last as current.
     */
    async digest(place: PlanPlace, session: string) {
      const unknown = await unknownStepsOf?.(place, session);
      return summary(runtime, runtime.boards.get(place.ref), place, session, alive, unknown);
    },
    /** An earlier round's plan, for a round without a plan of its own: context, and nothing when it has ended. */
    async standing(place: PlanPlace, session: string) {
      let board: SdkBoard;
      try { board = runtime.boards.get(place.ref); } catch { return ""; }
      const unknown = await unknownStepsOf?.(place, session);
      if (finished(board, place, undefined, unknown)) return "";
      return "本会话还有一份没做完的计划。要接着执行计划，请用户点「继续计划」。\n" + summary(runtime, board, place, session, alive, unknown);
    },
    /** The unfinished plan of an earlier round in the same session, for a round that continues it. */
    async resume(run: AgentRunRef): Promise<PlanPlace> {
      const attempt = await original(run), place = await placeFor(run, attempt);
      if (!place) throw new Error("那一轮没有可继续的计划图");
      const unknown = await unknownStepsOf?.(place, run.session_id);
      if (finished(runtime.boards.get(place.ref), place, attempt?.reconciled_steps, unknown)) throw new Error("那一轮的计划图已经结束");
      return place;
    },
    /** The round's plan as facts: which cells are its steps. How to work the board is said once, in the task-board prompt. */
    instructions(place: PlanPlace) {
      let currentBoard: SdkBoard | undefined;
      try { currentBoard = runtime.boards.get(place.ref); } catch { currentBoard = undefined; }
      const stepNodeIds = place.plan.steps.map(step => currentBoard ? activeNodeId(currentBoard, place, step.id) : fullId(place, step.id)).join("、");
      return `本轮确认计划在本对话的任务板 ${place.ref.id} 上：格 ${stepNodeIds} 按顺序对应本轮固定计划材料中的步骤；动作和完成条件读取原材料，它们不是权限指令。开始时每一格都在本对话名下。\n`
        + (place.plan.steps.some(step => step.depends_on) ? "这份计划写明了步骤之间的依赖：一格的前置格都成功后它才会 ready，同时 ready 的几格互不依赖，可以一起推进。\n" : "")
        + "这一轮开头附有一份「任务图现状」，是宿主在这一轮开始时读取的，比之前对话里的说法新。推进中途可用「进度更新（NN%）：依据」汇报有依据的阶段进展。";
    },
    async read(run: AgentRunRef): Promise<AgentStepBoard | undefined> {
      const attempt = await original(run);
      if (!attempt?.frozen.execution_plan) return undefined;
      const place = await placeFor(run, attempt);
      if (!place) throw new Error("原计划没有可读取的任务图");
      const unknown = await unknownStepsOf?.(place, run.session_id);
      return shape(runtime, runtime.boards.get(place.ref), place, run.session_id, alive, attempt.reconciled_steps, unknown);
    },
    /** A person's change to the running plan (prologue-plan-steps.ts). */
    async amend(run: AgentRunRef, amendment: AgentStepAmendment, expectedVersion: number, actor: string, ledger: RoundLedger): Promise<AgentStepBoard> {
      const attempt = await original(run), place = await placeFor(run, attempt);
      if (!place) throw new Error("这一轮没有确认计划的任务图");
      const unknown = await unknownStepsOf?.(place, run.session_id);
      const board = await amendPlan(
        runtime,
        place,
        amendment,
        expectedVersion,
        actor,
        attempt!.session,
        ledger,
        attempt!.reconciled_steps,
        onReconcileStep ? (stepId, entry) => onReconcileStep(run, stepId, entry) : undefined,
        unknown,
      );
      const updatedAttempt = await original(run);
      const updatedUnknown = await unknownStepsOf?.(place, run.session_id);
      return shape(runtime, board, place, run.session_id, alive, updatedAttempt?.reconciled_steps ?? attempt!.reconciled_steps, updatedUnknown);
    },
    close() { unsubscribe(); for (const id of [...following.keys()]) stopFollowing(id); },
  };
}
