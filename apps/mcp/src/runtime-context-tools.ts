import type { RuntimeProjectCatalogProvider, RuntimeProjectConnectionState, MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { MolisWorkProjectBindingScope, MolisWorkRuntimeContextResolution } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import type { ProjectDeletionResult } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, objectLink, PERSONAL_SPACE_PROJECT_ID, type ResumeItem, type ResumeSummary } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mcpRefusalWords, type McpPresentationErrorFactory, type McpToolCallContext } from "./protocol.js";

/**
 * What a Runtime is told of the project's guidance: the guidance as the project holds it, and the text its first turn starts with, which
 * the Host renders with the same renderer as every round's project layer.
 */
interface McpGuidanceFacts { readonly guidance: ProjectGuidanceView; readonly runtime_prompt_prefix: string }

type ProjectConnection = NonNullable<MolisWorkRuntimeContextResolution["connection"]>;

/** One plugin's resume summary (`defineResumeSummaryAction`), or why it could not be read. */
export type McpResumeSection = { plugin_id: string; plugin: string } & ({ summary: ResumeSummary } | { error: { code: string; message: string } });

export interface McpContextPresentationPorts {
  homeHostUrl(homeDirectory: string | undefined): string;
  connection: RuntimeProjectConnectionState;
  readGuidance(connection: ProjectConnection): Promise<McpGuidanceFacts>;
  /** Every resume summary declared in the project, by plugin. */
  readResumeSections(connection: ProjectConnection): Promise<readonly McpResumeSection[]>;
  createError: McpPresentationErrorFactory;
  contextSignal?(): AbortSignal;
  /** The words a refusal of optional content reads as, in the reader's language (the Host's dictionaries); without it this package's own reading. */
  readonly words?: (error: unknown) => string;
}

/** What a request to delete a project says; who asks is the Host's to say. */
interface McpProjectDeletionRequest {
  project_id: string;
  delete_confirmed: boolean;
  idempotency_key: string;
}

export interface McpRuntimeContextPorts {
  catalogs: RuntimeProjectCatalogProvider;
  connection: RuntimeProjectConnectionState;
  createError: McpPresentationErrorFactory;
  requireHost(context: McpToolCallContext): MolisWorkRuntimeContextHost;
  /** Who these tools act as: the MCP client and the Runtime Session of this call, taken from the host and never from the arguments. */
  actorFor(host: MolisWorkRuntimeContextHost, context: McpToolCallContext): string;
  /** Where the Host reads a notice for a successful call, in the language of that Home. */
  readText?(key: string, host: MolisWorkRuntimeContextHost): string;
  authorizeBinding(projectId: string, host: MolisWorkRuntimeContextHost, context: McpToolCallContext): void;
  /** Deleting a project is the Host's one deletion service; it records `actorFor` as the actor. */
  deleteProject(request: McpProjectDeletionRequest, host: MolisWorkRuntimeContextHost, context: McpToolCallContext): Promise<ProjectDeletionResult>;
  presentResolution(resolution: MolisWorkRuntimeContextResolution, host: MolisWorkRuntimeContextHost, context: McpToolCallContext): Promise<string>;
}

const IDENTITY_FIELDS = ["actor_id", "actor_kind", "audit_actor_id", "runtime_actor_id"];

export function mcpWebUrl(path: string, baseUrl: string, createError: McpPresentationErrorFactory): string {
  try {
    return new URL(path, baseUrl).toString();
  } catch {
    throw createError("mcp.url_invalid", "Invalid Molis Work web address");
  }
}

async function readOptional<T>(read: () => Promise<T>, words: (error: unknown) => string): Promise<{ value: T | null; error?: { code: string; message: string } }> {
  try { return { value: await read() }; }
  catch (error) {
    if (!(error instanceof ActionError) || ["mcp.context_changed", "actions.cancelled", "actions.scope_mismatch", "actions.transport_invalid"].includes(error.code)) throw error;
    return { value: null, error: { code: error.code, message: words(error) } };
  }
}

/** Connection facts remain usable when optional project content is not authorized. */
export function createMcpContextPresenter(ports: McpContextPresentationPorts) {
  return async function presentResolution(
    resolution: MolisWorkRuntimeContextResolution,
    host: MolisWorkRuntimeContextHost,
  ): Promise<string> {
    const contextSignal = ports.contextSignal?.();
    const webBaseUrl = host.webBaseUrl ?? ports.homeHostUrl(host.homeDirectory);
    const projectUrl = resolution.connection
      ? mcpWebUrl(`/projects/${encodeURIComponent(resolution.connection.project_id)}`, webBaseUrl, ports.createError)
      : null;
    const connection = resolution.connection ? { ...resolution.connection, web_base_url: webBaseUrl, project_url: projectUrl } : null;
    ports.connection.accept(connection ? {
      projectId: connection.project_id, databasePath: connection.database_path, webBaseUrl,
    } : null, host.runtimeContext);
    const accepted = ports.connection.connection;
    const checkContext = () => {
      if (contextSignal?.aborted || ports.connection.connection !== accepted)
        throw ports.createError("mcp.context_changed", "The client or project connection changed while the connection summary was being read; resolve the context again");
    };
    checkContext();
    const words = ports.words ?? mcpRefusalWords;
    const guidance = connection ? await readOptional(() => ports.readGuidance(connection), words) : { value: null };
    checkContext();
    const projectGuidance = guidance.value;
    const facts = connection ? await readOptional(() => ports.readResumeSections(connection), words) : { value: null };
    checkContext();
    // Each item carries the address that opens it, written by the one address writer; a Runtime never composes one.
    const item = (projectId: string, entry: ResumeItem) => ({ ...entry,
      url: mcpWebUrl(objectLink(projectId, { surface: entry.open.surface, id: entry.open.id, title: entry.title }), webBaseUrl, ports.createError) });
    const resume = connection ? facts.value ? { sections: facts.value.map(section => "error" in section ? section : {
      plugin_id: section.plugin_id, plugin: section.plugin, title: section.summary.title,
      focus: section.summary.focus ? item(connection.project_id, section.summary.focus) : null,
      next: section.summary.next.map(entry => item(connection.project_id, entry)) }) } : null
      : { sections: [] };
    return JSON.stringify({
      ...resolution, connection, project_guidance: projectGuidance?.guidance ?? null,
      runtime_prompt_prefix: projectGuidance?.runtime_prompt_prefix ?? null, resume,
      ...(guidance.error ? { project_guidance_error: guidance.error } : {}),
      ...(facts.error ? { resume_error: facts.error } : {}),
    }, null, 2);
  };
}

function stringArg(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The schemas name no actor: a caller that still sends one is told so instead of being recorded as it asked. */
function refuseIdentity(ports: McpRuntimeContextPorts, arguments_: Record<string, unknown>): void {
  const named = IDENTITY_FIELDS.filter(field => Object.hasOwn(arguments_, field));
  if (named.length) {
    throw ports.createError("mcp.unexpected_field", `Fields not allowed: ${named.join(", ")}. The host takes the operator from the MCP client and the current Session; do not pass identity in the arguments.`, { fields: named });
  }
}

function readBindingScope(value: unknown): MolisWorkProjectBindingScope | undefined {
  if (value === undefined) return undefined;
  if (value === "session" || value === "workspace_default") return value;
  throw new ActionError("actions.input_invalid", "Invalid binding_scope; expected \"session\" or \"workspace_default\"", { text_key: "common.error.invalid" });
}

async function resolveRuntimeContext(ports: McpRuntimeContextPorts, callContext: McpToolCallContext): Promise<string> {
  const host = ports.requireHost(callContext);
  // A later resolve must never keep using an earlier in-process answer.
  ports.connection.clear(host.runtimeContext, false);
  return ports.catalogs.withCatalog(host.homeDirectory, (catalog) => {
    return ports.presentResolution(
      catalog.resolveRuntimeContext(host.runtimeContext),
      host, callContext,
    );
  });
}

async function listRuntimeProjects(ports: McpRuntimeContextPorts, callContext: McpToolCallContext): Promise<string> {
  const host = ports.requireHost(callContext);
  return ports.catalogs.withCatalog(host.homeDirectory, (catalog) => {
    const current = catalog.resolveRuntimeContext(host.runtimeContext);
    if (current.status !== "bound") {
      ports.connection.clear(host.runtimeContext);
    }
    return JSON.stringify(
      {
        context: current.context,
        status: current.status,
        reason: current.reason,
        next_action: current.next_action,
        current_project: current.project,
        suggested_projects: current.suggested_projects,
        projects: catalog.listProjects().map((project) => ({
          project_id: project.project_id,
          display_name: project.display_name,
        })),
        // The personal space is never a default (S-mcp-personal-binding): it binds for this session only, after the person allows it on their screen.
        personal_space: {
          project_id: PERSONAL_SPACE_PROJECT_ID,
          binding: "Bind with binding_scope \"session\" only, and only when the person asks for their personal space; Molis Work asks them to confirm first.",
        },
      },
      null,
      2,
    );
  });
}

/** Named tool conversions over the Host's public catalog scope; no binding algorithm or Store. */
export function createMcpRuntimeContextHandlers(ports: McpRuntimeContextPorts) {
  const prepareActorCall = (arguments_: Record<string, unknown>, callContext: McpToolCallContext) => {
    refuseIdentity(ports, arguments_);
    const host = ports.requireHost(callContext);
    return { host, actorId: ports.actorFor(host, callContext) };
  };

  async function rejectRuntimeContextSuggestion(arguments_: Record<string, unknown>, callContext: McpToolCallContext): Promise<string> {
    const { host, actorId } = prepareActorCall(arguments_, callContext);
    return ports.catalogs.withCatalog(host.homeDirectory, (catalog) => {
      const result = catalog.rejectRuntimeContextSuggestion({
        context: host.runtimeContext,
        project_id: stringArg(arguments_.project_id),
        actor_id: actorId,
      });
      // A rejection only applies while unbound. Do not let an earlier process
      // connection survive a new suggestion-first routing decision.
      ports.connection.clear(host.runtimeContext);
      return JSON.stringify(result, null, 2);
    });
  }

  async function bindRuntimeContext(arguments_: Record<string, unknown>, callContext: McpToolCallContext): Promise<string> {
    const { host, actorId } = prepareActorCall(arguments_, callContext);
    const projectId = arguments_.project_id;
    if (typeof projectId !== "string" || !projectId || projectId !== projectId.trim()) {
      throw new ActionError("actions.input_invalid", "Invalid project ID", { text_key: "common.error.invalid" });
    }
    return ports.catalogs.withCatalog(host.homeDirectory, (catalog) => {
      const resolution = catalog.bindRuntimeContext({
        context: host.runtimeContext,
        project_id: projectId,
        actor_id: actorId,
        binding_scope: readBindingScope(arguments_.binding_scope),
      }, id => ports.authorizeBinding(id, host, callContext));
      return ports.presentResolution(resolution, host, callContext);
    });
  }

  async function unbindRuntimeContext(arguments_: Record<string, unknown>, callContext: McpToolCallContext): Promise<string> {
    const { host, actorId } = prepareActorCall(arguments_, callContext);
    return ports.catalogs.withCatalog(host.homeDirectory, (catalog) => {
      const result = catalog.unbindRuntimeContext({
        context: host.runtimeContext,
        actor_id: actorId,
        binding_scope: readBindingScope(arguments_.binding_scope) ?? "session",
        project_id: typeof arguments_.project_id === "string" ? arguments_.project_id : undefined,
      });
      ports.connection.clear(host.runtimeContext);
      if (!result.kept) return JSON.stringify(result, null, 2);
      const { text_key } = result.kept;
      const message = ports.readText?.(text_key, host) ?? tryUiText(text_key) ?? UI_TEXT_UNAVAILABLE;
      return JSON.stringify({ ...result, kept: { ...result.kept, message } }, null, 2);
    });
  }

  async function createAndBindRuntimeContext(arguments_: Record<string, unknown>, callContext: McpToolCallContext): Promise<string> {
    const { host, actorId } = prepareActorCall(arguments_, callContext);
    return ports.catalogs.withCatalog(host.homeDirectory, async (catalog) => {
      const resolution = await catalog.createProjectAndBindRuntimeContext({
        context: host.runtimeContext,
        display_name: stringArg(arguments_.display_name),
        actor_id: actorId,
        binding_scope: readBindingScope(arguments_.binding_scope),
        idempotency_key: stringArg(arguments_.idempotency_key),
      });
      return ports.presentResolution(resolution, host, callContext);
    });
  }

  async function deleteRuntimeProject(arguments_: Record<string, unknown>, callContext: McpToolCallContext): Promise<string> {
    refuseIdentity(ports, arguments_);
    const host = ports.requireHost(callContext);
    const result = await ports.deleteProject({
      project_id: stringArg(arguments_.project_id),
      delete_confirmed: arguments_.delete_confirmed === true,
      idempotency_key: stringArg(arguments_.idempotency_key),
    }, host, callContext);
    await ports.catalogs.withCatalog(host.homeDirectory, (catalog) => {
      if (catalog.resolveRuntimeContext(host.runtimeContext).status !== "bound") {
        ports.connection.clear(host.runtimeContext);
      }
    });
    return JSON.stringify(result, null, 2);
  }

  return {
    molis_work_v1_context_resolve: (_arguments_: Record<string, unknown>, context: McpToolCallContext) => resolveRuntimeContext(ports, context),
    molis_work_v1_context_list_projects: (_arguments_: Record<string, unknown>, context: McpToolCallContext) => listRuntimeProjects(ports, context),
    molis_work_v1_context_reject_suggestion: rejectRuntimeContextSuggestion,
    molis_work_v1_context_bind: bindRuntimeContext,
    molis_work_v1_context_unbind: unbindRuntimeContext,
    molis_work_v1_context_create_and_bind: createAndBindRuntimeContext,
    molis_work_v1_project_delete: deleteRuntimeProject,
  };
}
