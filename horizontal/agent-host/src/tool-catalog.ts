import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { agentErrors } from "./errors.js";
import { isValidStoryPoints, type AgentExecutionPlan, type AgentStartRequest, type AgentActivityKind, type AgentRuntimeCapability, type AgentRuntimeCapabilityMatrix, AGENT_RUNTIME_CAPABILITIES } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_HOST_TOOLS, CONVERSATION_HOST_TOOLS, executionWithin, SUBMIT_RESULT_TOOL, type AgentHostTool, type AgentRoleExecution, CONVERSATION_CHILD_HOST_TOOLS, SUBAGENT_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { KitToolOrigin } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { RESULT_READERS, ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { DELEGATION_TOOLS, DELIVERY_TOOLS, GATEWAY_TOOLS, MEMORY_TOOLS } from "./gateway-prompts.js";
import { FIND_SYMBOL_TOOL, SYMBOL_TOOL_PREFIX } from "./adapters/prologue-symbol-tools.js";

export { isValidStoryPoints };

/** A plan round reads its conversation board, takes each cell up (board-open) and reports on the one it holds. */
export const STEP_TOOLS = ["board-read", "board-open", "board-report"];

/** Host tool attached to rounds that carry a confirmed plan. */
export const STEP_PROGRESS_TOOL = "step-progress";

/** The caller owns plan semantics; Host binds its steps to a frozen material. */
export function freezeExecutionPlan(request: AgentStartRequest): AgentExecutionPlan | undefined {
  if (request.execution_plan === undefined) return undefined;
  const plan = request.execution_plan;
  const text = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());
  const invalid = () => agentErrors.plan_not_admitted("Plan does not match the pinned material or has invalid steps", { key: "workbench.agent-host.error.plan-invalid" });
  if (!plan || !text(plan.title) || !plan.source || !isUuid(plan.source.version_uuid)
    || !request.text_materials?.some(material => material.source_version_uuid === plan.source.version_uuid)
    || !Array.isArray(plan.steps) || !plan.steps.length) throw invalid();
  const earlier = new Set<string>();
  for (const [index, step] of plan.steps.entries()) {
    if (!step || step.id !== `step-${index + 1}` || !text(step.title) || !text(step.acceptance)
      || step.parent_id !== undefined && !earlier.has(step.parent_id)
      || step.story_points !== undefined && step.story_points !== null && !isValidStoryPoints(step.story_points)
      || step.estimate_source !== undefined && step.estimate_source !== "agent" && step.estimate_source !== "human"
      || step.estimate_reason !== undefined && !text(step.estimate_reason)
      || step.depends_on !== undefined && (!Array.isArray(step.depends_on) || new Set(step.depends_on).size !== step.depends_on.length
        || step.depends_on.some(id => !earlier.has(id)))) throw invalid();
    earlier.add(step.id);
  }
  return structuredClone(plan);
}

// Every tool an Agent round can be given, in one place (specs/archive/capability-pack/contract-design.md §5): the names roles' `host_tools`
// use, where each comes from, and the runtime's own name for it. Groups already named elsewhere (the capability gateway, the step
// tools, the conversation tools) are read from there, not written again; a role naming anything else is refused (`agent.role_tool_unknown`).

interface AgentToolEntry {
  /** The name roles' `host_tools` use. */
  name: string;
  origin: KitToolOrigin;
  /** The runtime's own name, for a tool the runtime runs (must be in the SDK's `SYSTEM_TOOL_NAMES`). */
  runtime_name?: string;
  /** What sort of thing a call of it does: written on its step as `activity_kind` (`agentToolActivityKind`). */
  activity: AgentActivityKind;
  /** May change files, data or the outside world. */
  writes: boolean;
  /** A runtime tool the Host lets run without asking the person each time (prologue-execution-rules.ts says why). */
  unasked?: true;
  /** Works on the task board (reads or reports a step, waits, hands work out): a round holding it is told how the board is used (`taskboard-prompt.ts`). */
  board?: true;
  /** Works in the round's folder: offered only to a round that was given one. */
  folder?: true;
  /** The Runtime capability it needs beyond reading (`AgentRuntimeCapabilityMatrix`). */
  needs?: "text-edit" | "command";
  /** A short catalog summary. Tools sent to a model have their own registered descriptions. */
  description: string;
}

/** The Agent runtime the runtime tools come from: the vendored SDK (vendor/prologue-sdk), as the AI kit names their source. */
export const AGENT_RUNTIME = { package: "@prologue/sdk", version: "0.1.0-rc.4" } as const;

type Marks = { unasked?: true; board?: true; folder?: true };

const marks = (more: Marks): Marks => ({ ...(more.unasked ? { unasked: true } : {}), ...(more.board ? { board: true } : {}),
  ...(more.folder ? { folder: true } : {}) });
/** What the runtime must be able to do for a tool of its own, by how far the role that holds it acts (`AGENT_HOST_TOOLS`). */
const NEEDS = { "read-only": {}, "text-edit": { needs: "text-edit" }, operate: { needs: "command" } } as const satisfies Record<AgentRoleExecution, Pick<AgentToolEntry, "needs">>;

const runtime = (name: AgentHostTool, activity: AgentActivityKind, writes: boolean, description: string, more: { runtime_name?: string; origin?: KitToolOrigin } & Marks = {}): AgentToolEntry =>
  ({ name, origin: more.origin ?? "runtime", runtime_name: more.runtime_name ?? name, activity, writes, description, ...marks(more), ...NEEDS[AGENT_HOST_TOOLS[name]] });

const host = (name: string, origin: KitToolOrigin, activity: AgentActivityKind, writes: boolean, description: string, more: Marks = {}): AgentToolEntry =>
  ({ name, origin, activity, writes, description, ...marks(more) });

type Listed = { activity: AgentActivityKind; writes: boolean; description: string } & Marks;

const CONVERSATION: Record<(typeof CONVERSATION_HOST_TOOLS)[number], Listed> = {
  "ask-user": { activity: "ask", writes: false, description: "Ask the person a question and wait for the answer." },
  "find-tools": { activity: "tool-lookup", writes: false, description: "Look up the full schema of a tool offered by name only." },
  "context-remaining": { activity: "context", writes: false, description: "See how much context room this round has left. Estimates current packaged context only and does not prove compaction or saving." },
  // The conversation's own board is the AI's to keep (the user's 12-01 plan): it opens, adds and revises cells itself.
  "board-read": { activity: "board", writes: false, description: "Read the conversation's task board, or another board the round may read.", board: true },
  "board-open": { activity: "board", writes: true, description: "Take up a ready cell of the conversation's board.", unasked: true, board: true },
  "board-plan": { activity: "board", writes: true, description: "Add cells to the conversation's board, or hand one to another conversation's board.", unasked: true, board: true },
  "board-revise": { activity: "board", writes: true, description: "Cancel or replace cells of the conversation's board.", unasked: true, board: true },
  "board-report": { activity: "board", writes: true, description: "Report progress on the cells the round holds.", unasked: true, board: true },
  "board-wait": { activity: "board", writes: false, description: "Say what this round's step waits for, and end the run.", unasked: true, board: true },
};

const SUBAGENT: Record<(typeof SUBAGENT_HOST_TOOLS)[number] | "session-send", Listed> = {
  "dispatch-subagent": { activity: "subagent", writes: true, description: "Hand a sub-task to a child role of this round.", board: true },
  "await-subagents": { activity: "subagent", writes: false, description: "Wait for this round's sub-tasks to finish.", board: true },
  "steer-subagent": { activity: "subagent", writes: false, description: "Tell a running sub-task something more.", board: true },
  "session-send": { activity: "message", writes: true, description: "Send a message to another session of this project.", unasked: true },
};

const entriesOf = <Name extends AgentHostTool>(listed: Record<Name, Listed>) => Object.entries(listed) as Array<[Name, Listed]>;

export const AGENT_TOOLS: readonly AgentToolEntry[] = [
  runtime("read-file", "file-read", false, "Read a file in the round's directory.", { runtime_name: "read", folder: true }),
  runtime("list", "file-read", false, "List a directory in the round's directory.", { folder: true }),
  runtime("search", "file-read", false, "Search the files of the round's directory.", { folder: true }),
  runtime("write", "file-change", true, "Write a file in the round's directory.", { folder: true }),
  runtime("edit-file", "file-change", true, "Edit part of a file in the round's directory.", { runtime_name: "edit", folder: true }),
  runtime("run-command", "command", true, "Run a command in the round's directory and wait for it.", { folder: true }),
  runtime("start-command", "command", true, "Start a command in the background.", { folder: true }),
  runtime("command-output", "command-output", false, "Read a background command's output.", { unasked: true, folder: true }),
  runtime("command-stop", "command-stop", true, "Stop a background command.", { folder: true }),
  runtime("await-commands", "command-output", false, "Wait for background commands to finish.", { unasked: true, folder: true }),
  runtime("list-mcp-resources", "mcp-resource", false, "List the resources the round's MCP servers offer."),
  runtime("read-mcp-resource", "mcp-resource", false, "Read one resource of the round's MCP servers."),
  // 代码理解：官方编码包声明的工具，执行器由宿主按人配置的语言服务器提供（code-intelligence）。
  runtime("find-symbol", "file-read", false, "Find a symbol's definition and references, or list a file's top-level definitions.", { runtime_name: FIND_SYMBOL_TOOL, folder: true }),
  ...entriesOf(CONVERSATION).map(([name, { activity, writes, description, ...more }]) => runtime(name, activity, writes, description, { origin: "conversation", ...more })),
  ...entriesOf(SUBAGENT).map(([name, { activity, writes, description, ...more }]) => runtime(name, activity, writes, description, { origin: "subagent", ...more })),
  host(STEP_PROGRESS_TOOL, "plan-step", "plan-step", true, "Record intermediate progress on the confirmed plan step this round holds.", { board: true }),
  host(SUBMIT_RESULT_TOOL, "role-result", "result", false, "Submit this round's result using its role's schema."),
  host(GATEWAY_TOOLS.find, "gateway", "capability-lookup", false, "Search the business capabilities in this work's scope."),
  host(GATEWAY_TOOLS.read, "gateway", "capability-read", false, "Run a capability that only reads."),
  host(GATEWAY_TOOLS.change, "gateway", "capability-change", true, "Request a data change. Current permissions determine whether it needs confirmation."),
  host(GATEWAY_TOOLS.direct, "gateway", "capability-change", true, "Make a reversible change within the current permissions."),
  host(GATEWAY_TOOLS.suggest, "gateway", "suggest", false, "Offer the person a ready-to-run action as a button; nothing runs until they click it."),
  host(DELEGATION_TOOLS.start, "gateway", "delegate", true, "Hand a sub-task to a separate work.", { board: true }),
  host(DELEGATION_TOOLS.check, "gateway", "delegate", false, "Check a delegated work.", { board: true }),
  host(DELEGATION_TOOLS.follow, "gateway", "delegate", true, "Tell a delegated work something more.", { board: true }),
  host(DELEGATION_TOOLS.stop, "gateway", "delegate", true, "Stop a delegated work.", { board: true }),
  host(DELIVERY_TOOLS.report, "gateway", "delegate", true, "Report what a delegated work delivers against its requirements."),
  host(MEMORY_TOOLS.remember, "gateway", "memory", true, "Keep a memory for the person."),
  host(MEMORY_TOOLS.list, "gateway", "memory", false, "List the person's memories."),
  host(MEMORY_TOOLS.forget, "gateway", "memory", true, "Forget one of the person's memories."),
  host(MEMORY_TOOLS.erase, "gateway", "memory", true, "Erase a passage from one of the person's memories."),
  host(MEMORY_TOOLS.propose, "gateway", "memory", false, "Suggest a memory for the person to keep."),
];

/** The side panel's interface tools: attached by the surface the person opened (prologue-surfaces.ts), never by a role. */
export const SURFACE_TOOLS = ["surface-list", "surface-observe", "surface-act"] as const;

/** What a call of an interface tool does: it works in the side panel (a page or the desktop). */
const SURFACE_ACTIVITY: AgentActivityKind = "surface";

/** SDK tools the Host does not offer as a role's tool, each with why. */
export const RUNTIME_TOOLS_NOT_OFFERED: ReadonlyArray<{ runtime_name: string; why: string }> = [
  ...SURFACE_TOOLS.map(runtime_name => ({ runtime_name,
    why: "The side panel's browser: given by the surface the person opened, judged per site (prologue-surfaces.ts), not by a role." })),
  ...["read-image", "fetch-page", "web-search", "generate-image", "speak", "transcribe"].map(runtime_name => ({ runtime_name,
    why: "Not offered yet: no role needs it, and its reach outside the round has no Host policy." })),
  ...["run-script", "invoke-skill"].map(runtime_name => ({ runtime_name,
    why: "Skill scripts do not run yet: the Node Host has no command sandbox (SKP-09, BL-skill-scripts-sandbox)." })),
  ...["find-skills", "read-skill"].map(runtime_name => ({ runtime_name,
    why: "A round finds and reads Skills through the shared catalog (skills.catalog.list, skills.body.read), which keeps the person's settings, the round's limit and what it used (SKL-02); a second way in would pass them by." })),
  ...["hand-off", "session-list", "session-create", "session-fork", "session-wait", "session-archive", "session-inject"].map(runtime_name => ({ runtime_name,
    why: "Sessions are the plugin's to open and close; a round only messages another one (session-send)." })),
  { runtime_name: "leave-plan", why: "Plan mode is a role's own round: the person confirms the plan and a new round carries it out." },
  { runtime_name: "update-todo", why: "Steps are kept on the conversation's board (board-plan, board-revise), where the person and later rounds see them." },
  { runtime_name: "command-input", why: "A background command takes no typed input from the model." },
  { runtime_name: "sleep", why: "A round waits on something (board-wait, await-commands), never on time alone." },
  { runtime_name: "apply_patch", why: "Not offered yet: whether a round edits by patch or by write/edit is settled by the Coding comparison (115-14, decision 98). One that is offered names several files, and a check before a step looks at one (`stepFacts`)." },
  ...RESULT_READERS.map(runtime_name => ({ runtime_name,
    why: "Given with every tool whose result can be too long to show whole (`resultReaders`), never named by a role." })),
];

const BY_NAME: ReadonlyMap<string, AgentToolEntry> = new Map(AGENT_TOOLS.map(entry => [entry.name, entry]));

/** Each catalog tool's kind under the name roles use and the runtime's own name for it, and the interface tools'. */
const KIND_BY_NAME: ReadonlyMap<string, AgentActivityKind> = new Map([
  ...AGENT_TOOLS.flatMap(entry => [entry.name, entry.runtime_name ?? entry.name].map((name): [string, AgentActivityKind] => [name, entry.activity])),
  ...SURFACE_TOOLS.map((name): [string, AgentActivityKind] => [name, SURFACE_ACTIVITY]),
  ...RESULT_READERS.map((name): [string, AgentActivityKind] => [name, "context"]),
]);

/**
 * What sort of thing a call of this tool does, by the name its step carries; none for a tool the catalog does not list. The symbol tool
 * is offered once per code-intelligence scope under the Host's own scoped name (`SYMBOL_TOOL_PREFIX`), so its steps carry that name.
 */
export function agentToolActivityKind(name: string): AgentActivityKind | undefined {
  return KIND_BY_NAME.get(name.startsWith(SYMBOL_TOOL_PREFIX) ? FIND_SYMBOL_TOOL : name);
}

export function isAgentTool(name: string): boolean {
  return BY_NAME.has(name);
}

/**
 * The Runtime's names of the tools that can change a file of the round's directory: the Runtime's own writing tools (a command
 * included: what it runs is not known) and handing work to a child. A business capability changes its owner's data, not these files.
 */
const FILE_WRITING_TOOLS: ReadonlySet<string> = new Set([
  ...AGENT_TOOLS.filter(entry => entry.origin === "runtime" && entry.writes).flatMap(entry => [entry.name, entry.runtime_name ?? entry.name]),
  "dispatch-subagent",
]);

/** Whether a tool call, by the name its activity carries, may have changed a file of the round's directory. */
export function mayWriteFiles(name: string): boolean {
  return FILE_WRITING_TOOLS.has(name);
}

/** Whether a role that is given this tool changes files of the round's directory with it, and does not only run commands there. */
export const changesFiles = (name: string): boolean => BY_NAME.get(name)?.activity === "file-change";

const READING_TOOLS: ReadonlySet<string> = new Set([ROUND_TEXT_READER, ...RESULT_READERS, ...AGENT_TOOLS.filter(entry => !entry.writes).flatMap(entry => [entry.name, entry.runtime_name ?? entry.name])]);

/** Whether a call of this tool, by the name its step carries, changes nothing. False for one the catalog does not know. */
export function onlyReads(name: string): boolean {
  return READING_TOOLS.has(name);
}

/** The tools whose work goes on after the call returns: a background command, and a child handed a sub-task. */
const OUTLASTING_TOOLS: ReadonlySet<string> = new Set(["start-command", "dispatch-subagent"]);

/** Whether what a tool call started may still be writing files after later calls of the round, whenever it was made. */
export function mayKeepWriting(name: string, activity?: AgentActivityKind): boolean {
  return OUTLASTING_TOOLS.has(name) || (name === DELEGATION_TOOLS.start && activity === "subagent");
}

/** The tools that work on the task board, by the names roles use and the runtime's own. */
const BOARD_TOOLS: ReadonlySet<string> = new Set(AGENT_TOOLS.filter(entry => entry.board).flatMap(entry => [entry.name, entry.runtime_name ?? entry.name]));

/** Whether a round offered these tools works on the task board, and so is told how the board is used. */
export function worksOnBoard(tools: readonly string[]): boolean {
  return tools.some(name => BOARD_TOOLS.has(name));
}

/** Whether a role's tool works in the round's folder, so it is offered only to a round that was given one. */
export function worksInFolder(tool: string): boolean {
  return BY_NAME.get(tool)?.folder === true;
}

/**
 * What a round or a sub-task is given beside these tools: the runtime keeps a result that is too long to show whole, says so in its place and names it,
 * and the rest is read with these. A file, a listing, a command and an MCP server can answer at any length; the platform's own tools page theirs themselves.
 */
export function resultReaders(tools: readonly string[], mcp = false): readonly string[] {
  return mcp || tools.some(tool => worksInFolder(tool) || BY_NAME.get(tool)?.activity === "mcp-resource") ? RESULT_READERS : [];
}

/** The Runtime capabilities a set of tools needs beyond reading: editing text files, running commands. */
export function runtimeCapabilitiesFor(tools: readonly string[]): ReadonlyArray<"text-edit" | "command"> {
  return [...new Set(tools.flatMap(tool => { const needs = BY_NAME.get(tool)?.needs; return needs ? [needs] : []; }))];
}

/** The entry for a role's tool name; none for a name outside the set. */
export function agentTool(name: string): AgentToolEntry | undefined {
  return BY_NAME.get(name);
}

/** Whether the tool is one of those that hand work out. */
export const handsOut = (tool: string): boolean => (SUBAGENT_HOST_TOOLS as readonly string[]).includes(tool);

/** The narrower of the two. */
export const narrower = (one: AgentRoleExecution, other: AgentRoleExecution): AgentRoleExecution => executionWithin(one, other) ? one : other;

/** The parent round a child is handed out from: the tools it holds, how far it may act, and whether it works in a folder. */
export interface ChildParent {
  readonly tools: readonly string[];
  readonly execution: AgentRoleExecution;
  readonly folder: boolean;
}

/**
 * What a child role may hold, written once because both places that freeze one need it: the Host checks the declaration before
 * the runtime is asked (`run-start.ts`), and the Prologue adapter makes the character from the frozen input later
 * (`adapters/prologue-child-setup.ts`). A child shares what its parent was given: the conversation tools its parent holds, and the
 * folder tools when there is a folder to work in. It stays within its parent's tools and execution
 * (`C-11`, narrowing only).
 */
function childRoleTools(execution: AgentRoleExecution, parent: ChildParent): readonly string[] {
  const held = (tool: string) => parent.tools.includes(tool);
  const { folder } = parent;
  return [
    ...CONVERSATION_CHILD_HOST_TOOLS.filter(tool => tool === "context-remaining" || held(tool)),
    ...(folder ? ["read-file", "list", "search"] : []),
    ...(folder && execution !== "read-only" && (held("write") || held("edit-file")) ? ["write", "edit-file"] : []),
    ...(folder && execution === "operate" ? ["run-command"] : []),
    ...(held("await-commands") ? ["command-output", "await-commands"] : []),
  ];
}

/** The platform's helper: everything a child may hold of what its parent has. */
export const helperTools = (parent: ChildParent): string[] => [...childRoleTools(parent.execution, parent)].filter(tool => parent.tools.includes(tool));

/** Whether a child role stays within what its parent allows. */
export function childRoleToolsFit(execution: AgentRoleExecution, tools: readonly string[], parent: ChildParent): boolean {
  const allowed = childRoleTools(execution, parent);
  return executionWithin(execution, parent.execution) && tools.every(tool => allowed.includes(tool) && parent.tools.includes(tool));
}

/** Refuse a child role that reaches past what its parent allows (BL-305: one cap, one message). */
export function assertChildRoleTools(execution: AgentRoleExecution, tools: readonly string[], parent: ChildParent): void {
  if (!childRoleToolsFit(execution, tools, parent)) throw agentErrors.role_execution_exceeded("Child role exceeds the parent tool or directory scope", { key: "workbench.agent-host.error.child-tools" });
}

/** A matrix with everything unsupported, for an adapter to narrow honestly. */
export function emptyCapabilityMatrix(): AgentRuntimeCapabilityMatrix {
  const matrix = {} as Record<AgentRuntimeCapability, "unsupported">;
  for (const capability of AGENT_RUNTIME_CAPABILITIES) matrix[capability] = "unsupported";
  return matrix;
}
