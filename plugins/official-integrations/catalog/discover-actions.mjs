// Generate static imports so the Manifests never traverse the filesystem. Workers import their own service's actions (src/plugin.ts).
import { existsSync, readdirSync, writeFileSync } from "node:fs";

const names = readdirSync("src/services").sort().filter(name => existsSync(`src/services/${name}/actions.ts`));
for (const name of names) {
  const { default: service } = await import(`./dist/services/${name}/actions.js`);
  for (const { definition } of service.actions) {
    if (definition.action.account?.service_id !== name) throw new Error(`services/${name}/actions.ts: ${definition.capability_id} must use a ${name} account`);
  }
}
writeFileSync("dist/service-actions.js", [
  ...names.map((name, i) => `import service${i} from ${JSON.stringify("./services/" + name + "/actions.js")};`),
  "export const services = new Map([",
  ...names.map((name, i) => `  [${JSON.stringify(name)}, service${i}],`),
  "]);",
].join("\n"));
