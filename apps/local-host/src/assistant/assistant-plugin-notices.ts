import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { withAssistantNotices } from "./assistant-connection-notices.js";
import { assistantWords } from "./assistant-saved-text.js";

/** Where a `plugin` notice opens: the plugin settings, whose list shows the same reason on the plugin's row. */
const PLUGIN_SETTINGS = `/projects/${PERSONAL_SPACE_PROJECT_ID}/settings/plugins`;

/**
 * The Assistant's side of a preinstalled plugin the release no longer includes (129-6 ②): one notice for each such plugin and each release
 * that left it out, raised when the Home's install table is reconciled with that release. Its dedupe key is
 * `plugin-withdrawn:<release>:<plugin_id>`, so launching the same release again tells nothing new, and a later release that still leaves it
 * out tells it once more. `plugin` fills the sentence's `{plugin}` slot: the plugin's own name (`name_text` in its words where they can still
 * be read, else the Manifest's `name` it was installed with), for display only. Never throws: a notice the Assistant cannot write leaves the
 * plugin's row in the settings to say it.
 */
export function raisePluginWithdrawnNotices(home: string, release: string, plugins: readonly { readonly plugin_id: string; readonly plugin: string }[]): void {
  if (!plugins.length) return;
  try {
    withAssistantNotices(home, true, store => {
      for (const { plugin_id, plugin } of plugins) {
        store.raiseNotice(LOCAL_PERSON_ACTOR_ID, { kind: "plugin", work_title: plugin, text: assistantWords("workbench.assistant-plugin.withdrawn", { plugin }),
          settings_path: PLUGIN_SETTINGS }, `plugin-withdrawn:${release}:${plugin_id}`);
      }
    });
  } catch (error) {
    hostLog.warn("plugins", "withdrawn_notice_unwritten", error, { count: plugins.length });
  }
}
