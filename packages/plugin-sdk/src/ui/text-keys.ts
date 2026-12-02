import { TEXT_REF_LIMITS } from "@molis-ai/molis-work-contracts/platform/ui";
import type { TextOwner } from "./text-owner.js";

/** `owner.area.name`: lower-case segments, 2 to 5 of them. */
export const STABLE_KEY = /^[a-z0-9][a-z0-9-]*(?:\.[a-z][a-z0-9_-]*){1,4}$/u;
/** One key segment, the first: what a `text_prefix` may be. */
const KEY_PREFIX = /^[a-z0-9][a-z0-9-]*$/u;
/** The owner segment shared words use (`common.save`); no Plugin takes it. */
export const SHARED_OWNER = "common";
/** The platform's own owner of words: `common.*` is bound to it, so a shared word has one owner and a reference to it says so. */
export const PLATFORM_TEXT_OWNER = "workbench";
/** A key is at least `<name>.x`, and has to fit `TEXT_REF_LIMITS.key`. */
const LONGEST_KEY_OWNER = TEXT_REF_LIMITS.key - 2;

/** A name an owner of words can have. Internal to the SDK, as the two below are: `ui.ts` exports none of them. */
export const isOwnerName = (owner: unknown): owner is string => typeof owner === "string" && owner !== "" && owner.length <= TEXT_REF_LIMITS.owner;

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

/** Whether a key is one of `owner`'s own words: its first segment is the owner's prefix, or the owner is the platform's and it is `common`. */
export function keyBelongsTo(key: string, { owner, prefix }: TextOwner): boolean {
  const first = key.split(".")[0];
  return first === prefix || (first === SHARED_OWNER && owner === PLATFORM_TEXT_OWNER);
}

/** Why `prefix` cannot start an owner's keys, or `null` when it can. */
export function textPrefixProblem(prefix: unknown): string | null {
  if (typeof prefix !== "string" || prefix.length > LONGEST_KEY_OWNER || !KEY_PREFIX.test(prefix)) {
    return `text_prefix 要以小写字母或数字开头，只含小写字母、数字和连字符，最长 ${LONGEST_KEY_OWNER} 个字符`;
  }
  return prefix === SHARED_OWNER ? `text_prefix 不能是 ${SHARED_OWNER}，它留给通用词` : null;
}

/**
 * Why no key can ever be written for this owner, or `null` when one can. A Manifest only promises that the owner's prefix can start a key,
 * not that it leaves room for the rest of it, so a language pack and a binding both say so here rather than refusing every key one by one.
 */
export function keyOwnerProblem({ owner, prefix }: TextOwner): string | null {
  if (prefix === SHARED_OWNER) return `主人 ${owner.slice(0, 80)} 的键前缀是 ${SHARED_OWNER}，而 ${SHARED_OWNER} 留给通用词；在 ui.locales.text_prefix 写另一个名字`;
  if (prefix.length > LONGEST_KEY_OWNER) return `键前缀长 ${prefix.length} 个字符，超过 ${LONGEST_KEY_OWNER}：键最长 ${TEXT_REF_LIMITS.key} 个字符，写不下；在 ui.locales.text_prefix 写一个短的`;
  if (!STABLE_KEY.test(`${prefix}.x`)) return `主人 ${owner.slice(0, 80)} 的键前缀 ${prefix.slice(0, 40)} 不能当键的第一段：要以小写字母或数字开头，只含小写字母、数字和连字符；在 ui.locales.text_prefix 写一个`;
  return null;
}
