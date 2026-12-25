import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { serviceSwitchedOff } from "./permission-host.js";
import { AGENT_RUN_PERMISSION } from "./plugin-callers.js";

/**
 * Whether a plugin may have Agents work in a project now, up or asleep: it is on there, its Manifest as it is installed now asks for `agent:run`, and
 * the person did not take that back. Undefined while nobody can tell.
 */
export function mayRunAgents(home: string, permissions: () => UnifiedPermissionService | undefined, { plugin_id, project_id }: { readonly plugin_id: string; readonly project_id: string }): boolean | undefined {
  const plugins = existingPartitionPluginHost(home);
  return plugins && plugins.isOn(plugin_id, project_id) && plugins.asksFor(plugin_id, AGENT_RUN_PERMISSION) !== false && !serviceSwitchedOff(permissions, plugin_id, project_id, AGENT_RUN_PERMISSION);
}
