import { isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SettingsEditor } from "../../settings-editor.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

type Submit = Extract<FrameUp, { type: "setting-submit" }>;
type Saved = Extract<FrameDown, { type: "setting-saved" }>["result"];

/** Only the workbench's script runs in this frame. The shell owns the installation, layer and write route. */
export async function saveSetting(editor: SettingsEditor, message: Submit, scope: FrameScope): Promise<Saved> {
  const { key, value, revision } = message;
  const field = editor.form.rows.find(row => row.key === key)?.field;
  if (field) {
    try {
      const response = await molisWorkRequest<SettingsValues>("/api/settings/plugin-entries/write", {
        body: { ...editor.identity, key, layer: field.layer, expected_revision: revision, change: { set: value }, request_id: crypto.randomUUID() },
        scope,
      });
      const saved = response.values.find(item => item.key === key);
      if (saved?.state === "ok") return { value: saved.value, source: saved.source, revision: saved.layer_revisions?.[field.layer] ?? saved.revision };
    } catch (error) {
      const { callId, recovery } = error as { callId?: string | null; recovery?: unknown };
      return { error: molisWorkRequest.text(error), callId, recovery: isActionRecovery(recovery) ? recovery : undefined };
    }
  }
  return { error: t.text("workbench.settings.plugin-value-unavailable") };
}
