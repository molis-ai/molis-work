#!/usr/bin/env node
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { isMainScript } from "../script-paths.mjs";

// Health checks run before the workspace build. Load the same checker and SDK directly from source.
const root = fileURLToPath(new URL("../../", import.meta.url));
const bundle = buildSync({
  absWorkingDir: root, entryPoints: ["tooling/translation-check/src/index.ts"],
  alias: {
    "@molis-ai/molis-work-plugin-sdk/ui": "./packages/plugin-sdk/src/ui.ts",
    "@molis-ai/molis-work-plugin-sdk": "./packages/plugin-sdk/src/index.ts",
    "@molis-ai/molis-work-contracts": "./packages/contracts/src",
    typescript: import.meta.resolve("typescript"),
  },
  external: ["file:*"], bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent",
});
export const { checkPluginTranslations, scanFile, scanTree, summarise, isProductSource, repositoryProblems } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

export function workingTreeSnapshot(root) {
  const files = execFileSync("git", ["-c", "core.quotepath=off", "ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 }).split("\0").filter(Boolean);
  return { files, read: (file) => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } } };
}

export function main(argv) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const flags = new Set();
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === "--root") root = path.resolve(argv[++index]);
    else if (["--missing", "--dead", "--calls", "--json"].includes(argv[index])) flags.add(argv[index]);
    else { process.stderr.write(`unknown translation gate option: ${argv[index]}\n`); return 2; }
  }
  const scan = scanTree(workingTreeSnapshot(root));
  const result = summarise(scan);
  if (flags.has("--json")) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else {
    process.stdout.write(`${result.keys} stable words, ${result.packs} locale files, ${result.errors.length} translation problems\n`
      + `  ${result.calls} resolved calls, ${result.dynamicCalls} dynamic calls, ${result.deadKeys} unreferenced keys\n`);
    if (flags.has("--missing")) for (const issue of repositoryProblems(scan)) process.stdout.write(issue + "\n");
    if (flags.has("--calls")) for (const call of scan.calls) process.stdout.write(`${call.file}:${call.line} ${call.key}\n`);
    if (flags.has("--dead")) for (const key of scan.dead) process.stdout.write(`unreferenced: ${key}\n`);
  }
  return repositoryProblems(scan).length ? 1 : 0;
}
if (isMainScript(import.meta.url)) process.exitCode = main(process.argv.slice(2));
