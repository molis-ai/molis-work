import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

/** Load just the component under test in the test's own VM, without reading test bundles on plugin startup. */
export function codingModule(name: string): string {
  const path = fileURLToPath(new URL(`../plugins/native/coding/src/browser/${name}.ts`, import.meta.url));
  const result = buildSync({ entryPoints: [path], bundle: true, write: false, format: "cjs", platform: "browser", minify: true, charset: "utf8" });
  return `(() => { const module = { exports: {} };\n${result.outputFiles[0]!.text}\nreturn module.exports; })()`;
}

export const codingPiece = (name: "steps" | "input-receipts"): string => `${codingModule(name)}.${name === "steps" ? "stepReports" : "inputReceipts"}`;
