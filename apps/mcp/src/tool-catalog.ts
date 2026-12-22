import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  TRUSTED_REVIEW_COMMAND_SCHEMA,
  TRUSTED_REVIEW_READ_SCHEMA,
  trustedReviewActions,
} from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { McpPresentationErrorFactory, McpToolDefinition } from "./protocol.js";

const V1_COMMON = {
  database_path: { type: "string", description: "Path of the shared SQLite file the management entry uses" },
  project_id: { type: "string" },
};

const V1_STRING = { type: "string" };

/** The platform's own review tools, over the common review references. */
const MANAGEMENT_REVIEW_TOOL_NAMES = {
  read: "molis_work_v1_review_request",
  decide: "molis_work_v1_review_decide",
} as const satisfies Record<keyof typeof trustedReviewActions, string>;

const LIST_PROJECTS_TOOL = "molis_work_v1_context_list_projects";

const CONTEXT_TOOLS: McpToolDefinition[] = [
  {
    name: "molis_work_v1_context_resolve",
    description:
      "Explicitly resolves the stable work entry the current Runtime host provides. This tool is read-only. When the working directory is a folder linked to exactly one project, or lies inside one, the result is already bound to it. When folders linked to two or more projects hold it (status choose), nothing is connected: show suggested_projects (nearest folder first, each with its reason_code) and ask the user to pick one, then call context_bind with it. Other candidates and history do not by themselves authorize a binding. If the user's current message already explicitly asks to connect or advance a named project with Molis Work, and exactly one returned existing project matches that reference unambiguously, call context_bind directly without asking the user to confirm again; otherwise, when suggested, show the candidates and ask, and when unbound, show the project list and ask the user to choose one or create a new one. Merely mentioning a project, vague wording or host hints never count as a choice.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: LIST_PROJECTS_TOOL,
    description:
      "Lists the projects Molis Work manages itself, the status of the current Runtime work entry and the host's suggestions; does not expose database paths and does not create or change bindings. When showing them to the user, show only project names, never project_id or database paths.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "molis_work_v1_context_reject_suggestion",
    description:
      "After the user explicitly rejects a host-suggested project in the current Runtime conversation, stops suggesting it again in the current Session; does not bind or delete the project and does not affect other Sessions. Call it only when the user explicitly says no (for example “not this one”); silence, a timeout or a vague answer does not count.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: V1_STRING,
      },
      required: ["project_id"],
    },
  },
  {
    name: "molis_work_v1_context_bind",
    description:
      "Creates the association after the user explicitly chooses a project in the current Runtime conversation. binding_scope=workspace_default records the chosen project as the default project of the current working directory (new Sessions in that directory pick it up automatically; a single session binding can still override it); session binds only the current native Session; when omitted, the current Session is bound if there is a Session ID, and the working directory relationship is kept as a candidate.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: V1_STRING,
        binding_scope: {
          type: "string",
          enum: ["session", "workspace_default"],
          description: "session affects only the current native Session; workspace_default makes it the default project of the current working directory; when omitted, the working directory relationship is only a candidate",
        },
      },
      required: ["project_id"],
    },
  },
  {
    name: "molis_work_v1_context_unbind",
    description:
      "Removes the association after the user explicitly asks. By default it removes only the current Session's override; with binding_scope=workspace_default it removes the long-term association, brought in by the tool, between the current directory and the given project; a directory relationship the user created themselves is not removed and the result is changed=false with kept: then tell the user to remove it in the project settings, and do not say it was removed. Never deletes the project or its database.",
    inputSchema: {
      type: "object",
      properties: {
        binding_scope: {
          type: "string",
          enum: ["session", "workspace_default"],
          description: "session removes only the current native Session's override; workspace_default removes the long-term association between the current directory and the given project",
        },
        project_id: { type: "string", description: "Required when removing a workspace_default association" },
      },
      required: [],
    },
  },
  {
    name: "molis_work_v1_context_create_and_bind",
    description:
      "When the user explicitly asks in the current Runtime conversation for a new project, creates it in Molis Work's own data directory and binds the current work entry to it; does not modify project files or the Runtime configuration.",
    inputSchema: {
      type: "object",
      properties: {
        display_name: V1_STRING,
        binding_scope: {
          type: "string",
          enum: ["session", "workspace_default"],
          description: "session is used only in the current native Session; workspace_default also makes it the default project of the current working directory; when omitted, the working directory relationship is only a candidate",
        },
        idempotency_key: V1_STRING,
      },
      required: ["display_name", "idempotency_key"],
    },
  },
  {
    name: "molis_work_v1_project_delete",
    description:
      "After a separate delete confirmation in the current conversation, deletes a project Molis Work manages: removes its Session bindings, working directory associations and project directory (including the database), plus the data each plugin saved for it (documents, forms and responses, to-dos, memory, assistant work and so on), and leaves a deletion receipt. Files in the project's default output directory stay where they are; this entry does not delete them, and when files are left the result's kept_output_directory gives their location. Retrying with the same request key returns the original receipt. The personal space cannot be deleted. Refused while the project still has a running terminal (code=catalog.project_terminal_live): ask the user to close the terminal first, then delete. While Molis Work is running, it performs the deletion and releases the project's runtime environment. The receipt records each data owner's cleanup item by item: a step that did not finish (for example memory, since this entry does not run the Agent execution service) stays pending and is continued by a process that has that service (Molis Work while it runs).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: V1_STRING,
        delete_confirmed: { type: "boolean", description: "The user has separately and explicitly confirmed, in the current conversation, deleting this project and its database" },
        idempotency_key: V1_STRING,
      },
      required: ["project_id", "delete_confirmed", "idempotency_key"],
    },
  },
];

const MANAGEMENT_REVIEW_TOOLS: readonly McpToolDefinition[] = [
  {
    name: MANAGEMENT_REVIEW_TOOL_NAMES.read,
    description: "Reads a request the installation can still decide, with its original project and original action. This call neither approves nor executes anything.",
    inputSchema: {
      ...TRUSTED_REVIEW_READ_SCHEMA,
      properties: { ...V1_COMMON, ...TRUSTED_REVIEW_READ_SCHEMA.properties },
      required: ["project_id"],
    },
  },
  {
    name: MANAGEMENT_REVIEW_TOOL_NAMES.decide,
    description: "The person chooses the reviewed version and option returned by the previous request. The same operation ID returns the original decision.",
    inputSchema: {
      ...TRUSTED_REVIEW_COMMAND_SCHEMA,
      properties: { ...V1_COMMON, ...TRUSTED_REVIEW_COMMAND_SCHEMA.properties },
      required: ["project_id", ...TRUSTED_REVIEW_COMMAND_SCHEMA.required],
    },
  },
];

/**
 * Platform MCP tools only: connecting a Runtime to a project, and the trusted management entry's own tools. Every
 * capability is an action tool, discovered from the action catalog and granted per client (Local Host assembles them).
 */
export const MCP_SERVER_INFO = { name: "molis-work-mcp", version: "1.0.0" };

export const RUNTIME_MCP_TOOLS: McpToolDefinition[] = [...CONTEXT_TOOLS];

const RUNTIME_CONTEXT_TOOL_NAMES: ReadonlySet<string> = new Set(CONTEXT_TOOLS.map(tool => tool.name));
const PLATFORM_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...MANAGEMENT_REVIEW_TOOLS.map(tool => tool.name),
  ...RUNTIME_CONTEXT_TOOL_NAMES,
]);

/** Every tool a management client lists: the review tools, then the connection tools. No plugin declares management tools (44B). */
export function platformMcpTools(): McpToolDefinition[] {
  return [...MANAGEMENT_REVIEW_TOOLS, ...CONTEXT_TOOLS];
}

/** The platform's own tool names (review and connection). */
export function isPlatformMcpTool(name: string): boolean {
  return PLATFORM_TOOL_NAMES.has(name);
}

/** The platform tools a Runtime may call: the connection tools, which run before a project has been resolved. */
export function isRuntimeContextMcpTool(name: string): boolean {
  return RUNTIME_CONTEXT_TOOL_NAMES.has(name);
}

/** The connection tools that set, replace or remove the project a session is connected to. Listing the projects only reads. */
export function changesRuntimeConnection(name: string): boolean {
  return isRuntimeContextMcpTool(name) && name !== LIST_PROJECTS_TOOL;
}

type McpActionReference = { readonly capability_id: string };

/**
 * The Host's management port: the platform's two protected review operations on the bound project, as the person on this machine. No
 * plugin declares management tools (44B): a client that wants a plugin's actions calls the action tools its grant gives, like any other.
 */
export interface McpManagementActions {
  readonly project_id: string;
  invoke<Output = unknown>(reference: McpActionReference, input: Record<string, unknown>, evidence?: unknown): Promise<Output>;
}

export interface McpToolDispatchPorts {
  audience: "runtime" | "management";
  createError: McpPresentationErrorFactory;
}

/** Adapt the protected management tool wires over the port the Host built. */
export async function dispatchMcpProjectTool(
  actions: McpManagementActions | null, name: string, arguments_: Record<string, unknown>, ports: McpToolDispatchPorts,
): Promise<string> {
  if (name !== MANAGEMENT_REVIEW_TOOL_NAMES.read && name !== MANAGEMENT_REVIEW_TOOL_NAMES.decide) {
    throw ports.createError("mcp.tool_unknown", `Unknown V1 tool: ${name}`);
  }
  if (ports.audience !== "management" || !actions) {
    throw ports.createError("mcp.authority_denied",
      "A user decision can be recorded only by the protected management entry or the Web. A Runtime can request or cite a saved decision but cannot approve on its own.");
  }
  const { database_path: _database, project_id, ...input } = arguments_;
  if (project_id !== actions.project_id) {
    throw new ActionError("actions.scope_mismatch", "MCP request outside the bound project", { text_key: "workbench.cli.protocol-scope-mismatch" });
  }
  const reference = name === MANAGEMENT_REVIEW_TOOL_NAMES.read ? trustedReviewActions.read : trustedReviewActions.decide;
  return JSON.stringify(await actions.invoke(reference, input), null, 2);
}
