// The component board's words: the Workbench language resource's `catalog` sub-pack, read on demand (`/__ui/catalog*` only), never at production start-up.
import { registerCatalogBoardText } from "@molis-ai/molis-work-design-system/board";
import { activeUiLocale, createTextReader, matchLocale, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiLanguageTag, UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { readWorkbenchSubPacks, WORKBENCH_LANGUAGES, workbenchPlatformText } from "@molis-ai/molis-work-app-workbench/board-parts";

const { owner, textOwner } = workbenchPlatformText;

function readCatalogPacks() {
  const packs = readWorkbenchSubPacks("catalog");
  return { packs, locales: packs.map(pack => pack.locale) };
}

const declaredTag = (tag: UiLanguageTag) => WORKBENCH_LANGUAGES.languages.find(row => row.tag === tag || row.html_lang === tag)?.tag;
let catalog: ReturnType<typeof readCatalogPacks> | undefined;
function catalogPackFor(tag: UiLanguageTag): UiLocalePack {
  const { packs, locales } = catalog ??= readCatalogPacks();
  const matched = declaredTag(tag) ?? tag;
  const source = matchLocale(matched, locales, WORKBENCH_LANGUAGES.default);
  return packs.find(item => item.locale === source)!;
}

const catalogMerged = new Map<string, UiLocalePack>();
/** On-demand component board reader (`/__ui/catalog*` only): merges the catalog sub-pack without touching production startup packs. */
export const catalogBoardText: PluginTextReader = {
  owner, textOwner, default: WORKBENCH_LANGUAGES.default,
  pack(tag) {
    const cached = catalogMerged.get(tag);
    if (cached) return cached;
    const base = workbenchPlatformText.pack(tag), extra = catalogPackFor(tag);
    const merged = base ? { ...base, messages: { ...base.messages, ...extra.messages } } : { ...extra, locale: tag };
    catalogMerged.set(tag, merged);
    return merged;
  },
};

/** Inline page text payload for `/__ui/catalog*` documents so browser live switching resolves `workbench.catalog-board.*` with +0 B production cost. */
export function catalogInlinePageText(tag: UiLanguageTag): { readonly slot: string; readonly producer: string; readonly packs: readonly UiLocalePack[] } {
  const matched = declaredTag(tag) ?? WORKBENCH_LANGUAGES.default;
  const pack = catalogPackFor(matched);
  return { slot: "catalog:workbench", producer: owner, packs: [pack.locale === matched ? pack : { ...pack, locale: matched }] };
}

/** Plain-text catalog reader for standalone specimen renders (such as unit tests outside `/__ui/catalog` HTTP). */
export function catalogBoardSay(tag: UiLanguageTag): (key: string, values?: Readonly<Record<string, string | number>>) => string {
  const matched = declaredTag(tag) ?? WORKBENCH_LANGUAGES.default;
  const set = [...new Set([matched, WORKBENCH_LANGUAGES.default])].flatMap(locale => catalogBoardText.pack(locale) ?? []);
  const reader = createTextReader({ locale: matched, packs: set });
  return (key, values) => {
    const args = values ? textArgs(values) : undefined;
    return reader.text({ owner, key, ...(args?.length ? { args } : {}) });
  };
}

const specimenReaders = new Map<UiLanguageTag, ReturnType<typeof catalogBoardSay>>();
registerCatalogBoardText((key, values) => {
  const tag = activeUiLocale() || WORKBENCH_LANGUAGES.default;
  const pack = catalogPackFor(tag);
  if (!Object.hasOwn(pack.messages, key)) return null;
  const locale = declaredTag(tag) ?? pack.locale;
  let say = specimenReaders.get(locale);
  if (!say) {
    say = catalogBoardSay(locale);
    specimenReaders.set(locale, say);
  }
  return say(key, values);
});
