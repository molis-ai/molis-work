import { characterIdOf, characterRefKey, stableRefOf, type CharacterChoiceRef, type CharacterRoleAvailability, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AssistantNameable } from "@molis-ai/molis-work-contracts/services/assistant";
import { agentErrors } from "../errors.js";
import { handoutChanged } from "./parts.js";
import type { DispatchTaker, OutsideTool } from "./port.js";

/** `works`: the plugin that brings it takes work, so a part given to it is done there. */
export interface DispatchRole { readonly ref: CharacterChoiceRef; readonly title: string; readonly character_id: string; readonly works?: DispatchTaker }

/** Who takes work in the space, as a list of roles is read for the conversations of one plugin (its own roles work with it). */
export interface RolePlaces { readonly plugin_id: string; readonly takers: readonly DispatchTaker[]; /** The other AI tools on this computer that take work there. */ readonly tools?: readonly OutsideTool[] }

/**
 * The roles of the space a catalog was read for, whether or not each can be chosen now: its members, or outside a project the person's own,
 * and the ones its plugins bring, which say what they are for. A plugin that takes work says itself which of its roles do, and they work there:
 * one it does not take work as, or not now, is not among them, and is never done here in its stead.
 */
export function catalogueRoles(catalog: CharacterRoleCatalog, places?: RolePlaces): Array<{ role: DispatchRole; purpose?: string; changes_files?: true; read_only?: true } & CharacterRoleAvailability> {
  const own = catalog.in_project ? catalog.members.map(item => ({ ref: item.role.current, title: item.title, availability: item.availability })) : catalog.originals;
  const row = ({ ref, title, availability }: { ref: Parameters<typeof characterIdOf>[0]; title: string; availability: CharacterRoleAvailability }) => ({ role: { ref: stableRefOf(ref), title, character_id: characterIdOf(ref) }, ...availability });
  const { plugin_roles } = catalog, elsewhere = places?.takers.filter(({ plugin_id }) => plugin_id !== places.plugin_id) ?? [];
  return [...own.map(row), ...plugin_roles.filter(({ ref }) => !elsewhere.some(({ plugin_id }) => plugin_id === ref.plugin_id)).map(one => ({ ...row(one), ...(one.purpose ? { purpose: one.purpose } : {}) })),
    ...elsewhere.flatMap(works => works.roles.map(({ role_id, title, purpose, changes_files, read_only }) => {
      const ref = { kind: "plugin" as const, plugin_id: works.plugin_id, role_id }, kept = plugin_roles.find(one => one.ref.plugin_id === ref.plugin_id && one.ref.role_id === role_id);
      // Turned off in this space by the person, it is off there too.
      return { role: { ref, title, character_id: characterIdOf(ref), works }, ...(purpose ? { purpose } : {}), ...(changes_files ? { changes_files } : {}), ...(read_only ? { read_only } : {}), ...(kept?.availability ?? { available: true as const }) };
    }))];
}

/** The place of another AI tool on this computer among the roles a round may hand work to. */
export const outsideRole = (tool: string): string => `tool:${tool}`;
export const toolOfRole = (role: string | null | undefined): string | undefined => role?.startsWith("tool:") ? role.slice("tool:".length) : undefined;

/** Whether a name the person picked (`AssistantNamed.id`) means this role: the role itself, or the plugin it is a way of. */
export const namesRole = (named: string, role: string | null): boolean => role !== null && (role === named || role.startsWith(`${named}/`));

/**
 * Whom the person can name (@): the roles a round is told it may hand out to, with a plugin that takes work as one name for all its ways, and one
 * that can take none now with the reason, and the other AI tools on this computer. `takers` were asked for that (`why`).
 */
export function nameableRoles(catalog: CharacterRoleCatalog | null, places: RolePlaces): AssistantNameable[] {
  const rows = catalog ? catalogueRoles(catalog, places).filter(row => row.available) : [];
  return [...places.takers.flatMap(({ plugin_id, title, idle }): AssistantNameable[] => {
    const id = `plugin:${plugin_id}`;
    if (plugin_id === places.plugin_id || !idle && !rows.some(({ role }) => namesRole(id, characterRefKey(role.ref)))) return [];
    return [{ id, title, plugin: true, ...(idle ? { problem: idle.problem } : {}) }];
  }), ...rows.flatMap(({ role: { ref, title, works } }) => works ? [] : [{ id: characterRefKey(ref), title }]), ...(places.tools ?? []).map(({ tool, title }) => ({ id: outsideRole(tool), title, tool: true as const }))];
}

/** One exact id of the current catalogue. A title never stands in for it, and one that cannot be chosen is refused, never replaced. */
export function dispatchRole(catalog: CharacterRoleCatalog | null, wanted: string, places?: RolePlaces): DispatchRole {
  const matches = (catalog ? catalogueRoles(catalog, places) : []).filter(item => characterRefKey(item.role.ref) === wanted), [found] = matches;
  if (!found || matches.length > 1) throw agentErrors[found ? "handout_invalid" : "handout_unknown"]("Invalid delegation role selection", { key: "workbench.agent-host.error.handout-choose-role" }, { reason: "delegateRoleMissing" });
  if (!found.available) throw agentErrors.handout_invalid("Delegated role unavailable", { key: "workbench.agent-host.error.handout-role", args: { title: found.role.title } }, { reason: "delegateRoleUnavailable" });
  return found.role;
}

/** A part goes on only while the role it works as is there, is still the same one, and can be chosen. */
export function assertAssignedRole(catalog: CharacterRoleCatalog | null, assigned: { readonly id: string; readonly character_id: string }): void {
  const matches = (catalog ? catalogueRoles(catalog) : []).filter(item => characterRefKey(item.role.ref) === assigned.id), [found] = matches;
  if (matches.length !== 1 || !found!.available || found!.role.character_id !== assigned.character_id) throw handoutChanged("Assigned role changed");
}
