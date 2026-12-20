import type { MolisWorkRuntimeContextHost, RuntimeProjectConnectionState } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { MolisWorkRuntimeContextResolution } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import type { ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { mcpRefusalWords } from "./tool-error.js";
import { ActionError, objectLink, type ResumeItem, type ResumeSummary } from "@molis-ai/molis-work-contracts/platform/actions";
import { mcpWebUrl } from "./goal-presentation.js";
import type { McpPresentationErrorFactory } from "./goal-presentation.js";

/**
 * What a Runtime is told of the project's guidance: the guidance as the project holds it, and the text its first turn starts with, which
 * the Host renders with the same renderer as every round's project layer.
 */
export interface McpGuidanceFacts { readonly guidance: ProjectGuidanceView; readonly runtime_prompt_prefix: string }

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

async function readOptional<T>(read: () => Promise<T>, words: (error: unknown) => string): Promise<{ value: T | null; error?: { code: string; message: string } }> {
  try { return { value: await read() }; }
  catch (error) {
    if (!(error instanceof ActionError) || ["mcp.context_changed", "actions.cancelled", "actions.scope_mismatch", "actions.transport_invalid"].includes(error.code)) throw error;
    return { value: null, error: { code: error.code, message: words(error) } };
  }
}
