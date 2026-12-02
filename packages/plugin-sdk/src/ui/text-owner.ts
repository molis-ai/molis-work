import { TEXT_REF_LIMITS, type UiLocalePack, type UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLATFORM_TEXT_OWNER, textPrefixProblem } from "./text-keys.js";
import { uiTextErrors } from "./text-errors.js";

// Whose words a key names (batch 113 W1-c2). One value, `TextOwner`, carries an owner with the first segment its keys take, and every binding,
// checking and finding of keys reads the prefix from it: nothing is recorded in a table, and nothing is overlaid while a check runs. A plugin that
// is running, stopped, not installed or only previewed is read the same way, from the value its caller made from its Manifest.

declare const TEXT_OWNER: unique symbol;

/**
 * An owner of words and the first segment of its keys. Made by `pluginTextOwner` (from a Manifest) and `platformTextOwner` (a platform owner's
 * name); a page or a worker, which has no Manifest, reads back the ones the Host sent (`sentTextOwner`, `projectedTextOwner`).
 */
export interface TextOwner {
  readonly owner: string;
  readonly prefix: string;
  readonly [TEXT_OWNER]: true;
}

const made = (owner: string, prefix: string): TextOwner => Object.freeze({ owner, prefix }) as TextOwner;

const isOwnerName = (owner: unknown): owner is string => typeof owner === "string" && owner !== "" && owner.length <= TEXT_REF_LIMITS.owner;

/**
 * Refuses, with what to pass, a value that is not a `TextOwner` where one is needed (`parseLocalePack`, `ownedTextRef`, `tryOwnedTextRef`): an author
 * without type checks who passes a plugin id, or nothing, learns it here rather than from a property of undefined.
 */
export function assertTextOwner(value: unknown, where: string): asserts value is TextOwner {
  const fields = typeof value === "object" && value !== null ? value as { owner?: unknown; prefix?: unknown } : null;
  if (fields === null || !isOwnerName(fields.owner) || typeof fields.prefix !== "string" || fields.prefix === "") {
    throw new TypeError(`${where} needs a TextOwner, whose words these are: pass pluginTextOwner(manifest) for a plugin's own Manifest, or platformTextOwner(name)`);
  }
}

/** What `pluginTextOwner` reads of a Manifest: an installed one, a package's, or one still being read (its `ui` not checked yet). */
export interface TextOwnerManifest {
  readonly plugin_uuid: string;
  readonly ui?: unknown;
}

const declaredPrefix = (ui: unknown): unknown => {
  const locales = typeof ui === "object" && ui !== null ? (ui as { locales?: unknown }).locales : undefined;
  return typeof locales === "object" && locales !== null ? (locales as { text_prefix?: unknown }).text_prefix : undefined;
};

/**
 * A plugin's words, from its own Manifest: owned by its `plugin_uuid`, keyed by the `ui.locales.text_prefix` it declares. A Manifest that declares
 * `ui.locales` must declare `text_prefix`, and one no key can start with is refused, both by the Manifest's own check. A Manifest that declares
 * no words, or one still being read before that check, is keyed by its UUID itself.
 */
export function pluginTextOwner(manifest: TextOwnerManifest): TextOwner {
  if (!isOwnerName(manifest.plugin_uuid)) throw new TypeError("pluginTextOwner needs the Manifest's plugin_uuid");
  const declared = declaredPrefix(manifest.ui);
  return made(manifest.plugin_uuid, typeof declared === "string" && textPrefixProblem(declared) === null ? declared : manifest.plugin_uuid);
}

/** A sandbox package's words: its contract stands for its Manifest, `pluginId` for `plugin_uuid` and the same `ui.locales`. */
export const contractTextOwner = (contract: { readonly pluginId: string; readonly ui?: unknown }): TextOwner =>
  pluginTextOwner({ plugin_uuid: contract.pluginId, ui: contract.ui });

/** `pluginTextOwner` of a Manifest still being read: `null` while it has no `plugin_uuid` to own words by. */
export const draftTextOwner = (manifest: { readonly plugin_uuid?: unknown; readonly ui?: unknown }): TextOwner | null =>
  typeof manifest.plugin_uuid === "string" && isOwnerName(manifest.plugin_uuid) ? pluginTextOwner(manifest as TextOwnerManifest) : null;

/** One of the platform's own owners of words (`workbench`, `im-ui`, `system.shelf`): its keys start with the last segment of its name. */
export function platformTextOwner(name: string): TextOwner {
  if (!isOwnerName(name)) throw new TypeError("platformTextOwner needs the owner's name");
  return made(name, name.slice(name.lastIndexOf(".") + 1));
}

/** The platform's own words, and the owner every `common.*` key is bound to. */
export const WORKBENCH_TEXT_OWNER: TextOwner = platformTextOwner(PLATFORM_TEXT_OWNER);

/** Owners found by the first segment of a key (`t`): prefix → owner. Two owners of one prefix would answer each other's keys, so building one refuses that. */
export interface TextOwnerIndex {
  readonly prefixes: ReadonlyMap<string, string>;
}

/**
 * Where owners are found by the first segment of a key, two owners of one prefix would answer each other's keys: refuses `owner` when `taken`,
 * the owner that already holds its prefix, is another one.
 */
export function refuseSharedTextPrefix(taken: string | null | undefined, owner: TextOwner): void {
  if (taken !== null && taken !== undefined && taken !== owner.owner) {
    throw uiTextErrors.text_owner_conflict(`${taken} 和 ${owner.owner} 的键都以 ${owner.prefix} 开头，t 分不出是谁的：改其中一个的 ui.locales.text_prefix`);
  }
}

/** The index of the owners in hand. An owner given twice keeps the last value (an upgrade may rename its words). */
export function textOwnerIndex(owners: Iterable<TextOwner>): TextOwnerIndex {
  const byOwner = new Map<string, TextOwner>();
  for (const owner of owners) byOwner.set(owner.owner, owner);
  const prefixes = new Map<string, string>();
  for (const owner of byOwner.values()) {
    refuseSharedTextPrefix(prefixes.get(owner.prefix), owner);
    prefixes.set(owner.prefix, owner.owner);
  }
  return { prefixes };
}

/** A pack as the Host projects it to a page or a worker: the owner's prefix comes from the Host's `TextOwner`, never from the file. */
export const projectedLocalePack = (pack: UiLocalePack, owner: TextOwner): UiProjectedLocalePack => {
  if (pack.owner !== owner.owner) throw new TypeError(`projectedLocalePack: the pack is ${pack.owner}'s, not ${owner.owner}'s`);
  return { ...pack, prefix: owner.prefix };
};

/**
 * Reads back an owner a trusted side made and sent along with the words it holds (a projected pack, a presentation object): `null` when the
 * prefix is not one a key can start with, so nothing of it binds rather than binding as another owner's.
 */
export function sentTextOwner(owner: unknown, prefix: unknown): TextOwner | null {
  return isOwnerName(owner) && textPrefixProblem(prefix) === null ? made(owner, prefix as string) : null;
}

/** A plugin provider's words from its directory entry, which the Plugin Runtime stamped from its Manifest; `null` for any other provider. */
export const providerTextOwner = (provider: { readonly kind: string; readonly plugin_id?: string; readonly text_prefix?: string }): TextOwner | null =>
  provider.kind === "plugin" ? sentTextOwner(provider.plugin_id, provider.text_prefix) : null;

/**
 * The owner of one pack the Host projected (`projectedLocalePack`), for a page or a worker, which has no Manifest of its own to read. A prefix no
 * key can start with is refused: the projection is broken, and no word of it is shown as another owner's.
 */
export function projectedTextOwner({ owner, prefix }: UiProjectedLocalePack): TextOwner {
  const sent = sentTextOwner(owner, prefix);
  if (sent === null) throw uiTextErrors.text_ref_invalid(`宿主下发的语言包 ${String(owner).slice(0, 80)} 的前缀不合规`);
  return sent;
}
