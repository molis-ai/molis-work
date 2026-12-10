import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { fileURLToPath } from "node:url";
import { CATALOG, catalogText } from "../scripts/gates/catalog-entries.mjs";
import { PLATFORM_FILE, pluginRegistryProblems } from "../scripts/generate-plugin-registry.mjs";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
/** Feed's generated catalog entry: its registration with its own workbench entry beside it. */
const FEED_ENTRY = "  { ...feedRegistration, project_plugin_id: feedWorkbench.project_plugin_id, workbench: feedWorkbench },\n";

// W5-02: the catalog lists each plugin's own src/registration.ts; the gates' reader takes the entry there, and only for a listed one.
test("W5-02-REG-03 the catalog reader takes each listed plugin's own registration, and nothing the catalog does not list", () => {
  const files = readdirSync(path.join(root, "plugins/native")).map(directory => `plugins/native/${directory}/package.json`);
  const read = file => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } };
  const edited = (target, edit) => ({ files, read: file => (file === target ? edit(read(file)) : read(file)) });
  assert.ok(read(CATALOG).includes(FEED_ENTRY), "the generated catalog lists Feed's registration and workbench entry");
  assert.match(catalogText({ files, read }), /feedUiContribution/u, "the reader takes Feed's own entry");
  assert.doesNotMatch(catalogText(edited(CATALOG, text => text.replace(FEED_ENTRY, ""))), /feedUiContribution/u, "a registration the catalog does not list is not read");
  assert.throws(() => catalogText(edited(CATALOG, text => text.replace(FEED_ENTRY, "  feedManifest,\n"))), /is not a plugin's imported registration/);
  assert.throws(() => catalogText(edited(CATALOG, text => text.replace(FEED_ENTRY, FEED_ENTRY.replace("workbench: feedWorkbench", "workbench: inboxWorkbench")))), /a catalog entry is written by hand/,
    "an entry that pairs one plugin's registration with another's workbench entry is not the generated form");
  assert.throws(() => catalogText({ files: files.filter(file => !file.includes("/feed/")), read }), /is not a built-in plugin's src\/registration\.ts/);
});

// RAC-566: the catalog has one form, the generated list of each plugin's own registration. A catalog written by hand, an entry
// written in place among the generated ones, or a platform list written by hand is refused by the gates' reader and by --check.
test("RAC-566 a catalog or platform list written by hand is refused, by the gates' reader and by the generator's --check", () => {
  const files = readdirSync(path.join(root, "plugins/native")).map(directory => `plugins/native/${directory}/package.json`);
  const read = file => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } };
  const edited = (target, edit) => ({ files, read: file => (file === target ? edit(read(file)) : read(file)) });
  assert.deepEqual(pluginRegistryProblems({ files, read }, WORKSPACE_PACKAGES), [], "the tree as it is passes");
  const feed = read("plugins/native/feed/src/registration.ts").match(/export const registration[^=]*=\s*(\{[\s\S]*?\n\});/)?.[1];
  assert.ok(feed, "Feed's registration is an object literal");
  const inPlace = edited(CATALOG, text => text.replace(FEED_ENTRY, `  ${feed},\n`));
  assert.throws(() => catalogText(inPlace), /a catalog entry is written by hand/);
  assert.match(pluginRegistryProblems(inPlace, WORKSPACE_PACKAGES).join("\n"), /builtin-plugins\.ts is out of date or edited by hand/);
  const byHand = edited(CATALOG, () => `export const BUILTIN_PLUGIN_CATALOG = [\n${feed},\n];\n`);
  assert.throws(() => catalogText(byHand), /a catalog entry is written by hand/);
  assert.match(pluginRegistryProblems(byHand, WORKSPACE_PACKAGES).join("\n"), /builtin-plugins\.ts is out of date or edited by hand/);
  const platformByHand = edited(PLATFORM_FILE, () => "export const PLATFORM_PLUGIN_REGISTRATIONS = [];\n");
  assert.match(pluginRegistryProblems(platformByHand, WORKSPACE_PACKAGES).join("\n"), /plugin-registry\.generated\.ts is out of date or edited by hand/);
});

// RAC-2681: these two ports and the renderer factories remain in the Goals leaf modules.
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

test("RAC-2681 Goals renderer factories import owner leaves without returning through the package root", () => {
  const file = "plugins/native/goals/src/page/factories.ts";
  const source = ts.createSourceFile(file, readFileSync(path.join(root, file), "utf8"), ts.ScriptTarget.Latest, true);
  const imports = source.statements.filter(ts.isImportDeclaration);
  assert.ok(imports.length > 0);
  for (const entry of imports) {
    assert.ok(ts.isStringLiteral(entry.moduleSpecifier));
    assert.match(entry.moduleSpecifier.text, /^(?:\.\/ports|\.\/surfaces|\.\.\/(?:context|dialogs|document|factors|momentum|planning|policy|proposal|relation|status|tree)-ui(?:-model)?)\.js$/, "factory import must name its owner leaf");
  }
});
