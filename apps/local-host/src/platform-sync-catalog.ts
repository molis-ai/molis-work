import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { modulesProjectsContract } from "@molis-ai/molis-work-contracts/modules/projects";
import type { SyncSelection } from "@molis-ai/molis-work-module-sync-replication";

/** Platform-owned stores retain their consent identities without impersonating Runtime plugins. */
export interface PlatformSyncCollection {
  readonly selection: SyncSelection;
  readonly title: string;
  readonly owner: "artifacts" | "characters" | "project-approvals" | "project-guidance" | "acceptance"
    | 'appearance' | 'surfaces' | 'home-layouts' | 'prompt-overrides' | 'blueprints' | 'judgment-rules' | 'person-settings' | 'attention';
  readonly store: "library" | "process" | "characters" | "approvals" | "guidance" | "acceptance"
    | 'appearance' | 'surfaces' | 'home-layouts' | 'prompt-overrides' | 'blueprints' | 'judgment-rules' | 'person-settings' | 'attention';
}
export const projectApprovalSyncSelection = { plugin_id: "system.project-approvals", collection_id: "approvals",
  schema_version: 1 } satisfies SyncSelection;
/** The person's waiting list ("等你") and its history: the platform's own project collection, whichever plugin shows it (44B). */
export const attentionSyncSelection = { plugin_id: "system.attention", collection_id: "attention", schema_version: 1 } satisfies SyncSelection;
function personalConfiguration(owner: 'appearance' | 'surfaces' | 'home-layouts' | 'prompt-overrides' | 'blueprints' | 'judgment-rules' | 'person-settings',
  id: string, title: string, version: number): PlatformSyncCollection {
  return { owner, store: owner, title, selection: { plugin_id: 'system.' + owner, collection_id: id, schema_version: version } };
}
export const PLATFORM_SYNC_COLLECTIONS: readonly PlatformSyncCollection[] = [
  { owner: "artifacts", store: "library", title: "成果及固定版本", selection: { plugin_id: "system.artifacts", collection_id: "versions", schema_version: 1 } },
  { owner: "artifacts", store: "process", title: "过程材料与固定版本", selection: { plugin_id: "system.artifacts", collection_id: "process_items", schema_version: 1 } },
  { owner: "characters", store: "characters", title: "角色", selection: { plugin_id: CHARACTER_PLUGIN_ID, collection_id: "records", schema_version: 1 } },
  { owner: "project-approvals", store: "approvals", title: "项目审批记录与规则", selection: projectApprovalSyncSelection },
  // A project's guidance (contract-design §9): Goals carried it in `project_goals` until batch 44.
  { owner: "project-guidance", store: "guidance", title: "项目长期说明", selection: { plugin_id: "system.project-guidance", collection_id: "guidance", schema_version: 1 } },
  // The platform's requirements and acceptance (contract-design §10.5): Goals carried a Goal's requirements in `project_goals` until batch 44.
  // It needs the approvals collection too: a decision made through the trusted-decision entry counts only once its record is here.
  { owner: "acceptance", store: "acceptance", title: "要求与认可", selection: { plugin_id: "system.acceptance", collection_id: "acceptance", schema_version: 1 } },
  personalConfiguration('appearance', 'appearance', '外观偏好', 1),
  personalConfiguration('surfaces', 'surfaces', '呈现组合与布局', 1),
  personalConfiguration('home-layouts', 'home_layouts', '我的首页排法', 1),
  personalConfiguration('prompt-overrides', 'prompt_overrides', '我的提示词改写', 1),
  personalConfiguration('blueprints', 'blueprints', '个人蓝图草稿', 1),
  personalConfiguration('judgment-rules', 'judgment_rules', '个人判断规则', 1),
  personalConfiguration('person-settings', 'person_settings', '插件里随本人走的偏好', 1),
  { owner: 'attention', store: 'attention', title: '注意事项与处理历史', selection: attentionSyncSelection },
];

/** Authoritative grouping of sync collections: platform-owned stores and project catalog vs plugin collections. */
export function isPlatformSyncSelection(selection: SyncSelection): boolean {
  if (selection.plugin_id === modulesProjectsContract.contractId && selection.collection_id === "projects") {
    return true;
  }
  return PLATFORM_SYNC_COLLECTIONS.some(
    entry => entry.selection.plugin_id === selection.plugin_id && entry.selection.collection_id === selection.collection_id,
  );
}
