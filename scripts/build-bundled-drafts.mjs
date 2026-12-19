// The packs the Host's build output carries, all under plugins/content/ (SLIM-09):
// - Packs whose pack-content.json declares `system.default_state`: system Skill packs packed to
//   apps/local-host/dist/system-skills/<plugin_uuid>.json, present in every Home's Skill catalog with no install (用户 2026-11-14 定).
// - All other packs under plugins/content/: ordinary content packages built as
//   apps/local-host/dist/bundled-plugins/<plugin_uuid>.json for the release directory.
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtempDisposable, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { assertPluginPackagePath } from "@molis-ai/molis-work-plugin-runtime";
import { stripSkillFrontmatter } from "@molis-ai/molis-work-plugin-sdk";

const root = fileURLToPath(new URL("..", import.meta.url));
const { BUNDLED_PACK_OPTIONS_FILE, packBundledContent, packSystemPack, readSystemPackChoice } = await import(join(root, "tooling/plugin-cli/dist/index.js"));
const dist = join(root, "apps/local-host/dist");
const systemOut = join(dist, "system-skills");
const bundledOut = join(dist, "bundled-plugins");

async function stageSystemPack(directory, sources, stage) {
  for (const entry of [BUNDLED_PACK_OPTIONS_FILE, "locales"]) {
    await cp(join(directory, entry), join(stage, entry), { recursive: true });
  }
  await mkdir(join(stage, "skills"));
  const entries = JSON.parse(await readFile(sources, "utf8"));
  const skillOf = new Map(entries.map(entry => [normalize(entry.source), entry.name]));
  for (const { source, ...fields } of entries) {
    assertPluginPackagePath(source);
    assertPluginPackagePath(fields.name);
    const folder = join(stage, "skills", fields.name);
    const header = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n");
    // A chapter can keep its maintainer appendix in the same source without sending it to the assistant.
    const chapter = stripSkillFrontmatter(await readFile(join(root, source), "utf8"));
    const end = chapter.indexOf("<!-- end-public-skill -->");
    const body = shippedLinks(end < 0 ? chapter : chapter.slice(0, end).trimEnd() + "\n", source, skillOf);
    await mkdir(folder);
    await writeFile(join(folder, "SKILL.md"), `---\n${header}\n---\n\n${body}`);
  }
}

/**
 * The pack ships without the repository: a link to another source of the pack names that Skill, a link to any other repository file
 * keeps only its words. Web links and in-page anchors stay as written.
 */
function shippedLinks(body, source, skillOf) {
  return body.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (link, words, target) => {
    if (/^(?:[a-z]+:|#)/i.test(target)) return link;
    const skill = skillOf.get(normalize(join(dirname(source), target.split("#")[0])));
    return skill ? `${words} (Skill \`${skill}\`)` : words;
  });
}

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
await mkdir(dist, { recursive: true });
for (const directory of await folders(join(root, "plugins/content"))) {
  if (await readSystemPackChoice(directory)) {
    const sources = join(directory, "skill-sources.json");
    await using stage = existsSync(sources) ? await mkdtempDisposable(join(dist, ".system-pack-")) : undefined;
    if (stage) await stageSystemPack(directory, sources, stage.path);
    const { draft, file } = await packSystemPack(stage?.path ?? directory, systemOut, outputs);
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
