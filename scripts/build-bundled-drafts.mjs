// The packs the Host's build output carries, all under plugins/content/ (SLIM-09):
// - Packs whose pack-content.json declares `system.default_state`: system Skill packs packed to
//   apps/local-host/dist/system-skills/<plugin_uuid>.json, present in every Home's Skill catalog with no install (用户 2026-11-14 定).
// - All other packs under plugins/content/: ordinary content packages built as
//   apps/local-host/dist/bundled-plugins/<plugin_uuid>.json for the release directory.
import { readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { packBundledContent, packSystemPack, readSystemPackChoice } = await import(join(root, "tooling/plugin-cli/dist/index.js"));
const dist = join(root, "apps/local-host/dist");
const systemOut = join(dist, "system-skills");
const bundledOut = join(dist, "bundled-plugins");

async function pruneStaleEntries(directory, keep) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (!keep.has(entry.name)) {
      await rm(join(directory, entry.name), { recursive: true, force: true });
    }
  }
}

const folders = async source => (await readdir(source, { withFileTypes: true })).filter(item => item.isDirectory())
  .sort((a, b) => a.name.localeCompare(b.name)).map(entry => join(source, entry.name));

const outputs = new Set();
const systemFiles = new Set();
const bundledFiles = new Set();
for (const directory of await folders(join(root, "plugins/content"))) {
  if (await readSystemPackChoice(directory)) {
    const { draft, file } = await packSystemPack(directory, systemOut, outputs);
    systemFiles.add(basename(file));
    process.stdout.write(`system pack: ${draft.manifest.plugin_uuid} -> ${file}\n`);
  } else {
    const { bundle: { payload }, file } = await packBundledContent(directory, bundledOut, outputs);
    bundledFiles.add(basename(file));
    process.stdout.write(`bundled package: ${payload.manifest.plugin_uuid} -> ${file}\n`);
  }
}
await pruneStaleEntries(systemOut, systemFiles);
await pruneStaleEntries(bundledOut, bundledFiles);
