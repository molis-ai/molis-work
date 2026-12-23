import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..");

function productSources(directory: string, found: string[] = []): string[] {
  for (const name of readdirSync(directory)) {
    if (name === "node_modules" || name === "dist" || name === "tests" || name === ".git") continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) productSources(path, found);
    else if (/\.(ts|tsx|mts)$/u.test(name)) found.push(path);
  }
  return found;
}

test("RAC-410: product source constructs the version stores in one place only", () => {
  const owners = new Set(["modules/artifacts/src/index.ts"]);
  const constructions: string[] = [];
  for (const top of ["apps", "packages", "modules", "plugins", "server", "horizontal"]) {
    for (const file of productSources(join(root, top))) {
      const path = relative(root, file);
      if (owners.has(path)) continue;
      if (/new (?:ArtifactsModule|ProcessItemsModule)\(/u.test(readFileSync(file, "utf8"))) constructions.push(path);
    }
  }
  assert.deepEqual(constructions, []);
});
