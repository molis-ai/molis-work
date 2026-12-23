import { PAGE_REGISTRATIONS } from "./shipped-registrations.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HOST_FRAMED_SURFACES, type WebLocale } from "@molis-ai/molis-work-app-workbench";
import { inspectLocaleSet } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PromptDeclaration, PromptPlaceText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { pageTextForPacks, pageTextReaderScriptForPacks, pageTextScriptForPacks, shippedPagePack, withPagePacks } from "./page-text-packs.js";

const builtins = new Map([...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES].map(entry => [entry.manifest.ui.locales?.text_prefix, entry.manifest]));
const SUPPORTED_LOCALES: readonly string[] = (
  JSON.parse(readFileSync(new URL("../../apps/workbench/resources/languages.json", import.meta.url), "utf8")) as {
    languages: ReadonlyArray<{ tag: string }>;
  }
).languages.map(entry => entry.tag);

/** The actual built-in locale file; nothing projects a word from an unrelated owner's dictionary. */
export function pagePack(owner: string, locale: string): UiProjectedLocalePack {
  const pack = shippedPagePack(owner, locale);
  assert.equal(pack.owner, owner === "workbench" ? owner : pluginIdOf(owner));
  return pack;
}

export const pluginIdOf = (prefix: string): string => builtins.get(prefix)!.plugin_uuid;

function ownedPacks(locale: string, plugins: readonly string[]) {
  return ["workbench", ...plugins].flatMap(owner => {
    const fallback = owner === "workbench" ? "zh" : builtins.get(owner)?.ui.locales?.default;
    assert.ok(fallback, owner);
    return [pagePack(owner, fallback), ...(locale === fallback ? [] : [pagePack(owner, locale)])];
  });
}

export function pageText(locale: WebLocale, ...plugins: string[]) {
  return pageTextForPacks(locale, ownedPacks(locale, plugins));
}

export function withPageText<T>(locale: WebLocale, plugins: readonly string[], render: () => T): T {
  return withPagePacks(locale, ownedPacks(locale, plugins), render);
}

export function pageTextScript(locale: WebLocale, ...plugins: string[]): string {
  return pageTextScriptForPacks(locale, ownedPacks(locale, plugins));
}
export function pageTextReaderScript(locale: WebLocale, ...plugins: string[]): string {
  return pageTextReaderScriptForPacks(locale, ownedPacks(locale, plugins));
}

/** The translation keys requested by the declared prompts: titles, purposes and places, including their localized arguments. */
export function promptPlaceKeys(prompts: readonly PromptDeclaration[]): string[] {
  const keys: string[] = [];
  for (const prompt of prompts) {
    for (const place of [prompt.title, ...(prompt.purpose ? [prompt.purpose] : []), ...prompt.used_by ?? []] as readonly PromptPlaceText[]) {
      if (!("key" in place)) continue;
      keys.push(place.key);
      for (const arg of place.args ?? []) {
        if (arg.kind === "ref" && "key" in arg.ref) keys.push(arg.ref.key);
      }
    }
  }
  return keys;
}

/** The shipped packs cover the checked keys across every supported locale and share parameters and plural shapes. */
export function assertPageWords(owner: string, keys: Iterable<string>): void {
  const fallback = owner === "workbench" ? "zh" : builtins.get(owner)?.ui.locales?.default;
  assert.ok(fallback, owner);
  const locales = [fallback, ...SUPPORTED_LOCALES.filter(locale => locale !== fallback)];
  const packs = locales.map(locale => pagePack(owner, locale));
  assert.deepEqual(inspectLocaleSet(packs, { default: fallback }), [], owner);
  const commonPacks = SUPPORTED_LOCALES.map(locale => pagePack("workbench", locale));
  for (const key of new Set(keys)) {
    const exact = key.startsWith("common.") ? commonPacks : packs;
    assert.ok(exact.every(pack => Object.hasOwn(pack.messages, key)), `${owner}: ${key} is in all language files (${locales.join(", ")})`);
  }
}
