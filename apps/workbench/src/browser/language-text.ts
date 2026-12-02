import type { UiLocalePack, UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { createTextReader, format, installUiText, say, sentTextOwner, t, textOwnerIndex, WORKBENCH_TEXT_OWNER, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createProducedLog, mergeLocaleText } from "./locale-switch.js";

declare global {
  var molisWorkRetitleRegion: ((root: ParentNode, before: string, after: string) => void) | undefined;
}

/**
 * Whose keys `t` finds in a pack of this realm: the workbench's own words by the platform's owner, any other owner's by the `prefix` the Host
 * projected with it (`UiProjectedLocalePack`). A pack with no prefix the Host vouched for stays out of `t`'s index: its keys read as unavailable,
 * never as another owner's words, and bound references (`say`) still find them.
 */
const packOwner = (pack: UiLocalePack): TextOwner | null => pack.owner === WORKBENCH_TEXT_OWNER.owner ? WORKBENCH_TEXT_OWNER
  : sentTextOwner(pack.owner, (pack as Partial<UiProjectedLocalePack>).prefix);

/** A document answers only from the packs the Host projected into this realm. Switching the projection does not replace the SDK tools. */
export function installLanguageText(initial: string, initialPacks: readonly UiLocalePack[], initialIntl?: (tag: string) => string | undefined) {
  const produced = createProducedLog();
  let locale = initial, packs = initialPacks, intlLocale = initialIntl;
  let prefixes: ReadonlyMap<string, string> = new Map<string, string>();
  const select = (next: string, projection: readonly UiLocalePack[], intl?: typeof initialIntl) => {
    const owners = textOwnerIndex(projection.flatMap(pack => packOwner(pack) ?? [])).prefixes;
    locale = next; packs = projection; prefixes = owners; intlLocale = intl;
  };
  select(initial, initialPacks, initialIntl);
  installUiText({
    locale: () => locale,
    intlLocale: tag => intlLocale?.(tag),
    noContext: () => "default",
    ownerOfPrefix: prefix => prefixes.get(prefix) ?? null,
    message(owner, key, tag) {
      const words = packs.find(pack => pack.owner === owner && pack.locale === tag)?.messages;
      return words && Object.hasOwn(words, key) ? words[key]! : null;
    },
    defaultLocale: owner => packs.find(pack => pack.owner === owner)?.locale ?? null,
    produced: produced.record,
  });
  Object.assign(globalThis, { t, say, format });
  globalThis.molisWorkRetitleRegion = (root, before, after) => {
    const region = (html: string) => new DOMParser().parseFromString(html, "text/html").body;
    const reader = createTextReader({ packs, locale, intlLocale });
    mergeLocaleText({ root, old: region(before), next: region(after), produced, retext: ref => reader.text(ref) });
  };
  return { select, produced, locale: () => locale };
}
