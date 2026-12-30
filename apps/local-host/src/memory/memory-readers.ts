import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ALL_MCP_CLIENTS_SUBJECT_KEY, ALL_PLUGINS_SUBJECT_KEY, capability, permissionScopeKey, permissionSubjectOf, subjectKeyOf,
  type PermissionScope, type UnifiedPermissionService,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPluginUuid, pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { memoryActions, type MemoryReader, type MemoryReadersView, type MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors, type MemoryReaderAccess, type MemoryReaderIdentity } from "@molis-ai/molis-work-service-memory";

/**
 * 谁能用: who may use the person's memories is the permission service's to answer and nothing else's (decision 122 ⑥). Here is only which of
 * its switches a memory reader is under, and what the settings page shows of them.
 */
const ASSISTANT_KEY = subjectKeyOf({ kind: "assistant" });

/** A plugin's Agents and services are the plugin. The platform's own AI (the Assistant, suggestions on a page) is the Assistant. */
function readerKeys(reader: MemoryReaderIdentity): readonly string[] {
  if (reader.plugin_id) return isPluginUuid(reader.plugin_id) ? [ALL_PLUGINS_SUBJECT_KEY, pluginSubjectKey(reader.plugin_id)] : [];
  return reader.consumer === "plugin" ? [] : [reader.consumer === "mcp" ? ALL_MCP_CLIENTS_SUBJECT_KEY : ASSISTANT_KEY];
}

export function memoryReaderAccess(permissions: Pick<UnifiedPermissionService, "check" | "memoryUse">, projects: () => readonly string[]): MemoryReaderAccess {
  return {
    projects,
    mayUse: (space, reader) => { const keys = readerKeys(reader); return keys.length > 0 && permissions.memoryUse(space, keys); },
    // The one switch between the personal space and a project, asked as any read across them is.
    crosses: projectId => {
      const principal = { kind: "assistant" } as const;
      return permissions.check({ scope: { kind: "partition", partitionId: projectId }, subject: permissionSubjectOf(principal),
        caller: { principal, project_id: PERSONAL_SPACE_PROJECT_ID }, capability: capability.action(memoryActions.list.capability_id), effect: "read" }).verdict === "allow";
    },
  };
}

interface ReadersSpace { scope: MemoryScope; project_id: string | null; at: PermissionScope }

/** Whose switches a page shows: the person's own, one project's, or every project's when it is on no project. */
export function readersSpace(scope: MemoryScope | undefined, projectId: string | null): ReadersSpace {
  const project = projectId === PERSONAL_SPACE_PROJECT_ID ? null : projectId, wanted = scope ?? (project ? "project" : "personal");
  if (wanted === "personal") return { scope: wanted, project_id: null, at: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID } };
  return { scope: wanted, project_id: project, at: project ? { kind: "partition", partitionId: project } : { kind: "home" } };
}

export async function readMemoryReaders(permissions: UnifiedPermissionService, where: ReadersSpace, caller: ActionCallContext): Promise<MemoryReadersView> {
  const plugin: Record<string, boolean> = {}, prefix = pluginSubjectKey("" as never);
  const scopes = where.at.kind === "home" || where.scope === "personal" ? [where.at] : [{ kind: "home" } as const, where.at];
  for (const scope of scopes) for (const effect of ["allow", "deny"] as const) {
    const page = await permissions.listGrants(caller, { scopeKey: permissionScopeKey(scope), capabilityPrefix: capability.memoryUse, effect }, { page_size: Number.MAX_SAFE_INTEGER });
    for (const row of page.items) if (row.subjectKey.startsWith(prefix)) plugin[row.subjectKey.slice(prefix.length)] = effect === "allow";
  }
  // With no project named the Home's own switches are read: they are what a project without its own goes by.
  const space = where.scope === "personal" ? PERSONAL_SPACE_PROJECT_ID : where.project_id ?? "";
  const on = (key: string) => permissions.memoryUse(space, [key]);
  return { scope: where.scope, project_id: where.project_id, assistant: on(ASSISTANT_KEY), plugins: on(ALL_PLUGINS_SUBJECT_KEY), mcp_clients: on(ALL_MCP_CLIENTS_SUBJECT_KEY), plugin };
}

/** One switch, kept off until the person turns it on again. Off, the round now reading stops reading memories (C-09). */
export async function saveMemoryReader(permissions: UnifiedPermissionService, context: ActionCallContext, where: ReadersSpace, reader: MemoryReader, allowed: boolean): Promise<MemoryReadersView> {
  const subjectKey = reader === "assistant" ? ASSISTANT_KEY : reader === "plugins" ? ALL_PLUGINS_SUBJECT_KEY : reader === "mcp_clients" ? ALL_MCP_CLIENTS_SUBJECT_KEY
    : isPluginUuid(reader) ? pluginSubjectKey(reader) : undefined;
  if (!subjectKey) throw memoryErrors.invalid("Unknown memory reader", { key: "common.error.invalid" });
  if (!context.principal) throw new ActionError("memory.forbidden", "Missing caller identity", { text_key: "workbench.memory.error.person-only" });
  await permissions.patchToggle({ principal: context.principal, project_id: context.project_id }, { scope: where.at, subjectKey, capability: capability.memoryUse, enabled: allowed });
  return readMemoryReaders(permissions, where, context);
}
