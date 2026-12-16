import type { UiLanguageCatalog, UiLocalePack, UiMessage } from "@molis-ai/molis-work-contracts/platform/ui";

interface EncodedPack {
  catalog: UiLanguageCatalog;
  pack: Omit<UiLocalePack, "messages">;
  strings: string[];
  fragments: Record<string, string>;
  groups: [string, string, (UiMessage | number)[]][];
}

export function installPack({ catalog, pack, strings, fragments, groups }: EncodedPack) {
  const messages: Record<string, UiMessage> = Object.create(null);
  for (const [prefix, suffixes, values] of groups) {
    const keys = suffixes.split("|");
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index].replace(/[^a-z0-9_.-]/g, (marker) => fragments[marker]);
      const value = values[index];
      messages[prefix + key] = typeof value === "number" ? strings[value] : value;
    }
  }
  globalThis.molisWorkLanguageAsset!({ catalog, pack: { ...pack, messages } });
}
