import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { PROJECTS_CONTRACT_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import type { SyncSelection } from "@molis-ai/molis-work-module-sync-replication";
import { PARTITION_ENABLEMENT_SYNC_KIND } from "@molis-ai/molis-work-contracts/modules/sync-replication";

/** Platform-owned stores retain their consent identities without impersonating Runtime plugins. */
export interface PlatformSyncCollection {
  readonly selection: SyncSelection;
  readonly title: string;
  readonly title_key: string;
  readonly owner: "artifacts" | "publishing" | "characters" | "project-approvals" | "project-guidance" | "acceptance"
    | 'appearance' | 'surfaces' | 'home-layouts' | 'prompt-overrides' | 'blueprints' | 'judgment-rules' | 'person-settings' | 'attention';
  readonly store: "library" | "publishing" | "process" | "characters" | "approvals" | "guidance" | "acceptance"
    | 'appearance' | 'surfaces' | 'home-layouts' | 'prompt-overrides' | 'blueprints' | 'judgment-rules' | 'person-settings' | 'attention';
}
/**
 * The project catalog. The Host declares `cascade_children` here, and only here: when the server permanently purges a
 * project's key it also purges every other collection's key filed under it. Plugin manifests cannot declare this.
 */
export const projectCatalogSyncSelection = { plugin_uuid: PROJECTS_CONTRACT_ID, collection_id: "projects",
  cascade_children: true } as const satisfies SyncSelection;
/** The person's partition enablement list (V4): its own kind, personal space included, filed under each partition for the server's purge. */
export const partitionEnablementSyncSelection = { plugin_uuid: PROJECTS_CONTRACT_ID, collection_id: PARTITION_ENABLEMENT_SYNC_KIND } as const satisfies SyncSelection;
export const projectApprovalSyncSelection = { plugin_uuid: "system.project-approvals", collection_id: "approvals" } satisfies SyncSelection;
export const publishingSyncSelection = { plugin_uuid: "system.publishing", collection_id: "publications" } satisfies SyncSelection;
/** The person's waiting list ("等你") and its history: the platform's own project collection, whichever plugin shows it (44B). */
export const attentionSyncSelection = { plugin_uuid: "system.attention", collection_id: "attention" } satisfies SyncSelection;
function personalConfiguration(owner: 'appearance' | 'surfaces' | 'home-layouts' | 'prompt-overrides' | 'blueprints' | 'judgment-rules' | 'person-settings',
  id: string, title: string, title_key: string): PlatformSyncCollection {
  return { owner, store: owner, title, title_key, selection: { plugin_uuid: 'system.' + owner, collection_id: id } };
}
export const PLATFORM_SYNC_COLLECTIONS: readonly PlatformSyncCollection[] = [
  { owner: "artifacts", store: "library", title: "Artifacts and pinned versions", title_key: "workbench.settings-sync.collection.artifacts-library", selection: { plugin_uuid: "system.artifacts", collection_id: "versions" } },
  { owner: "artifacts", store: "process", title: "Working materials and pinned versions", title_key: "workbench.settings-sync.collection.artifacts-process", selection: { plugin_uuid: "system.artifacts", collection_id: "process_items" } },
  // What went from the personal space to which project, and each project's references (batch 111-1). Not a choice of its own: it follows artifacts-library.
  { owner: "publishing", store: "publishing", title: "Publications and references", title_key: "workbench.settings-sync.collection.publishing", selection: publishingSyncSelection },
  { owner: "characters", store: "characters", title: "Roles", title_key: "workbench.settings-sync.collection.characters", selection: { plugin_uuid: CHARACTER_PLUGIN_ID, collection_id: "records" } },
  { owner: "project-approvals", store: "approvals", title: "Project approval records and rules", title_key: "workbench.settings-sync.collection.project-approvals", selection: projectApprovalSyncSelection },
  // A project's guidance (contract-design §9): Goals carried it in `project_goals` until batch 44.
  { owner: "project-guidance", store: "guidance", title: "Long-term project guidance", title_key: "workbench.settings-sync.collection.project-guidance", selection: { plugin_uuid: "system.project-guidance", collection_id: "guidance" } },
  // The platform's requirements and acceptance (contract-design §10.5): Goals carried a Goal's requirements in `project_goals` until batch 44.
  // It needs the approvals collection too: a decision made through the trusted-decision entry counts only once its record is here.
  { owner: "acceptance", store: "acceptance", title: "Requirements and approvals", title_key: "workbench.settings-sync.collection.acceptance", selection: { plugin_uuid: "system.acceptance", collection_id: "acceptance" } },
  personalConfiguration('appearance', 'appearance', 'Appearance preferences', 'workbench.settings-sync.collection.appearance'),
  personalConfiguration('surfaces', 'surfaces', 'Surface compositions and layouts', 'workbench.settings-sync.collection.surfaces'),
  personalConfiguration('home-layouts', 'home_layouts', 'My home layout', 'workbench.settings-sync.collection.home-layouts'),
  personalConfiguration('prompt-overrides', 'prompt_overrides', 'My prompt overrides', 'workbench.settings-sync.collection.prompt-overrides'),
  personalConfiguration('blueprints', 'blueprints', 'Personal blueprint drafts', 'workbench.settings-sync.collection.blueprints'),
  personalConfiguration('judgment-rules', 'judgment_rules', 'Personal judgment rules', 'workbench.settings-sync.collection.judgment-rules'),
  personalConfiguration('person-settings', 'person_settings', 'Portable plugin preferences', 'workbench.settings-sync.collection.person-settings'),
  { owner: 'attention', store: 'attention', title: 'Attention items and history', title_key: 'workbench.settings-sync.collection.attention', selection: attentionSyncSelection },
];

/** Authoritative grouping of sync collections: platform-owned stores and project catalog vs plugin collections. */
export function isPlatformSyncSelection(selection: SyncSelection): boolean {
  for (const catalog of [projectCatalogSyncSelection, partitionEnablementSyncSelection])
    if (selection.plugin_uuid === catalog.plugin_uuid && selection.collection_id === catalog.collection_id) return true;
  return PLATFORM_SYNC_COLLECTIONS.some(
    entry => entry.selection.plugin_uuid === selection.plugin_uuid && entry.selection.collection_id === selection.collection_id,
  );
}
