import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { isMainScript } from "./script-paths.mjs";

/**
 * A built page client as a JS module whose default export is the script text. The plugin imports its own page script
 * instead of reading a file beside its build, so its code needs no `node:fs` (109-2, `scripts/gates/plugin-builtin-imports.mjs`),
 * and the script travels in the factory's module graph.
 */
export function clientModuleSource(script) {
  return `export default ${JSON.stringify(script.trim())};\n`;
}

if (isMainScript(import.meta.url)) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output || input === output) throw new Error("Usage: client-module.mjs <built client> <module to write>");
  writeFileSync(output, clientModuleSource(readFileSync(input, "utf8")));
  // Only the module ships, so nothing is left to read beside the build.
  rmSync(input);
}
