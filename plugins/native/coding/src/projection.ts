import { isTerminalAgentPhase, type AgentRunView, type AgentRuntimeCapabilityMatrix, type AgentSessionStatus, type AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPromptLayer } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Pure projections behind Coding's three regions.
 *
 * Everything here turns facts into what the shell shows. No rendering, no I/O:
 * the interesting decisions — what counts as needing you, which tool pages are
 * genuinely usable — are decided once, here, and asserted in tests.
 */

export type CodingSessionState =
  | "idle"
  | "running"
  /** Held by the person at a step boundary; resumes with its context intact. */
  | "paused"
  | "waiting-answer"
  | "waiting-approval"
  | "failed"
  /** The user stopped it. Distinct from failing: nothing went wrong. */
  | "stopped"
  | "cancelled"
  /**
   * The Runtime and the Host disagree about what happened and a person has to
   * settle it. Folding this into `failed` would hide that the work may have
   * partly landed.
   */
  | "reconcile-required"
  /** Its next round waits for another session's work in the project to finish, then starts on its own. */
  | "queued"
  | "done";

export function sessionState(run: Pick<AgentRunView, "phase">): CodingSessionState {
  if (run.phase === "completed") return "done";
  if (run.phase === "awaiting-input") return "waiting-answer";
  if (run.phase === "awaiting-review") return "waiting-approval";
  if (run.phase === "paused") return "paused";
  if (["failed", "stopped", "cancelled", "reconcile-required"].includes(run.phase)) return run.phase as CodingSessionState;
  return "running";
}

/**
 * A write nobody knows the outcome of waits for the person's word, and no round runs. Rounds that only look may come and go meanwhile: once
 * none does, the session stands there again.
 */
export const waitsForWord = (read: { readonly unsettled_write?: true }, latest: AgentRunView["phase"] | null | undefined): boolean =>
  Boolean(read.unsettled_write && latest && isTerminalAgentPhase(latest));

/** An unreadable runtime cannot establish that the last round completed. */
export function stateFromStatus(status: AgentSessionStatus | { error: string } | undefined): CodingSessionState {
  if (!status || "error" in status || status.recovery) return "reconcile-required";
  if (waitsForWord(status, status.latest_phase)) return "reconcile-required";
  return status.latest_phase ? sessionState({ phase: status.latest_phase }) : "idle";
}

export interface CodingSessionEntry {
  session_id: string;
  /** The user's own task title. Run ids are secondary facts and never the label. */
  title: string;
  /** Made to take on another session's delegation (`CodingSessionRecord.delegated`). */
  untitled?: boolean;
  delegated?: boolean;
  state: CodingSessionState;
  updated_at: string;
  /** The Goal this session hangs under, when the user attached one. */
  goal_id?: string;
  goal_title?: string;
}

export type CodingDirectoryFilter = "all" | "running" | "needs-you";

/**
 * Sessions the user has to act on.
 *
 * This is a filter over the one list, not a second inbox: a session appears
 * because of its own state, never because something else recorded a copy of it.
 */
export function needsYou(entry: CodingSessionEntry): boolean {
  return entry.state === "waiting-answer"
    || entry.state === "waiting-approval"
    || entry.state === "failed"
    // Reconciliation is exactly the case that needs a person: nobody else can
    // decide what really happened.
    || entry.state === "reconcile-required";
}

export function filterSessions(
  entries: readonly CodingSessionEntry[],
  filter: CodingDirectoryFilter,
): CodingSessionEntry[] {
  if (filter === "all") return [...entries];
  if (filter === "running") return entries.filter((entry) => entry.state === "running");
  return entries.filter(needsYou);
}

export interface CodingSessionGroup {
  goal_id: string | null;
  /** Null goal renders as the "未关联目标" group, which always sorts last. */
  title: string;
  entries: CodingSessionEntry[];
}

/**
 * Group by Goal, not by directory: one project is one workspace, so grouping by
 * directory carries no information. Sessions with no Goal are a real group, not
 * a hidden remainder.
 */
export function groupByGoal(entries: readonly CodingSessionEntry[]): CodingSessionGroup[] {
  const groups = new Map<string, CodingSessionGroup>();
  const loose: CodingSessionEntry[] = [];
  for (const entry of entries) {
    if (entry.goal_id === undefined) {
      loose.push(entry);
      continue;
    }
    const existing = groups.get(entry.goal_id);
    if (existing) {
      existing.entries.push(entry);
      continue;
    }
    groups.set(entry.goal_id, {
      goal_id: entry.goal_id,
      title: entry.goal_title ?? entry.goal_id,
      entries: [entry],
    });
  }
  const ordered = [...groups.values()];
  if (loose.length > 0) {
    ordered.push({ goal_id: null, title: "未关联目标", entries: loose });
  }
  return ordered;
}

export type CodingToolPage = "result" | "browser" | "terminal" | "canvas";

export interface CodingToolAvailability {
  page: CodingToolPage;
  available: boolean;
  /** Why it cannot be used. Present exactly when `available` is false. */
  reason?: string;
}

export interface CodingToolInput {
  /** What the Runtime carrying this session actually supports. */
  capabilities: AgentRuntimeCapabilityMatrix;
  /** Whether this build can host an embedded web view at all. */
  embedded_browser: boolean;
}

/**
 * Which tool pages are genuinely usable.
 *
 * A page that cannot work is reported unavailable **with the reason**, and the
 * shell renders it that way rather than drawing an empty frame. Two of them are
 * unavailable today for reasons that are true, not temporary oversights:
 *
 * - the terminal shows receipts of commands a Run executed, so it needs
 *   `command.receipts`, which is a separate question from whether this Runtime
 *   may run a command at all;
 * - the browser needs a real web view, which the desktop shell has and the web
 *   build does not.
 */
export function toolAvailability(input: CodingToolInput): CodingToolAvailability[] {
  // The terminal page shows receipts, so it asks whether receipts are readable
  // — not whether this Runtime may run a command. A Runtime can honestly report
  // what it already ran while being unable to run anything new under approval.
  const receiptsReadable = input.capabilities["command.receipts"] === "supported";
  return [
    { page: "result", available: true },
    input.embedded_browser
      ? { page: "browser", available: true }
      : { page: "browser", available: false, reason: tryUiText("coding.tool.browser-desktop-only") ?? "当前版本不含内嵌浏览器，仅桌面版支持" },
    receiptsReadable
      ? { page: "terminal", available: true }
      : { page: "terminal", available: false, reason: tryUiText("coding.tool.terminal-unavailable") ?? "当前环境不提供命令记录" },
    { page: "canvas", available: true },
  ];
}

// Merged from identity.ts
/**
 * What this run was frozen with, as something the user can read.
 *
 * Instructions used to arrive as one joined string, so nobody could tell which
 * part came from the product, which from the role they picked, and which from
 * their project's own conventions. That matters when a run does something
 * unexpected: "why did it refuse to edit" has a different answer depending on
 * which layer said so.
 *
 * **Read only, deliberately.** A surface that could edit a frozen run's
 * instructions would be editing the thing the Host froze to decide what the run
 * is allowed to do — which is the whole point of freezing it. Changing them is
 * changing the role, before the next run.
 */

export interface CodingIdentityLayer {
  layer: AgentPromptLayer;
  title: string;
  /** Who this layer answers to. Shown so attribution is not guesswork. */
  owner: string;
  entries: ReadonlyArray<{ prompt_id: string; hash?: string; body?: string }>;
  /** Present when the layer is empty, saying why rather than showing nothing. */
  absent_reason?: string;
}

export interface CodingIdentityView {
  role_id: string;
  role_name: string;
  execution: AgentFrozenStart["execution"];
  /** What this role may call. Empty is a real answer: it may call nothing. */
  host_tools: readonly string[];
  layers: readonly CodingIdentityLayer[];
  /** Always false. Stated rather than implied, because the shell reads it. */
  editable: false;
}

export interface CodingIdentityInput {
  frozen: AgentFrozenStart;
  /** Display name for the frozen role id, which is internal. */
  role_name: string;
  /** The task the user wrote this time. Empty when the run carried none. */
  task: string;
  /**
   * Bodies for the frozen prompts, when the surface has them. Absent bodies
   * still list the prompt: knowing a layer applied is useful even when its
   * text is not at hand.
   */
  bodies?: ReadonlyMap<string, string>;
}

const LAYER_TITLES: Record<AgentPromptLayer, { title: string; owner: string }> = {
  base: { title: "产品约束", owner: "Molis Work" },
  role: { title: "这一轮的身份", owner: "Coding 插件" },
  project: { title: "项目约定", owner: "这个项目" },
  task: { title: "你的任务", owner: "你" },
};

const ABSENT: Record<AgentPromptLayer, string> = {
  base: "这一轮没有产品层约束",
  role: "这个角色没有自己的补充说明",
  project: "这个项目还没有确认过项目指引",
  task: "这一轮没有带任务文本",
};

/**
 * Group the frozen prompts into layers, in composition order.
 *
 * Every layer appears even when empty, with a reason. A missing section reads
 * as "there is nothing to see"; an empty one that says "this project has stated
 * no conventions" tells the user something they can act on.
 */
export function projectCodingIdentity(input: CodingIdentityInput): CodingIdentityView {
  const layers: CodingIdentityLayer[] = (["base", "role", "project"] as const).map((layer) => {
    const entries = input.frozen.prompts
      .filter((prompt) => prompt.layer === layer)
      .map((prompt) => {
        const body = input.bodies?.get(prompt.prompt_id);
        return body === undefined
          ? { prompt_id: prompt.prompt_id, hash: prompt.hash }
          : { prompt_id: prompt.prompt_id, hash: prompt.hash, body };
      });
    return {
      layer,
      ...LAYER_TITLES[layer],
      entries,
      ...(entries.length === 0 ? { absent_reason: ABSENT[layer] } : {}),
    };
  });

  // The task is a layer of the run, but never a declared prompt — it is what
  // the user typed. It is shown last because that is where it composes.
  const task = input.task.trim();
  layers.push({
    layer: "task",
    ...LAYER_TITLES.task,
    entries: task === "" ? [] : [{ prompt_id: "task", body: task }],
    ...(task === "" ? { absent_reason: ABSENT.task } : {}),
  });

  return {
    role_id: input.frozen.role_id,
    role_name: input.role_name,
    execution: input.frozen.execution,
    host_tools: [...input.frozen.host_tools],
    layers,
    editable: false,
  };
}
