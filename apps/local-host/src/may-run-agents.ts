import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { actionSwitchedOff, serviceSwitchedOff } from "./permission-host.js";
import { AGENT_RUN_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * Whether a plugin's AI may work in a project now, up or asleep: it is on there, and the person took back neither its leave to start rounds
 * (`agent.run.start`) nor to have Agents work (`agent:run`), which its Manifest, as it is installed now, asks for. Undefined while nobody can tell.
 */
export function mayWork(home: string, permissions: () => LocalPermissionService | undefined, { plugin_id, project_id }: { readonly plugin_id: string; readonly project_id: string }): boolean | undefined {
  const plugins = existingPartitionPluginHost(home);
  return plugins && plugins.isOn(plugin_id, project_id) && !actionSwitchedOff(permissions, plugin_id, project_id, agentHostCapabilities.startRun.capability_id)
    && plugins.asksFor(plugin_id, AGENT_RUN_PERMISSION) !== false && !serviceSwitchedOff(permissions, plugin_id, project_id, AGENT_RUN_PERMISSION);
}

/** Whether a plugin that is on in the project, up or asleep, asks for this in its Manifest and has it there: agreed to where that is asked space by space, and not taken back. Nobody can tell is no. */
export function onAndDeclares(home: string, permissions: () => LocalPermissionService | undefined, { plugin_id, project_id }: { readonly plugin_id: string; readonly project_id: string }, permission: string): boolean {
  const plugins = existingPartitionPluginHost(home);
  return plugins !== undefined && plugins.isOn(plugin_id, project_id) && plugins.asksFor(plugin_id, permission) === true && !serviceSwitchedOff(permissions, plugin_id, project_id, permission);
}
