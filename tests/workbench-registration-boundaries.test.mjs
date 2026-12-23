import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";
import { pluginPackageProblems } from "../scripts/gates/home-runtime-entries.mjs";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = file => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } };

test("W5-02-REG-03 a package supplies its own factory and page resources", () => {
  const file = "plugins/native/feed/src/registration.ts";
  const check = changes => pluginPackageProblems({ files: Object.keys(changes), read: name => name in changes ? changes[name] : read(name) }, WORKSPACE_PACKAGES);
  assert.deepEqual(check({}), []);
  assert.match(check({ [file]: null }).join("\n"), /registration\.ts does not exist/);
  assert.match(check({ [file]: read("plugins/native/inbox/src/registration.ts") }).join("\n"), /must give "package_name" as its own/);
  assert.match(check({ [file]: read(file).replace("export const workbench", "const workbench") }).join("\n"), /must export one `workbench`/);
  assert.match(check({ [file]: read(file).replace("export const workbench: PluginWorkbenchRegistration = {", "export const workbench = other; const ignored = {") }).join("\n"), /must give `workbench` an object literal/);
});

test("RAC-566 a catalog or platform list written by hand is refused even when all package declarations are intact", () => {
  for (const file of ["apps/workbench/src/builtin-plugins.ts", "apps/local-host/src/plugin-registry.generated.ts"]) {
    for (const source of ["export const plugins = [];", "export { registration } from './foreign.js';"]) {
      const problems = pluginPackageProblems({ files: [file], read: name => name === file ? source : read(name) }, WORKSPACE_PACKAGES);
      assert.ok(problems.some(problem => problem.includes(file + " is a retired plugin registry")));
    }
  }
});

// RAC-2681: the frame ports remain in the Goals leaf module.
test("RAC-2681 Frame readText and icon are function properties, not method signatures", () => {
  const file = "plugins/native/goals/src/page/frame-stage.ts";
  const source = ts.createSourceFile(file, readFileSync(path.join(root, file), "utf8"), ts.ScriptTarget.Latest, true);
  const render = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "renderGoalFrameStage");
  assert.ok(render);
  const ports = render.parameters[0].type;
  assert.ok(ports && ts.isTypeLiteralNode(ports));
  for (const name of ["readText", "icon"]) {
    const member = ports.members.find(node => node.name?.getText(source) === name);
    assert.ok(member && ts.isPropertySignature(member) && member.type && ts.isFunctionTypeNode(member.type), `${name} must be a function property`);
  }
});
