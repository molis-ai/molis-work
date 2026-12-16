import type { PluginRetainedKind, PluginRetainedReason } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
/** What each kind of thing an uninstall left behind is called, and why it was left (BL-915): typed over the contract's unions so a new kind or reason
 * cannot ship without its words; the page program reads these maps. */
export function retainedWords(readText: (key: string) => string) {
  const kinds = {
    owner_files: readText("workbench.settings-plugins.files-saved"),
    network_credential: readText("workbench.settings-plugins.network-credentials-used"),
    declared_rule: readText("workbench.settings-plugins.judgment-rules-brought"),
    image_slot: readText("workbench.settings-plugins.image-slots-bound"),
  } as const satisfies Record<PluginRetainedKind, string>;
  const reasons = {
    ownership_unverified: readText("workbench.settings-plugins.couldn-t-confirm-plugin-s-so-left"),
    other_holder: readText("workbench.settings-plugins.same-plugin-elsewhere-another-project-personal-space"),
    inventory_unavailable: readText("workbench.settings-plugins.some-data-couldn-t-read-check-whether"),
  } as const satisfies Record<PluginRetainedReason, string>;
  return { kinds, reasons };
}
