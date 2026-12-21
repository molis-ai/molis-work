import { CONVERSATION_HOST_TOOLS, SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { KitToolOrigin } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { AgentActivityKind } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DELEGATION_TOOLS, DELIVERY_TOOLS, GATEWAY_TOOLS, MEMORY_TOOLS } from "./gateway-prompts.js";
import { STEP_PROGRESS_TOOL, STEP_TOOLS } from "./execution-plan.js";
import { FIND_SYMBOL_TOOL, SYMBOL_TOOL_PREFIX } from "./adapters/prologue-symbol-tools.js";

// Every tool an Agent round can be given, in one place (specs/capability-pack/contract-design.md §5): the names roles' `host_tools`
// use, where each comes from, and the runtime's own name for it. Groups already named elsewhere (the capability gateway, the step
// tools, the conversation tools) are read from there, not written again; a role naming anything else is refused (`agent.role_tool_unknown`).

export interface AgentToolEntry {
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


type Marks = { unasked?: true; board?: true; folder?: true; needs?: "text-edit" | "command" };
const marks = (more: Marks): Marks => ({ ...(more.unasked ? { unasked: true } : {}), ...(more.board ? { board: true } : {}),
  ...(more.folder ? { folder: true } : {}), ...(more.needs ? { needs: more.needs } : {}) });
const runtime = (name: string, activity: AgentActivityKind, writes: boolean, description: string, more: { runtime_name?: string; origin?: KitToolOrigin } & Marks = {}): AgentToolEntry =>
  ({ name, origin: more.origin ?? "runtime", runtime_name: more.runtime_name ?? name, activity, writes, description, ...marks(more) });
const host = (name: string, origin: KitToolOrigin, activity: AgentActivityKind, writes: boolean, description: string, more: Marks = {}): AgentToolEntry =>
  ({ name, origin, activity, writes, description, ...marks(more) });

type Listed = { activity: AgentActivityKind; writes: boolean; description: string } & Marks;
const CONVERSATION: Record<(typeof CONVERSATION_HOST_TOOLS)[number], Listed> = {
  "ask-user": { activity: "ask", writes: false, description: "Ask the person a question and wait for the answer." },
  "update-todo": { activity: "todo", writes: false, description: "Keep this round's own todo list." },
  "find-tools": { activity: "tool-lookup", writes: false, description: "Look up the full schema of a tool offered by name only." },
  "context-remaining": { activity: "context", writes: false, description: "See how much context room this round has left." },
  // The conversation's own board is the AI's to keep (the user's 12-01 plan): it opens, adds and revises cells itself.
  "board-open": { activity: "board", writes: true, description: "Take up a ready cell of the conversation's board.", unasked: true, board: true },
  "board-plan": { activity: "board", writes: true, description: "Add cells to the conversation's board, or hand one to another conversation's board.", unasked: true, board: true },
  "board-revise": { activity: "board", writes: true, description: "Cancel or replace cells of the conversation's board.", unasked: true, board: true },
  "board-wait": { activity: "board", writes: false, description: "Say what this round's step waits for, and end the run.", unasked: true, board: true },
};

const SUBAGENT: Record<string, Listed> = {
  "dispatch-subagent": { activity: "subagent", writes: true, description: "Hand a sub-task to a child role of this round.", board: true },
  "await-subagents": { activity: "subagent", writes: false, description: "Wait for this round's sub-tasks to finish.", board: true },
  "steer-subagent": { activity: "subagent", writes: false, description: "Tell a running sub-task something more.", board: true },
  "session-send": { activity: "message", writes: true, description: "Send a message to another session of this project.", unasked: true },
};

export const AGENT_TOOLS: readonly AgentToolEntry[] = [
  runtime("read-file", "file-read", false, "Read a file in the round's directory.", { runtime_name: "read", folder: true }),
  runtime("list", "file-read", false, "List a directory in the round's directory.", { folder: true }),
  runtime("search", "file-read", false, "Search the files of the round's directory.", { folder: true }),
  runtime("write", "file-change", true, "Write a file in the round's directory.", { folder: true, needs: "text-edit" }),
  runtime("edit-file", "file-change", true, "Edit part of a file in the round's directory.", { runtime_name: "edit", folder: true, needs: "text-edit" }),
  runtime("run-command", "command", true, "Run a command in the round's directory and wait for it.", { folder: true, needs: "command" }),
  runtime("start-command", "command", true, "Start a command in the background.", { folder: true, needs: "command" }),
  runtime("command-output", "command-output", false, "Read a background command's output.", { unasked: true, folder: true }),
  runtime("command-stop", "command-stop", true, "Stop a background command.", { folder: true, needs: "command" }),
  runtime("await-commands", "command-output", false, "Wait for background commands to finish.", { unasked: true, folder: true }),
  runtime("list-mcp-resources", "mcp-resource", false, "List the resources the round's MCP servers offer."),
  runtime("read-mcp-resource", "mcp-resource", false, "Read one resource of the round's MCP servers."),
  // 代码理解：官方编码包声明的工具，执行器由宿主按人配置的语言服务器提供（code-intelligence）。
  runtime("find-symbol", "file-read", false, "Find a symbol's definition and references, or list a file's top-level definitions.", { runtime_name: FIND_SYMBOL_TOOL, folder: true }),
  ...Object.entries(CONVERSATION).map(([name, { activity, writes, description, ...more }]) => runtime(name, activity, writes, description, { origin: "conversation", ...more })),
  ...Object.entries(SUBAGENT).map(([name, { activity, writes, description, ...more }]) => runtime(name, activity, writes, description, { origin: "subagent", ...more })),
  // board-open is already in the conversation set (any round may take up a cell); a plan round needs it too, so it is listed once.
  ...STEP_TOOLS.filter(name => !(name in CONVERSATION)).map(name => runtime(name, "plan-step", name !== "board-read", name === "board-read" ? "Read the conversation's task board, or another board the round may read." : "Report progress on the cells the round holds.",
    { origin: "plan-step", board: true, ...(name === "board-read" ? {} : { unasked: true as const }) })),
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
  { runtime_name: "command-input", why: "A background command takes no typed input from the model." },
  { runtime_name: "sleep", why: "A round waits on something (board-wait, await-commands), never on time alone." },
  { runtime_name: "apply_patch", why: "Not offered yet: whether a round edits by patch or by write/edit is settled by the Coding comparison (115-14, decision 98)." },
  ...["read-resource", "grep-resource"].map(runtime_name => ({ runtime_name,
    why: "Not offered yet: reading offloaded results by reference is wired with the tool surface in 62-1A (decision 98)." })),
];

const BY_NAME = new Map(AGENT_TOOLS.map(entry => [entry.name, entry]));

/** Each catalog tool's kind under the name roles use and the runtime's own name for it, and the interface tools'. */
const KIND_BY_NAME: ReadonlyMap<string, AgentActivityKind> = new Map([
  ...AGENT_TOOLS.flatMap(entry => [entry.name, entry.runtime_name ?? entry.name].map((name): [string, AgentActivityKind] => [name, entry.activity])),
  ...SURFACE_TOOLS.map((name): [string, AgentActivityKind] => [name, SURFACE_ACTIVITY]),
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

/** The Runtime capabilities a set of tools needs beyond reading: editing text files, running commands. */
export function runtimeCapabilitiesFor(tools: readonly string[]): ReadonlyArray<"text-edit" | "command"> {
  return [...new Set(tools.flatMap(tool => { const needs = BY_NAME.get(tool)?.needs; return needs ? [needs] : []; }))];
}

/** The entry for a role's tool name; none for a name outside the set. */
export function agentTool(name: string): AgentToolEntry | undefined {
  return BY_NAME.get(name);
}
