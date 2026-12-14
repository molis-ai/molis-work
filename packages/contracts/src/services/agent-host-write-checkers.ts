// The checks a person keeps for after a write in one authorized workspace of a project, and the two actions that read and
// save them (specs/prologue-adoption §6.0p.2). Read through `services/agent-host`.
import { inputSchemaFor } from "../platform/action-input.js";
import type { ActionDefinition } from "../platform/actions.js";

/**
 * One command the Host runs after a write to a file it applies to, through the SDK's command review. Not the checkers a
 * waiting step looks at (`agent-host` adapters' condition checkers): those look at something outside the runtime.
 */
export interface AgentWriteChecker {
  checker_id: string;
  display_name: string;
  /** A bare executable name, found on the Host's PATH (S-38: the Host runs no paths); run without a shell. */
  executable: string;
  /** Exactly one element is the whole string `{file}`: the written path, relative to the checker's `cwd`, as one argument. */
  args: string[];
  /** The extensions it checks, with the dot (`[".js", ".mjs"]`). */
  applies_to: string[];
  /** Relative to the workspace root, never inside `.git`, `node_modules` or `.prologue`; `.` when left out. */
  cwd?: string;
  /** An optional, positive whole number of milliseconds set by the person. */
  timeout_ms?: number;
}

export interface SavedAgentWriteChecker extends AgentWriteChecker {
  cwd: string;
}

/** One workspace's checkers as kept; `version` counts saves from 1, and 0 means none was saved. */
export interface AgentWriteCheckerList {
  workspace_id: string;
  version: number;
  checkers: SavedAgentWriteChecker[];
}

/** What the person saves for one workspace: the whole list; `expected_version` is optional/informational. */
export interface AgentWriteCheckerSave {
  workspace_id: string;
  expected_version?: number;
  checkers: AgentWriteChecker[];
}

/**
 * Which checker and version of its workspace's list answered one after-write check, kept by the Agent Host under the SDK's
 * key for that check: what the review card and the timeline name. The command itself is in the SDK's review and receipt.
 */
export interface AgentWriteCheckNote {
  checker_id: string;
  display_name: string;
  version: number;
  /** The write it checks, when that write has a call id (its receipt is the SDK's `<call id>:diagnostics`). */
  write_call_id?: string;
}

/** Where the lists are kept: one per project and workspace. Only the Agent Host reads and writes it. */
export interface AgentWriteCheckerStore {
  read(projectId: string, workspaceId: string): Promise<AgentWriteCheckerList>;
  /** Single-user local save applies directly against the latest stored version; `expectedVersion` is optional/informational. */
  save(projectId: string, workspaceId: string, expectedVersion: number | undefined, checkers: SavedAgentWriteChecker[]): Promise<AgentWriteCheckerList>;
}

const singleLine = { type: "string", minLength: 1, pattern: "^[^\\u0000-\\u001f]+$" } as const;
const text = (max: number) => ({ ...singleLine, maxLength: max });
const workspaceId = { type: "string", minLength: 1, maxLength: 200 } as const;
const checker = { type: "object", required: ["checker_id", "display_name", "executable", "args", "applies_to"], properties: {
  checker_id: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" },
  display_name: singleLine,
  executable: text(255),
  args: { type: "array", maxItems: 64, items: { type: "string", maxLength: 4096, pattern: "^[^\\u0000]*$" } },
  applies_to: { type: "array", minItems: 1, maxItems: 32, uniqueItems: true, items: { type: "string", pattern: "^\\.[A-Za-z0-9][A-Za-z0-9_-]{0,15}$" } },
  cwd: text(1024),
  timeout_ms: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
} } as const;
const list = { type: "object", required: ["workspace_id", "version", "checkers"], properties: {
  workspace_id: workspaceId, version: { type: "integer", minimum: 0 }, checkers: { type: "array", items: checker } } } as const;

/**
 * Only the person, in the project's settings next to the workspace authorization, changes what runs after a write: no model, MCP client, workflow or other plugin
 * can, and the operator comes from the call, never from the input. A list is kept only for a workspace the project has
 * authorized, with its real path verified, at the moment it is read or saved.
 */
export const agentWriteCheckerActions = {
  list: {
    capability_id: "agent.write_checkers.list", operation: "query",
    action: { title: "List checks after file writes", description: "List the user-configured checks and their revisions for each authorized workspace in this project.", kind: "query", effect: "read", scope: "project",
      audiences: ["user"], permissions: [], subject_kinds: ["project"],
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
      output_schema: { type: "object", required: ["lists"], properties: { lists: { type: "array", items: list } } } },
  } as ActionDefinition<Record<string, never>, { lists: AgentWriteCheckerList[] }>,
  save: {
    capability_id: "agent.write_checkers.save", operation: "command",
    action: { title: "Save checks after file writes", description: "Replace the full list of post-write checks in one authorized workspace. Local saves apply to the latest state. The optional expected_version is informational only.", kind: "operation", effect: "local_write", scope: "project",
      audiences: ["user"], permissions: ["projects:settings"], subject_kinds: ["project"],
      input_schema: inputSchemaFor<AgentWriteCheckerSave>()({ type: "object", required: ["workspace_id", "checkers"], properties: {
        workspace_id: workspaceId, expected_version: { type: "integer", minimum: 0 }, checkers: { type: "array", maxItems: 20, items: checker } } }),
      output_schema: list },
  } as ActionDefinition<AgentWriteCheckerSave, AgentWriteCheckerList>,
} as const;
