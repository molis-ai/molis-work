import type { UiLocalePack, UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { listArg, numberArg, format, installUiText, say, sentTextOwner, t, textOwnerIndex, WORKBENCH_TEXT_OWNER, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Whose keys `t` finds in a pack of this realm: the workbench's own words by the platform's owner, any other owner's by the `prefix` the Host
 * projected with it (`UiProjectedLocalePack`). A pack with no prefix the Host vouched for stays out of `t`'s index: its keys read as unavailable,
 * never as another owner's words, and bound references (`say`) still find them.
 */
const packOwner = (pack: UiLocalePack): TextOwner | null => pack.owner === WORKBENCH_TEXT_OWNER.owner ? WORKBENCH_TEXT_OWNER
  : sentTextOwner(pack.owner, (pack as Partial<UiProjectedLocalePack>).prefix);

/**
 * A document answers only from the packs the Host projected into this realm, in the one language it was opened in. `select` adds packs that
 * arrive later (a settings panel or a home's word grants); switching language reloads the document instead.
 */
export function installLanguageText(locale: string, initialPacks: readonly UiLocalePack[], intlLocale?: (tag: string) => string | undefined) {
  let packs = initialPacks;
  let prefixes: ReadonlyMap<string, string> = new Map<string, string>();
  const select = (projection: readonly UiLocalePack[]) => {
    prefixes = textOwnerIndex(projection.flatMap(pack => packOwner(pack) ?? [])).prefixes;
    packs = projection;
  };
  select(initialPacks);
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
  });
  Object.assign(globalThis, { t, say, format, listArg, numberArg });
  return { select };
}
