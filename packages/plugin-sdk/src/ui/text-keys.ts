import { TEXT_REF_LIMITS } from "@molis-ai/molis-work-contracts/platform/ui";
import { uiTextErrors } from "./text-errors.js";

/** `owner.area.name`: lower-case segments, 2 to 5 of them. */
export const STABLE_KEY = /^[a-z0-9][a-z0-9-]*(?:\.[a-z][a-z0-9_-]*){1,4}$/u;
/** The owner segment shared words use (`common.save`); no Plugin takes it. */
export const SHARED_OWNER = "common";
/** The platform's own owner of words: `common.*` is bound to it, so a shared word has one owner and a reference to it says so. */
export const PLATFORM_TEXT_OWNER = "workbench";
/** A key is at least `<name>.x`, and has to fit `TEXT_REF_LIMITS.key`. */
const LONGEST_KEY_OWNER = TEXT_REF_LIMITS.key - 2;

/**
 * The prefixes owners have declared (batch 113 W1-c, user 2026-12-01): a plugin owner is its `plugin_uuid`, and one that writes
 * `ui.locales.text_prefix` in its Manifest, and the same `text_prefix` in each language file, keys its words with that prefix. Recorded when a
 * Manifest is parsed and when a language file is installed or read, in this process; one owner has one prefix.
 */
const DECLARED_PREFIXES = new Map<string, string>();

/** The name a Plugin's keys start with: its declared `text_prefix`, else the last segment of the owner (a bare `plugin_uuid` is its own). */
export const messageOwnerOf = (owner: string): string => DECLARED_PREFIXES.get(owner) ?? owner.slice(owner.lastIndexOf(".") + 1);

/** Why `prefix` cannot start an owner's keys, or `null` when it can. */
export function textPrefixProblem(prefix: unknown): string | null {
  if (typeof prefix !== "string" || prefix.length === 0 || prefix.length > LONGEST_KEY_OWNER || !STABLE_KEY.test(`${prefix}.x`)) {
    return `text_prefix 要以小写字母或数字开头，只含小写字母、数字和连字符，最长 ${LONGEST_KEY_OWNER} 个字符`;
  }
  return prefix === SHARED_OWNER ? `text_prefix 不能是 ${SHARED_OWNER}，它留给通用词` : null;
}

/**
 * Records that `owner`'s keys start with `prefix`. An owner keeps the prefix it first declared: a second, different one is refused (the words
 * of one owner cannot move under another name while they are read). Two owners of one prefix are refused where words are found by prefix
 * (`refuseSharedTextPrefix`).
 */
export function declareTextPrefix(owner: string, prefix: string | undefined): void {
  if (prefix === undefined) return;
  const problem = textPrefixProblem(prefix);
  if (problem !== null) throw uiTextErrors.text_ref_invalid(problem);
  const held = DECLARED_PREFIXES.get(owner);
  if (held !== undefined && held !== prefix) throw uiTextErrors.text_owner_conflict(`${owner.slice(0, 80)} 的键前缀已经是 ${held}，不能再写成 ${prefix}`);
  DECLARED_PREFIXES.set(owner, prefix);
}


/**
 * Why no key can ever be written for this owner, or `null` when one can. A Manifest only promises that the owner's prefix can start a key,
 * not that it leaves room for the rest of it, so a language pack and a binding both say so here rather than refusing every key one by one.
 */
export function keyOwnerProblem(owner: string, prefix: string = messageOwnerOf(owner)): string | null {
  if (prefix === SHARED_OWNER) return `主人 ${owner.slice(0, 80)} 的键前缀是 ${SHARED_OWNER}，而 ${SHARED_OWNER} 留给通用词；在 ui.locales.text_prefix 写另一个名字`;
  if (prefix.length > LONGEST_KEY_OWNER) return `键前缀长 ${prefix.length} 个字符，超过 ${LONGEST_KEY_OWNER}：键最长 ${TEXT_REF_LIMITS.key} 个字符，写不下；在 ui.locales.text_prefix 写一个短的`;
  if (!STABLE_KEY.test(`${prefix}.x`)) return `主人 ${owner.slice(0, 80)} 的键前缀 ${prefix.slice(0, 40)} 不能当键的第一段：要以小写字母或数字开头，只含小写字母、数字和连字符；在 ui.locales.text_prefix 写一个`;
  return null;
}
