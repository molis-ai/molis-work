// Workers read only the language files packed with the plugin.
import { globSync, readFileSync, writeFileSync } from "node:fs";

const files = {};
for (const path of globSync(["locales/*.json", "providers/*/locales/*.json"]).sort()) {
  files[path.replaceAll("\\", "/")] = readFileSync(path, "utf8");
}
writeFileSync("dist/locale-files.js", `export const localeFiles = ${JSON.stringify(files)};\n`);
