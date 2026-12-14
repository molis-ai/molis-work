import { pathToFileURL } from "node:url";
import { readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { BUNDLED_PACK_OPTIONS_FILE, packBundledContent, readSystemPackChoice } from "@molis-ai/molis-work-plugin-cli";

export async function packBundledReleasePackages(root, destination) {
  const content = resolve(root, "plugins", "content");
  const directories = (await readdir(content, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => resolve(content, entry.name))
    .sort();
  const sources = [];
  for (const directory of directories) {
    const definition = await stat(resolve(directory, BUNDLED_PACK_OPTIONS_FILE), { throwIfNoEntry: false });
    if (definition?.isFile() && !await readSystemPackChoice(directory)) sources.push(directory);
  }
  if (!sources.length) return undefined;

  const outputs = new Set();
  for (const source of sources) await packBundledContent(source, destination, outputs);
  return destination;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [root, output] = process.argv.slice(2);
  if (!root || !output) throw new Error("Usage: pack-bundled.mjs <product-root> <output-directory>");
  const packed = await packBundledReleasePackages(root, output);
  if (packed) process.stdout.write(packed + "\n");
}
