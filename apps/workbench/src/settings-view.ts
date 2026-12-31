import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { SettingLayer, SettingSource } from "@molis-ai/molis-work-contracts/platform/settings";
import type { ModelSettingsModel } from "./settings-models.js";
import type { ConnectorAuthKind, ConnectorConnectionView, ConnectorDirectoryAvailability, ConnectorDirectoryGroupId, ConnectorDirectoryEntry, ConnectorMethodOption, ConnectorSetupLink, ConnectorCardView, ConnectorConnectionStatus, ConnectorUse } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { RuntimeIntegrationDetection, MolisWorkWebServiceDetection } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { WebProjectNavigation, WebSettingsSection } from "./settings-navigation.js";
import type { CallRowView } from "./settings-call-diagnostics.js";
import type { AgentDefinitionSource } from "@molis-ai/molis-work-contracts/services/agent-definitions";

/** The workbench edits settings_entries without loading any code from the field owner. */
export interface SettingsEditor {
  words: readonly import("@molis-ai/molis-work-contracts/platform/ui").UiLocalePack[];
  identity: {
    plugin_id: string;
    scope: "home" | "project";
    project_id: string | null;
    plugin_install_id: string;
    manifest_digest: string;
    installation_generation: string;
  };
  form: {
    title: string;
    sources: Record<SettingSource | "unavailable", string>;
    apply: string;
    saved: string;
    invalid: string;
    rows: Array<{
      key: string;
      title: string;
      hint?: string;
      field?: {
        kind: "string" | "boolean" | "json";
        options?: JsonValue[];
        value: JsonValue;
        layer: SettingLayer;
        revision: string;
        source: SettingSource;
      };
    }>;
  };
}

export type ConnectorSettingsConnection = ConnectorConnectionView & { status?: ConnectorConnectionStatus; project_id?: string; revision?: string; reauth_note?: string };

/** Transient UI words from verified registrations; language previews omit prompt bodies and user content. */
export type AgentDisplayModel = Record<string, { source: AgentDefinitionSource;
  roles: Record<string, { name: string; purpose: string }>;
  prompts: Record<string, { hash: string; title: string; purpose: string; used_by?: string[] }> }>;
export interface WebSettingsProject extends WebProjectNavigation {
  database_path: string;
  created_at: string;
}

export interface WebInstallationDiagnostics {
  home_directory: string;
  installation_state: "ready" | "missing" | "invalid";
  version: string | null;
  release_directory: string | null;
  project_count: number;
  launchers: Array<{
    name: "CLI" | "MCP" | "Web";
    path: string;
    state: "ready" | "missing";
  }>;
}

/**
 * 设置 › 存储占用, in bytes. `null` is a place that could not be read; one with nothing in it is 0. Only the account in use is measured:
 * what other accounts and the team spaces keep on this device (`spaces/`, `teams/`) is in no number here.
 */
export interface WebStorageUse {
  /** The catalog's order, then what is in the recycle bin, which still takes its space. */
  readonly partitions: readonly WebPartitionStorageUse[];
  /**
   * What belongs to no one partition or cannot be told apart: the Home's own libraries, search and work records, installed packages, the bodies
   * of Feed's evidence, an attachment several plugins or partitions keep together, and what is still being written, copied or deleted.
   */
  readonly shared: number | null;
}

export interface WebPartitionStorageUse {
  readonly partition_id: string;
  readonly title: string;
  readonly personal: boolean;
  readonly recycled: boolean;
  /** Every plugin with something here, also one that is off or was removed and left its data. */
  readonly plugins: readonly WebPluginStorageUse[];
  /** The platform's own part: the main library, the platform's files, the 成果库's originals and, in the personal space, what the Assistant was given. */
  readonly platform: number | null;
  /** The person's own files in the partition's default output folder. */
  readonly outputs: number | null;
}

export interface WebPluginStorageUse {
  readonly plugin_id: string;
  /** `null` when nothing left on this device says the plugin's name. */
  readonly title: string | null;
  /** Its library. */
  readonly data: number | null;
  /** Its own files and what the person attached in its conversations. */
  readonly files: number | null;
  /** Its fixed versions. A published one counts where its original is, never in the projects that reference it. */
  readonly fixed: number;
}

/** One periodic task of the Host (W4-09): its Chinese title, how often it runs and how its last run went. */
export interface WebPeriodicTask {
  readonly id: string;
  readonly title: string;
  readonly owner: string;
  readonly interval_ms: number;
  readonly runs: number;
  readonly running: boolean;
  readonly last_finished_at: string | null;
  readonly last_error: string | null;
}

/** Settings section discovered dynamically from a running plugin's runtime Manifest (`ui.views[slot="settings"]` or `settings_entries`). */
export interface DynamicPluginSettingsNavItem {
  readonly kind?: "entries" | "view";
  readonly section_id: string;
  readonly plugin_id: string;
  readonly label: string;
  readonly icon?: import("@molis-ai/molis-work-plugin-sdk/ui").PluginIconName;
  readonly order?: number;
  readonly address?: { readonly query: string; readonly hash: string };
  readonly installation_generation?: string;
  readonly manifest_digest?: string;
}

type SettingsFrame = {
  surface: import("./declared-stages.js").FrameSurface & { mount: import("@molis-ai/molis-work-contracts/platform/ui").UiClientMount };
} & ({ source: import("./declared-stages.js").FramePageSource }
  | { platform: Omit<import("@molis-ai/molis-work-contracts/platform/ui").SettingsPageModel, "primitives"> });

export type SettingsNotice = { plugin_id: string; label: string } & (
  | { state: "enable"; project_id: string; revision: string }
  | { state: "blocked" | "failed" | "disabled"; code?: string | null }
);

export interface JudgmentSettingsView {
  readonly status: import("@molis-ai/molis-work-contracts/modules/functions").JudgmentModelStatus;
  readonly options: readonly import("@molis-ai/molis-work-contracts/modules/functions").JudgmentModelOption[];
  /** What saving a TypeSafe key here writes; null once it is connected. */
  readonly typesafe: { readonly provider_id: string; readonly display_name: string; readonly base_url: string; readonly models: readonly unknown[]; readonly model_id: string; readonly updated_at: string | null } | null;
  readonly namesakes: readonly { readonly function_key: string; readonly name: string; readonly own_id: string; readonly choice: "undecided" | "declared" | "own" }[];
}

export interface MolisWorkSettingsView {
  /** The workbench owns navigation and scripts when it fetches a settings panel. */
  panel_only?: boolean;
  agent_display_model?: AgentDisplayModel;
  section: WebSettingsSection | string;
  capabilities?: import("./settings-capability-library.js").CapabilitiesView;
  characters?: Omit<import("./characters/ui.js").CharactersUiModel, "primitives">;
  settings_frame?: SettingsFrame;
  settings_notice?: SettingsNotice;
  /** The project whose checks and hooks stand on this plugin's page (`settings_checks`), by its route prefix. */
  settings_checks?: { readonly prefix: string; /** The folder to begin with and the check to open, where the address names them. */ readonly folder?: string; readonly open?: string };
  /** Settings views and forms declared by installed plugins. */
  dynamic_plugin_settings?: readonly DynamicPluginSettingsNavItem[];
  model_settings?: Omit<ModelSettingsModel, "primitives">;
  context_project?: WebProjectNavigation | null;
  show_project_approval_rules?: boolean;
  /** 评测: the reply the page opens to make a question of, as `project:work:run` (63-2b). */
  evaluation_draft?: string;
  /** Display labels for the local usage panel, never model keys, prompt bodies or project paths. */
  usage_names?: Partial<Record<"plugin" | "mcp" | "role" | "prompt" | "skill", readonly (readonly [string, string])[]>>;
  /** 评测: the text models a round can use, the Assistant's own first. */
  /** The text models a round can be done with; `default`: the one the Assistant uses when none is named. */
  evaluation_models?: readonly { readonly provider_id: string; readonly provider_name: string; readonly model_id: string; readonly default?: boolean }[];
  /** 通知: every kind that can reach the person, the levels they chose and their quiet times. */
  notifications?: import("@molis-ai/molis-work-contracts/services/notifications").NotificationSettings;
  /** Project plugins enabled for the settings context. */
  enabled_plugins?: readonly string[];
  /** The plugins this Home and the context project run, then the market's; a page that points at a plugin finds it here. */
  plugin_directory?: import("./plugin-directory.js").PluginDirectory;
  /** The plugins the settings context shows, as the Host works it out (W5-02 B1); their settings pages are listed. */
  shown_plugins?: readonly string[];
  runtimes: RuntimeIntegrationDetection[];
  mcp_access?: import("./settings-runtimes.js").McpAccessModel;
  connectors?: readonly ConnectorSettingsCardView[];
  connector_connections?: readonly ConnectorSettingsConnection[];
  local_connections?: boolean;
  connector_setup?: import("./settings-connector-guide.js").ConnectorSetupView | null;
  /** 设置 › 网页搜索: the sources and the one default (§13.7 ②B); absent when the Home's connections cannot be read. */
  web_search?: import("@molis-ai/molis-work-contracts/services/web-search").WebSearchSettingsView;
  /**
   * 服务连接 › 插件用的账号: the installation slots of the Home's plugins and the context project's, with the account bound to each (BL-350).
   * `tenant`: a service on each tenant's own origin (BL-595), which sends nothing without an account whose site is pinned.
   */
  plugin_slots?: ReadonlyArray<{ install_id: string; plugin_id: string; plugin_name: string; slot_id: string; service_id: string; reason: string; connection_id: string | null; tenant: boolean }>;
  can_create_project?: boolean;
  team_projects?: { pluginCount: number; teamId: string; role: string; grants: readonly import("@molis-ai/molis-work-contracts/platform/storage").TeamProjectAccess[]; readOnly: boolean };
  projects: WebSettingsProject[];
  web_service?: MolisWorkWebServiceDetection;
  diagnostics: WebInstallationDiagnostics;
  /** 设置 › 更新: whether there is a version to go back to, and the hold after going back (U3 §5). */
  /** 设置 › 诊断: what this server does on a timer, from its one registry of periodic tasks. */
  periodic_tasks?: readonly WebPeriodicTask[];
  /** 设置 › 诊断: what was typed into the lookup by 诊断编号, the fewest characters it takes, and the rows it found (none when the text is too short to look for). */
  call_query?: { text: string; min_length: number; matches?: readonly CallRowView[] };
  /** 设置 › 诊断: with no id asked for, the newest calls of any project that failed or were turned away. */
  recent_calls?: readonly CallRowView[];
}

export interface ConnectorSettingsCardView extends Pick<ConnectorDirectoryEntry, "ui_kind" | "category"> {
  mark_uri?: string;
  readonly generation?: string;
  source_available?: boolean;
  connector_id: string;
  title: string;
  availability: ConnectorDirectoryAvailability;
  auth_kind: ConnectorAuthKind;
  group_id: ConnectorDirectoryGroupId;
  summary: string;
  capabilities?: readonly { label: string; fulfillment: "live" | "unfulfilled" }[];
  unavailable_reason?: string;
  readonly outbound_note?: string;
  readonly token_label?: string;
  readonly token_placeholder?: string;
  readonly auth_help?: string;
  readonly setup_links?: readonly ConnectorSetupLink[];
  readonly method_options?: readonly ConnectorMethodOption[];
  readonly does?: ConnectorDirectoryEntry["does"];
  /** What the service's declaration says its card shows or asks beyond the shared shape. */
  readonly card?: ConnectorCardView;
  /** The plugin that declared the card (its id and the name its Manifest gives it); null when the platform declares the service. */
  readonly declared_by?: { readonly plugin_id: string; readonly title: string } | null;
  /** What the service can be used for, read from its declarations (§13.7 ①B); absent for a service that declares no use. */
  readonly uses?: readonly ConnectorUse[];
}

export const AUTHORIZATION_OWNER_WORD = {
  "work-delegation": "workbench.authorization.work-delegation",
  "desktop-app": "workbench.authorization.desktop-app",
  command: "workbench.authorization.command",
  browser: "workbench.authorization.browser",
  "mcp-client": "workbench.authorization.mcp-client",
  "assistant-policy": "workbench.authorization.assistant-policy",
  "uninstalled-plugin": "workbench.authorization.uninstalled-plugin",
  "unsandboxed-commands": "workbench.authorization.unsandboxed-commands",
  "voice-transcription": "workbench.authorization.voice-transcription",
  "unattended-work": "workbench.authorization.unattended-work",
  "plugin-handover": "workbench.authorization.plugin-handover",
  "trial-renewal": "workbench.authorization.trial-renewal",
} as const;
