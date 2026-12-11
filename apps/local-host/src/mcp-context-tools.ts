import { createMcpContextPresenter, createMcpRuntimeContextHandlers, type McpToolCallContext, type McpResumeSection, type McpRuntimeContextPorts } from "@molis-ai/molis-work-app-mcp";
import { ActionError, isResumeSummaryAction, type ActionDefinition, type BoundActionClient, type ResumeSummary, type ResumeSummaryInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkLocalHost } from "./project-host.js";
import { requirePersonalConfirmation } from "./mcp-action-client.js";
import { runtimeConnectionIdentity } from "./mcp-event-identity.js";
import { homeHostUrl } from "./host-endpoint.js";
import { createPresentationError } from "./mcp-v1-tool.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";

/** Both embedded and resident MCP use the same conversions and catalog scope. */
export function localMcpContextTools(host: Pick<MolisWorkLocalHost, "permissions">, ports: Omit<McpRuntimeContextPorts, "createError" | "presentResolution" | "authorizeBinding" | "actorFor"> & {
  contextSignal(): AbortSignal;
  contextActions(context: McpToolCallContext): Promise<BoundActionClient>;
}) {
  return createMcpRuntimeContextHandlers({ ...ports, createError: createPresentationError,
    actorFor: (runtime, call) => runtimeConnectionIdentity(runtime, call).actor_id,
    authorizeBinding(projectId, runtime, call) {
      const identity = runtimeConnectionIdentity(runtime, call);
      requirePersonalConfirmation(host, { actor_id: identity.client_id, project_id: projectId, audience: "mcp", permissions: [],
        principal: { kind: "mcp_client", client_id: identity.client_id }, ...(identity.runtime_session_id ? { runtime_session_id: identity.runtime_session_id } : {}) });
    },
    presentResolution(resolution, runtime, call) {
      const present = createMcpContextPresenter({ connection: ports.connection, createError: createPresentationError, contextSignal: ports.contextSignal,
        readGuidance: async () => (await ports.contextActions(call)).invoke(pinnedProjectGuidanceRead, {}),
        readResumeSections: async () => readResumeSections(await ports.contextActions(call)),
      });
      return present(resolution, runtime.webBaseUrl || !runtime.homeDirectory ? runtime : { ...runtime, webBaseUrl: homeHostUrl(runtime.homeDirectory) });
    },
  });
}

export function lookupContextTool(tools: ReturnType<typeof localMcpContextTools>, name: string):
  ((input: Record<string, unknown>, context: McpToolCallContext) => Promise<string>) | undefined {
  return Object.hasOwn(tools, name) ? tools[name as keyof typeof tools] : undefined;
}

/**
 * Every resume summary in the project's directory (batch 44 C7), one section a plugin: none is named here. One that cannot answer
 * shows its refusal in its own section and the others still answer.
 */
async function readResumeSections(actions: BoundActionClient): Promise<McpResumeSection[]> {
  const views = (await actions.discover()).filter(view => view.availability.available && isResumeSummaryAction(view.action));
  return Promise.all(views.map(async (view): Promise<McpResumeSection> => {
    const plugin = { plugin_id: view.provider.plugin_id ?? view.provider.provider_id, plugin: view.provider.title };
    try {
      const summary = await actions.invoke({ ...view, provider_id: view.provider.provider_id } as ActionDefinition<ResumeSummaryInput, ResumeSummary>, {});
      return { ...plugin, summary };
    } catch (error) {
      if (!(error instanceof ActionError) || ["actions.cancelled", "actions.scope_mismatch", "actions.transport_invalid"].includes(error.code)) throw error;
      return { ...plugin, error: { code: error.code, message: error.message } };
    }
  }));
}
