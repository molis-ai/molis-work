// Generate static imports so the worker bundle never traverses the filesystem.
import { existsSync, readdirSync, writeFileSync } from "node:fs";

const names = readdirSync("src/services").sort().filter(name => existsSync(`src/services/${name}/actions.ts`));
writeFileSync("dist/service-actions.js", [
  ...names.map((name, i) => `import service${i} from ${JSON.stringify("./services/" + name + "/actions.js")};`),
  "export const services = new Map([",
  ...names.map((name, i) => `  [${JSON.stringify(name)}, service${i}],`),
  "]);",
].join("\n"));
