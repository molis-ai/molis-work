import type { McpToolDefinition } from "./protocol.js";
import { V1_STRING } from "./tool-schemas.js";

export const CONTEXT_TOOLS: McpToolDefinition[] = [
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
    name: "molis_work_v1_context_list_projects",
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
