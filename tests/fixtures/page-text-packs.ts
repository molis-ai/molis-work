import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { createTextReader, installTextForTest, parseLocalePack, projectedLocalePack, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedTextOwner } from "./shipped-language-file.js";
import type { TextArgs, UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";

const ROOT = new URL("../../", import.meta.url);
const cache = new Map<string, UiProjectedLocalePack>();
/** Framed surfaces a platform package owns (47-1 C: the plugin studio; 44B: Shelf in its Module), whose packs sit in that package. */
const PLATFORM_SURFACE_DIRS: Record<string, string> = { "plugin-builder": "horizontal/plugin-studio/locales/", shelf: "modules/shelf/locales/" };

/**
 * Real packs for source-level tests that cannot also load the built Workbench and its plugin registry, as the Host projects them to a page:
 * `prefix` is the first segment of the owner's keys, from its Manifest (or a platform owner's own name) as the Host reads it, and every key
 * of the file is checked against it.
 */
export function shippedPagePack(prefix: string, locale: string): UiProjectedLocalePack {
  const key = prefix + "/" + locale;
  const found = cache.get(key);
  if (found) return found;
  const dir = prefix === "workbench" ? "apps/workbench/resources/locales/"
    : PLATFORM_SURFACE_DIRS[prefix] ?? "plugins/native/" + prefix + "/locales/";
  const path = dir + locale + ".json", source = readFileSync(new URL(path, ROOT), "utf8");
  const owner = shippedTextOwner((JSON.parse(source) as { owner: string }).owner, fileURLToPath(new URL(path, ROOT)));
  assert.equal(owner.prefix, prefix, path);
  const checked = parseLocalePack(source, { file: path, owner });
  assert.ok(checked.ok, path);
  assert.equal(checked.value.locale, locale);
  const projected = projectedLocalePack(checked.value, owner);
  cache.set(key, projected);
  return projected;
}

export const chinesePagePacks = (...plugins: string[]) => ["workbench", ...plugins].map(prefix => shippedPagePack(prefix, "zh"));

export function pageTextForPacks(locale: string, packs: readonly UiProjectedLocalePack[]) {
  const read = createTextReader({ locale, packs });
  return (key: string, args?: TextArgs) => {
    const prefix = key.split(".")[0];
    const owner = prefix === "common" ? "workbench" : packs.find(pack => pack.prefix === prefix)?.owner ?? "workbench";
    return read.text({ owner, key, ...(args ? { args: textArgs(args) } : {}) });
  };
}

export function withPagePacks<T>(locale: string, packs: readonly UiProjectedLocalePack[], render: () => T): T {
  const restore = installTextForTest({ locale, packs });
  try { return render(); } finally { restore(); }
}

let browserText: string | undefined;
function browserTextScript(): string {
  browserText ??= buildSync({ stdin: { contents: `
    import { createTextReader, textArgs, installTextForTest, t, say, format, listArg, numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
    globalThis.fixtureTextReader = options => {
      const reader = createTextReader(options);
      return (key, args) => {
        const prefix = key.split(".")[0];
        const owner = prefix === "common" ? "workbench" : options.packs.find(pack => pack.prefix === prefix)?.owner ?? "workbench";
        return reader.text({ owner, key, ...(args ? { args: textArgs(args) } : {}) });
      };
    };
    globalThis.fixturePageText = options => {
      globalThis.restoreFixtureWords?.();
      globalThis.restoreFixtureWords = installTextForTest(options);
      Object.assign(globalThis, { t, say, format, listArg, numberArg });
      document.documentElement.lang = options.locale;
    };`, resolveDir: fileURLToPath(ROOT) }, bundle: true, format: "iife", platform: "browser", write: false, logLevel: "silent" }).outputFiles[0]!.text;
  return browserText;
}
export function pageTextScriptForPacks(locale: string, packs: readonly UiProjectedLocalePack[]): string {
  return browserTextScript() + "\nfixturePageText(" + JSON.stringify({ locale, packs }).replaceAll("<", "\\u003c") + ");";
}
/** A fake browser uses the real SDK globals in its own realm, so it can coexist with a Host provider. */
export function installPageClientText(locale: string, packs: readonly UiProjectedLocalePack[]): () => void {
  const context = { document: { documentElement: {} } };
  const words = runInNewContext(pageTextScriptForPacks(locale, packs) + "\n({ t, say, format, listArg })", context) as
    Pick<typeof import("@molis-ai/molis-work-plugin-sdk/ui"), "t" | "say" | "format" | "listArg">;
  const saved = (["t", "say", "format", "listArg"] as const).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, words);
  return () => {
    for (const [key, prior] of saved) {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

export function pageTextReaderScriptForPacks(locale: string, packs: readonly UiProjectedLocalePack[]): string {
  return browserTextScript() + "\nglobalThis.isolatedEditorText = fixtureTextReader(" + JSON.stringify({ locale, packs }).replaceAll("<", "\\u003c") + ");";
}
