import { referencesAction, type ActionReference, type ActionUsage } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CharactersService } from "./service.js";

/**
 * Where an action sits in this person's roles (role-service-design §3): each saved original and each member of this project, which may have its own capabilities. A role turned off still lists, marked not enabled.
 */
export function characterActionUsages(drafts: CharactersService, projectId: string, action: ActionReference): ActionUsage[] {
  const catalog = drafts.roles.catalog(projectId, drafts.list()), usages: ActionUsage[] = [];
  for (const entry of catalog.originals) {
    if (!entry.action_tools?.some(ref => referencesAction(ref, action))) continue;
    usages.push({
      usage_id: `original:${entry.ref.character_id}`,
      title: tryUiText("workbench.characters.usage-original-title", { title: entry.title }) ?? `Role "${entry.title}"`,
      detail: tryUiText("workbench.characters.usage-original-detail") ?? "Available when running a task with this role",
      enabled: entry.availability.available,
    });
  }
  for (const entry of catalog.members) {
    if (!entry.action_tools?.some(ref => referencesAction(ref, action))) continue;
    usages.push({
      usage_id: `member:${entry.role.current.member_id}`,
      title: tryUiText("workbench.characters.usage-member-title", { title: entry.title }) ?? `Role "${entry.title}" (this project)`,
      detail: tryUiText("workbench.characters.usage-member-detail") ?? "Available when running a task with this role in this project",
      enabled: entry.availability.available,
    });
  }
  return usages;
}
