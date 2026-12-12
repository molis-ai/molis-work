import type { PluginPrivateStorage } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SettingLayers } from "@molis-ai/molis-work-contracts/platform/settings";
import { bindSettingsHandlers, defineErrorCodes, type SettingsWriteReceipt } from "@molis-ai/molis-work-plugin-sdk";
import { settings } from "./actions.js";
import { probeManifest } from "./manifest.js";

/** One notebook setting. Commit the two layers and the SDK's write receipts together. */
export function notebookSettings(storage: PluginPrivateStorage, installId: string) {
  const load = (): { layers: SettingLayers; revision: number; receipts: SettingsWriteReceipt[] } =>
    JSON.parse(storage.get("notebook") ?? "null") ?? { layers: { provider_default: "Notes" }, revision: 0, receipts: [] };
  const snapshot = (state: ReturnType<typeof load>) =>
    ({ key: "notebook", state: "ok" as const, layers: { ...state.layers }, revision: String(state.revision) });
  return bindSettingsHandlers(settings, probeManifest.settings_entries!, {
    owner_id: installId, errors: defineErrorCodes("probe", { setting_conflict: "conflict", setting_invalid: "invalid" }),
    read: () => [snapshot(load())],
    transaction(_scope, run) {
      const state = load();
      const result = run({
        readCurrent: () => snapshot(state),
        readReceipt: ({ request_id, layer }) => state.receipts.find(({ request }) => request.request_id === request_id && request.layer === layer),
        saveReceipt: (_, receipt) => { state.receipts.push(receipt); },
        writeChange({ layer, change }) {
          if ("set" in change) state.layers[layer] = change.set;
          else delete state.layers[layer];
          state.revision++;
        },
      });
      storage.set("notebook", JSON.stringify(state));
      return result;
    },
  });
}
