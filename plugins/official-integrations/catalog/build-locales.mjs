// Workers read only the language files packed with the plugin. Each owner of words gets its own export (paths relative to its folder,
// `locales/<lang>.json`), so a plugin's bundle carries only the words its code reads: the package's own, and its service's.
import { globSync, readFileSync, writeFileSync } from "node:fs";

const files = pattern => Object.fromEntries(globSync(pattern).map(path => path.replaceAll("\\", "/")).sort()
  .map(path => [path.slice(path.lastIndexOf("locales/")), readFileSync(path, "utf8")]));
const name = service => `${service.replace(/-([a-z])/gu, (_, letter) => letter.toUpperCase())}Locales`;
const services = [...new Set(globSync("providers/*/locales/*.json").map(path => path.replaceAll("\\", "/").split("/")[1]))].sort();

writeFileSync("dist/locale-files.js", [
  `export const catalogLocales = ${JSON.stringify(files("locales/*.json"))};`,
  ...services.map(service => `export const ${name(service)} = ${JSON.stringify(files(`providers/${service}/locales/*.json`))};`),
  `export const providerLocales = { ${services.map(service => `${JSON.stringify(service)}: ${name(service)}`).join(", ")} };`,
  "",
].join("\n"));
