import assert from "node:assert/strict";
import type { PluginConnectionWord } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { createTextReader, ownedTextRef, pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";
import { shippedPagePack } from "./page-text-packs.js";

export function connectorDefinition(connectorId: string) {
  return registration.find(({ manifest }) => manifest.connection_services?.some(service => service.service_id === connectorId))!;
}

export function connectorText({ manifest, readLocale }: ReturnType<typeof connectorDefinition>) {
  const source = pluginLocaleReader(manifest, readLocale);
  assert.ok(source, manifest.plugin_uuid);
  const pack = source.pack("zh");
  assert.ok(pack, manifest.plugin_uuid);
  const common = shippedPagePack("workbench", "zh");
  const words = createTextReader({ locale: "zh", packs: [common, pack] });
  return (word: PluginConnectionWord): string => {
    if (typeof word === "string") return word;
    const ref = ownedTextRef(word, source.textOwner);
    if ("key" in ref) assert.equal(typeof (ref.owner === common.owner ? common : pack).messages[ref.key], "string", ref.key);
    return words.text(ref);
  };
}
