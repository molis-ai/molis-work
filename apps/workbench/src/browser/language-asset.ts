import type { UiLanguageCatalog, UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { parseLocalePack, parseUiLanguageCatalog, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchLanguageAssetTag } from "../language-asset.js";

interface Asset { readonly catalog: UiLanguageCatalog; readonly pack: UiLocalePack }
const assetOf = (page: ParentNode) => page.querySelector<HTMLScriptElement>("script[data-ui-language-resource]")?.getAttribute("src") ?? undefined;
const scriptSource = () => document.currentScript?.getAttribute("src") ?? "";

declare global {
  var molisWorkLanguageAsset: ((asset: Asset) => void) | undefined;
  var molisWorkLanguageCatalog: (() => UiLanguageCatalog) | undefined;
}

/** Installs the language this document was rendered in, from the one resource script the Host selected for it. */
export function installLanguageAssets(install: (asset: Asset) => void): void {
  if (globalThis.molisWorkLanguageAsset) return;
  let installed = false;
  globalThis.molisWorkLanguageAsset = data => {
    const source = scriptSource(), tag = workbenchLanguageAssetTag(source);
    if (installed || assetOf(document) !== source || !tag || !data?.pack || !data.catalog) return;
    const checked = parseUiLanguageCatalog(JSON.stringify(data.catalog), source);
    const pack = parseLocalePack(JSON.stringify(data.pack), { owner: WORKBENCH_TEXT_OWNER, file: source });
    if (!checked.ok || !pack.ok || pack.value.locale !== tag || !checked.value.languages.some(row => row.tag === tag)) return;
    installed = true;
    install({ catalog: checked.value, pack: pack.value });
  };
}
