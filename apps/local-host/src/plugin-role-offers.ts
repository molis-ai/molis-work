import type { PluginInstanceRecord, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { characterErrors } from "@molis-ai/molis-work-contracts/modules/characters";
import type { CharactersActionPorts } from "@molis-ai/molis-work-module-characters";
import type { OfferedRoleView } from "./agent-definitions/agent-definitions.js";
import { homeAgentDefinitions } from "./agent-definitions/builtin-registrations.js";

/**
 * An offered role in one scope: its installation is one of the project's or the Home's running install rows. `assertCurrent` holds
 * while that row still runs the same Plugin.
 */
export interface ScopedRole { role: OfferedRoleView; project_id: string | null; assertCurrent(): void }

/** The roles among `roles` whose installations run in this scope, with one read of each record source whatever the count. */
export function scopedRoles(projectId: string | null, projectRows: PluginRuntimeRepository | undefined, homeRows: () => readonly PluginInstanceRecord[],
  roles: readonly OfferedRoleView[], gone: () => Error): ScopedRole[] {
  if (!roles.length) return [];
  const projectRecords = new Map(projectRows?.list().map(row => [row.install_id, row]));
  const homeRecords = new Map(homeRows().map(row => [row.install_id, row]));
  return roles.flatMap(role => {
    const inProject = projectRecords.has(role.install_id);
    const runs = (row: PluginInstanceRecord | null | undefined) => row?.state === "running" && row.plugin_id === role.owner_id;
    if (!runs(projectRecords.get(role.install_id) ?? homeRecords.get(role.install_id))) return [];
    const assertCurrent = () => {
      if (!runs(inProject ? projectRows!.get(role.install_id) : homeRows().find(row => row.install_id === role.install_id))) throw gone();
    };
    return [{ role, project_id: inProject ? projectId : null, assertCurrent }];
  });
}

/**
 * The one offered role a Plugin id (its `plugin_uuid`) and role id name in this scope. The same role offered twice, as when the Plugin
 * runs both in the project and in the Home, is one identity found twice and refused; a role of the same id from another Plugin is
 * another role, listed beside it for the person or the Assistant to choose.
 */
export function pickScopedRole<T extends ScopedRole>(scoped: readonly T[], pluginId: string, roleId: string, refusals: { gone(): Error; twice(): Error }): T {
  const found = scoped.filter(item => item.role.owner_id === pluginId && item.role.role_id === roleId);
  if (found.length > 1) throw refusals.twice();
  const [only] = found;
  if (!only) throw refusals.gone();
  return only;
}

/** The title a role's Plugin shows with it. */
export const pluginTitleOf = (role: OfferedRoleView): string => role.source.kind === "plugin" ? role.source.title : role.owner_id;

/** The roles Plugins running in one project offer Characters as templates, found by Plugin id and role id. */
export function characterPluginTemplates(home: string, project: string, rows: PluginRuntimeRepository,
  homeRows: () => readonly PluginInstanceRecord[]): NonNullable<CharactersActionPorts["pluginTemplates"]> {
  const gone = () => characterErrors.invalid("Plugin role is no longer offered", { key: "workbench.plugin-role-offers.error.gone" });
  const twice = () => characterErrors.conflict("Multiple installations offer the same role", { key: "workbench.plugin-role-offers.error.duplicate" });
  const offered = () => {
    const definitions = homeAgentDefinitions(home);
    return { definitions, roles: scopedRoles(project, rows, homeRows, definitions.offeredRoles(), gone) };
  };
  return {
    list: () => offered().roles.map(({ role }) => ({ plugin_id: role.owner_id, role_id: role.role_id, name: role.name, purpose: role.purpose, plugin_title: pluginTitleOf(role) })),
    read(ref) {
      const { definitions, roles } = offered();
      const { role, assertCurrent } = pickScopedRole(roles, ref.plugin_id, ref.role_id, { gone, twice });
      return { origin: { source: { kind: "package", plugin_id: role.owner_id }, part_id: role.role_id }, name: role.name,
        body: definitions.roleMaterial(role.install_id, role.owner_id, role.role_id, "package").body, assertCurrent };
    },
  };
}
