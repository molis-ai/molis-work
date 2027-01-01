import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { sessionsErrors } from "@molis-ai/molis-work-contracts/services/sessions";
import type { OutsideTools } from "@molis-ai/molis-work-service-agent-host";
import type { SessionHands } from "@molis-ai/molis-work-service-sessions";
import { localOwnerContext } from "./local-web-actions.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { localizedToolName } from "./sessions-tool-name.js";

export interface OutsideToolPorts {
  readonly localHost: Pick<MolisWorkLocalHost, "sessions" | "readAuthorizationFolder"> & Parameters<typeof localOwnerContext>[0];
  project(space: string): Promise<LocalHostProjectReference>;
  /** The folders of a project its AI may change, and the one it works in when nobody says. */
  places(space: string): Promise<{ readonly default: ProjectWorkspaceRef | null; readonly writable: readonly ProjectWorkspaceRef[] }>;
}

/**
 * The other AI tools on this computer that an Agent's hand-outs can go to (agent-host `dispatch/outside.ts`), over the service that keeps the person's
 * sessions of them. Only the platform calls it, as the person and after their yes; a tool is offered where they let its sessions be read, and
 * in a folder the project's AI may change, as nothing here holds the tool to less.
 */
export function outsideTools({ localHost, project, places }: OutsideToolPorts): OutsideTools {
  const listeners = new Set<(session_key: string) => void>(), heard = new WeakSet<SessionHands>();
  const service = (): SessionHands | undefined => {
    const hands = localHost.sessions?.service.hands;
    if (hands && !heard.has(hands)) { heard.add(hands); hands.watch(session_key => { for (const listener of listeners) listener(session_key); }); }
    return hands;
  };
  const hands = (): SessionHands => {
    const found = service();
    if (!found) throw new ActionError("actions.service_unavailable", "Sessions service is not running", { text_key: "common.error.unavailable" });
    return found;
  };
  const person = async (space: string) => localOwnerContext(localHost, await project(space));
  const folder = async (space: string, workspace_id: string) => {
    const found = (await places(space)).writable.find(one => one.workspace_id === workspace_id);
    if (!found) throw sessionsErrors.not_allowed("The project's AI may not change that folder", { key: "workbench.agent-host.error.handout-folder" });
    return found.canonical_path;
  };
  return {
    async list(space) {
      const sessions = service(), { default: usual, writable } = sessions ? await places(space) : { default: null, writable: [] };
      if (!sessions || !writable.length) return [];
      return (await sessions.takes(writable.map(({ canonical_path }) => canonical_path))).map(({ entry_id, display_name, directories }) => {
        const folders = writable.filter(({ canonical_path }) => directories.includes(canonical_path));
        return { tool: entry_id, title: localizedToolName(entry_id, display_name), folders: folders.map(({ workspace_id, display_name: name }) => ({ workspace_id, name })), folder: folders.some(({ workspace_id }) => workspace_id === usual?.workspace_id) ? usual!.workspace_id : null };
      });
    },
    async standing(space, { tool, workspace_id }) {
      const entry = externalTool(tool), path = await folder(space, workspace_id);
      if (!entry) throw sessionsErrors.source_unsupported("This tool cannot take work", { key: "workbench.sessions.error.control-unsupported" });
      const scope = hands().standing(entry.id);
      return () => {
        scope();
        // Another folder there, or one the person took back or set to be read only: nothing is started in it.
        const now = localHost.readAuthorizationFolder(space, workspace_id)?.folder;
        if (now?.canonical_path !== path || !now.realpath_verified) throw sessionsErrors.not_allowed("The project's AI may not change that folder", { key: "workbench.agent-host.error.handout-folder" });
      };
    },
    begin: async (space, { tool, workspace_id }, { message_id, text, title }, made, assertCurrent) =>
      hands().begin({ entry_id: tool as ExternalToolId, directory: await folder(space, workspace_id), project_id: space, message_id, text, title }, made, assertCurrent, await person(space)),
    more: async (space, session_key, { message_id, text }, assertCurrent) => hands().more({ session_key, message_id, text }, assertCurrent, await person(space)),
    add: async (space, session_key, { message_id, text }, assertCurrent) => hands().add({ session_key, message_id, text }, assertCurrent, await person(space)),
    stop: session_key => { service()?.end(session_key); },
    asks: session_key => service()?.asks(session_key) ?? false,
    watch: changed => { listeners.add(changed); return () => { listeners.delete(changed); }; },
    read: async (space, session_key, message_id, others) => hands().read(session_key, message_id, others, await person(space)),
  };
}
