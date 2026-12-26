import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = fileURLToPath(new URL("./saved-results-plugin/", import.meta.url));
const ID = "b7d0c5a2-3f41-4c86-9a5e-2f6d1c8e7b40";

/** The source of the plugin in `saved-results-plugin/`, as an author's own project with this UUID: its action names and words go by the UUID too. */
export function writeSavedResultsPlugin(directory: string, plugin_id: string = ID): string {
  mkdirSync(directory, { recursive: true });
  cpSync(SOURCE, directory, { recursive: true });
  for (const file of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    writeFileSync(path, readFileSync(path, "utf8").replaceAll(ID, plugin_id));
  }
  return plugin_id;
}
