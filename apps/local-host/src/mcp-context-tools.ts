import type { HostAuthorizationAccess } from "./project-host-ports.js";
import { createMcpContextPresenter, createMcpRuntimeContextHandlers, type McpToolCallContext, type McpResumeSection, type McpRuntimeContextPorts } from "@molis-ai/molis-work-app-mcp";
import { ActionError, isResumeSummaryAction, type BoundActionClient, type ResumeSummary, type ResumeSummaryInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { requirePersonalConfirmation } from "./mcp-action-client.js";
import { runtimeConnectionIdentity } from "./mcp-event-identity.js";
import { mcpFailureWords } from "./mcp-request-lifetime.js";
import { resolveConfiguredHome } from "./product-home.js";
import { lastUsedLocale } from "./ui-locale-memory.js";
import { homeHostUrl } from "./host-endpoint.js";
import { createPresentationError } from "./mcp-v1-tool.js";
import { pinnedProjectGuidanceRead } from "./project-guidance-actions.js";
import type { ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

/** Both embedded and resident MCP use the same conversions and catalog scope. */
export function localMcpContextTools(host: Pick<HostAuthorizationAccess, "permissions">, ports: Omit<McpRuntimeContextPorts, "createError" | "presentResolution" | "authorizeBinding" | "actorFor"> & {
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
      // Optional content a client cannot read says why in the Home's language, as every other MCP failure does.
      const locale = lastUsedLocale(runtime.homeDirectory ?? resolveConfiguredHome());
      const words = (error: unknown) => mcpFailureWords(error, locale);
      const present = createMcpContextPresenter({ homeHostUrl, connection: ports.connection, createError: createPresentationError, contextSignal: ports.contextSignal, words,
        readGuidance: async () => {
          const guidance = await (await ports.contextActions(call)).invoke(pinnedProjectGuidanceRead, {}) as ProjectGuidanceView;
          return { guidance, runtime_prompt_prefix: projectGuidancePrompt(guidance.entries) };
        },
        readResumeSections: async () => readResumeSections(await ports.contextActions(call), words),
      });
      return present(resolution, runtime);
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
async function readResumeSections(actions: BoundActionClient, words: (error: unknown) => string): Promise<McpResumeSection[]> {
  const views = (await actions.discover()).filter(view => view.availability.available && isResumeSummaryAction(view.action));
  return Promise.all(views.map(async (view): Promise<McpResumeSection> => {
    const plugin = { plugin_id: view.provider.plugin_id ?? view.provider.provider_id, plugin: view.provider.title };
    try {
      const summary = await actions.invoke<ResumeSummaryInput, ResumeSummary>({ ...view, provider_id: view.provider.provider_id }, {});
      return { ...plugin, summary };
    } catch (error) {
      if (!(error instanceof ActionError) || ["actions.cancelled", "actions.scope_mismatch", "actions.transport_invalid"].includes(error.code)) throw error;
      return { ...plugin, error: { code: error.code, message: words(error) } };
    }
  }));
}
