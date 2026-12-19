import type {
  PluginInstalledView,
  ProjectPluginInstalledView,
  RestorablePlugin,
  PluginInstallPreview,
} from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { SkillInstallPreview, SkillSceneChoice } from "@molis-ai/molis-work-contracts/services/skills";
export type Plugin = PluginInstalledView &
  Partial<Pick<ProjectPluginInstalledView, "manifest_digest" | "installation_generation">>;
export interface PluginList {
  plugins: Plugin[];
  restorable?: RestorablePlugin[];
}
export interface Bundled {
  plugins: { name: string; plugin_id: string; package_digest: string }[];
  refused: { file: string; message: string }[];
}

// Projection of the install preview returned by the Host's /plugin-trust/install/preview.
export interface Preview {
  already_installed: boolean;
  already_installed_here: boolean;
  replacing: boolean;
  replacing_author?: string;
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  preview_id: string;
  name: string;
  runtime_scope: "home" | "project";
  preview: PluginInstallPreview;
  publisher: { publisher_id: string };
  skills?: SkillInstallPreview[];
  skill_scenes?: SkillSceneChoice[];
  agent_prompts?: {
    prompt_id: string;
    title: string;
    excerpt: string;
    change?: "added" | "body_changed" | "removed";
  }[];
  requires?: { capability_id: string; reason: string; satisfied: boolean }[];
  origins?: { title: string; origins: string[]; added?: string[] }[];
  auth_pins?: { title: string; method: string; addresses: string[]; added?: string[] }[];
  local_access?: { files: boolean; network: boolean; reason: string };
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
}
