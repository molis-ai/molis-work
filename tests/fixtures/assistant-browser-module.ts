import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { createContext, isContext, runInContext, type Context } from "node:vm";

const bundles = new Map<string, string>();

/** Load real exports with just this test's window, language and DOM doubles. */
export function assistantModule(name: string, globals: Context = {}) {
  let code = bundles.get(name);
  if (!code) {
    code = buildSync({
      entryPoints: [fileURLToPath(new URL(`../../apps/workbench/src/browser/assistant/${name}.ts`, import.meta.url))],
      bundle: true, platform: "browser", format: "iife", globalName: "assistantExports", write: false,
    }).outputFiles[0]!.text;
    bundles.set(name, code);
  }
  const context = isContext(globals) ? globals : createContext(globals);
  runInContext(code, context);
  return context.assistantExports;
}
