import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

/** Load just the component under test in the test's own VM, without reading test bundles on plugin startup. */
export function codingPiece(name: "steps" | "input-receipts"): string {
  const path = fileURLToPath(new URL(`../plugins/native/coding/src/browser/${name}.ts`, import.meta.url));
  const result = buildSync({ entryPoints: [path], bundle: true, write: false, format: "cjs", platform: "browser", minify: true, charset: "utf8" });
  const exported = name === "steps" ? "stepReports" : "inputReceipts";
  return `(() => { const module = { exports: {} };\n${result.outputFiles[0]!.text}\nreturn module.exports.${exported}; })()`;
}
