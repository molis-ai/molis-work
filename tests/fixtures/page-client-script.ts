import { transformSync } from "esbuild";
import { readFileSync } from "node:fs";

/** Run the built module's actual entry in a test's own VM document, without sharing Node globals across pages. */
export function pageClientScript(plugin: string): string {
  const source = readFileSync(new URL(`../../plugins/native/${plugin}/dist/client.mjs`, import.meta.url), "utf8");
  const { code } = transformSync(source, { format: "cjs", platform: "browser" });
  return `(() => { const module = { exports: {} };\n${code}\nreturn module.exports.default; })()`;
}
