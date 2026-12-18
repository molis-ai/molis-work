import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { SettingLayer, SettingSource } from "@molis-ai/molis-work-contracts/platform/settings";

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
