/**
 * The registry of which first key segment each owner's words take (batch 113 W1-c, option H, user 2026-12-01). It holds identity declarations,
 * not language or words: what a word says, and in which language, is still read only from the text context a page or process installs
 * (FSS-69). The rules for a prefix and for recording one are in `text-keys.ts`; this module only keeps the two tables.
 *
 * - Declared: a plugin owner is its `plugin_uuid`; one that writes `ui.locales.text_prefix` (and the same `text_prefix` in each language file)
 *   keys its words with it. Recorded only where a plugin is taken in after its identity was checked (a plugin defined in code, an installation,
 *   an installed package loaded, language files given to a text context): reading a Manifest records nothing, so a package that claims
 *   someone else's UUID cannot rename that plugin's words by being read (S-84).
 * - Checking: the prefix a check in progress reads its own Manifest's words by; empty between checks.
 *
 * Both tables are for showing words only: no permission, ownership or identity decision reads them (S-84). Code in the same realm that could
 * change them could change the text context itself, so keeping them on `globalThis` opens nothing new.
 */
const TABLES_KEY = "molis.work.ui-text-prefixes.v1";

/**
 * The two tables, kept where the text context is (`Symbol.for` on `globalThis`, FSS-69): a plugin bundled with its own copy of the SDK, as a
 * built-in release is, keys its words by the prefix the Host declared for it, not by an empty table of its copy's.
 */
function tables(): { readonly declared: Map<string, string>; readonly checking: Map<string, string> } {
  const slot = Symbol.for(TABLES_KEY);
  const found: unknown = Reflect.get(globalThis, slot);
  if (found !== undefined) return found as { declared: Map<string, string>; checking: Map<string, string> };
  const made = { declared: new Map<string, string>(), checking: new Map<string, string>() };
  Reflect.set(globalThis, slot, made);
  return made;
}

/** The prefix `owner` is being checked or was declared with, if any. */
export const recordedPrefix = (owner: string): string | undefined => tables().checking.get(owner) ?? tables().declared.get(owner);

/** Records an already validated prefix. */
export const recordPrefix = (owner: string, prefix: string): void => { tables().declared.set(owner, prefix); };

/**
 * What a check run under a checking prefix may return: anything but a thenable. The prefix is taken back when `run` returns, so code that
 * went on after an `await` would read the table without it; an async check is refused by its type here and by a throw in `withTextPrefix`.
 */
export type SynchronousResult = { readonly then?: never } | null | undefined | string | number | boolean | bigint | symbol;

/** Runs the synchronous `run` with `owner`'s words keyed by an already validated `prefix`, and restores what was there before. */
export function withCheckingPrefix<T>(owner: string, prefix: string, run: () => T & SynchronousResult): T {
  const { checking } = tables();
  const before = checking.get(owner);
  checking.set(owner, prefix);
  try { return run(); }
  finally {
    if (before === undefined) checking.delete(owner);
    else checking.set(owner, before);
  }
}
