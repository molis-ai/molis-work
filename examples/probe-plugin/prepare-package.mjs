// Give the author CLI the files for the same declarations the app builds into its catalog.
import { mkdirSync, writeFileSync } from "node:fs";
import probe from "./dist/index.js";
import { PROBE_STYLES } from "./dist/styles.js";

function write(path, body) {
  const file = new URL(path, import.meta.url);
  mkdirSync(new URL(".", file), { recursive: true });
  writeFileSync(file, body);
}
write("manifest.json", JSON.stringify(probe.manifest));
for (const method of probe.methods) write(probe.manifest.methods.find(row => row.skill_id === method.skill_id).body, method.body);
for (const [id, body] of Object.entries(probe.prompt_bodies)) write(`prompts/${id}.md`, body);
write("client.css", PROBE_STYLES);
